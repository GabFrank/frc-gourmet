/** Tipos de solicitud del funcionario. Hoy VALE; el motor admite sumar VACACION, DIA_LIBRE, PERMISO. */
export enum SolicitudTipo {
  VALE = 'VALE',
}

export enum SolicitudEstado {
  PENDIENTE = 'PENDIENTE',
  /** El que gestiona preguntó algo; vuelve a PENDIENTE cuando el funcionario responde. */
  CONSULTA = 'CONSULTA',
  APROBADA = 'APROBADA',
  RECHAZADA = 'RECHAZADA',
  /** La retiró el funcionario. */
  CANCELADA = 'CANCELADA',
}

export const SOLICITUD_ESTADOS_ABIERTOS = [SolicitudEstado.PENDIENTE, SolicitudEstado.CONSULTA] as const;
