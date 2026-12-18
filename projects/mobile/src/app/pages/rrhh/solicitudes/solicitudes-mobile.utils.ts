import { ftMensajeError } from '../funciones-tareas/ft-mobile.utils';

export const SOL_ESTADO_ETIQUETA: Record<string, string> = {
  PENDIENTE: 'Pendiente',
  CONSULTA: 'Te consultaron',
  APROBADA: 'Autorizada',
  RECHAZADA: 'Rechazada',
  CANCELADA: 'Cancelada',
};

/** Mensaje del RPC en minúsculas legibles (el servidor manda mayúsculas). */
export function solMensajeError(e: unknown, fallback: string): string {
  const m = ftMensajeError(e, fallback);
  return m === m.toUpperCase() ? m.charAt(0) + m.slice(1).toLowerCase() : m;
}
