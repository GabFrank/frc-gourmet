import { randomUUID } from 'crypto';
import { EntityManager } from 'typeorm';
import { RedEmpresaPar } from '../../../src/app/database/entities/red/red-convenios.entity';
import { RedDeuda, RedDeudaEstado } from '../../../src/app/database/entities/red/red-deuda.entity';
import { RedCompensacion, RedCompensacionItem, RedCompEstado } from '../../../src/app/database/entities/red/red-compensacion.entity';
import { encolar, RedErrorPermanente, registrarManejador } from './red-convenios.service';
import { RedCompensacionEvento } from '../../../src/app/database/entities/red/red-compensacion.entity';
import { hashCompensacion, montoPlano } from './contrato-hash';
import { saldoAbierto } from './red-movimiento.service';
import { reservada } from './red-compensacion-reservas';

/**
 * Red de convenios, G2c (#381): compensación de saldos cruzados. Espejo de `CompensacionService` de FRC Comercial.
 */

export const COMP_PROPUESTA = 'COMP_PROPUESTA';
export const COMP_CONFIRMADA = 'COMP_CONFIRMADA';
export const COMP_RECHAZADA = 'COMP_RECHAZADA';
export const COMP_RETIRO_PEDIDO = 'COMP_RETIRO_PEDIDO';
export const COMP_RETIRADA = 'COMP_RETIRADA';
export const COMP_ANULACION_PEDIDA = 'COMP_ANULACION_PEDIDA';
export const COMP_ANULADA = 'COMP_ANULADA';
export const COMP_ANULACION_RECHAZADA = 'COMP_ANULACION_RECHAZADA';
export const TIPOS_COMP = [COMP_PROPUESTA, COMP_CONFIRMADA, COMP_RECHAZADA, COMP_RETIRO_PEDIDO, COMP_RETIRADA,
  COMP_ANULACION_PEDIDA, COMP_ANULADA, COMP_ANULACION_RECHAZADA];

/**
 * Asiento de cada ítem en la CxC (ACREEDORA) o CxP DEUDA (DEUDORA) sin mover caja. Como en red-movimiento, el flag
 * `desdeRedConvenios` lo pone solo este servicio. Por defecto no asienta nada más que el ítem (aplicado_en baja el
 * saldo abierto de la deuda); se reemplaza con `usarAsientosComp` cuando haya asientos contables reales.
 */
export interface AsientosRedComp {
  aplicar(m: EntityManager, c: RedCompensacion, i: RedCompensacionItem, d: RedDeuda, opts: { desdeRedConvenios: true; sinCaja: true }): Promise<void>;
  revertir(m: EntityManager, c: RedCompensacion, i: RedCompensacionItem, d: RedDeuda): Promise<void>;
}
let asientos: AsientosRedComp = { aplicar: async () => undefined, revertir: async () => undefined };
export function usarAsientosComp(a: AsientosRedComp): void { asientos = a; }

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
  await cambiar(m, c, S.CONFIRMADO, 'LOCAL', null, _usuarioId);
  await aplicarInterno(m, c, items);
  await encolar(m, c.empresaParId, COMP_CONFIRMADA, payload(c, items, rucPar(d0), rucPropio(d0)));
  return c;
}

export async function rechazar(m: EntityManager, uuid: string, motivo: string | null, _usuarioId: number | null): Promise<RedCompensacion> {
  if (!motivo?.trim()) throw new RedCompError('El rechazo necesita un motivo');
  const { c, items, d0 } = await arbitrable(m, uuid);
  c.motivo = motivo.trim();
  await cambiar(m, c, S.RECHAZADO, 'LOCAL', c.motivo, _usuarioId);
  await liberar(m, items);
  await encolar(m, c.empresaParId, COMP_RECHAZADA, { ...payload(c, items, rucPar(d0), rucPropio(d0)), motivo: c.motivo });
  return c;
}

/** COMP_PROPUESTA de la empresa par (misma transacción que red_recibidos). Hash o RUC inválido → responde RECHAZADA. */
export async function recibirPropuesta(m: EntityManager, par: RedEmpresaPar, p: any): Promise<void> {
  const uuid = String(p?.uuid ?? '').toLowerCase();
  if (!uuid) throw new RedErrorPermanente('Propuesta sin uuid');
  const existe = await m.getRepository(RedCompensacion).findOne({ where: { uuid } });
  if (existe) {
    if (existe.lapida || existe.hashSha256 === p.hash) return reenviarRespuesta(m, par, existe);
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

// ── estados, eventos y reservas ─────────────────────────────────────────────
async function cambiar(m: EntityManager, c: RedCompensacion, nuevo: RedCompEstado, origen: 'LOCAL' | 'PAR', detalle: string | null, usuarioId: number | null = null): Promise<void> {
  const desde = c.estado;
  c.estado = nuevo; c.version += 1;
  await m.getRepository(RedCompensacion).save(c);
  await m.getRepository(RedCompensacionEvento).save(m.getRepository(RedCompensacionEvento).create({
    compensacionId: c.id, estadoDesde: desde, estadoHasta: nuevo, origen, detalle, usuarioId,
  }));
}

async function liberar(m: EntityManager, items: RedCompensacionItem[]): Promise<void> {
  for (const i of items) i.reservaActiva = false;
  if (items.length) await m.getRepository(RedCompensacionItem).save(items);
}

async function porUuid(m: EntityManager, uuid: string): Promise<RedCompensacion> {
  const c = await m.getRepository(RedCompensacion).findOne({ where: { uuid: String(uuid ?? '').toLowerCase() } });
  if (!c || c.lapida) throw new RedCompError('No existe la compensación');
  return c;
}

async function rucs(m: EntityManager, c: RedCompensacion, items: RedCompensacionItem[]): Promise<{ prop: string; arb: string }> {
  if (!items.length) return { prop: '', arb: '' };
  const d0 = await m.getRepository(RedDeuda).findOneOrFail({ where: { id: items[0].deudaId } });
  return c.rolPropio === 'PROPONENTE' ? { prop: rucPropio(d0), arb: rucPar(d0) } : { prop: rucPar(d0), arb: rucPropio(d0) };
}

async function enviar(m: EntityManager, c: RedCompensacion, tipo: string, extra: Record<string, unknown> = {}): Promise<void> {
  const items = await itemsDe(m, c);
  const r = await rucs(m, c, items);
  await encolar(m, c.empresaParId, tipo, { ...payload(c, items, r.prop, r.arb), ...extra });
}

/**
 * aplicarInterno de Comercial: fase 1 valida sin escribir (deuda aplicada, monto ≤ saldo abierto); fase 2 asienta cada
 * ítem (CxC/CxP DEUDA sin caja) y marca aplicado_en. Cualquier error → DESCUADRE (las reservas siguen hasta anular).
 */
async function aplicarInterno(m: EntityManager, c: RedCompensacion, items: RedCompensacionItem[]): Promise<void> {
  const deudas: RedDeuda[] = [];
  let problema: string | null = null;
  for (const i of items) {
    const d = await m.getRepository(RedDeuda).findOne({ where: { id: i.deudaId } });
    if (!d) { problema = `No existe la deuda ${i.deudaUuid}`; break; }
    if (d.estado !== RedDeudaEstado.APLICADO) { problema = `La deuda ${i.deudaUuid} no está aplicada`; break; }
    if (cent(i.monto) > await saldoAbierto(m, d)) { problema = `El monto supera el saldo abierto de ${i.deudaUuid}`; break; }
    deudas.push(d);
  }
  const hechos: RedCompensacionItem[] = [];
  if (!problema) {
    try {
      const ahora = new Date().toISOString();
      for (let k = 0; k < items.length; k++) {
        await asientos.aplicar(m, c, items[k], deudas[k], { desdeRedConvenios: true, sinCaja: true });
        items[k].aplicadoEn = ahora; items[k].reservaActiva = false;
        await m.getRepository(RedCompensacionItem).save(items[k]);
        hechos.push(items[k]);
      }
    } catch (e: any) {
      problema = e?.message ?? String(e);
      for (let k = hechos.length - 1; k >= 0; k--) {
        try { await asientos.revertir(m, c, hechos[k], deudas[k]); } catch { /* queda en el descuadre */ }
        hechos[k].aplicadoEn = null; hechos[k].reservaActiva = true;
        await m.getRepository(RedCompensacionItem).save(hechos[k]);
      }
    }
  }
  if (problema) { c.errorAplicacion = problema; await cambiar(m, c, S.DESCUADRE, 'LOCAL', problema); }
  else { c.errorAplicacion = null; await cambiar(m, c, S.APLICADO, 'LOCAL', null); }
}

/** revertirLocal de Comercial: deshace lo asentado y libera las reservas (anulación de común acuerdo). */
async function revertirLocal(m: EntityManager, c: RedCompensacion): Promise<void> {
  const items = await itemsDe(m, c);
  const ahora = new Date().toISOString();
  for (const i of items) {
    if (i.aplicadoEn && !i.revertidoEn) {
      const d = await m.getRepository(RedDeuda).findOneOrFail({ where: { id: i.deudaId } });
      await asientos.revertir(m, c, i, d);
      i.revertidoEn = ahora;
    }
    i.reservaActiva = false;
  }
  if (items.length) await m.getRepository(RedCompensacionItem).save(items);
}

/** Vuelve de ANULACION_PENDIENTE al estado acordado que tenía. */
async function volverDeAnulacion(m: EntityManager, c: RedCompensacion, origen: 'LOCAL' | 'PAR', detalle: string | null): Promise<void> {
  const ev = await m.getRepository(RedCompensacionEvento).findOne({ where: { compensacionId: c.id, estadoHasta: S.ANULACION_PENDIENTE }, order: { id: 'DESC' } });
  const previo = (ev?.estadoDesde as RedCompEstado) || (c.errorAplicacion ? S.DESCUADRE : S.APLICADO);
  await cambiar(m, c, previo, origen, detalle);
}

async function quienPidioAnulacion(m: EntityManager, c: RedCompensacion): Promise<'LOCAL' | 'PAR' | null> {
  const ev = await m.getRepository(RedCompensacionEvento).findOne({ where: { compensacionId: c.id, estadoHasta: S.ANULACION_PENDIENTE }, order: { id: 'DESC' } });
  return ev?.origen ?? null;
}

const ACORDADOS = [S.CONFIRMADO, S.APLICADO, S.DESCUADRE];

// ── acciones locales ────────────────────────────────────────────────────────
export async function retirar(m: EntityManager, uuid: string, usuarioId: number | null): Promise<RedCompensacion> {
  const c = await porUuid(m, uuid);
  if (c.rolPropio !== 'PROPONENTE') throw new RedCompError('Solo la proponente la retira');
  if (c.estado !== S.PROPUESTO) throw new RedCompError(`La compensación está ${c.estado}`);
  await cambiar(m, c, S.RETIRO_PENDIENTE, 'LOCAL', null, usuarioId);
  await enviar(m, c, COMP_RETIRO_PEDIDO);
  return c;
}

export async function pedirAnulacion(m: EntityManager, uuid: string, motivo: string | null, usuarioId: number | null): Promise<RedCompensacion> {
  if (!motivo?.trim()) throw new RedCompError('La anulación necesita un motivo');
  const c = await porUuid(m, uuid);
  if (!ACORDADOS.includes(c.estado)) throw new RedCompError(`No se puede anular una compensación ${c.estado}`);
  c.motivo = motivo.trim();
  await cambiar(m, c, S.ANULACION_PENDIENTE, 'LOCAL', c.motivo, usuarioId);
  await enviar(m, c, COMP_ANULACION_PEDIDA, { motivo: c.motivo });
  return c;
}

async function pedidaPorPar(m: EntityManager, uuid: string): Promise<RedCompensacion> {
  const c = await porUuid(m, uuid);
  if (c.estado !== S.ANULACION_PENDIENTE || (await quienPidioAnulacion(m, c)) !== 'PAR') {
    throw new RedCompError('No hay un pedido de anulación de la otra empresa');
  }
  return c;
}

export async function aceptarAnulacion(m: EntityManager, uuid: string, usuarioId: number | null): Promise<RedCompensacion> {
  const c = await pedidaPorPar(m, uuid);
  await revertirLocal(m, c);
  await cambiar(m, c, S.ANULADO, 'LOCAL', 'anulación aceptada', usuarioId);
  await enviar(m, c, COMP_ANULADA);
  return c;
}

export async function rechazarAnulacion(m: EntityManager, uuid: string, motivo: string | null, _usuarioId: number | null): Promise<RedCompensacion> {
  if (!motivo?.trim()) throw new RedCompError('El rechazo necesita un motivo');
  const c = await pedidaPorPar(m, uuid);
  await volverDeAnulacion(m, c, 'LOCAL', motivo.trim());
  await enviar(m, c, COMP_ANULACION_RECHAZADA, { motivo: motivo.trim() });
  return c;
}

export async function listar(m: EntityManager): Promise<Array<RedCompensacion & { items: RedCompensacionItem[] }>> {
  const l = await m.getRepository(RedCompensacion).find({ where: { lapida: false }, order: { id: 'DESC' } });
  const r: Array<RedCompensacion & { items: RedCompensacionItem[] }> = [];
  for (const c of l) r.push(Object.assign(c, { items: await itemsDe(m, c) }));
  return r;
}

// ── recepción ───────────────────────────────────────────────────────────────
/** Duplicado: reenvía lo que ya se contestó (la otra empresa puede no haberlo recibido). */
async function reenviarRespuesta(m: EntityManager, par: RedEmpresaPar, c: RedCompensacion): Promise<void> {
  if (c.lapida || c.estado === S.RETIRADO) { await encolar(m, par.id, COMP_RETIRADA, { uuid: c.uuid, hash: c.hashSha256 }); return; }
  if (c.rolPropio !== 'ARBITRA') return;
  if (c.estado === S.RECHAZADO) {
    const items = await itemsDe(m, c);
    if (!items.length) { await encolar(m, par.id, COMP_RECHAZADA, { uuid: c.uuid, hash: c.hashSha256, motivo: c.motivo }); return; }
    await enviar(m, c, COMP_RECHAZADA, { motivo: c.motivo });
  } else if (ACORDADOS.includes(c.estado) || c.estado === S.ANULACION_PENDIENTE) {
    await enviar(m, c, COMP_CONFIRMADA);
  } else if (c.estado === S.ANULADO) {
    await enviar(m, c, COMP_ANULADA);
  }
}

export async function recibirCompensacion(m: EntityManager, par: RedEmpresaPar, _mensajeUuid: string, tipo: string, p: any): Promise<void> {
  if (tipo === COMP_PROPUESTA) return recibirPropuesta(m, par, p);
  const uuid = String(p?.uuid ?? '').toLowerCase();
  if (!uuid) throw new RedErrorPermanente('Falta el uuid de la compensación');
  const qb = m.getRepository(RedCompensacion).createQueryBuilder('c').where('c.uuid = :u', { u: uuid });
  if (m.connection.options.type === 'postgres') qb.setLock('pessimistic_write');
  let c = await qb.getOne();
  if (!c) {
    if (tipo === COMP_RETIRO_PEDIDO) {
      // Retiro antes de que llegue la propuesta: lápida, así la propuesta tardía no se registra.
      c = await m.getRepository(RedCompensacion).save(m.getRepository(RedCompensacion).create({
        uuid, empresaParId: par.id, rolPropio: 'ARBITRA', monedaIso: p.monedaIso ?? null, monto: p.monto != null ? String(p.monto) : null,
        estado: S.RETIRADO, hashSha256: String(p.hash ?? ''), lapida: true, version: 0,
      }));
      await encolar(m, par.id, COMP_RETIRADA, { uuid, hash: c.hashSha256 });
      return;
    }
    throw new Error(`Todavía no tengo la compensación ${uuid}; reintentar`);
  }
  if (c.empresaParId !== par.id) throw new RedErrorPermanente(`La compensación ${uuid} no es de esta empresa`);
  const e = c.estado;
  const motivo = p?.motivo != null ? String(p.motivo) : null;
  switch (tipo) {
    case COMP_CONFIRMADA: // en la proponente
      if (c.rolPropio === 'PROPONENTE' && (e === S.PROPUESTO || e === S.RETIRO_PENDIENTE)) {
        await cambiar(m, c, S.CONFIRMADO, 'PAR', e === S.RETIRO_PENDIENTE ? 'confirmada antes del retiro' : null);
        await aplicarInterno(m, c, await itemsDe(m, c));
      }
      return;
    case COMP_RECHAZADA: // en la proponente
      if (c.rolPropio === 'PROPONENTE' && (e === S.PROPUESTO || e === S.RETIRO_PENDIENTE)) {
        c.motivo = motivo;
        await cambiar(m, c, S.RECHAZADO, 'PAR', motivo);
        await liberar(m, await itemsDe(m, c));
      }
      return;
    case COMP_RETIRO_PEDIDO: // en la árbitra
      if (e === S.PROPUESTO) {
        await cambiar(m, c, S.RETIRADO, 'PAR', 'retirada por la proponente');
        await liberar(m, await itemsDe(m, c));
        await encolar(m, par.id, COMP_RETIRADA, { uuid, hash: c.hashSha256 });
      } else {
        await reenviarRespuesta(m, par, c);
      }
      return;
    case COMP_RETIRADA: // en la proponente
      if (e === S.RETIRO_PENDIENTE) {
        await cambiar(m, c, S.RETIRADO, 'PAR', null);
        await liberar(m, await itemsDe(m, c));
      }
      return;
    case COMP_ANULACION_PEDIDA:
      if (ACORDADOS.includes(e)) {
        c.motivo = motivo;
        await cambiar(m, c, S.ANULACION_PENDIENTE, 'PAR', motivo);
      } else if (e === S.ANULACION_PENDIENTE && (await quienPidioAnulacion(m, c)) === 'LOCAL') {
        // Las dos pidieron anular: acuerdo.
        await revertirLocal(m, c);
        await cambiar(m, c, S.ANULADO, 'PAR', 'las dos empresas pidieron anular');
        await enviar(m, c, COMP_ANULADA);
      } else if (e === S.ANULADO) {
        await enviar(m, c, COMP_ANULADA);
      }
      return;
    case COMP_ANULADA:
      if (e === S.ANULACION_PENDIENTE) {
        await revertirLocal(m, c);
        await cambiar(m, c, S.ANULADO, 'PAR', 'la otra empresa aceptó la anulación');
      }
      return;
    case COMP_ANULACION_RECHAZADA:
      if (e === S.ANULACION_PENDIENTE && (await quienPidioAnulacion(m, c)) === 'LOCAL') await volverDeAnulacion(m, c, 'PAR', motivo);
      return;
    default:
      throw new RedErrorPermanente(`Tipo de envío no soportado: ${tipo}`);
  }
}

export function registrarManejadoresCompensacion(): void {
  for (const t of TIPOS_COMP) registrarManejador(t, (m, par, uuid, payload) => recibirCompensacion(m, par, uuid, t, payload));
}
