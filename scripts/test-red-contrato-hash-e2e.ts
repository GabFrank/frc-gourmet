/**
 * Red de convenios (#381): el hash v1 de Gourmet tiene que dar lo mismo que el de FRC Comercial (Java).
 * Los vectores se generaron con la lógica de `LoteHash.calcular` y `DeudaHash.calcular` de Comercial
 * (rama convenios-f4, 09/12/2026) con RUC de prueba. Si Comercial cambia su hash, esto se rompe.
 */
import {
  hashDeuda, hashMovimiento, hashCompensacion, hashLote, javaLocalDateTime, montoPlano, textoCanonico, aHoraAsuncion, LoteHash,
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

console.log('Hash de lote (vectores de Comercial)');
const loteA: LoteHash = {
  uuid: '5f0c7a52-1d3e-4c6b-9a10-0c1e2f3a4b5c', version: 1, rucAcreedora: RA, rucEmpleadora: RE,
  tipo: 'MENSUAL', periodo: '2026-11', inicio: '2026-11-01T00:00', corte: '2026-12-01T00:00', monedaIso: 'PYG', total: 165000,
  items: [
    // a propósito desordenados: el hash ordena por itemUuid
    { itemUuid: 'b2c1e0a0-0000-4000-8000-000000000002', tipo: 'CONSUMO', idRemoto: '210', documento: '6228961', nombre: 'Ana  Pérez ',
      ventaCreditoId: 51, sucursalId: 1, cuotaId: 701, cuotaSucursalId: 1, fechaVenta: '2026-11-03T10:00', monto: 45000 },
    { itemUuid: 'a1b0d0f0-0000-4000-8000-000000000001', tipo: 'CONSUMO', idRemoto: '210', documento: '6228961', nombre: 'Ana Pérez',
      ventaCreditoId: 50, sucursalId: 1, cuotaId: 700, cuotaSucursalId: 1, fechaVenta: '2026-11-03T10:15:30', monto: 120000 },
  ],
};
igual('A: segundos en :00, espacios en el nombre', hashLote(loteA), '5278d13238ab16eef4cb3a876407f40c7726f05141bc1bcea47bbf93ac2dbd6e');
igual('B: fracción, nulos, AJUSTE, «pyg»', hashLote({
  uuid: '6a1d8b63-2e4f-4d7c-8b21-1d2f3a4b5c6d', version: 2, rucAcreedora: RB, rucEmpleadora: RE,
  tipo: 'MENSUAL', periodo: '2026-11', inicio: '2026-11-15T00:00', corte: '2026-11-26T00:00', monedaIso: 'pyg', total: 75000,
  items: [
    { itemUuid: 'c3000000-0000-4000-8000-000000000003', tipo: 'CONSUMO', idRemoto: '15', documento: '4567890', nombre: 'José Gómez',
      ventaCreditoId: 900, sucursalId: null, cuotaId: 9001, cuotaSucursalId: null, fechaVenta: '2026-11-20T21:05:07.123', monto: 80000 },
    { itemUuid: 'c3000000-0000-4000-8000-000000000004', tipo: 'AJUSTE', idRemoto: null, documento: '4567890', nombre: 'José Gómez',
      fechaVenta: null, monto: -5000, ajusteDe: 'c3000000-0000-4000-8000-000000000003' },
  ],
}), '7512e797165dad4730db23623878d04f7d8b2d6e7e1d98d17aebe0d46f932fee');
igual('C: lote sin ítems', hashLote({
  uuid: '7b2e9c74-3f50-4e8d-9c32-2e3f4a5b6c7d', version: 1, rucAcreedora: RA, rucEmpleadora: RE,
  tipo: 'MENSUAL', periodo: '2026-12', inicio: '2026-12-01T00:00', corte: '2027-01-01T00:00', monedaIso: 'PYG', total: 0, items: [],
}), '629453960b23ae1ce4905c59b645bbce367679e2452cf66cad6ef00103f3db5d');
igual('D: nombre NFD con tab, microsegundos, EGRESO', hashLote({
  uuid: '8c3f0d85-4061-4f9e-8d43-3f4a5b6c7d8e', version: 3, rucAcreedora: RA, rucEmpleadora: RE,
  tipo: 'EGRESO', periodo: '2026-11', inicio: '2026-11-01T00:00', corte: '2026-12-01T00:00', monedaIso: 'PYG', total: 1000,
  items: [
    { itemUuid: 'd4000000-0000-4000-8000-000000000005', tipo: 'CONSUMO', idRemoto: '7', documento: '1234567', nombre: 'José Pérez\t',
      ventaCreditoId: 1, sucursalId: null, cuotaId: 2, cuotaSucursalId: null,
      fechaVenta: javaLocalDateTime({ anio: 2026, mes: 11, dia: 30, hora: 23, minuto: 59, segundo: 59, nanos: 1_000 }), monto: 1000 },
  ],
}), 'e99f8ded22db3821222e19b2f885467384dc616e407c0f942e454d895d599815');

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

console.log(`\n${total - fallas}/${total} ok`);
process.exit(fallas ? 1 : 0);
