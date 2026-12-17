/**
 * Aprobación automática del día 1 (docs/planes/PLAN-credito-al-aprobar-y-aprobacion-dia1.md): una liquidación
 * que aprobó el sistema no se paga sin la marca «Revisado» de RRHH. Las aprobadas a mano se pagan como siempre.
 * Todo camino que pasa una liquidación a PAGADA llama a `assertLiquidacionPagable`.
 */
export const MSG_SIN_REVISAR = 'REVISÁ LA LIQUIDACIÓN ANTES DE PAGARLA: LA APROBÓ EL SISTEMA Y NO TIENE LA MARCA «REVISADO»';

export function liquidacionSinRevisar(l: { aprobadaAutomatica?: any; revisado?: any } | null | undefined): boolean {
  return !!l && !!l.aprobadaAutomatica && !l.revisado;
}

export function assertLiquidacionPagable(l: { id?: number; aprobadaAutomatica?: any; revisado?: any } | null | undefined): void {
  if (liquidacionSinRevisar(l)) throw new Error(`${MSG_SIN_REVISAR} (#${l?.id})`);
}
