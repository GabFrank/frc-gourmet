/**
 * ¿Hay que liberar la comanda seleccionada después de cerrar (cobrar o cancelar) `ventaId`?
 *
 * Solo si la venta que se cerró es la de esa comanda. Con un delivery cargado en el PdV la
 * comanda anterior podía seguir seleccionada por debajo, y cobrar el delivery la liberaba con
 * su venta todavía ABIERTA adentro (venta 13291, 15/12/2026): la cuenta quedaba sin lugar
 * desde donde cobrarla y trababa el cierre de caja.
 *
 * Sin venta local cargada se deja liberar: es una comanda abierta sin ítems todavía, y si
 * igual tuviera una venta ABIERTA el servidor la rechaza (`COMANDA_TIENE_VENTA_ABIERTA`).
 */
export function debeCerrarComanda(
  comanda: { venta?: { id?: number | null } | null } | null | undefined,
  ventaId: number | null | undefined,
): boolean {
  if (!comanda) return false;
  const propia = Number(comanda.venta?.id) || null;
  if (!propia) return true;
  return propia === (Number(ventaId) || null);
}
