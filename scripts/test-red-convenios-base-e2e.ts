/**
 * Red de convenios, G1 base (#381): dos instalaciones de Gourmet (A y B, SQLite) hablando por el receptor
 * real (`POST /graphql` con fastify.inject) con el mismo transporte que usa FRC Comercial.
 * Cubre: red apagada, clave inválida/revocada, operación fuera de lista blanca, ping, entrega, reenvío
 * (DUPLICADO), tipo desconocido (error permanente), caída del otro lado (reintento con espera), tope de
 * intentos, reintento manual y dos pasadas del worker a la vez (ninguna manda dos veces).
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import Fastify, { FastifyInstance } from 'fastify';
import { DataSource } from 'typeorm';

import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerRedRoutes, operacionDe } from '../electron/server/red-routes';
import {
  emitirClaveEntrante, encolar, procesarBandeja, reintentarEnvio, revocarClaveEntrante, esperaSegundos,
  MAX_INTENTOS, Transporte, RESPUESTA_DUPLICADO, registrarManejador,
} from '../electron/services/red/red-convenios.service';
import { RedEmpresaPar, RedEnvio, RedRecibido } from '../src/app/database/entities/red/red-convenios.entity';
import { Empresa } from '../src/app/database/entities/sistema/empresa.entity';
import { Usuario } from '../src/app/database/entities/personas/usuario.entity';
import { Persona } from '../src/app/database/entities/personas/persona.entity';
import { UsuarioRole } from '../src/app/database/entities/personas/usuario-role.entity';
import { NICKNAME_SISTEMA_RED } from '../electron/utils/usuario-sistema.utils';
import { hashPassword } from '../electron/utils/password.utils';
import { clearPermissionCache } from '../electron/utils/auth.utils';
import { seedPermissions } from '../electron/handlers/permissions.handler';
import { seedSystemData } from '../electron/utils/seed-system';
import { handlerRegistry } from '../electron/utils/handler-registry';
import { registerRedConveniosHandlers } from '../electron/handlers/red-convenios.handler';
import { claveSaliente } from '../electron/services/red/red-convenios.worker';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}

// Copiado tal cual de Comercial: ConvenioBandejaScheduler.RECIBIR (rama bot/ceo-frc-comercial/convenios-f4, blob 7dace9aa),
// enviado por ConvenioParCliente a <urlApi>/graphql con X-Convenio-Token; non-2xx o `errors` = falla, «PERMANENTE: » = sin reintento.
const RECIBIR = 'mutation($uuid: String!, $tipo: String!, $payload: String!) { convenioRecibir(uuid: $uuid, tipo: $tipo, payload: $payload) }';

async function nuevaBase(nombre: string): Promise<DataSource> {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, `test-red-convenios-${nombre}.db`);
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  // RED_PG_B=<base>: la instalación B (la que recibe) corre en Postgres, como el servidor de Don Franco.
  const pg = nombre === 'b' ? process.env['RED_PG_B'] : undefined;
  const ds = pg
    ? new DataSource({ ...(getDataSourceOptions(tmpDir, { type: 'postgres', host: process.env['PGHOST'] || '127.0.0.1', database: pg, username: process.env['PGUSER'] || 'postgres', password: process.env['PGPASSWORD'] || '' } as any) as any), synchronize: false, migrationsRun: false })
    : new DataSource({ ...(getDataSourceOptions(tmpDir) as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  if (pg) { await ds.query('DROP SCHEMA public CASCADE'); await ds.query('CREATE SCHEMA public'); }
  await ds.runMigrations({ transaction: 'each' });
  return ds;
}

async function main() {
  const A = await nuevaBase('a');
  const B = await nuevaBase('b');
  console.log('[red-convenios] Migraciones OK (A y B).');

  for (const [ds, nombre, ruc] of [[A, 'DON FRANCO A', '80000001-1'], [B, 'DON FRANCO B', '80000002-2']] as const) {
    await ds.getRepository(Empresa).save(ds.getRepository(Empresa).create({ nombre, ruc } as any));
  }
  const habilitar = (ds: DataSource, v: boolean) => ds.getRepository(Empresa).createQueryBuilder().update(Empresa)
    .set({ redConveniosHabilitada: v } as any).execute();

  // En A, B es empresa par (para mandarle); en B, A es empresa par (para recibirle).
  const parBenA = await A.getRepository(RedEmpresaPar).save({ nombre: 'B', ruc: '80000002-2', urlApi: 'https://b.test', activo: true });
  const parAenB = await B.getRepository(RedEmpresaPar).save({ nombre: 'A', ruc: '80000001-1', urlApi: 'https://a.test', activo: true });
  const claveDeAenB = await emitirClaveEntrante(B, parAenB.id);
  ok(claveDeAenB.startsWith('frc_cv_') && claveDeAenB.length > 40, 'la clave emitida tiene formato frc_cv_…');
  const guardada = await B.query('SELECT hash_sha256, prefijo FROM red_claves_entrantes');
  ok(!JSON.stringify(guardada).includes(claveDeAenB), 'la base guarda solo el hash, no la clave');

  const fB: FastifyInstance = Fastify();
  registerRedRoutes(fB, B);
  await fB.ready();

  const llamar = async (query: string, variables: any, clave: string | null = claveDeAenB) => {
    const res = await fB.inject({
      method: 'POST', url: '/graphql', payload: { query, variables },
      headers: clave ? { 'x-convenio-token': clave } : {},
    });
    return { status: res.statusCode, body: res.json() as any };
  };
  // Transporte como el de Comercial: error si HTTP no es 2xx o si vienen `errors`.
  let caido = false;
  const transporte: Transporte = async (_par, envio) => {
    if (caido) throw new Error('connect ECONNREFUSED');
    const r = await llamar(RECIBIR, { uuid: envio.uuid, tipo: envio.tipo, payload: envio.payload });
    if (r.status >= 300) throw new Error(`${r.status}: ${JSON.stringify(r.body)}`);
    if (r.body.errors?.length) throw new Error(r.body.errors[0].message);
    return r.body.data.convenioRecibir;
  };

  console.log('\n[1] Lista blanca de operaciones');
  ok(operacionDe(RECIBIR) === 'convenioRecibir', 'acepta la mutation de Comercial tal cual');
  ok(operacionDe('{ convenioPing { nombre ruc versionContrato empresaParId } }') === 'convenioPing', 'acepta convenioPing');
  ok(operacionDe('mutation { convenioRecibir(uuid:"x",tipo:"PING",payload:"") convenioOtra }') === null, 'rechaza dos campos raíz');
  ok(operacionDe('{ usuarios { id password } }') === null, 'rechaza cualquier otra consulta');
  ok(operacionDe('query { convenioRecibir }') === null, 'convenioRecibir solo como mutation');

  console.log('\n[2] Red apagada');
  let r = await llamar(RECIBIR, { uuid: '11111111-1111-4111-8111-111111111111', tipo: 'PING', payload: '' });
  ok(r.status === 404, 'con la red apagada el receptor responde 404', r);
  ok((await B.getRepository(RedRecibido).count()) === 0, 'y no registra nada');

  await habilitar(B, true);
  console.log('\n[3] Claves');
  r = await llamar(RECIBIR, { uuid: '11111111-1111-4111-8111-111111111111', tipo: 'PING', payload: '' }, null);
  ok(r.status === 401, 'sin clave → 401');
  r = await llamar(RECIBIR, { uuid: '11111111-1111-4111-8111-111111111111', tipo: 'PING', payload: '' }, 'frc_cv_inventada');
  ok(r.status === 401, 'clave inventada → 401');
  r = await llamar('{ __schema { types { name } } }', {});
  ok(r.status === 400 && /PERMANENTE/.test(r.body.errors?.[0]?.message), 'introspección u otra operación → error permanente', r);

  console.log('\n[4] Ping');
  r = await llamar('{ convenioPing { nombre ruc versionContrato empresaParId } }', {});
  ok(r.body.data?.convenioPing?.versionContrato === '1' && r.body.data.convenioPing.empresaParId === parAenB.id
    && r.body.data.convenioPing.ruc === '80000002-2', 'convenioPing devuelve versión 1, RUC propio y la empresa par', r.body);

  console.log('\n[4b] Tamaño, autor de sistema y concurrencia');
  const grande = await fB.inject({ method: 'POST', url: '/graphql', headers: { 'x-convenio-token': claveDeAenB },
    payload: { query: RECIBIR, variables: { uuid: '22222222-2222-4222-8222-222222222222', tipo: 'PING', payload: 'x'.repeat(600 * 1024) } } });
  ok(grande.statusCode === 413, 'cuerpo de más de 512 KB → 413', grande.statusCode);
  let autorVisto: any = null;
  registrarManejador('TEST_AUTOR', async (_m, _p, _u, _d, autor) => { autorVisto = autor; });
  r = await llamar(RECIBIR, { uuid: '33333333-3333-4333-8333-333333333333', tipo: 'TEST_AUTOR', payload: '{}' });
  const sis = await B.getRepository(Usuario).findOne({ where: { nickname: NICKNAME_SISTEMA_RED } });
  ok(r.body.data?.convenioRecibir === 'OK' && autorVisto?.id === sis?.id, 'el mensaje se aplica a nombre del usuario de sistema «Red de convenios»', r.body);
  ok(sis && sis.activo === false && (await B.getRepository(UsuarioRole).count({ where: { usuario: { id: sis.id } } })) === 0,
    'ese usuario está inactivo y sin roles');
  const uuidC = '44444444-4444-4444-8444-444444444444';
  const rs = await Promise.all([1, 2, 3, 4].map(() => llamar(RECIBIR, { uuid: uuidC, tipo: 'PING', payload: '{}' })));
  // SQLite: la recepción va en serie. Postgres (RED_PG_B): transacciones reales y el índice único decide.
  const res = rs.map((x) => x.body.data?.convenioRecibir ?? 'ERROR').sort();
  ok(res.filter((x) => x === 'OK').length === 1 && res.filter((x) => x === 'DUPLICADO').length === 3
    && (await B.getRepository(RedRecibido).count({ where: { uuid: uuidC } })) === 1, '4 entregas simultáneas del mismo uuid: 1 OK, 3 DUPLICADO y un solo registro', res);
  const reenvio = await llamar(RECIBIR, { uuid: uuidC, tipo: 'PING', payload: '{}' });
  ok(reenvio.body.data?.convenioRecibir === 'DUPLICADO', 'el reenvío posterior da DUPLICADO', [reenvio.body, rs.map((x) => x.body)]);

  // Un efecto que falla no deja el uuid registrado (el reenvío lo vuelve a aplicar) y, en SQLite, no deshace
  // una transacción ajena que estaba en curso (una venta, por ejemplo).
  let fallar = true;
  registrarManejador('TEST_FALLA', async () => { if (fallar) throw new Error('falla de prueba'); });
  const uuidF = '55555555-5555-4555-8555-555555555555';
  const ajena = B.transaction(async (m) => {
    await m.getRepository(Persona).save(m.getRepository(Persona).create({ nombre: 'PERSONA AJENA EN CURSO', activo: true }));
    await new Promise((res) => setTimeout(res, 300));
  });
  const rf = await llamar(RECIBIR, { uuid: uuidF, tipo: 'TEST_FALLA', payload: '{}' });
  await ajena;
  ok(!!rf.body.errors && !/PERMANENTE/.test(rf.body.errors[0].message), 'un efecto que falla vuelve como error reintentable', rf.body);
  ok((await B.getRepository(RedRecibido).count({ where: { uuid: uuidF } })) === 0, 'y no deja el uuid registrado');
  ok((await B.getRepository(Persona).count({ where: { nombre: 'PERSONA AJENA EN CURSO' } })) === 1, 'la transacción ajena en curso no se deshizo');
  fallar = false;
  ok((await llamar(RECIBIR, { uuid: uuidF, tipo: 'TEST_FALLA', payload: '{}' })).body.data?.convenioRecibir === 'OK', 'el reenvío lo aplica');

  console.log('\n[5] Entrega por la bandeja');
  const uuid1 = await A.transaction((m) => encolar(m, parBenA.id, 'PING', {}));
  let enviados = await procesarBandeja(A, transporte);
  let e1 = await A.getRepository(RedEnvio).findOneByOrFail({ uuid: uuid1 });
  ok(enviados === 1 && e1.estado === 'ENVIADO', 'el PING sale y queda ENVIADO', e1);
  ok((await B.getRepository(RedRecibido).count({ where: { uuid: uuid1 } })) === 1, 'B lo registra una vez');
  r = await llamar(RECIBIR, { uuid: uuid1, tipo: 'PING', payload: '{}' });
  ok(r.body.data?.convenioRecibir === RESPUESTA_DUPLICADO, 'reenvío del mismo uuid → DUPLICADO', r.body);
  ok((await B.getRepository(RedRecibido).count({ where: { uuid: uuid1 } })) === 1, 'y no se registra dos veces');

  console.log('\n[6] Error permanente');
  const uuid2 = await A.transaction((m) => encolar(m, parBenA.id, 'TIPO_QUE_NO_EXISTE', { a: 1 }));
  await procesarBandeja(A, transporte);
  const e2 = await A.getRepository(RedEnvio).findOneByOrFail({ uuid: uuid2 });
  ok(e2.estado === 'ERROR' && e2.intentos === 1 && /PERMANENTE/.test(e2.ultimoError || ''), 'tipo desconocido → ERROR sin reintento', e2);
  ok((await B.getRepository(RedRecibido).count({ where: { uuid: uuid2 } })) === 0, 'B no registra lo que rechazó');

  console.log('\n[7] Otro lado caído: reintento con espera');
  caido = true;
  const t0 = 1_000_000_000_000;
  const uuid3 = await A.transaction((m) => encolar(m, parBenA.id, 'PING', {}));
  await procesarBandeja(A, transporte, 50, t0);
  let e3 = await A.getRepository(RedEnvio).findOneByOrFail({ uuid: uuid3 });
  ok(e3.estado === 'PENDIENTE' && e3.intentos === 1 && Number(e3.proximoIntento) === t0 + 60_000, 'queda PENDIENTE y espera 60 s', e3);
  enviados = await procesarBandeja(A, transporte, 50, t0 + 30_000);
  ok(enviados === 0 && (await A.getRepository(RedEnvio).findOneByOrFail({ uuid: uuid3 })).intentos === 1, 'antes de la espera no reintenta');
  ok(esperaSegundos(2) === 120 && esperaSegundos(3) === 240 && esperaSegundos(20) === 3600, 'espera 60, 120, 240… hasta 1 h');
  caido = false;
  await procesarBandeja(A, transporte, 50, t0 + 61_000);
  e3 = await A.getRepository(RedEnvio).findOneByOrFail({ uuid: uuid3 });
  ok(e3.estado === 'ENVIADO' && e3.intentos === 2, 'al volver el otro lado sale con el mismo uuid', e3);

  console.log('\n[8] Tope de intentos y reintento manual');
  caido = true;
  const uuid4 = await A.transaction((m) => encolar(m, parBenA.id, 'PING', {}));
  let t = t0 + 100_000;
  for (let i = 0; i < MAX_INTENTOS; i++) { await procesarBandeja(A, transporte, 50, t); t += 3_700_000; }
  let e4 = await A.getRepository(RedEnvio).findOneByOrFail({ uuid: uuid4 });
  ok(e4.estado === 'ERROR' && e4.intentos === MAX_INTENTOS, `a los ${MAX_INTENTOS} intentos queda en ERROR`, e4);
  caido = false;
  ok(await reintentarEnvio(A, e4.id), 'reintento manual lo vuelve a la cola');
  await procesarBandeja(A, transporte, 50, t);
  e4 = await A.getRepository(RedEnvio).findOneByOrFail({ uuid: uuid4 });
  ok(e4.estado === 'ENVIADO', 'y sale', e4);

  console.log('\n[9] Dos pasadas a la vez no mandan dos veces');
  const uuid5 = await A.transaction((m) => encolar(m, parBenA.id, 'PING', {}));
  let llamadas = 0;
  const contar: Transporte = async (p, e) => { if (e.uuid === uuid5) llamadas++; return transporte(p, e); };
  await Promise.all([procesarBandeja(A, contar, 50, t), procesarBandeja(A, contar, 50, t)]);
  ok(llamadas === 1, 'el envío se mandó una sola vez', llamadas);

  console.log('\n[10] Encolar es parte de la transacción');
  try {
    await A.transaction(async (m) => { await encolar(m, parBenA.id, 'PING', {}); throw new Error('falla del cambio de negocio'); });
  } catch { /* esperado */ }
  ok((await A.getRepository(RedEnvio).count({ where: { estado: 'PENDIENTE' as any } })) === 0, 'si el cambio falla, el envío no queda');

  console.log('\n[11] Revocar la clave y empresa inactiva');
  const filaClave = (await B.query('SELECT id FROM red_claves_entrantes'))[0];
  await revocarClaveEntrante(B, filaClave.id);
  r = await llamar(RECIBIR, { uuid: '22222222-2222-4222-8222-222222222222', tipo: 'PING', payload: '' });
  ok(r.status === 401, 'clave revocada → 401');
  const clave2 = await emitirClaveEntrante(B, parAenB.id);
  await B.getRepository(RedEmpresaPar).update({ id: parAenB.id }, { activo: false });
  r = await llamar(RECIBIR, { uuid: '22222222-2222-4222-8222-222222222222', tipo: 'PING', payload: '' }, clave2);
  ok(r.status === 401, 'empresa par inactiva → 401 aunque la clave sea válida');

  console.log('\n[12] Pantallas (IPC): permiso y validaciones');
  await seedPermissions(A);
  await seedSystemData(A);
  const users = A.getRepository(Usuario);
  const admin = await users.findOne({ where: { nickname: 'admin' } });
  ok(!!admin, 'admin sembrado');
  if (admin) { (admin as any).mustChangePassword = false; await users.update({ id: admin.id }, { mustChangePassword: false } as any); }
  const persona = await A.getRepository(Persona).save(A.getRepository(Persona).create({ nombre: 'CAJERO', apellido: 'RED', activo: true } as any));
  const cajero = await users.save(users.create({ persona: persona as any, nickname: 'cajero_red', password: await hashPassword('x'), activo: true }));
  let actual: Usuario | null = cajero;
  registerRedConveniosHandlers(A, () => actual);
  const call = (canal: string, ...args: any[]) => handlerRegistry.get(canal)!({ sender: { id: -1 } }, ...args);
  const falla = async (canal: string, ...args: any[]): Promise<string> => {
    try { await call(canal, ...args); return ''; } catch (e: any) { return e?.message || String(e); }
  };
  clearPermissionCache();
  for (const canal of ['red-convenios-estado', 'red-convenios-habilitar', 'red-convenios-emitir-clave', 'red-convenios-bandeja']) {
    ok(/RED_CONVENIOS_ADMIN/.test(await falla(canal, true)), `sin RED_CONVENIOS_ADMIN, ${canal} rebota`);
  }
  actual = admin; clearPermissionCache();
  ok(/RUC inválido/.test(await falla('red-convenios-guardar-empresa', { nombre: 'X', ruc: '123', urlApi: 'https://x.test' })), 'RUC sin DV se rechaza');
  ok(/https/.test(await falla('red-convenios-guardar-empresa', { nombre: 'X', ruc: '80000009-9', urlApi: 'http://x.test' })), 'URL sin https se rechaza');
  const nueva = await call('red-convenios-guardar-empresa', { nombre: 'farmacia', ruc: '80000009-9', urlApi: 'https://farmacia.test/', activo: true, diaCorte: 25 });
  ok(nueva?.id && nueva.nombre === 'FARMACIA' && nueva.urlApi === 'https://farmacia.test', 'guarda la empresa (nombre en mayúsculas, URL sin barra)', nueva);
  ok(/Ya hay una empresa con el RUC/.test(await falla('red-convenios-guardar-empresa', { nombre: 'otra', ruc: '80000009-9', urlApi: 'https://otra.test' })), 'RUC repetido se rechaza con mensaje claro');
  ok((await call('red-convenios-guardar-empresa', { ...nueva, diaCorte: 20 }))?.diaCorte === 20, 'editar la misma empresa no choca con su propio RUC');
  const { clave } = await call('red-convenios-emitir-clave', nueva.id);
  const estado = await call('red-convenios-estado');
  const enEstado = estado.empresas.find((e: any) => e.id === nueva.id);
  ok(!JSON.stringify(estado).includes(clave), 'el estado nunca devuelve la clave emitida');
  ok(enEstado?.clavesEntrantes?.length === 1 && enEstado.tieneClaveSaliente === false, 'muestra la clave por su prefijo y que falta la saliente', enEstado);
  ok(/Clave inválida/.test(await falla('red-convenios-guardar-clave-saliente', nueva.id, 'cualquiera')), 'clave saliente con formato inválido se rechaza');
  await call('red-convenios-guardar-clave-saliente', nueva.id, 'frc_cv_clave_de_prueba_123456');
  ok((await claveSaliente(nueva.id)) === 'frc_cv_clave_de_prueba_123456', 'la clave saliente queda en el llavero');
  ok(!JSON.stringify(await A.query('SELECT * FROM red_empresas_par')).includes('frc_cv_clave_de_prueba'), 'y no en la base');
  const { uuid: uPing } = await call('red-convenios-ping', nueva.id);
  const bandeja = await call('red-convenios-bandeja', { estado: 'PENDIENTE' });
  ok(bandeja.some((e: any) => e.uuid === uPing) && bandeja.every((e: any) => e.payload === undefined), 'la bandeja lista el ping sin el contenido');
  await call('red-convenios-habilitar', true);
  ok((await call('red-convenios-estado')).habilitada === true, 'se prende desde la pantalla');

  await fB.close();
  await A.destroy();
  await B.destroy();
  console.log(`\n[red-convenios] ${passed} ok, ${failed} fallas`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
