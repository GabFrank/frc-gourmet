import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { PedidoRemotoVale, ResultadoPedido, VERSION_ESQUEMA_PEDIDO } from './pedidos-remotos.service';

/**
 * Bandeja de pedidos remotos del lado de la NUBE (PLAN-nube-fase0.md, 3.2 y 3.6).
 * Vive en la base `nube_bandeja`, aparte de la copia del local (que se reemplaza
 * cada 10 min). SQL a mano a propósito: la bandeja no es parte del esquema del local.
 *
 * Estados: PENDIENTE → TOMADO (el local lo trajo) → APLICADO | RECHAZADO.
 * Un TOMADO sin respuesta por más de 5 min vuelve a PENDIENTE. Con la bandeja
 * cerrada no se aceptan pedidos nuevos y los PENDIENTES pasan a CANCELADO.
 */

export const MINUTOS_TOMADO = 5;
/** Tope de entregas de un pedido al local. Pasado el tope queda SIN_CONFIRMAR (auditado). */
export const MAX_INTENTOS = 5;
/** Espera máxima entre reintentos (backoff 5, 10, 20, 40, 60 min). */
export const MINUTOS_TOMADO_MAX = 60;

export async function asegurarEsquemaBandeja(ds: DataSource): Promise<void> {
  const isPg = ds.options.type === 'postgres';
  const ts = isPg ? 'TIMESTAMP' : 'datetime';
  const now = isPg ? 'now()' : "(datetime('now'))";
  await ds.query(`CREATE TABLE IF NOT EXISTS "pedido_remoto" (
    "uuid" varchar(36) PRIMARY KEY NOT NULL,
    "tipo" varchar(20) NOT NULL,
    "version_esquema" integer NOT NULL,
    "payload" text NOT NULL,
    "pedido_por_usuario_id" integer NOT NULL,
    "estado" varchar(20) NOT NULL,
    "vale_id" integer NULL,
    "motivo" text NULL,
    "intentos" integer NOT NULL DEFAULT 0,
    "creado_en" ${ts} NOT NULL DEFAULT ${now},
    "tomado_en" ${ts} NULL,
    "resuelto_en" ${ts} NULL
  )`);
  await ds.query(`CREATE TABLE IF NOT EXISTS "nube_estado" ("clave" varchar(60) PRIMARY KEY NOT NULL, "valor" text NULL)`);
  // Sesiones del login en la nube (refresh tokens, solo el hash). Viven acá porque la copia es
  // de solo lectura y se reemplaza cada 10 min (y `refresh_tokens` viaja vacía).
  await ds.query(`CREATE TABLE IF NOT EXISTS "nube_sesion" (
    "id" ${isPg ? 'SERIAL PRIMARY KEY' : 'integer PRIMARY KEY AUTOINCREMENT'},
    "token_hash" varchar(64) NOT NULL UNIQUE,
    "usuario_id" integer NOT NULL,
    "emitido_en" ${ts} NOT NULL DEFAULT ${now},
    "vence_en" ${ts} NOT NULL,
    "revocado_en" ${ts} NULL,
    "ip" varchar(64) NULL,
    "user_agent" varchar(300) NULL
  )`);
  await ds.query(`CREATE TABLE IF NOT EXISTS "nube_auditoria" (
    "id" ${isPg ? 'SERIAL PRIMARY KEY' : 'integer PRIMARY KEY AUTOINCREMENT'},
    "evento" varchar(40) NOT NULL,
    "usuario_id" integer NULL,
    "detalle" text NULL,
    "creado_en" ${ts} NOT NULL DEFAULT ${now}
  )`);
}

/** Registro de auditoría de la nube (plan 3.3): logins, pedidos, resultados y apertura de la bandeja. Nunca lanza. */
export async function auditar(ds: DataSource, evento: string, usuarioId: number | null, detalle?: unknown): Promise<void> {
  try {
    await ds.query(
      `INSERT INTO "nube_auditoria" ("evento","usuario_id","detalle") VALUES (${ph(ds, 1)},${ph(ds, 2)},${ph(ds, 3)})`,
      [evento.slice(0, 40), usuarioId, detalle == null ? null : JSON.stringify(detalle).slice(0, 2000)],
    );
  } catch (e: any) {
    console.error('[nube] auditoría:', e?.message ?? e);
  }
}

export async function listarAuditoria(ds: DataSource, limite = 100): Promise<any[]> {
  return ds.query(`SELECT * FROM "nube_auditoria" ORDER BY "id" DESC LIMIT ${Math.max(1, Math.min(500, limite | 0))}`);
}

function ph(ds: DataSource, n: number): string {
  return ds.options.type === 'postgres' ? `$${n}` : '?';
}

async function estado(ds: DataSource, clave: string): Promise<string | null> {
  const r = await ds.query(`SELECT "valor" FROM "nube_estado" WHERE "clave" = ${ph(ds, 1)}`, [clave]);
  return r[0]?.valor ?? null;
}

// Un solo upsert: con DELETE + INSERT, dos pedidos a la vez chocaban con la PK (lo encontró
// test:nube-login-copia, G).
async function ponerEstado(ds: DataSource, clave: string, valor: string): Promise<void> {
  await ds.query(
    `INSERT INTO "nube_estado" ("clave","valor") VALUES (${ph(ds, 1)},${ph(ds, 2)}) ON CONFLICT ("clave") DO UPDATE SET "valor" = excluded."valor"`,
    [clave, valor],
  );
}

export async function bandejaAbierta(ds: DataSource): Promise<boolean> {
  return (await estado(ds, 'bandeja_abierta')) === 'true';
}

/** Abre o cierra la bandeja. Al cerrarla, los PENDIENTES se cancelan y se devuelven para avisar. */
export async function ponerBandejaAbierta(ds: DataSource, abierta: boolean): Promise<{ cancelados: string[] }> {
  await ponerEstado(ds, 'bandeja_abierta', abierta ? 'true' : 'false');
  await auditar(ds, abierta ? 'BANDEJA_ABIERTA' : 'BANDEJA_CERRADA', null);
  if (abierta) return { cancelados: [] };
  const pend = await ds.query(`SELECT "uuid" FROM "pedido_remoto" WHERE "estado" = 'PENDIENTE'`);
  await ds.query(`UPDATE "pedido_remoto" SET "estado" = 'CANCELADO', "motivo" = 'bandeja cerrada' WHERE "estado" = 'PENDIENTE'`);
  return { cancelados: pend.map((r: any) => r.uuid) };
}

/** Pedidos PENDIENTES o TOMADOS que puede tener a la vez un mismo usuario (freno de la nube; el tope real lo pone el local). */
export const MAX_ABIERTOS_POR_USUARIO = 10;

export async function crearPedidoVale(ds: DataSource, usuarioId: number, payload: PedidoRemotoVale['payload']): Promise<string> {
  if (!(await bandejaAbierta(ds))) throw new Error('La carga de vales desde la nube está cerrada');
  if (!Number.isInteger(usuarioId) || usuarioId <= 0) throw new Error('Usuario inválido');
  const [{ n }] = await ds.query(
    `SELECT COUNT(*) AS n FROM "pedido_remoto" WHERE "pedido_por_usuario_id" = ${ph(ds, 1)} AND "estado" IN ('PENDIENTE','TOMADO')`,
    [usuarioId],
  );
  if (Number(n) >= MAX_ABIERTOS_POR_USUARIO) {
    throw new Error(`Tenés ${n} pedidos esperando al local: esperá a que se apliquen antes de pedir más`);
  }
  const uuid = randomUUID();
  await ds.query(
    `INSERT INTO "pedido_remoto" ("uuid","tipo","version_esquema","payload","pedido_por_usuario_id","estado") VALUES (${ph(ds, 1)},'VALE',${ph(ds, 2)},${ph(ds, 3)},${ph(ds, 4)},'PENDIENTE')`,
    [uuid, VERSION_ESQUEMA_PEDIDO, JSON.stringify(payload), usuarioId],
  );
  await auditar(ds, 'PEDIDO_VALE', usuarioId, { uuid, ...payload });
  return uuid;
}

/**
 * Lo que pide el worker del local: pasa a PENDIENTE los TOMADO vencidos y marca TOMADO lo que entrega.
 * En Postgres es un solo UPDATE ... FOR UPDATE SKIP LOCKED ... RETURNING: dos pedidos a la vez
 * (dos workers, o un reintento que se cruza) nunca se llevan el mismo pedido. También deja el
 * latido del local (`nube_estado.latido_local`), que usa la alerta de copia vieja.
 */
export async function tomarPendientes(ds: DataSource, limite = 20): Promise<PedidoRemotoVale[]> {
  const isPg = ds.options.type === 'postgres';
  const lim = Math.max(1, Math.min(100, limite | 0));
  // Backoff: el pedido TOMADO sin resultado vuelve a entregarse a los 5, 10, 20, 40 y 60 min.
  const vencido = isPg
    ? `"tomado_en" < now() - make_interval(mins => LEAST(${MINUTOS_TOMADO_MAX}, ${MINUTOS_TOMADO} * power(2, GREATEST("intentos" - 1, 0))::int))`
    : `"tomado_en" < datetime('now', '-' || min(${MINUTOS_TOMADO_MAX}, ${MINUTOS_TOMADO} * (1 << max("intentos" - 1, 0))) || ' minutes')`;
  // Tope: después de MAX_INTENTOS entregas sin resultado, SIN_CONFIRMAR. El local puede haberlo
  // aplicado sin poder avisar: el usuario ve que tiene que revisarlo con RRHH antes de repetirlo.
  const agotados = await ds.query(
    `SELECT "uuid", "pedido_por_usuario_id", "intentos" FROM "pedido_remoto" WHERE "estado" = 'TOMADO' AND "intentos" >= ${MAX_INTENTOS} AND ${vencido}`,
  );
  for (const a of agotados) {
    await ds.query(
      `UPDATE "pedido_remoto" SET "estado" = 'SIN_CONFIRMAR', "motivo" = ${ph(ds, 1)}, "resuelto_en" = ${isPg ? 'now()' : "datetime('now')"} WHERE "uuid" = ${ph(ds, 2)} AND "estado" = 'TOMADO'`,
      [`El local no confirmó después de ${MAX_INTENTOS} intentos`, a.uuid],
    );
    await auditar(ds, 'PEDIDO_SIN_CONFIRMAR', Number(a.pedido_por_usuario_id) || null, { uuid: a.uuid, intentos: Number(a.intentos) });
  }
  await ds.query(`UPDATE "pedido_remoto" SET "estado" = 'PENDIENTE' WHERE "estado" = 'TOMADO' AND ${vencido}`);
  let rows: any[];
  if (isPg) {
    const res = await ds.query(
      `UPDATE "pedido_remoto" SET "estado" = 'TOMADO', "tomado_en" = now(), "intentos" = "intentos" + 1
       WHERE "uuid" IN (SELECT "uuid" FROM "pedido_remoto" WHERE "estado" = 'PENDIENTE' ORDER BY "creado_en" LIMIT ${lim} FOR UPDATE SKIP LOCKED)
       RETURNING *`,
    );
    // TypeORM devuelve [filas, cantidad] en un UPDATE ... RETURNING.
    rows = (Array.isArray(res?.[0]) ? res[0] : res).sort((a: any, b: any) => String(a.creado_en).localeCompare(String(b.creado_en)));
  } else {
    // SQLite (pruebas): una sola conexión, sin carrera posible.
    rows = await ds.query(`SELECT * FROM "pedido_remoto" WHERE "estado" = 'PENDIENTE' ORDER BY "creado_en" LIMIT ${lim}`);
    for (const r of rows) {
      await ds.query(
        `UPDATE "pedido_remoto" SET "estado" = 'TOMADO', "tomado_en" = datetime('now'), "intentos" = "intentos" + 1 WHERE "uuid" = ? AND "estado" = 'PENDIENTE'`,
        [r.uuid],
      );
    }
  }
  await ponerEstado(ds, 'latido_local', new Date().toISOString());
  return rows.map((r: any) => ({
    uuid: r.uuid,
    versionEsquema: Number(r.version_esquema),
    pedidoPorUsuarioId: Number(r.pedido_por_usuario_id),
    payload: JSON.parse(r.payload),
  }));
}

/**
 * El local informa el resultado. Idempotente: repetirlo deja lo mismo.
 * Transiciones válidas: PENDIENTE/TOMADO → APLICADO | RECHAZADO; CANCELADO → APLICADO (el
 * local ya lo había creado: manda lo que pasó de verdad). Un APLICADO nunca pasa a RECHAZADO
 * ni cambia de vale. Devuelve false si el resultado choca con lo registrado (la ruta da 409).
 */
export async function registrarResultado(ds: DataSource, uuid: string, r: ResultadoPedido): Promise<boolean> {
  const isPg = ds.options.type === 'postgres';
  if (r.estado !== 'APLICADO' && r.estado !== 'RECHAZADO') throw new Error('Resultado inválido');
  const actual = await ds.query(`SELECT "estado", "vale_id" FROM "pedido_remoto" WHERE "uuid" = ${ph(ds, 1)}`, [uuid]);
  if (!actual.length) return false;
  const { estado: est, vale_id } = actual[0];
  const valeId = r.estado === 'APLICADO' ? r.valeId : null;
  if (est === r.estado && (r.estado === 'RECHAZADO' || Number(vale_id) === valeId)) return true; // repetido
  // SIN_CONFIRMAR no es la verdad: si el local avisa tarde, vale lo que dice el local.
  const desde = r.estado === 'APLICADO' ? ['TOMADO', 'PENDIENTE', 'CANCELADO', 'SIN_CONFIRMAR'] : ['TOMADO', 'PENDIENTE', 'SIN_CONFIRMAR'];
  if (!desde.includes(est)) {
    await auditar(ds, 'RESULTADO_EN_CONFLICTO', null, { uuid, registrado: est, recibido: r.estado });
    return false;
  }
  const res = await ds.query(
    `UPDATE "pedido_remoto" SET "estado" = ${ph(ds, 1)}, "vale_id" = ${ph(ds, 2)}, "motivo" = ${ph(ds, 3)}, "resuelto_en" = ${isPg ? 'now()' : "datetime('now')"} WHERE "uuid" = ${ph(ds, 4)} AND "estado" = ${ph(ds, 5)}`,
    [r.estado, valeId, r.estado === 'RECHAZADO' ? r.motivo : null, uuid, est],
  );
  void res;
  await auditar(ds, `RESULTADO_${r.estado}`, null, { uuid, ...(r.estado === 'APLICADO' ? { valeId: r.valeId } : { motivo: r.motivo }) });
  return true;
}

export async function listarPedidos(ds: DataSource, usuarioId?: number): Promise<any[]> {
  return usuarioId
    ? ds.query(`SELECT * FROM "pedido_remoto" WHERE "pedido_por_usuario_id" = ${ph(ds, 1)} ORDER BY "creado_en" DESC LIMIT 100`, [usuarioId])
    : ds.query(`SELECT * FROM "pedido_remoto" ORDER BY "creado_en" DESC LIMIT 100`);
}
