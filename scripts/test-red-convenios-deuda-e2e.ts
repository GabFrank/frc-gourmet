/**
 * Red de convenios, G2a deuda entre empresas (#381): dos instalaciones de Gourmet (A y B) hablando por el receptor
 * real (`POST /graphql` con fastify.inject), con el mismo protocolo DEUDA_* que `DeudaEmpresaService` de FRC Comercial.
 * Cubre: propuesta y confirmación (CxC + cargo en A, CxP en B), reenvío, rechazo, anulación antes y después de
 * confirmar, hash alterado, confirmación con otros datos (descuadre) y su reversión, falta de proveedor (error y
 * reintento), moneda extranjera con cotización, duplicado con «forzar», saldo y payload igual al de Comercial.
 * RED_PG_B=<base>: la instalación B corre en Postgres.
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
  const dbFile = path.join(tmpDir, `test-red-deuda-${nombre}.db`);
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
  console.log('[red-deuda] Dos instalaciones listas.');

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

  console.log('\n[1] Propuesta y confirmación: A acreedora, B deudora (saldo inicial)');
  const d1 = await tx(A, (m) => proponerDeuda(m, { empresaParId: A.par.id, rolPropio: 'ACREEDORA', tipo: 'SALDO_INICIAL',
    monedaIso: 'PYG', monto: 10421000, fechaDocumento: '2026-12-01', concepto: '  Compras de bebidas  ' }, null));
  ok(d1.estado === E.PROPUESTO && d1.concepto === 'Compras de bebidas' && d1.monto === '10421000', 'A la guarda PROPUESTO con concepto y monto canónicos', d1);
  ok(d1.hashSha256 === hashDeuda({ uuid: d1.uuid, tipo: 'SALDO_INICIAL', rucAcreedora: RUC_A, rucDeudora: RUC_B, monedaIso: 'PYG',
    monto: '10421000', fechaDocumento: '2026-12-01', concepto: 'Compras de bebidas' }), 'hash v1 igual al de Comercial');
  const p = payloadDeuda(d1);
  ok(JSON.stringify(Object.keys(p)) === JSON.stringify(['uuid', 'tipo', 'rucAcreedora', 'rucDeudora', 'monedaIso', 'monto',
    'fechaDocumento', 'fechaVencimiento', 'cuotas', 'interes', 'concepto', 'hash']), 'el payload tiene los campos de Comercial en su orden', p);
  await entregar();
  let b1 = await deuda(B, d1.uuid);
  ok(b1.estado === E.PROPUESTO && b1.propuestoPor === 'PAR' && b1.rolPropio === 'DEUDORA', 'B la recibe PROPUESTO, propuesta por la par, como deudora', b1);
  let err: any = null;
  try { await tx(A, (m) => confirmarDeuda(m, d1.uuid, null, null)); } catch (e) { err = e; }
  ok(/la propuso/.test(String(err?.message)), 'la proponente no puede confirmar', err?.message);
  await tx(B, (m) => confirmarDeuda(m, d1.uuid, null, 1));
  b1 = await deuda(B, d1.uuid);
  const cpp = await B.ds.getRepository(CuentaPorPagar).findOne({ where: { id: b1.cuentaPorPagarId! }, relations: ['proveedor'] });
  ok(b1.estado === E.APLICADO && !!cpp && Number(cpp.montoTotal) === 10421000 && cpp.proveedor?.id === B.proveedorId,
    'B aplica: CxP de 10.421.000 al proveedor-empresa', { b1, cpp });
  await entregar();
  const a1 = await deuda(A, d1.uuid);
  const cpc = await A.ds.getRepository(CuentaPorCobrar).findOne({ where: { id: a1.cuentaPorCobrarId! } });
  const cargo = await A.ds.getRepository(MovimientoCliente).findOne({ where: { cuentaPorCobrarId: a1.cuentaPorCobrarId! } as any });
  const cli = await A.ds.getRepository(Cliente).findOneOrFail({ where: { id: A.clienteId } });
  ok(a1.estado === E.APLICADO && !!cpc && Number(cpc.montoTotal) === 10421000, 'A recibe la confirmación y aplica la CxC', a1);
  ok(!!cargo && cargo.tipo === 'CARGO' && Number(cargo.monto) === 10421000 && Number(cli.saldoActual) === 10421000, 'cargo en la cuenta del cliente-empresa y su saldo', { cargo, saldo: cli.saldoActual });
  ok(JSON.stringify(await saldoDeudas(A.ds, A.par.id)) === JSON.stringify([{ monedaIso: 'PYG', saldo: '10421000' }])
    && JSON.stringify(await saldoDeudas(B.ds, B.par.id)) === JSON.stringify([{ monedaIso: 'PYG', saldo: '-10421000' }]), 'saldo por moneda: A +, B −');

  console.log('\n[2] Reenvío y propuesta repetida');
  const prop = await A.ds.getRepository(RedEnvio).findOneOrFail({ where: { tipo: 'DEUDA_PROPUESTA' } });
  ok((await tA(A.par, prop)) === 'DUPLICADO', 'reenviar el mismo mensaje → DUPLICADO');
  err = null;
  try { await tx(A, (m) => proponerDeuda(m, { empresaParId: A.par.id, rolPropio: 'ACREEDORA', tipo: 'SALDO_INICIAL', monedaIso: 'PYG', monto: 10421000, concepto: 'x' }, null)); } catch (e) { err = e; }
  ok(err == null, 'una igual ya APLICADO no frena (solo las abiertas)', err?.message);
  err = null;
  try { await tx(A, (m) => proponerDeuda(m, { empresaParId: A.par.id, rolPropio: 'ACREEDORA', tipo: 'SALDO_INICIAL', monedaIso: 'PYG', monto: 10421000, concepto: 'y' }, null)); } catch (e) { err = e; }
  ok(/forzar/.test(String(err?.message)), 'otra igual abierta pide «forzar»', err?.message);
  const forz = await tx(A, (m) => proponerDeuda(m, { empresaParId: A.par.id, rolPropio: 'ACREEDORA', tipo: 'SALDO_INICIAL', monedaIso: 'PYG', monto: 10421000, concepto: 'y', forzar: true }, null));
  ok(forz.estado === E.PROPUESTO, 'con «forzar» se propone igual');
  err = null;
  try { await tx(A, (m) => proponerDeuda(m, { empresaParId: A.par.id, rolPropio: 'ACREEDORA', tipo: 'PRESTAMO', monedaIso: 'PYG', monto: '100.5', concepto: 'z' }, null)); } catch (e) { err = e; }
  ok(/decimales/.test(String(err?.message)), 'guaraníes con decimales → error', err?.message);

  console.log('\n[3] Rechazo y anulación');
  await entregar();
  const [x1, x2] = (await B.ds.getRepository(RedDeuda).find({ where: { estado: E.PROPUESTO }, order: { id: 'ASC' } }));
  await tx(B, (m) => rechazarDeuda(m, x1.uuid, 'no corresponde', 1));
  await tx(A, (m) => pedirAnulacionDeuda(m, x2.uuid, 'cargada dos veces', null));
  await entregar();
  ok((await deuda(A, x1.uuid)).estado === E.RECHAZADO, 'rechazo de B → A la ve RECHAZADO');
  ok((await deuda(A, x2.uuid)).estado === E.ANULADO && (await deuda(B, x2.uuid)).estado === E.ANULADO, 'anulación pedida antes de confirmar → ANULADO en las dos');
  // Anulación que se cruza con la confirmación: B confirma mientras A pide anular.
  const x3 = await tx(A, (m) => proponerDeuda(m, { empresaParId: A.par.id, rolPropio: 'DEUDORA', tipo: 'PRESTAMO', monedaIso: 'PYG', monto: 500000, concepto: 'préstamo de caja' }, null));
  await entregar();
  await tx(B, (m) => confirmarDeuda(m, x3.uuid, null, 1));
  await tx(A, (m) => pedirAnulacionDeuda(m, x3.uuid, 'me arrepentí', null));
  await entregar();
  ok((await deuda(A, x3.uuid)).estado === E.APLICADO && (await deuda(B, x3.uuid)).estado === E.APLICADO,
    'si la árbitra ya confirmó, la anulación se rechaza y las dos quedan APLICADO');
  ok(!!(await deuda(A, x3.uuid)).cuentaPorPagarId && !!(await deuda(B, x3.uuid)).cuentaPorCobrarId, 'A (deudora) con CxP, B (acreedora) con CxC');

  console.log('\n[4] Hash alterado y descuadre');
  const resp = await B.f.inject({ method: 'POST', url: '/graphql', headers: { 'x-convenio-token': claveEnB },
    payload: { query: RECIBIR, variables: { uuid: '5a5a5a5a-5a5a-4a5a-8a5a-5a5a5a5a5a5a', tipo: 'DEUDA_PROPUESTA',
      payload: JSON.stringify({ ...payloadDeuda(x3), uuid: '6b6b6b6b-6b6b-4b6b-8b6b-6b6b6b6b6b6b', monto: '999' }) } } });
  ok(/PERMANENTE: El hash/.test(JSON.stringify(resp.json())), 'propuesta con hash que no coincide → error permanente');
  // B confirma algo distinto de lo que A propuso: A queda en DESCUADRE y pide revertir.
  const x4 = await tx(A, (m) => proponerDeuda(m, { empresaParId: A.par.id, rolPropio: 'ACREEDORA', tipo: 'PRESTAMO', monedaIso: 'PYG', monto: 700000, concepto: 'préstamo' }, null));
  await entregar();
  await tx(B, (m) => confirmarDeuda(m, x4.uuid, null, 1));
  await B.ds.getRepository(RedEnvio).createQueryBuilder().update().set({ payload: JSON.stringify({ uuid: x4.uuid, hash: 'f'.repeat(64) }) })
    .where('tipo = :t AND estado = :e', { t: 'DEUDA_CONFIRMADA', e: 'PENDIENTE' }).execute();
  await entregar();
  ok((await deuda(A, x4.uuid)).estado === E.DESCUADRE, 'confirmación con otro hash → DESCUADRE en A');
  await tx(A, (m) => resolverDescuadreDeuda(m, x4.uuid, 'B cargó otro monto', null));
  await entregar();
  const b4 = await deuda(B, x4.uuid);
  const cpp4 = await B.ds.getRepository(CuentaPorPagar).findOneOrFail({ where: { id: b4.cuentaPorPagarId! } });
  ok(b4.estado === E.ANULADO && cpp4.estado === 'CANCELADO' && (await deuda(A, x4.uuid)).estado === E.ANULADO,
    'B revierte (CxP cancelada) y las dos quedan ANULADO', { b4: b4.estado, cpp4: cpp4.estado });

  console.log('\n[5] Falta el proveedor, y moneda extranjera');
  await B.ds.getRepository(RedEmpresaPar).update({ id: B.par.id }, { proveedorId: null });
  const x5 = await tx(A, (m) => proponerDeuda(m, { empresaParId: A.par.id, rolPropio: 'ACREEDORA', tipo: 'PRESTAMO', monedaIso: 'USD', monto: '1500.50', concepto: 'préstamo en dólares' }, null));
  await entregar();
  await tx(B, (m) => confirmarDeuda(m, x5.uuid, null, 1));
  let b5 = await deuda(B, x5.uuid);
  ok(b5.estado === E.CONFIRMADO && /proveedor/.test(String(b5.errorAplicacion)), 'sin proveedor queda CONFIRMADO con el error a la vista', b5);
  await B.ds.getRepository(RedEmpresaPar).update({ id: B.par.id }, { proveedorId: B.proveedorId });
  await tx(B, (m) => aplicarDeuda(m, x5.uuid, null, 1));
  b5 = await deuda(B, x5.uuid);
  ok(b5.estado === E.APLICADO && b5.errorAplicacion == null, 'cargado el proveedor, «aplicar» la deja APLICADO');
  // A acreedora en USD sin cotización: queda con error; con cotización, cargo en guaraníes.
  await entregar();
  let a5 = await deuda(A, x5.uuid);
  ok(a5.estado === E.CONFIRMADO && /cotizaci/.test(String(a5.errorAplicacion)), 'acreedora en USD sin cotización → error a la vista', a5);
  await A.ds.query(`INSERT INTO monedas_cambio (moneda_origen_id, moneda_destino_id, "compraOficial", "ventaOficial", "compraLocal", "ventaLocal", activo) VALUES (2, 1, 7000, 7100, 7000, 7100, 1)`);
  await tx(A, (m) => aplicarDeuda(m, x5.uuid, null, null));
  a5 = await deuda(A, x5.uuid);
  const cargo5 = await A.ds.getRepository(MovimientoCliente).findOne({ where: { cuentaPorCobrarId: a5.cuentaPorCobrarId! } as any });
  ok(a5.estado === E.APLICADO && Number(cargo5?.monto) === 10503500, 'con cotización 7.000: cargo de ₲ 10.503.500 (1.500,50 USD)', { a5: a5.estado, cargo: cargo5?.monto });
  ok(JSON.stringify(await saldoDeudas(A.ds, A.par.id)) === JSON.stringify([{ monedaIso: 'PYG', saldo: '9921000' }, { monedaIso: 'USD', saldo: '1500.50' }]),
    'saldo por moneda en A: PYG 10.421.000 − 500.000, USD 1.500,50', await saldoDeudas(A.ds, A.par.id));

  console.log('\n[6] Corte de red');
  caido = true;
  const x6 = await tx(A, (m) => proponerDeuda(m, { empresaParId: A.par.id, rolPropio: 'ACREEDORA', tipo: 'PRESTAMO', monedaIso: 'PYG', monto: 1000, concepto: 'corte' }, null));
  await procesarBandeja(A.ds, tA);
  ok((await B.ds.getRepository(RedDeuda).count({ where: { uuid: x6.uuid } })) === 0, 'con la red caída no llega');
  caido = false;
  await entregar();
  ok((await deuda(B, x6.uuid)).estado === E.PROPUESTO, 'al volver la red llega con el reintento');

  console.log('\n[7] Pantallas (IPC): permisos');
  const users = A.ds.getRepository(Usuario);
  const admin = await users.findOneOrFail({ where: { nickname: 'admin' } });
  await users.update({ id: admin.id }, { mustChangePassword: false } as any);
  (admin as any).mustChangePassword = false;
  const persona = await A.ds.getRepository(Persona).save(A.ds.getRepository(Persona).create({ nombre: 'CAJERO', apellido: 'RED', activo: true } as any) as any) as unknown as Persona;
  const cajero = await users.save(users.create({ persona: persona as any, nickname: 'cajero_red', password: await hashPassword('x'), activo: true }));
  let actual: Usuario | null = cajero;
  registerRedConveniosHandlers(A.ds, () => actual);
  const call = (canal: string, ...args: any[]) => handlerRegistry.get(canal)!({ sender: { id: -1 } }, ...args);
  const falla = async (canal: string, ...args: any[]): Promise<string> => {
    try { await call(canal, ...args); return ''; } catch (e: any) { return e?.message || String(e); }
  };
  clearPermissionCache();
  for (const canal of ['red-convenios-deudas', 'red-convenios-deuda-proponer', 'red-convenios-deuda-confirmar',
    'red-convenios-deuda-rechazar', 'red-convenios-deuda-pedir-anulacion', 'red-convenios-deuda-aplicar', 'red-convenios-deuda-resolver-descuadre']) {
    ok(/RED_CONVENIOS/.test(await falla(canal, {})), `sin permiso de la red, ${canal} rebota`);
  }
  actual = admin; clearPermissionCache();
  ok(/No existe el proveedor/.test(await falla('red-convenios-guardar-empresa', { id: A.par.id, nombre: 'B', ruc: RUC_B, urlApi: 'https://x.test', activo: true, clienteId: A.clienteId, proveedorId: 99999 })),
    'guardar la empresa con un proveedor que no existe se rechaza');
  const g = await call('red-convenios-guardar-empresa', { id: A.par.id, nombre: 'B', ruc: RUC_B, urlApi: 'https://x.test', activo: true, clienteId: String(A.clienteId), proveedorId: A.proveedorId });
  ok(g.clienteId === A.clienteId && g.proveedorId === A.proveedorId, 'guarda el cliente y el proveedor de la empresa par', g);
  const lista = await call('red-convenios-deudas', { empresaParId: A.par.id });
  ok(lista.deudas.length === 7 && lista.saldos.length === 2, 'el administrador ve las deudas y el saldo con la empresa', { n: lista.deudas.length, s: lista.saldos });
  const nueva = await call('red-convenios-deuda-proponer', { empresaParId: A.par.id, rolPropio: 'DEUDORA', tipo: 'PRESTAMO', monedaIso: 'PYG', monto: 250000, concepto: 'desde la pantalla' });
  ok(nueva?.estado === E.PROPUESTO && nueva.usuarioId === admin.id, 'proponer desde la pantalla guarda quién la propuso', nueva);
  const deB = await tx(B, (m) => proponerDeuda(m, { empresaParId: B.par.id, rolPropio: 'ACREEDORA', tipo: 'PRESTAMO', monedaIso: 'PYG', monto: 90000, concepto: 'de B' }, null));
  await entregar();
  ok(/rechazala/.test(await falla('red-convenios-deuda-pedir-anulacion', deB.uuid, 'x')), 'pedir la anulación de una deuda que propuso la otra empresa se rechaza');
  const conf = await call('red-convenios-deuda-confirmar', deB.uuid);
  ok(conf?.estado === E.APLICADO && !!conf.cuentaPorPagarId, 'confirmar desde la pantalla la aplica (CxP en A)', conf);
  console.log('\n[8] Las cuentas de la red no se pagan ni cobran por pantallas comunes');
  const cuotaCpp = await A.ds.getRepository(CuentaPorPagarCuota).findOneOrFail({ where: { cuentaPorPagar: { id: conf.cuentaPorPagarId } } as any });
  const qr = A.ds.createQueryRunner();
  await qr.connect();
  let msg = '';
  try { await aplicarEstadoPagoCuota(qr, cuotaCpp.id, 1000, admin, A.ds); } catch (e: any) { msg = e?.message; }
  ok(msg === MENSAJE_DEUDA_RED, 'pagar la cuota de su CxP por el camino común (cuotas, lote, pago consolidado) se frena', msg);
  const montoAntes = Number(cuotaCpp.montoPagado);
  ok(Number((await A.ds.getRepository(CuentaPorPagarCuota).findOneOrFail({ where: { id: cuotaCpp.id } })).montoPagado) === montoAntes, 'y no cambia nada');
  const cuotaCpc = await A.ds.getRepository(CuentaPorCobrarCuota).findOneOrFail({ where: { cuentaPorCobrar: { id: a1.cuentaPorCobrarId } } as any });
  msg = '';
  try { await asegurarNoEsDeudaDeRed(A.ds.manager, { cpcCuotaId: cuotaCpc.id }); } catch (e: any) { msg = e?.message; }
  ok(msg === MENSAJE_DEUDA_RED, 'cobrar una cuota de su CxC también se frena', msg);
  ok((await getCuotasCobrablesCliente(A.ds.manager, A.clienteId)).length === 0, 'el cobro consolidado por convenio no toma las cuotas de la red');
  await A.ds.getRepository(RedDeuda).update({ id: a1.id }, { manualDesde: new Date().toISOString() });
  ok((await getCuotasCobrablesCliente(A.ds.manager, A.clienteId)).some((c: any) => c.cuentaPorCobrar.id === a1.cuentaPorCobrarId), 'pasada a manual, el cobro consolidado sí la toma');
  msg = '';
  try { await asegurarNoEsDeudaDeRed(A.ds.manager, { cpcCuotaId: cuotaCpc.id }); } catch (e: any) { msg = e?.message; }
  ok(msg === '', 'pasada a manual, se puede cobrar por las pantallas comunes', msg);
  await A.ds.getRepository(RedDeuda).update({ id: a1.id }, { manualDesde: null });
  await qr.release();
  const eventos = await call('red-convenios-deuda-eventos', a1.id);
  ok(eventos.map((e: any) => e.estadoHasta).join('>') === 'PROPUESTO>CONFIRMADO>APLICADO', 'historial de la deuda: PROPUESTO > CONFIRMADO > APLICADO', eventos.map((e: any) => e.estadoHasta));

  console.log('\n[9] Cada mensaje lo manda solo su rol');
  const x9 = await tx(A, (m) => proponerDeuda(m, { empresaParId: A.par.id, rolPropio: 'ACREEDORA', tipo: 'PRESTAMO', monedaIso: 'PYG', monto: 90000, concepto: 'rol' }, null));
  await entregar();
  const mandarAB = (tipo: string, payload: any, uuid: string) => B.f.inject({ method: 'POST', url: '/graphql', headers: { 'x-convenio-token': claveEnB },
    payload: { query: RECIBIR, variables: { uuid, tipo, payload: JSON.stringify(payload) } } });
  const r9 = await mandarAB('DEUDA_CONFIRMADA', { uuid: x9.uuid, hash: x9.hashSha256 }, '9c9c9c9c-9c9c-4c9c-8c9c-9c9c9c9c9c91');
  ok(/PERMANENTE/.test(JSON.stringify(r9.json())) && (await deuda(B, x9.uuid)).estado === E.PROPUESTO && !(await deuda(B, x9.uuid)).cuentaPorPagarId,
    'la proponente no puede confirmar su propia deuda en la otra empresa', r9.json());
  const r9b = await mandarAB('DEUDA_RECHAZADA', { uuid: x9.uuid, hash: x9.hashSha256 }, '9c9c9c9c-9c9c-4c9c-8c9c-9c9c9c9c9c92');
  ok(/PERMANENTE/.test(JSON.stringify(r9b.json())) && (await deuda(B, x9.uuid)).estado === E.PROPUESTO, 'ni rechazarla', r9b.json());
  await tx(B, (m) => confirmarDeuda(m, x9.uuid, null, 1));
  err = null;
  try { await tx(B, (m) => confirmarDeuda(m, x9.uuid, null, 1)); } catch (e) { err = e; }
  const cpps9 = await B.ds.query(`SELECT COUNT(*) AS n FROM red_deudas WHERE uuid = '${x9.uuid}' AND cuenta_por_pagar_id IS NOT NULL`);
  ok(err != null && Number(cpps9[0].n) === 1, 'confirmar dos veces no crea otra CxP', err?.message);
  await entregar();
  ok((await deuda(A, x9.uuid)).estado === E.APLICADO, 'la confirmación de la árbitra sí entra');

  await A.f.close(); await B.f.close();
  await dsA.destroy(); await dsB.destroy();
  console.log(`\n[red-deuda] ${passed} ok, ${failed} fallas`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
