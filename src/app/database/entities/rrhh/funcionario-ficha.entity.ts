import { Column, Entity, JoinColumn, ManyToOne, OneToOne } from 'typeorm';
import { BaseModel } from '../base.entity';
import { Funcionario } from './funcionario.entity';

/**
 * Datos de la ficha del funcionario que no están en Persona: contacto de emergencia, salud y ubicación
 * de la casa. Tabla aparte de `personas` para que la salud no viaje en los `find` de Persona que usa todo
 * el sistema (clientes, proveedores). `condiciones_salud` y `grupo_sanguineo` solo se devuelven con
 * RRHH_FICHA_SALUD_VER o al propio funcionario. Ver docs/planes/PLAN-solicitudes-funcionario.md.
 */
@Entity('funcionario_ficha')
export class FuncionarioFicha extends BaseModel {
  @OneToOne(() => Funcionario)
  @JoinColumn({ name: 'funcionario_id' })
  funcionario!: Funcionario;

  @Column({ name: 'contacto_emergencia_nombre', type: 'varchar', nullable: true })
  contactoEmergenciaNombre?: string | null;

  @Column({ name: 'contacto_emergencia_telefono', type: 'varchar', nullable: true })
  contactoEmergenciaTelefono?: string | null;

  @Column({ name: 'contacto_emergencia_parentesco', type: 'varchar', nullable: true })
  contactoEmergenciaParentesco?: string | null;

  /** A+, A-, B+, B-, AB+, AB-, O+, O-, NO_SABE (GRUPOS_SANGUINEOS). */
  @Column({ name: 'grupo_sanguineo', type: 'varchar', nullable: true })
  grupoSanguineo?: string | null;

  @Column({ name: 'condiciones_salud', type: 'text', nullable: true })
  condicionesSalud?: string | null;

  @Column({ name: 'direccion_lat', type: 'decimal', precision: 10, scale: 7, nullable: true })
  direccionLat?: number | string | null;

  @Column({ name: 'direccion_lng', type: 'decimal', precision: 10, scale: 7, nullable: true })
  direccionLng?: number | string | null;

  @Column({ name: 'direccion_referencia', type: 'varchar', nullable: true })
  direccionReferencia?: string | null;

  /** GPS, MAPA o LINK: de dónde salió la ubicación. */
  @Column({ name: 'direccion_origen', type: 'varchar', nullable: true })
  direccionOrigen?: string | null;

  /** El funcionario cargó nombre/CI él mismo: quedan «sin verificar» hasta que RRHH revise. */
  @Column({ name: 'identidad_cargada_por_funcionario', type: 'boolean', default: false })
  identidadCargadaPorFuncionario!: boolean;

  @ManyToOne('Usuario', { nullable: true })
  @JoinColumn({ name: 'ficha_verificada_por' })
  fichaVerificadaPor?: any;

  @Column({ name: 'ficha_verificada_en', nullable: true })
  fichaVerificadaEn?: Date;
}
