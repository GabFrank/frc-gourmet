/**
 * POS integrado: migración PosIntegrado (up / down / up), columnas contra las entidades y los
 * índices únicos que son reglas de negocio (lock por POS, una línea por cobro, etiqueta única).
 * SQLite, o Postgres con POS_PG=<base> (127.0.0.1, usuario PGUSER o postgres; la base se vacía).
 * Uso: npm run test:pos-integrado-migracion
 */
import 'reflect-metadata';
import './_electron-mock';
import * as fs from 'fs';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { getDataSourceOptions } from '../src/app/database/database.config';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}
const TABLAS_NUEVAS = ['pos_intentos_cobro', 'pos_intentos_cobro_log'];
const TABLAS_TOCADAS = ['maquinas_pos', 'pagos_detalles'];

async function falla(fn: () => Promise<any>): Promise<boolean> {
  try { await fn(); return false; } catch { return true; }
}

async function main() {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, 'test-pos-integrado-migracion.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const pgDb = process.env['POS_PG'];
  const ds = pgDb
    ? new DataSource({ ...(getDataSourceOptions(tmpDir, { type: 'postgres', host: process.env['PGHOST'] || '127.0.0.1', database: pgDb, username: process.env['PGUSER'] || 'postgres', password: process.env['PGPASSWORD'] || '' } as any) as any), synchronize: false, migrationsRun: false })
    : new DataSource({ ...(getDataSourceOptions(tmpDir) as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  if (pgDb) { await ds.query('DROP SCHEMA public CASCADE'); await ds.query('CREATE SCHEMA public'); }
  console.log(`[pos-migracion] ${pgDb ? 'postgres' : 'sqlite'}`);
  const tablaMig = (ds.options as any).migrationsTableName || 'migrations';
  const p = (i: number) => (pgDb ? `$${i}` : '?');

  const esquema = async (): Promise<Record<string, string[]>> => {
    const filas: { t: string; c: string }[] = pgDb
      ? await ds.query(`SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = 'public'`)
      : (await Promise.all(
          (await ds.query(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)).map(async (r: any) =>
            (await ds.query(`PRAGMA table_info('${r.name}')`)).map((c: any) => ({ t: r.name, c: c.name })),
          ),
        )).flat();
    const out: Record<string, string[]> = {};
    for (const f of filas) if (f.t !== tablaMig) (out[f.t] ??= []).push(f.c);
    for (const k of Object.keys(out)) out[k].sort();
    return out;
  };
  const canon = (e: Record<string, string[]>) => JSON.stringify(Object.keys(e).sort().map((t) => [t, e[t]]));

  const migs = ds.migrations.map((m: any) => m.name || m.constructor.name);
  const nombre = migs.find((n) => /PosIntegrado/.test(n));
  ok(!!nombre, 'la migración está registrada');
  const posteriores = nombre ? migs.length - 1 - migs.indexOf(nombre) : 0;
  const hasta = async () => {
    await ds.runMigrations({ transaction: 'each' });
    for (let i = 0; i < posteriores; i++) await ds.undoLastMigration({ transaction: 'each' });
  };

  // Las entidades describen el esquema COMPLETO (todas las migraciones): se comparan contra ése, no
  // contra el esquema a mitad de camino, que pierde columnas que agrega una migración posterior.
  await ds.runMigrations({ transaction: 'each' });
  const completo = await esquema();
  for (let i = 0; i < posteriores; i++) await ds.undoLastMigration({ transaction: 'each' });
  const con = await esquema();
  ok(TABLAS_NUEVAS.every((t) => !!con[t]), 'up crea pos_intentos_cobro y pos_intentos_cobro_log');
  const difs: string[] = [];
  for (const meta of ds.entityMetadatas.filter((m) => [...TABLAS_NUEVAS, ...TABLAS_TOCADAS].includes(m.tableName))) {
    const ent = meta.columns.map((c) => c.databaseName).sort();
    if (JSON.stringify(ent) !== JSON.stringify(completo[meta.tableName])) difs.push(`${meta.tableName}: ${JSON.stringify(ent)} vs ${JSON.stringify(completo[meta.tableName])}`);
  }
  ok(difs.length === 0, 'las columnas coinciden con las entidades (nuevas y tocadas)', difs);

  // ── Reglas en la base ──
  const ins = (lock: number | null, factura: string, token: string) => ds.query(
    `INSERT INTO "pos_intentos_cobro" ("token","factura_nro","maquina_pos_id","lock_maquina_pos_id","integracion","operacion","monto") VALUES (${p(1)},${p(2)},${p(3)},${p(4)},${p(5)},${p(6)},${p(7)})`,
    [token, factura, 1, lock, 'X', 'TARJETA_CONTADO', 1000],
  );
  await ins(1, '1000000000001', 't1');
  ok(await falla(() => ins(1, '1000000000002', 't2')), 'lock: segundo cobro en curso sobre el mismo POS rechazado por la base');
  ok(!(await falla(() => ins(2, '1000000000003', 't3'))), 'otro POS no choca');
  ok(!(await falla(() => ins(null, '1000000000004', 't4'))) && !(await falla(() => ins(null, '1000000000005', 't5'))), 'varios intentos terminados (lock NULL) conviven');
  ok(await falla(() => ins(null, '1000000000004', 't6')), 'factura_nro repetido rechazado');
  ok(await falla(() => ins(null, '1000000000099', 't1')), 'token repetido rechazado');

  const tablaPD = 'pagos_detalles';
  const colsPD: string[] = con[tablaPD];
  ok(colsPD.includes('pos_intento_id'), 'pagos_detalles.pos_intento_id');
  // El único de pos_intento_id: probado sobre el índice, sin depender de los NOT NULL de la tabla.
  const idx: any[] = pgDb
    ? await ds.query(`SELECT indexdef AS d FROM pg_indexes WHERE indexname = 'UQ_pagos_detalles_pos_intento'`)
    : await ds.query(`SELECT sql AS d FROM sqlite_master WHERE name = 'UQ_pagos_detalles_pos_intento'`);
  ok(idx.length === 1 && /UNIQUE/i.test(idx[0].d), 'índice único de pagos_detalles.pos_intento_id', idx);
  const idx2: any[] = pgDb
    ? await ds.query(`SELECT indexdef AS d FROM pg_indexes WHERE indexname = 'UQ_maquinas_pos_codigo_barra'`)
    : await ds.query(`SELECT sql AS d FROM sqlite_master WHERE name = 'UQ_maquinas_pos_codigo_barra'`);
  ok(idx2.length === 1 && /UNIQUE/i.test(idx2[0].d), 'índice único de maquinas_pos.codigo_barra');
  const def: any[] = await ds.query(`SELECT "permitir_manual_si_falla" AS v FROM "maquinas_pos" LIMIT 1`);
  ok(def.length === 0 || def[0].v === true || def[0].v === 1, 'permitir_manual_si_falla por defecto en true');

  // ── down / up ──
  await ds.undoLastMigration({ transaction: 'each' });
  const sin = await esquema();
  ok(TABLAS_NUEVAS.every((t) => !sin[t]), 'down borra las tablas nuevas');
  ok(!sin['maquinas_pos'].includes('integracion') && !sin['pagos_detalles'].includes('pos_intento_id'), 'down quita las columnas agregadas');
  await ds.runMigrations({ transaction: 'each' });
  for (let i = 0; i < posteriores; i++) await ds.undoLastMigration({ transaction: 'each' });
  ok(canon(await esquema()) === canon(con), 'up de nuevo deja el mismo esquema');
  await ds.runMigrations({ transaction: 'each' });

  await ds.destroy();
  console.log(`\n${passed} ok, ${failed} fallas`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
