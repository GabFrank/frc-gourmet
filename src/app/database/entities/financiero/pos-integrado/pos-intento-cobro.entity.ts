import { Column, Entity, Index } from 'typeorm';
import { BaseModel } from '../../base.entity';

/**
 * Estados de un intento de cobro con POS integrado.
 *
 * Terminales (liberan el lock de la máquina): APROBADO, RECHAZADO, ERROR, SIN_COBRO, CANCELADO,
 * DESCARTADO, ANULADO, ANULACION_SOLICITADA. SIN_RESPUESTA retiene el lock: el aparato puede
 * seguir procesando ese cobro.
 */
export enum PosIntentoEstado {
  CREADO = 'CREADO',
  ENVIADO_PASO1 = 'ENVIADO_PASO1',
  ESPERANDO_PASO2 = 'ESPERANDO_PASO2',
  ENVIADO_PASO2 = 'ENVIADO_PASO2',
  APROBADO = 'APROBADO',
  RECHAZADO = 'RECHAZADO',
  /** El POS seguro no recibió nada. */
  ERROR = 'ERROR',
  /** La operación no avanzó y el protocolo garantiza que no hubo cobro. */
  SIN_COBRO = 'SIN_COBRO',
  /** Se envió y no volvió respuesta: el POS PUDO haber cobrado. Bloquea finalizar la venta. */
  SIN_RESPUESTA = 'SIN_RESPUESTA',
  CANCELADO = 'CANCELADO',
  /** Un supervisor declaró que no hubo cobro. */
  DESCARTADO = 'DESCARTADO',
  ANULADO = 'ANULADO',
  /** Anulación pedida al proveedor por fuera del sistema (sin API). */
  ANULACION_SOLICITADA = 'ANULACION_SOLICITADA',
}

export const POS_ESTADOS_ACTIVOS: readonly PosIntentoEstado[] = [
  PosIntentoEstado.CREADO, PosIntentoEstado.ENVIADO_PASO1, PosIntentoEstado.ESPERANDO_PASO2,
  PosIntentoEstado.ENVIADO_PASO2, PosIntentoEstado.SIN_RESPUESTA,
];

/** Un pedido de cobro a un POS integrado: se persiste ANTES de llamar al aparato. */
@Entity('pos_intentos_cobro')
export class PosIntentoCobro extends BaseModel {
  /** Lo que viaja al renderer (no el id secuencial). */
  @Index('UQ_pos_intentos_cobro_token', { unique: true })
  @Column({ type: 'varchar', length: 36 })
  token!: string;

  /** Identificador único para el POS; por reloj, no por secuencia (un restore no lo repite). */
  @Index('UQ_pos_intentos_cobro_factura_nro', { unique: true })
  @Column({ name: 'factura_nro', type: 'varchar', length: 20 })
  facturaNro!: string;

  @Column({ name: 'maquina_pos_id', type: 'int' })
  maquinaPosId!: number;

  /** = maquina_pos_id mientras el intento no es terminal. Único: es el lock del POS. */
  @Index('UQ_pos_intentos_cobro_lock', { unique: true })
  @Column({ name: 'lock_maquina_pos_id', type: 'int', nullable: true })
  lockMaquinaPosId?: number | null;

  @Column({ type: 'varchar', length: 40 })
  integracion!: string;

  @Column({ type: 'varchar', length: 30 })
  operacion!: string;

  @Index('IDX_pos_intentos_cobro_estado')
  @Column({ type: 'varchar', length: 30, default: PosIntentoEstado.CREADO })
  estado!: PosIntentoEstado;

  /** Guaraníes enteros: lo que va al POS. */
  @Column({ type: 'int' })
  monto!: number;

  /** Moneda en la que se registra la línea (la de la cuenta de la máquina). */
  @Column({ name: 'moneda_id', type: 'int', nullable: true })
  monedaId?: number | null;

  /** Si el saldo de la venta estaba en otra moneda: cuánto era y con qué cotización se convirtió. */
  @Column({ name: 'monto_origen', type: 'decimal', precision: 18, scale: 6, nullable: true })
  montoOrigen?: number | null;

  @Column({ name: 'moneda_origen_id', type: 'int', nullable: true })
  monedaOrigenId?: number | null;

  @Column({ type: 'decimal', precision: 18, scale: 6, nullable: true })
  cotizacion?: number | null;

  @Column({ name: 'parametros_json', type: 'text', nullable: true })
  parametrosJson?: string | null;

  /** Medio que eligió el cajero (si el POS no informa otro, manda este). */
  @Column({ name: 'medio_elegido', type: 'varchar', length: 20, nullable: true })
  medioElegido?: string | null;

  @Index('IDX_pos_intentos_cobro_venta')
  @Column({ name: 'venta_id', type: 'int', nullable: true })
  ventaId?: number | null;

  @Index('IDX_pos_intentos_cobro_caja')
  @Column({ name: 'caja_id', type: 'int', nullable: true })
  cajaId?: number | null;

  @Column({ name: 'pago_id', type: 'int', nullable: true })
  pagoId?: number | null;

  @Column({ name: 'dispositivo_id', type: 'int', nullable: true })
  dispositivoId?: number | null;

  @Column({ name: 'usuario_id', type: 'int', nullable: true })
  usuarioId?: number | null;

  @Column({ type: 'varchar', length: 12, nullable: true })
  bin?: string | null;

  @Column({ type: 'varchar', length: 12, nullable: true })
  nsu?: string | null;

  /** Body exacto enviado (para reenviarlo idéntico al recuperar). */
  @Column({ name: 'cuerpo_paso1', type: 'text', nullable: true })
  cuerpoPaso1?: string | null;

  @Column({ name: 'cuerpo_paso2', type: 'text', nullable: true })
  cuerpoPaso2?: string | null;

  @Column({ name: 'respuesta_cruda', type: 'text', nullable: true })
  respuestaCruda?: string | null;

  @Column({ name: 'codigo_autorizacion', type: 'varchar', length: 20, nullable: true })
  codigoAutorizacion?: string | null;

  @Column({ name: 'numero_referencia', type: 'varchar', length: 30, nullable: true })
  numeroReferencia?: string | null;

  @Column({ name: 'pan_enmascarado', type: 'varchar', length: 30, nullable: true })
  panEnmascarado?: string | null;

  @Column({ name: 'nombre_tarjeta', type: 'varchar', length: 60, nullable: true })
  nombreTarjeta?: string | null;

  @Column({ name: 'issuer_id', type: 'varchar', length: 5, nullable: true })
  issuerId?: string | null;

  /** Medio de acreditación resuelto (CREDITO / DEBITO / QR). */
  @Column({ type: 'varchar', length: 20, nullable: true })
  medio?: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  marca?: string | null;

  @Column({ name: 'cuotas_informadas', type: 'int', nullable: true })
  cuotasInformadas?: number | null;

  @Column({ name: 'monto_aprobado', type: 'int', nullable: true })
  montoAprobado?: number | null;

  @Column({ name: 'terminal_informada', type: 'varchar', length: 30, nullable: true })
  terminalInformada?: string | null;

  @Column({ name: 'comercio_informado', type: 'varchar', length: 30, nullable: true })
  comercioInformado?: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  mensaje?: string | null;

  @Column({ type: 'boolean', default: false })
  revisar!: boolean;

  @Column({ name: 'motivo_revision', type: 'varchar', length: 500, nullable: true })
  motivoRevision?: string | null;

  /**
   * Línea de pago creada con este cobro. APROBADO + null = huérfano. `0` = reclamado por un
   * `createPagoDetalle` en curso (si quedó así por un corte, se repara al leer).
   */
  @Index('IDX_pos_intentos_cobro_pago_detalle')
  @Column({ name: 'pago_detalle_id', type: 'int', nullable: true })
  pagoDetalleId?: number | null;

  // Sin `type` explícito (datetime en SQLite, timestamp en Postgres) y sin unión con null:
  // sobre `Date | null` TypeORM no infiere el tipo (pitfall de la skill).
  @Column({ name: 'iniciado_en', nullable: true })
  iniciadoEn?: Date;

  @Column({ name: 'finalizado_en', nullable: true })
  finalizadoEn?: Date;

  @Column({ name: 'resuelto_por_id', type: 'int', nullable: true })
  resueltoPorId?: number | null;

  /** DESCARTADO / VINCULADO / ANULADO / ANULACION_SOLICITADA / CONFIRMADO. */
  @Column({ type: 'varchar', length: 30, nullable: true })
  resolucion?: string | null;

  @Column({ name: 'observacion_resolucion', type: 'varchar', length: 255, nullable: true })
  observacionResolucion?: string | null;
}
