/**
 * Red de convenios (#381): prueba con los datos REALES de Don Franco (copia local, nunca sale de la estación).
 * B = Don Franco sobre una copia descartable de `donfranco_copia` en Postgres (migraciones pendientes aplicadas sobre
 * los datos reales). A = la otra empresa (instalación SQLite nueva), conectadas por el receptor real con su clave.
 *  [1] G2b: Don Franco paga una deuda desde la Caja Mayor PRINCIPAL (id 2) y desde una cuenta bancaria real;
 *      la otra concilia; un pago rechazado y anulado repone la caja.
 *  (El cierre por lote [2]/[3] se eliminó en la G4 v2; el cierre venta por venta se prueba en el e2e nuevo.)
 * Uso: RED_DF=<base clonada de donfranco_copia> npx ts-node --transpile-only --prefer-ts-exts --project tsconfig.typeorm.json scripts/test-red-convenios-copia-df.ts
 * No es parte de test:all (necesita la copia): se corre a mano antes del merge.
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
import { confirmarDeuda, proponerDeuda } from '../electron/services/red/red-deuda.service';
import { conciliarMov, pedirAnulacionMov, rechazarMov, registrarPago } from '../electron/services/red/red-movimiento.service';
import { RedEmpresaPar } from '../src/app/database/entities/red/red-convenios.entity';
import { RedDeuda } from '../src/app/database/entities/red/red-deuda.entity';
import { RedDeudaMovimiento } from '../src/app/database/entities/red/red-deuda-movimiento.entity';
import { RedVinculo, RedVinculoEstado } from '../src/app/database/entities/red/red-vinculo.entity';
import { Empresa } from '../src/app/database/entities/sistema/empresa.entity';
import { Persona } from '../src/app/database/entities/personas/persona.entity';
import { Cliente } from '../src/app/database/entities/personas/cliente.entity';
import { Proveedor } from '../src/app/database/entities/compras/proveedor.entity';
import { CuentaPorPagar } from '../src/app/database/entities/financiero/cuenta-por-pagar.entity';
import { CajaMayor } from '../src/app/database/entities/financiero/caja-mayor.entity';
import { FormasPago } from '../src/app/database/entities/compras/forma-pago.entity';
import { Usuario } from '../src/app/database/entities/personas/usuario.entity';
import { seedPermissions } from '../electron/handlers/permissions.handler';
import { seedSystemData } from '../electron/utils/seed-system';
import { invokeHandlerWithContext } from '../electron/utils/handler-registry';
import { registerLiquidacionSueldoHandlers, seedLiquidacionConceptos } from '../electron/handlers/liquidacion-sueldo.handler';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}
const RECIBIR = 'mutation($uuid: String!, $tipo: String!, $payload: String!) { convenioRecibir(uuid: $uuid, tipo: $tipo, payload: $payload) }';
const RUC_A = '80000002-2';
interface Lado { ds: DataSource; f: FastifyInstance; par: RedEmpresaPar }

async function main() {
  const base = process.env['RED_DF'];
  if (!base) throw new Error('Falta RED_DF (copia descartable de donfranco_copia)');
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbA = path.join(tmpDir, 'test-red-df-a.db');
  if (fs.existsSync(dbA)) fs.unlinkSync(dbA);
  const dsA = new DataSource({ ...(getDataSourceOptions(tmpDir) as any), database: dbA, synchronize: false, migrationsRun: false });
  await dsA.initialize(); await dsA.runMigrations({ transaction: 'each' });
  const dsB = new DataSource({ ...(getDataSourceOptions(tmpDir, { type: 'postgres', host: process.env['PGHOST'] || '127.0.0.1', database: base, username: process.env['PGUSER'] || 'postgres', password: process.env['PGPASSWORD'] || '' } as any) as any), synchronize: false, migrationsRun: false });
  await dsB.initialize();
  const q1 = async (sql: string, p: any[] = []) => (await dsB.query(sql, p))[0];
  const ventas0 = Number((await q1('SELECT count(*) AS n FROM ventas')).n);

  console.log('[0] Migraciones pendientes sobre los datos reales');
  const pend = await dsB.showMigrations();
  const corridas = await dsB.runMigrations({ transaction: 'each' });
  ok(corridas.length > 0 || !pend, `migraciones aplicadas: ${corridas.map((m) => m.name).join(', ') || 'ninguna'}`);
  ok(Number((await q1('SELECT count(*) AS n FROM ventas')).n) === ventas0, `las ${ventas0} ventas siguen igual`);
  await seedPermissions(dsA); await seedSystemData(dsA);
  await seedPermissions(dsB);

  // A: la otra empresa (instalación nueva).
  await dsA.getRepository(Empresa).save(dsA.getRepository(Empresa).create({ nombre: 'BODEGA PRUEBA', ruc: RUC_A, redConveniosHabilitada: true } as any));
  await dsA.query(`INSERT INTO monedas (denominacion, simbolo, "countryCode", activo, principal, decimales) VALUES ('GUARANI','₲','PY',1,1,0)`);
  await dsA.getRepository(FormasPago).save(dsA.getRepository(FormasPago).create({ nombre: 'EFECTIVO', movimentaCaja: true, principal: true } as any));
  await dsA.getRepository(CajaMayor).save(dsA.getRepository(CajaMayor).create({ nombre: 'CAJA MAYOR A', estado: 'ABIERTA', fechaApertura: new Date() } as any));
  const perA = await dsA.getRepository(Persona).save(dsA.getRepository(Persona).create({ nombre: 'DON FRANCO' } as any) as any) as any;
  const cliA = await dsA.getRepository(Cliente).save(dsA.getRepository(Cliente).create({ persona: { id: perA.id }, credito: true } as any) as any) as any;
  const provA = await dsA.getRepository(Proveedor).save(dsA.getRepository(Proveedor).create({ nombre: 'DON FRANCO' } as any) as any) as any;
  const rucB = String((await q1('SELECT ruc FROM empresa ORDER BY id LIMIT 1')).ruc);
  const parA = await dsA.getRepository(RedEmpresaPar).save({ nombre: 'DON FRANCO', ruc: rucB, urlApi: 'https://x.test', activo: true, clienteId: cliA.id, proveedorId: provA.id } as any);

  // B: Don Franco real. Cliente y proveedor «Bodega» reales si existen; convenio 1 = FUNCIONARIOS BODEGA FRANCO.
  await dsB.query(`UPDATE empresa SET red_convenios_habilitada = true`);
  const cliBod = await q1(`SELECT c.id FROM clientes c JOIN personas p ON p.id = c.persona_id WHERE p.nombre ILIKE '%BODEGA%' ORDER BY c.id LIMIT 1`);
  const provBod = await q1(`SELECT id FROM proveedores WHERE nombre ILIKE '%BODEGA%' ORDER BY id LIMIT 1`);
  ok(!!cliBod && !!provBod, 'Bodega existe como cliente y proveedor en Don Franco', { cliBod, provBod });
  const parB = await dsB.getRepository(RedEmpresaPar).save({ nombre: 'BODEGA PRUEBA', ruc: RUC_A, urlApi: 'https://x.test', activo: true, clienteId: cliBod?.id, proveedorId: provBod?.id, convenioId: 1, diaCorte: 31 } as any);
  const adminB = await dsB.getRepository(Usuario).findOneOrFail({ where: { nickname: 'admin' } as any });

  const A: Lado = { ds: dsA, f: Fastify(), par: parA };
  const B: Lado = { ds: dsB, f: Fastify(), par: parB };
  registerRedRoutes(A.f, A.ds); registerRedRoutes(B.f, B.ds);
  await A.f.ready(); await B.f.ready();
  const claveEnA = await emitirClaveEntrante(A.ds, A.par.id);
  const claveEnB = await emitirClaveEntrante(B.ds, B.par.id);
  const transporte = (destino: Lado, clave: string): Transporte => async (_par, envio) => {
    const res = await destino.f.inject({ method: 'POST', url: '/graphql', headers: { 'x-convenio-token': clave },
      payload: { query: RECIBIR, variables: { uuid: envio.uuid, tipo: envio.tipo, payload: envio.payload } } });
    const body = res.json() as any;
    if (res.statusCode >= 300) throw new Error(`${res.statusCode}: ${JSON.stringify(body)}`);
    if (body.errors?.length) throw new Error(body.errors[0].message);
    return body.data.convenioRecibir;
  };
  const tA = transporte(B, claveEnB); const tB = transporte(A, claveEnA);
  const entregar = async () => {
    for (let i = 0; i < 8; i++) {
      await A.ds.query(`UPDATE red_envios SET proximo_intento = 0 WHERE estado = 'PENDIENTE'`);
      await B.ds.query(`UPDATE red_envios SET proximo_intento = 0 WHERE estado = 'PENDIENTE'`);
      if ((await procesarBandeja(A.ds, tA)) + (await procesarBandeja(B.ds, tB)) === 0) break;
    }
    const err = [...await A.ds.query(`SELECT tipo, ultimo_error FROM red_envios WHERE estado = 'ERROR'`), ...await B.ds.query(`SELECT tipo, ultimo_error FROM red_envios WHERE estado = 'ERROR'`)];
    if (err.length) console.error('  ! envíos con ERROR', JSON.stringify(err));
  };
  const tx = <T>(l: Lado, fn: (m: any) => Promise<T>) => l.ds.transaction(fn);
  const mov = (l: Lado, uuid: string) => l.ds.getRepository(RedDeudaMovimiento).findOneOrFail({ where: { uuid } });
  const cajaB = async () => Number((await q1(`SELECT COALESCE(SUM(saldo),0) AS s FROM cajas_mayor_saldos WHERE caja_mayor_id = 2 AND moneda_id = 1`)).s);
  const cajaBTodas = async () => Number((await q1(`SELECT COALESCE(SUM(saldo),0) AS s FROM cajas_mayor_saldos`)).s);
  const bancosB = async () => Number((await q1(`SELECT COALESCE(SUM(saldo),0) AS s FROM cuentas_bancarias`)).s);
  const banco = async (id: number) => Number((await q1(`SELECT saldo FROM cuentas_bancarias WHERE id = $1`, [id])).saldo);
  const cuentaPyg = Number((await q1(`SELECT id FROM cuentas_bancarias WHERE activo AND moneda_id = 1 ORDER BY saldo DESC LIMIT 1`)).id);
  const cajaA = (monto: number) => ({ fuente: 'CAJA_MAYOR' as const, cajaMayorId: 1, monto });

  console.log('\n[1] G2b: Don Franco paga desde la Caja Mayor PRINCIPAL y desde el banco');
  const d = await tx(A, (m) => proponerDeuda(m, { empresaParId: A.par.id, rolPropio: 'ACREEDORA', tipo: 'SALDO_INICIAL', monedaIso: 'PYG', monto: 1000000, concepto: 'prueba copia DF' } as any, null));
  await entregar();
  await tx(B, (m) => confirmarDeuda(m, d.uuid, null, adminB.id));
  await entregar();
  const dB = await B.ds.getRepository(RedDeuda).findOneOrFail({ where: { uuid: d.uuid } });
  ok(dB.estado === 'APLICADO' && dB.cuentaPorPagarId != null, 'deuda aplicada en Don Franco con su CxP', dB.estado);
  const pagado = async () => Number((await B.ds.getRepository(CuentaPorPagar).findOneOrFail({ where: { id: dB.cuentaPorPagarId! } as any })).montoPagado);
  let c0 = await cajaB();
  const p1 = await tx(B, (m) => registrarPago(m, d.uuid, null, { fuente: 'CAJA_MAYOR', cajaMayorId: 2, monto: 300000 } as any, adminB.id));
  ok(await cajaB() === c0 - 300000, 'Caja Mayor PRINCIPAL (₲) egresa 300.000', { antes: c0, despues: await cajaB() });
  ok(await pagado() === 300000, 'la CxP de la deuda baja 300.000');
  await entregar();
  await tx(A, (m) => conciliarMov(m, p1.uuid, cajaA(300000), null, null));
  await entregar();
  ok((await mov(B, p1.uuid)).estado === 'CONCILIADO', 'la otra empresa concilia y Don Franco lo ve CONCILIADO');
  const b0 = await banco(cuentaPyg);
  const p2 = await tx(B, (m) => registrarPago(m, d.uuid, null, { fuente: 'BANCO', cuentaBancariaId: cuentaPyg, monto: 200000 } as any, adminB.id));
  ok(Math.round(await banco(cuentaPyg)) === Math.round(b0 - 200000), `cuenta bancaria ${cuentaPyg} egresa 200.000`, { antes: b0, despues: await banco(cuentaPyg) });
  await entregar();
  await tx(A, (m) => conciliarMov(m, p2.uuid, cajaA(200000), null, null));
  await entregar();
  ok((await mov(B, p2.uuid)).estado === 'CONCILIADO' && await pagado() === 500000, 'pago por banco conciliado; CxP pagada 500.000');
  c0 = await cajaB();
  const p3 = await tx(B, (m) => registrarPago(m, d.uuid, null, { fuente: 'CAJA_MAYOR', cajaMayorId: 2, monto: 100000 } as any, adminB.id));
  await entregar();
  await tx(A, (m) => rechazarMov(m, p3.uuid, 'no entró', null));
  await entregar();
  await tx(B, (m) => pedirAnulacionMov(m, p3.uuid, 'no salió', adminB.id));
  await entregar();
  ok((await mov(B, p3.uuid)).estado === 'ANULADO' && await cajaB() === c0 && await pagado() === 500000, 'pago rechazado y anulado: caja y CxP repuestas', { e: (await mov(B, p3.uuid)).estado, caja: await cajaB(), c0 });

  // G4 v2: el cierre por lote se eliminó. El cierre venta por venta (VENTA_CONVENIO, CIERRE_PERIODO, deuda CONVENIO
  // única y CONVENIO_RED en la liquidación) se prueba en el e2e nuevo de la red de convenios venta por venta.

  ok(Number((await q1('SELECT count(*) AS n FROM ventas')).n) === ventas0, 'ninguna venta real cambió de cantidad');

  await dsA.destroy(); await dsB.destroy();
  console.log(`\n[red-copia-df] ${passed} ok, ${failed} fallas`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
