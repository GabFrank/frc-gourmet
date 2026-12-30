import { Column, Entity, JoinColumn, ManyToOne } from 'typeorm';
import { BaseModel } from '../../base.entity';
import { SolicitudRrhh } from './solicitud-rrhh.entity';

/** Hilo de «contestar» de una solicitud: consulta del que gestiona y respuesta del funcionario. */
@Entity('solicitud_mensajes')
export class SolicitudMensaje extends BaseModel {
  @ManyToOne(() => SolicitudRrhh)
  @JoinColumn({ name: 'solicitud_id' })
  solicitud!: SolicitudRrhh;

  @ManyToOne('Usuario', { nullable: true })
  @JoinColumn({ name: 'autor_usuario_id' })
  autor?: any;

  @Column({ type: 'text' })
  texto!: string;
}
