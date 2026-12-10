import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * Red de convenios, G4 (#381): cierre mensual por lote (docs/convenios/contrato-lote.md de FRC Comercial).
 * Espejo de `convenio.lote` / `convenio.lote_item`. La misma tabla guarda los lotes en que esta instalación es
 * acreedora (los arma) y empleadora (los recibe), según `rol`.
 */
export enum RedLoteEstado {
  BORRADOR = 'BORRADOR',
  PROPUESTO = 'PROPUESTO',
  OBSERVADO = 'OBSERVADO',
  CONFIRMADO = 'CONFIRMADO',
  APLICADO = 'APLICADO',
  ANULACION_PEDIDA = 'ANULACION_PEDIDA',
  ANULADO = 'ANULADO',
}

export type RedLoteRol = 'ACREEDORA' | 'EMPLEADORA';
export type RedLoteTipo = 'MENSUAL' | 'EGRESO';
export type RedLoteItemTipo = 'CONSUMO' | 'AJUSTE' | 'ARRASTRE';
/** Estado de revisión del ítem en la empleadora (y del ítem observado en la acreedora). */
export type RedLoteItemEstado = 'PENDIENTE' | 'CONFIRMADO' | 'OBSERVADO' | 'SACADO';

const bigintNum = { to: (v: number) => v, from: (v: string | number | null) => (v == null ? 0 : Number(v)) };
const numNull = { to: (v: number | null | undefined) => v, from: (v: string | number | null) => (v == null ? null : Number(v)) };

@Entity('red_lotes')
@Index('uq_red_lotes_uuid_rol', ['uuid', 'rol'], { unique: true })
@Index('ix_red_lotes_par_periodo', ['empresaParId', 'periodo'])
export class RedLote {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: 'varchar', length: 36 })
  uuid!: string;

  @Column({ type: 'int', default: 1 })
  version!: number;

  @Column({ type: 'varchar', length: 12 })
  rol!: RedLoteRol;

  @Column({ name: 'empresa_par_id', type: 'int' })
  empresaParId!: number;

  @Column({ name: 'ruc_acreedora', type: 'varchar', length: 30 })
  rucAcreedora!: string;

  @Column({ name: 'ruc_empleadora', type: 'varchar', length: 30 })
  rucEmpleadora!: string;

  @Column({ type: 'varchar', length: 10, default: 'MENSUAL' })
  tipo!: RedLoteTipo;

  /** YYYY-MM */
  @Column({ type: 'varchar', length: 7 })
  periodo!: string;

  /** Solo en EGRESO: id del funcionario en la empleadora. */
  @Column({ name: 'id_remoto_funcionario', type: 'varchar', length: 60, nullable: true })
  idRemotoFuncionario?: string | null;

  /** Formato `LocalDateTime.toString()` en hora de Asunción (`2026-11-01T00:00`). */
  @Column({ type: 'varchar', length: 30 })
  inicio!: string;

  @Column({ type: 'varchar', length: 30 })
  corte!: string;

  @Column({ name: 'moneda_iso', type: 'varchar', length: 3, default: 'PYG' })
  monedaIso!: string;

  @Column({ type: 'decimal', precision: 19, scale: 2, default: 0, transformer: bigintNum })
  total!: number;

  @Column({ type: 'varchar', length: 64, nullable: true })
  hash?: string | null;

  @Column({ type: 'varchar', length: 20 })
  estado!: RedLoteEstado;

  /** Deuda CONVENIO (uuid v3 de `convenio-lote-deuda:<lote>:<version>`); null si total ≤ 0. */
  @Column({ name: 'deuda_uuid', type: 'varchar', length: 36, nullable: true })
  deudaUuid?: string | null;

  /** Acreedora: CobroConsolidado con que se cancelaron las cuotas al aplicar. */
  @Column({ name: 'cobro_id', type: 'int', nullable: true, transformer: numNull })
  cobroId?: number | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  motivo?: string | null;

  @Column({ name: 'fecha_aplicado', type: 'varchar', length: 30, nullable: true })
  fechaAplicado?: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}

@Entity('red_lote_items')
@Index('uq_red_lote_items_item', ['loteId', 'itemUuid'], { unique: true })
@Index('ix_red_lote_items_cuota', ['cuotaId'])
export class RedLoteItem {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'lote_id', type: 'int' })
  loteId!: number;

  @Column({ name: 'item_uuid', type: 'varchar', length: 36 })
  itemUuid!: string;

  @Column({ type: 'varchar', length: 10 })
  tipo!: RedLoteItemTipo;

  @Column({ name: 'id_remoto', type: 'varchar', length: 60, nullable: true })
  idRemoto?: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  documento?: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  nombre?: string | null;

  @Column({ name: 'venta_credito_id', type: 'int', nullable: true, transformer: numNull })
  ventaCreditoId?: number | null;

  /** Gourmet es de una sucursal: siempre null (plan 7). */
  @Column({ name: 'sucursal_id', type: 'int', nullable: true, transformer: numNull })
  sucursalId?: number | null;

  @Column({ name: 'cuota_id', type: 'int', nullable: true, transformer: numNull })
  cuotaId?: number | null;

  @Column({ name: 'cuota_sucursal_id', type: 'int', nullable: true, transformer: numNull })
  cuotaSucursalId?: number | null;

  @Column({ name: 'fecha_venta', type: 'varchar', length: 30, nullable: true })
  fechaVenta?: string | null;

  /** Negativo en AJUSTE y ARRASTRE. */
  @Column({ type: 'decimal', precision: 19, scale: 2, transformer: bigintNum })
  monto!: number;

  @Column({ name: 'ajuste_de', type: 'varchar', length: 36, nullable: true })
  ajusteDe?: string | null;

  /** Empleadora: cliente/funcionario local resuelto por el vínculo (personaId del funcionario en Gourmet). */
  @Column({ name: 'funcionario_local_id', type: 'int', nullable: true, transformer: numNull })
  funcionarioLocalId?: number | null;

  @Column({ name: 'estado_revision', type: 'varchar', length: 12, default: 'PENDIENTE' })
  estadoRevision!: RedLoteItemEstado;

  @Column({ name: 'motivo_observacion', type: 'varchar', length: 300, nullable: true })
  motivoObservacion?: string | null;

  /** Empleadora: true si entra a la liquidación como CONSUMO_CONVENIO (había autorización de descuento). */
  @Column({ name: 'descuento_liquidacion', type: 'boolean', default: false })
  descuentoLiquidacion!: boolean;

  /** Empleadora: liquidación de sueldo donde se descontó. */
  @Column({ name: 'liquidacion_id', type: 'int', nullable: true, transformer: numNull })
  liquidacionId?: number | null;

  /** Acreedora: MovimientoCliente de pago de la cuota (para reabrirla al anular). */
  @Column({ name: 'movimiento_cliente_id', type: 'int', nullable: true, transformer: numNull })
  movimientoClienteId?: number | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;
}

@Entity('red_lote_eventos')
@Index('ix_red_lote_eventos_lote', ['loteId'])
export class RedLoteEvento {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'lote_id', type: 'int' })
  loteId!: number;

  @Column({ type: 'int', default: 1 })
  version!: number;

  /** Tipo de mensaje o acción local (LOTE_PROPUESTO, REVISION, APLICAR_LOCAL...). */
  @Column({ type: 'varchar', length: 40 })
  tipo!: string;

  @Column({ name: 'estado_anterior', type: 'varchar', length: 20, nullable: true })
  estadoAnterior?: string | null;

  @Column({ name: 'estado_nuevo', type: 'varchar', length: 20, nullable: true })
  estadoNuevo?: string | null;

  @Column({ type: 'text', nullable: true })
  detalle?: string | null;

  @Column({ name: 'usuario_id', type: 'int', nullable: true, transformer: numNull })
  usuarioId?: number | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;
}
