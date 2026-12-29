/**
 * #411: el número de factura no se repite en el punto (manual o automático),
 * la cabecera de `create-factura` es lista blanca, y el índice único parcial
 * se crea por migración o, si había repetidos, en `asegurarIndicesOpcionales`.
 *
 * Uso: npm run test:factura-numeracion            (SQLite)
 *      FRC_TEST_PG=1 npm run test:factura-numeracion   (Postgres, FRC_PG_*)
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import { DataSource } from 'typeorm';

import { invokeHandler } from '../electron/utils/handler-registry';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerFacturacionHandlers } from '../electron/handlers/facturacion.handler';
import {
  asegurarIndicesOpcionales, UQ_FACTURA_NUMERO_ACTIVO,
} from '../src/app/database/indices-opcionales';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}
async function rechaza(fn: () => Promise<any>, re: RegExp, name: string) {
  try { await fn(); ok(false, name, 'no rechazó'); }
  catch (e: any) { ok(re.test(String(e?.message)), name, e?.message); }
}

async function abrir(): Promise<DataSource> {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  if (process.env['FRC_TEST_PG']) {
    const base: any = getDataSourceOptions(tmpDir, {
      type: 'postgres',
      host: process.env['FRC_PG_HOST'] || 'localhost',
      port: process.env['FRC_PG_PORT'] ? Number(process.env['FRC_PG_PORT']) : 5432,
      database: process.env['FRC_PG_DATABASE'] || 'frc_gourmet_factura_numeracion',
      username: process.env['FRC_PG_USERNAME'] || process.env['USER'] || 'postgres',
      password: process.env['FRC_PG_PASSWORD'] || undefined,
    } as any);
    const ds = new DataSource({ ...base, synchronize: false, migrationsRun: false } as any);
    await ds.initialize();
    await ds.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    return ds;
  }
  const dbFile = path.join(tmpDir, 'test-factura-numeracion.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const base = getDataSourceOptions(tmpDir);
  const ds = new DataSource({ ...(base as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  return ds;
}

async function main() {
  const ds = await abrir();
  await ds.runMigrations({ transaction: 'each' });
  const pg = ds.options.type === 'postgres';
  console.log(`[factura-numeracion] Migraciones OK (${pg ? 'Postgres' : 'SQLite'}).`);

  const E = (p: string) => require(`../src/app/database/entities/${p}`);
  const { Usuario } = E('personas/usuario.entity');
  const { Permission } = E('personas/permission.entity');
  const { Role } = E('personas/role.entity');
  const { RolePermission } = E('personas/role-permission.entity');
  const { UsuarioRole } = E('personas/usuario-role.entity');
  const { Moneda } = E('financiero/moneda.entity');
  const { Timbrado } = E('facturacion/timbrado.entity');
  const { TimbradoDetalle } = E('facturacion/timbrado-detalle.entity');
  const { Factura } = E('facturacion/factura.entity');
  const { FacturacionConfig } = E('facturacion/facturacion-config.entity');
  const save = (ent: any, data: any) => ds.getRepository(ent).save(ds.getRepository(ent).create(data as any) as any);

  const admin: any = await save(Usuario, { nickname: 'admin', password: 'x', activo: true });
  const rol: any = await save(Role, { descripcion: 'ADMIN', activo: true });
  for (const codigo of ['FACTURACION_EMITIR']) {
    const perm: any = await save(Permission, { codigo, descripcion: codigo, activo: true });
    await save(RolePermission, { role: rol, permission: perm });
  }
  await save(UsuarioRole, { usuario: admin, role: rol });
  const pyg: any = await save(Moneda, { denominacion: 'GUARANI', simbolo: 'Gs', principal: true, decimales: 0, activo: true });
  const timbrado: any = await save(Timbrado, {
    numero: '12345678', fechaInicio: new Date(), fechaFin: new Date(Date.now() + 9e10), activo: true,
  });
  const detalle: any = await save(TimbradoDetalle, {
    timbrado, establecimiento: '001', puntoExpedicion: '001', rangoDesde: 1, rangoHasta: 9999, numeroActual: 1, activo: true,
  });

  registerFacturacionHandlers(ds, () => admin);
  const numeroActual = async () => Number((await ds.getRepository(TimbradoDetalle).findOneBy({ id: detalle.id }) as any).numeroActual);
  const facturar = (extra: any = {}) => invokeHandler('create-factura', {
    factura: {
      timbradoDetalleId: detalle.id, moneda: { id: pyg.id }, condicionVenta: 'CONTADO',
      nombreCliente: 'SIN NOMBRE', ruc: '44444401-7', ...extra,
    },
    items: [{ descripcion: 'CONSUMISION', cantidad: 1, precioUnitario: 10000, ivaTipo: 10 }],
  });

  console.log('\n[A] Índice creado por la migración');
  {
    const idx = pg
      ? await ds.query(`SELECT indexname FROM pg_indexes WHERE indexname = $1`, [UQ_FACTURA_NUMERO_ACTIVO])
      : await ds.query(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?`, [UQ_FACTURA_NUMERO_ACTIVO]);
    ok(idx.length === 1, 'existe UQ_factura_numero_activo', idx);
  }

  console.log('\n[B] Automático y manual repetido (PRE_IMPRESO por defecto)');
  {
    const f1: any = await facturar();
    const f2: any = await facturar();
    ok(f1.numeroFactura === 1 && f2.numeroFactura === 2, 'automáticas 1 y 2', [f1.numeroFactura, f2.numeroFactura]);
    const antes = await numeroActual();
    const cuenta = await ds.getRepository(Factura).count();
    await rechaza(() => facturar({ numeroManual: 1 }), /ya está usado/, 'manual 1 repetido se rechaza');
    ok(await numeroActual() === antes && await ds.getRepository(Factura).count() === cuenta, 'no consume número ni guarda');
    const m: any = await facturar({ numeroManual: 50 });
    ok(m.numeroFactura === 50 && await numeroActual() === 51, 'manual 50 libre se emite y avanza', [m.numeroFactura, await numeroActual()]);
  }

  console.log('\n[C] Número de una ANULADA');
  {
    await ds.getRepository(Factura).update({ numeroFactura: 50, timbradoDetalle: { id: detalle.id } } as any, { estado: 'ANULADA' } as any);
    const r: any = await facturar({ numeroManual: 50 });
    ok(r.numeroFactura === 50 && r.estado === 'EMITIDA', 'PRE_IMPRESO: se reusa la hoja de una anulada', [r.numeroFactura, r.estado]);
    await ds.getRepository(Factura).update({ id: r.id } as any, { estado: 'ANULADA' } as any);
    await save(FacturacionConfig, { tipoFacturacion: 'AUTO_IMPRESO' });
    await rechaza(() => facturar({ numeroManual: 50 }), /ya está usado/, 'AUTO_IMPRESO: el número de una anulada no se reusa');
  }

  console.log('\n[D] Lista blanca de cabecera');
  {
    const f: any = await facturar({ fecha: '2020-01-01T00:00:00Z', tipoFacturacion: 'ELECTRONICA', estado: 'ANULADA', cdc: 'X', numeroFactura: 9000 });
    ok(new Date(f.fecha).getFullYear() >= 2026, 'fecha la pone el servidor', f.fecha);
    ok(f.tipoFacturacion === 'AUTO_IMPRESO', 'tipo desde la configuración', f.tipoFacturacion);
    ok(f.estado === 'EMITIDA' && !f.cdc && f.numeroFactura !== 9000, 'estado, cdc y número no vienen del payload', [f.estado, f.cdc, f.numeroFactura]);
  }

  console.log('\n[E] El índice rechaza un duplicado directo');
  {
    const una: any = await ds.getRepository(Factura).findOne({ where: { estado: 'EMITIDA' } as any, order: { id: 'ASC' } as any });
    let fallo = false;
    try {
      await ds.query(
        pg ? `UPDATE facturas SET numero_factura = $1 WHERE id = (SELECT MAX(id) FROM facturas WHERE estado = 'EMITIDA')`
          : `UPDATE facturas SET numero_factura = ? WHERE id = (SELECT MAX(id) FROM facturas WHERE estado = 'EMITIDA')`,
        [una.numeroFactura]);
    } catch { fallo = true; }
    ok(fallo, 'UPDATE que repite número falla por el índice');
  }

  console.log('\n[F] Con repetidos: la migración no falla y el arranque lo crea al limpiar');
  {
    await ds.query(`DROP INDEX IF EXISTS "${UQ_FACTURA_NUMERO_ACTIVO}"`);
    const ultima: any = await ds.getRepository(Factura).findOne({ where: { estado: 'EMITIDA' } as any, order: { id: 'DESC' } as any });
    const primera: any = await ds.getRepository(Factura).findOne({ where: { estado: 'EMITIDA' } as any, order: { id: 'ASC' } as any });
    await ds.getRepository(Factura).update({ id: ultima.id } as any, { numeroFactura: primera.numeroFactura } as any);
    const { FacturaNumeroUnico1797700000000 } = require('../src/app/database/migrations/1797700000000-FacturaNumeroUnico');
    const qr = ds.createQueryRunner();
    let lanzo = false;
    try { await new FacturaNumeroUnico1797700000000().up(qr); } catch { lanzo = true; } finally { await qr.release(); }
    ok(!lanzo, 'migración con repetidos termina bien');
    const r1 = await asegurarIndicesOpcionales(ds);
    ok(r1.facturaNumeroUnico === 'duplicados', 'arranque con repetidos: avisa, no lo crea', r1);
    await ds.getRepository(Factura).update({ id: ultima.id } as any, { estado: 'ANULADA' } as any);
    const r2 = await asegurarIndicesOpcionales(ds);
    ok(r2.facturaNumeroUnico === 'ok', 'anulada la repetida: el arranque lo crea', r2);
  }

  await ds.destroy();
  console.log(`\n[factura-numeracion] ${passed} OK, ${failed} fallas.`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
