import { DataSource } from 'typeorm';
import { Usuario } from '../../../src/app/database/entities/personas/usuario.entity';
import { Funcionario } from '../../../src/app/database/entities/rrhh/funcionario.entity';
import { Vale } from '../../../src/app/database/entities/rrhh/vale.entity';
import { crearVale } from '../../handlers/vales.handler';
import { clearPermissionCache, getUserPermissionCodes } from '../../utils/auth.utils';

/**
 * Nube fase 0 (docs/planes/PLAN-nube-fase0.md, 3.6 y sección 8): aplica en el
 * local un pedido de vale cargado en la nube.
 *
 * - Idempotente: el uuid del pedido se guarda en `pedido_remoto_aplicado` en la
 *   misma transacción que crea el vale. Si ya estaba, devuelve lo guardado.
 * - Permisos y topes con los datos vivos del local, no con los de la copia.
 * - El vale queda SOLICITADO: confirmarlo (y mover la plata) sigue siendo del local.
 */

export const VERSION_ESQUEMA_PEDIDO = 1;
export const PERMISO_PEDIDO_REMOTO = 'PEDIDO_REMOTO_VALE';

export interface PedidoRemotoVale {
  uuid: string;
  versionEsquema: number;
  pedidoPorUsuarioId: number;
  payload: {
    funcionarioId: number;
    monedaId: number;
    monto: number;
    fecha?: string;
    descripcion?: string;
    motivoId?: number;
  };
}

export interface TopesPedidoRemoto {
  /** Máximo por vale. */
  montoMaximo: number;
  /** Máximo sumado por funcionario en el día (vales remotos). */
  maximoFuncionarioDia: number;
  /** Cantidad máxima de pedidos remotos de un mismo usuario en el día. */
  pedidosUsuarioDia: number;
}

export const TOPES_POR_DEFECTO: TopesPedidoRemoto = {
  montoMaximo: 1_000_000,
  maximoFuncionarioDia: 1_000_000,
  pedidosUsuarioDia: 10,
};

export type ResultadoPedido =
  | { estado: 'APLICADO'; valeId: number; yaAplicado: boolean }
  | { estado: 'RECHAZADO'; motivo: string; yaAplicado: boolean };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Límites del día de hoy en la hora del proceso (el local corre con TZ=America/Asuncion, que
 * main.ts pone desde app-settings). `aplicado_en` se escribe desde acá con la misma hora, así
 * el tope diario no depende de la zona horaria del servidor de Postgres.
 */
function limitesHoy(): [Date, Date] {
  const d = new Date();
  const desde = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  return [desde, new Date(desde.getFullYear(), desde.getMonth(), desde.getDate() + 1)];
}

function validarPayload(p: PedidoRemotoVale): string | null {
  if (!p || typeof p.uuid !== 'string' || !UUID.test(p.uuid)) return 'pedido sin uuid válido';
  if (p.versionEsquema !== VERSION_ESQUEMA_PEDIDO) {
    return `versión de pedido ${p.versionEsquema} no soportada por este local (soporta ${VERSION_ESQUEMA_PEDIDO})`;
  }
  const d = p.payload as any;
  if (!d || typeof d !== 'object') return 'pedido sin datos';
  if (!Number.isInteger(d.funcionarioId) || d.funcionarioId <= 0) return 'funcionario inválido';
  if (!Number.isInteger(d.monedaId) || d.monedaId <= 0) return 'moneda inválida';
  if (typeof d.monto !== 'number' || !Number.isFinite(d.monto) || d.monto <= 0) return 'monto inválido';
  if (d.fecha != null && !/^\d{4}-\d{2}-\d{2}$/.test(d.fecha)) return 'fecha inválida';
  if (d.descripcion != null && (typeof d.descripcion !== 'string' || d.descripcion.length > 500)) return 'descripción inválida';
  if (d.motivoId != null && (!Number.isInteger(d.motivoId) || d.motivoId <= 0)) return 'motivo inválido';
  return null;
}

async function yaAplicado(ds: DataSource, uuid: string): Promise<ResultadoPedido | null> {
  const rows = await ds.query(`SELECT "estado", "vale_id", "motivo" FROM "pedido_remoto_aplicado" WHERE "uuid" = $1`
    .replace('$1', ds.options.type === 'postgres' ? '$1' : '?'), [uuid]);
  if (!rows.length) return null;
  const r = rows[0];
  return r.estado === 'APLICADO'
    ? { estado: 'APLICADO', valeId: Number(r.vale_id), yaAplicado: true }
    : { estado: 'RECHAZADO', motivo: r.motivo ?? '', yaAplicado: true };
}

// Los pedidos se aplican de a uno en este proceso: los topes diarios se leen y se
// escriben sin carrera, y en SQLite (una sola conexión) dos transacciones a la vez
// se pisarían. Entre procesos distintos, la PK del uuid es la barrera del mismo pedido y, en
// Postgres, los advisory locks de los topes (abajo) la de dos pedidos distintos.
let cola: Promise<unknown> = Promise.resolve();
/** Claves de pg_advisory_xact_lock para los topes (primer entero; el segundo es el id). */
const LOCK_TOPE_FUNCIONARIO = 7301;
const LOCK_TOPE_USUARIO = 7302;

export function aplicarPedidoVale(
  ds: DataSource,
  pedido: PedidoRemotoVale,
  topes: TopesPedidoRemoto = TOPES_POR_DEFECTO,
): Promise<ResultadoPedido> {
  const turno = cola.then(() => aplicarUno(ds, pedido, topes));
  cola = turno.catch(() => undefined);
  return turno;
}

async function aplicarUno(
  ds: DataSource,
  pedido: PedidoRemotoVale,
  topes: TopesPedidoRemoto,
): Promise<ResultadoPedido> {
  const uuidOk = typeof pedido?.uuid === 'string' && UUID.test(pedido.uuid);
  if (uuidOk) {
    const previo = await yaAplicado(ds, pedido.uuid);
    if (previo) return previo;
  }

  const isPg = ds.options.type === 'postgres';
  const ph = (n: number) => (isPg ? `$${n}` : '?');

  const rechazar = async (motivo: string): Promise<ResultadoPedido> => {
    // Un pedido sin uuid no se puede registrar: se rechaza sin dejar rastro local.
    if (!uuidOk) return { estado: 'RECHAZADO', motivo, yaAplicado: false };
    await ds.query(
      `INSERT INTO "pedido_remoto_aplicado" ("uuid","tipo","estado","motivo","pedido_por_usuario_id","aplicado_en") VALUES (${ph(1)},${ph(2)},${ph(3)},${ph(4)},${ph(5)},${ph(6)})`,
      [pedido.uuid, 'VALE', 'RECHAZADO', motivo, Number.isInteger(pedido.pedidoPorUsuarioId) ? pedido.pedidoPorUsuarioId : null, new Date()],
    );
    return { estado: 'RECHAZADO', motivo, yaAplicado: false };
  };

  const invalido = validarPayload(pedido);
  if (invalido) return rechazar(invalido);
  const d = pedido.payload;

  // Permisos vivos del local.
  const usuario = await ds.getRepository(Usuario).findOne({ where: { id: pedido.pedidoPorUsuarioId } });
  if (!usuario || !usuario.activo) return rechazar('el usuario que lo pidió no está activo en el local');
  clearPermissionCache(usuario.id);
  const codigos = await getUserPermissionCodes(ds, usuario.id);
  if (!codigos.has(PERMISO_PEDIDO_REMOTO) || !codigos.has('RRHH_VALE_CREAR')) {
    return rechazar('el usuario no tiene permiso para pedir vales desde la nube');
  }
  const funcionario = await ds.getRepository(Funcionario).findOne({ where: { id: d.funcionarioId } });
  if (!funcionario || !funcionario.activo) return rechazar('el funcionario no está activo');

  // Topes.
  if (d.monto > topes.montoMaximo) return rechazar(`el monto pasa el tope por vale (${topes.montoMaximo})`);
  const [desde, hasta] = limitesHoy();
  const pasaTopes = async (q: { query: (sql: string, p?: any[]) => Promise<any> }): Promise<string | null> => {
    const [{ total }] = await q.query(
      `SELECT COALESCE(SUM(v."monto"),0) AS total FROM "pedido_remoto_aplicado" p JOIN "vales" v ON v."id" = p."vale_id"
       WHERE p."estado" = 'APLICADO' AND v."funcionario_id" = ${ph(1)} AND p."aplicado_en" >= ${ph(2)} AND p."aplicado_en" < ${ph(3)}`,
      [d.funcionarioId, desde, hasta],
    );
    if (Number(total) + d.monto > topes.maximoFuncionarioDia) {
      return `el funcionario pasa el tope diario de vales remotos (${topes.maximoFuncionarioDia})`;
    }
    const [{ n }] = await q.query(
      `SELECT COUNT(*) AS n FROM "pedido_remoto_aplicado" WHERE "pedido_por_usuario_id" = ${ph(1)} AND "aplicado_en" >= ${ph(2)} AND "aplicado_en" < ${ph(3)}`,
      [usuario.id, desde, hasta],
    );
    if (Number(n) >= topes.pedidosUsuarioDia) {
      return `el usuario llegó al máximo de pedidos remotos del día (${topes.pedidosUsuarioDia})`;
    }
    return null;
  };
  const motivoTope = await pasaTopes(ds);
  if (motivoTope) return rechazar(motivoTope);

  try {
    const r = await ds.transaction(async (manager) => {
      if (isPg) {
        // Entre procesos (dos servidores contra la misma base) la cola de arriba no alcanza:
        // se bloquea el funcionario y el usuario hasta el commit y se vuelven a mirar los topes.
        // Siempre en el mismo orden (funcionario, usuario), así no hay abrazo mortal.
        await manager.query(`SELECT pg_advisory_xact_lock(${LOCK_TOPE_FUNCIONARIO}, $1)`, [d.funcionarioId]);
        await manager.query(`SELECT pg_advisory_xact_lock(${LOCK_TOPE_USUARIO}, $1)`, [usuario.id]);
        const motivo = await pasaTopes(manager);
        if (motivo) return { rechazo: motivo };
      }
      // Primero el registro: si otro intento ya lo insertó, la PK corta acá.
      await manager.query(
        `INSERT INTO "pedido_remoto_aplicado" ("uuid","tipo","estado","pedido_por_usuario_id","aplicado_en") VALUES (${ph(1)},${ph(2)},${ph(3)},${ph(4)},${ph(5)})`,
        [pedido.uuid, 'VALE', 'APLICADO', usuario.id, new Date()],
      );
      const vale: Vale = await crearVale(manager, {
        ...d,
        descripcion: `${d.descripcion ? d.descripcion + ' · ' : ''}pedido remoto por ${usuario.nickname ?? usuario.id}`,
      }, usuario.id);
      await manager.query(
        `UPDATE "pedido_remoto_aplicado" SET "vale_id" = ${ph(1)} WHERE "uuid" = ${ph(2)}`,
        [vale.id, pedido.uuid],
      );
      return { estado: 'APLICADO', valeId: vale.id, yaAplicado: false } as ResultadoPedido;
    });
    return 'rechazo' in r ? rechazar(r.rechazo) : r;
  } catch (e) {
    // Choque de PK: otro intento lo está aplicando. Se espera a que confirme y se
    // devuelve lo guardado (hasta ~3 s; si no aparece, el error sigue y el worker
    // reintenta en la próxima pasada, que cae en `yaAplicado`).
    if (!/UNIQUE|duplicate key|unique constraint/i.test(String((e as any)?.message ?? e))) throw e;
    for (let i = 0; i < 30; i++) {
      const previo = await yaAplicado(ds, pedido.uuid);
      if (previo) return previo;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw e;
  }
}
