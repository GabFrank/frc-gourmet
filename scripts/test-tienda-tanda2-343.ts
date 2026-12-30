/**
 * #343 — hallazgos de la auditoría de la tienda online (tanda 2): el total guardado cuadra
 * con las líneas del pedido y el reintento del tótem con la clave de un pedido cancelado o
 * rechazado no devuelve un éxito.
 *
 * Uso: npm run test:tienda-tanda2-343
 */
import 'reflect-metadata';
import './_electron-mock';
import { verificarTotalesPedido } from '../electron/utils/pedido-online-totales.utils';
import { respuestaReintentoTotem } from '../electron/handlers/totem.handler';
import { EstadoPedidoOnline } from '../src/app/database/entities/pedidos-online/pedido-online.enums';

let passed = 0;
let failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); } else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}

async function main() {
  console.log('\n[343-t2] === 1: líneas del pedido vs total ===');
  const l = (cantidad: number, precioUnitario: number, subtotal = cantidad * precioUnitario) => ({ cantidad, precioUnitario, subtotal });
  ok(verificarTotalesPedido([l(2, 25000), l(1, 10000)], 60000, 0, 60000) === null, 'líneas que suman el subtotal → cuadra');
  ok(verificarTotalesPedido([l(2, 25000)], 50000, 8000, 58000) === null, 'subtotal + envío = total → cuadra');
  ok(verificarTotalesPedido([l(3, 1.1)], 3.3, 0, 3.3) === null, 'decimales (USD) con redondeo flotante → cuadra');
  ok(verificarTotalesPedido([l(2, 25000)], 40000, 0, 40000) === 'subtotal_no_cuadra', 'subtotal menor que las líneas → rechaza');
  ok(verificarTotalesPedido([l(2, 25000)], 50000, 8000, 50000) === 'total_no_cuadra', 'total sin el envío → rechaza');
  ok(verificarTotalesPedido([l(2, 25000, 30000)], 30000, 0, 30000) === 'linea_no_cuadra', 'línea con subtotal ≠ precio × cantidad → rechaza');
  ok(verificarTotalesPedido([l(0, 25000)], 0, 0, 0) === 'linea_invalida', 'cantidad 0 → rechaza');
  ok(verificarTotalesPedido([l(1, -100)], -100, 0, -100) === 'monto_invalido', 'montos negativos → rechaza');
  ok(verificarTotalesPedido([l(1, 100)], NaN, 0, NaN) === 'monto_invalido', 'NaN → rechaza');
  ok(verificarTotalesPedido([{ cantidad: 1, precioUnitario: NaN, subtotal: NaN }], 0, 0, 0) === 'linea_invalida', 'línea con NaN → rechaza');

  console.log('\n[343-t2] === 2: reintento del tótem con la clave de un pedido cerrado ===');
  const ped = (estado: EstadoPedidoOnline) => ({ id: 9, numero: 'W-0009', turno: 4, estado, total: '30000' } as any);
  for (const e of [EstadoPedidoOnline.CANCELADO, EstadoPedidoOnline.RECHAZADO]) {
    const r = respuestaReintentoTotem(ped(e));
    ok(r.success === false && r.error === 'pedido_cancelado' && !r.repetido, `${e} → pedido_cancelado, sin «repetido»`, r);
  }
  const vivo = respuestaReintentoTotem(ped(EstadoPedidoOnline.RECIBIDO));
  ok(vivo.success === true && vivo.repetido === true && vivo.turno === 4 && vivo.total === 30000, 'RECIBIDO → el mismo pedido (repetido)', vivo);

  console.log(`\n[343-t2] ${passed} OK, ${failed} fallas`);
  if (failed) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
