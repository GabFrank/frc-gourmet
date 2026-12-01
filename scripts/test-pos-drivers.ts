/**
 * Drivers de POS integrado contra el simulador (sin red real, sin base).
 * Uso: npm run test:pos-drivers
 */
import { crearSimuladorPos, SimuladorPos } from './pos-simulador';
import { driverFeitianDinelco, DIALECTO_FEITIAN_DINELCO } from '../electron/services/pos-integrado/drivers/dialectos/feitian-dinelco';
import { driverBancardCajaPosA2 } from '../electron/services/pos-integrado/drivers/dialectos/bancard-cajapos-a2';
import { ctxDriverReal } from '../electron/services/pos-integrado/http';
import { listarDrivers, driverPorId } from '../electron/services/pos-integrado/drivers';
import { motivoHostInvalido, resolverHostPos } from '../electron/services/pos-integrado/validar-host';
import { DestinoPos, DriverPos, IntentoVista } from '../electron/services/pos-integrado/tipos';
import { normalizarParametros } from '../src/app/shared/utils/pos-operaciones.util';
import { aEntero, crearDriverRestDosPasos } from '../electron/services/pos-integrado/drivers/rest-dos-pasos.driver';

/**
 * El mismo dialecto Feitian pero con un POS que sólo LEE en el paso 1 (autoriza en el 2): prueba la
 * interpretación genérica del driver REST, que es la que usará un POS nuevo sin `paso1PuedeCobrar`.
 */
const driverGenerico = crearDriverRestDosPasos({
  ...DIALECTO_FEITIAN_DINELCO, id: 'GENERICO_TEST',
  rutas: Object.fromEntries(Object.entries(DIALECTO_FEITIAN_DINELCO.rutas).map(([k, v]) => [k, { ...v, paso1PuedeCobrar: false }])),
});
import { recortarTitular } from '../electron/services/pos-integrado/cobro-pos.service';

let pass = 0, fail = 0;
function ok(c: boolean, msg: string, extra?: any) {
  if (c) { pass++; console.log('  ✓', msg); } else { fail++; console.log('  ✗', msg, extra !== undefined ? JSON.stringify(extra) : ''); }
}

const ctx = { ...ctxDriverReal, dormir: (ms: number) => new Promise<void>((r) => setTimeout(r, Math.min(ms, 50))) };
const destino = (s: SimuladorPos, extra: Record<string, any> = {}): DestinoPos =>
  ({ host: '127.0.0.1', puerto: s.puerto, config: { timeoutTarjetaMs: 700, timeoutQrMs: 700, timeoutOtrosMs: 700, timeoutConexionMs: 500, reintentoOcupadoMs: 400, ...extra } });

let fact = 1796000000000;
async function cobroTarjeta(drv: DriverPos, sim: SimuladorPos, monto = 150000, op = 'TARJETA_CONTADO', parametros?: any) {
  const facturaNro = String(++fact);
  const r1 = await drv.iniciar(destino(sim), { operacion: op, facturaNro, monto, parametros }, ctx);
  if (r1.tipo !== 'REQUIERE_PASO2') return { r1, r2: null as any, vista: null as any };
  const vista: IntentoVista = { operacion: op, facturaNro, monto, bin: r1.bin, nsu: r1.nsu, cuerpoPaso1: r1.cuerpoEnviado };
  const r2 = await drv.continuar!(destino(sim), vista, ctx);
  vista.cuerpoPaso2 = r2.cuerpoEnviado;
  return { r1, r2, vista };
}

async function main() {
  process.env['FRC_POS_PERMITIR_LOOPBACK'] = '1';

  console.log('Registro y catálogo');
  const lista = listarDrivers();
  ok(lista.length >= 2 && !!driverPorId('FEITIAN_DINELCO_V1') && !!driverPorId('BANCARD_CAJAPOS_A2_V1'), 'dos drivers registrados');
  ok(driverPorId('NO_EXISTE') === undefined && driverPorId(null) === undefined, 'id desconocido → undefined');
  const feiInfo = lista.find((d) => d.id === 'FEITIAN_DINELCO_V1')!;
  ok(!feiInfo.operacionesCobro.includes('ADELANTO') && feiInfo.capacidades.includes('ADELANTO'), 'ADELANTO es capacidad pero no cobro');
  ok(feiInfo.operacionesCobro.includes('BILLETERA_PERSONAL') && feiInfo.operacionesCobro.includes('QR_DEBITO_SIP'), 'Feitian ofrece billeteras y QR SIP');
  ok(!driverFeitianDinelco.capacidades.has('ANULACION') && driverBancardCajaPosA2.capacidades.has('ANULACION'), 'anulación por API sólo Bancard');
  ok(driverFeitianDinelco.topeMonto('TARJETA_CONTADO') === 999999999999 && driverFeitianDinelco.topeMonto('BILLETERA_PERSONAL') === 999999999, 'tope Feitian 12 dígitos, billeteras 9');
  ok(driverBancardCajaPosA2.topeMonto('TARJETA_CONTADO') === 999999999 && driverBancardCajaPosA2.topeMonto('SPI') === 0, 'tope Bancard 9 dígitos; operación no soportada = 0');
  ok(normalizarParametros('TARJETA_CUOTAS', { cuotas: '1' }).error !== null, 'cuotas = 1 rechazado');
  ok(normalizarParametros('TARJETA_CUOTAS', { cuotas: '3', otra: 'x' }).parametros['cuotas'] === 3
    && normalizarParametros('TARJETA_CUOTAS', { cuotas: '3', otra: 'x' }).parametros['otra'] === undefined, 'cuotas normalizadas, claves ajenas descartadas');
  ok(normalizarParametros('BILLETERA_PERSONAL', {}).error !== null, 'billetera sin celular rechazada');
  ok(normalizarParametros('QR_PIX', {}).error === null, 'PIX sin CPF permitido');

  console.log('Lectura de montos y datos del titular');
  ok(aEntero('50000.00') === 50000 && aEntero('150.000') === 150000 && aEntero('1.500.000') === 1500000 && aEntero(75000) === 75000 && aEntero('1000,5') === 1001,
    'montos: decimales y separador de miles', [aEntero('50000.00'), aEntero('150.000'), aEntero('1.500.000'), aEntero('1000,5')]);
  const red = recortarTitular(JSON.stringify({ a: { cardHolderName: 'JUAN PEREZ' }, nombreCliente: 'Ramos/Luis', lista: [{ titular: 'MARIA' }], monto: 1 }))!;
  ok(!/JUAN PEREZ|Ramos\/Luis|MARIA/.test(red) && /"monto":1/.test(red), 'titular recortado en cualquier clave y profundidad', red);
  ok(!/Ramos/.test(recortarTitular('{"nombreCliente": "Ramos/Luis", roto')!), 'titular recortado aunque el JSON esté roto');

  console.log('Validación de host (SSRF)');
  ok(motivoHostInvalido('192.168.0.50', false) === null, 'IP privada ok');
  ok(motivoHostInvalido('10.1.2.3', false) === null && motivoHostInvalido('172.20.0.9', false) === null, '10/8 y 172.16/12 ok');
  ok(motivoHostInvalido('127.0.0.1', false) !== null, 'loopback rechazado sin el flag');
  ok(motivoHostInvalido('127.0.0.1', true) === null, 'loopback permitido con el flag (simulador)');
  ok(motivoHostInvalido('169.254.169.254', true) !== null, 'metadatos (link-local) rechazados siempre');
  ok(motivoHostInvalido('8.8.8.8', true) !== null, 'IP pública rechazada');
  ok(motivoHostInvalido('http://192.168.0.5', true) !== null && motivoHostInvalido('192.168.0.5:9000', true) !== null && motivoHostInvalido('a@192.168.0.5', true) !== null, 'esquema/puerto/usuario rechazados');
  ok(motivoHostInvalido('pos-caja1', true) === null, 'hostname simple ok (se revalida al resolver)');
  ok('error' in (await resolverHostPos('localhost', false)), 'localhost sin flag rechazado');

  // ── Feitian
  const sf = await crearSimuladorPos({ dialecto: 'feitian' });
  try {
    console.log('Feitian · eco');
    ok((await driverFeitianDinelco.eco(destino(sf), ctx)).tipo === 'APROBADO', 'eco OK');
    const muerto = await driverFeitianDinelco.eco({ host: '127.0.0.1', puerto: 1, config: { timeoutConexionMs: 500 } }, ctx);
    ok(muerto.tipo === 'ERROR_ANTES_DE_ENVIAR', 'eco a puerto cerrado → ERROR_ANTES_DE_ENVIAR', muerto.tipo);

    console.log('Feitian · contado aprobado');
    let { r1, r2 } = await cobroTarjeta(driverFeitianDinelco, sf);
    ok(r1.tipo === 'REQUIERE_PASO2' && r1.bin === '00445653', 'paso 1 → bin con ceros a la izquierda como string', r1);
    const llamadaPaso2 = sf.llamadas.filter((l) => l.ruta === '/pos/descuento').pop();
    ok(typeof llamadaPaso2?.cuerpo?.bin === 'string' && typeof llamadaPaso2?.cuerpo?.nsu === 'string', 'paso 2 manda bin y nsu como string');
    ok(llamadaPaso2?.cuerpo?.monto === 150000, 'paso 2 con el mismo monto del paso 1');
    ok(r2.tipo === 'APROBADO', 'aprobado', r2.tipo);
    ok(!!r2.aprobacion?.codigoAutorizacion && !!r2.aprobacion?.numeroReferencia && r2.aprobacion?.panEnmascarado === '445653*******1005', 'datos de aprobación leídos');
    ok(r2.aprobacion?.marca === 'VISA' && r2.aprobacion?.medio === 'CREDITO', 'marca VISA, medio CREDITO (VS)', r2.aprobacion);
    ok(r2.aprobacion?.nombreCliente === 'P.', 'nombre del titular sólo con la inicial', r2.aprobacion?.nombreCliente);
    ok((r2.revisar ?? []).length === 0, 'sin motivos de revisión');
    const paso1 = sf.llamadas.find((l) => l.ruta === '/pos/venta/contado');
    ok(typeof paso1?.cuerpo?.facturaNro === 'number' && String(paso1?.cuerpo?.facturaNro).length === 13, 'facturaNro numérico de 13 dígitos');

    console.log('Feitian · cuotas');
    ({ r2 } = await cobroTarjeta(driverFeitianDinelco, sf, 300000, 'TARJETA_CUOTAS', { cuotas: 3 }));
    ok(r2?.tipo === 'APROBADO' && r2.aprobacion?.cuotas === 3, 'cuotas aprobadas e informadas', r2?.aprobacion);
    ok(sf.llamadas.some((l) => l.ruta === '/pos/venta/cuotas' && l.cuerpo.cuotas === 3), 'paso 1 de cuotas a su ruta con cuotas');
    sf.proximos.paso2.push('cuotaMayuscula');
    ({ r2 } = await cobroTarjeta(driverFeitianDinelco, sf, 300000, 'TARJETA_CUOTAS', { cuotas: 4 }));
    ok(r2?.aprobacion?.cuotas === 4, '`Cuota` con mayúscula también se lee', r2?.aprobacion);

    console.log('Genérico (paso 1 sólo lee) · paso 1 que falla (nunca cobra)');
    for (const [c, esperado] of [['rechazar', 'RECHAZADO'], ['rechazar400', 'RECHAZADO'], ['ocupado', 'OCUPADO'], ['colgar', 'SIN_COBRO'], ['cortar', 'SIN_COBRO'], ['sinNada', 'SIN_COBRO']] as const) {
      sf.proximos.paso1.push(c);
      ({ r1 } = await cobroTarjeta(driverGenerico, sf));
      ok(r1.tipo === esperado, `paso 1 ${c} → ${esperado}`, r1.tipo);
    }

    console.log('Genérico · paso 2');
    for (const [c, esperado] of [
      ['rechazar', 'RECHAZADO'], ['rechazar200', 'RECHAZADO'], ['colgar', 'SIN_RESPUESTA'], ['cortar', 'SIN_RESPUESTA'],
      ['jsonRoto', 'SIN_RESPUESTA'], ['error500', 'SIN_RESPUESTA'], ['sinNada', 'SIN_RESPUESTA'], ['sinRed', 'SIN_RESPUESTA'],
    ] as const) {
      sf.proximos.paso2.push(c);
      ({ r2 } = await cobroTarjeta(driverGenerico, sf));
      ok(r2?.tipo === esperado, `paso 2 ${c} → ${esperado}`, r2?.tipo);
    }

    // F20 real (lab 2026-12-01): aprueba al contestar el paso 1. Nada después de mandarlo se da por «no cobró»
    // salvo un rechazo explícito 4xx.
    console.log('Feitian (F20: el paso 1 puede cobrar) · paso 1');
    ok(driverFeitianDinelco.paso1PuedeCobrar?.('TARJETA_CONTADO') === true && driverFeitianDinelco.paso1PuedeCobrar?.('QR') === false,
      'paso1PuedeCobrar por operación: tarjeta sí, QR (un paso) no');
    for (const [c, esperado] of [
      ['rechazar', 'SIN_RESPUESTA'], ['rechazar400', 'RECHAZADO'], ['ocupado', 'OCUPADO'], ['colgar', 'SIN_RESPUESTA'], ['cortar', 'SIN_RESPUESTA'], ['sinNada', 'SIN_RESPUESTA'],
    ] as const) {
      sf.proximos.paso1.push(c);
      ({ r1 } = await cobroTarjeta(driverFeitianDinelco, sf));
      ok(r1.tipo === esperado, `paso 1 ${c} → ${esperado}`, r1.tipo);
    }
    sf.proximos.paso1.push('rechazar');
    ({ r1 } = await cobroTarjeta(driverFeitianDinelco, sf));
    ok(/RECHAZADA, VUELVA A INTENTAR/.test(r1.mensaje ?? '') && /puede haber cobrado/.test(r1.mensaje ?? ''), 'paso 1 con 500: conserva el mensaje del POS y avisa que pudo cobrar', r1.mensaje);

    console.log('Feitian (F20) · paso 2: nunca rechazo, el paso 1 ya pudo cobrar');
    for (const [c, esperado] of [
      ['rechazar', 'SIN_RESPUESTA'], ['rechazar200', 'SIN_RESPUESTA'], ['noAprobada', 'SIN_RESPUESTA'], ['sinRed', 'SIN_RESPUESTA'], ['colgar', 'SIN_RESPUESTA'],
    ] as const) {
      sf.proximos.paso2.push(c as any);
      ({ r2 } = await cobroTarjeta(driverFeitianDinelco, sf));
      ok(r2?.tipo === esperado, `paso 2 ${c} → ${esperado}`, r2?.tipo);
    }
    sf.proximos.paso2.push('rechazar200');
    ({ r2 } = await cobroTarjeta(driverFeitianDinelco, sf));
    ok(/FONDOS INSUFICIENTES/.test(r2?.mensaje ?? ''), '  …mostrando lo que dijo el POS', r2?.mensaje);
    // La WiFi se corta entre el paso 1 y el 2: el paso 2 ni conecta, pero el F20 ya cobró al leer la tarjeta.
    {
      const facturaNro = String(++fact);
      const r1c = await driverFeitianDinelco.iniciar(destino(sf), { operacion: 'TARJETA_CONTADO', facturaNro, monto: 15000 }, ctx);
      const sinRed = { ...ctx, http: async () => ({ fase: 'conexion' as const, ms: 1, error: 'ECONNREFUSED' }) } as any;
      const r2c = await driverFeitianDinelco.continuar!(destino(sf), { operacion: 'TARJETA_CONTADO', facturaNro, monto: 15000, bin: r1c.bin, nsu: r1c.nsu }, sinRed);
      ok(r2c.tipo === 'SIN_RESPUESTA', 'F20: paso 2 sin conexión después de leer la tarjeta → SIN_RESPUESTA (no ERROR, que libera el POS)', r2c.tipo);
      const r2g = await driverGenerico.continuar!(destino(sf), { operacion: 'TARJETA_CONTADO', facturaNro, monto: 15000, bin: r1c.bin, nsu: r1c.nsu }, sinRed);
      ok(r2g.tipo === 'ERROR_ANTES_DE_ENVIAR', 'genérico (autoriza en el paso 2): paso 2 sin conexión → no llegó, no cobró', r2g.tipo);
    }
    sf.proximos.paso2.push('rechazar200');
    ({ r2 } = await cobroTarjeta(driverGenerico, sf));
    ok(r2?.mensaje === 'FONDOS INSUFICIENTES', 'rechazo 200 muestra mensajeDisplay', r2?.mensaje);
    sf.proximos.paso2.push('sinCampos');
    ({ r2 } = await cobroTarjeta(driverGenerico, sf));
    ok(r2?.tipo === 'APROBADO' && (r2.revisar ?? []).some((m: string) => /AUTORIZACI/.test(m)), 'APROBADA sin código de autorización → aprobado + revisar', r2);
    sf.proximos.paso2.push('montoDistinto');
    ({ r2 } = await cobroTarjeta(driverGenerico, sf));
    ok(r2?.tipo === 'APROBADO' && (r2.revisar ?? []).some((m: string) => /MONTO/.test(m)), 'monto aprobado distinto → revisar', r2?.revisar);
    for (const [c, esperado, nombre] of [
      ['noAprobada', 'RECHAZADO', '«TRANSACCION NO APROBADA» sin código → rechazo (no aprobado por contener APROBAD)'],
      ['noAprobadaConCodigo', 'SIN_RESPUESTA', '«NO APROBADA» con código de autorización → contradictorio: SIN_RESPUESTA'],
      ['procesandoConCodigo', 'APROBADO', 'mensaje que no confirma pero con código → aprobado a revisar'],
      ['procesandoSinCodigo', 'SIN_RESPUESTA', 'mensaje que no confirma y sin código → SIN_RESPUESTA (nunca rechazo: liberaría el POS)'],
    ] as const) {
      sf.proximos.paso2.push(c as any);
      ({ r2 } = await cobroTarjeta(driverGenerico, sf));
      ok(r2?.tipo === esperado, nombre, r2?.tipo);
      if (c === 'procesandoConCodigo') ok((r2?.revisar ?? []).some((m: string) => /NO CONFIRMA/.test(m)), '  …con el motivo de revisión', r2?.revisar);
    }
    sf.proximos.paso2.push('ocupado', 'ocupado');
    ({ r2 } = await cobroTarjeta(driverGenerico, sf));
    ok(r2?.tipo === 'APROBADO' && r2.intercambios.length === 3, 'ocupado transitorio en el paso 2 → reintenta y aprueba', { t: r2?.tipo, n: r2?.intercambios?.length });
    sf.proximos.paso2.push(...Array(40).fill('ocupado'));
    ({ r2 } = await cobroTarjeta(driverGenerico, sf));
    ok(r2?.tipo === 'SIN_RESPUESTA', 'ocupado persistente en el paso 2 → SIN_RESPUESTA (conservador)', r2?.tipo);
    sf.proximos.paso2.length = 0;

    console.log('Feitian · recuperación reenviando el mismo body');
    sf.proximos.paso2.push('colgar');
    const rec = await cobroTarjeta(driverFeitianDinelco, sf, 77000);
    ok(rec.r2.tipo === 'SIN_RESPUESTA', 'paso 2 colgado → SIN_RESPUESTA');
    const cons = await driverFeitianDinelco.consultar!(destino(sf), rec.vista, ctx);
    ok(cons.tipo === 'APROBADO' && cons.aprobacion?.monto === 77000, 'consultar reenvía el paso 2 y recupera el aprobado', cons.tipo);
    ok(sf.llamadas.filter((l) => l.ruta === '/pos/descuento').slice(-1)[0]?.cuerpo?.nsu === rec.vista.nsu, 'reenvía el body idéntico');
    // Intento interrumpido entre el paso 1 y el 2: tiene bin/nsu pero no el cuerpo guardado.
    sf.proximos.paso2.push('colgar');
    const rec2 = await cobroTarjeta(driverFeitianDinelco, sf, 88000);
    const cons2 = await driverFeitianDinelco.consultar!(destino(sf), { ...rec2.vista, cuerpoPaso2: null }, ctx);
    ok(cons2.tipo === 'APROBADO' && cons2.aprobacion?.monto === 88000, 'consultar sin cuerpo guardado lo arma con bin/nsu/monto', cons2.tipo);
    // El F20 ya pudo cobrar en el paso 1: un rechazo al reenviar no cierra el intento.
    sf.proximos.paso2.push('error500');
    const rec3 = await cobroTarjeta(driverFeitianDinelco, sf, 99000);
    sf.proximos.paso2.push('rechazar');
    const cons3 = await driverFeitianDinelco.consultar!(destino(sf), rec3.vista, ctx);
    ok(cons3.tipo === 'SIN_RESPUESTA', 'consultar: un rechazo del F20 al reenviar el paso 2 queda SIN_RESPUESTA (no cierra un cobro posible)', cons3.tipo);

    console.log('Feitian · operaciones de un paso');
    const qr = await driverFeitianDinelco.iniciar(destino(sf), { operacion: 'QR_DEBITO_SIP', facturaNro: String(++fact), monto: 50000 }, ctx);
    ok(qr.tipo === 'APROBADO' && qr.aprobacion?.panEnmascarado === '202000******0000', 'QR SIP aprobado, lee `card`', qr.aprobacion);
    ok(qr.aprobacion?.nombreTarjeta === 'QR DEBITO CONTINENTAL', 'nombreTarjeta con trim');
    ok(sf.llamadas.some((l) => l.ruta === '/pos/venta/qr-sip'), 'QR SIP a /pos/venta/qr-sip');
    const bil = await driverFeitianDinelco.iniciar(destino(sf), { operacion: 'BILLETERA_PERSONAL', facturaNro: String(++fact), monto: 20000, parametros: { celular: '0981123456' } }, ctx);
    ok(bil.tipo === 'APROBADO' && sf.llamadas.some((l) => l.ruta === '/pos/billetera/personal' && l.cuerpo.celular === '0981123456'), 'billetera manda el celular');
    const pix = await driverFeitianDinelco.iniciar(destino(sf), { operacion: 'QR_PIX', facturaNro: String(++fact), monto: 20000, parametros: { pixCpf: '123.456.789-00' } }, ctx);
    ok(pix.tipo === 'APROBADO' && sf.llamadas.some((l) => l.ruta === '/pos/venta/qr-pix' && l.cuerpo.pixCpf === '123.456.789-00'), 'PIX manda pixCpf');
    sf.proximos.unPaso.push('colgar');
    const qrc = await driverFeitianDinelco.iniciar(destino(sf), { operacion: 'QR', facturaNro: String(++fact), monto: 33000 }, ctx);
    ok(qrc.tipo === 'SIN_RESPUESTA', 'QR colgado → SIN_RESPUESTA (un paso: pudo cobrar)', qrc.tipo);
    const antesQr = sf.llamadas.length;
    const qrRec = await driverFeitianDinelco.consultar!(destino(sf), { operacion: 'QR', facturaNro: String(fact), monto: 33000, cuerpoPaso1: qrc.cuerpoEnviado }, ctx);
    ok(qrRec.tipo === 'NO_ENCONTRADO' && sf.llamadas.length === antesQr, 'consultar un QR NO lo reenvía (sería un cobro nuevo): pide verificar en el POS', qrRec.tipo);
    const noSop = await driverBancardCajaPosA2.iniciar(destino(sf), { operacion: 'SPI', facturaNro: '1', monto: 1 }, ctx);
    ok(noSop.tipo === 'RECHAZADO' && noSop.intercambios.length === 0, 'operación no soportada → rechazo sin tocar la red');
  } finally {
    await sf.cerrar();
  }

  // ── Bancard
  const sb = await crearSimuladorPos({ dialecto: 'bancard' });
  try {
    console.log('Bancard · contado');
    const { r1, r2, vista } = await cobroTarjeta(driverBancardCajaPosA2, sb, 1000);
    ok(r1.tipo === 'REQUIERE_PASO2' && r1.bin?.length === 10, 'paso 1 bin de 10');
    ok(sb.llamadas.some((l) => l.ruta === '/pos/venta-ux'), 'paso 1 a /pos/venta-ux');
    ok(r2.tipo === 'APROBADO' && !!r2.aprobacion?.numeroReferencia, 'aprobado con nroBoleta como referencia', r2.aprobacion);
    sb.proximos.paso2.push('rechazar');
    const rch = await cobroTarjeta(driverBancardCajaPosA2, sb, 1000);
    ok(rch.r2.tipo === 'RECHAZADO' && rch.r2.mensaje === 'TRANSACCION INVALIDA', 'rechazo 400 con message (lab)', rch.r2.mensaje);

    console.log('Bancard · consulta y anulación');
    const anu = await driverBancardCajaPosA2.anular!(destino(sb), { ...vista, numeroReferencia: r2.aprobacion.numeroReferencia }, ctx);
    ok(anu.tipo === 'APROBADO', 'anulación por boleta', anu.tipo);
    const anu2 = await driverBancardCajaPosA2.anular!(destino(sb), { ...vista, numeroReferencia: r2.aprobacion.numeroReferencia }, ctx);
    ok(anu2.tipo === 'RECHAZADO', 'anular dos veces → rechazo');
    const sinRef = await driverBancardCajaPosA2.anular!(destino(sb), { ...vista, numeroReferencia: null }, ctx);
    ok(sinRef.tipo === 'RECHAZADO' && sinRef.intercambios.length === 0, 'anular sin boleta no toca la red');
    const nada = await driverBancardCajaPosA2.consultar!(destino(sb), { ...vista, monto: 5555 }, ctx);
    ok(nada.tipo === 'NO_ENCONTRADO', 'consulta sin coincidencias → NO_ENCONTRADO', nada.tipo);
    sb.proximos.paso2.push('colgar');
    const col = await cobroTarjeta(driverBancardCajaPosA2, sb, 4321);
    ok(col.r2.tipo === 'SIN_RESPUESTA', 'paso 2 colgado → SIN_RESPUESTA');
    const enc = await driverBancardCajaPosA2.consultar!(destino(sb), col.vista, ctx);
    ok(enc.tipo === 'APROBADO' && enc.requiereConfirmacion === true && (enc.revisar ?? []).length > 0, 'consulta encuentra por monto → aprobado a confirmar', enc);
    ok(!sb.llamadas.slice(-1)[0] || sb.llamadas.slice(-1)[0].ruta === '/pos/consulta-anulacion', 'Bancard consulta con guion, no reenvía el paso 2');
  } finally {
    await sb.cerrar();
  }

  console.log(`\n${pass} ok, ${fail} fallas`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
