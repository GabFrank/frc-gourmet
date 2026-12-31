import { EntityManager } from 'typeorm';
import { RedDeuda } from '../../../src/app/database/entities/red/red-deuda.entity';
import { RedDeudaMovimiento } from '../../../src/app/database/entities/red/red-deuda-movimiento.entity';
import { CuentaPorPagarCuota } from '../../../src/app/database/entities/financiero/cuenta-por-pagar-cuota.entity';
import { CuotaEstado } from '../../../src/app/database/entities/financiero/cuentas-por-pagar-enums';
import { CajaMayorMovimiento } from '../../../src/app/database/entities/financiero/caja-mayor-movimiento.entity';
import { TipoMovimiento } from '../../../src/app/database/entities/financiero/caja-mayor-enums';
import { MovimientoBancario, MovimientoBancarioTipo } from '../../../src/app/database/entities/financiero/movimiento-bancario.entity';
import { FormasPago as FormaPago } from '../../../src/app/database/entities/compras/forma-pago.entity';
import { CuentaPorCobrarCuota } from '../../../src/app/database/entities/financiero/cuenta-por-cobrar-cuota.entity';
import { aplicarCobroConsolidadoCpc } from '../../handlers/cuentas-por-cobrar.handler';
import { aplicarEstadoPagoCuota, revertirEstadoPagoCuota } from '../../handlers/cuentas-por-pagar.handler';
import { actualizarSaldoCajaMayor } from '../../handlers/caja-mayor-utils';
import { registrarMovimientoBancario } from '../../utils/movimiento-bancario.utils';
import { ajustarSaldoCuentaBancaria } from '../../utils/saldo-atomico.utils';
import { AsientosRedMov, RedMovPlata } from './red-movimiento.service';
import { monedaPorIso } from './red-deuda-cuentas';

/**
 * Red de convenios, G2b (#381): asientos de plata de los movimientos entre empresas.
 *
 * - Emisora (salida): PAGO baja la cuota abierta de la CxP DEUDA (estado de dominio, con el flag interno
 *   `desdeRedConvenios`) y asienta el egreso en caja mayor o banco; DESEMBOLSO / DEVOLUCION, solo el egreso.
 *   `pagoId` = id de la cuota de CxP pagada; `movimientoCajaId` = id del movimiento de caja mayor o bancario.
 * - Receptora (entrada): PAGO cobra la cuota de la CxC DEUDA por lo informado (PAGO por lo recibido + AJUSTE_NEGATIVO
 *   por la diferencia aceptada) e ingresa lo recibido en caja mayor o banco. `cobroId` = id de la cuota de CxC.
 * - MOV_ANULADO en la emisora: repone la cuota y asienta el contra-movimiento (AJUSTE_POSITIVO).
 *
 * Las observaciones llevan «RED MOV <uuid>» para ubicar el asiento al revertir.
 */

const qr = (m: EntityManager): any => (m as any).queryRunner ?? { manager: m };
const etiqueta = (x: RedDeudaMovimiento) => `RED MOV ${x.uuid}`;

async function formaPagoId(m: EntityManager, plata: RedMovPlata): Promise<number> {
  const id = Number((plata as any).formaPagoId);
  if (id > 0) return id;
  const fp = await m.getRepository(FormaPago).find({ order: { id: 'ASC' } as any, take: 1 });
  if (!fp.length) throw new Error('No hay formas de pago para asentar en caja mayor');
  return fp[0].id;
}

/** Asienta en caja mayor o banco; `signo` +1 ingreso, -1 egreso. Devuelve el id del movimiento. */
async function asentar(m: EntityManager, x: RedDeudaMovimiento, d: RedDeuda, plata: RedMovPlata, signo: 1 | -1,
                       tipoCaja: TipoMovimiento, obs: string): Promise<number> {
  const monto = Math.abs(Number(plata.monto));
  if (plata.fuente === 'BANCO') {
    if (!plata.cuentaBancariaId) throw new Error('Falta la cuenta bancaria');
    await ajustarSaldoCuentaBancaria(m, plata.cuentaBancariaId, signo * monto);
    const mb = await registrarMovimientoBancario(m, m.connection, {
      cuentaBancariaId: plata.cuentaBancariaId,
      tipo: signo > 0 ? MovimientoBancarioTipo.ENTRADA_MANUAL : MovimientoBancarioTipo.SALIDA_MANUAL,
      monto, observacion: `${obs} ${etiqueta(x)}`,
    });
    return mb.id;
  }
  if (!plata.cajaMayorId) throw new Error('Falta la caja mayor');
  const moneda = await monedaPorIso(m, plata.monedaIso || d.monedaIso);
  if (!moneda) throw new Error(`Moneda ${plata.monedaIso || d.monedaIso} no encontrada`);
  const fpId = await formaPagoId(m, plata);
  const mov = await m.save(CajaMayorMovimiento, m.create(CajaMayorMovimiento, {
    cajaMayor: { id: plata.cajaMayorId } as any, tipoMovimiento: tipoCaja, moneda: { id: moneda.id } as any,
    formaPago: { id: fpId } as any, monto, fecha: new Date(), observacion: `${obs} ${etiqueta(x)}`,
  } as any));
  await actualizarSaldoCajaMayor(qr(m), plata.cajaMayorId, moneda.id, fpId, monto, tipoCaja);
  return (mov as any).id;
}

export const asientosRedMov: AsientosRedMov = {
  async salida(m, x, d, plata, opts) {
    let pagoId: number | null = null;
    if (x.tipo === 'PAGO') {
      if (!d.cuentaPorPagarId) throw new Error('La deuda no tiene su cuenta por pagar');
      const cuotas = await m.getRepository(CuentaPorPagarCuota).createQueryBuilder('c')
        .where('c.cuenta_por_pagar_id = :id', { id: d.cuentaPorPagarId })
        .orderBy('c.numero', 'ASC').getMany();
      const cuota = cuotas.find((c) => c.estado !== CuotaEstado.PAGADA && c.estado !== CuotaEstado.CANCELADA);
      if (!cuota) throw new Error('La cuenta por pagar de la deuda no tiene cuotas abiertas');
      await aplicarEstadoPagoCuota(qr(m), cuota.id, Number(x.monto), null, m.connection, opts.desdeRedConvenios === true);
      pagoId = cuota.id;
    }
    const tipo = x.tipo === 'PAGO' ? TipoMovimiento.EGRESO_CUOTA_PRESTAMO : TipoMovimiento.EGRESO_OPERACION_FINANCIERA;
    const movimientoCajaId = await asentar(m, x, d, plata, -1, tipo, `${x.tipo} DEUDA RED #${d.id}`);
    return { pagoId, movimientoCajaId };
  },

  async entrada(m, x, d, plata) {
    let cobroId: number | null = null;
    if (x.tipo === 'PAGO') {
      if (!d.cuentaPorCobrarId) throw new Error('La deuda no tiene su cuenta por cobrar');
      const cuotas = await m.getRepository(CuentaPorCobrarCuota).createQueryBuilder('c')
        .where('c.cuenta_por_cobrar_id = :id', { id: d.cuentaPorCobrarId }).orderBy('c.numero', 'ASC').getMany();
      const cuota = cuotas.find((c: any) => Number(c.montoCobrado) < Number(c.monto) - 0.005);
      if (!cuota) throw new Error('La cuenta por cobrar de la deuda no tiene cuotas abiertas');
      // La deuda baja por lo informado: PAGO por lo recibido y AJUSTE_NEGATIVO por la diferencia aceptada (motivo en el mov).
      const informado = Number(x.monto);
      const recibido = Math.round(Number(plata.monto) * Number(plata.cotizacion ?? 1) * 100) / 100;
      const diferencia = Math.max(0, Math.round((informado - recibido) * 100) / 100);
      await aplicarCobroConsolidadoCpc(qr(m), cuota.id, informado, diferencia, null as any, null, m.connection);
      cobroId = cuota.id;
    }
    const movimientoCajaId = await asentar(m, x, d, plata, 1, TipoMovimiento.INGRESO_OPERACION_FINANCIERA,
      `COBRO ${x.tipo} DEUDA RED #${d.id}`);
    return { cobroId, movimientoCajaId };
  },

  async revertir(m, x, d) {
    if (x.tipo === 'PAGO' && x.pagoId) {
      await revertirEstadoPagoCuota(qr(m), x.pagoId, Number(x.monto), null, m.connection);
    }
    if (!x.movimientoCajaId) return;
    const obs = `ANULACION ${x.tipo} DEUDA RED #${d.id} ${etiqueta(x)}`;
    const cm = await m.getRepository(CajaMayorMovimiento).findOne({
      where: { id: x.movimientoCajaId } as any, relations: ['cajaMayor', 'moneda', 'formaPago'],
    });
    if (cm && String(cm.observacion ?? '').includes(etiqueta(x))) {
      const fpId = (cm as any).formaPago?.id;
      await m.save(CajaMayorMovimiento, m.create(CajaMayorMovimiento, {
        cajaMayor: { id: (cm as any).cajaMayor.id } as any, tipoMovimiento: TipoMovimiento.AJUSTE_POSITIVO,
        moneda: { id: (cm as any).moneda.id } as any, formaPago: { id: fpId } as any,
        monto: Number(cm.monto), fecha: new Date(), observacion: obs,
      } as any));
      await actualizarSaldoCajaMayor(qr(m), (cm as any).cajaMayor.id, (cm as any).moneda.id, fpId, Number(cm.monto), TipoMovimiento.AJUSTE_POSITIVO);
      return;
    }
    const mb = await m.getRepository(MovimientoBancario).findOne({ where: { id: x.movimientoCajaId } as any, relations: ['cuentaBancaria'] });
    if (mb && String(mb.observacion ?? '').toUpperCase().includes(etiqueta(x).toUpperCase())) {
      await ajustarSaldoCuentaBancaria(m, (mb as any).cuentaBancaria.id, Number(mb.monto));
      await registrarMovimientoBancario(m, m.connection, {
        cuentaBancariaId: (mb as any).cuentaBancaria.id, tipo: MovimientoBancarioTipo.AJUSTE_POSITIVO,
        monto: Number(mb.monto), observacion: obs,
      });
    }
  },
};
