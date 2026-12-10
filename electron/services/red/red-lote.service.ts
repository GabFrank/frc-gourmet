import { createHash, randomUUID } from 'crypto';
import { EntityManager } from 'typeorm';
import { Empresa } from '../../../src/app/database/entities/sistema/empresa.entity';
import { RedEmpresaPar } from '../../../src/app/database/entities/red/red-convenios.entity';
import { RedVinculo } from '../../../src/app/database/entities/red/red-vinculo.entity';
import { RedLote, RedLoteEstado, RedLoteEvento, RedLoteItem } from '../../../src/app/database/entities/red/red-lote.entity';
import { encolar, RedErrorPermanente, registrarManejador } from './red-convenios.service';
import { anularDeudaDeLote, proponerDeuda } from './red-deuda.service';
import { aplicarCobroConsolidadoCpc, revertirCobroConsolidadoCpc } from '../../handlers/cuentas-por-cobrar.handler';
import { aHoraAsuncion, hashLote, javaLocalDateTime, montoPlano } from './contrato-hash';

/**
 * Red de convenios, G4 (#381): cierre mensual por lote, lado ACREEDORA (armar, proponer, recibir la respuesta).
 * Réplica de `CierreConvenioService` / `ConvenioLoteConciliador` de FRC Comercial (contrato-lote.md).
 *
 * PENDIENTE (ver /estacion/notas/red-g4-progreso.md): aplicar (cobro sin caja + deuda CONVENIO), lado empleadora,
 * anulación y manejadores LOTE_* en red-routes.
 */

export const LOTE_PROPUESTO = 'LOTE_PROPUESTO';
export const LOTE_OBSERVADO = 'LOTE_OBSERVADO';
export const LOTE_CONFIRMADO = 'LOTE_CONFIRMADO';
export const LOTE_APLICADO = 'LOTE_APLICADO';
export const LOTE_ANULACION_PEDIDA = 'LOTE_ANULACION_PEDIDA';
export const LOTE_ANULACION_RECHAZADA = 'LOTE_ANULACION_RECHAZADA';
export const LOTE_ANULADO = 'LOTE_ANULADO';

export class RedLoteError extends Error {}

const E = RedLoteEstado;
const ABIERTOS = [E.BORRADOR, E.PROPUESTO, E.OBSERVADO, E.CONFIRMADO];

/** UUID v3 (`UUID.nameUUIDFromBytes` de Java): MD5 del texto UTF-8 con versión 3 y variante IETF. */
export function uuidV3Java(nombre: string): string {
  const b = createHash('md5').update(nombre, 'utf8').digest();
  b[6] = (b[6] & 0x0f) | 0x30;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** uuid de la deuda CONVENIO de una versión del lote (contrato-lote.md). */
export function deudaUuidLote(loteUuid: string, version: number): string {
  return uuidV3Java(`convenio-lote-deuda:${loteUuid}:${version}`);
}

/** Rango [inicio, corte) del período mensual en hora local de Asunción, como `LocalDateTime.toString()`. */
export function rangoPeriodo(periodo: string): { inicio: string; corte: string } {
  const m = /^(\d{4})-(\d{2})$/.exec(periodo);
  if (!m) throw new RedLoteError('Período inválido (AAAA-MM)');
  const anio = Number(m[1]);
  const mes = Number(m[2]);
  if (mes < 1 || mes > 12) throw new RedLoteError('Período inválido (AAAA-MM)');
  const sig = mes === 12 ? { anio: anio + 1, mes: 1 } : { anio, mes: mes + 1 };
  return {
    inicio: javaLocalDateTime({ anio, mes, dia: 1, hora: 0, minuto: 0 }),
    corte: javaLocalDateTime({ anio: sig.anio, mes: sig.mes, dia: 1, hora: 0, minuto: 0 }),
  };
}

/** Clave comparable (AAAA-MM-DDTHH:mm:ss.SSS) de una fecha local en formato Java. */
function claveLocal(s: string): string {
  const [f, h = '00:00'] = s.split('T');
  const [hm, frac = '0'] = h.split('.');
  const p = hm.split(':');
  return `${f}T${p[0]}:${p[1]}:${p[2] ?? '00'}.${frac.padEnd(9, '0')}`;
}

/** Un created_at de la base (Date, o texto UTC de SQLite) al instante real. */
export function instanteDeBase(v: unknown): Date {
  if (v instanceof Date) return v;
  const s = String(v).trim();
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) return new Date(s);
  return new Date(s.replace(' ', 'T') + 'Z');
}

async function rucPropio(m: EntityManager): Promise<string> {
  const e = await m.getRepository(Empresa).findOne({ where: {}, order: { id: 'ASC' } as any });
  const ruc = (e?.ruc ?? '').trim();
  if (!ruc) throw new RedLoteError('Falta el RUC de la empresa en Configuración');
  return ruc;
}

async function evento(m: EntityManager, lote: RedLote, tipo: string, ant: string | null, nuevo: string | null,
  detalle: unknown, usuarioId: number | null): Promise<void> {
  await m.getRepository(RedLoteEvento).save(m.getRepository(RedLoteEvento).create({
    loteId: lote.id, version: lote.version, tipo, estadoAnterior: ant, estadoNuevo: nuevo,
    detalle: detalle == null ? null : JSON.stringify(detalle), usuarioId,
  }));
}

export interface CuotaCandidata {
  cuotaId: number;
  ventaId: number;
  fechaVenta: string;
  remanente: number;
  idRemoto: string;
  documento: string | null;
  nombre: string | null;
}

/**
 * Cuotas abiertas de CPC CREDITO_VENTA de clientes vinculados al par cuya venta cae en [inicio, corte) en hora de
 * Asunción (la venta de las 23:30 del último día del mes queda en ese mes aunque en UTC ya sea el siguiente).
 * Saca las cuotas que ya están en otro lote abierto o aplicado de esta instalación como acreedora.
 */
export async function cuotasDelPeriodo(m: EntityManager, empresaParId: number, inicio: string, corte: string): Promise<CuotaCandidata[]> {
  const pg = m.connection.options.type === 'postgres';
  const ph = (i: number) => (pg ? `$${i}` : '?');
  const filas: any[] = await m.query(
    `SELECT q.id AS cuota_id, q.monto AS monto, q.monto_cobrado AS cobrado, v.id AS venta_id, v.created_at AS venta_fecha,
            cv.id_remoto AS id_remoto, cv.documento_canonico AS documento, cv.nombre AS nombre
       FROM cuentas_por_cobrar_cuotas q
       JOIN cuentas_por_cobrar c ON c.id = q.cuenta_por_cobrar_id
       JOIN ventas v ON v.id = c.venta_id
       JOIN convenio_vinculo cv ON cv.cliente_id = c.cliente_id AND cv.empresa_par_id = ${ph(1)} AND cv.estado = 'VINCULADO'
      WHERE c.tipo = 'CREDITO_VENTA' AND c.estado = 'ACTIVO' AND q.estado IN ('PENDIENTE', 'PARCIAL')`,
    [empresaParId]);
  const desde = claveLocal(inicio);
  const hasta = claveLocal(corte);
  const enLote = new Set<number>((await m.createQueryBuilder(RedLoteItem, 'i')
    .innerJoin(RedLote, 'l', 'l.id = i.loteId')
    .where('l.rol = :rol AND l.estado IN (:...est) AND i.cuotaId IS NOT NULL', { rol: 'ACREEDORA', est: [...ABIERTOS, E.APLICADO, E.ANULACION_PEDIDA] })
    .select('i.cuotaId', 'c').getRawMany()).map((r: any) => Number(r.c)));
  const r: CuotaCandidata[] = [];
  for (const f of filas) {
    const local = aHoraAsuncion(instanteDeBase(f.venta_fecha));
    const fechaVenta = javaLocalDateTime(local);
    const k = claveLocal(fechaVenta);
    if (k < desde || k >= hasta) continue;
    const remanente = Math.round(Number(f.monto) - Number(f.cobrado || 0));
    if (remanente <= 0 || enLote.has(Number(f.cuota_id))) continue;
    r.push({ cuotaId: Number(f.cuota_id), ventaId: Number(f.venta_id), fechaVenta, remanente,
      idRemoto: String(f.id_remoto), documento: f.documento ?? null, nombre: f.nombre ?? null });
  }
  r.sort((a, b) => a.cuotaId - b.cuotaId);
  return r;
}

/** Saldo negativo del último lote aplicado del par que todavía no viajó como ARRASTRE. */
async function arrastrePendiente(m: EntityManager, empresaParId: number): Promise<RedLote | null> {
  const ult = await m.getRepository(RedLote).findOne({
    where: { empresaParId, rol: 'ACREEDORA', estado: E.APLICADO } as any, order: { id: 'DESC' } as any,
  });
  if (!ult || Number(ult.total) >= 0) return null;
  const usado = await m.getRepository(RedLoteItem).count({ where: { tipo: 'ARRASTRE', ajusteDe: ult.uuid } as any });
  return usado > 0 ? null : ult;
}

export function datosHash(l: RedLote, items: RedLoteItem[]) {
  return {
    uuid: l.uuid, version: l.version, rucAcreedora: l.rucAcreedora, rucEmpleadora: l.rucEmpleadora, tipo: l.tipo,
    periodo: l.periodo, inicio: l.inicio, corte: l.corte, monedaIso: l.monedaIso, total: montoPlano(Math.round(Number(l.total)), 0),
    items: items.map((i) => ({
      itemUuid: i.itemUuid, tipo: i.tipo, idRemoto: i.idRemoto ?? null, documento: i.documento ?? null, nombre: i.nombre ?? null,
      ventaCreditoId: i.ventaCreditoId ?? null, sucursalId: i.sucursalId ?? null, cuotaId: i.cuotaId ?? null,
      cuotaSucursalId: i.cuotaSucursalId ?? null, fechaVenta: i.fechaVenta ?? null,
      monto: montoPlano(Math.round(Number(i.monto)), 0), ajusteDe: i.ajusteDe ?? null,
    })),
  };
}

export function payloadLote(l: RedLote, items: RedLoteItem[]): Record<string, unknown> {
  const d = datosHash(l, items);
  return { ...d, idRemotoFuncionario: l.idRemotoFuncionario ?? null, hash: l.hash };
}

/**
 * Arma (o rearma, si sigue en BORRADOR) el lote MENSUAL del par para el período. No propone: deja BORRADOR.
 */
export async function armarLote(m: EntityManager, empresaParId: number, periodo: string, usuarioId: number | null): Promise<{ lote: RedLote; items: RedLoteItem[] }> {
  const par = await m.getRepository(RedEmpresaPar).findOne({ where: { id: empresaParId } });
  if (!par || !par.activo) throw new RedLoteError(`Empresa par inexistente o inactiva: ${empresaParId}`);
  const { inicio, corte } = rangoPeriodo(periodo);
  const repo = m.getRepository(RedLote);
  const previo = await repo.findOne({ where: { empresaParId, periodo, rol: 'ACREEDORA', tipo: 'MENSUAL' } as any, order: { id: 'DESC' } as any });
  if (previo && previo.estado !== E.BORRADOR && previo.estado !== E.ANULADO) {
    throw new RedLoteError(`Ya hay un lote ${previo.estado} de ${periodo} con esta empresa`);
  }
  const cuotas = await cuotasDelPeriodo(m, empresaParId, inicio, corte);
  const arr = await arrastrePendiente(m, empresaParId);
  let lote: RedLote;
  if (previo && previo.estado === E.BORRADOR) {
    lote = previo;
    await m.getRepository(RedLoteItem).delete({ loteId: lote.id });
  } else {
    lote = await repo.save(repo.create({
      uuid: randomUUID(), version: 1, rol: 'ACREEDORA', empresaParId, rucAcreedora: await rucPropio(m), rucEmpleadora: par.ruc,
      tipo: 'MENSUAL', periodo, inicio, corte, monedaIso: 'PYG', total: 0, estado: E.BORRADOR,
    }));
  }
  const irepo = m.getRepository(RedLoteItem);
  const nuevos: RedLoteItem[] = cuotas.map((c) => irepo.create({
    loteId: lote.id, itemUuid: randomUUID(), tipo: 'CONSUMO', idRemoto: c.idRemoto, documento: c.documento, nombre: c.nombre,
    ventaCreditoId: c.ventaId, sucursalId: null, cuotaId: c.cuotaId, cuotaSucursalId: null, fechaVenta: c.fechaVenta,
    monto: c.remanente, ajusteDe: null, estadoRevision: 'PENDIENTE',
  }));
  if (arr) {
    nuevos.push(irepo.create({ loteId: lote.id, itemUuid: randomUUID(), tipo: 'ARRASTRE', monto: Math.round(Number(arr.total)), ajusteDe: arr.uuid, estadoRevision: 'PENDIENTE' }));
  }
  const items = await irepo.save(nuevos);
  lote.total = items.reduce((s, i) => s + Math.round(Number(i.monto)), 0);
  lote.hash = hashLote(datosHash(lote, ordenados(items)));
  await repo.save(lote);
  await evento(m, lote, 'ARMADO', null, E.BORRADOR, { items: items.length, total: lote.total }, usuarioId);
  return { lote, items: ordenados(items) };
}

function ordenados(items: RedLoteItem[]): RedLoteItem[] {
  return [...items].sort((a, b) => (a.itemUuid < b.itemUuid ? -1 : a.itemUuid > b.itemUuid ? 1 : 0));
}

async function itemsDe(m: EntityManager, loteId: number): Promise<RedLoteItem[]> {
  return ordenados(await m.getRepository(RedLoteItem).find({ where: { loteId } }));
}

/** Propone (encola LOTE_PROPUESTO) un lote BORRADOR. */
export async function proponerLote(m: EntityManager, loteId: number, usuarioId: number | null): Promise<RedLote> {
  const lote = await m.getRepository(RedLote).findOne({ where: { id: loteId } });
  if (!lote || lote.rol !== 'ACREEDORA') throw new RedLoteError('Lote inexistente');
  if (lote.estado !== E.BORRADOR) throw new RedLoteError(`El lote está ${lote.estado}: solo se propone un BORRADOR`);
  const items = await itemsDe(m, lote.id);
  lote.hash = hashLote(datosHash(lote, items));
  lote.estado = E.PROPUESTO;
  await m.getRepository(RedLote).save(lote);
  await evento(m, lote, LOTE_PROPUESTO, E.BORRADOR, E.PROPUESTO, null, usuarioId);
  await encolar(m, lote.empresaParId, LOTE_PROPUESTO, payloadLote(lote, items));
  return lote;
}

/**
 * Acreedora recibe LOTE_OBSERVADO: saca los ítems observados, sube la versión y re-propone (v+1).
 * Una observación de otra versión se ignora.
 */
export async function recibirObservado(m: EntityManager, par: RedEmpresaPar, p: any): Promise<void> {
  const lote = await m.getRepository(RedLote).findOne({ where: { uuid: String(p.uuid), rol: 'ACREEDORA', empresaParId: par.id } as any });
  if (!lote) throw new RedLoteError(`Lote desconocido: ${p.uuid}`);
  if (Number(p.version) !== lote.version || lote.estado !== E.PROPUESTO) return;
  const obs = new Map<string, string>((p.items ?? []).map((x: any) => [String(x.itemUuid), String(x.motivo ?? '')]));
  const irepo = m.getRepository(RedLoteItem);
  const items = await itemsDe(m, lote.id);
  const quedan: RedLoteItem[] = [];
  for (const i of items) {
    if (obs.has(i.itemUuid)) await irepo.delete({ id: i.id });
    else quedan.push(i);
  }
  await evento(m, lote, LOTE_OBSERVADO, E.PROPUESTO, E.OBSERVADO, { items: [...obs.entries()] }, null);
  lote.version += 1;
  lote.total = quedan.reduce((s, i) => s + Math.round(Number(i.monto)), 0);
  lote.hash = hashLote(datosHash(lote, quedan));
  lote.estado = E.PROPUESTO;
  await m.getRepository(RedLote).save(lote);
  await evento(m, lote, LOTE_PROPUESTO, E.OBSERVADO, E.PROPUESTO, { version: lote.version }, null);
  await encolar(m, lote.empresaParId, LOTE_PROPUESTO, payloadLote(lote, quedan));
}

/**
 * Acreedora recibe LOTE_CONFIRMADO. Versión vieja: se ignora y se reenvía la vigente. Hash distinto: error.
 * Queda CONFIRMADO; aplicar (cobro sin caja + deuda CONVENIO) es otro paso (PENDIENTE G4).
 */
export async function recibirConfirmado(m: EntityManager, par: RedEmpresaPar, p: any): Promise<void> {
  const lote = await m.getRepository(RedLote).findOne({ where: { uuid: String(p.uuid), rol: 'ACREEDORA', empresaParId: par.id } as any });
  if (!lote) throw new RedLoteError(`Lote desconocido: ${p.uuid}`);
  if (lote.estado !== E.PROPUESTO) return;
  const items = await itemsDe(m, lote.id);
  if (Number(p.version) !== lote.version) {
    await encolar(m, lote.empresaParId, LOTE_PROPUESTO, payloadLote(lote, items));
    return;
  }
  if (String(p.hash) !== lote.hash) throw new RedErrorPermanente(`Hash de la confirmación distinto al del lote ${lote.uuid} v${lote.version}`);
  lote.estado = E.CONFIRMADO;
  await m.getRepository(RedLote).save(lote);
  await evento(m, lote, LOTE_CONFIRMADO, E.PROPUESTO, E.CONFIRMADO, null, null);
}

const qr = (m: EntityManager): any => (m as any).queryRunner ?? { manager: m };

/** Remanente actual de una cuota de CxC CREDITO_VENTA activa, o null si ya no se puede cobrar desde el lote. */
async function remanenteCuota(m: EntityManager, cuotaId: number): Promise<number | null> {
  const pg = m.connection.options.type === 'postgres';
  const f: any[] = await m.query(
    `SELECT q.monto AS monto, q.monto_cobrado AS cobrado, q.estado AS estado, c.estado AS cestado
       FROM cuentas_por_cobrar_cuotas q JOIN cuentas_por_cobrar c ON c.id = q.cuenta_por_cobrar_id WHERE q.id = ${pg ? '$1' : '?'}`, [cuotaId]);
  if (!f.length || f[0].cestado !== 'ACTIVO' || !['PENDIENTE', 'PARCIAL'].includes(f[0].estado)) return null;
  return Math.round(Number(f[0].monto) - Number(f[0].cobrado || 0));
}

/**
 * Acreedora aplica un lote CONFIRMADO (CierreConvenioService.aplicar de Comercial):
 * 1) revalida cada CONSUMO (cuota abierta y remanente ≥ monto: sin cobro posterior); si algo cambió, saca esos
 *    ítems, sube la versión y re-propone (devuelve el lote PROPUESTO);
 * 2) cobra cada cuota sin mover caja ni banco (fuente lógica CUENTA_EMPRESA: MovimientoCliente PAGO sin pago
 *    consolidado), guardando `movimiento_cliente_id` para poder reabrir;
 * 3) total > 0: deuda CONVENIO con uuid v3 `convenio-lote-deuda:<lote>:<version>` (DEUDA_PROPUESTA);
 *    total ≤ 0: sin deuda (el saldo viaja como ARRASTRE en el lote siguiente);
 * 4) LOTE_APLICADO {uuid, version, hash, deudaUuid}.
 */
export async function aplicarLote(m: EntityManager, loteId: number, usuarioId: number | null): Promise<RedLote> {
  const repo = m.getRepository(RedLote);
  const lote = await repo.findOne({ where: { id: loteId } });
  if (!lote || lote.rol !== 'ACREEDORA') throw new RedLoteError('Lote inexistente');
  if (lote.estado !== E.CONFIRMADO) throw new RedLoteError(`El lote está ${lote.estado}: solo se aplica uno CONFIRMADO`);
  const irepo = m.getRepository(RedLoteItem);
  const items = await itemsDe(m, lote.id);
  const cambiados: RedLoteItem[] = [];
  for (const i of items) {
    if (i.tipo !== 'CONSUMO' || i.cuotaId == null) continue;
    const rem = await remanenteCuota(m, i.cuotaId);
    if (rem == null || rem < Math.round(Number(i.monto))) cambiados.push(i);
  }
  if (cambiados.length) {
    for (const i of cambiados) await irepo.delete({ id: i.id });
    const quedan = items.filter((i) => !cambiados.includes(i));
    lote.version += 1;
    lote.total = quedan.reduce((s, i) => s + Math.round(Number(i.monto)), 0);
    lote.hash = hashLote(datosHash(lote, quedan));
    lote.estado = E.PROPUESTO;
    await repo.save(lote);
    await evento(m, lote, 'REVALIDADO', E.CONFIRMADO, E.PROPUESTO, { sacados: cambiados.map((i) => i.itemUuid), version: lote.version }, usuarioId);
    await encolar(m, lote.empresaParId, LOTE_PROPUESTO, payloadLote(lote, quedan));
    return lote;
  }
  const pg = m.connection.options.type === 'postgres';
  for (const i of items) {
    if (i.tipo !== 'CONSUMO' || i.cuotaId == null) continue;
    await aplicarCobroConsolidadoCpc(qr(m), i.cuotaId, Math.round(Number(i.monto)), 0, null as any, null, m.connection);
    const mov: any[] = await m.query(
      `SELECT id FROM movimientos_cliente WHERE cuenta_por_cobrar_cuota_id = ${pg ? '$1' : '?'} ORDER BY id DESC LIMIT 1`, [i.cuotaId]);
    i.movimientoClienteId = mov.length ? Number(mov[0].id) : null;
    await irepo.save(i);
  }
  lote.deudaUuid = null;
  if (Number(lote.total) > 0) {
    const uuid = deudaUuidLote(lote.uuid, lote.version);
    await proponerDeuda(m, {
      empresaParId: lote.empresaParId, rolPropio: 'ACREEDORA', tipo: 'CONVENIO', monedaIso: lote.monedaIso,
      monto: Math.round(Number(lote.total)), concepto: `Convenio ${lote.periodo} lote ${lote.uuid} v${lote.version}`,
      uuid, desdeLote: true,
    }, usuarioId);
    lote.deudaUuid = uuid;
  }
  lote.estado = E.APLICADO;
  lote.fechaAplicado = new Date().toISOString();
  await repo.save(lote);
  await evento(m, lote, LOTE_APLICADO, E.CONFIRMADO, E.APLICADO, { deudaUuid: lote.deudaUuid, total: lote.total }, usuarioId);
  await encolar(m, lote.empresaParId, LOTE_APLICADO, { uuid: lote.uuid, version: lote.version, hash: lote.hash, deudaUuid: lote.deudaUuid ?? null });
  return lote;
}

/** Reabre las cuotas cobradas por el lote (anulación): revierte el cobro de cada ítem CONSUMO. */
export async function reabrirCuotasLote(m: EntityManager, lote: RedLote): Promise<void> {
  const irepo = m.getRepository(RedLoteItem);
  for (const i of await itemsDe(m, lote.id)) {
    if (i.tipo !== 'CONSUMO' || i.cuotaId == null || i.movimientoClienteId == null) continue;
    await revertirCobroConsolidadoCpc(qr(m), i.cuotaId, Math.round(Number(i.monto)), null as any, null, m.connection);
    i.movimientoClienteId = null;
    await irepo.save(i);
  }
}

// ── Lado EMPLEADORA ─────────────────────────────────────────────────────────

/**
 * Empleadora recibe LOTE_PROPUESTO: recalcula el hash y el total (si no coinciden, error permanente) y guarda su
 * copia. Idempotente por (uuid, versión): una versión igual o menor a la que tiene se ignora; una mayor reemplaza
 * la copia (si todavía no está CONFIRMADO/APLICADO).
 * PENDIENTE G4: revisión RRHH (confirmar/observar), CONSUMO_CONVENIO en liquidación, deuda CONVENIO automática.
 */
export async function recibirPropuesto(m: EntityManager, par: RedEmpresaPar, p: any): Promise<void> {
  const version = Number(p.version);
  if (!p.uuid || !Number.isInteger(version) || version < 1) throw new RedErrorPermanente('Lote sin uuid o versión');
  if (String(p.monedaIso ?? '').toUpperCase() !== 'PYG') throw new RedErrorPermanente('Moneda del lote no soportada');
  if (String(p.rucAcreedora ?? '').trim() !== par.ruc.trim()) throw new RedErrorPermanente('El RUC acreedor del lote no es el de la empresa par');
  const items: any[] = Array.isArray(p.items) ? p.items : [];
  const datos = {
    uuid: String(p.uuid), version, rucAcreedora: String(p.rucAcreedora), rucEmpleadora: String(p.rucEmpleadora), tipo: p.tipo,
    periodo: String(p.periodo), inicio: String(p.inicio), corte: String(p.corte), monedaIso: 'PYG', total: p.total,
    items: items.map((i) => ({ ...i })),
  };
  let hash: string; let suma = 0n; let total: bigint;
  try {
    hash = hashLote(datos);
    for (const i of items) suma += BigInt(montoPlano(i.monto, 0));
    total = BigInt(montoPlano(p.total, 0));
  } catch (e: any) { throw new RedErrorPermanente(`Lote inválido: ${e?.message ?? e}`); }
  if (hash !== String(p.hash)) throw new RedErrorPermanente(`Hash del lote ${p.uuid} v${version} no coincide`);
  if (suma !== total) throw new RedErrorPermanente(`El total del lote ${p.uuid} no es la suma de sus ítems`);
  const repo = m.getRepository(RedLote);
  let lote = await repo.findOne({ where: { uuid: datos.uuid, rol: 'EMPLEADORA' } as any });
  if (lote && (lote.version >= version || ![E.PROPUESTO, E.OBSERVADO].includes(lote.estado))) return;
  const ant = lote?.estado ?? null;
  if (lote) {
    await m.getRepository(RedLoteItem).delete({ loteId: lote.id });
    Object.assign(lote, { version, total: Number(total), hash, estado: E.PROPUESTO, inicio: datos.inicio, corte: datos.corte, periodo: datos.periodo });
  } else {
    lote = repo.create({ uuid: datos.uuid, version, rol: 'EMPLEADORA', empresaParId: par.id, rucAcreedora: datos.rucAcreedora,
      rucEmpleadora: datos.rucEmpleadora, tipo: p.tipo === 'EGRESO' ? 'EGRESO' : 'MENSUAL', periodo: datos.periodo,
      idRemotoFuncionario: p.idRemotoFuncionario ?? null, inicio: datos.inicio, corte: datos.corte, monedaIso: 'PYG',
      total: Number(total), hash, estado: E.PROPUESTO });
  }
  lote = await repo.save(lote);
  const irepo = m.getRepository(RedLoteItem);
  await irepo.save(items.map((i) => irepo.create({
    loteId: lote!.id, itemUuid: String(i.itemUuid), tipo: i.tipo, idRemoto: i.idRemoto == null ? null : String(i.idRemoto),
    documento: i.documento ?? null, nombre: i.nombre ?? null, ventaCreditoId: i.ventaCreditoId ?? null, sucursalId: i.sucursalId ?? null,
    cuotaId: i.cuotaId ?? null, cuotaSucursalId: i.cuotaSucursalId ?? null, fechaVenta: i.fechaVenta ?? null,
    monto: Number(montoPlano(i.monto, 0)), ajusteDe: i.ajusteDe ?? null,
    // En la empleadora el idRemoto es el id local del funcionario.
    funcionarioLocalId: i.idRemoto != null && /^\d+$/.test(String(i.idRemoto)) ? Number(i.idRemoto) : null,
    estadoRevision: 'PENDIENTE',
  })));
  await evento(m, lote, LOTE_PROPUESTO, ant, E.PROPUESTO, { items: items.length }, null);
}

export interface RevisionItem { itemUuid: string; observar?: string | null; descuento?: boolean | null }

/**
 * Empleadora (RRHH) revisa un lote PROPUESTO. Con algún ítem observado → OBSERVADO y LOTE_OBSERVADO {uuid, version,
 * items:[{itemUuid, motivo}]}; si no → CONFIRMADO y LOTE_CONFIRMADO {uuid, version, hash}.
 * Al confirmar, `descuento_liquidacion` de cada CONSUMO = `descuento` explícito o, si no viene, la autorización
 * guardada en un RedVinculo del par con id_remoto = id local del funcionario (en la empleadora el vínculo se usa como
 * marca de autorización; cliente_id queda null). Sin autorización, el consumo queda para cobrar aparte.
 */
export async function revisarLote(m: EntityManager, loteId: number, revision: RevisionItem[], usuarioId: number | null): Promise<RedLote> {
  const repo = m.getRepository(RedLote);
  const lote = await repo.findOne({ where: { id: loteId } });
  if (!lote || lote.rol !== 'EMPLEADORA') throw new RedLoteError('Lote inexistente');
  if (lote.estado !== E.PROPUESTO) throw new RedLoteError(`El lote está ${lote.estado}: solo se revisa uno PROPUESTO`);
  const irepo = m.getRepository(RedLoteItem);
  const items = await itemsDe(m, lote.id);
  const porUuid = new Map(revision.map((r) => [String(r.itemUuid), r]));
  const observados = items.filter((i) => (porUuid.get(i.itemUuid)?.observar ?? '').trim());
  if (observados.length) {
    for (const i of observados) {
      i.estadoRevision = 'OBSERVADO';
      i.motivoObservacion = String(porUuid.get(i.itemUuid)!.observar).trim().slice(0, 300);
      await irepo.save(i);
    }
    lote.estado = E.OBSERVADO;
    await repo.save(lote);
    await evento(m, lote, LOTE_OBSERVADO, E.PROPUESTO, E.OBSERVADO, { items: observados.map((i) => i.itemUuid) }, usuarioId);
    await encolar(m, lote.empresaParId, LOTE_OBSERVADO, { uuid: lote.uuid, version: lote.version,
      items: observados.map((i) => ({ itemUuid: i.itemUuid, motivo: i.motivoObservacion })) });
    return lote;
  }
  for (const i of items) {
    i.estadoRevision = 'CONFIRMADO';
    const r = porUuid.get(i.itemUuid);
    if (i.tipo === 'CONSUMO' && i.funcionarioLocalId != null) {
      i.descuentoLiquidacion = r?.descuento != null ? !!r.descuento
        : (await m.getRepository(RedVinculo).count({ where: { empresaParId: lote.empresaParId, idRemoto: String(i.funcionarioLocalId), autorizacionDescuento: true } as any })) > 0;
    } else i.descuentoLiquidacion = false;
    await irepo.save(i);
  }
  lote.estado = E.CONFIRMADO;
  await repo.save(lote);
  await evento(m, lote, LOTE_CONFIRMADO, E.PROPUESTO, E.CONFIRMADO, null, usuarioId);
  await encolar(m, lote.empresaParId, LOTE_CONFIRMADO, { uuid: lote.uuid, version: lote.version, hash: lote.hash });
  return lote;
}

/** Empleadora recibe LOTE_APLICADO: su copia CONFIRMADA de esa versión pasa a APLICADO (con la deuda). */
export async function recibirAplicado(m: EntityManager, par: RedEmpresaPar, p: any): Promise<void> {
  const lote = await m.getRepository(RedLote).findOne({ where: { uuid: String(p.uuid), rol: 'EMPLEADORA', empresaParId: par.id } as any });
  if (!lote) throw new RedLoteError(`Lote desconocido: ${p.uuid}`);
  if (lote.estado === E.APLICADO) return;
  if (Number(p.version) !== lote.version || String(p.hash) !== lote.hash) throw new RedErrorPermanente(`LOTE_APLICADO de otra versión o hash del lote ${p.uuid}`);
  if (lote.estado !== E.CONFIRMADO) throw new RedLoteError(`El lote ${p.uuid} está ${lote.estado}: falta la confirmación`);
  const esperado = Number(lote.total) > 0 ? deudaUuidLote(lote.uuid, lote.version) : null;
  if ((p.deudaUuid ?? null) !== esperado) throw new RedErrorPermanente(`Deuda del lote ${p.uuid} distinta de la esperada`);
  lote.deudaUuid = esperado;
  lote.estado = E.APLICADO;
  lote.fechaAplicado = new Date().toISOString();
  await m.getRepository(RedLote).save(lote);
  await evento(m, lote, LOTE_APLICADO, E.CONFIRMADO, E.APLICADO, { deudaUuid: esperado }, null);
}

// ── Anulación de un lote APLICADO ───────────────────────────────────────────

/** Acreedora pide anular un lote APLICADO: ANULACION_PEDIDA y LOTE_ANULACION_PEDIDA. */
export async function pedirAnulacionLote(m: EntityManager, loteId: number, motivo: string | null, usuarioId: number | null): Promise<RedLote> {
  const lote = await m.getRepository(RedLote).findOne({ where: { id: loteId } });
  if (!lote || lote.rol !== 'ACREEDORA') throw new RedLoteError('Lote inexistente');
  if (lote.estado !== E.APLICADO) throw new RedLoteError(`El lote está ${lote.estado}: solo se anula uno APLICADO`);
  const problema = lote.deudaUuid ? await anularDeudaDeLote(m, lote.deudaUuid, motivo, true) : null;
  if (problema) throw new RedLoteError(`La deuda del lote ${problema}: no se puede anular`);
  lote.estado = E.ANULACION_PEDIDA;
  lote.motivo = motivo ? motivo.slice(0, 300) : null;
  await m.getRepository(RedLote).save(lote);
  await evento(m, lote, LOTE_ANULACION_PEDIDA, E.APLICADO, E.ANULACION_PEDIDA, { motivo }, usuarioId);
  await encolar(m, lote.empresaParId, LOTE_ANULACION_PEDIDA, { uuid: lote.uuid, version: lote.version, motivo: lote.motivo ?? null });
  return lote;
}

/**
 * Empleadora recibe LOTE_ANULACION_PEDIDA. Rechaza (LOTE_ANULACION_RECHAZADA) si la deuda tiene pagos o
 * compensaciones o si algún ítem está en una liquidación no anulada; si no, anula su deuda y responde LOTE_ANULADO.
 */
export async function recibirAnulacionPedida(m: EntityManager, par: RedEmpresaPar, p: any): Promise<void> {
  const lote = await m.getRepository(RedLote).findOne({ where: { uuid: String(p.uuid), rol: 'EMPLEADORA', empresaParId: par.id } as any });
  if (!lote) throw new RedLoteError(`Lote desconocido: ${p.uuid}`);
  if (lote.estado === E.ANULADO) {
    await encolar(m, lote.empresaParId, LOTE_ANULADO, { uuid: lote.uuid, version: lote.version });
    return;
  }
  if (lote.estado !== E.APLICADO && lote.estado !== E.CONFIRMADO) throw new RedLoteError(`El lote ${p.uuid} está ${lote.estado}`);
  const rechazar = async (motivo: string) => {
    await evento(m, lote, LOTE_ANULACION_RECHAZADA, lote.estado, lote.estado, { motivo }, null);
    await encolar(m, lote.empresaParId, LOTE_ANULACION_RECHAZADA, { uuid: lote.uuid, version: lote.version, motivo });
  };
  const enLiq: any[] = await m.query(
    `SELECT COUNT(*) AS n FROM red_lote_items i JOIN liquidaciones_sueldo l ON l.id = i.liquidacion_id
      WHERE i.lote_id = ${lote.id} AND l.estado <> 'ANULADA'`);
  if (Number(enLiq[0]?.n ?? 0) > 0) return rechazar('hay ítems en una liquidación de sueldo no anulada');
  const uuidDeuda = lote.deudaUuid ?? (Number(lote.total) > 0 ? deudaUuidLote(lote.uuid, lote.version) : null);
  if (uuidDeuda) {
    const problema = await anularDeudaDeLote(m, uuidDeuda, p.motivo ?? null);
    if (problema) return rechazar(`la deuda ${problema}`);
  }
  await m.getRepository(RedLoteItem).createQueryBuilder().update(RedLoteItem).set({ liquidacionId: null as any })
    .where('lote_id = :id', { id: lote.id }).execute();
  const ant = lote.estado;
  lote.estado = E.ANULADO;
  lote.motivo = p.motivo ? String(p.motivo).slice(0, 300) : null;
  await m.getRepository(RedLote).save(lote);
  await evento(m, lote, LOTE_ANULADO, ant, E.ANULADO, null, null);
  await encolar(m, lote.empresaParId, LOTE_ANULADO, { uuid: lote.uuid, version: lote.version });
}

/** Acreedora recibe LOTE_ANULADO: reabre las cuotas (revierte los cobros), anula la deuda y el lote. */
export async function recibirAnulado(m: EntityManager, par: RedEmpresaPar, p: any): Promise<void> {
  const lote = await m.getRepository(RedLote).findOne({ where: { uuid: String(p.uuid), rol: 'ACREEDORA', empresaParId: par.id } as any });
  if (!lote) throw new RedLoteError(`Lote desconocido: ${p.uuid}`);
  if (lote.estado === E.ANULADO) return;
  if (lote.estado !== E.ANULACION_PEDIDA) throw new RedErrorPermanente(`LOTE_ANULADO de un lote ${lote.estado}`);
  if (lote.deudaUuid) {
    const problema = await anularDeudaDeLote(m, lote.deudaUuid, lote.motivo ?? null);
    if (problema) throw new RedLoteError(`La deuda del lote ${problema}`);
  }
  await reabrirCuotasLote(m, lote);
  lote.estado = E.ANULADO;
  await m.getRepository(RedLote).save(lote);
  await evento(m, lote, LOTE_ANULADO, E.ANULACION_PEDIDA, E.ANULADO, null, null);
}

/** Acreedora recibe LOTE_ANULACION_RECHAZADA: el lote vuelve a APLICADO con el motivo. */
export async function recibirAnulacionRechazada(m: EntityManager, par: RedEmpresaPar, p: any): Promise<void> {
  const lote = await m.getRepository(RedLote).findOne({ where: { uuid: String(p.uuid), rol: 'ACREEDORA', empresaParId: par.id } as any });
  if (!lote || lote.estado !== E.ANULACION_PEDIDA) return;
  lote.estado = E.APLICADO;
  lote.motivo = `anulación rechazada: ${String(p.motivo ?? '')}`.slice(0, 300);
  await m.getRepository(RedLote).save(lote);
  await evento(m, lote, LOTE_ANULACION_RECHAZADA, E.ANULACION_PEDIDA, E.APLICADO, { motivo: p.motivo ?? null }, null);
}

// ── Liquidación de sueldo (empleadora): concepto CONSUMO_CONVENIO ─────────────

/**
 * Ítems CONSUMO confirmados de lotes EMPLEADORA (CONFIRMADO/APLICADO) de un funcionario con autorización de descuento
 * que todavía no están en otra liquidación: entran como CONSUMO_CONVENIO. Los marca con `liquidacion_id`.
 */
export async function reservarConsumosConvenio(m: EntityManager, funcionarioId: number, liquidacionId: number): Promise<RedLoteItem[]> {
  const items = await m.getRepository(RedLoteItem).createQueryBuilder('i')
    .innerJoin(RedLote, 'l', 'l.id = i.loteId')
    .where('l.rol = :rol AND l.estado IN (:...est)', { rol: 'EMPLEADORA', est: [E.CONFIRMADO, E.APLICADO] })
    .andWhere("i.tipo = 'CONSUMO' AND i.estadoRevision = 'CONFIRMADO' AND i.descuentoLiquidacion = :t", { t: true })
    .andWhere('i.funcionarioLocalId = :f AND (i.liquidacionId IS NULL OR i.liquidacionId = :lid)', { f: funcionarioId, lid: liquidacionId })
    .orderBy('i.id', 'ASC').getMany();
  if (items.length) await m.getRepository(RedLoteItem).update(items.map((i) => i.id), { liquidacionId });
  return items;
}

/** Libera los ítems de convenio reservados en una liquidación (regenerar, borrar el ítem, anular). */
export async function liberarConsumosConvenio(m: EntityManager, liquidacionId: number, itemId?: number): Promise<void> {
  const q = m.getRepository(RedLoteItem).createQueryBuilder().update(RedLoteItem).set({ liquidacionId: null as any })
    .where('liquidacion_id = :lid', { lid: liquidacionId });
  if (itemId != null) q.andWhere('id = :id', { id: itemId });
  await q.execute();
}

/** Registra los manejadores LOTE_* implementados hasta ahora en la recepción de la red. */
export function registrarManejadoresLote(): void {
  registrarManejador(LOTE_PROPUESTO, (m, par, _uuid, payload) => recibirPropuesto(m, par, payload));
  registrarManejador(LOTE_OBSERVADO, (m, par, _uuid, payload) => recibirObservado(m, par, payload));
  registrarManejador(LOTE_CONFIRMADO, (m, par, _uuid, payload) => recibirConfirmado(m, par, payload));
  registrarManejador(LOTE_APLICADO, (m, par, _uuid, payload) => recibirAplicado(m, par, payload));
  registrarManejador(LOTE_ANULACION_PEDIDA, (m, par, _uuid, payload) => recibirAnulacionPedida(m, par, payload));
  registrarManejador(LOTE_ANULACION_RECHAZADA, (m, par, _uuid, payload) => recibirAnulacionRechazada(m, par, payload));
  registrarManejador(LOTE_ANULADO, (m, par, _uuid, payload) => recibirAnulado(m, par, payload));
}

/** Lectura `convenioLoteEstado(uuids)`: estado y versión de cada lote conocido (del par, si se pasa). */
export async function convenioLoteEstado(m: EntityManager, uuids: string[], empresaParId?: number): Promise<{ uuid: string; version: number; estado: string; hash: string | null }[]> {
  if (!uuids.length) return [];
  const q = m.getRepository(RedLote).createQueryBuilder('l').where('l.uuid IN (:...u)', { u: uuids.slice(0, 200).map(String) });
  if (empresaParId != null) q.andWhere('l.empresaParId = :par', { par: empresaParId });
  const ls = await q.getMany();
  return ls.map((l) => ({ uuid: l.uuid, version: l.version, estado: l.estado, hash: l.hash ?? null }));
}
