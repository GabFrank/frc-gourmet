/**
 * #415 + #416: IVA con el descuento global prorrateado entre las tasas y
 * exceso de la factura sobre la venta (solo aviso). Funciones puras.
 *
 * Uso: npm run test:factura-iva-aviso
 */
import { calcularTotalesFactura, excesoSobreVenta } from '../src/app/shared/utils/factura-totales.util';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}

console.log('\n[415] IVA con descuento global');
{
  const sin = calcularTotalesFactura([{ cantidad: 1, precioUnitario: 116000, ivaTipo: 10 }]);
  ok(sin.iva10 === Math.round(116000 / 11) && sin.total === 116000, 'sin descuento: el IVA de siempre', sin);

  const solo10 = calcularTotalesFactura([{ cantidad: 1, precioUnitario: 110000, ivaTipo: 10 }], 11000);
  ok(solo10.iva10 === 9000 && solo10.gravada10 === 110000 && solo10.total === 99000, 'solo 10 %: IVA de 99.000', solo10);

  const mezcla = calcularTotalesFactura([
    { cantidad: 1, precioUnitario: 110000, ivaTipo: 10 },
    { cantidad: 1, precioUnitario: 42000, ivaTipo: 5 },
    { cantidad: 1, precioUnitario: 8000, ivaTipo: 0 },
  ], 16000);
  // 10 % del bruto: descuentos 11.000 / 4.200 / 800.
  ok(mezcla.iva10 === 9000 && mezcla.iva5 === 1800 && mezcla.exenta === 8000 && mezcla.total === 144000,
    'mezcla 10/5/exenta: reparto proporcional', mezcla);

  const todo = calcularTotalesFactura([{ cantidad: 2, precioUnitario: 5000, ivaTipo: 10 }], 10000);
  ok(todo.iva10 === 0 && todo.total === 0, 'descuento = suma: IVA 0', todo);

  const strings = calcularTotalesFactura([{ cantidad: '1.000', precioUnitario: '110000.00', ivaTipo: '10' }], '11000.00');
  ok(strings.iva10 === 9000, 'strings de Postgres', strings);

  const vacia = calcularTotalesFactura([], 5000);
  ok(vacia.iva10 === 0 && vacia.iva5 === 0, 'sin líneas no divide por cero', vacia);

  const usd = calcularTotalesFactura([{ cantidad: 1, precioUnitario: 15.5, ivaTipo: 10 }], 0.5);
  ok(usd.total === 15 && usd.iva10 === Math.round(15 / 11), 'sin decimales de moneda: IVA entero, como antes', usd);

  // #418: el IVA se redondea a los decimales de la moneda.
  const usd2 = calcularTotalesFactura([{ cantidad: 1, precioUnitario: 15, ivaTipo: 10 }], 0, 2);
  ok(usd2.iva10 === 1.36, 'USD (2 decimales): 15 / 11 = 1,36', usd2);
  const usd5 = calcularTotalesFactura([{ cantidad: 1, precioUnitario: 15.5, ivaTipo: 5 }], 0.5, 2);
  ok(usd5.iva5 === 0.71 && usd5.total === 15, 'USD 5 % con descuento: 15 / 21 = 0,71', usd5);
  const pyg = calcularTotalesFactura([{ cantidad: 1, precioUnitario: 110000, ivaTipo: 10 }], 16000, 0);
  ok(pyg.iva10 === Math.round(94000 / 11), 'guaraníes (0 decimales): igual que antes', pyg);
  const raro = calcularTotalesFactura([{ cantidad: 1, precioUnitario: 15, ivaTipo: 10 }], 0, 'x');
  ok(raro.iva10 === 1, 'decimales inválidos caen a 0', raro);
  const neg = calcularTotalesFactura([{ cantidad: 1, precioUnitario: 15, ivaTipo: 10 }], 0, -2);
  ok(neg.iva10 === 1, 'decimales negativos caen a 0', neg);
}

console.log('\n[416] Exceso sobre la venta');
ok(excesoSobreVenta(118000, 118000) === 0, 'igual: 0');
ok(excesoSobreVenta(100000, 118000) === 0, 'menor: 0');
ok(excesoSobreVenta(1000000, 136000) === 864000, 'mayor: la diferencia');
ok(excesoSobreVenta(100.4, 100) === 0, 'guaraníes: tolerancia 0,5 por defecto');
ok(excesoSobreVenta(100.4, 100, 2) === 0.4, '#418 USD: 0,40 de más ya avisa');
ok(excesoSobreVenta(100.004, 100, 2) === 0, '#418 USD: tolerancia 0,005');
ok(excesoSobreVenta('118000.40', '118000.00') === 0, 'redondeo de medio guaraní: 0');
ok(excesoSobreVenta(5000, null) === 5000, 'venta sin total: todo es exceso');

console.log(`\n[factura-iva-aviso] ${passed} OK, ${failed} fallas.`);
process.exit(failed ? 1 : 0);
