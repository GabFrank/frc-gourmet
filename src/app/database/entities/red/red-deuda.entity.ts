import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * Red de convenios, G2a (#381): deuda entre empresas. Cada empresa guarda su copia con el mismo uuid
 * (contrato: `DeudaEmpresaService` de FRC Comercial, F2a).
 *
 * Protocolo: una empresa propone (PROPUESTO) y la otra, la «árbitra», es la única que confirma o rechaza. La
 * proponente no anula por su cuenta: pide la anulación (ANULACION_PENDIENTE) y la árbitra responde. Al confirmar,
 * cada lado aplica en una transacción: la acreedora una CxC DEUDA_EMPRESA al cliente-empresa, la deudora una CxP
 * DEUDA_EMPRESA al proveedor-empresa (no pagable por las pantallas comunes; se paga en G2b).
 */
export enum RedDeudaEstado {
  PROPUESTO = 'PROPUESTO',
  ANULACION_PENDIENTE = 'ANULACION_PENDIENTE',
  CONFIRMADO = 'CONFIRMADO',
  APLICADO = 'APLICADO',
  RECHAZADO = 'RECHAZADO',
  ANULADO = 'ANULADO',
  DESCUADRE = 'DESCUADRE',
}

export type RedDeudaTipo = 'SALDO_INICIAL' | 'PRESTAMO' | 'CONVENIO';
export type RedDeudaRol = 'ACREEDORA' | 'DEUDORA';

@Entity('red_deudas')
@Index('ix_red_deuda_par_estado', ['empresaParId', 'estado'])
export class RedDeuda {
  @PrimaryGeneratedColumn()
  id!: number;

  @Index('uq_red_deuda_uuid', { unique: true })
  @Column({ type: 'varchar', length: 36 })
  uuid!: string;

  @Column({ name: 'empresa_par_id', type: 'int' })
  empresaParId!: number;

  @Column({ name: 'rol_propio', type: 'varchar', length: 10 })
  rolPropio!: RedDeudaRol;

  @Column({ name: 'ruc_acreedora', type: 'varchar', length: 20 })
  rucAcreedora!: string;

  @Column({ name: 'ruc_deudora', type: 'varchar', length: 20 })
  rucDeudora!: string;

  @Column({ type: 'varchar', length: 15 })
  tipo!: RedDeudaTipo;

  @Column({ name: 'moneda_iso', type: 'varchar', length: 3 })
  monedaIso!: string;

  /** Texto plano con la escala de la moneda (PYG 0, el resto 2), tal como viaja y entra en el hash. */
  @Column({ type: 'varchar', length: 30 })
  monto!: string;

  @Column({ name: 'fecha_documento', type: 'varchar', length: 10 })
  fechaDocumento!: string;

  @Column({ name: 'fecha_vencimiento', type: 'varchar', length: 10, nullable: true })
  fechaVencimiento?: string | null;

  @Column({ type: 'int', nullable: true })
  cuotas?: number | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  interes?: string | null;

  @Column({ type: 'varchar', length: 500 })
  concepto!: string;

  @Column({ type: 'varchar', length: 20, default: RedDeudaEstado.PROPUESTO })
  estado!: RedDeudaEstado;

  /** PROPIO: la propuso Gourmet; PAR: la otra empresa (Gourmet es la árbitra). */
  @Column({ name: 'propuesto_por', type: 'varchar', length: 6 })
  propuestoPor!: 'PROPIO' | 'PAR';

  @Column({ name: 'hash_sha256', type: 'varchar', length: 64 })
  hashSha256!: string;

  @Column({ type: 'int', default: 0 })
  version!: number;

  @Column({ name: 'error_aplicacion', type: 'varchar', length: 500, nullable: true })
  errorAplicacion?: string | null;

  @Index('ix_red_deuda_cpc')
  @Column({ name: 'cuenta_por_cobrar_id', type: 'int', nullable: true })
  cuentaPorCobrarId?: number | null;

  @Index('ix_red_deuda_cpp')
  @Column({ name: 'cuenta_por_pagar_id', type: 'int', nullable: true })
  cuentaPorPagarId?: number | null;

  /** Guaraníes por unidad de la moneda al aplicar (1 en PYG). */
  @Column({ name: 'cotizacion_aplicada', type: 'varchar', length: 30, nullable: true })
  cotizacionAplicada?: string | null;

  /** Fecha (ISO) en que las administraciones la pasaron al flujo manual. */
  @Column({ name: 'manual_desde', type: 'varchar', length: 30, nullable: true })
  manualDesde?: string | null;

  @Column({ name: 'usuario_id', type: 'int', nullable: true })
  usuarioId?: number | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}

/** Historial de estados de una deuda (quién, cuándo, por qué mensaje). */
@Entity('red_deuda_eventos')
export class RedDeudaEvento {
  @PrimaryGeneratedColumn()
  id!: number;

  @Index('ix_red_deuda_evento_deuda')
  @Column({ name: 'deuda_id', type: 'int' })
  deudaId!: number;

  @Column({ name: 'estado_desde', type: 'varchar', length: 20, nullable: true })
  estadoDesde?: string | null;

  @Column({ name: 'estado_hasta', type: 'varchar', length: 20 })
  estadoHasta!: string;

  /** LOCAL (acción en Gourmet) o PAR (mensaje de la otra empresa). */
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
