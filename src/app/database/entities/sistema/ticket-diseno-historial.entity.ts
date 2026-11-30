import { Column, CreateDateColumn, Entity, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';

/** Quién cambió qué diseño de ticket y cuándo (auditoría del plan, §12.3). */
@Entity('ticket_disenos_historial')
export class TicketDisenoHistorial {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'diseno_id', type: 'integer' })
  disenoId!: number;

  @Column({ name: 'tipo_documento', type: 'varchar', length: 40 })
  tipoDocumento!: string;

  /** CREAR | EDITAR | ACTIVAR | DESACTIVAR | BORRAR */
  @Column({ type: 'varchar', length: 12 })
  accion!: string;

  @ManyToOne('Usuario', { nullable: true })
  @JoinColumn({ name: 'usuario_id' })
  usuario?: any;

  @Column({ name: 'usuario_id', type: 'integer', nullable: true })
  usuarioId?: number | null;

  /** Definición antes del cambio (JSON), para poder volver atrás a mano. */
  @Column({ name: 'definicion_anterior', type: 'text', nullable: true })
  definicionAnterior?: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;
}
