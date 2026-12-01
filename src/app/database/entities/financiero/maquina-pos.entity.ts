import { Column, Entity, ManyToOne, JoinColumn } from 'typeorm';
import { BaseModel } from '../base.entity';
import { CuentaBancaria } from './cuenta-bancaria.entity';
import { Dispositivo } from './dispositivo.entity';

@Entity('maquinas_pos')
export class MaquinaPos extends BaseModel {
  @Column({ type: 'varchar', length: 100 })
  nombre!: string;

  @ManyToOne(() => CuentaBancaria)
  @JoinColumn({ name: 'cuenta_bancaria_id' })
  cuentaBancaria!: CuentaBancaria;

  @Column({ type: 'varchar', length: 100, nullable: true })
  proveedor?: string;

  @Column({
    type: 'decimal',
    precision: 5,
    scale: 2,
    default: 0,
    name: 'porcentaje_comision'
  })
  porcentajeComision!: number;

  @Column({ type: 'int', default: 0, name: 'minutos_acreditacion' })
  minutosAcreditacion!: number;

  /**
   * true (por defecto, comportamiento anterior): al vencer, la acreditación se suma sola al saldo.
   * false: queda pendiente («vencida sin conciliar» si ya pasó la fecha) hasta conciliarla con el crédito real.
   */
  @Column({ name: 'auto_acreditar', default: true })
  autoAcreditar!: boolean;

  @Column({ default: true })
  activo!: boolean;

  // ── POS integrado (la caja le manda el monto por la red). Todo null = manual, como siempre.

  /** Id del driver (`electron/services/pos-integrado/drivers`). Null = sin integración. */
  @Column({ type: 'varchar', length: 40, nullable: true })
  integracion?: string | null;

  /** IP privada o nombre en la LAN. Validado contra SSRF al guardar y al enviar. */
  @Column({ type: 'varchar', length: 100, nullable: true })
  host?: string | null;

  /** Null = el puerto por defecto del driver. */
  @Column({ type: 'int', nullable: true })
  puerto?: number | null;

  /** Valores no secretos de los `campos` del driver (timeouts, opciones). JSON. */
  @Column({ name: 'config_json', type: 'text', nullable: true })
  configJson?: string | null;

  /** Para cotejar con la terminal que informa el POS (vacío = no se coteja). */
  @Column({ name: 'codigo_terminal', type: 'varchar', length: 30, nullable: true })
  codigoTerminal?: string | null;

  @Column({ name: 'codigo_comercio', type: 'varchar', length: 30, nullable: true })
  codigoComercio?: string | null;

  /** Dispositivo (PC de caja) en el que esta máquina se preselecciona. */
  @ManyToOne(() => Dispositivo, { nullable: true, createForeignKeyConstraints: false })
  @JoinColumn({ name: 'dispositivo_id' })
  dispositivo?: Dispositivo | null;

  /** Etiqueta de código de barras pegada en el POS (el cajero la escanea). Única. */
  @Column({ name: 'codigo_barra', type: 'varchar', length: 60, nullable: true })
  codigoBarra?: string | null;

  /** Si el POS no responde, el cajero puede cargar la línea a mano (como sin integración). */
  @Column({ name: 'permitir_manual_si_falla', type: 'boolean', default: true })
  permitirManualSiFalla!: boolean;
}
