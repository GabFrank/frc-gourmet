import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * Red de convenios, G2c (#381): compensación de saldos cruzados entre dos empresas (`CompensacionService` de FRC
 * Comercial, F2c). Cada empresa guarda su copia con el mismo uuid; la PROPONENTE la arma y la ARBITRA la confirma o
 * rechaza. Mientras está en `CON_RESERVA` las deudas de sus ítems quedan bloqueadas para pagos.
 */
export enum RedCompEstado {
  PROPUESTO = 'PROPUESTO',
  RETIRO_PENDIENTE = 'RETIRO_PENDIENTE',
  CONFIRMADO = 'CONFIRMADO',
  APLICADO = 'APLICADO',
  DESCUADRE = 'DESCUADRE',
  ANULACION_PENDIENTE = 'ANULACION_PENDIENTE',
  RECHAZADO = 'RECHAZADO',
  RETIRADO = 'RETIRADO',
  ANULADO = 'ANULADO',
}

/** Estados con las deudas reservadas (igual que `CompensacionService.CON_RESERVA`). */
export const RED_COMP_CON_RESERVA: RedCompEstado[] = [
  RedCompEstado.PROPUESTO, RedCompEstado.RETIRO_PENDIENTE, RedCompEstado.CONFIRMADO,
  RedCompEstado.DESCUADRE, RedCompEstado.ANULACION_PENDIENTE,
];

export type RedCompRol = 'PROPONENTE' | 'ARBITRA';

@Entity('red_compensaciones')
export class RedCompensacion {
  @PrimaryGeneratedColumn()
  id!: number;

  @Index('uq_red_comp_uuid', { unique: true })
  @Column({ type: 'varchar', length: 36 })
  uuid!: string;

  @Column({ name: 'empresa_par_id', type: 'int' })
  empresaParId!: number;

  @Column({ name: 'rol_propio', type: 'varchar', length: 10 })
  rolPropio!: RedCompRol;

  @Column({ name: 'moneda_iso', type: 'varchar', length: 3, nullable: true })
  monedaIso?: string | null;

  /** Total de cada lado, texto con 2 decimales (como entra en el hash). */
  @Column({ type: 'varchar', length: 30, nullable: true })
  monto?: string | null;

  @Column({ type: 'varchar', length: 20, default: RedCompEstado.PROPUESTO })
  estado!: RedCompEstado;

  @Column({ name: 'hash_sha256', type: 'varchar', length: 64 })
  hashSha256!: string;

  @Column({ name: 'vence_en', type: 'varchar', length: 30, nullable: true })
  venceEn?: string | null;

  /** Registro de un retiro de una propuesta que nunca se guardó: impide procesarla si llega después. */
  @Column({ type: 'boolean', default: false })
  lapida!: boolean;

  @Column({ type: 'varchar', length: 500, nullable: true })
  motivo?: string | null;

  @Column({ name: 'error_aplicacion', type: 'varchar', length: 500, nullable: true })
  errorAplicacion?: string | null;

  @Column({ type: 'int', default: 0 })
  version!: number;

  @Column({ name: 'usuario_id', type: 'int', nullable: true })
  usuarioId?: number | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}

@Entity('red_compensacion_items')
export class RedCompensacionItem {
  @PrimaryGeneratedColumn()
  id!: number;

  @Index('ix_red_comp_item_comp')
  @Column({ name: 'compensacion_id', type: 'int' })
  compensacionId!: number;

  @Index('ix_red_comp_item_deuda')
  @Column({ name: 'deuda_id', type: 'int' })
  deudaId!: number;

  /** uuid de la deuda, tal como viaja en `items[{deuda, monto}]`. */
  @Column({ name: 'deuda_uuid', type: 'varchar', length: 36 })
  deudaUuid!: string;

  @Column({ type: 'varchar', length: 30 })
  monto!: string;

  /** La deuda queda bloqueada para pagos mientras la compensación está en curso (`CompensacionReservas`). */
  @Column({ name: 'reserva_activa', type: 'boolean', default: false })
  reservaActiva!: boolean;

  /** ISO; aplicado y no revertido = baja el saldo abierto de la deuda. */
  @Column({ name: 'aplicado_en', type: 'varchar', length: 30, nullable: true })
  aplicadoEn?: string | null;

  @Column({ name: 'revertido_en', type: 'varchar', length: 30, nullable: true })
  revertidoEn?: string | null;
}

@Entity('red_compensacion_eventos')
export class RedCompensacionEvento {
  @PrimaryGeneratedColumn()
  id!: number;

  @Index('ix_red_comp_evento_comp')
  @Column({ name: 'compensacion_id', type: 'int' })
  compensacionId!: number;

  @Column({ name: 'estado_desde', type: 'varchar', length: 20, nullable: true })
  estadoDesde?: string | null;

  @Column({ name: 'estado_hasta', type: 'varchar', length: 20 })
  estadoHasta!: string;

  @Column({ type: 'varchar', length: 6 })
  origen!: 'LOCAL' | 'PAR';

  @Column({ type: 'varchar', length: 500, nullable: true })
  detalle?: string | null;

  @Column({ name: 'mensaje_uuid', type: 'varchar', length: 36, nullable: true })
  mensajeUuid?: string | null;

  @Column({ name: 'usuario_id', type: 'int', nullable: true })
  usuarioId?: number | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;
}
