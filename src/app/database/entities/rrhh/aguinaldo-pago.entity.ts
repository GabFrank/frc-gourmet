import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseModel } from '../base.entity';
import { Aguinaldo } from './aguinaldo.entity';

/**
 * Una línea de pago de un aguinaldo (PLAN-aguinaldo-manual-parcial): parcial,
 * mixto (varias fuentes) o enlazada a un egreso hecho por fuera (`externo`).
 */
@Entity('aguinaldo_pagos')
@Index(['aguinaldo'])
export class AguinaldoPago extends BaseModel {
  @ManyToOne(() => Aguinaldo, { nullable: false })
  @JoinColumn({ name: 'aguinaldo_id' })
  aguinaldo!: Aguinaldo;

  /** CAJA_MAYOR | CUENTA_BANCARIA */
  @Column({ type: 'varchar', length: 20 })
  fuente!: string;

  @Column({ name: 'caja_mayor_movimiento_id', type: 'int', nullable: true })
  cajaMayorMovimientoId?: number | null;

  @Column({ name: 'movimiento_bancario_id', type: 'int', nullable: true })
  movimientoBancarioId?: number | null;

  @Column({ name: 'cuenta_bancaria_id', type: 'int', nullable: true })
  cuentaBancariaId?: number | null;

  @Column({ type: 'decimal', precision: 18, scale: 2 })
  monto!: number;

  @Column()
  fecha!: Date;

  /** true: egreso hecho por fuera y enlazado acá (no generó movimiento). */
  @Column({ default: false })
  externo!: boolean;

  @Column({ default: false })
  anulado!: boolean;

  @Column({ type: 'text', nullable: true })
  observacion?: string | null;
}
