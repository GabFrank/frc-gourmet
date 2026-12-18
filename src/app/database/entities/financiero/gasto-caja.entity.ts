import { Column, Entity, ManyToOne, JoinColumn } from 'typeorm';
import { BaseModel } from '../base.entity';

/**
 * Gasto pagado con el efectivo de la **caja de venta** (PdV), a diferencia de
 * `Gasto` que pertenece a Caja Mayor. Descuenta del cajón de la caja abierta y
 * se refleja en el resumen de cierre.
 */
@Entity('gastos_caja')
export class GastoCaja extends BaseModel {
  @ManyToOne('Caja', { nullable: false, createForeignKeyConstraints: false })
  @JoinColumn({ name: 'caja_id' })
  caja!: any;

  @ManyToOne('GastoCategoria', { nullable: true, createForeignKeyConstraints: false })
  @JoinColumn({ name: 'gasto_categoria_id' })
  gastoCategoria?: any;

  @Column({ type: 'varchar', length: 255 })
  descripcion!: string;

  @Column({ type: 'decimal', precision: 18, scale: 2 })
  monto!: number;

  @ManyToOne('Moneda', { nullable: true, createForeignKeyConstraints: false })
  @JoinColumn({ name: 'moneda_id' })
  moneda?: any;

  @ManyToOne('FormasPago', { nullable: true, createForeignKeyConstraints: false })
  @JoinColumn({ name: 'forma_pago_id' })
  formaPago?: any;

  @Column({ name: 'fecha' })
  fecha!: Date;

  /** ACTIVO | ANULADO */
  @Column({ type: 'varchar', default: 'ACTIVO' })
  estado!: string;

  @Column({ name: 'motivo_anulacion', type: 'text', nullable: true })
  motivoAnulacion?: string;

  // ── Pago de jornal (docs/planes/PLAN-pago-jornal-pdv.md) ──────────────────
  // Todo nullable: un gasto común deja estas columnas vacías.

  /** JORNAL | ENTREGADOR | null (gasto común). */
  @Column({ name: 'tipo_pago', type: 'varchar', length: 20, nullable: true })
  tipoPago?: string | null;

  @ManyToOne('Funcionario', { nullable: true, createForeignKeyConstraints: false })
  @JoinColumn({ name: 'funcionario_id' })
  funcionario?: any;

  @ManyToOne('Turno', { nullable: true, createForeignKeyConstraints: false })
  @JoinColumn({ name: 'turno_id' })
  turno?: any;

  /** Asistencia que marcó este pago (JORNAL con turno). */
  @Column({ name: 'asistencia_id', type: 'integer', nullable: true })
  asistenciaId?: number | null;

  /** true si la asistencia la creó este pago (y se puede borrar al anularlo). */
  @Column({ name: 'asistencia_creada_por_pago', default: false })
  asistenciaCreadaPorPago!: boolean;

  /** Entregador no registrado: el nombre va acá y en la descripción. */
  @Column({ name: 'beneficiario_nombre', type: 'varchar', length: 120, nullable: true })
  beneficiarioNombre?: string | null;

  /** Vale autorizado que se pagó con este gasto (pago de vale desde el PdV, PLAN-solicitudes-funcionario). */
  @Column({ name: 'vale_id', type: 'integer', nullable: true })
  valeId?: number | null;

  /** Motivo obligatorio cuando el monto del jornal no es el `valorJornal` del funcionario. */
  @Column({ name: 'monto_motivo', type: 'varchar', length: 255, nullable: true })
  montoMotivo?: string | null;
}
