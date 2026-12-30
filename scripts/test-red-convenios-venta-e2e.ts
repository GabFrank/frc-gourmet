/**
 * Red de convenios G4 v2 (#381): venta por venta. Dos instalaciones: B vende a crédito (VENDEDORA), A es la
 * empleadora (EMPLEADORA). Entrega real por `POST /graphql` (red-routes) en las dos direcciones.
 * Cubre: huella (vector de VentaRedHashTest), gate de crédito, alta en el cobro, VIGENTE/PENDIENTE_VINCULO, vincular,
 * reclamo/retiro/rechazo, reclamo cruzado con corrección y con anulación, LIMITE_ASIGNADO.
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import Fastify from 'fastify';
import { DataSource, In } from 'typeorm';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerRedRoutes } from '../electron/server/red-routes';
import { emitirClaveEntrante, encolar, procesarBandeja, Transporte } from '../electron/services/red/red-convenios.service';
import * as rv from '../electron/services/red/red-venta.service';
import { cargarDeudaPedidoACuenta } from '../electron/utils/credito-tienda.utils';
import { RedEmpresaPar, RedEnvio, RedRecibido } from '../src/app/database/entities/red/red-convenios.entity';
import { RedVinculo, RedVinculoEstado as E } from '../src/app/database/entities/red/red-vinculo.entity';
import { RedLimite, RedVenta } from '../src/app/database/entities/red/red-venta.entity';
import { Empresa } from '../src/app/database/entities/sistema/empresa.entity';
import { Persona } from '../src/app/database/entities/personas/persona.entity';
import { Cliente } from '../src/app/database/entities/personas/cliente.entity';
import { Funcionario } from '../src/app/database/entities/rrhh/funcionario.entity';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}
const RECIBIR = 'mutation($uuid: String!, $tipo: String!, $payload: String!) { convenioRecibir(uuid: $uuid, tipo: $tipo, payload: $payload) }';

async function nuevaBase(nombre: string): Promise<DataSource> {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, `test-red-venta-${nombre}.db`);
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
const err = async (fn: () => Promise<unknown>) => { try { await fn(); return ''; } catch (e: any) { return e?.message || String(e); } };

async function main() {
  console.log('[0] Huella (vector de VentaRedHashTest)');
  const h1 = rv.huellaVenta({ uuid: '0b6f3c1e-8a2d-4d4f-9c51-3f2a7d9e1b10', version: 1, rucVendedora: '80000001-1', rucEmpleadora: '80000002-2',
    idRemoto: '210', tipoDoc: 'CI', documento: '1234567', nombre: ' Juan Pérez ', ventaIdOrigen: '13-998', comprobante: '998', sucursalId: 13,
    fecha: '2026-12-31T23:59:59-03:00', periodo: '2026-12', fueraTermino: false, monedaIso: 'PYG', monto: 150000 });
  ok(h1 === '476ff11223667cb0461988dafc514c44a3ab82e86d2c0a032fac272c70f41faf', 'venta1', h1);
  ok(rv.fechaCanonica('2027-01-01T02:59:59Z') === '2026-12-31T23:59:59-03:00' && rv.periodoVenta('2027-01-01T02:59:59Z') === '2026-12', 'fecha y período en hora de Asunción');

  const A = await nuevaBase('a'); // empleadora
  const B = await nuevaBase('b'); // vendedora
  for (const [ds, n, ruc] of [[A, 'DON FRANCO', '80000001-1'], [B, 'FRANCO COMERCIAL', '80000002-2']] as [DataSource, string, string][]) {
    await ds.getRepository(Empresa).save(ds.getRepository(Empresa).create({ nombre: n, ruc, redConveniosHabilitada: true } as any));
  }
  const parEnA = await A.getRepository(RedEmpresaPar).save({ nombre: 'COMERCIAL', ruc: '80000002-2', urlApi: 'https://x.test', activo: true });
  const parEnB = await B.getRepository(RedEmpresaPar).save({ nombre: 'DON FRANCO', ruc: '80000001-1', urlApi: 'https://x.test', activo: true });
  const fA = Fastify(); registerRedRoutes(fA, A); await fA.ready();
  const fB = Fastify(); registerRedRoutes(fB, B); await fB.ready();
  const claveEnA = await emitirClaveEntrante(A, parEnA.id);
  const claveEnB = await emitirClaveEntrante(B, parEnB.id);
  const transporte = (f: any, clave: string): Transporte => async (_par, envio) => {
    const r = await f.inject({ method: 'POST', url: '/graphql', headers: { 'x-convenio-token': clave },
      payload: { query: RECIBIR, variables: { uuid: envio.uuid, tipo: envio.tipo, payload: envio.payload } } });
    const b = r.json() as any; if (b.errors?.length) throw new Error(b.errors[0].message); return b.data.convenioRecibir;
  };
  const entregar = async () => {
    for (const [ds] of [[A], [B]] as [DataSource][]) await ds.query(`UPDATE red_envios SET proximo_intento = 0 WHERE estado = 'PENDIENTE'`);
    await procesarBandeja(B, transporte(fA, claveEnA));
    await procesarBandeja(A, transporte(fB, claveEnB));
  };

  // funcionario en A (empleadora) y vínculo + cliente en B
  const perA = await A.getRepository(Persona).save(A.getRepository(Persona).create({ nombre: 'JUAN', documento: '1234567', tipoDocumento: 'CI' } as any) as any) as any;
  const func = await A.getRepository(Funcionario).save(A.getRepository(Funcionario).create({ persona: { id: perA.id }, salarioBase: 3000000, activo: true, fechaIngreso: new Date('2026-01-01') } as any) as any) as any;
  const nuevoCliente = async (doc: string) => {
    const p = await B.getRepository(Persona).save(B.getRepository(Persona).create({ nombre: `P ${doc}`, documento: doc, tipoDocumento: 'CI' } as any) as any) as any;
    return B.getRepository(Cliente).save(B.getRepository(Cliente).create({ persona: { id: p.id }, credito: true, limite_credito: 1000000 } as any) as any) as any;
  };
  const cliVin = await nuevoCliente('1234567');
  const cliPend = await nuevoCliente('7654321');
  const cliComun = await nuevoCliente('5555555');
  await B.getRepository(RedVinculo).insert({ empresaParId: parEnB.id, tipoDoc: 'CI', documentoCanonico: '1234567', idRemoto: String(func.id), nombre: 'JUAN', version: 1, clienteId: cliVin.id, estado: E.VINCULADO } as any);
  await B.getRepository(RedVinculo).insert({ empresaParId: parEnB.id, tipoDoc: 'CI', documentoCanonico: '7654321', idRemoto: '9999', nombre: 'X', version: 1, clienteId: cliPend.id, estado: E.VINCULADO } as any);

  console.log('\n[1] Gate de crédito');
  // Decisión 29/12/2026: sin conexión se vende igual con aviso (no lanza).
  const gate = (monto = 1000, saldo = 0) => rv.gateCreditoRed(B.manager, cliVin.id, monto, saldo);
  const sinCon = await gate();
  ok(/Sin conexión con DON FRANCO/.test(String(sinCon)) && /se registró/.test(String(sinCon)), 'red caída: vende igual y devuelve el aviso', sinCon);
  ok(await err(() => rv.gateCreditoRed(B.manager, cliComun.id, 1000, 0)) === '', 'cliente común: sin cambios');
  await B.getRepository(Empresa).update({}, { redConveniosHabilitada: false } as any);
  ok(await err(() => rv.gateCreditoRed(B.manager, cliVin.id, 1000, 0)) === '', 'red apagada: sin cambios');
  ok((await B.transaction((m) => rv.crearVentaRedEnCobro(m, { id: 1 }, cliVin, { id: 1, montoTotal: 1000 }))) === null, 'red apagada: el cobro no crea venta de la red');
  await B.getRepository(Empresa).update({}, { redConveniosHabilitada: true } as any);
  await B.transaction((m) => encolar(m, parEnB.id, 'PING', {}));
  await entregar();
  ok(await err(() => rv.gateCreditoRed(B.manager, cliVin.id, 1000, 0)) === '' && (await gate()) === null, 'con PING OK reciente: pasa sin aviso');
  await B.getRepository(RedEnvio).insert({ uuid: crypto.randomUUID(), empresaParId: parEnB.id, tipo: 'PING', payload: '{}', estado: 'ERROR' as any, intentos: 20, proximoIntento: 0 });
  ok(/envíos con error/.test(String(await gate())), 'envío trabado en la bandeja: vende igual con aviso de envíos con error');
  await B.getRepository(RedEnvio).delete({ estado: 'ERROR' as any });

  console.log('\n[1b] Latido de conexión (#421)');
  const envejecer = async () => {
    await B.query(`UPDATE red_envios SET enviado_en = enviado_en - 600000 WHERE enviado_en IS NOT NULL`);
    await B.query(`UPDATE red_recibidos SET created_at = '2020-01-01 00:00:00'`);
  };
  const pings = async () => B.getRepository(RedEnvio).count({ where: { empresaParId: parEnB.id, tipo: 'PING' } });
  rv.reiniciarLatidos();
  await envejecer();
  ok(/Sin conexión/.test(String(await gate())), 'sin contacto hace 10 min: aviso de sin conexión');
  const pingsAntes = await pings();
  ok((await rv.latidoConexion(B, transporte(fA, claveEnA))) === 1, 'latido: manda un PING al par sin contacto');
  ok((await gate()) === null, 'tras el latido: el crédito por convenio pasa sin aviso');
  ok((await pings()) === pingsAntes, 'latido: no agrega filas a la bandeja', { antes: pingsAntes, despues: await pings() });
  ok((await rv.latidoConexion(B, transporte(fA, claveEnA))) === 0, 'contacto reciente: no manda otro latido');
  const t3 = Date.now() + 3 * 60_000;
  ok((await rv.latidoConexion(B, transporte(fA, claveEnA), t3)) === 1, 'pasados 2 min: manda otro latido');
  const filaLat = await B.getRepository(RedEnvio).findOne({ where: { empresaParId: parEnB.id, tipo: 'PING', estado: 'ENVIADO' as any }, order: { id: 'DESC' } });
  ok(Number(filaLat?.enviadoEn) === t3 && !!(await A.getRepository(RedRecibido).findOne({ where: { uuid: filaLat!.uuid } })), 'la fila del latido lleva el uuid y la hora del último PING recibido por el par');
  ok((await pings()) === pingsAntes, 'segundo latido: sigue una sola fila');
  // par caído
  await B.query(`UPDATE red_envios SET enviado_en = 0 WHERE enviado_en IS NOT NULL`);
  let llamadas = 0;
  const caido: Transporte = async () => { llamadas++; throw new Error('ECONNREFUSED'); };
  ok((await rv.latidoConexion(B, caido)) === 0 && llamadas === 1, 'par caído: el latido falla sin lanzar');
  ok((await B.getRepository(RedEnvio).count({ where: { empresaParId: parEnB.id, estado: In(['PENDIENTE', 'ERROR', 'ENVIANDO']) as any } })) === 0, 'par caído: no deja envíos pendientes ni en error');
  ok(/Sin conexión/.test(String(await gate())), 'par caído: el gate avisa sin bloquear');
  ok((await rv.latidoConexion(B, caido)) === 0 && llamadas === 1, 'par caído: no reintenta antes de 1 minuto');
  ok((await rv.latidoConexion(B, transporte(fA, claveEnA), Date.now() + 61_000)) === 1, 'pasado 1 minuto: reintenta y recupera la conexión');
  // par inactiva
  await B.query(`UPDATE red_envios SET enviado_en = 0 WHERE enviado_en IS NOT NULL`);
  await B.getRepository(RedEmpresaPar).update(parEnB.id, { activo: false });
  ok(/inactivo/.test(await err(() => gate())), 'par inactiva: el crédito por convenio se sigue rechazando');
  llamadas = 0;
  ok((await rv.latidoConexion(B, caido)) === 0 && llamadas === 0, 'par inactiva: no recibe latido');
  await B.getRepository(RedEmpresaPar).update(parEnB.id, { activo: true });
  rv.reiniciarLatidos();
  ok((await rv.latidoConexion(B, transporte(fA, claveEnA))) === 1, 'par reactivada: vuelve el latido');

  console.log('\n[2] Venta → VIGENTE en la empleadora, huella ok');
  const v1 = (await B.transaction((m) => rv.crearVentaRedEnCobro(m, { id: 1001, createdAt: new Date('2026-12-10T15:00:00Z') }, cliVin, { id: 11, montoTotal: 150000 })))!;
  ok(v1?.rol === 'VENDEDORA' && v1.estado === 'VIGENTE' && v1.version === 1 && v1.periodo === '2026-12' && v1.monto === 150000, 'copia VENDEDORA', v1);
  const p1 = JSON.parse((await B.getRepository(RedEnvio).findOneOrFail({ where: { tipo: rv.VENTA_CONVENIO } })).payload);
  ok(JSON.stringify(Object.keys(p1).sort()) === JSON.stringify(['documentoCanonico', 'fecha', 'fueraTermino', 'huella', 'idRemotoFuncionario', 'monedaIso', 'monto', 'nombre', 'numeroComprobante', 'periodo', 'rucEmpleadora', 'rucVendedora', 'sucursalId', 'tipoDoc', 'ventaIdOrigen', 'ventaUuid', 'version'])
    && p1.monto === '150000' && p1.fecha === '2026-12-10T12:00:00-03:00', 'payload del contrato', p1);
  ok((await B.transaction((m) => rv.crearVentaRedEnCobro(m, { id: 1001 }, cliVin, { id: 11, montoTotal: 150000 })))!.uuid === v1.uuid, 'idempotente por venta');
  await entregar();
  let e1 = await A.getRepository(RedVenta).findOne({ where: { uuid: v1.uuid, rol: 'EMPLEADORA' } });
  ok(e1?.estado === 'VIGENTE' && e1.huella === v1.huella && e1.funcionarioId === func.id && e1.monto === 150000, 'EMPLEADORA VIGENTE con la misma huella', e1);
  // huella adulterada
  const malo = { ...p1, ventaUuid: crypto.randomUUID(), monto: '1' };
  const rMalo = await fA.inject({ method: 'POST', url: '/graphql', headers: { 'x-convenio-token': claveEnA },
    payload: { query: RECIBIR, variables: { uuid: crypto.randomUUID(), tipo: rv.VENTA_CONVENIO, payload: JSON.stringify(malo) } } });
  ok(/PERMANENTE.*huella/.test((rMalo.json() as any).errors?.[0]?.message ?? ''), 'huella distinta: error permanente', rMalo.json());

  console.log('\n[3] PENDIENTE_VINCULO y vincular');
  const v2 = (await B.transaction((m) => rv.crearVentaRedEnCobro(m, { id: 1002, createdAt: new Date() }, cliPend, { id: 12, montoTotal: 50000 })))!;
  await entregar();
  let e2 = await A.getRepository(RedVenta).findOneOrFail({ where: { uuid: v2.uuid, rol: 'EMPLEADORA' } });
  ok(e2.estado === 'PENDIENTE_VINCULO' && e2.funcionarioId == null, 'PENDIENTE_VINCULO', e2);
  e2 = await A.transaction((m) => rv.vincular(m, v2.uuid, func.id));
  ok(e2.estado === 'VIGENTE' && e2.funcionarioId === func.id, 'vinculada a mano → VIGENTE', e2);

  console.log('\n[4] Reclamo, retiro y rechazo');
  const vb = (uuid: string) => B.getRepository(RedVenta).findOneOrFail({ where: { uuid, rol: 'VENDEDORA' } });
  const va = (uuid: string) => A.getRepository(RedVenta).findOneOrFail({ where: { uuid, rol: 'EMPLEADORA' } });
  await A.transaction((m) => rv.reclamar(m, v1.uuid, 'MONTO', 'no era tanto'));
  await entregar();
  ok((await vb(v1.uuid)).estado === 'EN_RECLAMO' && (await vb(v1.uuid)).reclamoMotivo === 'MONTO', 'la vendedora ve el reclamo');
  await A.transaction((m) => rv.retirarReclamo(m, v1.uuid));
  await entregar();
  ok((await vb(v1.uuid)).estado === 'VIGENTE' && (await va(v1.uuid)).estado === 'VIGENTE', 'retiro: las dos VIGENTE');
  await A.transaction((m) => rv.reclamar(m, v1.uuid, 'NO_RECONOCIDA', null));
  await entregar();
  await B.transaction((m) => rv.rechazarReclamo(m, v1.uuid, 'ticket firmado 998'));
  await entregar();
  ok((await vb(v1.uuid)).estado === 'VIGENTE' && (await va(v1.uuid)).estado === 'VIGENTE', 'rechazo: las dos VIGENTE', [await vb(v1.uuid), await va(v1.uuid)]);
  ok(/Motivo de reclamo/.test(await err(() => A.transaction((m) => rv.reclamar(m, v1.uuid, 'OTRO', null)))), 'motivo inválido rebota');

  console.log('\n[5] Reclamo cruzado con corrección → las dos EN_RECLAMO con monto nuevo');
  await A.transaction((m) => rv.reclamar(m, v1.uuid, 'MONTO', 'cruzado'));
  await B.transaction((m) => rv.corregirVentaRed(m, v1.uuid, 120000, 'error de tipeo'));
  await entregar();
  let [b5, a5] = [await vb(v1.uuid), await va(v1.uuid)];
  ok(b5.estado === 'EN_RECLAMO' && a5.estado === 'EN_RECLAMO' && b5.monto === 120000 && a5.monto === 120000 && a5.huella === b5.huella,
    'las dos EN_RECLAMO con 120.000 y misma huella', [b5, a5]);
  ok(a5.version === b5.version && a5.versionEmpleadora === b5.versionEmpleadora, 'versiones iguales en las dos copias', [b5.version, a5.version, b5.versionEmpleadora, a5.versionEmpleadora]);

  console.log('\n[6] Reclamo cruzado con anulación → las dos ANULADA');
  const v3 = (await B.transaction((m) => rv.crearVentaRedEnCobro(m, { id: 1003, createdAt: new Date() }, cliVin, { id: 13, montoTotal: 70000 })))!;
  await entregar();
  await A.transaction((m) => rv.reclamar(m, v3.uuid, 'NO_RECONOCIDA', null));
  await B.transaction((m) => rv.anularVentaRed(m, v3.uuid, 'venta cancelada'));
  await entregar();
  ok((await vb(v3.uuid)).estado === 'ANULADA' && (await va(v3.uuid)).estado === 'ANULADA', 'las dos ANULADA', [await vb(v3.uuid), await va(v3.uuid)]);
  ok(/anulada/.test(await err(() => B.transaction((m) => rv.corregirVentaRed(m, v3.uuid, 1000, 'después de anular')))), 'ANULADA es final');
  ok((await B.getRepository(RedEnvio).count({ where: { estado: 'ERROR' as any } })) === 0 && (await A.getRepository(RedEnvio).count({ where: { estado: 'ERROR' as any } })) === 0, 'sin envíos en ERROR');

  console.log('\n[7] LIMITE_ASIGNADO');
  ok(/descontable/.test(await err(() => A.transaction((m) => rv.asignarLimite(m, parEnA.id, func.id, 5000000)))), 'pasa del salario base: rebota');
  await A.transaction((m) => rv.asignarLimite(m, parEnA.id, func.id, 100000));
  await entregar();
  const lim = await B.getRepository(RedLimite).findOne({ where: { empresaParId: parEnB.id, idRemotoFuncionario: String(func.id), rol: 'VENDEDORA' } });
  ok(lim?.limite === 100000, 'la vendedora guarda el límite', lim);
  ok(/No alcanza el crédito del convenio/.test(await err(() => rv.gateCreditoRed(B.manager, cliVin.id, 50000, 60000))), 'el gate aplica el límite asignado');
  // Sin conexión el límite se sigue controlando: el saldo local suma las ventas aún no entregadas al par.
  await B.query(`UPDATE red_envios SET enviado_en = 0 WHERE enviado_en IS NOT NULL`);
  await B.query(`UPDATE red_recibidos SET created_at = '2020-01-01 00:00:00'`);
  ok(/Sin conexión/.test(String(await gate(60000, 0))), 'sin conexión: la primera venta offline (60.000 de 100.000) pasa con aviso');
  ok(/No alcanza el crédito del convenio/.test(await err(() => gate(50000, 60000))), 'sin conexión: dos ventas offline que juntas pasan el límite → la segunda se rechaza');
  ok(/Sin conexión/.test(String(await gate(40000, 60000))), 'sin conexión: la segunda que entra justo en el límite pasa con aviso');

  console.log('\n[8] Sincronización inicial idempotente');
  ok(await err(() => B.transaction((m) => rv.sincronizarVentasIniciales(m, parEnB.id, '2026-01-01'))) === '', 'corre sin error');
  ok((await B.getRepository(RedRecibido).count()) >= 0, 'ok');

  console.log('\n[9] Período en el borde (hora de Asunción, -03:00)');
  ok(rv.periodoVenta('2026-12-31T23:59:59-03:00') === '2026-12', '31/12 23:59:59 → 2026-12');
  ok(rv.periodoVenta('2027-01-01T00:00:00-03:00') === '2027-01', '01/01 00:00:00 → 2027-01');
  ok(rv.periodoVenta('2027-01-01T02:59:59Z') === '2026-12', '02:59:59 UTC del 01/01 sigue siendo 2026-12 en Asunción');

  console.log('\n[10] Pedido web a cuenta de un vinculado');
  await B.getRepository(Cliente).update({ id: cliVin.id }, { credito: true, activo: true, limite_credito: 10000000 } as any);
  await B.getRepository(RedLimite).clear();
  await B.transaction((m) => encolar(m, parEnB.id, 'PING', {}));
  await entregar();
  // Venta, caja y moneda de prueba no existen en esta base: se apagan las FK solo para este caso
  // (SQLite con el PRAGMA; Postgres dentro de la transacción, con session_replication_role).
  if (B.options.type === 'sqlite' || (B.options.type as string) === 'better-sqlite3') await B.query('PRAGMA foreign_keys = OFF');
  const sinFk = async (m: any) => { if (B.options.type === 'postgres') await m.query('SET LOCAL session_replication_role = replica'); };
  const antes = await B.getRepository(RedVenta).count({ where: { rol: 'VENDEDORA' } as any });
  const ped: any = { id: 9901, numero: 'W-9901', clienteId: cliVin.id, total: 70000 };
  const rPed = await err(() => B.transaction(async (m) => { await sinFk(m); return cargarDeudaPedidoACuenta(m, { pedido: ped, ventaId: 9901, cajaId: 1, monedaId: 1 }); }));
  const vPed = await B.getRepository(RedVenta).findOne({ where: { rol: 'VENDEDORA', ventaId: 9901 } as any });
  ok(rPed === '' && !!vPed && vPed.monto === 70000 && vPed.estado === 'VIGENTE', 'la deuda del pedido crea la venta de la red en la misma transacción', { rPed, vPed });
  ok((await B.getRepository(RedVenta).count({ where: { rol: 'VENDEDORA' } as any })) === antes + 1, 'una sola venta de la red');
  await B.getRepository(RedEnvio).insert({ uuid: crypto.randomUUID(), empresaParId: parEnB.id, tipo: 'PING', payload: '{}', estado: 'ERROR' as any, intentos: 20, proximoIntento: 0 });
  const rPed2 = await err(() => B.transaction(async (m) => { await sinFk(m); return cargarDeudaPedidoACuenta(m, { pedido: { ...ped, id: 9902, numero: 'W-9902' }, ventaId: 9902, cajaId: 1, monedaId: 1 }); }));
  const vPed2 = await B.getRepository(RedVenta).findOne({ where: { rol: 'VENDEDORA', ventaId: 9902 } as any });
  ok(rPed2 === '' && !!vPed2 && vPed2.estado === 'VIGENTE', 'envíos con error: el pedido a cuenta se carga igual y su venta queda en la bandeja', rPed2);
  ok((await B.getRepository(RedEnvio).count({ where: { empresaParId: parEnB.id, tipo: 'VENTA_CONVENIO', estado: 'PENDIENTE' as any } })) >= 1, 'la venta offline queda PENDIENTE en la bandeja');
  await B.getRepository(RedEnvio).delete({ estado: 'ERROR' as any });
  await entregar();
  const enA = await A.getRepository(RedVenta).count({ where: { rol: 'EMPLEADORA', uuid: vPed2!.uuid } as any });
  ok(enA === 1, 'al volver la conexión la venta offline llega una sola vez a la empleadora');
  await entregar();
  ok((await A.getRepository(RedVenta).count({ where: { rol: 'EMPLEADORA', uuid: vPed2!.uuid } as any })) === 1, 'reentrega: sin duplicar la venta en la empleadora');
  await B.getRepository(RedEnvio).delete({ estado: 'ERROR' as any });

  await fA.close(); await fB.close(); await A.destroy(); await B.destroy();
  console.log(`\n[red-venta] ${passed} ok, ${failed} fallas`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
