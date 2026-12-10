import { EntityManager } from 'typeorm';
import { Moneda } from '../../../src/app/database/entities/financiero/moneda.entity';
import { MonedaCambio } from '../../../src/app/database/entities/financiero/moneda-cambio.entity';
import { CuentaPorCobrar } from '../../../src/app/database/entities/financiero/cuenta-por-cobrar.entity';
import { CuentaPorCobrarCuota } from '../../../src/app/database/entities/financiero/cuenta-por-cobrar-cuota.entity';
import { CuentaPorPagar } from '../../../src/app/database/entities/financiero/cuenta-por-pagar.entity';
import { CuentaPorPagarCuota } from '../../../src/app/database/entities/financiero/cuenta-por-pagar-cuota.entity';
import { MovimientoCliente } from '../../../src/app/database/entities/financiero/movimiento-cliente.entity';
import {
  CuentaPorCobrarCuotaEstado, CuentaPorCobrarEstado, CuentaPorCobrarTipo, MovimientoClienteTipo,
} from '../../../src/app/database/entities/financiero/cuentas-por-cobrar-enums';
import { CuentaPorPagarEstado, CuentaPorPagarTipo, CuotaEstado } from '../../../src/app/database/entities/financiero/cuentas-por-pagar-enums';
import { RedEmpresaPar } from '../../../src/app/database/entities/red/red-convenios.entity';
import { RedDeuda } from '../../../src/app/database/entities/red/red-deuda.entity';
import { Usuario } from '../../../src/app/database/entities/personas/usuario.entity';
import { ajustarSaldoCliente } from '../../utils/saldo-atomico.utils';

/**
 * Red de convenios, G2a (#381): cómo una deuda entre empresas entra en las cuentas de Gourmet.
 *
 * - Acreedora: CxC tipo OTRO al cliente-empresa, una cuota sin vencimiento propio, CARGO en su cuenta.
 * - Deudora: CxP tipo OTRO al proveedor-empresa, una cuota.
 *
 * Tipo OTRO y no uno nuevo: en SQLite la columna `tipo` tiene un CHECK del Baseline y sumar un valor obliga a
 * rearmar la tabla. Lo que identifica a estas cuentas es `red_deudas.cuenta_por_cobrar_id / cuenta_por_pagar_id`
 * (y el prefijo «CONVENIO RED» en la descripción). En G2b se pagan desde la red, no desde las pantallas comunes.
 */

const PAIS_POR_ISO: Record<string, string> = { PYG: 'PY', USD: 'US', BRL: 'BR', ARS: 'AR' };
const DENOMINACION_POR_ISO: Record<string, string> = { PYG: 'GUARANI', USD: 'DOLAR', BRL: 'REAL', ARS: 'PESO ARG' };

/**
 * La moneda de Gourmet para un código ISO: por país (PY, US, BR, AR) y, si no, por denominación. No adivina: si
 * hay más de una activa que coincide, es un error (hay que corregir las monedas).
 */
export async function monedaPorIso(m: EntityManager, iso: string): Promise<Moneda | null> {
  const codigo = String(iso ?? '').trim().toUpperCase();
  const pais = PAIS_POR_ISO[codigo];
  const den = DENOMINACION_POR_ISO[codigo];
  if (!pais && !den) return null;
  const activas = await m.getRepository(Moneda).find({ where: { activo: true } });
  let encontradas = activas.filter((x) => (x.countryCode ?? '').trim().toUpperCase() === pais);
  if (encontradas.length === 0) encontradas = activas.filter((x) => (x.denominacion ?? '').trim().toUpperCase() === den);
  if (encontradas.length > 1) throw new Error(`Hay ${encontradas.length} monedas activas para ${codigo}: dejá una sola`);
  return encontradas[0] ?? null;
}

/** Guaraníes por unidad de `moneda` (cotización oficial de compra más reciente hacia la moneda principal). */
async function cotizacionGs(m: EntityManager, moneda: Moneda): Promise<number | null> {
  if (moneda.principal) return 1;
  const principal = await m.getRepository(Moneda).findOne({ where: { principal: true } });
  if (!principal) return null;
  const c = await m.getRepository(MonedaCambio).findOne({
    where: { monedaOrigen: { id: moneda.id }, monedaDestino: { id: principal.id }, activo: true } as any,
    order: { id: 'DESC' },
  });
  const v = c ? Number(c.compraOficial) : 0;
  return v > 0 ? v : null;
}

const descripcion = (d: RedDeuda) => `CONVENIO RED ${d.tipo} ${d.monedaIso} ${d.monto}`.slice(0, 200);
const observacion = (d: RedDeuda) =>
  `${d.concepto} · uuid ${d.uuid}`
  + (d.cuotas != null || d.interes != null ? ' · Cuotas e interés acordados: no se calculan en el sistema' : '')
  + ' · Se gestiona desde la red de convenios';

export type ResultadoAplicar =
  | { error: string }
  | { cuentaPorCobrarId?: number; cuentaPorPagarId?: number; cotizacion: string };

/** Crea la CxC o la CxP de la deuda. Corre en la transacción del llamador: si algo falla, no queda nada. */
export async function aplicarDeudaEnCuentas(m: EntityManager, d: RedDeuda, par: RedEmpresaPar, autor: Usuario | null): Promise<ResultadoAplicar> {
  const moneda = await monedaPorIso(m, d.monedaIso);
  if (!moneda) return { error: `La moneda ${d.monedaIso} no existe en este sistema` };
  const monto = Number(d.monto);
  const hoy = new Date();
  const fechaInicio = new Date(`${d.fechaDocumento}T12:00:00`);
  const venc = d.fechaVencimiento ? new Date(`${d.fechaVencimiento}T12:00:00`) : fechaInicio;
  const autorId = autor?.id ?? null;

  if (d.rolPropio === 'ACREEDORA') {
    if (!par.clienteId) return { error: 'Falta el cliente de la empresa par: cargalo y aplicá de nuevo' };
    const cot = await cotizacionGs(m, moneda);
    if (cot == null) return { error: `No hay cotización vigente de ${d.monedaIso}: cargala y aplicá de nuevo` };
    const cpc: CuentaPorCobrar = await m.getRepository(CuentaPorCobrar).save(m.getRepository(CuentaPorCobrar).create({
      cliente: { id: par.clienteId } as any, tipo: CuentaPorCobrarTipo.OTRO, descripcion: descripcion(d),
      montoTotal: monto, montoCobrado: 0, cantidadCuotas: 1, fechaInicio, moneda: { id: moneda.id } as any,
      estado: CuentaPorCobrarEstado.ACTIVO, observacion: observacion(d), createdBy: autorId as any, updatedBy: autorId as any,
    } as any) as unknown as CuentaPorCobrar);
    await m.getRepository(CuentaPorCobrarCuota).save(m.getRepository(CuentaPorCobrarCuota).create({
      cuentaPorCobrar: { id: cpc.id } as any, numero: 1, fechaVencimiento: venc, monto, montoCobrado: 0,
      estado: CuentaPorCobrarCuotaEstado.PENDIENTE,
    } as any));
    // El saldo del cliente va en guaraníes (como el resto de Gourmet).
    const montoGs = Math.round(monto * cot);
    await m.getRepository(MovimientoCliente).save(m.getRepository(MovimientoCliente).create({
      cliente: { id: par.clienteId } as any, tipo: MovimientoClienteTipo.CARGO, monto: montoGs, fecha: hoy,
      cuentaPorCobrarId: cpc.id, cotizacion: cot, observacion: `CARGO CPC #${cpc.id} - ${descripcion(d)}`,
      registradoPor: autor ?? undefined,
    } as any));
    await ajustarSaldoCliente(m, par.clienteId, montoGs);
    return { cuentaPorCobrarId: cpc.id, cotizacion: String(cot) };
  }

  if (!par.proveedorId) return { error: 'Falta el proveedor de la empresa par: cargalo y aplicá de nuevo' };
  const cpp: CuentaPorPagar = await m.getRepository(CuentaPorPagar).save(m.getRepository(CuentaPorPagar).create({
    descripcion: descripcion(d), tipo: CuentaPorPagarTipo.OTRO, proveedor: { id: par.proveedorId } as any,
    montoTotal: monto, montoPagado: 0, moneda: { id: moneda.id } as any, fechaInicio, cantidadCuotas: 1,
    estado: CuentaPorPagarEstado.ACTIVO, observacion: observacion(d), createdBy: autorId as any, updatedBy: autorId as any,
  } as any) as unknown as CuentaPorPagar);
  await m.getRepository(CuentaPorPagarCuota).save(m.getRepository(CuentaPorPagarCuota).create({
    cuentaPorPagar: { id: cpp.id } as any, numero: 1, fechaVencimiento: venc, monto, montoPagado: 0, estado: CuotaEstado.PENDIENTE,
  } as any));
  return { cuentaPorPagarId: cpp.id, cotizacion: '1' };
}

/**
 * Deshace lo aplicado (descuadre): cancela la CxC con AJUSTE_NEGATIVO del cargo, o cancela la CxP. Devuelve el
 * problema si ya hay cobros o pagos (no se toca nada), o null si quedó revertida.
 */
export async function revertirDeudaEnCuentas(m: EntityManager, d: RedDeuda): Promise<string | null> {
  if (d.cuentaPorCobrarId) {
    const cpc = await m.getRepository(CuentaPorCobrar).findOne({ where: { id: d.cuentaPorCobrarId }, relations: ['cliente'] });
    if (cpc && Number(cpc.montoCobrado) > 0) return 'ya tiene cobros en esta empresa';
    if (cpc && cpc.estado !== CuentaPorCobrarEstado.CANCELADO) {
      const cargo = await m.getRepository(MovimientoCliente).findOne({
        where: { cuentaPorCobrarId: cpc.id, tipo: MovimientoClienteTipo.CARGO } as any,
      });
      const montoGs = cargo ? Number(cargo.monto) : 0;
      await m.getRepository(CuentaPorCobrar).update({ id: cpc.id }, {
        estado: CuentaPorCobrarEstado.CANCELADO, fechaCancelacion: new Date(),
        motivoCancelacion: 'Revertida por descuadre de la red de convenios',
      });
      await m.getRepository(CuentaPorCobrarCuota).update({ cuentaPorCobrar: { id: cpc.id } } as any, { estado: CuentaPorCobrarCuotaEstado.CANCELADO });
      if (montoGs > 0) {
        await m.getRepository(MovimientoCliente).save(m.getRepository(MovimientoCliente).create({
          cliente: { id: cpc.cliente.id } as any, tipo: MovimientoClienteTipo.AJUSTE_NEGATIVO, monto: montoGs, fecha: new Date(),
          cuentaPorCobrarId: cpc.id, observacion: `Reversión convenio (descuadre) · uuid ${d.uuid}`,
        } as any));
        await ajustarSaldoCliente(m, cpc.cliente.id, -montoGs);
      }
    }
  }
  if (d.cuentaPorPagarId) {
    const cpp = await m.getRepository(CuentaPorPagar).findOne({ where: { id: d.cuentaPorPagarId } });
    if (cpp && Number(cpp.montoPagado) > 0) return 'ya tiene pagos en esta empresa';
    if (cpp && cpp.estado !== CuentaPorPagarEstado.CANCELADO) {
      await m.getRepository(CuentaPorPagar).update({ id: cpp.id }, { estado: CuentaPorPagarEstado.CANCELADO });
      await m.getRepository(CuentaPorPagarCuota).update({ cuentaPorPagar: { id: cpp.id } } as any, { estado: CuotaEstado.CANCELADA });
    }
  }
  return null;
}
