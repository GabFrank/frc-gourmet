import { DataSource, In } from 'typeorm';
import { PedidoOnline } from '../../src/app/database/entities/pedidos-online/pedido-online.entity';
import { TiendaOnlineConfig } from '../../src/app/database/entities/pedidos-online/tienda-online-config.entity';
import { EstadoPedidoOnline, TipoPedidoOnline } from '../../src/app/database/entities/pedidos-online/pedido-online.enums';
import { ComandaItem, ComandaItemEstado } from '../../src/app/database/entities/ventas/comanda-item.entity';

const TERMINADOS = [ComandaItemEstado.LISTO, ComandaItemEstado.ENTREGADO, ComandaItemEstado.CANCELADO];

/**
 * Tótem fase 2 (PLAN-totem-fase2 §2.5): con `listo_desde_kds`, cuando cocina
 * termina TODOS los ítems de la venta en el KDS, el pedido TOTEM/PICKUP en
 * EN_PREPARACION pasa a LISTO (y aparece en el llamador).
 *
 * Idempotente: `UPDATE … WHERE estado = EN_PREPARACION`; solo devuelve el id si
 * cambió una fila. Delivery y mesa no se tocan (tienen su propio flujo). Un
 * recall en el KDS no lo devuelve a EN_PREPARACION: el llamador ya lo anunció.
 */
export async function marcarPedidoListoDesdeKds(ds: DataSource, ventaId: number | null): Promise<number | null> {
  if (!ventaId) return null;
  const cfg = await ds.getRepository(TiendaOnlineConfig).findOne({ where: {}, order: { id: 'ASC' } as any });
  if (!cfg?.listoDesdeKds) return null;
  const pedido = await ds.getRepository(PedidoOnline).findOne({
    where: {
      ventaId,
      tipoPedido: In([TipoPedidoOnline.TOTEM, TipoPedidoOnline.PICKUP]),
      estado: EstadoPedidoOnline.EN_PREPARACION,
    } as any,
    select: { id: true } as any,
  });
  if (!pedido) return null;
  const items = await ds.getRepository(ComandaItem).createQueryBuilder('ci')
    .innerJoin('ci.ventaItem', 'vi')
    .where('vi.venta_id = :ventaId', { ventaId })
    .andWhere('ci.activo = :act', { act: true })
    .select(['ci.id', 'ci.estado'])
    .getMany();
  if (!items.length) return null;
  if (!items.every((i) => TERMINADOS.includes(i.estado))) return null;
  if (!items.some((i) => i.estado !== ComandaItemEstado.CANCELADO)) return null;
  const res = await ds.createQueryBuilder()
    .update(PedidoOnline)
    .set({ estado: EstadoPedidoOnline.LISTO, fechaListo: new Date() } as any)
    .where('id = :id AND estado = :est', { id: pedido.id, est: EstadoPedidoOnline.EN_PREPARACION })
    .execute();
  return res.affected === 1 ? pedido.id : null;
}
