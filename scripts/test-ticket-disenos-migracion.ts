/**
 * Diseñador de tickets: migración TicketDisenos (up / down / up) y el IPC
 * ticket-disenos-* con usuario y permiso. SQLite, o Postgres con
 * TKD_PG=<base> (127.0.0.1, usuario PGUSER o postgres; la base se vacía).
 * Uso: npm run test:ticket-disenos-migracion
 */
import 'reflect-metadata';
import './_electron-mock';
import * as fs from 'fs';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { Usuario } from '../src/app/database/entities/personas/usuario.entity';
import { Persona } from '../src/app/database/entities/personas/persona.entity';
import { Role } from '../src/app/database/entities/personas/role.entity';
import { UsuarioRole } from '../src/app/database/entities/personas/usuario-role.entity';
import { hashPassword } from '../electron/utils/password.utils';
import { clearPermissionCache } from '../electron/utils/auth.utils';
import { seedPermissions } from '../electron/handlers/permissions.handler';
import { seedSystemData } from '../electron/utils/seed-system';
import { handlerRegistry } from '../electron/utils/handler-registry';
import { registerTicketDisenosHandlers } from '../electron/handlers/ticket-disenos.handler';
import { catalogoCompleto } from '../electron/utils/ticket-disenos/catalogo';
import { disenoBase } from '../src/app/database/entities/sistema/ticket-diseno.model';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}
const TABLAS = ['ticket_disenos', 'ticket_disenos_historial'];

async function main() {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, 'test-ticket-disenos-migracion.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const pgDb = process.env['TKD_PG'];
  const ds = pgDb
    ? new DataSource({ ...(getDataSourceOptions(tmpDir, { type: 'postgres', host: process.env['PGHOST'] || '127.0.0.1', database: pgDb, username: process.env['PGUSER'] || 'postgres', password: process.env['PGPASSWORD'] || '' } as any) as any), synchronize: false, migrationsRun: false })
    : new DataSource({ ...(getDataSourceOptions(tmpDir) as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  if (pgDb) { await ds.query('DROP SCHEMA public CASCADE'); await ds.query('CREATE SCHEMA public'); }
  console.log(`[tkd-migracion] ${pgDb ? 'postgres' : 'sqlite'}`);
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
  const nombre = migs.find((n) => /TicketDisenos/.test(n));
  ok(!!nombre, 'la migración está registrada');
  const posteriores = nombre ? migs.length - 1 - migs.indexOf(nombre) : 0;
  const hasta = async () => {
    await ds.runMigrations({ transaction: 'each' });
    for (let i = 0; i < posteriores; i++) await ds.undoLastMigration({ transaction: 'each' });
  };

  // ── Migración ──
  await hasta();
  const con = await esquema();
  ok(TABLAS.every((t) => !!con[t]), 'up crea ticket_disenos y ticket_disenos_historial');
  const difs: string[] = [];
  for (const meta of ds.entityMetadatas.filter((m) => TABLAS.includes(m.tableName))) {
    const ent = meta.columns.map((c) => c.databaseName).sort();
    if (JSON.stringify(ent) !== JSON.stringify(con[meta.tableName])) difs.push(`${meta.tableName}: ${JSON.stringify(ent)} vs ${JSON.stringify(con[meta.tableName])}`);
  }
  ok(difs.length === 0, 'las columnas coinciden con las entidades', difs);
  ok((await ds.query(`SELECT COUNT(*) AS n FROM ticket_disenos`))[0].n == 0, 'up no crea ningún diseño (todo imprime como antes)');

  await ds.undoLastMigration({ transaction: 'each' });
  const despues = await esquema();
  ok(TABLAS.every((t) => !despues[t]), 'down borra las dos tablas');
  const reg = await ds.query(`SELECT name FROM "${tablaMig}"`);
  ok(!reg.some((r: any) => /TicketDisenos/.test(r.name)), 'down quita el registro de la migración');
  const sinTablas = { ...despues };
  const conSin = { ...con }; TABLAS.forEach((t) => delete conSin[t]);
  ok(canon(sinTablas) === canon(conSin), 'down no toca ninguna otra tabla');

  // Hasta el final (con las posteriores) para el IPC.
  await ds.runMigrations({ transaction: 'each' });
  ok(canon(Object.fromEntries(Object.entries(await esquema()).filter(([t]) => TABLAS.includes(t)))) ===
    canon(Object.fromEntries(Object.entries(con).filter(([t]) => TABLAS.includes(t)))), 'up de nuevo deja las mismas tablas');

  // ── IPC con usuario y permiso ──
  await seedPermissions(ds);
  await seedSystemData(ds);
  const userRepo = ds.getRepository(Usuario);
  const admin = await userRepo.findOne({ where: { nickname: 'admin' } });
  ok(!!admin, 'admin sembrado');
  const persona = await ds.getRepository(Persona).save(ds.getRepository(Persona).create({ nombre: 'CAJERO', apellido: 'TKD', activo: true } as any));
  const cajero = await userRepo.save(userRepo.create({ persona: persona as any, nickname: 'cajero_tkd', password: await hashPassword('x'), activo: true }));
  const rolCajero = await ds.getRepository(Role).findOne({ where: { descripcion: 'CAJERO' } });
  if (rolCajero) await ds.getRepository(UsuarioRole).save(ds.getRepository(UsuarioRole).create({ usuario: cajero, role: rolCajero }));
  const permiso = await ds.query(`SELECT codigo FROM permissions WHERE codigo = 'TICKETS_DISENAR'`).catch(async () => ds.query(`SELECT codigo FROM permisos WHERE codigo = 'TICKETS_DISENAR'`));
  ok(permiso.length === 1, 'el permiso TICKETS_DISENAR queda sembrado');

  if (admin) { (admin as any).mustChangePassword = false; await userRepo.update({ id: admin.id }, { mustChangePassword: false } as any); }
  let actual: Usuario | null = admin;
  registerTicketDisenosHandlers(ds, () => actual);
  const call = async (canal: string, arg?: any) => handlerRegistry.get(canal)!({ sender: { id: -1 } }, arg);
  const falla = async (canal: string, arg?: any): Promise<string> => {
    try { await call(canal, arg); return ''; } catch (e: any) { return e?.message || String(e); }
  };

  actual = cajero; clearPermissionCache();
  ok(/PERMISO REQUERIDO: TICKETS_DISENAR/.test(await falla('ticket-disenos-list', {})), 'sin TICKETS_DISENAR, el cajero no entra');
  actual = null;
  ok(/NO AUTENTICADO/.test(await falla('ticket-disenos-save', {})), 'sin usuario, rebota');
  actual = admin; clearPermissionCache();

  const cats = catalogoCompleto();
  ok(cats.length === 14, '14 tipos en el catálogo', cats.length);
  const conOblig = cats.find((c) => c.secciones.some((s) => s.obligatoria))!;
  const oblig = conOblig.secciones.find((s) => s.obligatoria)!;
  const base = disenoBase(conOblig);
  const libre = { ...base, bloques: base.bloques.map((b: any, i: number) => ({ ...b, pos: { x: 0, y: i * 60, w: 100 } })) };
  const sinOblig = { ...base, bloques: base.bloques.filter((b: any) => b.seccion !== oblig.clave) };
  const errOblig = await falla('ticket-disenos-save', { tipoDocumento: conOblig.tipo, nombre: 'X', modo: 'ESCPOS', layout: 'FLUJO', definicion: sinOblig });
  ok(/obligatoria/.test(errOblig), `guardar sin «${oblig.etiqueta}» (obligatoria) se rechaza`, errOblig);
  ok(/desconocido/.test(await falla('ticket-disenos-save', { tipoDocumento: 'NADA', nombre: 'X', modo: 'ESCPOS', layout: 'FLUJO', definicion: base })), 'tipo desconocido se rechaza');

  const a = await call('ticket-disenos-save', { tipoDocumento: conOblig.tipo, nombre: 'Diseño A', modo: 'ESCPOS', layout: 'FLUJO', definicion: base });
  const b = await call('ticket-disenos-save', { tipoDocumento: conOblig.tipo, nombre: 'Diseño B', modo: 'IMAGEN', layout: 'LIBRE', definicion: libre });
  ok(a?.id && b?.id && !a.activo && !b.activo, 'guardar crea diseños inactivos');
  await call('ticket-disenos-activar', { id: a.id });
  await call('ticket-disenos-activar', { id: b.id });
  const lista = await call('ticket-disenos-list', { tipoDocumento: conOblig.tipo });
  const activos = lista.filter((d: any) => d.activo).map((d: any) => d.id);
  ok(activos.length === 1 && activos[0] === b.id, 'uno solo activo por tipo e impresora (activar B apaga A)', activos);
  await call('ticket-disenos-save', { id: a.id, tipoDocumento: conOblig.tipo, nombre: 'Diseño A2', modo: 'ESCPOS', layout: 'FLUJO', definicion: base });
  ok(/tipo/.test(await falla('ticket-disenos-save', { id: a.id, tipoDocumento: cats.find((c) => c.tipo !== conOblig.tipo)!.tipo, nombre: 'Z', modo: 'ESCPOS', layout: 'FLUJO', definicion: disenoBase(cats.find((c) => c.tipo !== conOblig.tipo)!) })), 'no se puede cambiar el tipo de un diseño');
  await call('ticket-disenos-desactivar', { id: b.id });
  ok(!(await call('ticket-disenos-list', { tipoDocumento: conOblig.tipo })).some((d: any) => d.activo), 'desactivar vuelve a fábrica (ninguno activo)');

  const histA = await call('ticket-disenos-historial', { disenoId: a.id });
  ok(JSON.stringify(histA.map((h: any) => h.accion).reverse()) === JSON.stringify(['CREAR', 'ACTIVAR', 'EDITAR']), 'historial de A: crear, activar, editar', histA.map((h: any) => h.accion));
  ok(histA.every((h: any) => h.usuarioId === admin!.id), 'el historial guarda quién lo hizo');
  ok(histA.find((h: any) => h.accion === 'EDITAR')?.definicionAnterior === JSON.stringify(base), 'editar guarda la definición anterior');

  // Vista previa: sin documentos reales cae al ejemplo, en 32 y 48.
  for (const w of [32, 48]) {
    const p = await call('ticket-disenos-preview', { tipoDocumento: conOblig.tipo, modo: 'ESCPOS', layout: 'FLUJO', definicion: base, width: w });
    ok(p.ejemplo === 'EJEMPLO' && typeof p.html === 'string' && p.html.length > 50, `vista previa ESC/POS ${w} col (ejemplo)`);
  }
  const pi = await call('ticket-disenos-preview', { tipoDocumento: conOblig.tipo, modo: 'IMAGEN', layout: 'LIBRE', definicion: libre, width: 48 });
  ok(typeof pi.html === 'string' && pi.advertencias.some((x: string) => /imagen/.test(x)), 'vista previa en modo imagen avisa que tarda más');
  const pmal = await call('ticket-disenos-preview', { tipoDocumento: conOblig.tipo, modo: 'ESCPOS', layout: 'FLUJO', definicion: sinOblig, width: 48 });
  ok(pmal.advertencias.some((x: string) => /obligatoria/.test(x)), 'la vista previa de un diseño inválido muestra la advertencia');

  await call('ticket-disenos-delete', { id: a.id });
  ok(!(await call('ticket-disenos-get', { id: a.id })), 'borrar elimina el diseño');
  const histBorrado = await call('ticket-disenos-historial', { disenoId: a.id });
  ok(histBorrado.some((h: any) => h.accion === 'BORRAR' && h.definicionAnterior), 'borrar deja la definición en el historial');

  await ds.destroy();
  console.log(`\n[tkd-migracion] ${passed} OK, ${failed} fallas`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
