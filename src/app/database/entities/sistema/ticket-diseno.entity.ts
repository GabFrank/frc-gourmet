import { Column, Entity, JoinColumn, ManyToOne } from 'typeorm';
import { BaseModel } from '../base.entity';
import type { LayoutDiseno, ModoDiseno, TipoDocumentoTicket } from './ticket-diseno.model';

/**
 * Diseño de un ticket térmico hecho en el diseñador (PLAN-disenador-tickets §4).
 *
 * A lo sumo uno activo por (tipo, impresora); `impresora` null = vale para
 * todas. Sin ninguno activo el ticket sale con el diseño de fábrica (el código).
 */
@Entity('ticket_disenos')
export class TicketDiseno extends BaseModel {
  @Column({ name: 'tipo_documento', type: 'varchar', length: 40 })
  tipoDocumento!: TipoDocumentoTicket;

  @Column({ type: 'varchar', length: 80 })
  nombre!: string;

  @ManyToOne('Printer', { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'impresora_id' })
  impresora?: any;

  @Column({ name: 'impresora_id', type: 'integer', nullable: true })
  impresoraId?: number | null;

  @Column({ default: false })
  activo!: boolean;

  @Column({ type: 'varchar', length: 10, default: 'ESCPOS' })
  modo!: ModoDiseno;

  @Column({ type: 'varchar', length: 10, default: 'FLUJO' })
  layout!: LayoutDiseno;

  /** JSON de `DefinicionDiseno`. */
  @Column({ type: 'text' })
  definicion!: string;

  @Column({ type: 'integer', default: 1 })
  version!: number;
}
