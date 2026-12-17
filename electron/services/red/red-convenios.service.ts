import { createHash, randomBytes, randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { Empresa } from '../../../src/app/database/entities/sistema/empresa.entity';
import { Usuario } from '../../../src/app/database/entities/personas/usuario.entity';
import {
  RedClaveEntrante, RedEmpresaPar, RedEnvio, RedEnvioEstado, RedRecibido,
} from '../../../src/app/database/entities/red/red-convenios.entity';

/**
 * Red de convenios (#381, G1): claves técnicas, bandeja de salida y recepción idempotente.
 * Mismo transporte que FRC Comercial (#746 F1): `POST <url>/graphql` con `X-Convenio-Token` y la mutation
 * `convenioRecibir(uuid, tipo, payload)`. Contrato: docs/convenios/contrato-red.md.
 */

export const RESPUESTA_OK = 'OK';
export const RESPUESTA_DUPLICADO = 'DUPLICADO';
export const MARCA_PERMANENTE = 'PERMANENTE: ';
export const MAX_INTENTOS = 20;
export const PLAZO_RECLAMO_MS = 2 * 60_000;
const BACKOFF_MAX_SEG = 3600;

/** Error que no se arregla reintentando: la otra empresa deja de reintentar (mismo texto que Comercial). */
export class RedErrorPermanente extends Error {
  constructor(mensaje: string) {
    super(MARCA_PERMANENTE + mensaje);
  }
}
export const esErrorPermanente = (msg?: string | null) => !!msg && msg.includes(MARCA_PERMANENTE);

/** ¿Está prendida la red en esta instalación? */
export async function redHabilitada(ds: DataSource | EntityManager): Promise<boolean> {
  const e = await ds.getRepository(Empresa).findOne({ where: {}, order: { id: 'ASC' } as any });
  return !!(e as any)?.redConveniosHabilitada;
}

// ── Claves técnicas ──────────────────────────────────────────────────────────

export const sha256Hex = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/**
 * Emite una clave nueva para que la empresa par llame a Gourmet. Devuelve el texto una sola vez:
 * en la base queda solo su SHA-256.
 */
export async function emitirClaveEntrante(ds: DataSource, empresaParId: number): Promise<string> {
  const clave = 'frc_cv_' + randomBytes(32).toString('base64url');
  await ds.getRepository(RedClaveEntrante).save({
    empresaParId, hashSha256: sha256Hex(clave), prefijo: clave.slice(0, 12), activa: true,
  });
  return clave;
}

export async function revocarClaveEntrante(ds: DataSource, claveId: number): Promise<void> {
  await ds.getRepository(RedClaveEntrante).update({ id: claveId }, { activa: false, revocadaEn: new Date().toISOString() });
}

/** Empresa par dueña de la clave, si la clave está activa y la empresa también. Si no, null. */
export async function empresaPorClave(ds: DataSource, clave: string | undefined | null): Promise<RedEmpresaPar | null> {
  if (!clave || typeof clave !== 'string' || !clave.startsWith('frc_cv_') || clave.length > 200) return null;
  const fila = await ds.getRepository(RedClaveEntrante).findOne({ where: { hashSha256: sha256Hex(clave), activa: true } });
  if (!fila) return null;
  const par = await ds.getRepository(RedEmpresaPar).findOne({ where: { id: fila.empresaParId } });
  return par && par.activo ? par : null;
}

// ── Bandeja de salida ────────────────────────────────────────────────────────

/**
 * Encola un mensaje. Se llama con el `manager` de la transacción del cambio de negocio: el envío queda o no
 * junto con el cambio.
 */
export async function encolar(manager: EntityManager, empresaParId: number, tipo: string, payload: unknown): Promise<string> {
  const uuid = randomUUID();
  await manager.getRepository(RedEnvio).insert({
    uuid, empresaParId, tipo, payload: JSON.stringify(payload ?? {}),
    estado: RedEnvioEstado.PENDIENTE, intentos: 0, proximoIntento: 0,
  });
  return uuid;
}

/** Segundos hasta el próximo intento tras `intentos` fallidos: 60, 120, 240… hasta 1 hora (como Comercial). */
export function esperaSegundos(intentos: number): number {
  const n = Math.max(1, intentos);
  if (n > 12) return BACKOFF_MAX_SEG;
  return Math.min(BACKOFF_MAX_SEG, 60 * 2 ** (n - 1));
}

/**
 * Toma hasta `limite` envíos listos y los marca ENVIANDO por un plazo corto. Cada fila se toma con un
 * UPDATE condicional: si otra pasada la tomó antes, no afecta filas y se saltea (vale en SQLite y Postgres).
 */
export async function reclamar(ds: DataSource, limite: number, ahora = Date.now()): Promise<RedEnvio[]> {
  const candidatos = await ds.getRepository(RedEnvio).createQueryBuilder('e')
    .where('(e.estado = :pend AND e.proximo_intento <= :ahora) OR (e.estado = :env AND e.reclamado_hasta < :ahora)',
      { pend: RedEnvioEstado.PENDIENTE, env: RedEnvioEstado.ENVIANDO, ahora })
    .orderBy('e.id', 'ASC').limit(limite).getMany();
  const tomados: RedEnvio[] = [];
  for (const c of candidatos) {
    const r = await ds.getRepository(RedEnvio).createQueryBuilder().update(RedEnvio)
      .set({ estado: RedEnvioEstado.ENVIANDO, reclamadoHasta: ahora + PLAZO_RECLAMO_MS })
      .where(c.estado === RedEnvioEstado.PENDIENTE
        ? 'id = :id AND estado = :pend'
        : 'id = :id AND estado = :env AND reclamado_hasta < :ahora',
      { id: c.id, pend: RedEnvioEstado.PENDIENTE, env: RedEnvioEstado.ENVIANDO, ahora })
      .execute();
    if (r.affected === 1) tomados.push({ ...c, estado: RedEnvioEstado.ENVIANDO });
  }
  return tomados;
}

const recortar = (s?: string | null) => (s == null ? null : s.slice(0, 500));

async function cerrarIntento(ds: DataSource, id: number, set: Partial<RedEnvio>): Promise<void> {
  await ds.getRepository(RedEnvio).createQueryBuilder().update(RedEnvio)
    .set({ ...set, reclamadoHasta: null } as any)
    .where('id = :id AND estado = :env', { id, env: RedEnvioEstado.ENVIANDO })
    .execute();
}

/** Función que manda un envío a la empresa par y devuelve la respuesta («OK» o «DUPLICADO»); lanza si falla. */
export type Transporte = (par: RedEmpresaPar, envio: RedEnvio) => Promise<string>;

/** Una pasada del worker: reclama y manda. Devuelve cuántos salieron bien. */
export async function procesarBandeja(ds: DataSource, transporte: Transporte, limite = 50, ahora = Date.now()): Promise<number> {
  const filas = await reclamar(ds, limite, ahora);
  let ok = 0;
  for (const f of filas) {
    try {
      const par = await ds.getRepository(RedEmpresaPar).findOne({ where: { id: f.empresaParId } });
      if (!par || !par.activo) throw new Error(`Empresa par inactiva o inexistente: ${f.empresaParId}`);
      const r = await transporte(par, f);
      if (r !== RESPUESTA_OK && r !== RESPUESTA_DUPLICADO) throw new Error(`Respuesta inesperada: ${String(r).slice(0, 100)}`);
      await cerrarIntento(ds, f.id, { estado: RedEnvioEstado.ENVIADO, enviadoEn: ahora, intentos: f.intentos + 1, ultimoError: null });
      ok++;
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      const intentos = f.intentos + 1;
      if (esErrorPermanente(msg)) {
        await cerrarIntento(ds, f.id, { estado: RedEnvioEstado.ERROR, intentos, ultimoError: recortar(msg) });
        console.error(`[red-convenios] envío ${f.uuid} rechazado sin reintento: ${msg}`);
      } else if (intentos >= MAX_INTENTOS) {
        await cerrarIntento(ds, f.id, { estado: RedEnvioEstado.ERROR, intentos, ultimoError: recortar(msg) });
        console.error(`[red-convenios] envío ${f.uuid} quedó en ERROR tras ${intentos} intentos: ${msg}`);
      } else {
        await cerrarIntento(ds, f.id, {
          estado: RedEnvioEstado.PENDIENTE, intentos, ultimoError: recortar(msg),
          proximoIntento: ahora + esperaSegundos(intentos) * 1000,
        });
      }
    }
  }
  return ok;
}

/** Vuelve a poner en cola un envío en ERROR (desde la pantalla de la bandeja). */
export async function reintentarEnvio(ds: DataSource, id: number): Promise<boolean> {
  const r = await ds.getRepository(RedEnvio).createQueryBuilder().update(RedEnvio)
    .set({ estado: RedEnvioEstado.PENDIENTE, intentos: 0, proximoIntento: 0 })
    .where('id = :id AND estado = :err', { id, err: RedEnvioEstado.ERROR })
    .execute();
  return r.affected === 1;
}

// ── Recepción ────────────────────────────────────────────────────────────────

/** Aplica el efecto de un tipo de mensaje dentro de la transacción de recepción. */
/** `autor`: el usuario de sistema «Red de convenios» (inactivo, sin roles), para created_by de lo que se aplique. */
export type ManejadorMensaje = (manager: EntityManager, par: RedEmpresaPar, uuid: string, payload: any, autor: Usuario) => Promise<void>;

const MANEJADORES = new Map<string, ManejadorMensaje>();
// F1: PING prueba la bandeja de punta a punta, sin efecto.
MANEJADORES.set('PING', async () => undefined);

/** Las fases siguientes (DEUDA_*, MOV_*, COMP_*, FUNC_*, VENTA_*, CIERRE_*) registran acá su manejador. */
export function registrarManejador(tipo: string, fn: ManejadorMensaje): void {
  MANEJADORES.set(tipo, fn);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Registra el envío y aplica su efecto en la misma transacción. Un reenvío con el mismo uuid responde
 * DUPLICADO y no hace nada. Si el efecto falla, no queda registrado y la otra empresa reintenta; un
 * `RedErrorPermanente` le dice que no reintente.
 */
export async function recibirMensaje(ds: DataSource, par: RedEmpresaPar, uuid: string, tipo: string, payload: string | null, autor: Usuario): Promise<string> {
  if (!UUID_RE.test(String(uuid))) throw new RedErrorPermanente('uuid inválido');
  const manejador = MANEJADORES.get(String(tipo));
  if (!manejador) throw new RedErrorPermanente(`Tipo de envío no soportado: ${tipo}`);
  let datos: any = {};
  if (tipo !== 'PING') {
    try {
      datos = JSON.parse(payload == null ? '{}' : payload);
    } catch {
      throw new RedErrorPermanente('Payload inválido');
    }
  }
  const uuidNorm = String(uuid).toLowerCase();
  // SQLite: una sola conexión, dos transacciones intercaladas comparten la misma y el ROLLBACK de una borra la
  // otra (ver tx.utils.ts). Por eso en SQLite la recepción va de a una y sin transacción propia (aplicarRecibido).
  if (ds.options.type !== 'postgres') return enSerieSqlite(() => aplicarRecibido(ds, par, uuidNorm, tipo, manejador, datos, autor));
  return aplicarRecibido(ds, par, uuidNorm, tipo, manejador, datos, autor);
}

let colaSqlite: Promise<unknown> = Promise.resolve();
function enSerieSqlite<T>(fn: () => Promise<T>): Promise<T> {
  const r = colaSqlite.then(fn, fn);
  colaSqlite = r.catch(() => undefined);
  return r;
}

async function aplicarRecibido(ds: DataSource, par: RedEmpresaPar, uuidNorm: string, tipo: string, manejador: ManejadorMensaje, datos: any, autor: Usuario): Promise<string> {
  const esUnico = (e: any) => /unique|duplicate/i.test(String(e?.message)) || e?.code === '23505';
  if (ds.options.type !== 'postgres') {
    // SQLite: NO se abre transacción propia. Con una sola conexión, un ROLLBACK de la red podría deshacer una
    // venta u otra transacción ajena en curso (tx.utils.ts). Ya vamos en serie: se registra el uuid (índice
    // único) y, si el efecto falla, se borra para que el reenvío lo vuelva a aplicar.
    if (await ds.getRepository(RedRecibido).findOne({ where: { uuid: uuidNorm } })) return RESPUESTA_DUPLICADO;
    try {
      await ds.getRepository(RedRecibido).insert({ uuid: uuidNorm, empresaParId: par.id, tipo });
    } catch (e: any) {
      if (esUnico(e)) return RESPUESTA_DUPLICADO;
      throw e;
    }
    try {
      await manejador(ds.manager, par, uuidNorm, datos, autor);
    } catch (e) {
      await ds.getRepository(RedRecibido).delete({ uuid: uuidNorm });
      throw e;
    }
    return RESPUESTA_OK;
  }
  try {
    return await ds.transaction(async (manager) => {
      const ya = await manager.getRepository(RedRecibido).findOne({ where: { uuid: uuidNorm } });
      if (ya) return RESPUESTA_DUPLICADO;
      await manager.getRepository(RedRecibido).insert({ uuid: uuidNorm, empresaParId: par.id, tipo });
      await manejador(manager, par, uuidNorm, datos, autor);
      return RESPUESTA_OK;
    });
  } catch (e: any) {
    // Otro pedido con el mismo uuid entró al mismo tiempo (índice único): la transacción se deshizo entera.
    if (esUnico(e) && (await ds.getRepository(RedRecibido).findOne({ where: { uuid: uuidNorm } }))) return RESPUESTA_DUPLICADO;
    throw e;
  }
}
