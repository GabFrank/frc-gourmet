import { DataSource, EntityManager } from 'typeorm';
import { FacturaItem } from '../../src/app/database/entities/facturacion/factura-item.entity';
import { EstadoFactura } from '../../src/app/database/entities/facturacion/factura.entity';

/**
 * Cancelar un ítem que ya salió en una factura emitida (#412). Decisión del
 * propietario (27/12/2026): se permite, pero con aviso al cajero y registro en
 * el historial del ítem. La factura no se toca: si corresponde, se anula y se
 * vuelve a emitir.
 */

export interface FacturaDelItem {
  id: number;
  numero: string;
}

export const MENSAJE_ITEM_FACTURADO =
  'Este ítem ya salió en una factura emitida. Se canceló igual, pero la factura quedó por más que la venta: si corresponde, anulala y volvé a emitirla.';

/** Facturas EMITIDAS (no anuladas) que tienen una línea vinculada a este ítem. */
export async function facturasEmitidasDelItem(
  ds: DataSource | EntityManager,
  ventaItemId: number,
): Promise<FacturaDelItem[]> {
  const filas = await ds.getRepository(FacturaItem)
    .createQueryBuilder('fi')
    .innerJoin('fi.factura', 'f')
    .select('f.id', 'id')
    .addSelect('f.numeroCompleto', 'numeroCompleto')
    .addSelect('f.numeroFactura', 'numeroFactura')
    .where('fi.venta_item_id = :id', { id: ventaItemId })
    .andWhere('f.estado = :estado', { estado: EstadoFactura.EMITIDA })
    .distinct(true)
    .getRawMany();
  return filas.map((r: any) => ({
    id: Number(r.id),
    numero: String(r.numeroCompleto || r.numeroFactura || r.id),
  }));
}

/** Agrega al historial del ítem quién lo canceló estando facturado y en qué facturas. */
export function historialConCancelacionFacturada(
  historialActual: string | null | undefined,
  facturas: FacturaDelItem[],
  usuario: { id?: number; nombre?: string } | null | undefined,
  fecha: Date = new Date(),
): string {
  let historial: any[] = [];
  try {
    const previo = historialActual ? JSON.parse(historialActual) : [];
    historial = Array.isArray(previo) ? previo : [];
  } catch { historial = []; }
  historial.push({
    fecha: fecha.toISOString(),
    accion: 'CANCELADO_CON_FACTURA_EMITIDA',
    usuarioId: usuario?.id ?? null,
    usuario: usuario?.nombre || 'N/A',
    facturas: facturas.map(f => f.numero),
  });
  return JSON.stringify(historial);
}
