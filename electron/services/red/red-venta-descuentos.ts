import { randomUUID } from 'crypto';
import { EntityManager, In, IsNull, LessThanOrEqual } from 'typeorm';
import { RedEmpresaPar } from '../../../src/app/database/entities/red/red-convenios.entity';
import { RedCierreAjuste, RedVenta, RedVentaDescuento } from '../../../src/app/database/entities/red/red-venta.entity';
import { CuentaPorCobrarCuota } from '../../../src/app/database/entities/financiero/cuenta-por-cobrar-cuota.entity';
import { aplicarCobroConsolidadoCpc, revertirCobroConsolidadoCpc } from '../../handlers/cuentas-por-cobrar.handler';
import { encolar, RedErrorPermanente } from './red-convenios.service';

/**
 * Red de convenios, G4 v2 (#381): descuentos de la red en la liquidación (réplica de `VentaRedDescuentos` de Comercial).
 * - Empleadora: `planificar` arma una línea CONVENIO_RED por empresa par; `sincronizar` reparte lo guardado por venta
 *   (sin avisar); `avisarAprobacion` encola DESCUENTO_APLICADO al APROBAR la liquidación (o al pagarla, si no se avisó);
 *   `retirarAviso` encola DESCUENTO_REVERTIDO si vuelve a BORRADOR; `revertir` encola DESCUENTO_REVERTIDO de lo avisado.
 *   Como `VentaRedDescuentos` de Comercial (#790): la vendedora se entera recién cuando la liquidación se aprueba.
 * - Vendedora: DESCUENTO_APLICADO repone el crédito del cliente cobrando las cuotas de la CPC de la venta SIN mover caja;
 *   DESCUENTO_REVERTIDO lo deshace.
 */

export const CODIGO = 'CONVENIO_RED';
export const CODIGO_REINTEGRO = 'CONVENIO_RED_REINTEGRO';
export const DESCUENTO_APLICADO = 'DESCUENTO_APLICADO';
export const DESCUENTO_REVERTIDO = 'DESCUENTO_REVERTIDO';

export interface LineaRed { parId: number; descripcion: string; monto: number }

const qr = (m: EntityManager): any => (m as any).queryRunner ?? { manager: m };

/** Ventas VIGENTE del funcionario con remanente, de la más vieja a la más nueva (fecha, uuid), sin importar par. */
async function pendientes(m: EntityManager, funcionarioId: number, periodo: string | null, liqId: number | null) {
  const where: any = { rol: 'EMPLEADORA', funcionarioId, estado: 'VIGENTE' };
  if (periodo) where.periodo = LessThanOrEqual(periodo);
  const ventas = await m.getRepository(RedVenta).find({ where });
  const out: { v: RedVenta; remanente: number }[] = [];
  for (const v of ventas) {
    const ds = await m.getRepository(RedVentaDescuento).find({ where: { ventaUuid: v.uuid, rol: 'EMPLEADORA', vigente: true } });
    const desc = ds.filter((d) => liqId == null || d.liquidacionId !== liqId).reduce((s, d) => s + d.montoDescontado, 0);
    const rem = v.monto - desc;
    if (rem > 0) out.push({ v, remanente: rem });
  }
  out.sort((a, b) => (a.v.fecha < b.v.fecha ? -1 : a.v.fecha > b.v.fecha ? 1 : a.v.uuid < b.v.uuid ? -1 : a.v.uuid > b.v.uuid ? 1 : 0));
  return out;
}

async function nombrePar(m: EntityManager, parId: number): Promise<string> {
  const p = await m.getRepository(RedEmpresaPar).findOne({ where: { id: parId } });
  return p?.nombre ?? `EMPRESA ${parId}`;
}

/** Renglones por par con lo que entra de `disponible` (neto después de los descuentos propios). */
export async function planificar(m: EntityManager, funcionarioId: number, periodo: string | null, disponible: number, liqId: number | null = null): Promise<LineaRed[]> {
  let resto = Math.max(0, Math.floor(Number(disponible) || 0));
  const porPar = new Map<number, number>();
  for (const { v, remanente } of await pendientes(m, funcionarioId, periodo, liqId)) {
    if (resto <= 0) break;
    const x = Math.min(remanente, resto);
    porPar.set(v.empresaParId, (porPar.get(v.empresaParId) ?? 0) + x);
    resto -= x;
  }
  const out: LineaRed[] = [];
  for (const [parId, monto] of porPar) out.push({ parId, descripcion: `COMPRAS EN ${await nombrePar(m, parId)}${periodo ? ` - ${periodo}` : ''}`, monto });
  return out;
}

/** Marca de un reintegro tomado por una liquidación (va en RedCierreAjuste.cierreUuid de la empleadora). */
export const refReintegro = (liqId: number) => `LIQ:${liqId}`;

/**
 * Reintegros (HABER) pendientes: ajustes negativos de la empleadora de ventas del funcionario ya descontadas, sin
 * liquidación (`cierreUuid` null) o ya tomados por esta misma (`LIQ:<liqId>`), como `reintegros` de Comercial.
 */
export async function reintegros(m: EntityManager, funcionarioId: number, liqId: number | null = null): Promise<LineaRed[]> {
  const ventas = await m.getRepository(RedVenta).find({ where: { rol: 'EMPLEADORA', funcionarioId } });
  if (!ventas.length) return [];
  const porUuid = new Map(ventas.map((v) => [v.uuid, v]));
  const aj = await m.getRepository(RedCierreAjuste).find({ where: { rol: 'EMPLEADORA', ventaUuid: In([...porUuid.keys()]) } });
  const porPar = new Map<number, number>();
  for (const a of aj) if (a.monto < 0 && (a.cierreUuid == null || (liqId != null && a.cierreUuid === refReintegro(liqId)))) porPar.set(a.empresaParId, (porPar.get(a.empresaParId) ?? 0) - a.monto);
  const out: LineaRed[] = [];
  for (const [parId, monto] of porPar) out.push({ parId, descripcion: `REINTEGRO COMPRAS EN ${await nombrePar(m, parId)}`, monto });
  return out;
}

/** Payload de DESCUENTO_APLICADO (mismo que Comercial). */
const payloadAplicado = (d: RedVentaDescuento) => ({
  descuentoUuid: d.descuentoUuid, ventaUuid: d.ventaUuid, periodo: d.periodo, montoDescontado: String(d.montoDescontado),
  remanente: String(d.remanente), descontadoAlFuncionario: d.descontadoAlFuncionario, liquidacionRef: d.liquidacionRef,
});

/**
 * Registra un descuento por venta. Si es de una liquidación queda sin avisar (`avisado = false`): DESCUENTO_APLICADO
 * sale al aprobarla (`avisarAprobacion`). Sin liquidación (NO_DESCONTAR) se avisa en el momento.
 */
async function aplicar(m: EntityManager, v: RedVenta, periodo: string, monto: number, remanente: number, alFuncionario: boolean,
                       liqId: number | null, liqRef: string | null): Promise<RedVentaDescuento> {
  const r = m.getRepository(RedVentaDescuento);
  const avisar = liqId == null;
  const d = await r.save(r.create({
    descuentoUuid: randomUUID(), rol: 'EMPLEADORA', ventaUuid: v.uuid, empresaParId: v.empresaParId, periodo: periodo ?? '',
    montoDescontado: monto, remanente, descontadoAlFuncionario: alFuncionario, liquidacionId: liqId, liquidacionRef: liqRef, vigente: true,
    avisado: avisar,
  }));
  await m.getRepository(RedVenta).update({ id: v.id }, { montoDescontado: v.montoDescontado + (alFuncionario ? monto : 0) });
  if (avisar) await encolar(m, v.empresaParId, DESCUENTO_APLICADO, payloadAplicado(d));
  return d;
}

/**
 * La liquidación se aprobó (o se paga sin haberse avisado): encola DESCUENTO_APLICADO de sus descuentos vigentes que
 * todavía no se avisaron y los marca avisados. Idempotente: llamarla otra vez no repite nada. Devuelve cuántos avisó.
 */
export async function avisarAprobacion(m: EntityManager, liqId: number): Promise<number> {
  const r = m.getRepository(RedVentaDescuento);
  const l = await r.find({ where: { rol: 'EMPLEADORA', liquidacionId: liqId, vigente: true, avisado: false }, order: { id: 'ASC' } });
  for (const d of l) {
    await encolar(m, d.empresaParId, DESCUENTO_APLICADO, payloadAplicado(d));
    await r.update({ id: d.id }, { avisado: true });
  }
  return l.length;
}

/**
 * La liquidación aprobada vuelve a BORRADOR: a la vendedora le llega DESCUENTO_REVERTIDO de lo avisado, y cada
 * descuento queda reemplazado por una copia idéntica sin avisar (uuid nuevo). El funcionario sigue con el descuento
 * en su borrador, así que `RedVenta.montoDescontado` no cambia. Si se vuelve a aprobar, el aviso sale con el uuid
 * nuevo (la vendedora no lo descarta por idempotencia). Los reintegros siguen tomados por la liquidación.
 */
export async function retirarAviso(m: EntityManager, liqId: number, motivo = 'VUELTA_A_BORRADOR'): Promise<number> {
  const r = m.getRepository(RedVentaDescuento);
  const l = await r.find({ where: { rol: 'EMPLEADORA', liquidacionId: liqId, vigente: true, avisado: true }, order: { id: 'ASC' } });
  for (const d of l) {
    await r.update({ id: d.id }, { vigente: false, motivoReversion: motivo });
    await encolar(m, d.empresaParId, DESCUENTO_REVERTIDO, { descuentoUuid: d.descuentoUuid, ventaUuid: d.ventaUuid, motivo });
    await r.save(r.create({
      descuentoUuid: randomUUID(), rol: 'EMPLEADORA', ventaUuid: d.ventaUuid, empresaParId: d.empresaParId, periodo: d.periodo,
      montoDescontado: d.montoDescontado, remanente: d.remanente, descontadoAlFuncionario: d.descontadoAlFuncionario,
      liquidacionId: d.liquidacionId, liquidacionRef: d.liquidacionRef, vigente: true, avisado: false,
    }));
  }
  return l.length;
}

/** La liquidación suelta los reintegros que había tomado (quedan pendientes para la próxima). */
export async function liberarReintegros(m: EntityManager, liqId: number): Promise<void> {
  await m.getRepository(RedCierreAjuste).update({ rol: 'EMPLEADORA', cierreUuid: refReintegro(liqId) }, { cierreUuid: null });
}

/** La liquidación toma los reintegros pendientes del funcionario (los que ya tenía se liberan y se vuelven a tomar). */
async function tomarReintegros(m: EntityManager, liqId: number, funcionarioId: number, hayRenglon: boolean): Promise<void> {
  await liberarReintegros(m, liqId);
  if (!hayRenglon) return;
  const ventas = await m.getRepository(RedVenta).find({ where: { rol: 'EMPLEADORA', funcionarioId } });
  if (!ventas.length) return;
  const aj = await m.getRepository(RedCierreAjuste).find({ where: { rol: 'EMPLEADORA', ventaUuid: In(ventas.map((v) => v.uuid)), cierreUuid: IsNull() } });
  for (const a of aj) if (a.monto < 0) await m.getRepository(RedCierreAjuste).update({ id: a.id }, { cierreUuid: refReintegro(liqId) });
}

/**
 * Revierte los descuentos vigentes de una liquidación (anulada o rearmada) y suelta sus reintegros. Solo a lo que ya
 * se había avisado (`avisado`) le sigue DESCUENTO_REVERTIDO; lo no avisado se desactiva en silencio.
 */
export async function revertir(m: EntityManager, liqId: number, motivo: 'BORRADOR_REARMADO' | 'LIQUIDACION_ANULADA' | string): Promise<number> {
  await liberarReintegros(m, liqId);
  const r = m.getRepository(RedVentaDescuento);
  const l = await r.find({ where: { rol: 'EMPLEADORA', liquidacionId: liqId, vigente: true } });
  for (const d of l) {
    await r.update({ id: d.id }, { vigente: false, motivoReversion: motivo });
    const v = await m.getRepository(RedVenta).findOne({ where: { uuid: d.ventaUuid, rol: 'EMPLEADORA', empresaParId: d.empresaParId } });
    if (v && d.descontadoAlFuncionario) await m.getRepository(RedVenta).update({ id: v.id }, { montoDescontado: Math.max(0, v.montoDescontado - d.montoDescontado) });
    if (d.avisado) await encolar(m, d.empresaParId, DESCUENTO_REVERTIDO, { descuentoUuid: d.descuentoUuid, ventaUuid: d.ventaUuid, motivo });
  }
  return l.length;
}

/**
 * Deja los descuentos de la red de esta liquidación iguales a sus ítems CONVENIO_RED (`items`: parId y monto de cada
 * línea): revierte los anteriores y reparte cada ítem por venta (prioridad por fecha), sin avisar todavía a la vendedora. Con `conReintegro` (la
 * liquidación guardó un renglón CONVENIO_RED_REINTEGRO) toma los reintegros pendientes del funcionario: quedan con
 * `cierreUuid = LIQ:<liqId>` y no vuelven a salir en otra liquidación hasta que esta se rearme o se anule.
 */
export async function sincronizar(m: EntityManager, liqId: number, funcionarioId: number, periodo: string, items: { parId: number; monto: number }[],
                                  conReintegro = false): Promise<void> {
  await revertir(m, liqId, 'BORRADOR_REARMADO');
  await tomarReintegros(m, liqId, funcionarioId, conReintegro);
  const ref = `LIQUIDACION:${liqId}`;
  for (const it of items) {
    let resto = Number(it.monto) || 0;
    for (const { v, remanente } of await pendientes(m, funcionarioId, periodo, liqId)) {
      if (resto <= 0) break;
      if (v.empresaParId !== Number(it.parId)) continue;
      const x = Math.min(remanente, resto);
      const fresca = await m.getRepository(RedVenta).findOneOrFail({ where: { id: v.id } });
      await aplicar(m, fresca, periodo, x, remanente - x, true, liqId, ref);
      resto -= x;
    }
  }
}

/** NO_DESCONTAR (lo dispara la acción de RRHH): la deuda sigue entre empresas y el crédito se repone. */
export async function noDescontarReponer(m: EntityManager, v: RedVenta): Promise<void> {
  const rem = v.monto - v.montoDescontado;
  if (rem <= 0) return;
  await aplicar(m, v, v.periodo, rem, 0, false, null, null);
}

/** Anexo del recibo: lo descontado por venta en esta liquidación. */
export async function anexo(m: EntityManager, liqId: number) {
  const ds = await m.getRepository(RedVentaDescuento).find({ where: { rol: 'EMPLEADORA', liquidacionId: liqId, vigente: true } });
  const out: any[] = [];
  for (const d of ds) {
    const v = await m.getRepository(RedVenta).findOne({ where: { uuid: d.ventaUuid, rol: 'EMPLEADORA', empresaParId: d.empresaParId } });
    out.push({
      empresa: await nombrePar(m, d.empresaParId), empresaParId: d.empresaParId, ventaUuid: d.ventaUuid, fecha: v?.fecha ?? null,
      sucursalId: v?.sucursalId ?? null, numeroComprobante: v?.numeroComprobante ?? null, montoVenta: v?.monto ?? null,
      montoDescontado: d.montoDescontado, remanente: d.remanente,
    });
  }
  return out.sort((a, b) => (a.empresa + a.fecha < b.empresa + b.fecha ? -1 : 1));
}

// ── Vendedora ────────────────────────────────────────────────────────────────

/** Cobra las cuotas abiertas de la CPC de la venta por `monto`, sin caja. Devuelve [{cuotaId, monto}]. */
async function cobrarSinCaja(m: EntityManager, cpcId: number, monto: number, autor: any = null): Promise<{ cuotaId: number; monto: number }[]> {
  const cuotas = await m.getRepository(CuentaPorCobrarCuota).find({ where: { cuentaPorCobrar: { id: cpcId } } as any, order: { numero: 'ASC' } as any });
  const hechos: { cuotaId: number; monto: number }[] = [];
  let resto = monto;
  for (const c of cuotas) {
    if (resto <= 0) break;
    const abierto = Number(c.monto) - Number(c.montoCobrado);
    if (abierto <= 0) continue;
    const x = Math.min(abierto, resto);
    await aplicarCobroConsolidadoCpc(qr(m), c.id, x, 0, null as any, autor, m.connection);
    hechos.push({ cuotaId: c.id, monto: x });
    resto -= x;
  }
  return hechos;
}

export async function recibirDescuentoAplicado(m: EntityManager, par: RedEmpresaPar, p: any, autor: any = null): Promise<void> {
  const ventaUuid = String(p?.ventaUuid ?? '').toLowerCase();
  const descuentoUuid = String(p?.descuentoUuid ?? '').toLowerCase();
  const v = await m.getRepository(RedVenta).findOne({ where: { uuid: ventaUuid, rol: 'VENDEDORA', empresaParId: par.id } });
  if (!v) throw new RedErrorPermanente(`Descuento de una venta que no es nuestra: ${ventaUuid}`);
  const r = m.getRepository(RedVentaDescuento);
  if (await r.findOne({ where: { descuentoUuid, rol: 'VENDEDORA' } })) return; // idempotente
  const monto = Number(p?.montoDescontado ?? 0);
  const cobros = v.cpcId && monto > 0 ? await cobrarSinCaja(m, v.cpcId, monto, autor) : [];
  await r.save(r.create({
    descuentoUuid, rol: 'VENDEDORA', ventaUuid, empresaParId: par.id, periodo: String(p?.periodo ?? ''), montoDescontado: monto,
    remanente: Number(p?.remanente ?? 0), descontadoAlFuncionario: p?.descontadoAlFuncionario !== false,
    liquidacionRef: p?.liquidacionRef ?? null, vigente: true, cobroRef: JSON.stringify(cobros),
  }));
  await m.getRepository(RedVenta).update({ id: v.id }, { montoDescontado: v.montoDescontado + monto });
  console.log(`[red] DESCUENTO_APLICADO par=${par.id} venta=${ventaUuid} monto=${monto}`);
}

export async function recibirDescuentoRevertido(m: EntityManager, par: RedEmpresaPar, p: any, autor: any = null): Promise<void> {
  const descuentoUuid = String(p?.descuentoUuid ?? '').toLowerCase();
  const r = m.getRepository(RedVentaDescuento);
  const d = await r.findOne({ where: { descuentoUuid, rol: 'VENDEDORA', empresaParId: par.id } });
  if (!d || !d.vigente) return;
  let cobros: { cuotaId: number; monto: number }[] = [];
  try { cobros = JSON.parse(d.cobroRef || '[]'); } catch { cobros = []; }
  for (const c of cobros) await revertirCobroConsolidadoCpc(qr(m), c.cuotaId, c.monto, null as any, autor, m.connection);
  await r.update({ id: d.id }, { vigente: false, motivoReversion: String(p?.motivo ?? '').slice(0, 30) || null });
  const v = await m.getRepository(RedVenta).findOne({ where: { uuid: d.ventaUuid, rol: 'VENDEDORA', empresaParId: par.id } });
  if (v) await m.getRepository(RedVenta).update({ id: v.id }, { montoDescontado: Math.max(0, v.montoDescontado - d.montoDescontado) });
  console.log(`[red] DESCUENTO_REVERTIDO par=${par.id} descuento=${descuentoUuid}`);
}
