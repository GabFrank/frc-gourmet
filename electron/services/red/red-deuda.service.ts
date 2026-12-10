import { randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { Empresa } from '../../../src/app/database/entities/sistema/empresa.entity';
import { RedEmpresaPar } from '../../../src/app/database/entities/red/red-convenios.entity';
import { RedDeuda, RedDeudaEstado, RedDeudaEvento, RedDeudaRol, RedDeudaTipo } from '../../../src/app/database/entities/red/red-deuda.entity';
import { Usuario } from '../../../src/app/database/entities/personas/usuario.entity';
import { encolar, RedErrorPermanente, registrarManejador } from './red-convenios.service';
import { escalaMoneda, hashDeuda, montoPlano, textoCanonico } from './contrato-hash';
import { RedLote } from '../../../src/app/database/entities/red/red-lote.entity';
import { deudaUuidLote } from './red-lote.service';
import { aplicarDeudaEnCuentas, monedaPorIso, revertirDeudaEnCuentas } from './red-deuda-cuentas';

/**
 * Red de convenios, G2a (#381): deudas entre empresas. Réplica del protocolo de `DeudaEmpresaService` de FRC
 * Comercial (F2a/F2b): mismos estados, mensajes, payload y hash. Ver docs/convenios/contrato-red.md.
 */

export const DEUDA_PROPUESTA = 'DEUDA_PROPUESTA';
export const DEUDA_CONFIRMADA = 'DEUDA_CONFIRMADA';
export const DEUDA_RECHAZADA = 'DEUDA_RECHAZADA';
export const DEUDA_ANULACION_PEDIDA = 'DEUDA_ANULACION_PEDIDA';
export const DEUDA_ANULADA = 'DEUDA_ANULADA';
export const DEUDA_REVERSION_PEDIDA = 'DEUDA_REVERSION_PEDIDA';

const TIPOS_PROPONIBLES = new Set<RedDeudaTipo>(['SALDO_INICIAL', 'PRESTAMO']);
const E = RedDeudaEstado;
const ABIERTOS = [E.PROPUESTO, E.ANULACION_PENDIENTE, E.CONFIRMADO];
const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;

export class RedDeudaError extends Error {}

/** `DeudaHash.montoValido`: mayor a cero y sin más decimales que la moneda. Devuelve el texto plano. */
export function montoValido(monto: unknown, iso: string): string {
  let txt: string;
  try {
    txt = montoPlano(monto as any, escalaMoneda(iso));
  } catch {
    throw new RedDeudaError(`El monto tiene más decimales que los de la moneda ${iso}`);
  }
  if (txt.startsWith('-') || /^0(\.0+)?$/.test(txt)) throw new RedDeudaError('El monto tiene que ser mayor a cero');
  return txt;
}

async function rucPropio(m: EntityManager): Promise<string> {
  const e = await m.getRepository(Empresa).findOne({ where: {}, order: { id: 'ASC' } as any });
  const ruc = (e?.ruc ?? '').trim();
  if (!ruc) throw new RedDeudaError('Falta el RUC de la empresa en Configuración: la red lo usa para identificarse');
  return ruc;
}

function hashDe(d: RedDeuda): string {
  return hashDeuda({
    uuid: d.uuid, tipo: d.tipo, rucAcreedora: d.rucAcreedora, rucDeudora: d.rucDeudora, monedaIso: d.monedaIso,
    monto: d.monto, fechaDocumento: d.fechaDocumento, fechaVencimiento: d.fechaVencimiento ?? null,
    cuotas: d.cuotas ?? null, interes: d.interes ?? null, concepto: d.concepto,
  });
}

/** Lo que viaja en DEUDA_PROPUESTA (mismo orden y forma que `DeudaEmpresaService.payload`). */
export function payloadDeuda(d: RedDeuda): Record<string, unknown> {
  return {
    uuid: d.uuid, tipo: d.tipo, rucAcreedora: d.rucAcreedora, rucDeudora: d.rucDeudora, monedaIso: d.monedaIso,
    monto: d.monto, fechaDocumento: d.fechaDocumento, fechaVencimiento: d.fechaVencimiento ?? null,
    cuotas: d.cuotas ?? null, interes: d.interes ?? null, concepto: d.concepto, hash: d.hashSha256,
  };
}

function mensaje(d: RedDeuda, motivo?: string | null): Record<string, unknown> {
  const p: Record<string, unknown> = { uuid: d.uuid, hash: d.hashSha256 };
  if (motivo != null) p['motivo'] = motivo;
  return p;
}

async function evento(m: EntityManager, deudaId: number, desde: string | null, hasta: string, origen: 'LOCAL' | 'PAR',
                      detalle?: string | null, mensajeUuid?: string | null, usuarioId?: number | null): Promise<void> {
  await m.getRepository(RedDeudaEvento).insert({
    deudaId, estadoDesde: desde, estadoHasta: hasta, origen,
    detalle: detalle == null ? null : String(detalle).slice(0, 500), mensajeUuid: mensajeUuid ?? null, usuarioId: usuarioId ?? null,
  });
}

async function cambiarEstado(m: EntityManager, d: RedDeuda, nuevo: RedDeudaEstado, origen: 'LOCAL' | 'PAR',
                             detalle?: string | null, mensajeUuid?: string | null, usuarioId?: number | null): Promise<void> {
  const anterior = d.estado;
  // Condicional a la versión leída: en SQLite no hay bloqueo de fila y dos acciones a la vez leerían el mismo estado.
  const r = await m.getRepository(RedDeuda).update({ id: d.id, version: d.version }, { estado: nuevo, version: d.version + 1 });
  if (r.affected === 0) throw new RedDeudaError(`La deuda ${d.uuid} cambió mientras tanto; volvé a cargarla`);
  d.estado = nuevo;
  d.version += 1;
  await evento(m, d.id, anterior, nuevo, origen, detalle, mensajeUuid, usuarioId);
}

/** Toma la deuda con bloqueo de fila en Postgres (en SQLite la escritura ya es en serie). */
async function bloquear(m: EntityManager, uuid: string): Promise<RedDeuda> {
  const qb = m.getRepository(RedDeuda).createQueryBuilder('d').where('d.uuid = :uuid', { uuid: String(uuid).toLowerCase() });
  if (m.connection.options.type === 'postgres') qb.setLock('pessimistic_write');
  const d = await qb.getOne();
  if (!d) throw new RedDeudaError(`No existe la deuda ${uuid}`);
  return d;
}

async function parActiva(m: EntityManager, empresaParId: number): Promise<RedEmpresaPar> {
  const par = await m.getRepository(RedEmpresaPar).findOne({ where: { id: empresaParId } });
  if (!par || !par.activo) throw new RedDeudaError(`Empresa par inexistente o inactiva: ${empresaParId}`);
  return par;
}

async function registrarError(m: EntityManager, d: RedDeuda, msg: string): Promise<void> {
  console.warn(`[red-convenios] deuda ${d.uuid} no aplicada: ${msg}`);
  await m.getRepository(RedDeuda).update({ id: d.id }, { errorAplicacion: msg.slice(0, 500) });
  d.errorAplicacion = msg;
}

/** Aplica una deuda CONFIRMADO en las cuentas de Gourmet. Si falta algo, queda CONFIRMADO con el error a la vista. */
async function aplicarInterno(m: EntityManager, d: RedDeuda, autor: Usuario | null, usuarioId?: number | null): Promise<void> {
  if (d.cuentaPorCobrarId != null || d.cuentaPorPagarId != null) {
    if (d.estado !== E.APLICADO) await cambiarEstado(m, d, E.APLICADO, 'LOCAL', null, null, usuarioId);
    return;
  }
  // Reserva la deuda antes de crear las cuentas: una segunda aplicación a la vez no crea otra CxC/CxP.
  const reserva = await m.createQueryBuilder().update(RedDeuda).set({ version: d.version + 1 })
    .where('id = :id AND version = :v AND cuenta_por_cobrar_id IS NULL AND cuenta_por_pagar_id IS NULL', { id: d.id, v: d.version })
    .execute();
  if (reserva.affected === 0) throw new RedDeudaError(`La deuda ${d.uuid} ya se está aplicando`);
  d.version += 1;
  const par = await m.getRepository(RedEmpresaPar).findOneOrFail({ where: { id: d.empresaParId } });
  const r = await aplicarDeudaEnCuentas(m, d, par, autor);
  if ('error' in r) return registrarError(m, d, r.error);
  await m.getRepository(RedDeuda).update({ id: d.id }, {
    cuentaPorCobrarId: r.cuentaPorCobrarId ?? null, cuentaPorPagarId: r.cuentaPorPagarId ?? null,
    cotizacionAplicada: r.cotizacion, errorAplicacion: null,
  });
  Object.assign(d, { cuentaPorCobrarId: r.cuentaPorCobrarId ?? null, cuentaPorPagarId: r.cuentaPorPagarId ?? null });
  await cambiarEstado(m, d, E.APLICADO, 'LOCAL', null, null, usuarioId);
}

/** En la árbitra: revierte lo aplicado y deja la deuda ANULADO. Con pagos o cobros hechos, error permanente. */
async function revertirAplicada(m: EntityManager, d: RedDeuda, mensajeUuid: string | null, motivo?: string | null): Promise<void> {
  const problema = await revertirDeudaEnCuentas(m, d);
  if (problema) throw new RedErrorPermanente(`La deuda ${d.uuid} ${problema}: no se revierte hasta anularlos`);
  await cambiarEstado(m, d, E.ANULADO, 'PAR', 'revertida por descuadre' + (motivo ? `: ${motivo}` : ''), mensajeUuid, null);
}

/**
 * G4: anula localmente la deuda CONVENIO de un lote (anulación del lote acordada por LOTE_ANULACION_PEDIDA/ANULADO).
 * Devuelve el problema (texto) si no se puede: compensaciones vigentes, pagos o cobros hechos. Sin deuda: null.
 */
export async function anularDeudaDeLote(m: EntityManager, uuid: string, motivo: string | null, soloVerificar = false): Promise<string | null> {
  const d = await m.getRepository(RedDeuda).findOne({ where: { uuid } });
  if (!d || d.estado === E.ANULADO || d.estado === E.RECHAZADO) return null;
  const comp: any[] = await m.query(
    `SELECT COUNT(*) AS n FROM red_compensacion_items i JOIN red_compensaciones c ON c.id = i.compensacion_id
      WHERE i.deuda_id = ${d.id} AND c.estado NOT IN ('ANULADO', 'RECHAZADO', 'RETIRADO')`);
  if (Number(comp[0]?.n ?? 0) > 0) return 'tiene compensaciones vigentes';
  if (d.estado === E.APLICADO) {
    if (soloVerificar) {
      const t: any[] = await m.query(
        `SELECT COALESCE((SELECT monto_pagado FROM cuentas_por_pagar WHERE id = ${d.cuentaPorPagarId ?? 0}), 0) AS p,
                COALESCE((SELECT monto_cobrado FROM cuentas_por_cobrar WHERE id = ${d.cuentaPorCobrarId ?? 0}), 0) AS c`);
      return Number(t[0]?.p ?? 0) > 0.005 || Number(t[0]?.c ?? 0) > 0.005 ? 'tiene pagos o cobros' : null;
    }
    const problema = await revertirDeudaEnCuentas(m, d);
    if (problema) return problema;
  }
  if (!soloVerificar) await cambiarEstado(m, d, E.ANULADO, 'LOCAL', 'anulación del lote' + (motivo ? `: ${motivo}` : ''), null, null);
  return null;
}

// ── Operaciones locales (administración, RED_CONVENIOS_ADMIN) ───────────────

export interface PropuestaDeuda {
  empresaParId: number;
  rolPropio: RedDeudaRol;
  tipo: RedDeudaTipo;
  monedaIso: string;
  monto: number | string;
  fechaDocumento?: string | null;
  fechaVencimiento?: string | null;
  cuotas?: number | null;
  interes?: number | string | null;
  concepto: string;
  forzar?: boolean;
  /** G4: uuid fijo de la deuda CONVENIO de un lote (deudaUuidLote). Solo con `desdeLote`. */
  uuid?: string | null;
  /** G4: la propone el lote de cierre; habilita el tipo CONVENIO. */
  desdeLote?: boolean;
}

export async function proponerDeuda(m: EntityManager, p: PropuestaDeuda, usuarioId: number | null): Promise<RedDeuda> {
  const par = await parActiva(m, p.empresaParId);
  if (p.rolPropio !== 'ACREEDORA' && p.rolPropio !== 'DEUDORA') throw new RedDeudaError('El rol tiene que ser ACREEDORA o DEUDORA');
  if (!TIPOS_PROPONIBLES.has(p.tipo) && !(p.desdeLote && p.tipo === 'CONVENIO')) throw new RedDeudaError(`Tipo de deuda no válido: ${p.tipo}`);
  const iso = String(p.monedaIso ?? '').trim().toUpperCase();
  if (!(await monedaPorIso(m, iso))) throw new RedDeudaError(`La moneda ${iso} no existe en este sistema`);
  const monto = montoValido(p.monto, iso);
  const concepto = textoCanonico(p.concepto);
  if (!concepto) throw new RedDeudaError('Falta el concepto');
  if (concepto.length > 500) throw new RedDeudaError('El concepto es demasiado largo (500 caracteres como mucho)');
  const fDoc = p.fechaDocumento || new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Asuncion' });
  if (!FECHA_RE.test(fDoc)) throw new RedDeudaError('Fecha del documento inválida (AAAA-MM-DD)');
  if (p.fechaVencimiento && !FECHA_RE.test(p.fechaVencimiento)) throw new RedDeudaError('Fecha de vencimiento inválida (AAAA-MM-DD)');
  if (p.cuotas != null && (!Number.isInteger(p.cuotas) || p.cuotas <= 0)) throw new RedDeudaError('Las cuotas tienen que ser un entero mayor a cero');
  const interes = p.interes == null || p.interes === '' ? null : montoPlano(p.interes as any, 4, 'HALF_UP');
  if (!p.forzar && !p.desdeLote) {
    const abiertas = await m.getRepository(RedDeuda).createQueryBuilder('d')
      .where('d.empresaParId = :par AND d.tipo = :tipo AND d.monedaIso = :iso AND d.monto = :monto AND d.estado IN (:...est)',
        { par: par.id, tipo: p.tipo, iso, monto, est: ABIERTOS }).getCount();
    if (abiertas > 0) throw new RedDeudaError('Ya hay una deuda abierta igual con esta empresa. Si es otra distinta, volvé a proponerla con «forzar».');
  }
  const propio = await rucPropio(m);
  const d = m.getRepository(RedDeuda).create({
    uuid: (p.desdeLote && p.uuid) ? p.uuid : randomUUID(), empresaParId: par.id, rolPropio: p.rolPropio,
    rucAcreedora: p.rolPropio === 'ACREEDORA' ? propio : par.ruc,
    rucDeudora: p.rolPropio === 'ACREEDORA' ? par.ruc : propio,
    tipo: p.tipo, monedaIso: iso, monto, fechaDocumento: fDoc, fechaVencimiento: p.fechaVencimiento || null,
    cuotas: p.cuotas ?? null, interes, concepto, estado: E.PROPUESTO, propuestoPor: 'PROPIO', version: 0, usuarioId,
  });
  d.hashSha256 = hashDe(d);
  const g = await m.getRepository(RedDeuda).save(d);
  await evento(m, g.id, null, E.PROPUESTO, 'LOCAL', null, null, usuarioId);
  await encolar(m, par.id, DEUDA_PROPUESTA, payloadDeuda(g));
  return g;
}

/** La árbitra (la que no propuso) confirma: aplica en Gourmet y le avisa a la otra. */
export async function confirmarDeuda(m: EntityManager, uuid: string, autor: Usuario | null, usuarioId: number | null): Promise<RedDeuda> {
  const d = await bloquear(m, uuid);
  if (d.propuestoPor !== 'PAR') throw new RedDeudaError('La confirma la otra empresa: esta la propuso');
  if (d.estado !== E.PROPUESTO) throw new RedDeudaError(`No se puede confirmar una deuda en estado ${d.estado}`);
  await cambiarEstado(m, d, E.CONFIRMADO, 'LOCAL', null, null, usuarioId);
  // La confirmación sale aunque falle la aplicación local: si no, la otra empresa queda en PROPUESTO para siempre.
  await encolar(m, d.empresaParId, DEUDA_CONFIRMADA, mensaje(d));
  // Con transacción, un savepoint deshace lo que la aplicación alcanzó a escribir antes de fallar.
  const qr = m.queryRunner?.isTransactionActive ? m.queryRunner : null;
  const versionAntes = d.version;
  if (qr) await qr.query('SAVEPOINT red_deuda_aplicar');
  try {
    await aplicarInterno(m, d, autor, usuarioId);
    if (qr) await qr.query('RELEASE SAVEPOINT red_deuda_aplicar');
  } catch (e: any) {
    if (e instanceof RedDeudaError) throw e;
    if (qr) { await qr.query('ROLLBACK TO SAVEPOINT red_deuda_aplicar'); d.version = versionAntes; }
    await registrarError(m, d, String(e?.message || e));
  }
  return d;
}

export async function rechazarDeuda(m: EntityManager, uuid: string, motivo: string | null, usuarioId: number | null): Promise<RedDeuda> {
  const d = await bloquear(m, uuid);
  if (d.propuestoPor !== 'PAR') throw new RedDeudaError('La rechaza la otra empresa: esta la propuso (pedí la anulación)');
  if (d.estado !== E.PROPUESTO) throw new RedDeudaError(`No se puede rechazar una deuda en estado ${d.estado}`);
  await cambiarEstado(m, d, E.RECHAZADO, 'LOCAL', motivo, null, usuarioId);
  await encolar(m, d.empresaParId, DEUDA_RECHAZADA, mensaje(d, motivo));
  return d;
}

/** La proponente pide anular; decide la árbitra. */
export async function pedirAnulacionDeuda(m: EntityManager, uuid: string, motivo: string | null, usuarioId: number | null): Promise<RedDeuda> {
  const d = await bloquear(m, uuid);
  if (d.propuestoPor !== 'PROPIO') throw new RedDeudaError('La propuso la otra empresa: rechazala en vez de anularla');
  if (d.estado !== E.PROPUESTO) throw new RedDeudaError(`Solo se puede pedir la anulación de una deuda PROPUESTO (está ${d.estado})`);
  await cambiarEstado(m, d, E.ANULACION_PENDIENTE, 'LOCAL', motivo, null, usuarioId);
  await encolar(m, d.empresaParId, DEUDA_ANULACION_PEDIDA, mensaje(d, motivo));
  return d;
}

/** Salida de un DESCUADRE: se le pide a la árbitra que revierta lo suyo; su DEUDA_ANULADA deja esta en ANULADO. */
export async function resolverDescuadreDeuda(m: EntityManager, uuid: string, motivo: string, usuarioId: number | null): Promise<RedDeuda> {
  const d = await bloquear(m, uuid);
  if (d.estado !== E.DESCUADRE) throw new RedDeudaError(`Solo se resuelve una deuda en DESCUADRE (está ${d.estado})`);
  const mot = String(motivo ?? '').trim();
  if (!mot) throw new RedDeudaError('Indicá el motivo para pedir la reversión');
  await evento(m, d.id, E.DESCUADRE, E.DESCUADRE, 'LOCAL', `reversión pedida: ${mot}`, null, usuarioId);
  await encolar(m, d.empresaParId, DEUDA_REVERSION_PEDIDA, mensaje(d, mot));
  return d;
}

/** Reintenta aplicar una deuda CONFIRMADO que quedó con error (p. ej. faltaba el cliente o el proveedor del par). */
export async function aplicarDeuda(m: EntityManager, uuid: string, autor: Usuario | null, usuarioId: number | null): Promise<RedDeuda> {
  const d = await bloquear(m, uuid);
  if (d.estado !== E.CONFIRMADO) throw new RedDeudaError(`Solo se aplica una deuda CONFIRMADO (está ${d.estado})`);
  await aplicarInterno(m, d, autor, usuarioId);
  return d;
}

export async function listarDeudas(ds: DataSource, empresaParId?: number | null, estado?: string | null): Promise<RedDeuda[]> {
  const where: any = {};
  if (empresaParId) where.empresaParId = empresaParId;
  if (estado) where.estado = estado;
  return ds.getRepository(RedDeuda).find({ where, order: { id: 'DESC' }, take: 500 });
}

/** Saldo por moneda desde los documentos APLICADO: positivo = nos deben. Suma en texto exacto (BigInt). */
export async function saldoDeudas(ds: DataSource, empresaParId: number): Promise<{ monedaIso: string; saldo: string }[]> {
  const filas = await ds.getRepository(RedDeuda).find({ where: { empresaParId, estado: E.APLICADO } });
  const por = new Map<string, bigint>();
  for (const d of filas) {
    const esc = escalaMoneda(d.monedaIso);
    const v = BigInt(d.monto.replace('.', ''));
    por.set(d.monedaIso, (por.get(d.monedaIso) ?? 0n) + (d.rolPropio === 'ACREEDORA' ? v : -v));
    void esc;
  }
  return [...por.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([monedaIso, v]) => {
    const esc = escalaMoneda(monedaIso);
    const neg = v < 0n;
    let s = (neg ? -v : v).toString();
    if (esc > 0) { s = s.padStart(esc + 1, '0'); s = `${s.slice(0, -esc)}.${s.slice(-esc)}`; }
    return { monedaIso, saldo: (neg ? '-' : '') + s };
  });
}

// ── Mensajes de la empresa par ──────────────────────────────────────────────

const texto = (p: any, campo: string): string | null => (p && p[campo] != null ? String(p[campo]) : null);

async function recibirPropuesta(m: EntityManager, par: RedEmpresaPar, mensajeUuid: string, p: any, existente: RedDeuda | null, autor: Usuario): Promise<void> {
  const uuid = String(texto(p, 'uuid')).toLowerCase();
  const rucAcr = texto(p, 'rucAcreedora');
  const rucDeu = texto(p, 'rucDeudora');
  const propio = await rucPropio(m).catch(() => { throw new RedErrorPermanente('Esta empresa no tiene RUC configurado'); });
  const somosAcreedora = propio === rucAcr && par.ruc === rucDeu;
  const somosDeudora = propio === rucDeu && par.ruc === rucAcr;
  if (!somosAcreedora && !somosDeudora) throw new RedErrorPermanente('Los RUC de la deuda no son los de estas dos empresas');
  const tipo = texto(p, 'tipo') as RedDeudaTipo;
  // CONVENIO (G4): solo si es la deuda de un lote de cierre conocido (uuid = deudaUuidLote(lote, versión)).
  const deLote = tipo === 'CONVENIO' ? await loteDeDeudaConvenio(m, par.id, uuid) : null;
  if (!TIPOS_PROPONIBLES.has(tipo) && !deLote) throw new RedErrorPermanente(`Tipo de deuda no válido: ${tipo}`);
  const iso = String(texto(p, 'monedaIso') ?? '').toUpperCase();
  let monto: string;
  try {
    monto = montoValido(texto(p, 'monto'), iso);
  } catch (e: any) {
    throw new RedErrorPermanente(`Monto inválido: ${e?.message}`);
  }
  const fDoc = texto(p, 'fechaDocumento');
  const fVen = texto(p, 'fechaVencimiento');
  if (!fDoc || !FECHA_RE.test(fDoc) || (fVen && !FECHA_RE.test(fVen))) throw new RedErrorPermanente('Fechas inválidas');
  const cuotas = p.cuotas == null ? null : Number(p.cuotas);
  if (cuotas != null && !Number.isInteger(cuotas)) throw new RedErrorPermanente('Cuotas inválidas');
  let interes: string | null = null;
  try {
    interes = texto(p, 'interes') == null ? null : montoPlano(String(texto(p, 'interes')), 4, 'HALF_UP');
  } catch {
    throw new RedErrorPermanente('Interés inválido');
  }
  const concepto = textoCanonico(texto(p, 'concepto'));
  if (concepto.length > 500) throw new RedErrorPermanente('Concepto demasiado largo');
  const nueva = m.getRepository(RedDeuda).create({
    uuid, empresaParId: par.id, rolPropio: somosAcreedora ? 'ACREEDORA' : 'DEUDORA', rucAcreedora: rucAcr!, rucDeudora: rucDeu!,
    tipo, monedaIso: iso, monto, fechaDocumento: fDoc, fechaVencimiento: fVen, cuotas, interes,
    concepto, estado: E.PROPUESTO, propuestoPor: 'PAR', version: 0, usuarioId: null,
  });
  nueva.hashSha256 = hashDe(nueva);
  if (nueva.hashSha256 !== texto(p, 'hash')) throw new RedErrorPermanente('El hash de la deuda no coincide con sus datos');
  if (existente) {
    if (existente.hashSha256 !== nueva.hashSha256) throw new RedErrorPermanente(`Ya existe la deuda ${uuid} con otros datos`);
    return; // reenvío de la misma propuesta
  }
  const g = await m.getRepository(RedDeuda).save(nueva);
  await evento(m, g.id, null, E.PROPUESTO, 'PAR', null, mensajeUuid, null);
  if (!(await monedaPorIso(m, iso))) {
    await cambiarEstado(m, g, E.RECHAZADO, 'LOCAL', `moneda no disponible: ${iso}`, null, null);
    await encolar(m, par.id, DEUDA_RECHAZADA, mensaje(g, `moneda no disponible: ${iso}`));
    return;
  }
  // G4: la deuda CONVENIO de un lote confirmado se confirma sola si el monto es el total del lote.
  if (deLote && Math.round(Number(monto)) === Math.round(Number(deLote.total))) await confirmarDeuda(m, uuid, autor, null);
  void autor;
}

/** Lote EMPLEADORA del par cuya deuda CONVENIO es `uuid` (confirmado o aplicado). */
async function loteDeDeudaConvenio(m: EntityManager, parId: number, uuid: string): Promise<RedLote | null> {
  const ls = await m.getRepository(RedLote).find({ where: { empresaParId: parId, rol: 'EMPLEADORA' } as any });
  return ls.find((l) => ['CONFIRMADO', 'APLICADO'].includes(l.estado) && deudaUuidLote(l.uuid, l.version) === uuid) ?? null;
}

/**
 * Procesa un mensaje DEUDA_* de la empresa par autenticada, dentro de la recepción. `RedErrorPermanente` cuando
 * reintentar no lo arregla; cualquier otro error, la otra empresa reintenta (p. ej. una confirmación que se adelantó
 * a la propuesta).
 */
export async function recibirDeuda(m: EntityManager, par: RedEmpresaPar, mensajeUuid: string, tipo: string, p: any, autor: Usuario): Promise<void> {
  const uuidTxt = texto(p, 'uuid');
  if (!uuidTxt) throw new RedErrorPermanente('Falta el uuid de la deuda');
  const uuid = uuidTxt.toLowerCase();
  const qb = m.getRepository(RedDeuda).createQueryBuilder('d').where('d.uuid = :uuid', { uuid });
  if (m.connection.options.type === 'postgres') qb.setLock('pessimistic_write');
  const existe = await qb.getOne();
  if (existe && existe.empresaParId !== par.id) throw new RedErrorPermanente(`La deuda ${uuid} no es de esta empresa`);
  if (tipo === DEUDA_PROPUESTA) return recibirPropuesta(m, par, mensajeUuid, p, existe, autor);
  if (!existe) throw new Error(`Todavía no tengo la deuda ${uuid}; reintentar`);
  const d = existe;
  const estado = d.estado;
  const motivo = texto(p, 'motivo');
  // Cada mensaje lo manda un solo rol: la árbitra confirma, rechaza y anula; la proponente pide anular.
  const deLaArbitra = tipo === DEUDA_CONFIRMADA || tipo === DEUDA_RECHAZADA || (tipo === DEUDA_ANULADA && estado !== E.DESCUADRE);
  if (deLaArbitra && d.propuestoPor !== 'PROPIO') throw new RedErrorPermanente(`${tipo} lo manda la empresa que no propuso la deuda ${uuid}`);
  if (tipo === DEUDA_ANULACION_PEDIDA && d.propuestoPor !== 'PAR') throw new RedErrorPermanente(`${tipo} lo manda la empresa que propuso la deuda ${uuid}`);
  switch (tipo) {
    case DEUDA_CONFIRMADA:
      if (d.hashSha256 !== texto(p, 'hash')) {
        await cambiarEstado(m, d, E.DESCUADRE, 'PAR', 'La otra empresa confirmó con datos distintos (hash)', mensajeUuid);
        return;
      }
      if (estado === E.PROPUESTO || estado === E.ANULACION_PENDIENTE) {
        await cambiarEstado(m, d, E.CONFIRMADO, 'PAR', estado === E.ANULACION_PENDIENTE
          ? 'anulación rechazada: la otra empresa ya había confirmado' : null, mensajeUuid);
        await aplicarInterno(m, d, autor, null);
      } else if (estado === E.RECHAZADO || estado === E.ANULADO) {
        await cambiarEstado(m, d, E.DESCUADRE, 'PAR', `Llegó una confirmación sobre una deuda ${estado}`, mensajeUuid);
      }
      return;
    case DEUDA_RECHAZADA:
      if (estado === E.PROPUESTO || estado === E.ANULACION_PENDIENTE) await cambiarEstado(m, d, E.RECHAZADO, 'PAR', motivo, mensajeUuid);
      else if (estado !== E.RECHAZADO) await evento(m, d.id, estado, estado, 'PAR', `rechazo ignorado: la deuda está ${estado}`, mensajeUuid);
      return;
    case DEUDA_ANULACION_PEDIDA:
      if (estado === E.PROPUESTO) {
        await cambiarEstado(m, d, E.ANULADO, 'PAR', motivo, mensajeUuid);
        await encolar(m, par.id, DEUDA_ANULADA, mensaje(d, motivo));
      } else if (estado === E.CONFIRMADO || estado === E.APLICADO) {
        await evento(m, d.id, estado, estado, 'PAR', 'anulación rechazada: ya confirmada', mensajeUuid);
        await encolar(m, par.id, DEUDA_CONFIRMADA, mensaje(d));
      } else if (estado === E.ANULADO) {
        await encolar(m, par.id, DEUDA_ANULADA, mensaje(d));
      } else if (estado === E.RECHAZADO) {
        await encolar(m, par.id, DEUDA_RECHAZADA, mensaje(d));
      }
      return;
    case DEUDA_REVERSION_PEDIDA:
      if (estado === E.CONFIRMADO || estado === E.APLICADO) {
        await revertirAplicada(m, d, mensajeUuid, motivo);
        await encolar(m, par.id, DEUDA_ANULADA, mensaje(d, 'revertida por descuadre'));
      } else if (estado === E.ANULADO || estado === E.RECHAZADO) {
        await encolar(m, par.id, DEUDA_ANULADA, mensaje(d));
      } else {
        await evento(m, d.id, estado, estado, 'PAR', `reversión ignorada: la deuda está ${estado}`, mensajeUuid);
      }
      return;
    case DEUDA_ANULADA:
      if (estado === E.DESCUADRE) {
        await cambiarEstado(m, d, E.ANULADO, 'PAR', 'la otra empresa revirtió lo aplicado', mensajeUuid);
        return;
      }
      if (estado === E.PROPUESTO || estado === E.ANULACION_PENDIENTE) await cambiarEstado(m, d, E.ANULADO, 'PAR', motivo, mensajeUuid);
      else if (estado !== E.ANULADO) await evento(m, d.id, estado, estado, 'PAR', `anulación ignorada: la deuda está ${estado}`, mensajeUuid);
      return;
    default:
      throw new RedErrorPermanente(`Tipo de envío no soportado: ${tipo}`);
  }
}

/** Registra los manejadores DEUDA_* en la recepción de la red. */
export function registrarManejadoresDeuda(): void {
  for (const t of [DEUDA_PROPUESTA, DEUDA_CONFIRMADA, DEUDA_RECHAZADA, DEUDA_ANULACION_PEDIDA, DEUDA_ANULADA, DEUDA_REVERSION_PEDIDA]) {
    registrarManejador(t, (m, par, uuid, payload, autor) => recibirDeuda(m, par, uuid, t, payload, autor));
  }
}
