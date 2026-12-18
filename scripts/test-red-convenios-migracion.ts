/**
 * Migración RedConveniosBase (#381, G1): up / down / up en SQLite y, con RED_PG=<base>, en Postgres.
 * Verifica que crea solo lo nuevo, que coincide con las entidades, que el interruptor nace apagado y que
 * el down no toca otras tablas.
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
const TABLAS = ['red_empresas_par', 'red_claves_entrantes', 'red_envios', 'red_recibidos'];

async function main() {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, 'test-red-convenios-migracion.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const pgDb = process.env['RED_PG'];
  const ds = pgDb
    ? new DataSource({ ...(getDataSourceOptions(tmpDir, { type: 'postgres', host: process.env['PGHOST'] || '127.0.0.1', database: pgDb, username: process.env['PGUSER'] || 'postgres', password: process.env['PGPASSWORD'] || '' } as any) as any), synchronize: false, migrationsRun: false })
    : new DataSource({ ...(getDataSourceOptions(tmpDir) as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  if (pgDb) { await ds.query('DROP SCHEMA public CASCADE'); await ds.query('CREATE SCHEMA public'); }
  console.log(`[red-migracion] ${pgDb ? 'postgres' : 'sqlite'}`);
  const tablaMig = (ds.options as any).migrationsTableName || 'migrations';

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
  const nombre = migs.find((n) => /RedConveniosBase/.test(n));
  ok(!!nombre, 'la migración está registrada');
  const posteriores = nombre ? migs.length - 1 - migs.indexOf(nombre) : 0;
  await ds.runMigrations({ transaction: 'each' });
  // G3 (#381): convenio_vinculo igual a la entidad; su down la borra (corre en el undo de las posteriores).
  const conTodo = await esquema();
  const metaV = ds.entityMetadatas.find((m) => m.tableName === 'convenio_vinculo');
  ok(!!metaV && JSON.stringify(metaV.columns.map((c) => c.databaseName).sort()) === JSON.stringify(conTodo['convenio_vinculo']),
    'G3: convenio_vinculo coincide con la entidad', conTodo['convenio_vinculo']);
  for (let i = 0; i < posteriores; i++) await ds.undoLastMigration({ transaction: 'each' });
  ok(!(await esquema())['convenio_vinculo'], 'G3: down borra convenio_vinculo');

  // Una empresa cargada antes, para ver que el interruptor nace apagado.
  const con = await esquema();
  ok(TABLAS.every((t) => !!con[t]), 'up crea las 4 tablas de la red');
  ok((con['empresa'] || []).includes('red_convenios_habilitada'), 'up agrega empresa.red_convenios_habilitada');
  const difs: string[] = [];
  for (const meta of ds.entityMetadatas.filter((m) => TABLAS.includes(m.tableName) || m.tableName === 'empresa')) {
    const ent = meta.columns.map((c) => c.databaseName).sort();
    if (JSON.stringify(ent) !== JSON.stringify(con[meta.tableName])) difs.push(`${meta.tableName}: ${JSON.stringify(ent)} vs ${JSON.stringify(con[meta.tableName])}`);
  }
  ok(difs.length === 0, 'las columnas coinciden con las entidades', difs);
  await ds.query(`INSERT INTO "empresa" ("nombre") VALUES ('DON FRANCO PRUEBA')`);
  const fila = (await ds.query(`SELECT red_convenios_habilitada AS h FROM "empresa"`))[0];
  ok(fila && (fila.h === false || fila.h === 0), 'la red nace apagada', fila);
  for (const t of TABLAS) ok(Number((await ds.query(`SELECT COUNT(*) AS n FROM "${t}"`))[0].n) === 0, `${t} nace vacía`);

  await ds.undoLastMigration({ transaction: 'each' });
  const despues = await esquema();
  ok(TABLAS.every((t) => !despues[t]), 'down borra las tablas de la red');
  ok(!(despues['empresa'] || []).includes('red_convenios_habilitada'), 'down quita la columna de empresa');
  ok(Number((await ds.query(`SELECT COUNT(*) AS n FROM "empresa"`))[0].n) === 1, 'down conserva los datos de empresa');
  const conSin = { ...con };
  TABLAS.forEach((t) => delete conSin[t]);
  conSin['empresa'] = (con['empresa'] || []).filter((c) => c !== 'red_convenios_habilitada');
  ok(canon(despues) === canon(conSin), 'down no toca ninguna otra tabla');

  await ds.runMigrations({ transaction: 'each' });
  const otraVez = await esquema();
  ok(TABLAS.every((t) => JSON.stringify(otraVez[t]) === JSON.stringify(con[t])), 'up de nuevo deja las mismas tablas');

  // Aviso al aprobar (RedConveniosDescuentoAvisado) es la última; luego G4 v2 (RedConveniosVenta), G3 (RedConveniosVinculo) y
  // G2c (RedConveniosCompensacion). G2a y G2b quedan cubiertas por el up completo.
  const DEUDA = ['red_compensaciones', 'red_compensacion_items', 'red_compensacion_eventos'];
  // Las migraciones de otros módulos posteriores a la red se deshacen primero: los undo de abajo tienen que caer en las de la red.
  const finRed = migs.findIndex((n) => /RedConveniosDescuentoAvisado/.test(n));
  for (let i = migs.length - 1; i > finRed; i--) await ds.undoLastMigration({ transaction: 'each' });
  const posterioresRed = migs.length - 1 - finRed;
  migs.splice(finRed + 1);
  const subirHastaRed = async () => {
    await ds.runMigrations({ transaction: 'each' });
    for (let i = 0; i < posterioresRed; i++) await ds.undoLastMigration({ transaction: 'each' });
  };
  ok(/RedConveniosDescuentoAvisado/.test(migs[migs.length - 1]) && /RedConveniosVenta/.test(migs[migs.length - 2])
    && /RedConveniosVinculo/.test(migs[migs.length - 3]) && /RedConveniosCompensacion/.test(migs[migs.length - 4]),
    'RedConveniosDescuentoAvisado es la última, luego RedConveniosVenta (G4 v2), RedConveniosVinculo (G3) y RedConveniosCompensacion (G2c)', migs.slice(-4));
  const conD = await esquema();
  const difsD: string[] = [];
  for (const meta of ds.entityMetadatas.filter((m) => DEUDA.includes(m.tableName))) {
    const ent = meta.columns.map((c) => c.databaseName).sort();
    if (JSON.stringify(ent) !== JSON.stringify(conD[meta.tableName])) difsD.push(`${meta.tableName}: ${JSON.stringify(ent)} vs ${JSON.stringify(conD[meta.tableName])}`);
  }
  ok(DEUDA.every((t) => !!conD[t]) && difsD.length === 0, 'G2c: up crea las tres tablas de compensación como sus entidades', difsD);
  // G4 v2 (la última): sus cinco tablas como sus entidades, sin las del lote; su down borra solo esas cinco.
  const VENTA = ['red_ventas', 'red_venta_descuentos', 'red_cierres', 'red_cierre_ajustes', 'red_limites'];
  const difsL: string[] = [];
  const metasV = ds.entityMetadatas.filter((m) => VENTA.includes(m.tableName));
  ok(metasV.length === VENTA.length, 'G4: las cinco entidades de venta están registradas', metasV.map((m) => m.tableName));
  for (const meta of metasV) {
    const ent = meta.columns.map((c) => c.databaseName).sort();
    if (JSON.stringify(ent) !== JSON.stringify(conD[meta.tableName])) difsL.push(`${meta.tableName}: ${JSON.stringify(ent)} vs ${JSON.stringify(conD[meta.tableName])}`);
  }
  ok(VENTA.every((t) => !!conD[t]) && difsL.length === 0, 'G4: up crea red_ventas, red_venta_descuentos, red_cierres, red_cierre_ajustes y red_limites como sus entidades', difsL);
  ok(['red_lotes', 'red_lote_items', 'red_lote_eventos'].every((t) => !conD[t]), 'G4: no quedan las tablas del lote');
  // Aviso al aprobar: la columna `avisado` nace en false para lo nuevo y la migración marca avisado todo lo que ya existía.
  ok((conD['red_venta_descuentos'] || []).includes('avisado'), 'avisado: up agrega red_venta_descuentos.avisado');
  await ds.undoLastMigration({ transaction: 'each' });
  ok(!((await esquema())['red_venta_descuentos'] || []).includes('avisado'), 'avisado: down quita la columna');
  const insDesc = (uuid: string, rol: string, vigente: boolean) => ds.query(`INSERT INTO "red_venta_descuentos" ("descuento_uuid", "rol", "venta_uuid", "empresa_par_id", "periodo", "monto_descontado", "vigente", "liquidacion_id") VALUES ('${uuid}', '${rol}', 'v-1', 1, '2026-11', 1000, ${vigente ? (pgDb ? 'true' : 1) : (pgDb ? 'false' : 0)}, 5)`);
  await insDesc('d-1', 'EMPLEADORA', true); await insDesc('d-2', 'EMPLEADORA', false); await insDesc('d-3', 'VENDEDORA', true);
  await subirHastaRed();
  const avis = await ds.query(`SELECT "avisado" AS a FROM "red_venta_descuentos"`);
  ok(avis.length === 3 && avis.every((r: any) => r.a === true || r.a === 1), 'avisado: marca avisadas todas las filas existentes', avis);
  await ds.query(`INSERT INTO "red_venta_descuentos" ("descuento_uuid", "rol", "venta_uuid", "empresa_par_id", "periodo", "monto_descontado") VALUES ('d-4', 'EMPLEADORA', 'v-1', 1, '2026-11', 1000)`);
  const nuevo = (await ds.query(`SELECT "avisado" AS a FROM "red_venta_descuentos" WHERE "descuento_uuid" = 'd-4'`))[0];
  ok(nuevo && (nuevo.a === false || nuevo.a === 0), 'avisado: una fila nueva nace sin avisar', nuevo);
  ok(canon(await esquema()) === canon(conD), 'avisado: up de nuevo deja el mismo esquema');
  await ds.query(`DELETE FROM "red_venta_descuentos"`);
  await ds.undoLastMigration({ transaction: 'each' });
  await ds.query(`INSERT INTO "red_cierres" ("uuid", "rol", "empresa_par_id", "ruc_vendedora", "ruc_empleadora", "periodo", "total", "ventas", "ajustes", "estado") VALUES ('c-1', 'VENDEDORA', 1, '80000001-1', '80000002-2', '2026-11', 1000, '[]', '[]', 'CONFIRMADO')`);
  let bloqueo = false;
  try { await ds.undoLastMigration({ transaction: 'each' }); } catch { bloqueo = true; }
  ok(bloqueo && !!(await esquema())['red_cierres'], 'G4: down se niega si hay un cierre CONFIRMADO');
  await ds.query(`DELETE FROM "red_cierres"`);
  await ds.undoLastMigration({ transaction: 'each' });
  const sinL = await esquema();
  const esperadoL = { ...conD };
  VENTA.forEach((t) => delete esperadoL[t]);
  ok(canon(sinL) === canon(esperadoL), 'G4: down borra solo sus cinco tablas');
  // Entre las migraciones de la red quedan otras de develop con fecha intermedia (pago de jornal, adicionales,
  // aprobación automática): se deshacen hasta llegar a la de la red y se compara contra el esquema de ese momento.
  const hastaLaRed = async (prefijo: string) => {
    for (let i = 0; i < 20; i++) {
      const ult = (await ds.query(`SELECT "name" FROM "${tablaMig}" ORDER BY "id" DESC LIMIT 1`))[0]?.name || '';
      if (ult.startsWith(prefijo)) return;
      await ds.undoLastMigration({ transaction: 'each' });
    }
    throw new Error(`no se llegó a ${prefijo}`);
  };
  // G3: su down borra solo convenio_vinculo.
  await hastaLaRed('RedConveniosVinculo');
  const antesV = await esquema();
  await ds.undoLastMigration({ transaction: 'each' });
  const sinV = await esquema();
  const esperadoV = { ...antesV };
  delete esperadoV['convenio_vinculo'];
  ok(canon(sinV) === canon(esperadoV), 'G3: down borra solo convenio_vinculo');
  await hastaLaRed('RedConveniosCompensacion');
  const antesD = await esquema();
  await ds.undoLastMigration({ transaction: 'each' });
  const sinD = await esquema();
  const esperado = { ...antesD };
  DEUDA.forEach((t) => delete esperado[t]);
  ok(canon(sinD) === canon(esperado), 'G2c: down borra solo sus tres tablas');
  await subirHastaRed();
  ok(canon(await esquema()) === canon(conD), 'G2c: up de nuevo deja el mismo esquema');

  await ds.destroy();
  console.log(`\n[red-migracion] ${passed} ok, ${failed} fallas`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
