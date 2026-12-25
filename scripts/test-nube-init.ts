/**
 * Nube fase 0, puntos 4 y 9 de la auditoría del 24/12: init del Postgres de la nube
 * (deploy/nube/init) y ciclo de copia (deploy/nube/copiar.sh), contra el Postgres de la estación.
 * La «base del local» es la copia de Don Franco de la estación (donfranco_copia); nada sale de acá.
 *
 * A) exclusiones.txt coincide con copia-exclusiones.ts
 * B) init.sh dos veces (idempotente): roles, bases, tablas, bandeja cerrada, rol de lectura read-only
 * C) primer ciclo con nube_estado vacío → copia_a activa, tablas excluidas vacías, columnas limpias,
 *    alerta «primer ciclo»; nube_lectura lee y no escribe
 * D) segundo ciclo con la versión de la imagen anotada → copia_b, alerta borrada
 * E) copia más nueva que la imagen → no se activa, alerta, código 1
 * F) flock: con otra copia corriendo, este ciclo se salta
 * G) local que no responde: sin latido → local=apagado y sin alerta; con latido → alerta
 *
 * Sin Postgres local, sin donfranco_copia o sin pg_dump/flock: SKIP. Uso: npm run test:nube-init
 */
import { execSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

let passed = 0;
let failed = 0;
const check = (name: string, ok: boolean, extra?: any) => {
  if (ok) { passed++; console.log(`  ✓ ${name}`); } else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra).slice(0, 600) : ''); }
};

const RAIZ = path.resolve(__dirname, '..');
const PGH = process.env['NUBE_TEST_PGHOST'] || '127.0.0.1';
const ORIGEN = process.env['NUBE_TEST_ORIGEN'] || 'donfranco_copia';
const q = (db: string, sql: string, user = 'postgres') =>
  execSync(`psql -h ${PGH} -U ${user} -d ${db} -X -v ON_ERROR_STOP=1 -Atq`, { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();

function limpiar() {
  q('postgres', `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('copia_a','copia_b','nube_bandeja')`);
  for (const d of ['copia_a', 'copia_b', 'nube_bandeja']) q('postgres', `DROP DATABASE IF EXISTS ${d}`);
  q('postgres', `DROP ROLE IF EXISTS nube_lectura; DROP ROLE IF EXISTS nube_app;`);
}

async function main() {
  console.log('A) exclusiones.txt');
  require('ts-node').register({ transpileOnly: true, project: path.join(RAIZ, 'tsconfig.typeorm.json') });
  const { textoExclusiones } = require('../electron/services/nube/copia-exclusiones');
  check('deploy/nube/exclusiones.txt = copia-exclusiones.ts', fs.readFileSync(path.join(RAIZ, 'deploy/nube/exclusiones.txt'), 'utf8') === textoExclusiones());

  try {
    execSync('command -v pg_dump pg_restore pg_isready flock ionice', { stdio: 'pipe', shell: '/bin/bash' });
    if (q('postgres', `SELECT 1 FROM pg_database WHERE datname='${ORIGEN}'`) !== '1') throw new Error(`no existe ${ORIGEN}`);
    if (q('postgres', `SELECT 1 FROM pg_database WHERE datname IN ('copia_a','copia_b','nube_bandeja') AND NOT EXISTS (SELECT 1 FROM pg_database WHERE datname='${ORIGEN}')`) === '1') throw new Error('raro');
  } catch (e: any) {
    console.log(`SKIP del resto: ${String(e?.message ?? e).split('\n')[0]}`);
    if (failed) process.exit(1);
    return;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nube-init-'));
  const sec = path.join(tmp, 'secretos');
  const trabajo = path.join(tmp, 'trabajo');
  fs.mkdirSync(sec, { mode: 0o700 });
  fs.mkdirSync(trabajo, { mode: 0o700 });
  const poner = (n: string, v: string) => fs.writeFileSync(path.join(sec, n), v + '\n', { mode: 0o600 });
  poner('pg_superclave', 'x');
  const hex = () => require('crypto').randomBytes(24).toString('hex');
  poner('lectura_clave', hex());
  poner('app_clave', hex());
  poner('local_dsn', `postgresql://postgres@${PGH}:5432/${ORIGEN}`);
  const env = { ...process.env, SECRETOS: sec, TRABAJO: trabajo, NUBE_PG_HOST: PGH, EXCLUSIONES: path.join(RAIZ, 'deploy/nube/exclusiones.txt'), TZ: 'America/Asuncion' };
  const correr = (script: string) => spawnSync('bash', [path.join(RAIZ, 'deploy/nube', script)], { env, encoding: 'utf8', timeout: 240_000 });
  const est = (k: string) => q('nube_bandeja', `SELECT valor FROM nube_estado WHERE clave='${k}'`);

  limpiar();
  try {
    console.log('B) init idempotente');
    let r = correr('init/init.sh');
    check('init.sh (1.ª vez) → 0', r.status === 0, r.stderr);
    r = correr('init/init.sh');
    check('init.sh (2.ª vez) → 0', r.status === 0, r.stderr);
    check('bases copia_a, copia_b y nube_bandeja', r.stdout.includes('copia_a copia_b nube_bandeja'), r.stdout);
    check('tablas de la bandeja', ['nube_auditoria', 'nube_estado', 'nube_sesion', 'pedido_remoto'].every((t) => r.stdout.includes(t)), r.stdout);
    check('la bandeja arranca cerrada', est('bandeja_abierta') === 'false');
    check('nube_lectura: transacciones read-only por defecto', q('postgres', `SELECT array_to_string(setconfig, ',') FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole WHERE r.rolname = 'nube_lectura'`).includes('default_transaction_read_only=on'));
    check('nube_app no es superusuario ni crea bases', q('postgres', `SELECT rolsuper OR rolcreatedb FROM pg_roles WHERE rolname='nube_app'`) === 'f');

    console.log('C) primer ciclo con nube_estado vacío');
    const t0 = Date.now();
    r = correr('copiar.sh');
    check('copiar.sh → 0', r.status === 0, r.stderr + r.stdout);
    console.log(`    (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    check('copia_a activa', est('copia_activa') === 'copia_a');
    check('hora de la copia anotada', /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(est('copia_hora')));
    check('alerta de primer ciclo', est('alerta').includes('primer ciclo'));
    check('local=prendido', est('local') === 'prendido');
    for (const l of fs.readFileSync(env.EXCLUSIONES, 'utf8').split('\n')) {
      const [tipo, valor] = l.split(' ');
      if (tipo === 'tabla') check(`tabla ${valor} vacía`, q('copia_a', `SELECT count(*) FROM "${valor}"`) === '0');
      if (tipo === 'columna') {
        const [t, c] = valor.split('.');
        check(`columna ${valor} vacía`, q('copia_a', `SELECT count(*) FROM "${t}" WHERE "${c}" IS NOT NULL`) === '0');
      }
    }
    check('nube_lectura lee la copia', Number(q('copia_a', 'SELECT count(*) FROM ventas', 'nube_lectura')) > 0);
    let escribio = true;
    try { q('copia_a', 'UPDATE ventas SET id = id WHERE false', 'nube_lectura'); } catch { escribio = false; }
    check('nube_lectura no escribe', !escribio);
    check('no quedan dumps en el directorio de trabajo', fs.readdirSync(trabajo).filter((f) => f.startsWith('dump')).length === 0);

    console.log('D) segundo ciclo con la versión de la imagen');
    q('nube_bandeja', `INSERT INTO nube_estado VALUES ('migracion_imagen','9999999999999') ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor`);
    r = correr('copiar.sh');
    check('copiar.sh → 0 y copia_b activa', r.status === 0 && est('copia_activa') === 'copia_b', r.stderr);
    check('alerta borrada', est('alerta') === '');

    console.log('E) copia más nueva que la imagen');
    q('nube_bandeja', `UPDATE nube_estado SET valor = '1000000000000' WHERE clave = 'migracion_imagen'`);
    r = correr('copiar.sh');
    check('código 1', r.status === 1, r.status);
    check('sigue copia_b', est('copia_activa') === 'copia_b');
    check('alerta «nube desactualizada»', est('alerta').includes('nube desactualizada'));

    console.log('F) flock');
    const otra = spawnSync('bash', ['-c', `flock "${trabajo}/copiar.lock" bash "${path.join(RAIZ, 'deploy/nube/copiar.sh')}"`], { env, encoding: 'utf8', timeout: 30_000 });
    check('con el lock tomado, se salta (0)', otra.status === 0 && otra.stderr.includes('se salta'), otra.stderr);

    console.log('G) local que no responde');
    poner('local_dsn', `postgresql://postgres@${PGH}:1/${ORIGEN}`);
    q('nube_bandeja', `DELETE FROM nube_estado WHERE clave IN ('alerta','latido_local')`);
    r = correr('copiar.sh');
    check('sin latido: 0, local=apagado, sin alerta', r.status === 0 && est('local') === 'apagado' && est('alerta') === '', [r.status, r.stderr]);
    q('nube_bandeja', `INSERT INTO nube_estado VALUES ('latido_local', '${new Date().toISOString()}')`);
    r = correr('copiar.sh');
    check('con latido: 1 y alerta «no responde por la malla»', r.status === 1 && est('alerta').includes('malla'), [r.status, est('alerta')]);
    poner('local_dsn', `postgresql://postgres@${PGH}:5432/no_existe_${Date.now()}`);
    q('nube_bandeja', `DELETE FROM nube_estado WHERE clave IN ('alerta')`);
    r = correr('copiar.sh');
    check('fallo no previsto (base inexistente) → código ≠ 0 y alerta', r.status !== 0 && est('alerta').includes('la copia falló'), [r.status, est('alerta')]);
  } finally {
    limpiar();
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log(`\n${passed} OK, ${failed} fallaron`);
  if (failed) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
