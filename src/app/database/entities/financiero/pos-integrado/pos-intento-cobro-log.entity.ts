import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Cada request/response con un POS integrado, tal como pasó. Auditoría y diagnóstico.
 * El PAN viene enmascarado por el POS; el nombre del titular se recorta antes de guardar.
 */
@Entity('pos_intentos_cobro_log')
export class PosIntentoCobroLog {
  @PrimaryGeneratedColumn()
  id!: number;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  /** Null = eco de prueba de conexión (no pertenece a un cobro). */
  @Index('IDX_pos_intentos_cobro_log_intento')
  @Column({ name: 'intento_id', type: 'int', nullable: true })
  intentoId?: number | null;

  @Column({ name: 'maquina_pos_id', type: 'int', nullable: true })
  maquinaPosId?: number | null;

  /** ECO / PASO1 / PASO2 / CONSULTA / ANULACION */
  @Column({ type: 'varchar', length: 20 })
  etapa!: string;

  @Column({ type: 'varchar', length: 10 })
  metodo!: string;

  @Column({ type: 'varchar', length: 200 })
  url!: string;

  @Column({ type: 'text', nullable: true })
  request?: string | null;

  @Column({ type: 'int', nullable: true })
  status?: number | null;

  @Column({ type: 'text', nullable: true })
  respuesta?: string | null;

  /** respuesta / conexion / enviado */
  @Column({ type: 'varchar', length: 20 })
  fase!: string;

  @Column({ type: 'int', default: 0 })
  ms!: number;

  @Column({ type: 'varchar', length: 100, nullable: true })
  error?: string | null;
}
