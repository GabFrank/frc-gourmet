import { EntityManager } from 'typeorm';
import { RedDeuda } from '../../../src/app/database/entities/red/red-deuda.entity';

/**
 * Red de convenios, G2a (#381): las CxC y CxP de una deuda entre empresas no se cobran, pagan ni cancelan por las
 * pantallas comunes. Si se pagaran acá a mano, la otra empresa nunca se enteraría y las dos copias quedarían
 * distintas. Se gestionan desde la red (G2b), o se pasan a manual con la red apagada.
 */
export const MENSAJE_DEUDA_RED = 'Esta cuenta es una deuda entre empresas de la red de convenios: se gestiona desde Financiero > Red de convenios';

export async function deudaDeRedPorCuenta(m: EntityManager, ref: {
  cuentaPorCobrarId?: number | null; cuentaPorPagarId?: number | null;
  cpcCuotaId?: number | null; cppCuotaId?: number | null;
}): Promise<RedDeuda | null> {
  let cpcId = ref.cuentaPorCobrarId ?? null;
  let cppId = ref.cuentaPorPagarId ?? null;
  if (!cpcId && ref.cpcCuotaId) {
    const r = await m.query(`SELECT cuenta_por_cobrar_id AS id FROM cuentas_por_cobrar_cuotas WHERE id = $1`.replace('$1', m.connection.options.type === 'postgres' ? '$1' : '?'), [ref.cpcCuotaId]);
    cpcId = r[0]?.id ?? null;
  }
  if (!cppId && ref.cppCuotaId) {
    const r = await m.query(`SELECT cuenta_por_pagar_id AS id FROM cuentas_por_pagar_cuotas WHERE id = $1`.replace('$1', m.connection.options.type === 'postgres' ? '$1' : '?'), [ref.cppCuotaId]);
    cppId = r[0]?.id ?? null;
  }
  if (!cpcId && !cppId) return null;
  const repo = m.getRepository(RedDeuda);
  const d = cpcId ? await repo.findOne({ where: { cuentaPorCobrarId: Number(cpcId) } }) : null;
  return d ?? (cppId ? await repo.findOne({ where: { cuentaPorPagarId: Number(cppId) } }) : null);
}

/** Frena la operación común si la cuenta es de una deuda de la red que no se pasó a manual. */
export async function asegurarNoEsDeudaDeRed(m: EntityManager, ref: Parameters<typeof deudaDeRedPorCuenta>[1]): Promise<void> {
  const d = await deudaDeRedPorCuenta(m, ref);
  if (d && !d.manualDesde) throw new Error(MENSAJE_DEUDA_RED);
}
