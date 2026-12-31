import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseModel } from '../../base.entity';
import { Funcionario } from '../funcionario.entity';
import { SolicitudEstado, SolicitudTipo } from './solicitud-rrhh.enums';

/**
 * Solicitud de un funcionario desde la PWA (vale primero). `datos` es JSON propio del tipo
 * (VALE: { monto, monedaId, motivoId?, nota? }). Ver docs/planes/PLAN-solicitudes-funcionario.md.
 * Los cambios de estado se hacen con UPDATE condicional sobre el estado leído.
 */
@Entity('solicitudes_rrhh')
@Index('IDX_solicitudes_rrhh_func_estado', ['funcionario', 'estado'])
@Index('IDX_solicitudes_rrhh_estado_tipo', ['estado', 'tipo'])
export class SolicitudRrhh extends BaseModel {
  @Column({ type: 'varchar', length: 20 })
  tipo!: SolicitudTipo;

  @ManyToOne(() => Funcionario)
  @JoinColumn({ name: 'funcionario_id' })
  funcionario!: Funcionario;

  @Column({ type: 'varchar', length: 12, default: SolicitudEstado.PENDIENTE })
  estado!: SolicitudEstado;

  @Column({ type: 'text' })
  datos!: string;

  /** Motivo del rechazo o comentario al aprobar. */
  @Column({ type: 'text', nullable: true })
  respuesta?: string | null;

  @ManyToOne('Usuario', { nullable: true })
  @JoinColumn({ name: 'resuelto_por_id' })
  resueltoPor?: any;

  @Column({ name: 'resuelto_en', nullable: true })
  resueltoEn?: Date;

  /** Vale creado al aprobar (estado SOLICITADO: autorizado, pendiente de pago). */
  @Column({ name: 'vale_id', type: 'integer', nullable: true })
  valeId?: number | null;
}
