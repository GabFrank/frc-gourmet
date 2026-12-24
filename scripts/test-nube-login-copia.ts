/**
 * Nube fase 0, puntos 10 y 11 de la auditoría del 24/12: login, renovación y cierre de sesión
 * en el nodo de la nube SIN escribir en la copia, con usuarios reales de la copia de Don Franco,
 * y pantallas que piden columnas que la copia todavía no tiene.
 *
 * Arma, en el Postgres de la estación:
 *  - `nube_test_copia`: clon de `donfranco_copia` (solo estación), con la contraseña de un
 *    usuario real cambiada a una conocida EN EL CLON, y el rol `nube_test_lectura` (solo SELECT);
 *  - `nube_test_bandeja`: base de la bandeja (sesiones y auditoría).
 * El servidor corre con FRC_MODO=cloud-readonly, conectado a la copia con el rol de solo lectura.
 *
 * A) login con un usuario real → 200; la sesión queda en nube_sesion (solo el hash)
 * B) renovar → token nuevo; reusar el viejo → 401; dos renovaciones a la vez → una sola gana
 * C) logout → el token ya no renueva; usuario inactivo en la copia → 401 y revoca todo
 * D) la copia no se tocó: n_tup_ins/upd/del iguales antes y después; refresh_tokens y login_sessions sin filas
 * E) copia más vieja que la imagen: falta una columna → 409 con aviso claro (no el error crudo)
 * F) clave mal 5 veces → el sexto intento da 429 (freno por usuario)
 *
 * Sin Postgres local o sin donfranco_copia: SKIP (no falla). Uso: npm run test:nube-login-copia
 */
import 'reflect-metadata';
import './_electron-mock';
import { execSync } from 'child_process';
import Fastify from 'fastify';
import { DataSource } from 'typeorm';
import { createDataSource } from '../src/app/database/database.config';

let passed = 0;
let failed = 0;
const check = (name: string, ok: boolean, extra?: any) => {
  if (ok) { passed++; console.log(`  ✓ ${name}`); } else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
};

const PG = process.env['NUBE_TEST_PG'] || 'postgresql://postgres@127.0.0.1:5432';
const ORIGEN = process.env['NUBE_TEST_ORIGEN'] || 'donfranco_copia';
const psql = (db: string, sql: string) => execSync(`psql "${PG}/${db}" -v ON_ERROR_STOP=1 -Atq`, { input: sql, encoding: 'utf8' }).trim();

async function main() {
  try {
    if (psql('postgres', `SELECT 1 FROM pg_database WHERE datname='${ORIGEN}'`) !== '1') throw new Error(`no existe ${ORIGEN}`);
  } catch (e: any) {
    console.log(`SKIP: sin Postgres local o sin ${ORIGEN} (${String(e?.message ?? e).split('\n')[0]})`);
    return;
  }

  console.log('Preparando el clon de la copia…');
  psql('postgres', `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('nube_test_copia','nube_test_bandeja')`);
  psql('postgres', 'DROP DATABASE IF EXISTS nube_test_copia');
  psql('postgres', 'DROP DATABASE IF EXISTS nube_test_bandeja');
  psql('postgres', `CREATE DATABASE nube_test_copia TEMPLATE ${ORIGEN}`);
  psql('postgres', 'CREATE DATABASE nube_test_bandeja');
  psql('postgres', `DO $$BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='nube_test_lectura') THEN CREATE ROLE nube_test_lectura LOGIN PASSWORD 'x'; END IF; END$$`);
  // Lo mismo que hace copiar.sh: tablas de secretos vacías y grants de solo lectura.
  psql('nube_test_copia', `TRUNCATE refresh_tokens, login_sessions CASCADE;
    REVOKE ALL ON SCHEMA public FROM PUBLIC;
    GRANT CONNECT ON DATABASE nube_test_copia TO nube_test_lectura;
    GRANT USAGE ON SCHEMA public TO nube_test_lectura;
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO nube_test_lectura;`);

  // Usuario real de la copia (activo, sin cambio de clave pendiente) con una clave conocida, solo en el clon.
  const bcrypt = require('bcryptjs');
  const fila = psql('nube_test_copia', `SELECT id || '|' || nickname FROM usuarios WHERE activo AND NOT COALESCE(must_change_password,false) ORDER BY id LIMIT 1`);
  const [idStr, nickname] = fila.split('|');
  const usuarioId = Number(idStr);
  psql('nube_test_copia', `UPDATE usuarios SET password = '${bcrypt.hashSync('clave-de-prueba', 4)}' WHERE id = ${usuarioId}`);
  check(`hay un usuario real para probar (${nickname})`, usuarioId > 0);

  process.env['FRC_MODO'] = 'cloud-readonly';
  const copia: DataSource = await createDataSource('/tmp', {
    type: 'postgres', host: '127.0.0.1', port: 5432, database: 'nube_test_copia', username: 'nube_test_lectura', password: 'x',
  } as any);
  const { iniciarBandeja, registerNubeRoutes } = require('../electron/server/nube-routes');
  const bandeja: DataSource = await iniciarBandeja(`${PG}/nube_test_bandeja`);

  const stats = () => psql('nube_test_copia', `SELECT sum(n_tup_ins)||'/'||sum(n_tup_upd)||'/'||sum(n_tup_del) FROM pg_stat_user_tables`);
  psql('nube_test_copia', 'SELECT pg_stat_clear_snapshot()');
  const antes = stats();

  const { registerAuthPlugin } = require('../electron/server/auth-middleware');
  const { registerAuthRoutes } = require('../electron/server/auth-routes');
  const app = Fastify();
  registerNubeRoutes(app);
  await registerAuthPlugin(app);
  registerAuthRoutes(app, copia);
  await app.ready();
  const post = (url: string, payload: any) => app.inject({ method: 'POST', url, payload });

  console.log('A) login con usuario real, sin escribir en la copia');
  let r = await post('/api/auth/login', { nickname, password: 'clave-de-prueba' });
  const login = r.json();
  check('login → 200 con tokens', r.statusCode === 200 && !!login.accessToken && !!login.refreshToken, r.body.slice(0, 300));
  const ses = await bandeja.query(`SELECT token_hash, usuario_id FROM nube_sesion`);
  check('la sesión queda en nube_sesion, solo el hash', ses.length === 1 && Number(ses[0].usuario_id) === usuarioId && ses[0].token_hash !== login.refreshToken);

  console.log('B) renovación');
  r = await post('/api/auth/refresh', { refreshToken: login.refreshToken });
  const ren = r.json();
  check('renovar → token nuevo', r.statusCode === 200 && !!ren.accessToken && ren.refreshToken !== login.refreshToken, r.body.slice(0, 200));
  r = await post('/api/auth/refresh', { refreshToken: login.refreshToken });
  check('reusar el token viejo → 401', r.statusCode === 401, r.statusCode);
  const [x1, x2] = await Promise.all([post('/api/auth/refresh', { refreshToken: ren.refreshToken }), post('/api/auth/refresh', { refreshToken: ren.refreshToken })]);
  const ganadores = [x1, x2].filter((x) => x.statusCode === 200);
  check('dos renovaciones a la vez con el mismo token → una sola gana', ganadores.length === 1, [x1.statusCode, x2.statusCode]);

  console.log('C) logout e inactivo');
  const vigente = ganadores[0].json().refreshToken;
  r = await post('/api/auth/logout', { refreshToken: vigente });
  check('logout → 200', r.statusCode === 200);
  r = await post('/api/auth/refresh', { refreshToken: vigente });
  check('después del logout no renueva', r.statusCode === 401);
  r = await post('/api/auth/login', { nickname, password: 'clave-de-prueba' });
  const otro = r.json().refreshToken;
  psql('nube_test_copia', `UPDATE usuarios SET activo = false WHERE id = ${usuarioId}`); // lo hace el «local» (dueño de la base), no la nube
  r = await post('/api/auth/refresh', { refreshToken: otro });
  const abiertas = await bandeja.query(`SELECT count(*) AS n FROM nube_sesion WHERE usuario_id = $1 AND revocado_en IS NULL`, [usuarioId]);
  check('usuario inactivo en la copia → 401 y sesiones revocadas', r.statusCode === 401 && Number(abiertas[0].n) === 0, [r.statusCode, abiertas]);
  r = await post('/api/auth/login', { nickname, password: 'clave-de-prueba' });
  check('usuario inactivo no entra', r.statusCode === 401);
  psql('nube_test_copia', `UPDATE usuarios SET activo = true WHERE id = ${usuarioId}`);

  console.log('D) la copia no se tocó desde la nube');
  // Los dos UPDATE de C) los hizo el «local»: se descuentan.
  await new Promise((res) => setTimeout(res, 700));
  psql('nube_test_copia', 'SELECT pg_stat_clear_snapshot()');
  const despues = stats();
  const [ia, ua, da] = antes.split('/').map(Number);
  const [ib, ub, db] = despues.split('/').map(Number);
  check('sin INSERT ni DELETE en la copia', ib === ia && db === da, { antes, despues });
  check('solo los 2 UPDATE del local', ub - ua === 2, { antes, despues });
  check('refresh_tokens y login_sessions siguen vacías', psql('nube_test_copia', 'SELECT (SELECT count(*) FROM refresh_tokens) + (SELECT count(*) FROM login_sessions)') === '0');
  let escribe = '';
  try { await copia.query(`UPDATE usuarios SET activo = activo WHERE id = ${usuarioId}`); } catch (e: any) { escribe = String(e?.driverError?.code ?? e?.code); }
  check('el rol de la nube no puede escribir (42501)', escribe === '42501', escribe);

  console.log('E) copia más vieja que la imagen');
  const { traducirErrorNube } = require('../electron/server/nube-lectura');
  psql('nube_test_copia', 'ALTER TABLE vales DROP COLUMN IF EXISTS descripcion');
  let err: any = null;
  try {
    const { Vale } = require('../src/app/database/entities/rrhh/vale.entity');
    await copia.getRepository(Vale).find({ take: 1 });
  } catch (e) { err = e; }
  const t = traducirErrorNube(err);
  check('la pantalla de vales falla con columna inexistente (42703)', String(err?.driverError?.code ?? err?.code) === '42703', err?.message);
  check('se traduce a 409 con aviso claro', t?.status === 409 && /VERSIÓN MÁS NUEVA/.test(t.error), t);
  check('el error de escritura se traduce a 403 de solo lectura', traducirErrorNube({ code: '42501' })?.status === 403);
  check('cualquier otro error sigue como 500', traducirErrorNube(new Error('otra cosa')) === null);

  console.log('F) freno por usuario');
  await post('/api/auth/login', { nickname, password: 'clave-de-prueba' }); // un login bueno limpia los fallos de C)
  const codigos: number[] = [];
  for (let i = 0; i < 6; i++) codigos.push((await post('/api/auth/login', { nickname, password: 'mal' })).statusCode);
  check('5 fallos → 401; el sexto → 429', codigos.slice(0, 5).every((c) => c === 401) && codigos[5] === 429, codigos);
  const aud = await bandeja.query(`SELECT evento, detalle FROM nube_auditoria WHERE evento LIKE 'LOGIN_%'`);
  check('auditoría de logins sin la clave', aud.length >= 8 && aud.every((a: any) => !String(a.detalle).includes('clave-de-prueba')));

  await app.close();
  await copia.destroy();
  await bandeja.destroy();
  psql('postgres', 'DROP DATABASE IF EXISTS nube_test_copia');
  psql('postgres', 'DROP DATABASE IF EXISTS nube_test_bandeja');
  console.log(`\n${passed} OK, ${failed} fallaron`);
  if (failed) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
