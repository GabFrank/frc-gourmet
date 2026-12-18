/**
 * E2E: Solicitudes del funcionario — fase B (vale). Ver también test-funcionario-ficha-e2e.ts.
 *  - Interruptor apagado, ficha incompleta, jornalero, monto > disponible, una abierta a la vez.
 *  - Disponible con un vale del mes; consultar → responder → aprobar crea un Vale SOLICITADO autorizado.
 *  - Nadie aprueba lo propio; doble aprobación no crea dos vales; rechazar exige motivo; cancelar la propia.
 * (Encabezado original de la fase A:) Handlers REALES contra SQLite temporal con todas
 * las migraciones (o Postgres con SOL_E2E_PG=<base>, que se vacía).
 *
 *  A) Migración SolicitudesFuncionario: up / down / up sin tocar personas ni funcionarios.
 *  B) mi-ficha-get: faltantes y salud propia; sin funcionario vinculado → SIN_FUNCIONARIO; sin permiso → FORBIDDEN.
 *  C) mi-ficha-guardar: completa la ficha; nombre/CI ya cargados → SOLO_RRHH; CI vacía la carga (sin verificar);
 *     CI inválida / duplicada; teléfono y ubicación inválidos; grupo sanguíneo fuera de lista.
 *  D) mi-ficha-foto: deja la ficha sin faltantes; no-imagen rechazada.
 *  E) RRHH: ficha-get sin RRHH_FICHA_SALUD_VER no ve salud; con el permiso sí; ficha-guardar sin el permiso no
 *     pisa salud; ficha-verificar limpia «sin verificar».
 *
 * Uso: npm run test:funcionario-ficha-e2e   ·   SOL_E2E_PG=ficha_e2e npm run test:funcionario-ficha-e2e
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
import { registerSolicitudesRrhhHandlers } from '../electron/handlers/solicitudes-rrhh.handler';
import { registerPdvEgresosHandlers } from '../electron/handlers/pdv-egresos.handler';
import { registerNotificacionesRrhhHandlers } from '../electron/handlers/notificaciones-rrhh.handler';
import { computeResumenCaja } from '../electron/utils/resumen-caja.utils';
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
  const dbFile = path.join(tmpDir, 'test-solicitudes-vale-e2e.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const pgDb = process.env['SOL_E2E_PG'];
  const ds = pgDb
    ? new DataSource({ ...(getDataSourceOptions(tmpDir, { type: 'postgres', host: process.env['PGHOST'] || '127.0.0.1', database: pgDb, username: process.env['PGUSER'] || 'postgres', password: process.env['PGPASSWORD'] || '' } as any) as any), synchronize: false, migrationsRun: false })
    : new DataSource({ ...(getDataSourceOptions(tmpDir) as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  if (pgDb) { await ds.query('DROP SCHEMA public CASCADE'); await ds.query('CREATE SCHEMA public'); }
  await ds.runMigrations({ transaction: 'each' });
  console.log(`[sol-e2e] ${pgDb ? 'postgres' : 'sqlite'} · migraciones OK`);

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


  const { Vale } = E('rrhh/vale.entity');
  const { ConfiguracionRrhh } = E('rrhh/configuracion-rrhh.entity');
  const { FuncionarioFicha } = E('rrhh/funcionario-ficha.entity');
  const pyg: any = await save(Moneda, { denominacion: 'GUARANI', simbolo: 'Gs', principal: true, activo: true, decimales: 0 });
  const permisos = async (u: any, rol: string, codigos: string[]) => {
    const role: any = await save(Role, { descripcion: rol, activo: true });
    await save(UsuarioRole, { usuario: u, role });
    for (const codigo of codigos) {
      let perm: any = await ds.getRepository(Permission).findOne({ where: { codigo } });
      if (!perm) perm = await save(Permission, { codigo, descripcion: codigo, activo: true });
      await save(RolePermission, { role, permission: perm });
    }
  };
  const mk = async (nick: string, perms: string[], func?: { jornalero?: boolean; completa?: boolean; salario?: number }) => {
    const u: any = await save(Usuario, { nickname: nick, password: 'x', activo: true });
    await permisos(u, 'R_' + nick, perms);
    if (!func) return { u, f: null as any };
    const p: any = await save(Persona, { nombre: nick, apellido: 'TEST', documento: String(1000000 + u.id), telefono: '0981 000 000', imageUrl: func.completa === false ? null : 'app://profile-images/x.jpg', activo: true });
    const f: any = await save(Funcionario, { persona: p, fechaIngreso: '2024-01-01', salarioBase: func.salario ?? 3000000, monedaSalario: pyg, activo: true, ipsActivo: false, esJornalero: !!func.jornalero, usuario: u });
    await save(FuncionarioFicha, { funcionario: f, contactoEmergenciaNombre: 'X', contactoEmergenciaTelefono: '0982 000 000', direccionLat: -25.3, direccionLng: -57.6, identidadCargadaPorFuncionario: false });
    return { u, f };
  };
  const PROPIA = ['RRHH_SOLICITUD_PROPIA'];
  const ana = await mk('ANA', PROPIA, {});
  const jor = await mk('JORNA', PROPIA, { jornalero: true });
  const inc = await mk('INCOMPLETA', PROPIA, { completa: false });
  const david = await mk('DAVID', [...PROPIA, 'RRHH_SOLICITUD_GESTIONAR'], {});
  const camila = await mk('CAMILA', ['RRHH_SOLICITUD_GESTIONAR']);

  let actual: any = ana.u;
  const como = async <T>(u: any, fn: () => Promise<T>) => { const prev = actual; actual = u; try { return await fn(); } finally { actual = prev; } };
  clearPermissionCache();
  registerFuncionarioFichaHandlers(ds, () => actual);
  registerSolicitudesRrhhHandlers(ds, () => actual);
  const vale = (monto: number) => ({ tipo: 'VALE', datos: { monto, monedaId: pyg.id, nota: 'PARA EL MÉDICO' } });

  console.log('\n[1] validaciones al crear');
  await rechaza(call('sol-crear', vale(100000)), 'APAGADO', 'interruptor apagado → APAGADO');
  const cfgs: any[] = await ds.getRepository(ConfiguracionRrhh).find({ where: [{ clave: 'SOLICITUDES_ACTIVAS' }, { clave: 'VALE_SOLICITUD_PORCENTAJE_MAX' }] as any });
  ok(cfgs.length === 2 && cfgs.find((c) => c.clave === 'SOLICITUDES_ACTIVAS')?.valor === 'false' && cfgs.find((c) => c.clave === 'VALE_SOLICITUD_PORCENTAJE_MAX')?.valor === '50',
    'la migración carga las claves: apagado y 50%');
  await ds.getRepository(ConfiguracionRrhh).update({ clave: 'SOLICITUDES_ACTIVAS' } as any, { valor: 'true' } as any);
  await como(inc.u, () => rechaza(call('sol-crear', vale(100000)), 'FICHA_INCOMPLETA', 'ficha incompleta → FICHA_INCOMPLETA'));
  await como(jor.u, () => rechaza(call('sol-crear', vale(100000)), 'SOLO_MENSUALEROS', 'jornalero → SOLO_MENSUALEROS'));
  await rechaza(call('sol-crear', vale(0)), 'VALIDACION', 'monto 0 → VALIDACION');
  const hoy = new Date();
  const fechaHoy = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-${String(hoy.getDate()).padStart(2, '0')}`;
  await save(Vale, { funcionario: ana.f, monto: 400000, fecha: fechaHoy, moneda: pyg, estado: 'CONFIRMADO', esAdelanto: true });
  let disp: any = await call('sol-vale-disponible');
  ok(disp.tope === 1500000 && disp.usado === 400000 && disp.disponible === 1100000, 'disponible = 50% de 3.000.000 − vale del mes', disp);
  await rechaza(call('sol-crear', vale(1200000)), 'SUPERA_DISPONIBLE', 'monto > disponible → SUPERA_DISPONIBLE');
  let s: any = await call('sol-crear', vale(500000));
  ok(s.estado === 'PENDIENTE' && s.datos.monto === 500000, 'solicitud creada PENDIENTE');
  await rechaza(call('sol-crear', vale(100000)), 'YA_HAY_UNA', 'segunda abierta → YA_HAY_UNA');
  const { NotificacionRrhh } = E('rrhh/notificacion-rrhh.entity');
  const notifs = async (u: any, tipo: string) => ds.getRepository(NotificacionRrhh).count({ where: { usuarioDestino: { id: u.id }, tipo } as any });
  ok((await notifs(camila.u, 'SOLICITUD_NUEVA')) === 1 && (await notifs(david.u, 'SOLICITUD_NUEVA')) === 1 && (await notifs(ana.u, 'SOLICITUD_NUEVA')) === 0,
    'aviso SOLICITUD_NUEVA a los que gestionan (no al que pide)');
  disp = await call('sol-vale-disponible');
  ok(disp.pendiente === 500000 && disp.disponible === 600000, 'la solicitud abierta descuenta del disponible', disp);

  console.log('\n[2] consultar, responder y aprobar');
  await rechaza(call('sol-aprobar', s.id), 'FORBIDDEN', 'el funcionario no puede aprobar');
  await como(camila.u, () => rechaza(call('sol-consultar', s.id, ' '), 'VALIDACION', 'consulta vacía → VALIDACION'));
  s = await como(camila.u, () => call('sol-consultar', s.id, '¿Para cuándo lo necesitás?'));
  ok(s.estado === 'CONSULTA' && s.mensajes.length === 1, 'consulta → CONSULTA con mensaje');
  await como(camila.u, () => rechaza(call('sol-aprobar', s.id), 'ESTADO_CAMBIO', 'no se aprueba en CONSULTA'));
  s = await call('sol-responder-consulta', s.id, 'Para el viernes');
  ok(s.estado === 'PENDIENTE' && s.mensajes.length === 2, 'respuesta → vuelve a PENDIENTE');
  // Dos aprobaciones a la vez. En SQLite hay una sola conexión: dos transacciones simultáneas se pisan
  // (el ROLLBACK de una deshace la otra), así que ahí se prueba en serie; en Postgres (pool), en paralelo.
  actual = camila.u;
  const [r1, r2] = pgDb
    ? await Promise.allSettled([call('sol-aprobar', s.id), call('sol-aprobar', s.id)])
    : [await Promise.allSettled([call('sol-aprobar', s.id)]).then((x) => x[0]), await Promise.allSettled([call('sol-aprobar', s.id)]).then((x) => x[0])];
  actual = ana.u;
  ok([r1, r2].filter((r) => r.status === 'rejected' && (r as any).reason?.code === 'ESTADO_CAMBIO').length === 1, 'la segunda aprobación → ESTADO_CAMBIO');
  const vales = await ds.getRepository(Vale).find({ where: { funcionario: { id: ana.f.id }, estado: 'SOLICITADO' } as any, relations: ['autorizadoPor'] });
  ok(vales.length === 1, 'doble aprobación → un solo vale', { r1: r1.status, r2: r2.status, n: vales.length });
  ok(Number(vales[0]?.monto) === 500000 && !!(vales[0] as any)?.autorizadoPor && (vales[0] as any).esAdelanto === true, 'vale SOLICITADO autorizado, adelanto, sin mover caja');
  s = (await call('sol-mis-solicitudes'))[0];
  ok(s.estado === 'APROBADA' && s.valeId === vales[0]?.id, 'solicitud APROBADA y enlazada al vale');
  ok((await notifs(ana.u, 'SOLICITUD_CONSULTA')) === 1 && (await notifs(ana.u, 'SOLICITUD_RESUELTA')) === 1, 'al funcionario le llegan la consulta y la resolución');

  console.log('\n[3] lo propio, rechazar y cancelar');
  const sd: any = await como(david.u, () => call('sol-crear', vale(100000)));
  await como(david.u, () => rechaza(call('sol-aprobar', sd.id), 'PROPIA_NO', 'David no aprueba su propia solicitud'));
  await como(camila.u, () => rechaza(call('sol-rechazar', sd.id, ''), 'VALIDACION', 'rechazar sin motivo → VALIDACION'));
  const rech: any = await como(camila.u, () => call('sol-rechazar', sd.id, 'Ya pediste este mes'));
  ok(rech.estado === 'RECHAZADA' && rech.respuesta === 'Ya pediste este mes', 'rechazada con motivo');
  const sa: any = await call('sol-crear', vale(50000));
  const canc: any = await call('sol-cancelar', sa.id);
  ok(canc.estado === 'CANCELADA', 'el funcionario cancela la suya');
  await como(david.u, () => rechaza(call('sol-cancelar', sa.id), 'NO_ENCONTRADO', 'no cancela la ajena'));
  await ds.getRepository(ConfiguracionRrhh).update({ clave: 'SOLICITUDES_ACTIVAS' } as any, { valor: 'false' } as any);
  const sb: any = await ds.getRepository(E('rrhh/solicitudes/solicitud-rrhh.entity').SolicitudRrhh).save({ tipo: 'VALE', funcionario: { id: ana.f.id }, estado: 'PENDIENTE', datos: JSON.stringify({ monto: 10000, monedaId: pyg.id }) } as any);
  const rb: any = await como(camila.u, () => call('sol-rechazar', sb.id, 'Cerramos el mes'));
  ok(rb.estado === 'RECHAZADA', 'con el interruptor apagado lo abierto se sigue resolviendo');

  console.log('\n[4] pagar el vale autorizado desde la caja del PdV (pagar-vale-caja, el canal de siempre)');
  const cajero = await mk('CAJERO', ['VENTAS_PDV', 'PDV_PAGAR_VALE', 'PDV_ANULAR_EGRESO', 'FINANCIERO_CAJA_VER']);
  registerPdvEgresosHandlers(ds, () => actual);
  const { Caja } = E('financiero/caja.entity');
  const { Conteo } = E('financiero/conteo.entity');
  const { Dispositivo } = E('financiero/dispositivo.entity');
  const { EgresoCaja } = E('financiero/egreso-caja.entity');
  const { FormasPago } = E('compras/forma-pago.entity');
  const efectivo: any = await save(FormasPago, { nombre: 'EFECTIVO', activo: true, movimentaCaja: true, principal: true });
  let nDisp = 0;
  const nuevaCaja = async () => {
    const disp: any = await save(Dispositivo, { nombre: `TERMINAL ${++nDisp}`, activo: true });
    const conteo: any = await save(Conteo, { activo: true, tipo: 'APERTURA', fecha: new Date() });
    return save<any>(Caja, { estado: 'ABIERTO', activo: true, fechaApertura: new Date(), conteoApertura: { id: conteo.id }, dispositivo: { id: disp.id } });
  };
  const caja: any = await nuevaCaja();
  const autorizado = vales[0];
  const pagar = () => call('pagar-vale-caja', { cajaId: caja.id, valeId: autorizado.id, formaPagoId: efectivo.id });
  await rechaza(pagar(), 'FORBIDDEN', 'el funcionario sin PDV_PAGAR_VALE no paga');
  await como(cajero.u, async () => {
    const pend: any[] = await call('get-vales-pendientes-funcionario', ana.f.id);
    ok(pend.some((v) => v.id === autorizado.id), 'el PdV ve el vale autorizado entre los pendientes de Ana');
    const cerrada: any = await nuevaCaja();
    await ds.getRepository(Caja).update(cerrada.id, { estado: 'CERRADO', fechaCierre: new Date() } as any);
    const e2 = await call('pagar-vale-caja', { cajaId: cerrada.id, valeId: autorizado.id, formaPagoId: efectivo.id }).then(() => null, (x: any) => x);
    ok(!!e2 && (await ds.getRepository(Vale).findOneBy({ id: autorizado.id }) as any).estado === 'SOLICITADO', 'caja cerrada → error y el vale sigue autorizado');
    const r1 = await pagar().then(() => 'ok', () => 'err');
    const r2 = await pagar().then(() => 'ok', () => 'err');
    const egresos: any[] = await ds.getRepository(EgresoCaja).find({ where: { valeId: autorizado.id, estado: 'ACTIVO' } as any });
    ok(r1 === 'ok' && r2 === 'err' && egresos.length === 1, 'pagar dos veces → un solo egreso', { r1, r2, n: egresos.length });
    const v1: any = await ds.getRepository(Vale).findOne({ where: { id: autorizado.id }, relations: ['autorizadoPor'] });
    ok(v1.estado === 'CONFIRMADO' && !v1.movimientoId && !v1.liquidacionId, 'vale CONFIRMADO (lo descuenta la liquidación), sin caja mayor');
    ok(v1.autorizadoPor?.id === camila.u.id, 'pagarlo no pisa a quien lo autorizó (Camila, no el cajero)');
    ok(Number(egresos[0].monto) === 500000 && egresos[0].tipo === 'VALE' && egresos[0].valeCreado === false, 'egreso de caja tipo VALE por el monto autorizado');
    const resumen: any = await computeResumenCaja(ds, caja.id);
    ok(JSON.stringify(resumen).includes('500000'), 'el pago entra en el resumen de cierre de la caja');
    await call('anular-egreso-caja', egresos[0].id, 'me equivoqué');
    const v2: any = await ds.getRepository(Vale).findOne({ where: { id: autorizado.id }, relations: ['autorizadoPor'] });
    ok(v2.estado === 'SOLICITADO' && v2.autorizadoPor?.id === camila.u.id, 'anular el egreso → el vale vuelve a autorizado pendiente');
    await pagar();
    const eg2: any = (await ds.getRepository(EgresoCaja).find({ where: { valeId: autorizado.id, estado: 'ACTIVO' } as any }))[0];
    await ds.getRepository(Vale).update(autorizado.id, { liquidacionId: 999 } as any);
    const e3 = await call('anular-egreso-caja', eg2.id, 'tarde').then(() => null, (x: any) => x);
    ok(!!e3 && /liquidaci/i.test(String(e3.message)) && (await ds.getRepository(EgresoCaja).findOneBy({ id: eg2.id }) as any).estado === 'ACTIVO',
      'no se anula el pago de un vale ya incluido en una liquidación (aunque sea borrador)');
    await ds.getRepository(Vale).update(autorizado.id, { liquidacionId: null } as any);
  });

  console.log('\n[5] mis avisos (funcionario sin RRHH_NOTIFICACIONES_VER)');
  registerNotificacionesRrhhHandlers(ds, () => actual);
  const mios: any[] = await call('mis-notificaciones-rrhh');
  ok(mios.length >= 2 && mios.every((n: any) => ['SOLICITUD_CONSULTA', 'SOLICITUD_RESUELTA'].includes(n.tipo)), 'Ana ve solo sus avisos', mios.map((n: any) => n.tipo));
  await call('marcar-mi-notificacion-leida', mios[0].id);
  const ajena: any = (await ds.getRepository(NotificacionRrhh).find({ where: { usuarioDestino: { id: camila.u.id } } as any }))[0];
  await call('marcar-mi-notificacion-leida', ajena.id);
  ok(!!(await ds.getRepository(NotificacionRrhh).findOneBy({ id: mios[0].id }) as any).fechaLeida
    && !(await ds.getRepository(NotificacionRrhh).findOneBy({ id: ajena.id }) as any).fechaLeida, 'marca leída la suya y no la ajena');
  const viejo: any[] = await call('get-notificaciones-rrhh', {});
  ok(viejo.length > 0 && viejo.every((n: any) => n.usuarioDestino?.id === ana.u.id), 'get-notificaciones-rrhh sin RRHH_NOTIFICACIONES_VER: solo los propios');

  await ds.destroy();
  console.log(`\n[sol-e2e] RESULTADO: ${passed} passed, ${failed} failed.`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
