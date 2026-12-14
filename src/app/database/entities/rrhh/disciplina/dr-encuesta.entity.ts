import { Column, Entity, JoinColumn, ManyToOne, OneToMany } from 'typeorm';
import { BaseModel } from '../../base.entity';
import { DrGrupo } from './dr-grupo.entity';

@Entity('dr_encuesta')
export class DrEncuesta extends BaseModel {
  @Column({ type: 'varchar', length: 150 })
  titulo!: string;

  @Column({ type: 'text', nullable: true })
  descripcion?: string | null;

  @Column({ type: 'varchar', length: 60, nullable: true })
  area?: string | null;

  @ManyToOne(() => DrGrupo, { nullable: true })
  @JoinColumn({ name: 'grupo_id' })
  grupo?: DrGrupo | null;

  /** Día de apertura (1=lunes ... 7=domingo). */
  @Column({ name: 'dia_apertura', type: 'integer', nullable: true })
  diaApertura?: number | null;

  /** Hora de apertura 'HH:MM'. */
  @Column({ name: 'hora_apertura', type: 'varchar', length: 5, nullable: true })
  horaApertura?: string | null;

  @Column({ name: 'horas_abierta', type: 'integer', default: 24 })
  horasAbierta!: number;

  @Column({ default: true })
  activo!: boolean;

  /** v2: 'EVALUACION_COMPANEROS' | 'AUTOEVALUACION' | 'ENCUESTA_GENERAL'. */
  @Column({ type: 'varchar', length: 30, default: 'EVALUACION_COMPANEROS' })
  tipo!: string;

  /** v2: solo anónima soportada (false → NO_SOPORTADO). */
  @Column({ default: true })
  anonima!: boolean;

  @Column({ default: false })
  obligatoria!: boolean;

  /** v2: 'PRIVADO_ADMIN' | 'PUBLICO_TOP'. */
  @Column({ name: 'visibilidad_resultado', type: 'varchar', length: 30, default: 'PRIVADO_ADMIN' })
  visibilidadResultado!: string;

  @Column({ name: 'top_n', type: 'integer', default: 3 })
  topN!: number;

  /** Mínimo de votantes por pregunta para la vista personal (mínimo duro 5). */
  @Column({ name: 'min_votantes_vista_personal', type: 'integer', default: 5 })
  minVotantesVistaPersonal!: number;

  /** v2: 'MANUAL' | 'UNICA' | 'DIARIA' | 'SEMANAL' | 'QUINCENAL' | 'MENSUAL'. */
  @Column({ type: 'varchar', length: 20, default: 'MANUAL' })
  periodicidad!: string;

  /** Hora de cierre 'HH:MM' (si no, abreEn + horasAbierta). */
  @Column({ name: 'hora_cierre', type: 'varchar', length: 5, nullable: true })
  horaCierre?: string | null;

  @OneToMany('DrEncuestaPregunta', 'encuesta')
  preguntas?: any[];
}
