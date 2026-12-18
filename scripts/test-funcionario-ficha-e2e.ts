/**
 * E2E: Solicitudes del funcionario — fase A (ficha). Handlers REALES contra SQLite temporal con todas
 * las migraciones (o Postgres con FICHA_E2E_PG=<base>, que se vacía).
 *
 *  A) Migración SolicitudesFuncionario: up / down / up sin tocar personas ni funcionarios.
 *  B) mi-ficha-get: faltantes y salud propia; sin funcionario vinculado → SIN_FUNCIONARIO; sin permiso → FORBIDDEN.
 *  C) mi-ficha-guardar: completa la ficha; nombre/CI ya cargados → SOLO_RRHH; CI vacía la carga (sin verificar);
 *     CI inválida / duplicada; teléfono y ubicación inválidos; grupo sanguíneo fuera de lista.
 *  D) mi-ficha-foto: deja la ficha sin faltantes; no-imagen rechazada.
 *  E) RRHH: ficha-get sin RRHH_FICHA_SALUD_VER no ve salud; con el permiso sí; ficha-guardar sin el permiso no
 *     pisa salud; ficha-verificar limpia «sin verificar».
 *
 * Uso: npm run test:funcionario-ficha-e2e   ·   FICHA_E2E_PG=ficha_e2e npm run test:funcionario-ficha-e2e
 */
process.env['TZ'] = process.env['TZ'] || 'America/Asuncion';
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import { DataSource } from 'typeorm';

import { invokeHandlerWithContext } from '../electron/utils/handler-registry';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerFuncionarioFichaHandlers } from '../electron/handlers/funcionario-ficha.handler';
import { clearPermissionCache } from '../electron/utils/auth.utils';
import { SolicitudesFuncionario1797604418835 } from '../src/app/database/migrations/1797604418835-SolicitudesFuncionario';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}
async function rechaza(p: Promise<any>, codigo: string, name: string) {
  try { await p; ok(false, name, 'no lanzó'); }
  catch (e: any) { ok(e?.code === codigo, name, { code: e?.code, msg: e?.message }); }
}
const call = (canal: string, ...args: any[]) => invokeHandlerWithContext(canal, undefined, ...args);
// JPEG 1x1 válido.
const JPG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';

async function main() {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, 'test-funcionario-ficha-e2e.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const pgDb = process.env['FICHA_E2E_PG'];
  const ds = pgDb
    ? new DataSource({ ...(getDataSourceOptions(tmpDir, { type: 'postgres', host: process.env['PGHOST'] || '127.0.0.1', database: pgDb, username: process.env['PGUSER'] || 'postgres', password: process.env['PGPASSWORD'] || '' } as any) as any), synchronize: false, migrationsRun: false })
    : new DataSource({ ...(getDataSourceOptions(tmpDir) as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  if (pgDb) { await ds.query('DROP SCHEMA public CASCADE'); await ds.query('CREATE SCHEMA public'); }
  await ds.runMigrations({ transaction: 'each' });
  console.log(`[ficha-e2e] ${pgDb ? 'postgres' : 'sqlite'} · migraciones OK`);

  const E = (p: string) => require(`../src/app/database/entities/${p}`);
  const { Usuario } = E('personas/usuario.entity');
  const { Permission } = E('personas/permission.entity');
  const { Role } = E('personas/role.entity');
  const { RolePermission } = E('personas/role-permission.entity');
  const { UsuarioRole } = E('personas/usuario-role.entity');
  const { Persona } = E('personas/persona.entity');
  const { Funcionario } = E('rrhh/funcionario.entity');
  const { Moneda } = E('financiero/moneda.entity');
  const save = <T>(cls: any, data: any): Promise<T> => ds.getRepository(cls).save(ds.getRepository(cls).create(data));

  console.log('\n[A] migración up/down/up');
  const pyg: any = await save(Moneda, { denominacion: 'GUARANI', simbolo: 'Gs', principal: true, activo: true });
  const pPrevia: any = await save(Persona, { nombre: 'PREVIA', apellido: 'X', documento: '7654321', activo: true });
  await save(Funcionario, { persona: pPrevia, fechaIngreso: '2024-01-01', salarioBase: 1, monedaSalario: pyg, activo: true, ipsActivo: false, esJornalero: false });
  const qr = ds.createQueryRunner();
  const mig = new SolicitudesFuncionario1797604418835();
  await mig.down(qr);
  ok(!(await qr.hasTable('funcionario_ficha')), 'down borra funcionario_ficha');
  await mig.up(qr);
  await mig.up(qr);
  ok(await qr.hasTable('funcionario_ficha'), 'up (dos veces, idempotente) la vuelve a crear');
  await qr.release();
  ok((await ds.getRepository(Persona).count()) === 1 && (await ds.getRepository(Funcionario).count()) === 1, 'personas y funcionarios intactos');
  const { NotificacionRrhh } = E('rrhh/notificacion-rrhh.entity');
  await save(NotificacionRrhh, { tipo: 'CUMPLEANIOS', titulo: 'VIEJA', mensaje: 'x', fechaGenerada: new Date() });
  const qr2 = ds.createQueryRunner();
  await mig.up(qr2);
  await qr2.release();
  let tipoNuevoOk = true;
  try { await save(NotificacionRrhh, { tipo: 'SOLICITUD_NUEVA', titulo: 'NUEVA', mensaje: 'x', fechaGenerada: new Date(), claveDedupe: 'SOL|1' }); } catch (e) { tipoNuevoOk = false; console.error(e); }
  ok(tipoNuevoOk, 'notificaciones_rrhh acepta el tipo SOLICITUD_NUEVA');
  ok((await ds.getRepository(NotificacionRrhh).count()) === 2, 'la notificación vieja sigue ahí');
  let dedupe = false;
  try { await save(NotificacionRrhh, { tipo: 'SOLICITUD_NUEVA', titulo: 'DUP', mensaje: 'x', fechaGenerada: new Date(), claveDedupe: 'SOL|1' }); } catch { dedupe = true; }
  ok(dedupe, 'el índice único de clave_dedupe se mantuvo');

  const permisos = async (u: any, rol: string, codigos: string[]) => {
    const role: any = await save(Role, { descripcion: rol, activo: true });
    await save(UsuarioRole, { usuario: u, role });
    for (const codigo of codigos) {
      let perm: any = await ds.getRepository(Permission).findOne({ where: { codigo } });
      if (!perm) perm = await save(Permission, { codigo, descripcion: codigo, activo: true });
      await save(RolePermission, { role, permission: perm });
    }
  };
  const uAna: any = await save(Usuario, { nickname: 'ANA', password: 'x', activo: true });
  await permisos(uAna, 'COLAB', ['RRHH_SOLICITUD_PROPIA']);
  const uSinFunc: any = await save(Usuario, { nickname: 'SUELTO', password: 'x', activo: true });
  await permisos(uSinFunc, 'COLAB2', ['RRHH_SOLICITUD_PROPIA']);
  const uNada: any = await save(Usuario, { nickname: 'NADA', password: 'x', activo: true });
  const uRrhh: any = await save(Usuario, { nickname: 'RRHH', password: 'x', activo: true });
  await permisos(uRrhh, 'RRHH_BASICO', ['RRHH_FUNCIONARIO_VER', 'RRHH_FUNCIONARIO_EDITAR']);
  const uSalud: any = await save(Usuario, { nickname: 'SALUD', password: 'x', activo: true });
  await permisos(uSalud, 'RRHH_SALUD', ['RRHH_FUNCIONARIO_VER', 'RRHH_FUNCIONARIO_EDITAR', 'RRHH_FICHA_SALUD_VER']);

  let actual: any = uAna;
  const como = async <T>(u: any, fn: () => Promise<T>) => { const prev = actual; actual = u; try { return await fn(); } finally { actual = prev; } };
  clearPermissionCache();
  registerFuncionarioFichaHandlers(ds, () => actual);

  // Ana: nombre cargado por RRHH, sin CI ni nada más.
  const pAna: any = await save(Persona, { nombre: 'ANA', apellido: 'GOMEZ', activo: true });
  const fAna: any = await save(Funcionario, { persona: pAna, fechaIngreso: '2024-01-01', salarioBase: 3000000, monedaSalario: pyg, activo: true, ipsActivo: false, esJornalero: false, usuario: uAna });

  console.log('\n[B] mi-ficha-get');
  let v: any = await call('mi-ficha-get');
  ok(v.funcionarioId === fAna.id, 'la ficha es la del usuario de la sesión');
  ok(JSON.stringify(v.faltantes) === JSON.stringify(['FOTO', 'CI', 'TELEFONO', 'UBICACION', 'EMERGENCIA_NOMBRE', 'EMERGENCIA_TELEFONO']), 'faltantes iniciales', v.faltantes);
  ok(v.identidadEditable.nombre === false && v.identidadEditable.documento === true, 'nombre bloqueado, CI editable');
  ok('grupoSanguineo' in v && v.grupoSanguineo === null, 'mi propia salud viene (vacía)');
  await como(uSinFunc, () => rechaza(call('mi-ficha-get'), 'SIN_FUNCIONARIO', 'usuario sin funcionario → SIN_FUNCIONARIO'));
  await como(uNada, () => rechaza(call('mi-ficha-get'), 'FORBIDDEN', 'sin RRHH_SOLICITUD_PROPIA → FORBIDDEN'));

  console.log('\n[C] mi-ficha-guardar');
  await rechaza(call('mi-ficha-guardar', { nombre: 'OTRA' }), 'SOLO_RRHH', 'cambiar nombre ya cargado → SOLO_RRHH');
  await rechaza(call('mi-ficha-guardar', { documento: '12AB' }), 'CI_INVALIDA', 'CI con letras → CI_INVALIDA');
  await rechaza(call('mi-ficha-guardar', { documento: '7.654.321' }), 'CI_DUPLICADA', 'CI de otra persona → CI_DUPLICADA');
  await rechaza(call('mi-ficha-guardar', { telefono: 'abc' }), 'TELEFONO_INVALIDO', 'teléfono inválido');
  await rechaza(call('mi-ficha-guardar', { lat: 0, lng: 0 }), 'UBICACION_INVALIDA', 'ubicación 0,0 → inválida');
  await rechaza(call('mi-ficha-guardar', { grupoSanguineo: 'Z+' }), 'VALIDACION', 'grupo sanguíneo fuera de lista');
  v = await call('mi-ficha-guardar', {
    nombre: 'ANA', documento: '4.444.555', telefono: '0981 111 222', lat: '-25.2822', lng: -57.6351, direccionOrigen: 'GPS',
    direccionReferencia: 'rejas verdes', emergenciaNombre: 'juan gomez', emergenciaTelefono: '0982 333 444', emergenciaParentesco: 'HERMANO',
    grupoSanguineo: 'O+', condicionesSalud: 'ALERGIA A LA PENICILINA',
  });
  ok(JSON.stringify(v.faltantes) === JSON.stringify(['FOTO']), 'después de guardar solo falta la foto', v.faltantes);
  ok(v.documento === '4444555' && v.identidadSinVerificar === true, 'CI limpia y marcada sin verificar');
  ok(v.emergenciaNombre === 'JUAN GOMEZ' && Math.abs(v.lat + 25.2822) < 1e-6, 'datos guardados (mayúsculas y coordenadas)');
  await rechaza(call('mi-ficha-guardar', { documento: '9999999' }), 'SOLO_RRHH', 'CI ya cargada → SOLO_RRHH');
  await rechaza(call('mi-ficha-pedir-correccion', '  '), 'VALIDACION', 'pedir corrección sin texto → VALIDACION');
  const corr: any = await call('mi-ficha-pedir-correccion', 'Mi apellido es GÓMEZ con tilde');
  ok(corr?.ok === true, 'pedir corrección responde ok', corr);

  console.log('\n[D] mi-ficha-foto');
  await rechaza(call('mi-ficha-foto', 'data:text/plain;base64,aG9sYQ=='), 'FOTO_INVALIDA', 'no-imagen → FOTO_INVALIDA');
  v = await call('mi-ficha-foto', JPG);
  ok(v.faltantes.length === 0 && /^app:\/\//.test(String(v.imageUrl)), 'con foto la ficha queda completa', v);
  const c: any = await call('mi-ficha-cedula', JPG);
  ok(c?.ok === true, 'foto de cédula guardada como documento');

  console.log('\n[E] RRHH');
  v = await como(uRrhh, () => call('ficha-get', fAna.id));
  ok(v.grupoSanguineo === undefined && v.condicionesSalud === undefined, 'sin RRHH_FICHA_SALUD_VER no ve salud');
  await como(uRrhh, () => call('ficha-guardar', fAna.id, { grupoSanguineo: 'A-', telefono: '0981 999 888' }));
  v = await como(uSalud, () => call('ficha-get', fAna.id));
  ok(v.grupoSanguineo === 'O+' && v.condicionesSalud === 'ALERGIA A LA PENICILINA', 'con el permiso ve salud, y RRHH sin permiso no la pisó', v);
  ok(v.telefono === '0981 999 888', 'RRHH cambió el teléfono');
  await como(uRrhh, () => call('ficha-guardar', fAna.id, { documento: '4444556' }));
  await como(uRrhh, () => call('ficha-verificar', fAna.id));
  v = await call('mi-ficha-get');
  ok(v.documento === '4444556' && v.identidadSinVerificar === false && !!v.verificadaEn, 'RRHH corrige la CI y verifica la ficha');
  await como(uAna, () => rechaza(call('ficha-get', fAna.id), 'FORBIDDEN', 'el funcionario no usa los canales de RRHH'));

  await ds.destroy();
  console.log(`\n[ficha-e2e] RESULTADO: ${passed} passed, ${failed} failed.`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
