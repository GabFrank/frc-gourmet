import { EntityManager } from 'typeorm';
import { RedDeuda } from '../../../src/app/database/entities/red/red-deuda.entity';
import { CuentaPorPagarCuota } from '../../../src/app/database/entities/financiero/cuenta-por-pagar-cuota.entity';
import { CuotaEstado } from '../../../src/app/database/entities/financiero/cuentas-por-pagar-enums';
import { CuentaPorCobrarCuota } from '../../../src/app/database/entities/financiero/cuenta-por-cobrar-cuota.entity';
import { aplicarCobroConsolidadoCpc, revertirCobroConsolidadoCpc } from '../../handlers/cuentas-por-cobrar.handler';
import { aplicarEstadoPagoCuota, revertirEstadoPagoCuota } from '../../handlers/cuentas-por-pagar.handler';
import { AsientosRedComp } from './red-compensacion.service';

/**
 * Red de convenios, G2c (#381): asiento de cada ítem de una compensación, sin mover caja ni banco.
 * DEUDORA: baja la cuota abierta de la CxP DEUDA (flag `desdeRedConvenios`); ACREEDORA: cobra la cuota de la CxC DEUDA.
 * La reversión (anulación) repone sobre la última cuota con algo aplicado.
 */
const qr = (m: EntityManager): any => (m as any).queryRunner ?? { manager: m };

async function cuotasCxp(m: EntityManager, d: RedDeuda): Promise<CuentaPorPagarCuota[]> {
  if (!d.cuentaPorPagarId) throw new Error('La deuda no tiene su cuenta por pagar');
  return m.getRepository(CuentaPorPagarCuota).createQueryBuilder('c')
    .where('c.cuenta_por_pagar_id = :id', { id: d.cuentaPorPagarId }).orderBy('c.numero', 'ASC').getMany();
}
async function cuotasCxc(m: EntityManager, d: RedDeuda): Promise<CuentaPorCobrarCuota[]> {
  if (!d.cuentaPorCobrarId) throw new Error('La deuda no tiene su cuenta por cobrar');
  return m.getRepository(CuentaPorCobrarCuota).createQueryBuilder('c')
    .where('c.cuenta_por_cobrar_id = :id', { id: d.cuentaPorCobrarId }).orderBy('c.numero', 'ASC').getMany();
}

export const asientosRedComp: AsientosRedComp = {
  async aplicar(m, _c, i, d, opts) {
    const monto = Number(i.monto);
    if (d.rolPropio === 'ACREEDORA') {
      const cuota = (await cuotasCxc(m, d)).find((c: any) => Number(c.montoCobrado) < Number(c.monto) - 0.005);
      if (!cuota) throw new Error('La cuenta por cobrar de la deuda no tiene cuotas abiertas');
      await aplicarCobroConsolidadoCpc(qr(m), cuota.id, monto, 0, null as any, null, m.connection);
      return;
    }
    const cuota = (await cuotasCxp(m, d)).find((c) => c.estado !== CuotaEstado.PAGADA && c.estado !== CuotaEstado.CANCELADA);
    if (!cuota) throw new Error('La cuenta por pagar de la deuda no tiene cuotas abiertas');
    await aplicarEstadoPagoCuota(qr(m), cuota.id, monto, null, m.connection, opts.desdeRedConvenios === true);
  },

  async revertir(m, _c, i, d) {
    const monto = Number(i.monto);
    if (d.rolPropio === 'ACREEDORA') {
      const cuota = (await cuotasCxc(m, d)).reverse().find((c: any) => Number(c.montoCobrado) > 0.005);
      if (cuota) await revertirCobroConsolidadoCpc(qr(m), cuota.id, monto, null as any, null, m.connection);
      return;
    }
    const cuota = (await cuotasCxp(m, d)).reverse().find((c: any) => Number(c.montoPagado ?? 0) > 0.005 || c.estado === CuotaEstado.PAGADA);
    if (cuota) await revertirEstadoPagoCuota(qr(m), cuota.id, monto, null, m.connection);
  },
};
