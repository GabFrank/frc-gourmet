/**
 * #244: lo que suman los adicionales de un sabor en una pizza multisabor. Los
 * marcados «cobrar entero en media pizza» van completos; el resto, × proporción
 * (mitad → 50 %). Misma regla que el móvil (`variacion-precio.util`), la tienda
 * (`storefront/core/models`) y el servidor (`tienda-personalizacion-sabor.utils`).
 *
 * `precioAdicionalTotal`: suma de todos los adicionales del sabor, sin ponderar.
 * `precioAdicionalEntero`: la parte de esa suma que viene de adicionales marcados.
 */
export function precioAdicionalesEnSabor(
  pers: { precioAdicionalTotal: number; precioAdicionalEntero?: number } | null | undefined,
  proporcion: number,
): number {
  if (!pers) return 0;
  const total = Number(pers.precioAdicionalTotal) || 0;
  const entero = Math.min(total, Math.max(0, Number(pers.precioAdicionalEntero) || 0));
  return (total - entero) * (Number(proporcion) || 0) + entero;
}
