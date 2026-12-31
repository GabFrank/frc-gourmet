import { Column, Entity, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseModel } from '../base.entity';
import { Funcionario } from './funcionario.entity';

export enum AguinaldoEstado {
  CALCULADO = 'CALCULADO',
  APROBADO = 'APROBADO',
  /** Pagado en parte: queda saldo pendiente (PLAN-aguinaldo-manual-parcial). */
  PARCIAL = 'PARCIAL',
  PAGADO = 'PAGADO',
}

@Entity('aguinaldos')
@Index(['funcionario', 'anio'])
export class Aguinaldo extends BaseModel {
  @ManyToOne(() => Funcionario)
  @JoinColumn({ name: 'funcionario_id' })
  funcionario!: Funcionario;

  @Column({ type: 'int' })
  anio!: number;

  @Column({
    name: 'monto_calculado',
    type: 'decimal',
    precision: 18,
    scale: 2,
    default: 0,
  })
  montoCalculado!: number;

  /**
   * Monto fijado a mano (PLAN-aguinaldo-manual-parcial). Si existe, es el monto
   * a pagar; `monto_calculado` queda como referencia y el recálculo no lo pisa.
   */
  @Column({ name: 'monto_manual', type: 'decimal', precision: 18, scale: 2, nullable: true })
  montoManual?: number | null;

  @Column({ name: 'monto_manual_motivo', type: 'text', nullable: true })
  montoManualMotivo?: string | null;

  @Column({ name: 'monto_manual_por_id', type: 'int', nullable: true })
  montoManualPorId?: number | null;

  @Column({ name: 'monto_manual_en', nullable: true })
  montoManualEn?: Date;

  @Column({ name: 'meses_trabajados', type: 'int', default: 0 })
  mesesTrabajados!: number;

  @Column({ name: 'fecha_pago', nullable: true })
  fechaPago?: Date;

  @Column({ name: 'liquidacion_id', type: 'int', nullable: true })
  liquidacionId?: number;

  /** Lo que se va a deber al 31/12 (informativo, como en FRC Comercial). */
  @Column({ name: 'monto_proyectado', type: 'decimal', precision: 18, scale: 2, nullable: true })
  montoProyectado?: number;

  @Column({ name: 'monto_anterior', type: 'decimal', precision: 18, scale: 2, nullable: true })
  montoAnterior?: number;

  @Column({ name: 'recalculado_en', nullable: true })
  recalculadoEn?: Date;

  @Column({ name: 'aprobado_por_id', type: 'int', nullable: true })
  aprobadoPorId?: number;

  @Column({ name: 'fecha_aprobacion', nullable: true })
  fechaAprobacion?: Date;

  /** CAJA_MAYOR | CUENTA_BANCARIA cuando se pagó aparte (sin liquidación). */
  @Column({ name: 'fuente_pago', type: 'varchar', length: 20, nullable: true })
  fuentePago?: string;

  @Column({ name: 'movimiento_id', type: 'int', nullable: true })
  movimientoId?: number;

  @Column({ name: 'cuenta_bancaria_id', type: 'int', nullable: true })
  cuentaBancariaId?: number;

  @Column({ type: 'text', nullable: true })
  observacion?: string;

  @Column({
    type: 'text',
    enum: AguinaldoEstado,
    default: AguinaldoEstado.CALCULADO,
  })
  estado!: AguinaldoEstado;
}

/** Monto a pagar: el manual si se fijó, si no el calculado. */
export function montoAPagarAguinaldo(a: { montoManual?: number | string | null; montoCalculado?: number | string | null }): number {
  if (a.montoManual !== null && a.montoManual !== undefined && String(a.montoManual) !== '') return Number(a.montoManual);
  return Number(a.montoCalculado || 0);
}
