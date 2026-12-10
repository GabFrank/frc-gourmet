import { randomUUID } from 'crypto';
import { EntityManager } from 'typeorm';
import { RedEmpresaPar } from '../../../src/app/database/entities/red/red-convenios.entity';
import { RedDeuda, RedDeudaEstado } from '../../../src/app/database/entities/red/red-deuda.entity';
import { RedCompensacion, RedCompensacionItem, RedCompEstado } from '../../../src/app/database/entities/red/red-compensacion.entity';
import { encolar, RedErrorPermanente } from './red-convenios.service';
import { hashCompensacion, montoPlano } from './contrato-hash';
import { saldoAbierto } from './red-movimiento.service';
import { reservada } from './red-compensacion-reservas';

/**
 * Red de convenios, G2c (#381): compensación de saldos cruzados. Espejo de `CompensacionService` de FRC Comercial.
 * BORRADOR: proponer, recibir COMP_PROPUESTA, confirmar y rechazar. Falta retiro, anulación, aplicar y manejadores.
 */

export const COMP_PROPUESTA = 'COMP_PROPUESTA';
export const COMP_CONFIRMADA = 'COMP_CONFIRMADA';
export const COMP_RECHAZADA = 'COMP_RECHAZADA';

const S = RedCompEstado;
export class RedCompError extends Error {}

const cent = (s: string): bigint => BigInt(montoPlano(s, 2, 'HALF_UP').replace('.', ''));
const txt = (c: bigint): string => { const n = c < 0n ? -c : c; const r = `${n / 100n}.${String(n % 100n).padStart(2, '0')}`; return c < 0n ? `-${r}` : r; };
const rucPropio = (d: RedDeuda): string => (d.rolPropio === 'ACREEDORA' ? d.rucAcreedora : d.rucDeudora);
const rucPar = (d: RedDeuda): string => (d.rolPropio === 'ACREEDORA' ? d.rucDeudora : d.rucAcreedora);

export interface RedCompItemPedido { deuda: string; monto: number | string }

async function itemsDe(m: EntityManager, c: RedCompensacion): Promise<RedCompensacionItem[]> {
  return m.getRepository(RedCompensacionItem).find({ where: { compensacionId: c.id }, order: { id: 'ASC' } });
}

function payload(c: RedCompensacion, items: RedCompensacionItem[], rucProponente: string, rucArbitra: string): any {
  return { uuid: c.uuid, rucProponente, rucArbitra, monedaIso: c.monedaIso, monto: c.monto,
    items: items.map((i) => ({ deuda: i.deudaUuid.toLowerCase(), monto: montoPlano(i.monto, 2, 'HALF_UP') })), hash: c.hashSha256 };
}

/** validarItems de Comercial: deudas aplicadas, mismo par y moneda, lados con igual total, monto ≤ saldo, libres. */
async function validarItems(m: EntityManager, pedidos: RedCompItemPedido[]): Promise<{ deudas: RedDeuda[]; montos: bigint[]; total: bigint }> {
  if (!pedidos?.length) throw new RedCompError('La compensación no tiene ítems');
  const deudas: RedDeuda[] = []; const montos: bigint[] = [];
  let acreedora = 0n; let deudora = 0n;
  for (const it of pedidos) {
    const uuid = String(it.deuda ?? '').toLowerCase();
    if (deudas.some((x) => x.uuid === uuid)) throw new RedCompError(`Deuda repetida ${uuid}`);
    const d = await m.getRepository(RedDeuda).findOne({ where: { uuid } });
    if (!d) throw new RedCompError(`No existe la deuda ${uuid}`);
    if (d.estado !== RedDeudaEstado.APLICADO) throw new RedCompError(`La deuda ${uuid} no está aplicada`);
    if ((d as any).manualDesde) throw new RedCompError(`La deuda ${uuid} se lleva a mano`);
    if (deudas.length && (d.empresaParId !== deudas[0].empresaParId || d.monedaIso !== deudas[0].monedaIso)) {
      throw new RedCompError('Todas las deudas tienen que ser del mismo par y la misma moneda');
    }
    const monto = cent(String(it.monto));
    if (monto <= 0n) throw new RedCompError('Monto inválido');
    if (monto > await saldoAbierto(m, d)) throw new RedCompError(`El monto supera el saldo abierto de ${uuid}`);
    if (await reservada(m, d.id)) throw new RedCompError(`La deuda ${uuid} ya está en otra compensación`);
    if (d.rolPropio === 'ACREEDORA') acreedora += monto; else deudora += monto;
    deudas.push(d); montos.push(monto);
  }
  if (acreedora === 0n || acreedora !== deudora) throw new RedCompError('Los dos lados tienen que sumar lo mismo');
  return { deudas, montos, total: acreedora };
}

export async function proponer(m: EntityManager, pedidos: RedCompItemPedido[], horasRespuesta: number, usuarioId: number | null): Promise<RedCompensacion> {
  const { deudas, montos, total } = await validarItems(m, pedidos);
  const d0 = deudas[0];
  const uuid = randomUUID();
  const hash = hashCompensacion(uuid, rucPropio(d0), rucPar(d0), d0.monedaIso, txt(total),
    deudas.map((d, i) => ({ deuda: d.uuid, monto: txt(montos[i]) })));
  const c = await m.getRepository(RedCompensacion).save(m.getRepository(RedCompensacion).create({
    uuid, empresaParId: d0.empresaParId, rolPropio: 'PROPONENTE', monedaIso: d0.monedaIso, monto: txt(total),
    estado: S.PROPUESTO, hashSha256: hash, venceEn: new Date(Date.now() + horasRespuesta * 3600_000).toISOString(),
    lapida: false, version: 0, usuarioId,
  }));
  const items = await m.getRepository(RedCompensacionItem).save(deudas.map((d, i) => m.getRepository(RedCompensacionItem).create({
    compensacionId: c.id, deudaId: d.id, deudaUuid: d.uuid, monto: txt(montos[i]), reservaActiva: true,
  })));
  await encolar(m, c.empresaParId, COMP_PROPUESTA, payload(c, items, rucPropio(d0), rucPar(d0)));
  return c;
}

async function arbitrable(m: EntityManager, uuid: string): Promise<{ c: RedCompensacion; items: RedCompensacionItem[]; d0: RedDeuda }> {
  const c = await m.getRepository(RedCompensacion).findOne({ where: { uuid: uuid.toLowerCase() } });
  if (!c || c.lapida) throw new RedCompError('No existe la compensación');
  if (c.rolPropio !== 'ARBITRA') throw new RedCompError('Solo la empresa árbitra la confirma o rechaza');
  if (c.estado !== S.PROPUESTO) throw new RedCompError(`La compensación está ${c.estado}`);
  const items = await itemsDe(m, c);
  const d0 = await m.getRepository(RedDeuda).findOneOrFail({ where: { id: items[0].deudaId } });
  return { c, items, d0 };
}

export async function confirmar(m: EntityManager, uuid: string, _usuarioId: number | null): Promise<RedCompensacion> {
  const { c, items, d0 } = await arbitrable(m, uuid);
  c.estado = S.CONFIRMADO; c.version += 1;
  await m.getRepository(RedCompensacion).save(c);
  // TODO aplicarInterno (fase 1 valida, fase 2 baja CxC/CxP; error → DESCUADRE).
  await encolar(m, c.empresaParId, COMP_CONFIRMADA, payload(c, items, rucPar(d0), rucPropio(d0)));
  return c;
}

export async function rechazar(m: EntityManager, uuid: string, motivo: string | null, _usuarioId: number | null): Promise<RedCompensacion> {
  if (!motivo?.trim()) throw new RedCompError('El rechazo necesita un motivo');
  const { c, items, d0 } = await arbitrable(m, uuid);
  c.estado = S.RECHAZADO; c.motivo = motivo.trim(); c.version += 1;
  await m.getRepository(RedCompensacion).save(c);
  for (const i of items) i.reservaActiva = false;
  await m.getRepository(RedCompensacionItem).save(items);
  await encolar(m, c.empresaParId, COMP_RECHAZADA, { ...payload(c, items, rucPar(d0), rucPropio(d0)), motivo: c.motivo });
  return c;
}

/** COMP_PROPUESTA de la empresa par (misma transacción que red_recibidos). Hash o RUC inválido → responde RECHAZADA. */
export async function recibirPropuesta(m: EntityManager, par: RedEmpresaPar, p: any): Promise<void> {
  const uuid = String(p?.uuid ?? '').toLowerCase();
  if (!uuid) throw new RedErrorPermanente('Propuesta sin uuid');
  const existe = await m.getRepository(RedCompensacion).findOne({ where: { uuid } });
  if (existe) {
    if (existe.lapida || existe.hashSha256 === p.hash) return; // TODO reenviarRespuesta
    throw new RedErrorPermanente(`Ya existe la compensación ${uuid} con otros datos`);
  }
  const pedidos: RedCompItemPedido[] = Array.isArray(p.items) ? p.items : [];
  let problema: string | null = null;
  if (hashCompensacion(uuid, p.rucProponente, p.rucArbitra, p.monedaIso, p.monto, pedidos) !== p.hash) problema = 'El hash de la compensación no coincide';
  let v: Awaited<ReturnType<typeof validarItems>> | null = null;
  if (!problema) {
    try { v = await validarItems(m, pedidos); } catch (e: any) { problema = e?.message ?? String(e); }
  }
  if (!problema && v) {
    const d0 = v.deudas[0];
    if (d0.empresaParId !== par.id) problema = 'Las deudas no son de esta empresa';
    else if (rucPropio(d0) !== p.rucArbitra) problema = 'La árbitra no es esta empresa';
    else if (txt(v.total) !== montoPlano(p.monto, 2, 'HALF_UP')) problema = 'El total no coincide';
  }
  const c = await m.getRepository(RedCompensacion).save(m.getRepository(RedCompensacion).create({
    uuid, empresaParId: par.id, rolPropio: 'ARBITRA', monedaIso: p.monedaIso ?? null, monto: p.monto != null ? String(p.monto) : null,
    estado: problema ? S.RECHAZADO : S.PROPUESTO, hashSha256: String(p.hash ?? ''), motivo: problema, lapida: false, version: 0,
  }));
  if (problema || !v) {
    await encolar(m, par.id, COMP_RECHAZADA, { uuid, hash: c.hashSha256, motivo: problema });
    return;
  }
  await m.getRepository(RedCompensacionItem).save(v.deudas.map((d, i) => m.getRepository(RedCompensacionItem).create({
    compensacionId: c.id, deudaId: d.id, deudaUuid: d.uuid, monto: txt(v!.montos[i]), reservaActiva: true,
  })));
}
