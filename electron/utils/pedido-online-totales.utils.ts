/**
 * #343 (tanda 2): el total que se guarda en un pedido online tiene que salir de sus líneas.
 * Hoy el handler lo calcula así, pero nada lo verificaba antes de guardar: un cambio futuro
 * (un descuento, un redondeo, una línea agregada después) podía dejar un pedido cuyo total
 * no cuadra con lo que se ve en la bandeja, el ticket y la venta. Se verifica en el servidor
 * y, si no cuadra, el pedido se rechaza en vez de guardarse mal.
 */
export interface LineaTotal {
  cantidad: number;
  precioUnitario: number;
  subtotal: number;
}

/** Tolerancia de redondeo (montos en moneda con decimales, por ejemplo USD). */
const TOLERANCIA = 0.005;

const igual = (a: number, b: number) => Math.abs(a - b) <= TOLERANCIA;

/** `null` si las líneas cuadran con subtotal, envío y total; si no, el motivo. */
export function verificarTotalesPedido(
  lineas: LineaTotal[], subtotal: number, costoEnvio: number, total: number,
): string | null {
  const nums = [subtotal, costoEnvio, total];
  if (nums.some((n) => !Number.isFinite(Number(n)))) return 'monto_invalido';
  if (Number(subtotal) < 0 || Number(costoEnvio) < 0 || Number(total) < 0) return 'monto_invalido';
  let suma = 0;
  for (const l of lineas) {
    const cant = Number(l.cantidad);
    const pu = Number(l.precioUnitario);
    const sub = Number(l.subtotal);
    if (![cant, pu, sub].every(Number.isFinite) || cant < 1 || pu < 0 || sub < 0) return 'linea_invalida';
    if (!igual(pu * cant, sub)) return 'linea_no_cuadra';
    suma += sub;
  }
  if (!igual(suma, Number(subtotal))) return 'subtotal_no_cuadra';
  if (!igual(Number(subtotal) + Number(costoEnvio), Number(total))) return 'total_no_cuadra';
  return null;
}
