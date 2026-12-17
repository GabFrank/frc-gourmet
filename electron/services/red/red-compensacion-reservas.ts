import { EntityManager, IsNull, Not } from 'typeorm';
import { RedCompensacionItem } from '../../../src/app/database/entities/red/red-compensacion.entity';

/**
 * Red de convenios, G2c (#381): reservas de las deudas que están en una compensación (`CompensacionReservas` de FRC
 * Comercial). Mientras la compensación está en curso, la deuda no acepta pagos, desembolsos ni devoluciones.
 */
export class RedCompReservaError extends Error {}

export async function reservada(m: EntityManager, deudaId: number): Promise<boolean> {
  return (await m.getRepository(RedCompensacionItem).count({ where: { deudaId, reservaActiva: true } })) > 0;
}

/** Rechaza la operación si la deuda está en una compensación en curso. */
export async function exigirLibre(m: EntityManager, deudaId: number | null | undefined): Promise<void> {
  if (deudaId != null && (await reservada(m, deudaId)))
    throw new RedCompReservaError('La deuda está en una compensación en curso con la otra empresa:'
      + ' esperá a que se resuelva (o retirala/anulala) antes de operar');
}

/** Compensado y no revertido, en centavos de la moneda de la deuda: baja el saldo abierto. */
export async function compensadoCent(m: EntityManager, deudaId: number): Promise<bigint> {
  const items = await m.getRepository(RedCompensacionItem).find({ where: { deudaId, aplicadoEn: Not(IsNull()), revertidoEn: IsNull() } });
  return items.reduce((t, i) => t + BigInt(Math.round(Number(i.monto) * 100)), 0n);
}

/** Tiene una compensación aplicada sin anular (no se pasa a manual ni se revierte la deuda). */
export async function conCompensacionAplicada(m: EntityManager, deudaId: number): Promise<boolean> {
  return (await m.getRepository(RedCompensacionItem).count({ where: { deudaId, aplicadoEn: Not(IsNull()), revertidoEn: IsNull() } })) > 0;
}
