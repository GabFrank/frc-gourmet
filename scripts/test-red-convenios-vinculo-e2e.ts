/**
 * Red de convenios, G3 (#381): alta/baja automática de funcionarios (FUNC_ALTA / FUNC_BAJA), espejo de
 * `ConvenioFuncionarioReceptor` / `ConvenioFuncionarioEmisor` de FRC Comercial. Dos instalaciones: A es la
 * empleadora (encola al dar de alta/egresar), B la que vende a crédito (recibe por el receptor real `POST /graphql`).
 * Cubre: documento canónico (vectores de Comercial), alta con 0/1/>1 coincidencias, CI de relleno, versión vieja,
 * baja, duplicado por uuid, tope diario, saliente, convenioEstadoFuncionarios, aprobar con límite y permisos.
 * RED_PG_B=<base>: la instalación B corre en Postgres.
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import Fastify from 'fastify';
import { DataSource } from 'typeorm';

import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerRedRoutes } from '../electron/server/red-routes';
import { emitirClaveEntrante, procesarBandeja, Transporte } from '../electron/services/red/red-convenios.service';
import { documentoCanonico, esDocumentoRelleno } from '../electron/services/red/documento-canonico';
import { encolarFuncionario, FUNC_ALTA, FUNC_BAJA, TOPE_ALTAS_DIA } from '../electron/services/red/red-vinculo.service';
import { RedEmpresaPar, RedEnvio } from '../src/app/database/entities/red/red-convenios.entity';
import { RedVinculo, RedVinculoEstado as E } from '../src/app/database/entities/red/red-vinculo.entity';
import { Empresa } from '../src/app/database/entities/sistema/empresa.entity';
import { Persona } from '../src/app/database/entities/personas/persona.entity';
import { Cliente } from '../src/app/database/entities/personas/cliente.entity';
import { Convenio } from '../src/app/database/entities/personas/convenio.entity';
import { Usuario } from '../src/app/database/entities/personas/usuario.entity';
import { hashPassword } from '../electron/utils/password.utils';
import { clearPermissionCache } from '../electron/utils/auth.utils';
import { seedPermissions } from '../electron/handlers/permissions.handler';
import { seedSystemData } from '../electron/utils/seed-system';
import { handlerRegistry } from '../electron/utils/handler-registry';
import { registerRedConveniosHandlers } from '../electron/handlers/red-convenios.handler';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}
const RECIBIR = 'mutation($uuid: String!, $tipo: String!, $payload: String!) { convenioRecibir(uuid: $uuid, tipo: $tipo, payload: $payload) }';

async function nuevaBase(nombre: string): Promise<DataSource> {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, `test-red-vinculo-${nombre}.db`);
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

async function main() {
  console.log('[0] Documento canónico (vectores de DocumentoCanonico.java)');
  const vec: [string, string, string | null][] = [
    ['CI', '1.234.567', '1234567'], ['CI', ' 0012345 ', '12345'], ['CI', '000', '0'], ['ci', '4 567 890', '4567890'], ['CI', '12a', null],
    ['RUC', '80012345 - 6', '80012345-6'], ['RUC', '080.012.345-6', '80012345-6'], ['RUC', '80012345', null], ['RUC', '80012345-67', null],
    ['OTRO', 'ab 12.c', 'AB12C'], ['PASAPORTE', 'X1', null], ['CI', '', null],
  ];
  for (const [t, d, esperado] of vec) {
    let r: string | null; try { r = documentoCanonico(t, d); } catch { r = null; }
    ok(r === esperado, `${t} «${d}» → ${esperado}`, r);
  }
  ok(esDocumentoRelleno('123123') && esDocumentoRelleno('0') && esDocumentoRelleno('1111111') && esDocumentoRelleno('9999999') && esDocumentoRelleno('1234567'),
    'relleno: 123123, 0, 1111111, 9999999, 1234567');
  ok(!esDocumentoRelleno('4567890') && !esDocumentoRelleno('80012345-6'), 'documentos reales no son relleno');

  const A = await nuevaBase('a');
  const B = await nuevaBase('b');
  await seedPermissions(B);
  await seedSystemData(B);
  for (const [ds, n, ruc] of [[A, 'DON FRANCO', '80000001-1'], [B, 'FRANCO COMERCIAL', '80000002-2']] as [DataSource, string, string][]) {
    await ds.getRepository(Empresa).save(ds.getRepository(Empresa).create({ nombre: n, ruc, redConveniosHabilitada: true } as any));
  }
  const conv = await B.getRepository(Convenio).save(B.getRepository(Convenio).create({ nombre: 'DON FRANCO', activo: true } as any) as any) as unknown as Convenio;
  const parEnA = await A.getRepository(RedEmpresaPar).save({ nombre: 'COMERCIAL', ruc: '80000002-2', urlApi: 'https://x.test', activo: true });
  const parEnB = await B.getRepository(RedEmpresaPar).save({ nombre: 'DON FRANCO', ruc: '80000001-1', urlApi: 'https://x.test', activo: true, convenioId: conv.id });
  const fB = Fastify(); registerRedRoutes(fB, B); await fB.ready();
  const fA = Fastify(); registerRedRoutes(fA, A); await fA.ready();
  const claveEnB = await emitirClaveEntrante(B, parEnB.id);
  const claveEnA = await emitirClaveEntrante(A, parEnA.id);
  const mandar = async (tipo: string, payload: any, uuid?: string) => {
    const r = await fB.inject({ method: 'POST', url: '/graphql', headers: { 'x-convenio-token': claveEnB },
      payload: { query: RECIBIR, variables: { uuid: uuid ?? crypto.randomUUID(), tipo, payload: JSON.stringify(payload) } } });
    const b = r.json() as any;
    return b.data?.convenioRecibir ?? b.errors?.[0]?.message;
  };
  const vin = (idRemoto: string) => B.getRepository(RedVinculo).findOne({ where: { empresaParId: parEnB.id, idRemoto } });
  const cliente = (id: number) => B.getRepository(Cliente).findOneOrFail({ where: { id }, relations: ['persona', 'convenios'] });
  const nuevoCliente = async (doc: string, tipo = 'CI', credito = true, limite = 500000) => {
    const p = await B.getRepository(Persona).save(B.getRepository(Persona).create({ nombre: `P ${doc}`, documento: doc, tipoDocumento: tipo } as any) as any) as unknown as Persona;
    return B.getRepository(Cliente).save(B.getRepository(Cliente).create({ persona: { id: p.id }, credito, limite_credito: limite } as any) as any) as unknown as Cliente;
  };

  console.log('\n[1] Alta con 0 coincidencias: crea persona y cliente, crédito apagado, PENDIENTE_APROBAR');
  ok(await mandar(FUNC_ALTA, { idRemoto: '1', tipoDoc: 'CI', documento: '4.567.890', nombre: 'JUAN PEREZ', version: 1, fechaIngreso: '2026-01-02' }) === 'OK', 'responde OK');
  let v1 = await vin('1');
  ok(v1?.estado === E.PENDIENTE_APROBAR && !!v1.clienteId && v1.documentoCanonico === '4567890', 'vínculo PENDIENTE_APROBAR con cliente', v1);
  let c1 = await cliente(v1!.clienteId!);
  ok(c1.credito === false && Number(c1.limite_credito) === 0 && c1.persona.documento === '4567890', 'cliente nuevo sin crédito', c1);
  ok(!!c1.convenios?.some((c) => c.id === conv.id), 'el cliente queda en el convenio del par');

  console.log('\n[2] Alta con 1 coincidencia: vincula sin tocar su crédito');
  const existente = await nuevoCliente('0001.234.568');
  await mandar(FUNC_ALTA, { idRemoto: '2', tipoDoc: 'CI', documento: '1234568', nombre: 'ANA', version: 1 });
  const v2 = await vin('2');
  ok(v2?.estado === E.VINCULADO && v2.clienteId === existente.id, 'VINCULADO al cliente existente', v2);
  const c2 = await cliente(existente.id);
  ok(c2.credito === true && Number(c2.limite_credito) === 500000 && !!c2.convenios?.some((c) => c.id === conv.id), 'conserva crédito y entra al convenio', c2);

  console.log('\n[3] Más de una coincidencia y CI de relleno → REVISAR');
  await nuevoCliente('3456789'); await nuevoCliente('3.456.789');
  await mandar(FUNC_ALTA, { idRemoto: '3', tipoDoc: 'CI', documento: '3456789', nombre: 'DOBLE', version: 1 });
  const v3 = await vin('3');
  ok(v3?.estado === E.REVISAR && !v3.clienteId && /más de una/.test(v3.motivoRevision ?? ''), 'dos clientes con el documento: REVISAR', v3);
  for (const [id, doc] of [['4', '123123'], ['5', '0'], ['6', '1111111'], ['7', '9999999']]) {
    await mandar(FUNC_ALTA, { idRemoto: id, tipoDoc: 'CI', documento: doc, nombre: 'X', version: 1 });
    ok((await vin(id))?.estado === E.REVISAR, `CI de relleno ${doc}: REVISAR`);
  }
  const clientesAntes = await B.getRepository(Cliente).count();

  console.log('\n[4] Versión vieja y duplicado');
  ok(await mandar(FUNC_ALTA, { idRemoto: '1', tipoDoc: 'CI', documento: '4567890', nombre: 'OTRO NOMBRE', version: 1 }) === 'OK', 'versión igual responde OK');
  ok((await vin('1'))?.nombre === 'JUAN PEREZ', 'y no cambia nada');
  const uuid = '7a7a7a7a-7a7a-4a7a-8a7a-7a7a7a7a7a71';
  await mandar(FUNC_ALTA, { idRemoto: '8', tipoDoc: 'CI', documento: '5678901', nombre: 'DUP', version: 1 }, uuid);
  ok(await mandar(FUNC_ALTA, { idRemoto: '8', tipoDoc: 'CI', documento: '5678901', nombre: 'DUP', version: 1 }, uuid) === 'DUPLICADO', 'mismo uuid: DUPLICADO');
  ok(await B.getRepository(Cliente).count() === clientesAntes + 1, 'el duplicado no crea otro cliente');
  ok(/PERMANENTE/.test(await mandar(FUNC_ALTA, { tipoDoc: 'CI', documento: '5678902', version: 1 })), 'sin idRemoto: error permanente');

  console.log('\n[5] Baja: crédito apagado y límite 0, no borra');
  await mandar(FUNC_BAJA, { idRemoto: '2', version: 2, fechaEgreso: '2026-12-01' });
  const v2b = await vin('2');
  const c2b = await cliente(existente.id);
  ok(v2b?.estado === E.BAJA && v2b.fechaEgreso === '2026-12-01' && v2b.clienteId === existente.id, 'vínculo BAJA', v2b);
  ok(c2b.credito === false && Number(c2b.limite_credito) === 0, 'cliente sin crédito, sigue existiendo', c2b);
  ok(await mandar(FUNC_ALTA, { idRemoto: '2', tipoDoc: 'CI', documento: '1234568', nombre: 'ANA', version: 1 }) === 'OK' && (await vin('2'))?.estado === E.BAJA,
    'un alta vieja que llega después de la baja se descarta');
  await mandar(FUNC_BAJA, { idRemoto: '99', version: 5 });
  ok((await vin('99'))?.estado === E.BAJA, 'baja sin vínculo queda registrada');
  ok(await mandar(FUNC_ALTA, { idRemoto: '99', tipoDoc: 'CI', documento: '6789012', nombre: 'Z', version: 4 }) === 'OK' && (await vin('99'))?.estado === E.BAJA,
    'y el alta vieja de ese id se descarta');

  console.log('\n[6] Tope diario de altas automáticas');
  const yaHoy = await B.getRepository(RedVinculo).count({ where: { empresaParId: parEnB.id, altaAutomatica: true } });
  for (let i = 0; i < TOPE_ALTAS_DIA - yaHoy; i++) {
    await mandar(FUNC_ALTA, { idRemoto: `t${i}`, tipoDoc: 'CI', documento: String(7000100 + i * 7), nombre: `T${i}`, version: 1 });
  }
  await mandar(FUNC_ALTA, { idRemoto: 'tope', tipoDoc: 'CI', documento: '7999913', nombre: 'TOPE', version: 1 });
  const vt = await vin('tope');
  ok(vt?.estado === E.REVISAR && /Tope/.test(vt.motivoRevision ?? '') && !vt.clienteId, 'pasado el tope: REVISAR sin crear cliente', vt);

  console.log('\n[7] Saliente: A encola al dar de alta y egresar, con datos mínimos');
  const func = { id: 501, fechaIngreso: new Date('2026-03-01T12:00:00Z'), salarioBase: 999, cargo: { nombre: 'X' },
    persona: { nombre: 'LUIS', apellido: 'GOMEZ', documento: '2.345.678', tipoDocumento: 'CI', telefono: '0981', email: 'a@b' } };
  await A.transaction((m) => encolarFuncionario(m, func, FUNC_ALTA));
  const env = await A.getRepository(RedEnvio).find({ order: { id: 'ASC' } as any });
  const p = JSON.parse(env[0].payload);
  ok(env.length === 1 && env[0].tipo === FUNC_ALTA && env[0].empresaParId === parEnA.id, 'un FUNC_ALTA por par activa', env);
  ok(JSON.stringify(Object.keys(p).sort()) === JSON.stringify(['documento', 'documentoCanonico', 'fechaIngreso', 'idRemoto', 'nombre', 'tipoDoc', 'version']),
    'solo idRemoto, tipoDoc, documento, documentoCanonico, nombre, version, fechaIngreso', p);
  ok(p.idRemoto === '501' && p.documentoCanonico === '2345678' && p.nombre === 'LUIS GOMEZ' && p.fechaIngreso === '2026-03-01', 'valores', p);
  let falla = false;
  try { await A.transaction(async (m) => { await encolarFuncionario(m, func, FUNC_BAJA); throw new Error('rollback'); }); } catch { falla = true; }
  ok(falla && await A.getRepository(RedEnvio).count() === 1, 'si la transacción del egreso falla, no queda nada encolado');
  // entrega real A → B: primero vaciamos el tope del día para que el alta entre automática
  await B.query(`UPDATE convenio_vinculo SET alta_automatica = ${B.options.type === 'postgres' ? 'false' : '0'}`);
  const t: Transporte = async (_par, envio) => {
    const r = await fB.inject({ method: 'POST', url: '/graphql', headers: { 'x-convenio-token': claveEnB },
      payload: { query: RECIBIR, variables: { uuid: envio.uuid, tipo: envio.tipo, payload: envio.payload } } });
    const b = r.json() as any; if (b.errors?.length) throw new Error(b.errors[0].message); return b.data.convenioRecibir;
  };
  await procesarBandeja(A, t);
  ok((await vin('501'))?.estado === E.PENDIENTE_APROBAR, 'B recibe el alta de A', [await vin('501'), await A.getRepository(RedEnvio).find()]);
  await new Promise((r) => setTimeout(r, 5));
  await A.transaction((m) => encolarFuncionario(m, { ...func, fechaEgreso: new Date('2026-12-05T12:00:00Z') }, FUNC_BAJA));
  const pb = JSON.parse((await A.getRepository(RedEnvio).find({ order: { id: 'DESC' } as any, take: 1 }))[0].payload);
  ok(JSON.stringify(Object.keys(pb).sort()) === JSON.stringify(['fechaEgreso', 'idRemoto', 'version']) && pb.fechaEgreso === '2026-12-05', 'FUNC_BAJA: idRemoto, version, fechaEgreso', pb);
  await A.query(`UPDATE red_envios SET proximo_intento = 0 WHERE estado = 'PENDIENTE'`);
  await procesarBandeja(A, t);
  ok((await vin('501'))?.estado === E.BAJA, 'B recibe la baja');

  console.log('\n[8] convenioEstadoFuncionarios (lectura de la par)');
  const r8 = await fA.inject({ method: 'POST', url: '/graphql', headers: { 'x-convenio-token': claveEnA },
    payload: { query: 'query($ids:[String]!){ convenioEstadoFuncionarios(idsRemotos:$ids){ idRemoto estado fechaEgreso } }', variables: { ids: ['abc', '424242'] } } });
  const d8 = (r8.json() as any).data?.convenioEstadoFuncionarios;
  ok(Array.isArray(d8) && d8.length === 2 && d8.every((x: any) => x.estado === 'SIN_ADHESION'), 'ids inválidos o inexistentes: SIN_ADHESION', r8.json());

  console.log('\n[9] Pantalla: permisos, aprobar con límite, revisar, vincular a mano, autorización de descuento');
  const users = B.getRepository(Usuario);
  const admin = await users.findOneOrFail({ where: { nickname: 'ADMIN' } as any }).catch(() => users.findOneOrFail({ where: {}, order: { id: 'ASC' } as any }));
  (admin as any).mustChangePassword = false; await users.save(admin);
  const persona = await B.getRepository(Persona).save(B.getRepository(Persona).create({ nombre: 'CAJERO' } as any) as any) as unknown as Persona;
  const cajero = await users.save(users.create({ persona: persona as any, nickname: 'cajero_g3', password: await hashPassword('x'), activo: true }));
  let actual: Usuario | null = cajero;
  registerRedConveniosHandlers(B, () => actual);
  const call = (canal: string, ...args: any[]) => handlerRegistry.get(canal)!({ sender: { id: -1 } }, ...args);
  const error = async (canal: string, ...args: any[]) => { try { await call(canal, ...args); return ''; } catch (e: any) { return e?.message || String(e); } };
  clearPermissionCache();
  for (const canal of ['red-convenios-vinculo-listar', 'red-convenios-vinculo-aprobar', 'red-convenios-vinculo-revisar', 'red-convenios-vinculo-vincular', 'red-convenios-vinculo-autorizacion']) {
    ok(/RED_CONVENIOS/.test(await error(canal, 1, 1)), `sin permiso, ${canal} rebota`);
  }
  actual = admin; clearPermissionCache();
  const pend = await call('red-convenios-vinculo-listar', { estado: E.PENDIENTE_APROBAR });
  ok(pend.some((x: any) => x.idRemoto === '1'), 'lista los pendientes');
  v1 = await vin('1');
  const ap = await call('red-convenios-vinculo-aprobar', v1!.id, 300000);
  c1 = await cliente(v1!.clienteId!);
  ok(ap.estado === E.VINCULADO && c1.credito === true && Number(c1.limite_credito) === 300000, 'aprobar habilita el crédito con el límite', { ap, c1 });
  ok(/baja/.test(await error('red-convenios-vinculo-aprobar', v2b!.id, 1000)), 'no se aprueba un vínculo de baja');
  const rv = await call('red-convenios-vinculo-revisar', v1!.id, 'dudoso');
  ok(rv.estado === E.REVISAR && rv.motivoRevision === 'dudoso', 'mandar a revisar');
  const otro = await nuevoCliente('8123456');
  const vm = await call('red-convenios-vinculo-vincular', v3!.id, otro.id);
  ok(vm.clienteId === otro.id && vm.estado === E.PENDIENTE_APROBAR && /^MANUAL:/.test(vm.motivoRevision), 'vincular a mano', vm);
  await mandar(FUNC_ALTA, { idRemoto: '3', tipoDoc: 'CI', documento: '3456789', nombre: 'DOBLE', version: 2 });
  ok((await vin('3'))?.clienteId === otro.id && (await vin('3'))?.version === 2, 'un alta posterior no pisa la decisión manual');
  const au = await call('red-convenios-vinculo-autorizacion', v1!.id, true);
  ok(au.autorizacionDescuento === true && !!au.fechaAutorizacion, 'marca la autorización de descuento con fecha', au);

  await fA.close(); await fB.close(); await A.destroy(); await B.destroy();
  console.log(`\n[red-vinculo] ${passed} ok, ${failed} fallas`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
