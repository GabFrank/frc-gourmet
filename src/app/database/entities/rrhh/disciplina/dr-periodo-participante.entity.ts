import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseModel } from '../../base.entity';
import { Funcionario } from '../funcionario.entity';
import { DrPeriodo } from './dr-periodo.entity';

/** v2: participantes congelados al abrir la sesión (cambios de grupos no la alteran). */
@Entity('dr_periodo_participante')
@Index('UQ_dr_periodo_participante_periodo_func', ['periodo', 'funcionario'], { unique: true })
export class DrPeriodoParticipante extends BaseModel {
  @ManyToOne(() => DrPeriodo, { nullable: false })
  @JoinColumn({ name: 'periodo_id' })
  periodo!: DrPeriodo;

  @ManyToOne(() => Funcionario, { nullable: false })
  @JoinColumn({ name: 'funcionario_id' })
  funcionario!: Funcionario;

  @Column({ default: false })
  evaluador!: boolean;

  @Column({ default: false })
  evaluado!: boolean;

  @Column({ name: 'peso_voto', type: 'decimal', precision: 18, scale: 2, default: 1 })
  pesoVoto!: number;
}
