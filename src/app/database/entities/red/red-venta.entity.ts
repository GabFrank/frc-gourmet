import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * Red de convenios, G4 v2 (#381): venta por venta (página «red-convenios-contrato-venta» y
 * docs/convenios/contrato-venta.md de FRC Comercial). Reemplaza al cierre por lote.
 * La misma tabla guarda las ventas en que esta instalación es VENDEDORA (las emite) y EMPLEADORA (las recibe).
 */
export type RedVentaRol = 'VENDEDORA' | 'EMPLEADORA';
export type RedVentaEstado = 'VIGENTE' | 'PENDIENTE_VINCULO' | 'EN_RECLAMO' | 'NO_DESCONTAR' | 'ANULADA';
export type RedCierreEstado = 'BORRADOR' | 'ENVIADO' | 'CONFIRMADO' | 'DESCUADRE';

const bigintNum = { to: (v: number) => v, from: (v: string | number | null) => (v == null ? 0 : Number(v)) };
const numNull = { to: (v: number | null | undefined) => v, from: (v: string | number | null) => (v == null ? null : Number(v)) };

@Entity('red_ventas')
@Index('uq_red_ventas_uuid_rol', ['uuid', 'rol'], { unique: true })
@Index('ix_red_ventas_par_periodo', ['empresaParId', 'periodo'])
@Index('ix_red_ventas_funcionario', ['funcionarioId'])
export class RedVenta {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: 'varchar', length: 36 })
  uuid!: string;

  @Column({ type: 'varchar', length: 12 })
  rol!: RedVentaRol;

  @Column({ name: 'empresa_par_id', type: 'int' })
  empresaParId!: number;

  /** Contador de la vendedora (VENTA_CONVENIO=1, CORREGIDA, ANULADA, RECLAMO_RECHAZADO). Va en la huella. */
  @Column({ type: 'int', default: 1 })
  version!: number;

  /** Contador de la empleadora (RECLAMO_ABIERTO, RECLAMO_RETIRADO, NO_DESCONTAR). */
  @Column({ name: 'version_empleadora', type: 'int', default: 0 })
  versionEmpleadora!: number;

  @Column({ name: 'ruc_vendedora', type: 'varchar', length: 30 })
  rucVendedora!: string;

  @Column({ name: 'ruc_empleadora', type: 'varchar', length: 30 })
  rucEmpleadora!: string;

  /** Id del funcionario en la empleadora (el que mandó FUNC_ALTA). */
  @Column({ name: 'id_remoto_funcionario', type: 'varchar', length: 60 })
  idRemotoFuncionario!: string;

  @Column({ name: 'tipo_doc', type: 'varchar', length: 10, nullable: true })
  tipoDoc!: string | null;

  @Column({ name: 'documento_canonico', type: 'varchar', length: 40, nullable: true })
  documentoCanonico!: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  nombre!: string | null;

  /** Id de la venta en la vendedora (texto, como viaja). */
  @Column({ name: 'venta_id_origen', type: 'varchar', length: 60 })
  ventaIdOrigen!: string;

  @Column({ name: 'numero_comprobante', type: 'varchar', length: 60, nullable: true })
  numeroComprobante!: string | null;

  @Column({ name: 'sucursal_id', type: 'int', nullable: true, transformer: numNull })
  sucursalId!: number | null;

  /** ISO-8601 con -03:00 a segundos (VentaRedHash.fecha). */
  @Column({ type: 'varchar', length: 30 })
  fecha!: string;

  /** YYYY-MM. */
  @Column({ type: 'varchar', length: 7 })
  periodo!: string;

  @Column({ name: 'fuera_termino', type: 'boolean', default: false })
  fueraTermino!: boolean;

  @Column({ name: 'moneda_iso', type: 'varchar', length: 3, default: 'PYG' })
  monedaIso!: string;

  @Column({ type: 'bigint', transformer: bigintNum })
  monto!: number;

  @Column({ name: 'monto_original', type: 'bigint', transformer: bigintNum })
  montoOriginal!: number;

  @Column({ type: 'varchar', length: 20 })
  estado!: RedVentaEstado;

  /** Estado al que vuelve al retirar o rechazar un reclamo. */
  @Column({ name: 'estado_previo', type: 'varchar', length: 20, nullable: true })
  estadoPrevio!: RedVentaEstado | null;

  /** Último contador del otro lado que vimos (para vistoDelPar). */
  @Column({ name: 'visto_del_par', type: 'int', default: 0 })
  vistoDelPar!: number;

  @Column({ name: 'reclamo_motivo', type: 'varchar', length: 30, nullable: true })
  reclamoMotivo!: string | null;

  @Column({ name: 'reclamo_nota', type: 'varchar', length: 500, nullable: true })
  reclamoNota!: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  motivo!: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  huella!: string | null;

  // ── Lado vendedora ──
  @Column({ name: 'venta_id', type: 'int', nullable: true, transformer: numNull })
  ventaId!: number | null;

  @Column({ name: 'cpc_id', type: 'int', nullable: true, transformer: numNull })
  cpcId!: number | null;

  @Column({ name: 'cliente_id', type: 'int', nullable: true, transformer: numNull })
  clienteId!: number | null;

  // ── Lado empleadora ──
  @Column({ name: 'funcionario_id', type: 'int', nullable: true, transformer: numNull })
  funcionarioId!: number | null;

  /** Cierre (uuid) en el que entró; null mientras no se cerró. */
  @Column({ name: 'cierre_uuid', type: 'varchar', length: 36, nullable: true })
  cierreUuid!: string | null;

  /** Ya descontado al funcionario (suma de descuentos vigentes). */
  @Column({ name: 'monto_descontado', type: 'bigint', default: 0, transformer: bigintNum })
  montoDescontado!: number;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}

/** DESCUENTO_APLICADO / REVERTIDO: en la empleadora lo genera la liquidación; en la vendedora, repone crédito. */
@Entity('red_venta_descuentos')
@Index('uq_red_venta_descuentos_uuid_rol', ['descuentoUuid', 'rol'], { unique: true })
@Index('ix_red_venta_descuentos_venta', ['ventaUuid'])
@Index('ix_red_venta_descuentos_liq', ['liquidacionId'])
export class RedVentaDescuento {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'descuento_uuid', type: 'varchar', length: 36 })
  descuentoUuid!: string;

  @Column({ type: 'varchar', length: 12 })
  rol!: RedVentaRol;

  @Column({ name: 'venta_uuid', type: 'varchar', length: 36 })
  ventaUuid!: string;

  @Column({ name: 'empresa_par_id', type: 'int' })
  empresaParId!: number;

  @Column({ type: 'varchar', length: 7 })
  periodo!: string;

  @Column({ name: 'monto_descontado', type: 'bigint', transformer: bigintNum })
  montoDescontado!: number;

  @Column({ type: 'bigint', default: 0, transformer: bigintNum })
  remanente!: number;

  /** false para NO_DESCONTAR (repone crédito sin descontar al funcionario). */
  @Column({ name: 'descontado_al_funcionario', type: 'boolean', default: true })
  descontadoAlFuncionario!: boolean;

  @Column({ name: 'liquidacion_id', type: 'int', nullable: true, transformer: numNull })
  liquidacionId!: number | null;

  @Column({ name: 'liquidacion_ref', type: 'varchar', length: 60, nullable: true })
  liquidacionRef!: string | null;

  @Column({ type: 'boolean', default: true })
  vigente!: boolean;

  @Column({ name: 'motivo_reversion', type: 'varchar', length: 30, nullable: true })
  motivoReversion!: string | null;

  /**
   * Empleadora: ya salió DESCUENTO_APLICADO a la vendedora. Los de una liquidación se avisan al aprobarla
   * (`avisarAprobacion`); hasta entonces quedan en false y revertirlos no manda nada.
   */
  @Column({ type: 'boolean', default: false })
  avisado!: boolean;

  /** Vendedora: cobro sin caja con que se repuso el crédito (para deshacerlo). */
  @Column({ name: 'cobro_ref', type: 'varchar', length: 200, nullable: true })
  cobroRef!: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}

@Entity('red_cierres')
@Index('uq_red_cierres_uuid_rol', ['uuid', 'rol'], { unique: true })
@Index('ix_red_cierres_par_periodo', ['empresaParId', 'periodo'])
export class RedCierre {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: 'varchar', length: 36 })
  uuid!: string;

  @Column({ type: 'int', default: 1 })
  version!: number;

  @Column({ type: 'varchar', length: 12 })
  rol!: RedVentaRol;

  @Column({ name: 'empresa_par_id', type: 'int' })
  empresaParId!: number;

  @Column({ name: 'ruc_vendedora', type: 'varchar', length: 30 })
  rucVendedora!: string;

  @Column({ name: 'ruc_empleadora', type: 'varchar', length: 30 })
  rucEmpleadora!: string;

  @Column({ type: 'varchar', length: 7 })
  periodo!: string;

  /** ventas + ajustes + saldoAnterior (puede ser negativo). */
  @Column({ type: 'bigint', transformer: bigintNum })
  total!: number;

  @Column({ name: 'cierre_anterior_uuid', type: 'varchar', length: 36, nullable: true })
  cierreAnteriorUuid!: string | null;

  @Column({ name: 'saldo_anterior', type: 'bigint', default: 0, transformer: bigintNum })
  saldoAnterior!: number;

  /** JSON [{ventaUuid, version, estado, monto}] tal como viajó. */
  @Column({ type: 'text' })
  ventas!: string;

  /** JSON [{ajusteUuid, ventaUuid, monto}]. */
  @Column({ type: 'text' })
  ajustes!: string;

  @Column({ type: 'varchar', length: 64, nullable: true })
  huella!: string | null;

  @Column({ type: 'varchar', length: 12 })
  estado!: RedCierreEstado;

  @Column({ type: 'text', nullable: true })
  detalle!: string | null;

  /** Cierre (uuid) que absorbió este saldo negativo, o 'CANCELADO' si se canceló a mano. */
  @Column({ name: 'absorbido_por', type: 'varchar', length: 36, nullable: true })
  absorbidoPor!: string | null;

  @Column({ name: 'deuda_uuid', type: 'varchar', length: 36, nullable: true })
  deudaUuid!: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}

/** Ajuste por una venta de un cierre ya CONFIRMADO que después se anuló o corrigió (entra al cierre siguiente). */
@Entity('red_cierre_ajustes')
@Index('uq_red_cierre_ajustes_uuid_rol', ['ajusteUuid', 'rol'], { unique: true })
export class RedCierreAjuste {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'ajuste_uuid', type: 'varchar', length: 36 })
  ajusteUuid!: string;

  @Column({ type: 'varchar', length: 12 })
  rol!: RedVentaRol;

  @Column({ name: 'empresa_par_id', type: 'int' })
  empresaParId!: number;

  @Column({ name: 'venta_uuid', type: 'varchar', length: 36 })
  ventaUuid!: string;

  /** Negativo = a favor de la empleadora. */
  @Column({ type: 'bigint', transformer: bigintNum })
  monto!: number;

  /** Cierre en el que viajó; null = pendiente para el próximo. */
  @Column({ name: 'cierre_uuid', type: 'varchar', length: 36, nullable: true })
  cierreUuid!: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;
}

/** LIMITE_ASIGNADO: límite por empresa y funcionario que fija la empleadora. */
@Entity('red_limites')
@Index('uq_red_limites_par_func', ['empresaParId', 'idRemotoFuncionario', 'rol'], { unique: true })
export class RedLimite {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'empresa_par_id', type: 'int' })
  empresaParId!: number;

  @Column({ type: 'varchar', length: 12 })
  rol!: RedVentaRol;

  /** Id del funcionario en la empleadora. */
  @Column({ name: 'id_remoto_funcionario', type: 'varchar', length: 60 })
  idRemotoFuncionario!: string;

  @Column({ type: 'bigint', transformer: bigintNum })
  limite!: number;

  @Column({ name: 'vigente_desde', type: 'varchar', length: 30 })
  vigenteDesde!: string;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
