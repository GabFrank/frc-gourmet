import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * Red de convenios, G2b (#381): movimiento de plata de una deuda entre empresas (`DeudaMovimientoService` de FRC
 * Comercial, F2b). Cada empresa guarda su copia con el mismo uuid. La que manda la plata (EMISOR) la informa; la
 * que la recibe (ARBITRO) es la única que concilia o rechaza por diferencia.
 */
export enum RedMovEstado {
  INFORMADO = 'INFORMADO',
  CONCILIADO = 'CONCILIADO',
  DIFERENCIA = 'DIFERENCIA',
  ANULACION_PENDIENTE = 'ANULACION_PENDIENTE',
  ANULADO = 'ANULADO',
}

export type RedMovTipo = 'DESEMBOLSO' | 'PAGO' | 'DEVOLUCION';
export type RedMovLado = 'EMISOR' | 'ARBITRO';

@Entity('red_deuda_movimientos')
export class RedDeudaMovimiento {
  @PrimaryGeneratedColumn()
  id!: number;

  @Index('uq_red_deuda_mov_uuid', { unique: true })
  @Column({ type: 'varchar', length: 36 })
  uuid!: string;

  @Index('ix_red_deuda_mov_deuda')
  @Column({ name: 'deuda_id', type: 'int' })
  deudaId!: number;

  @Column({ type: 'varchar', length: 12 })
  tipo!: RedMovTipo;

  @Column({ type: 'varchar', length: 7 })
  lado!: RedMovLado;

  /** En la moneda de la deuda, texto plano con 2 decimales (como entra en el hash). */
  @Column({ type: 'varchar', length: 30 })
  monto!: string;

  @Column({ name: 'moneda_salida', type: 'varchar', length: 3, nullable: true })
  monedaSalida?: string | null;

  @Column({ name: 'monto_salida', type: 'varchar', length: 30, nullable: true })
  montoSalida?: string | null;

  /** uuid del movimiento que esta DEVOLUCION devuelve. */
  @Column({ type: 'varchar', length: 36, nullable: true })
  devuelve?: string | null;

  @Column({ type: 'varchar', length: 20, default: RedMovEstado.INFORMADO })
  estado!: RedMovEstado;

  @Column({ type: 'varchar', length: 500, nullable: true })
  detalle?: string | null;

  /** COMISION_BANCARIA o DIFERENCIA_CAMBIO cuando se concilió con diferencia. */
  @Column({ name: 'motivo_diferencia', type: 'varchar', length: 20, nullable: true })
  motivoDiferencia?: string | null;

  @Column({ name: 'monto_recibido', type: 'varchar', length: 30, nullable: true })
  montoRecibido?: string | null;

  @Column({ name: 'hash_sha256', type: 'varchar', length: 64 })
  hashSha256!: string;

  @Column({ type: 'int', default: 0 })
  version!: number;

  @Column({ name: 'pago_id', type: 'int', nullable: true })
  pagoId?: number | null;

  @Column({ name: 'cobro_id', type: 'int', nullable: true })
  cobroId?: number | null;

  @Column({ name: 'movimiento_caja_id', type: 'int', nullable: true })
  movimientoCajaId?: number | null;

  @Column({ name: 'usuario_id', type: 'int', nullable: true })
  usuarioId?: number | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
