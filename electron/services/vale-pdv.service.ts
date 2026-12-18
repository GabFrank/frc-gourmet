import { EntityManager } from 'typeorm';
import { GastoCaja } from '../../src/app/database/entities/financiero/gasto-caja.entity';
import { Vale } from '../../src/app/database/entities/rrhh/vale.entity';
import { ValeEstado } from '../../src/app/database/entities/rrhh/vale-estado.enum';
import { resolverCategoriaPersonal } from './pago-jornal.service';

/**
 * Pago en el PdV de un vale AUTORIZADO desde una solicitud (docs/planes/PLAN-solicitudes-funcionario.md).
 *
 * Aprobar la solicitud solo deja el Vale SOLICITADO con `autorizadoPor`; la plata sale recién acá:
 * un `GastoCaja` con `valeId` (entra al arqueo como cualquier gasto) y el vale pasa a CONFIRMADO,
 * que es lo que descuenta la liquidación. Sin movimiento de caja mayor ni banco.
 * Corre con el `manager` de la transacción del handler (la misma del guard de caja abierta).
 */

export const CATEGORIA_VALES_PDV = 'VALES Y ADELANTOS';

const nombreDe = (f: any) => [f?.persona?.nombre, f?.persona?.apellido].filter(Boolean).join(' ').toUpperCase().trim() || `FUNCIONARIO #${f?.id}`;

/** Vales autorizados pendientes de pago (los que el PdV puede pagar). */
export async function listarValesAutorizados(manager: EntityManager) {
  const vales = await manager.getRepository(Vale).createQueryBuilder('v')
    .leftJoinAndSelect('v.funcionario', 'f')
    .leftJoinAndSelect('f.persona', 'p')
    .leftJoinAndSelect('v.moneda', 'mon')
    .leftJoin('v.autorizadoPor', 'au')
    .addSelect(['au.id', 'au.nickname'])
    .where('v.estado = :e', { e: ValeEstado.SOLICITADO })
    .andWhere('v.autorizado_por_id IS NOT NULL')
    .andWhere('v.liquidacion_id IS NULL')
    .orderBy('v.fecha', 'ASC').addOrderBy('v.id', 'ASC')
    .getMany();
  return vales.map((v: any) => ({
    id: v.id, funcionarioId: v.funcionario?.id, funcionario: nombreDe(v.funcionario), monto: Number(v.monto),
    monedaId: v.moneda?.id, moneda: v.moneda?.denominacion ?? v.moneda?.simbolo ?? null, simbolo: v.moneda?.simbolo ?? null,
    fecha: v.fecha, descripcion: v.descripcion ?? null, autorizadoPor: v.autorizadoPor?.nickname ?? null,
  }));
}

/** Paga el vale desde la caja del PdV. Lanza si ya no está autorizado/pendiente (otro lo pagó o lo anularon). */
export async function pagarValePdv(
  manager: EntityManager,
  data: { cajaId: number; valeId: number; formaPagoId?: number | null },
  usuarioId?: number,
): Promise<GastoCaja> {
  const vale: any = await manager.getRepository(Vale).findOne({
    where: { id: data.valeId } as any, relations: ['funcionario', 'funcionario.persona', 'moneda'],
  });
  if (!vale) throw new Error(`Vale ${data.valeId} no encontrado`);
  if (!vale.moneda?.id) throw new Error('El vale no tiene moneda');
  // UPDATE condicional: dos cajas que pagan el mismo vale a la vez → solo una gana.
  const res = await manager.createQueryBuilder().update(Vale)
    .set({ estado: ValeEstado.CONFIRMADO } as any)
    .where('id = :id', { id: vale.id })
    .andWhere('estado = :e', { e: ValeEstado.SOLICITADO })
    .andWhere('autorizado_por_id IS NOT NULL')
    .andWhere('liquidacion_id IS NULL')
    .execute();
  if (!res.affected) throw new Error('Este vale ya no está pendiente de pago (ya se pagó, se anuló o no está autorizado).');

  const cat = await resolverCategoriaPersonal(manager, CATEGORIA_VALES_PDV);
  const repo = manager.getRepository(GastoCaja);
  const gasto = repo.create({
    caja: { id: data.cajaId } as any,
    gastoCategoria: { id: cat.id } as any,
    descripcion: `VALE #${vale.id} - ${nombreDe(vale.funcionario)}`.slice(0, 250),
    monto: Number(vale.monto),
    moneda: { id: vale.moneda.id } as any,
    formaPago: data.formaPagoId ? ({ id: data.formaPagoId } as any) : null,
    fecha: new Date(),
    estado: 'ACTIVO',
    funcionario: vale.funcionario?.id ? ({ id: vale.funcionario.id } as any) : null,
    valeId: vale.id,
  } as any);
  if (usuarioId) (gasto as any).createdBy = { id: usuarioId };
  return await repo.save(gasto as any);
}

/** Al anular el gasto de un vale: el vale vuelve a autorizado-pendiente. Bloquea si ya entró en una liquidación. */
export async function liberarValeDeGasto(manager: EntityManager, gasto: GastoCaja) {
  const valeId = (gasto as any).valeId;
  if (!valeId) return;
  const res = await manager.createQueryBuilder().update(Vale)
    .set({ estado: ValeEstado.SOLICITADO } as any)
    .where('id = :id', { id: valeId })
    .andWhere('estado = :e', { e: ValeEstado.CONFIRMADO })
    .andWhere('liquidacion_id IS NULL')
    .execute();
  if (!res.affected) {
    throw new Error(`No se puede anular: el vale #${valeId} ya está en una liquidación o fue anulado. Corregilo desde RRHH › Vales.`);
  }
}
