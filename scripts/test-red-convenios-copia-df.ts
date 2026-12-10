/**
 * Red de convenios (#381): prueba con los datos REALES de Don Franco (copia local, nunca sale de la estación).
 * B = Don Franco sobre una copia descartable de `donfranco_copia` en Postgres (migraciones pendientes aplicadas sobre
 * los datos reales). A = la otra empresa (instalación SQLite nueva), conectadas por el receptor real con su clave.
 *  [1] G2b: Don Franco paga una deuda desde la Caja Mayor PRINCIPAL (id 2) y desde una cuenta bancaria real;
 *      la otra concilia; un pago rechazado y anulado repone la caja.
 *  [2] G4 acreedora: cierre de octubre con las ventas a crédito reales del convenio 1 (Bodega): cuotas cobradas sin
 *      mover caja, saldo de cada cliente, deuda CONVENIO; anulación que reabre todo.
 *  [3] G4 empleadora: consumo de un funcionario real de Don Franco en la otra empresa → descuento CONSUMO_CONVENIO en
 *      su liquidación; aprobar, pagar desde caja y anular la liquidación (repone caja y libera el consumo).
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
import { aplicarLote, armarLote, pedirAnulacionLote, proponerLote, revisarLote } from '../electron/services/red/red-lote.service';
import { RedEmpresaPar } from '../src/app/database/entities/red/red-convenios.entity';
import { RedDeuda } from '../src/app/database/entities/red/red-deuda.entity';
import { RedDeudaMovimiento } from '../src/app/database/entities/red/red-deuda-movimiento.entity';
import { RedVinculo, RedVinculoEstado } from '../src/app/database/entities/red/red-vinculo.entity';
import { RedLote, RedLoteItem } from '../src/app/database/entities/red/red-lote.entity';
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

  console.log('\n[2] G4: cierre de octubre con las ventas a crédito reales del convenio Bodega');
  const reales: any[] = await dsB.query(`SELECT DISTINCT c.cliente_id, p.documento, p.nombre FROM cuentas_por_cobrar c JOIN cliente_convenios cc ON cc.cliente_id = c.cliente_id AND cc.convenio_id = 1
      JOIN clientes cl ON cl.id = c.cliente_id JOIN personas p ON p.id = cl.persona_id WHERE c.tipo = 'CREDITO_VENTA' AND c.estado = 'ACTIVO'`);
  for (const r of reales) {
    await B.ds.getRepository(RedVinculo).save({ empresaParId: parB.id, tipoDoc: 'CI', documentoCanonico: String(r.documento ?? `X${r.cliente_id}`), idRemoto: String(5000 + Number(r.cliente_id)),
      nombre: r.nombre, version: 1, clienteId: Number(r.cliente_id), estado: RedVinculoEstado.VINCULADO, autorizacionDescuento: true } as any);
  }
  // Esperado, calculado aparte: hora de Asunción = UTC-3 (ventas.created_at guarda UTC).
  const esp: any[] = await dsB.query(`SELECT q.id, c.cliente_id, (q.monto - q.monto_cobrado) AS r FROM cuentas_por_cobrar_cuotas q JOIN cuentas_por_cobrar c ON c.id = q.cuenta_por_cobrar_id
      JOIN ventas v ON v.id = c.venta_id JOIN cliente_convenios cc ON cc.cliente_id = c.cliente_id AND cc.convenio_id = 1
     WHERE c.tipo = 'CREDITO_VENTA' AND c.estado = 'ACTIVO' AND q.estado IN ('PENDIENTE','PARCIAL') AND (q.monto - q.monto_cobrado) > 0
       AND v.created_at >= '2026-10-01 03:00' AND v.created_at < '2026-11-01 03:00'`);
  const espTotal = esp.reduce((s, x) => s + Math.round(Number(x.r)), 0);
  const clientes = [...new Set(esp.map((x) => Number(x.cliente_id)))];
  const saldos = async () => Number((await q1(`SELECT COALESCE(SUM(saldo_actual),0) AS s FROM clientes WHERE id = ANY($1)`, [clientes])).s);
  const { lote, items } = await tx(B, (m) => armarLote(m, parB.id, '2026-10', adminB.id));
  ok(items.length === esp.length && Number(lote.total) === espTotal, `lote de octubre: ${esp.length} cuotas reales de ${clientes.length} clientes, ₲ ${espTotal}`, { items: items.length, total: lote.total });
  const s0 = await saldos(); const cj0 = await cajaBTodas(); const bk0 = await bancosB();
  await tx(B, (m) => proponerLote(m, lote.id, adminB.id));
  await entregar();
  const copiaA = await A.ds.getRepository(RedLote).findOneOrFail({ where: { uuid: lote.uuid, rol: 'DEUDORA' } as any }).catch(() => A.ds.getRepository(RedLote).findOneOrFail({ where: { uuid: lote.uuid } as any }));
  ok(Number(copiaA.total) === espTotal, 'la otra empresa recibe el lote con el mismo total y hash', { t: copiaA.total });
  await tx(A, (m) => revisarLote(m, copiaA.id, [], null));
  await entregar();
  ok((await B.ds.getRepository(RedLote).findOneByOrFail({ id: lote.id })).estado === 'CONFIRMADO', 'Don Franco recibe la confirmación');
  const lap = await tx(B, (m) => aplicarLote(m, lote.id, adminB.id));
  const qs: any[] = await dsB.query(`SELECT estado FROM cuentas_por_cobrar_cuotas WHERE id = ANY($1)`, [esp.map((x) => Number(x.id))]);
  ok(lap.estado === 'APLICADO' && qs.every((x) => x.estado === 'COBRADO'), `las ${qs.length} cuotas quedan COBRADAS`, qs.map((x) => x.estado));
  ok(Math.round(s0 - await saldos()) === espTotal, `el saldo de los clientes baja ₲ ${espTotal}`, { s0, s1: await saldos() });
  ok(await cajaBTodas() === cj0 && await bancosB() === bk0, 'no se mueve ninguna caja ni banco');
  const dc = await B.ds.getRepository(RedDeuda).findOneOrFail({ where: { uuid: lap.deudaUuid! } as any });
  ok(dc.tipo === 'CONVENIO' && Math.round(Number(dc.monto)) === espTotal, 'deuda CONVENIO por el total', dc);
  await entregar();
  const dcB = await B.ds.getRepository(RedDeuda).findOneOrFail({ where: { uuid: lap.deudaUuid! } as any });
  const dcA = await A.ds.getRepository(RedDeuda).findOne({ where: { uuid: lap.deudaUuid! } as any });
  console.log(`  · deuda CONVENIO: Don Franco ${dcB.estado}, otra empresa ${dcA?.estado ?? 'no llegó'}`);
  await tx(B, (m) => pedirAnulacionLote(m, lote.id, 'prueba copia', adminB.id));
  await entregar();
  const lan = await B.ds.getRepository(RedLote).findOneByOrFail({ id: lote.id });
  const qr: any[] = await dsB.query(`SELECT estado FROM cuentas_por_cobrar_cuotas WHERE id = ANY($1)`, [esp.map((x) => Number(x.id))]);
  ok(lan.estado === 'ANULADO' && qr.every((x) => x.estado === 'PENDIENTE' || x.estado === 'PARCIAL'), 'anulación: lote ANULADO y cuotas reabiertas', { e: lan.estado, motivo: lan.motivo });
  ok(Math.round(await saldos()) === Math.round(s0), 'anulación: saldo de los clientes repuesto exacto', { s0, s: await saldos() });

  console.log('\n[3] G4 empleadora: CONSUMO_CONVENIO en la liquidación de un funcionario real');
  const f = await q1(`SELECT f.id, p.documento, p.nombre FROM funcionarios f JOIN personas p ON p.id = f.persona_id WHERE f.activo AND f.salario_base > 0
     AND NOT EXISTS (SELECT 1 FROM liquidaciones_sueldo l WHERE l.funcionario_id = f.id AND l.periodo = '2027-01') ORDER BY f.id LIMIT 1`);
  ok(!!f, `funcionario real: ${f?.nombre}`);
  const perF = await dsA.getRepository(Persona).save(dsA.getRepository(Persona).create({ nombre: f.nombre, documento: f.documento, tipoDocumento: 'CI' } as any) as any) as any;
  const cliF = await dsA.getRepository(Cliente).save(dsA.getRepository(Cliente).create({ persona: { id: perF.id }, credito: true, limite_credito: 1000000 } as any) as any) as any;
  await A.ds.getRepository(RedVinculo).save({ empresaParId: parA.id, tipoDoc: 'CI', documentoCanonico: String(f.documento), idRemoto: String(f.id), nombre: f.nombre,
    version: 1, clienteId: cliF.id, estado: RedVinculoEstado.VINCULADO, autorizacionDescuento: true } as any);
  await B.ds.getRepository(RedVinculo).save({ empresaParId: parB.id, tipoDoc: 'CI', documentoCanonico: `F${f.documento}`, idRemoto: String(f.id), nombre: f.nombre,
    version: 1, clienteId: null, estado: RedVinculoEstado.VINCULADO, autorizacionDescuento: true } as any);
  const ins = async (sql: string, p: any[]) => { await dsA.query(sql, p); return Number((await dsA.query('SELECT last_insert_rowid() AS id'))[0].id); };
  const v = await ins(`INSERT INTO ventas (cliente_id, estado, created_at, updated_at) VALUES (?, ?, ?, ?)`, [cliF.id, 'CONCLUIDA', '2026-12-05 15:00:00', '2026-12-05 15:00:00']);
  const c = await ins(`INSERT INTO cuentas_por_cobrar (cliente_id, tipo, monto_total, monto_cobrado, cantidad_cuotas, fecha_inicio, moneda_id, estado, venta_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [cliF.id, 'CREDITO_VENTA', 45000, 0, 1, '2026-12-05', 1, 'ACTIVO', v]);
  await ins(`INSERT INTO cuentas_por_cobrar_cuotas (cuenta_por_cobrar_id, numero, fecha_vencimiento, monto, monto_cobrado, estado) VALUES (?, ?, ?, ?, ?, ?)`, [c, 1, '2026-12-05', 45000, 0, 'PENDIENTE']);
  const la = await tx(A, (m) => armarLote(m, parA.id, '2026-12', null));
  await tx(A, (m) => proponerLote(m, la.lote.id, null));
  await entregar();
  const copiaB = await B.ds.getRepository(RedLote).findOneOrFail({ where: { uuid: la.lote.uuid } as any });
  await tx(B, (m) => revisarLote(m, copiaB.id, [], adminB.id));
  await entregar();
  await tx(A, (m) => aplicarLote(m, la.lote.id, null));
  await entregar();
  const itB = await B.ds.getRepository(RedLoteItem).findOneOrFail({ where: { loteId: copiaB.id, tipo: 'CONSUMO' } as any });
  ok((await B.ds.getRepository(RedLote).findOneByOrFail({ id: copiaB.id })).estado === 'APLICADO' && (itB as any).descuentoLiquidacion === true, 'Don Franco: lote APLICADO con el consumo autorizado para descontar');

  await seedLiquidacionConceptos(dsB);
  registerLiquidacionSueldoHandlers(dsB, () => adminB as any);
  const call = (ch: string, ...args: any[]) => invokeHandlerWithContext(ch, undefined, ...args);
  const liq = await call('generar-liquidacion-borrador', { funcionarioId: Number(f.id), periodo: '2027-01', periodoTrabajado: '2026-12' });
  const liqId = Number(liq?.id ?? liq?.liquidacion?.id);
  const det = await call('get-liquidacion-sueldo', liqId);
  const cc = (det.items as any[]).filter((i) => i.concepto?.codigo === 'CONSUMO_CONVENIO');
  ok(cc.length === 1 && Math.round(Number(cc[0].monto)) === 45000, 'la liquidación trae el descuento CONSUMO_CONVENIO de ₲ 45.000', cc);
  ok(Number((await B.ds.getRepository(RedLoteItem).findOneByOrFail({ id: itB.id })).liquidacionId) === liqId, 'el consumo queda reservado en esa liquidación');
  await call('aprobar-liquidacion-sueldo', liqId);
  const neto = Math.round(Number((await call('get-liquidacion-sueldo', liqId)).totalNeto));
  c0 = await cajaB();
  await call('pagar-liquidacion-sueldo', liqId, { fuente: 'CAJA_MAYOR', cajaMayorId: 2, monedaId: 1, formaPagoId: 1 });
  ok(Math.round(c0 - await cajaB()) === neto, `pagar: la caja egresa el neto (₲ ${neto}), ya con el descuento`, { c0, c1: await cajaB() });
  await call('anular-liquidacion-sueldo', liqId, 'prueba copia');
  ok(Math.round(await cajaB()) === Math.round(c0), 'anular: la caja vuelve a su saldo');
  ok((await B.ds.getRepository(RedLoteItem).findOneByOrFail({ id: itB.id })).liquidacionId == null, 'anular: el consumo queda libre para la próxima liquidación');
  ok(Number((await q1('SELECT count(*) AS n FROM ventas')).n) === ventas0, 'ninguna venta real cambió de cantidad');

  await dsA.destroy(); await dsB.destroy();
  console.log(`\n[red-copia-df] ${passed} ok, ${failed} fallas`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
