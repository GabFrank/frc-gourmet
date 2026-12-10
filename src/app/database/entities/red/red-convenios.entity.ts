import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { BaseModel } from '../base.entity';

/**
 * Red de convenios entre empresas (#381, G1). Contrato con FRC Comercial: docs/convenios/contrato-red.md.
 * Todo apagado por defecto (`empresa.red_convenios_habilitada = false`).
 */

/** Otra empresa de la red (Bodega, Farmacia…) con la que Gourmet intercambia mensajes. */
@Entity('red_empresas_par')
export class RedEmpresaPar extends BaseModel {
  @Column({ type: 'varchar', length: 120 })
  nombre!: string;

  @Index('uq_red_empresa_par_ruc', { unique: true })
  @Column({ type: 'varchar', length: 20 })
  ruc!: string;

  /** Raíz https de su API; se le agrega `/graphql`. */
  @Column({ name: 'url_api', type: 'varchar', length: 300 })
  urlApi!: string;

  @Column({ type: 'boolean', default: false })
  activo!: boolean;

  /** La empresa como cliente en Gourmet (para cobrarle). */
  @Column({ name: 'cliente_id', type: 'int', nullable: true })
  clienteId?: number | null;

  /** La empresa como proveedor en Gourmet (para pagarle). */
  @Column({ name: 'proveedor_id', type: 'int', nullable: true })
  proveedorId?: number | null;

  /** Convenio que agrupa a sus funcionarios como clientes de Gourmet. */
  @Column({ name: 'convenio_id', type: 'int', nullable: true })
  convenioId?: number | null;

  /** Día de corte del cierre mensual (null: último día del mes). */
  @Column({ name: 'dia_corte', type: 'int', nullable: true })
  diaCorte?: number | null;

  /** Desde cuándo rige la red con esta empresa (YYYY-MM-DD). */
  @Column({ name: 'inicio_red', type: 'varchar', length: 10, nullable: true })
  inicioRed?: string | null;
}

/**
 * Clave con la que la empresa par llama a Gourmet. Solo se guarda su SHA-256; puede haber varias activas
 * para rotar sin corte.
 */
@Entity('red_claves_entrantes')
export class RedClaveEntrante {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'empresa_par_id', type: 'int' })
  empresaParId!: number;

  @Index('uq_red_clave_hash', { unique: true })
  @Column({ name: 'hash_sha256', type: 'varchar', length: 64 })
  hashSha256!: string;

  /** Primeros caracteres, para reconocerla en pantalla sin mostrarla. */
  @Column({ type: 'varchar', length: 16 })
  prefijo!: string;

  @Column({ type: 'boolean', default: true })
  activa!: boolean;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @Column({ name: 'revocada_en', type: 'varchar', length: 30, nullable: true })
  revocadaEn?: string | null;
}

export enum RedEnvioEstado {
  PENDIENTE = 'PENDIENTE',
  ENVIANDO = 'ENVIANDO',
  ENVIADO = 'ENVIADO',
  ERROR = 'ERROR',
}

/** Bandeja de salida: entrega «al menos una vez»; un reenvío lleva el mismo uuid. */
@Entity('red_envios')
export class RedEnvio {
  @PrimaryGeneratedColumn()
  id!: number;

  @Index('uq_red_envio_uuid', { unique: true })
  @Column({ type: 'varchar', length: 36 })
  uuid!: string;

  @Column({ name: 'empresa_par_id', type: 'int' })
  empresaParId!: number;

  @Column({ type: 'varchar', length: 40 })
  tipo!: string;

  /** JSON del mensaje, tal cual viaja en `payload`. */
  @Column({ type: 'text' })
  payload!: string;

  @Index('ix_red_envio_estado')
  @Column({ type: 'varchar', length: 12, default: RedEnvioEstado.PENDIENTE })
  estado!: RedEnvioEstado;

  @Column({ type: 'int', default: 0 })
  intentos!: number;

  /** Epoch ms del próximo intento. */
  @Column({ name: 'proximo_intento', type: 'bigint', default: 0 })
  proximoIntento!: number;

  /** Epoch ms hasta el que el envío está tomado por una pasada del worker. */
  @Column({ name: 'reclamado_hasta', type: 'bigint', nullable: true })
  reclamadoHasta?: number | null;

  @Column({ name: 'ultimo_error', type: 'varchar', length: 500, nullable: true })
  ultimoError?: string | null;

  @Column({ name: 'enviado_en', type: 'bigint', nullable: true })
  enviadoEn?: number | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;
}

/** Bandeja de entrada: el uuid de cada envío recibido, en la misma transacción que su efecto. */
@Entity('red_recibidos')
export class RedRecibido {
  @PrimaryGeneratedColumn()
  id!: number;

  @Index('uq_red_recibido_uuid', { unique: true })
  @Column({ type: 'varchar', length: 36 })
  uuid!: string;

  @Column({ name: 'empresa_par_id', type: 'int' })
  empresaParId!: number;

  @Column({ type: 'varchar', length: 40 })
  tipo!: string;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;
}
