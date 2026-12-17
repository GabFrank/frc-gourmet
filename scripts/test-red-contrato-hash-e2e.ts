/**
 * Red de convenios (#381): el hash v1 de Gourmet tiene que dar lo mismo que el de FRC Comercial (Java).
 * Los vectores se generaron con la lógica de `DeudaHash.calcular` (y `VentaRedHash` para la G4 v2) de Comercial
 * (rama convenios-f4, 09/12/2026) con RUC de prueba. Si Comercial cambia su hash, esto se rompe.
 */
import {
  hashDeuda, hashMovimiento, hashCompensacion, javaLocalDateTime, montoPlano, textoCanonico, aHoraAsuncion,
  hashVentaRed, hashCierreRed, periodoDe, fechaRed, VentaRedHashDatos, CierreRedHashDatos,
} from '../electron/services/red/contrato-hash';

let fallas = 0;
let total = 0;
function igual(nombre: string, obtenido: unknown, esperado: unknown) {
  total++;
  if (obtenido === esperado) {
    console.log(`  ok  ${nombre}`);
  } else {
    fallas++;
    console.log(`  FALLA ${nombre}\n    esperado: ${esperado}\n    obtenido: ${obtenido}`);
  }
}
function lanza(nombre: string, fn: () => unknown) {
  total++;
  try {
    fn();
    fallas++;
    console.log(`  FALLA ${nombre}: no lanzó`);
  } catch {
    console.log(`  ok  ${nombre}`);
  }
}

const RA = '80000001-1';
const RE = '80000002-2';
const RB = '80000003-3';

console.log('LocalDateTime.toString() de Java');
igual('sin segundos', javaLocalDateTime({ anio: 2026, mes: 12, dia: 1, hora: 0, minuto: 0 }), '2026-12-01T00:00');
igual('con segundos', javaLocalDateTime({ anio: 2026, mes: 11, dia: 3, hora: 10, minuto: 15, segundo: 30 }), '2026-11-03T10:15:30');
igual('milisegundos', javaLocalDateTime({ anio: 2026, mes: 11, dia: 20, hora: 21, minuto: 5, segundo: 7, nanos: 123_000_000 }), '2026-11-20T21:05:07.123');
igual('microsegundos', javaLocalDateTime({ anio: 2026, mes: 11, dia: 30, hora: 23, minuto: 59, segundo: 59, nanos: 1_000 }), '2026-11-30T23:59:59.000001');
igual('nanosegundos', javaLocalDateTime({ anio: 2026, mes: 1, dia: 2, hora: 3, minuto: 4, segundo: 0, nanos: 5 }), '2026-01-02T03:04:00.000000005');
igual('fracción sin segundos', javaLocalDateTime({ anio: 2026, mes: 1, dia: 2, hora: 3, minuto: 4, nanos: 500_000_000 }), '2026-01-02T03:04:00.500');

console.log('Hora de Asunción');
// 2026-12-01 02:30 UTC = 30/11 23:30 en Asunción (UTC-3): cae en noviembre.
igual('23:30 del último día del mes', javaLocalDateTime(aHoraAsuncion(new Date('2026-12-01T02:30:00.000Z'))), '2026-11-30T23:30');

console.log('Montos y textos');
igual('escala 0', montoPlano(165000, 0), '165000');
igual('escala 0 negativo', montoPlano('-5000', 0), '-5000');
igual('escala 2', montoPlano('1500.5', 2), '1500.50');
igual('interés HALF_UP escala 4', montoPlano('1.23456', 4, 'HALF_UP'), '1.2346');
lanza('escala 0 con decimales es error (UNNECESSARY)', () => montoPlano('100.5', 0));
igual('trim de Java no saca espacios Unicode', textoCanonico(' Ana\t'), ' Ana');
igual('NFC', textoCanonico('José'), 'José');

// G4 v2: el hash del lote se eliminó junto con el cierre por lote.

console.log('Hash de deuda entre empresas (vectores de Comercial)');
igual('SALDO_INICIAL en PYG, sin vencimiento, concepto con espacios', hashDeuda({
  uuid: '9d4a1e96-5172-4a0f-9e54-4a5b6c7d8e9f', tipo: 'SALDO_INICIAL', rucAcreedora: RA, rucDeudora: RE, monedaIso: 'PYG',
  monto: 10421000, fechaDocumento: '2026-12-08', concepto: ' Compras de bebidas  ',
}), '11d769f85068926c6b3bfe056319c14aa2faa21ccda6033e5278f79e2cfc469c');
igual('PRESTAMO en «usd» con decimales, cuotas e interés', hashDeuda({
  uuid: 'ae5b2fa7-6283-4b10-8f65-5b6c7d8e9fa0', tipo: 'PRESTAMO', rucAcreedora: RE, rucDeudora: RA, monedaIso: 'usd',
  monto: '1500.5', fechaDocumento: '2026-12-09', fechaVencimiento: '2027-03-31', cuotas: 3, interes: '1.23456', concepto: 'Préstamo',
}), '6f8c2782009a5c6ac744861a7d87d527d8af91da74dc0a1661da4df2be440510');

console.log('Hash de movimiento y de compensación (vectores de Comercial, convenios-f4 d9eeada9)');
igual('PAGO en PYG sin devuelve (deuda en mayúsculas)', hashMovimiento('11111111-1111-4111-8111-111111111111',
  'AAAAAAAA-0000-4000-8000-000000000001', 'PAGO', 1500000, null), '9d20ec08c2783f6980922d17ec37e36e0aebca96a0b2c8cf7114968db77b2f0d');
igual('DEVOLUCION en USD con devuelve', hashMovimiento('22222222-2222-4222-8222-222222222222',
  'bbbbbbbb-0000-4000-8000-000000000002', 'DEVOLUCION', '125.50', '33333333-3333-4333-8333-333333333333'), '49bed14a154fbb03bbbdb06d4170c07c66e45b5d3cf24421d0fecb703f4fcedd');
igual('DESEMBOLSO con monto ya escalado', hashMovimiento('55555555-5555-4555-8555-555555555555',
  'eeeeeeee-0000-4000-8000-000000000003', 'DESEMBOLSO', '2000000.00'), '7ccde2ecb53741452bdfa1384effb96fd6591c3c7c6c934eafaa698070030bd9');
let errMov = '';
try { hashMovimiento('1', '2', 'PAGO', '1.005'); } catch (e: any) { errMov = e.message; }
igual('movimiento con 3 decimales es error (UNNECESSARY)', /decimales/.test(errMov) ? 'error' : errMov, 'error');
igual('compensación de 2 ítems desordenados', hashCompensacion('44444444-4444-4444-8444-444444444444', RA, RE, 'PYG', 750000, [
  { deuda: 'dddddddd-0000-4000-8000-000000000002', monto: 750000 }, { deuda: 'CCCCCCCC-0000-4000-8000-000000000001', monto: 750000 },
]), '5ed2af329bdc6576b307ff48052c001fd6f397ecb95a27c3a1afa99514edbc8d');
igual('compensación en USD con HALF_UP en el borde', hashCompensacion('66666666-6666-4666-8666-666666666666', RE, RA, 'USD', '10.005', [
  { deuda: 'ffffffff-0000-4000-8000-000000000004', monto: '10.005' },
]), 'd00681b805f992613ecd257424f483fecf51f1c0ffb9993689cf783046b96832');

console.log('Red venta por venta: VentaRedHash (vectores de Comercial, VentaRedHashTest.vectoresDeReferencia)');
igual('periodoDe 02:59:59Z del 1/1 sigue en diciembre', periodoDe('2027-01-01T02:59:59Z'), '2026-12');
igual('fechaRed en -03:00', fechaRed('2027-01-01T02:59:59Z'), '2026-12-31T23:59:59-03:00');
igual('periodoDe 03:00Z ya es enero', periodoDe(new Date('2027-01-01T03:00:00Z')), '2027-01');
igual('fechaRed trunca a segundos', fechaRed('2026-12-01T13:00:00.999Z'), '2026-12-01T10:00:00-03:00');
const UV = '0b6f3c1e-8a2d-4d4f-9c51-3f2a7d9e1b10';
const ventaV1: VentaRedHashDatos = {
  uuid: UV, version: 1, rucVendedora: RA, rucEmpleadora: RE, idRemoto: '210', tipoDoc: 'CI', documento: '1234567',
  nombre: ' Juan Pérez ', ventaIdOrigen: '13-998', comprobante: '998', sucursalId: 13, fecha: '2026-12-31T23:59:59-03:00',
  periodo: '2026-12', fueraTermino: false, monedaIso: 'PYG', monto: '150000',
};
igual('v1: venta con sucursal y nombre con espacios', hashVentaRed(ventaV1), '476ff11223667cb0461988dafc514c44a3ab82e86d2c0a032fac272c70f41faf');
igual('v1 igual con uuid en mayúsculas, «pyg», nombre sin espacios y fecha en UTC', hashVentaRed({
  ...ventaV1, uuid: UV.toUpperCase(), nombre: 'Juan Pérez', fecha: '2027-01-01T02:59:59Z', monedaIso: 'pyg', monto: 150000,
}), '476ff11223667cb0461988dafc514c44a3ab82e86d2c0a032fac272c70f41faf');
igual('v2: versión 3, sin sucursal, fuera de término', hashVentaRed({
  uuid: UV, version: 3, rucVendedora: RA, rucEmpleadora: RE, idRemoto: '210', tipoDoc: 'CI', documento: '1234567',
  nombre: 'Juan Pérez', ventaIdOrigen: '13-998', comprobante: '998', sucursalId: null, fecha: '2027-01-02T10:00:00-03:00',
  periodo: '2027-01', fueraTermino: true, monedaIso: 'PYG', monto: '85000',
}), '914bc7fdf5ab4b4f20fda36be646fff5e10400ac893139352008fde7017a13f2');
lanza('venta con decimales es error (UNNECESSARY)', () => hashVentaRed({ ...ventaV1, monto: '150000.5' }));
const cierreC1: CierreRedHashDatos = {
  uuid: '5e5e5e5e-0000-4000-8000-000000000005', version: 1, rucVendedora: RA, rucEmpleadora: RE, periodo: '2026-12',
  total: '180000',
  ventas: [
    { ventaUuid: UV, version: 1, estado: 'VIGENTE', monto: '150000' },
    { ventaUuid: '1d2c3b4a-0000-4000-8000-000000000001', version: 2, estado: 'NO_DESCONTAR', monto: '50000' },
  ],
  ajustes: [{ ajusteUuid: '9f9f9f9f-0000-4000-8000-000000000009', ventaUuid: UV, monto: '-20000' }],
};
igual('c1: cierre con 2 ventas y 1 ajuste', hashCierreRed(cierreC1), '3aff0a044a00951dacf66a13873022eea47a05dc6b822d4b252816c31dbb985f');
igual('c1 no depende del orden de las ventas', hashCierreRed({ ...cierreC1, ventas: [...cierreC1.ventas].reverse() }),
  '3aff0a044a00951dacf66a13873022eea47a05dc6b822d4b252816c31dbb985f');
igual('c2: cierre con saldo anterior -30000', hashCierreRed({
  ...cierreC1, total: '150000', cierreAnteriorUuid: '4d4d4d4d-0000-4000-8000-000000000004', saldoAnterior: '-30000',
}), 'bed48d64df8be6fbc1e9c14495ca58d5bfa5917f3712ccb573e8ccae402f7c24');
igual('saldo 0 sin uuid anterior da lo mismo que c1', hashCierreRed({ ...cierreC1, cierreAnteriorUuid: null, saldoAnterior: 0 }),
  '3aff0a044a00951dacf66a13873022eea47a05dc6b822d4b252816c31dbb985f');

console.log(`\n${total - fallas}/${total} ok`);
process.exit(fallas ? 1 : 0);
