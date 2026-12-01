/**
 * Guardas del POS integrado para los caminos existentes de venta y pago. Tiran `Error` con el
 * código al principio del mensaje (`POS_COBRO_SIN_RESOLVER: …`), la convención de los handlers de
 * venta, así el renderer lo reconoce igual en standalone y por /api/rpc.
 */
import { DataSource, EntityManager } from 'typeorm';
import { assertSinCobrosPosPendientes, ErrorCobroPos } from './cobro-pos.service';

/** Una venta con un cobro POS en curso o sin respuesta no se finaliza ni recibe otros pagos. */
export async function assertSinCobrosPosPendientesVenta(m: DataSource | EntityManager, ventaId: number | null | undefined): Promise<void> {
  try {
    await assertSinCobrosPosPendientes(m, ventaId);
  } catch (e) {
    if (e instanceof ErrorCobroPos) throw new Error(`${e.codigo}: ${e.message}`);
    throw e;
  }
}
