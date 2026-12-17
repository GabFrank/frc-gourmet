import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * Red de convenios, G3 (#381): vínculo entre un funcionario de una empresa par (su id remoto) y un cliente de esta
 * instalación. Espejo de `convenio.vinculo` de FRC Comercial (F3, `ConvenioFuncionarioReceptor`).
 */
export enum RedVinculoEstado {
  VINCULADO = 'VINCULADO',
  PENDIENTE_APROBAR = 'PENDIENTE_APROBAR',
  REVISAR = 'REVISAR',
  BAJA = 'BAJA',
}

@Entity('convenio_vinculo')
@Index('uq_convenio_vinculo_par_remoto', ['empresaParId', 'idRemoto'], { unique: true })
@Index('ix_convenio_vinculo_doc', ['tipoDoc', 'documentoCanonico'])
export class RedVinculo {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'empresa_par_id', type: 'int' })
  empresaParId!: number;

  @Column({ name: 'tipo_doc', type: 'varchar', length: 10 })
  tipoDoc!: string;

  /** Documento canónico ('?' si el que vino es inválido). */
  @Column({ name: 'documento_canonico', type: 'varchar', length: 40 })
  documentoCanonico!: string;

  @Column({ name: 'id_remoto', type: 'varchar', length: 60 })
  idRemoto!: string;

  @Column({ type: 'varchar', length: 200, nullable: true })
  nombre?: string | null;

  /** Versión de la empleadora (en Gourmet, ms desde epoch: bigint). */
  @Column({ type: 'bigint', default: 0, transformer: { to: (v: number) => v, from: (v: string | number | null) => (v == null ? 0 : Number(v)) } })
  version!: number;

  @Column({ name: 'cliente_id', type: 'int', nullable: true })
  clienteId?: number | null;

  @Column({ type: 'varchar', length: 20 })
  estado!: RedVinculoEstado;

  @Column({ name: 'autorizacion_descuento', type: 'boolean', default: false })
  autorizacionDescuento!: boolean;

  @Column({ name: 'fecha_autorizacion', type: 'varchar', length: 30, nullable: true })
  fechaAutorizacion?: string | null;

  @Column({ name: 'motivo_revision', type: 'varchar', length: 300, nullable: true })
  motivoRevision?: string | null;

  @Column({ name: 'fecha_ingreso', type: 'varchar', length: 10, nullable: true })
  fechaIngreso?: string | null;

  @Column({ name: 'fecha_egreso', type: 'varchar', length: 10, nullable: true })
  fechaEgreso?: string | null;

  /** true si el alta automática la creó/vinculó la red (cuenta para el tope diario). */
  @Column({ name: 'alta_automatica', type: 'boolean', default: false })
  altaAutomatica!: boolean;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
