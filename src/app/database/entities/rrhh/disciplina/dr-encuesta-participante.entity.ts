import { Column, Entity, JoinColumn, ManyToOne } from 'typeorm';
import { BaseModel } from '../../base.entity';
import { Funcionario } from '../funcionario.entity';
import { DrEncuesta } from './dr-encuesta.entity';
import { DrGrupo } from './dr-grupo.entity';

/** v2: participantes de una encuesta (plantilla): un grupo o un funcionario suelto, con rol. */
@Entity('dr_encuesta_participante')
export class DrEncuestaParticipante extends BaseModel {
  @ManyToOne(() => DrEncuesta, { nullable: false })
  @JoinColumn({ name: 'encuesta_id' })
  encuesta!: DrEncuesta;

  @ManyToOne(() => DrGrupo, { nullable: true })
  @JoinColumn({ name: 'grupo_id' })
  grupo?: DrGrupo | null;

  @ManyToOne(() => Funcionario, { nullable: true })
  @JoinColumn({ name: 'funcionario_id' })
  funcionario?: Funcionario | null;

  /** 'EVALUADOR' | 'EVALUADO' | 'AMBOS'. */
  @Column({ type: 'varchar', length: 10, default: 'AMBOS' })
  rol!: string;
}
