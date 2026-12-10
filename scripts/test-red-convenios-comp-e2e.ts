/**
 * Red de convenios, G2c compensación (#381): dos instalaciones de Gourmet hablando por el receptor real con
 * el protocolo COMP_* de `CompensacionService` de FRC Comercial. RED_PG_B=<base>: la instalación B en Postgres.
 */
import { CajaMayor } from '../src/app/database/entities/financiero/caja-mayor.entity';
import { FormasPago } from '../src/app/database/entities/compras/forma-pago.entity';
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
import { CuentaPorCobrarCuota } from '../src/app/database/entities/financiero/cuenta-por-cobrar-cuota.entity';
import * as comp from '../electron/services/red/red-compensacion.service';
import { CajaMayorMovimiento as CMMov } from '../src/app/database/entities/financiero/caja-mayor-movimiento.entity';
import { saldoAbierto } from '../electron/services/red/red-movimiento.service';
import { RedCompensacion, RedCompEstado as C } from '../src/app/database/entities/red/red-compensacion.entity';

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
  const dbFile = path.join(tmpDir, `test-red-comp-${nombre}.db`);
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
  console.log('[red-comp] Dos instalaciones listas.');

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
  const nuevaDeuda = async (acr: Lado, deu: Lado, monto: number | string) => {
    const d = await tx(acr, (m) => proponerDeuda(m, { empresaParId: acr.par.id, rolPropio: 'ACREEDORA', tipo: 'SALDO_INICIAL', monedaIso: 'PYG', monto, concepto: `comp ${monto}` }, null));
    await entregar();
    await tx(deu, (m) => confirmarDeuda(m, d.uuid, null, 1));
    await entregar();
    ok((await deuda(A, d.uuid)).estado === E.APLICADO && (await deuda(B, d.uuid)).estado === E.APLICADO, `deuda ${monto} APLICADO en las dos`);
    return d;
  };
  const saldo = async (l: Lado, uuid: string) => Number(await saldoAbierto(l.ds.manager, await deuda(l, uuid))) / 100;
  const cmp = (l: Lado, uuid: string) => l.ds.getRepository(RedCompensacion).findOneOrFail({ where: { uuid } });
  // Contabilidad: pendiente de la CxP (lado deudor) o CxC (lado acreedor) de la deuda, y movimientos de caja mayor.
  const pendiente = async (l: Lado, uuid: string): Promise<number> => {
    const d = await deuda(l, uuid);
    if (d.rolPropio === 'ACREEDORA') {
      const cs = await l.ds.getRepository(CuentaPorCobrarCuota).createQueryBuilder('c').where('c.cuenta_por_cobrar_id = :id', { id: d.cuentaPorCobrarId }).getMany();
      return Math.round(cs.reduce((a: number, c: any) => a + Number(c.monto) - Number(c.montoCobrado ?? 0), 0));
    }
    const cs = await l.ds.getRepository(CuentaPorPagarCuota).createQueryBuilder('c').where('c.cuenta_por_pagar_id = :id', { id: d.cuentaPorPagarId }).getMany();
    return Math.round(cs.reduce((a: number, c: any) => a + Number(c.monto) - Number(c.montoPagado ?? 0), 0));
  };
  const fotoConta = async () => [await pendiente(A, dAB.uuid), await pendiente(B, dAB.uuid), await pendiente(A, dBA.uuid), await pendiente(B, dBA.uuid),
    await A.ds.getRepository(CMMov).count(), await B.ds.getRepository(CMMov).count()];
  const estados = async (uuid: string) => `${(await cmp(A, uuid)).estado}/${(await cmp(B, uuid)).estado}`;

  console.log('\n[1] Ciclo completo: propuesta, confirmación, aplicación en las dos');
  const dAB = await nuevaDeuda(A, B, 1000000); // B le debe a A
  const dBA = await nuevaDeuda(B, A, 600000);  // A le debe a B
  ok(/sumar lo mismo/.test(await falla(() => tx(A, (m) => comp.proponer(m, [{ deuda: dAB.uuid, monto: 500000 }, { deuda: dBA.uuid, monto: 400000 }], 72, null)))), 'lados distintos → error');
  ok(/saldo abierto/.test(await falla(() => tx(A, (m) => comp.proponer(m, [{ deuda: dAB.uuid, monto: 700000 }, { deuda: dBA.uuid, monto: 700000 }], 72, null)))), 'más que el saldo → error');
  const c1 = await tx(A, (m) => comp.proponer(m, [{ deuda: dAB.uuid, monto: 400000 }, { deuda: dBA.uuid, monto: 400000 }], 72, null));
  ok(c1.estado === C.PROPUESTO && c1.monto === '400000.00', 'A propone 400.000', c1);
  ok(/compensación en curso/.test(await falla(() => tx(A, (m) => registrarPago(m, dBA.uuid, null, caja(1000), null)))), 'pago de una deuda reservada en la proponente → bloqueado');
  ok(/otra compensación/.test(await falla(() => tx(A, (m) => comp.proponer(m, [{ deuda: dAB.uuid, monto: 1 }, { deuda: dBA.uuid, monto: 1 }], 72, null)))), 'deuda ya reservada → no entra en otra');
  await entregar();
  ok((await cmp(B, c1.uuid)).estado === C.PROPUESTO && (await cmp(B, c1.uuid)).rolPropio === 'ARBITRA', 'B la recibe PROPUESTO como árbitra');
  ok(/compensación en curso/.test(await falla(() => tx(B, (m) => registrarPago(m, dAB.uuid, null, caja(1000), 1)))), 'pago en la árbitra también bloqueado');
  ok(/árbitra/.test(await falla(() => tx(A, (m) => comp.confirmar(m, c1.uuid, null)))), 'la proponente no confirma');
  const env1 = await A.ds.getRepository(RedEnvio).findOneOrFail({ where: { tipo: 'COMP_PROPUESTA' } });
  const conta0 = await fotoConta();
  await tx(B, (m) => comp.confirmar(m, c1.uuid, 1));
  ok((await cmp(B, c1.uuid)).estado === C.APLICADO, 'B confirma y aplica');
  await entregar();
  const conta1 = await fotoConta();
  ok(conta1.slice(0, 4).every((v, k) => v === conta0[k] - 400000), 'CxC y CxP de las dos deudas bajan 400.000 en las dos', { conta0, conta1 });
  ok(conta1[4] === conta0[4] && conta1[5] === conta0[5], 'aplicar no mueve caja mayor', { conta0, conta1 });
  ok((await estados(c1.uuid)) === 'APLICADO/APLICADO', 'APLICADO en las dos', await estados(c1.uuid));
  ok(await saldo(A, dAB.uuid) === 600000 && await saldo(B, dAB.uuid) === 600000, 'saldo deuda B→A baja a 600.000 en las dos');
  ok(await saldo(A, dBA.uuid) === 200000 && await saldo(B, dBA.uuid) === 200000, 'saldo deuda A→B baja a 200.000 en las dos');
  const p1 = await falla(() => tx(B, (m) => registrarPago(m, dAB.uuid, null, caja(1000), 1)));
  ok(p1 === '', 'aplicada: la deuda vuelve a aceptar pagos', p1);
  await entregar();

  console.log('\n[2] Duplicado');
  ok((await tA(A.par, env1)) === 'DUPLICADO', 'reenviar COMP_PROPUESTA → DUPLICADO');
  const n0 = await B.ds.getRepository(RedCompensacion).count();
  const nuevoMsg = '9a9a9a9a-9a9a-4a9a-8a9a-9a9a9a9a9a91';
  await tA(A.par, { ...env1, uuid: nuevoMsg } as any);
  ok((await B.ds.getRepository(RedCompensacion).count()) === n0, 'misma propuesta con otro mensaje → no duplica');
  ok((await B.ds.getRepository(RedEnvio).count({ where: { tipo: 'COMP_CONFIRMADA' } })) >= 2, 'y reenvía la respuesta (COMP_CONFIRMADA)');
  await entregar();
  ok((await estados(c1.uuid)) === 'APLICADO/APLICADO', 'la respuesta repetida no cambia nada');

  console.log('\n[3] Rechazo');
  const c2 = await tx(A, (m) => comp.proponer(m, [{ deuda: dAB.uuid, monto: 100000 }, { deuda: dBA.uuid, monto: 100000 }], 72, null));
  await entregar();
  ok(/motivo/.test(await falla(() => tx(B, (m) => comp.rechazar(m, c2.uuid, ' ', 1)))), 'rechazo sin motivo → error');
  await tx(B, (m) => comp.rechazar(m, c2.uuid, 'no coincide', 1));
  await entregar();
  ok((await estados(c2.uuid)) === 'RECHAZADO/RECHAZADO' && (await cmp(A, c2.uuid)).motivo === 'no coincide', 'RECHAZADO en las dos con motivo');
  ok(await saldo(A, dBA.uuid) === 200000, 'rechazo no toca saldos');
  ok((await falla(() => tx(A, (m) => registrarPago(m, dBA.uuid, null, caja(1000), null)))) === '', 'reservas liberadas: se puede pagar');
  await entregar();

  console.log('\n[4] Retiro');
  const c3 = await tx(A, (m) => comp.proponer(m, [{ deuda: dAB.uuid, monto: 50000 }, { deuda: dBA.uuid, monto: 50000 }], 72, null));
  await entregar();
  await tx(A, (m) => comp.retirar(m, c3.uuid, null));
  ok((await cmp(A, c3.uuid)).estado === C.RETIRO_PENDIENTE, 'A queda RETIRO_PENDIENTE');
  await entregar();
  ok((await estados(c3.uuid)) === 'RETIRADO/RETIRADO', 'RETIRADO en las dos', await estados(c3.uuid));
  ok(/RETIRADO/.test(await falla(() => tx(B, (m) => comp.confirmar(m, c3.uuid, 1)))), 'retirada no se confirma');
  // Retiro que llega antes que la propuesta → lápida
  caido = true;
  const c4 = await tx(A, (m) => comp.proponer(m, [{ deuda: dAB.uuid, monto: 50000 }, { deuda: dBA.uuid, monto: 50000 }], 72, null));
  await tx(A, (m) => comp.retirar(m, c4.uuid, null));
  caido = false;
  const propC4 = (await A.ds.getRepository(RedEnvio).find({ where: { tipo: 'COMP_PROPUESTA' }, order: { id: 'DESC' } }))[0];
  await A.ds.query(`UPDATE red_envios SET proximo_intento = 99999999999999 WHERE id = ${propC4.id}`);
  await A.ds.query(`UPDATE red_envios SET proximo_intento = 0 WHERE tipo = 'COMP_RETIRO_PEDIDO' AND estado = 'PENDIENTE'`);
  await procesarBandeja(A.ds, tA);
  const lap = await B.ds.getRepository(RedCompensacion).findOne({ where: { uuid: c4.uuid } });
  ok(!!lap && lap.lapida && lap.estado === C.RETIRADO, 'retiro antes de la propuesta → lápida en B');
  await entregar();
  ok((await cmp(B, c4.uuid)).lapida && (await cmp(A, c4.uuid)).estado === C.RETIRADO, 'la propuesta tardía no revive; A RETIRADO', await estados(c4.uuid));
  ok((await B.ds.getRepository(RedCompensacion).count({ where: { uuid: c4.uuid } })) === 1, 'una sola fila en B');

  console.log('\n[5] Anulación de común acuerdo y anulación rechazada');
  ok(/motivo/.test(await falla(() => tx(A, (m) => comp.pedirAnulacion(m, c1.uuid, '', null)))), 'anular sin motivo → error');
  await tx(A, (m) => comp.pedirAnulacion(m, c1.uuid, 'error de carga', null));
  await entregar();
  ok((await estados(c1.uuid)) === 'ANULACION_PENDIENTE/ANULACION_PENDIENTE', 'pendiente en las dos', await estados(c1.uuid));
  ok(/otra empresa/.test(await falla(() => tx(A, (m) => comp.aceptarAnulacion(m, c1.uuid, null)))), 'quien pidió no acepta su propio pedido');
  await tx(B, (m) => comp.rechazarAnulacion(m, c1.uuid, 'está bien', 1));
  await entregar();
  ok((await estados(c1.uuid)) === 'APLICADO/APLICADO', 'anulación rechazada → vuelven a APLICADO', await estados(c1.uuid));
  const sAntes = await saldo(B, dBA.uuid);
  await tx(B, (m) => comp.pedirAnulacion(m, c1.uuid, 'ahora sí', 1));
  await entregar();
  const conta2 = await fotoConta();
  await tx(A, (m) => comp.aceptarAnulacion(m, c1.uuid, null));
  await entregar();
  const conta3 = await fotoConta();
  ok(conta3.slice(0, 4).every((v, k) => v === conta2[k] + 400000), 'anular repone CxC y CxP (+400.000) en las dos', { conta2, conta3 });
  ok(conta3[4] === conta2[4] && conta3[5] === conta2[5], 'anular no mueve caja mayor', { conta2, conta3 });
  ok((await estados(c1.uuid)) === 'ANULADO/ANULADO', 'ANULADO en las dos', await estados(c1.uuid));
  ok(await saldo(A, dBA.uuid) === sAntes + 400000 && await saldo(B, dBA.uuid) === sAntes + 400000, 'saldos vuelven (+400.000) en las dos');

  console.log('\n[6] Hash alterado');
  const huuid = '8e8e8e8e-8e8e-4e8e-8e8e-8e8e8e8e8e81';
  const r6 = await B.f.inject({ method: 'POST', url: '/graphql', headers: { 'x-convenio-token': claveEnB }, payload: { query: RECIBIR, variables: { uuid: '8e8e8e8e-8e8e-4e8e-8e8e-8e8e8e8e8e82', tipo: 'COMP_PROPUESTA',
    payload: JSON.stringify({ uuid: huuid, rucProponente: RUC_A, rucArbitra: RUC_B, monedaIso: 'PYG', monto: '1000.00', items: [{ deuda: dAB.uuid, monto: '1000.00' }, { deuda: dBA.uuid, monto: '1000.00' }], hash: 'a'.repeat(64) }) } } });
  const h = await B.ds.getRepository(RedCompensacion).findOne({ where: { uuid: huuid } });
  ok(!!h && h.estado === C.RECHAZADO && /hash/.test(h.motivo ?? ''), 'hash alterado → B la registra RECHAZADO', r6.json());
  ok((await B.ds.getRepository(RedEnvio).count({ where: { tipo: 'COMP_RECHAZADA' } })) >= 1, 'y responde COMP_RECHAZADA');
  ok((await falla(() => tx(B, (m) => registrarPago(m, dAB.uuid, null, caja(1000), 1)))) === '', 'sin reservas tras el rechazo');

  console.log('\n[7] Permisos');
  registerRedConveniosHandlers(B.ds, () => null);
  const call = (canal: string, ...args: any[]) => handlerRegistry.get(canal)!({ sender: { id: -1 } }, ...args);
  for (const canal of ['red-convenios-comp-listar', 'red-convenios-comp-proponer', 'red-convenios-comp-confirmar', 'red-convenios-comp-rechazar',
    'red-convenios-comp-retirar', 'red-convenios-comp-pedir-anulacion', 'red-convenios-comp-aceptar-anulacion', 'red-convenios-comp-rechazar-anulacion']) {
    const msg = await falla(() => call(canal, c1.uuid, 'x'));
    ok(/RED_CONVENIOS|sesión|usuario|autentic/i.test(msg), `${canal} exige RED_CONVENIOS_ADMIN`, msg);
  }

  await A.f.close(); await B.f.close();
  await dsA.destroy(); await dsB.destroy();
  console.log(`\n[red-comp] ${passed} ok, ${failed} fallas`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
