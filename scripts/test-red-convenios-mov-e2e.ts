/**
 * Red de convenios, G2b movimientos de plata (#381): dos instalaciones de Gourmet hablando por el receptor real con
 * el protocolo MOV_* de `DeudaMovimientoService` de FRC Comercial. RED_PG_B=<base>: la instalación B en Postgres.
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import Fastify, { FastifyInstance } from 'fastify';
import { DataSource } from 'typeorm';

import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerRedRoutes } from '../electron/server/red-routes';
import { emitirClaveEntrante, procesarBandeja, Transporte } from '../electron/services/red/red-convenios.service';
import {
  aplicarDeuda, confirmarDeuda, pedirAnulacionDeuda, payloadDeuda, proponerDeuda, rechazarDeuda, resolverDescuadreDeuda, saldoDeudas,
} from '../electron/services/red/red-deuda.service';
import { hashDeuda } from '../electron/services/red/contrato-hash';
import { RedEmpresaPar, RedEnvio } from '../src/app/database/entities/red/red-convenios.entity';
import { RedDeuda, RedDeudaEstado as E } from '../src/app/database/entities/red/red-deuda.entity';
import { Empresa } from '../src/app/database/entities/sistema/empresa.entity';
import { Persona } from '../src/app/database/entities/personas/persona.entity';
import { Cliente } from '../src/app/database/entities/personas/cliente.entity';
import { Proveedor } from '../src/app/database/entities/compras/proveedor.entity';
import { CuentaPorCobrar } from '../src/app/database/entities/financiero/cuenta-por-cobrar.entity';
import { CuentaPorPagar } from '../src/app/database/entities/financiero/cuenta-por-pagar.entity';
import { MovimientoCliente } from '../src/app/database/entities/financiero/movimiento-cliente.entity';
import { Usuario } from '../src/app/database/entities/personas/usuario.entity';
import { hashPassword } from '../electron/utils/password.utils';
import { clearPermissionCache } from '../electron/utils/auth.utils';
import { seedPermissions } from '../electron/handlers/permissions.handler';
import { seedSystemData } from '../electron/utils/seed-system';
import { handlerRegistry } from '../electron/utils/handler-registry';
import { registerRedConveniosHandlers } from '../electron/handlers/red-convenios.handler';
import { aplicarEstadoPagoCuota } from '../electron/handlers/cuentas-por-pagar.handler';
import { getCuotasCobrablesCliente } from '../electron/handlers/convenios.handler';
import { asegurarNoEsDeudaDeRed, MENSAJE_DEUDA_RED } from '../electron/services/red/red-deuda-guard';
import { CuentaPorPagarCuota } from '../src/app/database/entities/financiero/cuenta-por-pagar-cuota.entity';
import { RedDeudaMovimiento, RedMovEstado } from '../src/app/database/entities/red/red-deuda-movimiento.entity';
import { MonedaCambio } from '../src/app/database/entities/financiero/moneda-cambio.entity';
import { aplicarPagoCpoCuota } from '../electron/handlers/cuentas-por-pagar.handler';
import { hashMovimiento } from '../electron/services/red/contrato-hash';
import {
  conciliarMov, pedirAnulacionMov, rechazarMov, registrarDesembolso, registrarDevolucion, registrarPago, topeDiferencia,
} from '../electron/services/red/red-movimiento.service';
import { CajaMayor } from '../src/app/database/entities/financiero/caja-mayor.entity';
import { CajaMayorSaldo } from '../src/app/database/entities/financiero/caja-mayor-saldo.entity';
import { FormasPago } from '../src/app/database/entities/compras/forma-pago.entity';
import { CuentaPorCobrarCuota } from '../src/app/database/entities/financiero/cuenta-por-cobrar-cuota.entity';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}

const RECIBIR = 'mutation($uuid: String!, $tipo: String!, $payload: String!) { convenioRecibir(uuid: $uuid, tipo: $tipo, payload: $payload) }';
const RUC_A = '80000001-1';
const RUC_B = '80000002-2';

async function nuevaBase(nombre: string): Promise<DataSource> {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, `test-red-mov-${nombre}.db`);
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const pg = nombre === 'b' ? process.env['RED_PG_B'] : undefined;
  const ds = pg
    ? new DataSource({ ...(getDataSourceOptions(tmpDir, { type: 'postgres', host: process.env['PGHOST'] || '127.0.0.1', database: pg, username: process.env['PGUSER'] || 'postgres', password: process.env['PGPASSWORD'] || '' } as any) as any), synchronize: false, migrationsRun: false })
    : new DataSource({ ...(getDataSourceOptions(tmpDir) as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  if (pg) { await ds.query('DROP SCHEMA public CASCADE'); await ds.query('CREATE SCHEMA public'); }
  await ds.runMigrations({ transaction: 'each' });
  return ds;
}

interface Lado { ds: DataSource; f: FastifyInstance; par: RedEmpresaPar; clienteId: number; proveedorId: number }

async function preparar(ds: DataSource, nombre: string, ruc: string, rucPar: string): Promise<Omit<Lado, 'f'>> {
  await ds.getRepository(Empresa).save(ds.getRepository(Empresa).create({ nombre, ruc, redConveniosHabilitada: true } as any));
  if ((await ds.query(`SELECT count(*) AS n FROM monedas`))[0].n == 0) {
    await ds.query(`INSERT INTO monedas (denominacion, simbolo, "countryCode", activo, principal, decimales) VALUES ('GUARANI','₲','PY',${ds.options.type === 'postgres' ? 'true' : 1},${ds.options.type === 'postgres' ? 'true' : 1},0)`);
    await ds.query(`INSERT INTO monedas (denominacion, simbolo, "countryCode", activo, principal, decimales) VALUES ('DOLAR','$','US',${ds.options.type === 'postgres' ? 'true' : 1},${ds.options.type === 'postgres' ? 'false' : 0},2)`);
  }
  const persona = await ds.getRepository(Persona).save(ds.getRepository(Persona).create({ nombre: `EMPRESA ${rucPar}` } as any) as any) as unknown as Persona;
  const cliente = await ds.getRepository(Cliente).save(ds.getRepository(Cliente).create({ persona: { id: persona.id }, credito: true } as any) as any) as unknown as Cliente;
  const prov = await ds.getRepository(Proveedor).save(ds.getRepository(Proveedor).create({ nombre: `EMPRESA ${rucPar}` } as any) as any) as unknown as Proveedor;
  // G2b: caja mayor (id 1) y forma de pago para los asientos de plata.
  if ((await ds.getRepository(FormasPago).count()) === 0) await ds.getRepository(FormasPago).save(ds.getRepository(FormasPago).create({ nombre: 'EFECTIVO', movimentaCaja: true, principal: true } as any));
  await ds.getRepository(CajaMayor).save(ds.getRepository(CajaMayor).create({ nombre: 'CAJA MAYOR RED', estado: 'ABIERTA', fechaApertura: new Date() } as any));
  const par = await ds.getRepository(RedEmpresaPar).save({ nombre: `PAR ${rucPar}`, ruc: rucPar, urlApi: 'https://x.test', activo: true, clienteId: cliente.id, proveedorId: prov.id });
  return { ds, par, clienteId: cliente.id, proveedorId: prov.id };
}

async function main() {
  const dsA = await nuevaBase('a');
  const dsB = await nuevaBase('b');
  // Antes de recibir nada: el seed crea el admin solo si no hay usuarios (la recepción crea el de sistema).
  await seedPermissions(dsA);
  await seedSystemData(dsA);
  const a0 = await preparar(dsA, 'DON FRANCO A', RUC_A, RUC_B);
  const b0 = await preparar(dsB, 'DON FRANCO B', RUC_B, RUC_A);
  const A: Lado = { ...a0, f: Fastify() };
  const B: Lado = { ...b0, f: Fastify() };
  registerRedRoutes(A.f, A.ds);
  registerRedRoutes(B.f, B.ds);
  await A.f.ready(); await B.f.ready();
  const claveEnA = await emitirClaveEntrante(A.ds, A.par.id); // con esta B llama a A
  const claveEnB = await emitirClaveEntrante(B.ds, B.par.id); // con esta A llama a B
  console.log('[red-mov] Dos instalaciones listas.');

  let caido = false;
  const transporteHacia = (destino: Lado, clave: string): Transporte => async (_par, envio) => {
    if (caido) throw new Error('connect ECONNREFUSED');
    const res = await destino.f.inject({ method: 'POST', url: '/graphql', headers: { 'x-convenio-token': clave },
      payload: { query: RECIBIR, variables: { uuid: envio.uuid, tipo: envio.tipo, payload: envio.payload } } });
    const body = res.json() as any;
    if (res.statusCode >= 300) throw new Error(`${res.statusCode}: ${JSON.stringify(body)}`);
    if (body.errors?.length) throw new Error(body.errors[0].message);
    return body.data.convenioRecibir;
  };
  const tA = transporteHacia(B, claveEnB);
  const tB = transporteHacia(A, claveEnA);
  // Entrega todo lo pendiente en las dos direcciones, sin esperar los reintentos.
  const entregar = async () => {
    for (let i = 0; i < 6; i++) {
      await A.ds.query(`UPDATE red_envios SET proximo_intento = 0 WHERE estado = 'PENDIENTE'`);
      await B.ds.query(`UPDATE red_envios SET proximo_intento = 0 WHERE estado = 'PENDIENTE'`);
      const n = (await procesarBandeja(A.ds, tA)) + (await procesarBandeja(B.ds, tB));
      if (n === 0) break;
    }
  };
  const deuda = (l: Lado, uuid: string) => l.ds.getRepository(RedDeuda).findOneOrFail({ where: { uuid } });
  const tx = <T>(l: Lado, fn: (m: any) => Promise<T>) => l.ds.transaction(fn);
  const mov = (l: Lado, uuid: string) => l.ds.getRepository(RedDeudaMovimiento).findOneOrFail({ where: { uuid } });
  const S = RedMovEstado;
  const caja = (monto: number | string, extra: any = {}) => ({ fuente: 'CAJA_MAYOR' as const, cajaMayorId: 1, monto, ...extra });
  const falla = async (fn: () => Promise<any>): Promise<string> => { try { await fn(); return ''; } catch (e: any) { return e?.message || String(e); } };
  const nuevaDeuda = async (tipo: 'SALDO_INICIAL' | 'PRESTAMO', iso: string, monto: number | string) => {
    const d = await tx(A, (m) => proponerDeuda(m, { empresaParId: A.par.id, rolPropio: 'ACREEDORA', tipo, monedaIso: iso, monto, concepto: `mov ${tipo} ${iso}` }, null));
    await entregar();
    await tx(B, (m) => confirmarDeuda(m, d.uuid, null, 1));
    await entregar();
    ok((await deuda(A, d.uuid)).estado === E.APLICADO && (await deuda(B, d.uuid)).estado === E.APLICADO, `deuda ${tipo} ${iso} ${monto} APLICADO en las dos`);
    return d;
  };
  for (const l of [A, B]) {
    const [py] = await l.ds.query(`SELECT id FROM monedas WHERE "countryCode" = 'PY'`);
    const [us] = await l.ds.query(`SELECT id FROM monedas WHERE "countryCode" = 'US'`);
    await l.ds.getRepository(MonedaCambio).save({ monedaOrigen: { id: us.id }, monedaDestino: { id: py.id }, compraOficial: 7300, ventaOficial: 7400, compraLocal: 7300, ventaLocal: 7400, activo: true } as any);
  }

  console.log('\n[1] Pago parcial, conciliación y payload de Comercial');
  // G2b: asientos de plata (caja mayor 1 en cada base; CxP DEUDA en la deudora).
  const saldoCaja = async (l: Lado) => (await l.ds.getRepository(CajaMayorSaldo).find()).reduce((t, x: any) => t + Number(x.saldo), 0);
  const pagadoCpp = async (l: Lado, deudaUuid: string) => Number((await l.ds.getRepository(CuentaPorPagar).findOneOrFail({ where: { id: (await deuda(l, deudaUuid)).cuentaPorPagarId! } as any })).montoPagado);
  const d1 = await nuevaDeuda('SALDO_INICIAL', 'PYG', 1000000);
  const cajaB0 = await saldoCaja(B); const cajaA0 = await saldoCaja(A);
  const p1 = await tx(B, (m) => registrarPago(m, d1.uuid, null, caja(400000), 1));
  ok(await pagadoCpp(B, d1.uuid) === 400000, 'asiento: la CxP DEUDA de B baja 400.000');
  ok(await saldoCaja(B) === cajaB0 - 400000, 'asiento: la caja mayor de B egresa 400.000');
  ok(p1.pagoId != null && p1.movimientoCajaId != null, 'asiento: el movimiento guarda pagoId y movimientoCajaId', p1);
  ok(p1.estado === S.INFORMADO && p1.lado === 'EMISOR' && p1.monto === '400000.00', 'B (deudora) informa el pago parcial', p1);
  ok(p1.hashSha256 === hashMovimiento(p1.uuid, d1.uuid, 'PAGO', '400000', null), 'hash del movimiento igual al de Comercial');
  const env1 = await B.ds.getRepository(RedEnvio).findOneOrFail({ where: { tipo: 'MOV_INFORMADO' } });
  ok(JSON.stringify(Object.keys(JSON.parse(env1.payload!))) === JSON.stringify(['uuid', 'deuda', 'tipo', 'monto', 'hash']), 'payload MOV_INFORMADO con los campos de Comercial', env1.payload);
  ok(/empresa que debe/.test(await falla(() => tx(A, (m) => registrarPago(m, d1.uuid, null, caja(1), null)))), 'la acreedora no registra pagos');
  await entregar();
  const a1 = await mov(A, p1.uuid);
  ok(a1.lado === 'ARBITRO' && a1.estado === S.INFORMADO && a1.hashSha256 === p1.hashSha256, 'A lo recibe INFORMADO como árbitra');
  await tx(A, (m) => conciliarMov(m, p1.uuid, caja(400000), null, null));
  await entregar();
  ok((await mov(A, p1.uuid)).estado === S.CONCILIADO && (await mov(B, p1.uuid)).estado === S.CONCILIADO, 'conciliado en las dos');
  ok(Number((await A.ds.getRepository(CuentaPorCobrar).findOneOrFail({ where: { id: (await deuda(A, d1.uuid)).cuentaPorCobrarId! } as any })).montoCobrado) === 400000, 'asiento: la CxC DEUDA de A baja 400.000 al conciliar');
  ok(await saldoCaja(A) === cajaA0 + 400000 && (await mov(A, p1.uuid)).movimientoCajaId != null, 'asiento: la caja mayor de A ingresa 400.000 al conciliar');
  // Pago rechazado y anulado: la emisora repone la CxP y la caja.
  const cajaB1 = await saldoCaja(B);
  const pr = await tx(B, (m) => registrarPago(m, d1.uuid, null, caja(50000), 1));
  ok(await pagadoCpp(B, d1.uuid) === 450000 && await saldoCaja(B) === cajaB1 - 50000, 'asiento: pago a anular baja CxP y caja');
  await entregar();
  await tx(A, (m) => rechazarMov(m, pr.uuid, 'no entró', null));
  await entregar();
  await tx(B, (m) => pedirAnulacionMov(m, pr.uuid, 'no salió', 1));
  await entregar();
  ok((await mov(B, pr.uuid)).estado === S.ANULADO, 'pago rechazado y anulado');
  ok(await pagadoCpp(B, d1.uuid) === 400000 && await saldoCaja(B) === cajaB1, 'asiento: MOV_ANULADO repone la CxP y la caja de B');

  console.log('\n[2] Duplicado y corte de red');
  ok((await tB(B.par, env1)) === 'DUPLICADO', 'reenviar MOV_INFORMADO → DUPLICADO');
  const fijo = '7d7d7d7d-7d7d-4d7d-8d7d-7d7d7d7d7d7d';
  caido = true;
  const p2 = await tx(B, (m) => registrarPago(m, d1.uuid, fijo, caja(100000), 1));
  const p2b = await tx(B, (m) => registrarPago(m, d1.uuid, fijo, caja(100000), 1));
  ok(p2b.id === p2.id && (await B.ds.getRepository(RedDeudaMovimiento).count({ where: { uuid: fijo } })) === 1, 'mismo uuid dos veces → el mismo movimiento (idempotente)');
  await entregar();
  ok(!(await A.ds.getRepository(RedDeudaMovimiento).findOne({ where: { uuid: fijo } })), 'con la red caída no llega');
  caido = false;
  await entregar();
  ok((await mov(A, fijo)).estado === S.INFORMADO, 'vuelta la red, el reintento lo entrega');
  await tx(A, (m) => conciliarMov(m, fijo, caja(100000), null, null));
  await entregar();

  console.log('\n[3] Pago total con diferencia dentro del tope');
  ok(/saldo abierto/.test(await falla(() => tx(B, (m) => registrarPago(m, d1.uuid, null, caja(500001), 1)))), 'pagar más que el saldo abierto se rechaza');
  const p3 = await tx(B, (m) => registrarPago(m, d1.uuid, null, caja(500000), 1));
  await entregar();
  ok(/motivo/.test(await falla(() => tx(A, (m) => conciliarMov(m, p3.uuid, caja(495000), null, null)))), 'diferencia sin motivo → error');
  ok(/no válido/.test(await falla(() => tx(A, (m) => conciliarMov(m, p3.uuid, caja(495000), 'OTRO', null)))), 'motivo inválido → error');
  // tope = min(1 % de 500.000 = 5.000, 50.000) = 5.000
  ok(/supera el tope \(5000\.00\)/.test(await falla(() => tx(A, (m) => conciliarMov(m, p3.uuid, caja(494999), 'COMISION_BANCARIA', null)))), 'diferencia 5.001 > tope 5.000 → error');
  const c3 = await tx(A, (m) => conciliarMov(m, p3.uuid, caja(495000), 'COMISION_BANCARIA', null));
  ok(c3.estado === S.CONCILIADO && c3.motivoDiferencia === 'COMISION_BANCARIA' && c3.montoRecibido === '495000.00', 'diferencia 5.000 = tope con motivo → CONCILIADO', c3);
  await entregar();
  ok((await mov(B, p3.uuid)).estado === S.CONCILIADO, 'B lo ve CONCILIADO');
  ok(/saldo abierto/.test(await falla(() => tx(B, (m) => registrarPago(m, d1.uuid, null, caja(1), 1)))), 'deuda saldada: otro pago se rechaza');

  console.log('\n[4] Desembolso de préstamo, diferencia fuera del tope, rechazo y anulación');
  const d2 = await nuevaDeuda('PRESTAMO', 'PYG', 2000000);
  ok(/empresa que presta/.test(await falla(() => tx(B, (m) => registrarDesembolso(m, d2.uuid, null, caja(1), 1)))), 'la deudora no desembolsa');
  ok(/supera el préstamo/.test(await falla(() => tx(A, (m) => registrarDesembolso(m, d2.uuid, null, caja(2000001), null)))), 'desembolsar más que el préstamo se rechaza');
  const cajaA2 = await saldoCaja(A);
  const x2 = await tx(A, (m) => registrarDesembolso(m, d2.uuid, null, caja(2000000), null));
  ok(await saldoCaja(A) === cajaA2 - 2000000, 'asiento: el desembolso egresa de la caja mayor de A');
  await entregar();
  // tope = min(20.000, 50.000) = 20.000; entró 1.970.000 → diferencia 30.000
  ok(/supera el tope/.test(await falla(() => tx(B, (m) => conciliarMov(m, x2.uuid, caja(1970000), 'COMISION_BANCARIA', 1)))), 'diferencia fuera del tope → error');
  ok(/motivo del rechazo/.test(await falla(() => tx(B, (m) => rechazarMov(m, x2.uuid, ' ', 1)))), 'rechazar sin motivo → error');
  await tx(B, (m) => rechazarMov(m, x2.uuid, 'entró 1.970.000', 1));
  await entregar();
  ok((await mov(A, x2.uuid)).estado === S.DIFERENCIA && (await mov(B, x2.uuid)).estado === S.DIFERENCIA, 'rechazo → DIFERENCIA en las dos');
  ok(/mandó la plata/.test(await falla(() => tx(B, (m) => pedirAnulacionMov(m, x2.uuid, 'x', 1)))), 'la árbitra no pide anular');
  await tx(A, (m) => pedirAnulacionMov(m, x2.uuid, 'lo rehago', null));
  ok((await mov(A, x2.uuid)).estado === S.ANULACION_PENDIENTE, 'A queda ANULACION_PENDIENTE');
  await entregar();
  ok((await mov(B, x2.uuid)).estado === S.ANULADO && (await mov(A, x2.uuid)).estado === S.ANULADO, 'la árbitra anula y la emisora lo ve ANULADO');
  ok(await saldoCaja(A) === cajaA2, 'asiento: la anulación repone la caja mayor de A');
  const x2b = await tx(A, (m) => registrarDesembolso(m, d2.uuid, null, caja(2000000), null));
  ok(x2b.estado === S.INFORMADO, 'anulado no cuenta: se vuelve a desembolsar el total');
  await entregar();
  await tx(B, (m) => conciliarMov(m, x2b.uuid, caja(2000000), null, 1));
  // Anulación que se cruza con la conciliación
  await entregar();
  const pb = await tx(B, (m) => registrarPago(m, d2.uuid, null, caja(300000), 1));
  await entregar();
  await tx(A, (m) => conciliarMov(m, pb.uuid, caja(300000), null, null));
  await tx(B, (m) => pedirAnulacionMov(m, pb.uuid, 'tarde', 1));
  await entregar();
  ok((await mov(B, pb.uuid)).estado === S.CONCILIADO && (await mov(A, pb.uuid)).estado === S.CONCILIADO, 'anulación sobre algo ya conciliado → queda CONCILIADO en las dos');

  console.log('\n[5] Devolución');
  ok(/no se devuelve|recibió y concilió/.test(await falla(() => tx(B, (m) => registrarDevolucion(m, pb.uuid, null, caja(300000), 'x', 1)))), 'la emisora no devuelve su propio pago');
  const dv = await tx(A, (m) => registrarDevolucion(m, pb.uuid, null, caja(300000), 'pagó de más', null));
  ok(dv.tipo === 'DEVOLUCION' && dv.devuelve === pb.uuid && dv.monto === '300000.00' && dv.hashSha256 === hashMovimiento(dv.uuid, d2.uuid, 'DEVOLUCION', '300000', pb.uuid), 'A devuelve: DEVOLUCION con devuelve y hash de Comercial');
  ok(/devolución en curso/.test(await falla(() => tx(A, (m) => registrarDevolucion(m, pb.uuid, null, caja(300000), 'x', null)))), 'una segunda devolución del mismo se rechaza');
  await entregar();
  await tx(B, (m) => conciliarMov(m, dv.uuid, caja(300000), null, 1));
  await entregar();
  ok((await mov(A, dv.uuid)).estado === S.CONCILIADO && (await mov(B, dv.uuid)).estado === S.CONCILIADO, 'devolución conciliada en las dos');
  ok(/no se devuelve/.test(await falla(() => tx(B, (m) => registrarDevolucion(m, dv.uuid, null, caja(300000), 'x', 1)))), 'una devolución no se devuelve');

  console.log('\n[6] Dólares: tope con la cotización compraOficial');
  const d3 = await nuevaDeuda('SALDO_INICIAL', 'USD', '10000.00');
  ok(txtCent(await topeDiferencia(A.ds.manager, 100000n, 'USD')) === '6.84', 'tope USD 1.000: min(10,00; 50.000/7.300 = 6,849 → 6,84)');
  const u1 = await tx(B, (m) => registrarPago(m, d3.uuid, null, caja('1000.00'), 1));
  await entregar();
  ok(/supera el tope \(6\.84\)/.test(await falla(() => tx(A, (m) => conciliarMov(m, u1.uuid, caja('993.00'), 'DIFERENCIA_CAMBIO', null)))), 'diferencia USD 7,00 > 6,84 → error');
  const cu = await tx(A, (m) => conciliarMov(m, u1.uuid, caja('993.16'), 'DIFERENCIA_CAMBIO', null));
  ok(cu.estado === S.CONCILIADO && cu.montoRecibido === '993.16', 'diferencia USD 6,84 → CONCILIADO');
  const u2 = await tx(B, (m) => registrarPago(m, d3.uuid, null, caja(1460000, { monedaIso: 'PYG', cotizacion: '0.000136986' }), 1));
  ok(u2.monto === '200.00' && u2.monedaSalida === 'PYG' && u2.montoSalida === '1460000.00', 'pago en guaraníes de una deuda en dólares: monto en USD y salida en PYG', u2);
  await entregar();
  const envU2 = await B.ds.getRepository(RedEnvio).findOneOrFail({ where: { tipo: 'MOV_INFORMADO' }, order: { id: 'DESC' } });
  ok(JSON.stringify(Object.keys(JSON.parse(envU2.payload!))) === JSON.stringify(['uuid', 'deuda', 'tipo', 'monto', 'hash', 'monedaSalida', 'montoSalida']), 'payload con monedaSalida/montoSalida');
  ok((await mov(A, u2.uuid)).montoSalida === '1460000.00', 'A recibe montoSalida');

  console.log('\n[7] Mensajes alterados o fuera de rol');
  const mandarAB = (tipo: string, payload: any, uuid: string) => B.f.inject({ method: 'POST', url: '/graphql', headers: { 'x-convenio-token': claveEnB },
    payload: { query: RECIBIR, variables: { uuid, tipo, payload: JSON.stringify(payload) } } });
  const r7 = await mandarAB('MOV_INFORMADO', { uuid: '8e8e8e8e-8e8e-4e8e-8e8e-8e8e8e8e8e81', deuda: d1.uuid, tipo: 'PAGO', monto: '10.00', hash: 'a'.repeat(64) }, '8e8e8e8e-8e8e-4e8e-8e8e-8e8e8e8e8e82');
  ok(/PERMANENTE/.test(JSON.stringify(r7.json())), 'un PAGO de la acreedora hacia la deudora no corresponde → permanente', r7.json());
  const huuid = '8e8e8e8e-8e8e-4e8e-8e8e-8e8e8e8e8e83';
  const r7b = await mandarAB('MOV_INFORMADO', { uuid: huuid, deuda: d2.uuid, tipo: 'DESEMBOLSO', monto: '10.00', hash: hashMovimiento(huuid, d2.uuid, 'DESEMBOLSO', '11') }, '8e8e8e8e-8e8e-4e8e-8e8e-8e8e8e8e8e84');
  ok(/PERMANENTE: El hash/.test(JSON.stringify(r7b.json())), 'hash que no coincide → permanente', r7b.json());

  console.log('\n[8] El flag desdeRedConvenios no entra por params');
  const b1 = await deuda(B, d1.uuid);
  const cuotaCpp = await B.ds.getRepository(CuentaPorPagarCuota).findOneOrFail({ where: { cuentaPorPagar: { id: b1.cuentaPorPagarId } } as any });
  const qr = B.ds.createQueryRunner();
  await qr.connect();
  let msg = await falla(() => aplicarPagoCpoCuota(qr, { cuotaId: cuotaCpp.id, monto: 1000, fuente: 'CAJA_MAYOR', cajaMayorId: 1, desdeRedConvenios: true } as any, null, B.ds));
  ok(msg === MENSAJE_DEUDA_RED, 'pago común de la cuota de la CxP DEUDA con desdeRedConvenios:true en params → rechazado', msg);
  await qr.release();
  const a1d = await deuda(A, d1.uuid);
  const cuotaCpc = await A.ds.getRepository(CuentaPorCobrarCuota).findOneOrFail({ where: { cuentaPorCobrar: { id: a1d.cuentaPorCobrarId } } as any });
  msg = await falla(() => asegurarNoEsDeudaDeRed(A.ds.manager, { cpcCuotaId: cuotaCpc.id, desdeRedConvenios: true } as any));
  ok(msg === MENSAJE_DEUDA_RED, 'cobro común de la CxC DEUDA con desdeRedConvenios:true → rechazado', msg);
  registerRedConveniosHandlers(B.ds, () => null);
  const call = (canal: string, ...args: any[]) => handlerRegistry.get(canal)!({ sender: { id: -1 } }, ...args);
  msg = await falla(() => call('red-convenios-mov-pagar', d1.uuid, null, { ...caja(1), desdeRedConvenios: true }));
  ok(/RED_CONVENIOS|sesión|usuario|autentic/i.test(msg), 'el IPC de pago de la red exige permiso', msg);

  await A.f.close(); await B.f.close();
  await dsA.destroy(); await dsB.destroy();
  console.log(`\n[red-mov] ${passed} ok, ${failed} fallas`);
  process.exit(failed ? 1 : 0);
}

const txtCent = (c: bigint) => `${c / 100n}.${String(c % 100n).padStart(2, '0')}`;

main().catch((e) => { console.error(e); process.exit(1); });
