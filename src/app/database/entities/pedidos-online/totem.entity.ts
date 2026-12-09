import { Column, Entity, Index } from 'typeorm';
import { BaseModel } from '../base.entity';

/**
 * Tótem de autoatención (canal TOTEM). Un aparato fijo del local que abre el
 * storefront con `/tienda?totem=<token>`: el cliente arma su pedido sin cuenta,
 * recibe un turno impreso y paga en la caja del tótem.
 *
 * - `token`: opaco (alta entropía), como `pdv_mesas.qr_token`. El tótem se
 *   resuelve por el token, nunca por id.
 * - `tokenLlamador`: token aparte para la pantalla de llamado (se rota sin
 *   reconfigurar el tótem).
 * - `dispositivoId`: obligatorio. El pedido se cobra y materializa en la caja
 *   ABIERTA de ese puesto (la caja cambia cada turno; el puesto no). Si el puesto
 *   no tiene caja abierta, el tótem queda fuera de servicio (no hay «única caja
 *   abierta»).
 * - `cocinaSinCobrar`: false (default) = el pedido va a cocina recién al cobrar.
 * - `minutosExpira`: los pedidos sin cobrar se cancelan solos pasado ese tiempo.
 *
 * Ver docs/planes/PLAN-totem-autoatencion.md.
 */
@Entity('totems')
export class Totem extends BaseModel {
  @Column({ type: 'varchar', length: 80 })
  nombre!: string;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 64 })
  token!: string;

  @Index({ unique: true })
  @Column({ name: 'token_llamador', type: 'varchar', length: 64 })
  tokenLlamador!: string;

  @Column({ type: 'boolean', default: true })
  activo!: boolean;

  @Column({ name: 'dispositivo_id', type: 'int' })
  dispositivoId!: number;

  @Column({ name: 'printer_id', type: 'int', nullable: true })
  printerId?: number | null;

  @Column({ name: 'consumo_local', type: 'boolean', default: true })
  consumoLocal!: boolean;

  @Column({ name: 'para_llevar', type: 'boolean', default: true })
  paraLlevar!: boolean;

  @Column({ name: 'cocina_sin_cobrar', type: 'boolean', default: false })
  cocinaSinCobrar!: boolean;

  @Column({ name: 'minutos_expira', type: 'int', default: 30 })
  minutosExpira!: number;

  /** Idiomas que ofrece la bienvenida, separados por coma (`es`, `pt`, `en`). Fase 2. */
  @Column({ type: 'varchar', length: 20, default: 'es' })
  idiomas!: string;
}
