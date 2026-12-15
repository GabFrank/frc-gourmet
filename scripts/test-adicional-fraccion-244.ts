/**
 * #244 — precio del adicional en media pizza, según el adicional: la misma regla en
 * PdV escritorio, PdV móvil, tienda (cliente) y servidor (tienda/tótem → venta).
 *
 * Uso: npm run test:adicional-fraccion-244
 */
import 'reflect-metadata';
import './_electron-mock';
import { precioAdicionalesEnSabor as escritorio } from '../src/app/shared/utils/adicional-fraccion.util';
import { adicionalesEnSabor as movil, calcularTotalesVariacion } from '../projects/mobile/src/app/pages/ventas/mesas/variacion-precio.util';
import { precioAdicionalEnSabor as tienda } from '../projects/storefront/src/app/core/models';
import { precioAdicionalEnSabor as servidor } from '../electron/utils/tienda-personalizacion-sabor.utils';

let passed = 0;
let failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); } else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}

/** Un sabor con sus adicionales [precio, entero] y su proporción: lo que suma en cada canal. */
function canales(adic: [number, boolean][], proporcion: number, n: number) {
  const total = adic.reduce((s, [p]) => s + p, 0);
  const ent = adic.filter(([, e]) => e).reduce((s, [p]) => s + p, 0);
  return {
    escritorio: escritorio({ precioAdicionalTotal: total, precioAdicionalEntero: ent }, proporcion),
    movil: movil({ adicTotal: total, adicEntero: ent, proporcion }),
    tienda: adic.reduce((s, [p, e]) => s + tienda({ precio: p, entero: e }, n), 0),
    servidor: adic.reduce((s, [p, e]) => s + servidor(p, proporcion, e), 0),
  };
}
function iguales(c: Record<string, number>, esperado: number, name: string) {
  const malos = Object.entries(c).filter(([, v]) => Math.abs(v - esperado) > 0.001);
  ok(malos.length === 0, name, { esperado, ...c });
}

console.log('\n[244] === misma regla en los cuatro canales ===');
iguales(canales([[10000, false]], 0.5, 2), 5000, 'proporcional en media pizza → mitad');
iguales(canales([[10000, true]], 0.5, 2), 10000, 'entero en media pizza → completo');
iguales(canales([[10000, true], [4000, false]], 0.5, 2), 12000, 'mezcla: borde entero + jalapeño a la mitad');
iguales(canales([[9000, false], [6000, true]], 1 / 3, 3), 9000, 'tres sabores: 9000/3 + 6000 entero');
iguales(canales([[10000, true], [4000, false]], 1, 1), 14000, 'un solo sabor: todo completo (no cambia)');
iguales(canales([], 0.5, 2), 0, 'sin adicionales → 0');

console.log('\n[244] === casos límite ===');
ok(escritorio(null, 0.5) === 0 && escritorio(undefined, 0.5) === 0, 'escritorio: sin personalización → 0');
ok(escritorio({ precioAdicionalTotal: 10000 }, 0.5) === 5000, 'escritorio: resultado viejo sin precioAdicionalEntero → proporcional');
ok(escritorio({ precioAdicionalTotal: 5000, precioAdicionalEntero: 9000 }, 0.5) === 5000, 'escritorio: entero nunca supera el total');
ok(movil({ adicTotal: 10000, proporcion: 0.5 }) === 5000, 'móvil: sabor sin adicEntero → proporcional');
ok(tienda({ precio: 10000 }, 2) === 5000, 'tienda: adicional sin marca → proporcional');
ok(servidor(-500, 0.5, true) === 0, 'servidor: precio negativo → 0');

console.log('\n[244] === totales de la línea en el móvil ===');
const t = calcularTotalesVariacion([
  { precio: 70000, costo: 30000, adicTotal: 14000, adicEntero: 10000, proporcion: 0.5 },
  { precio: 60000, costo: 25000, adicTotal: 0, proporcion: 0.5 },
], 'MAYOR_PRECIO');
ok(t.precioCalculado === 70000 && t.totalAdicionales === 12000 && t.costoCalculado === 27500, 'mitad y mitad: base 70000, adicionales 10000 + 4000/2, costo ponderado', t);

console.log(`\n[244] RESULTADO: ${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
