import { DataSource, EntityManager } from 'typeorm';
import { StockMovimientoTipo } from '../../src/app/database/entities/productos/stock-movimiento.entity';

/**
 * Stock disponible por producto (unidad base), con la misma regla de signos que
 * `getStockActualUnidadBase` de compras y `deltaStock`: una sola consulta
 * agrupada. Productos sin movimientos → 0.
 */
export async function stockDisponiblePorProducto(
  ds: DataSource | EntityManager,
  ids: number[],
): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  const unicos = Array.from(new Set(ids.filter((n) => Number.isInteger(n) && n > 0)));
  for (const id of unicos) out.set(id, 0);
  if (!unicos.length) return out;
  const mas = [StockMovimientoTipo.COMPRA, StockMovimientoTipo.AJUSTE_POSITIVO, StockMovimientoTipo.PRODUCCION_ENTRADA];
  const menos = [
    StockMovimientoTipo.VENTA,
    StockMovimientoTipo.AJUSTE_NEGATIVO,
    StockMovimientoTipo.DESCARTE,
    StockMovimientoTipo.PRODUCCION_SALIDA,
  ];
  const rows = await (ds as any)
    .createQueryBuilder()
    .select('m.producto_id', 'pid')
    .addSelect(
      `SUM(CASE WHEN m.tipo IN (:...mas) THEN m.cantidad WHEN m.tipo IN (:...menos) THEN -m.cantidad ELSE 0 END)`,
      'stock',
    )
    .from('stock_movimiento', 'm')
    .where('m.producto_id IN (:...ids)', { ids: unicos })
    .andWhere('m.activo = :act', { act: true })
    .setParameters({ mas, menos })
    .groupBy('m.producto_id')
    .getRawMany();
  for (const r of rows) out.set(Number(r.pid), Number(r.stock) || 0);
  return out;
}

/** Tipos cuyo stock se lleva por unidad (reventa). Elaborados, combos y buffet nunca se marcan agotados. */
export const TIPOS_CON_STOCK_UNITARIO = ['RETAIL', 'RETAIL_INGREDIENTE'];

/** ¿Este producto entra en el control de agotados? */
export function controlaAgotado(p: { tipo?: string; controlaStock?: boolean } | null | undefined): boolean {
  return !!p && !!p.controlaStock && TIPOS_CON_STOCK_UNITARIO.includes(String(p.tipo));
}
