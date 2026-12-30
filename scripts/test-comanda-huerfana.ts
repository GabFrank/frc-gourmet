/**
 * Comanda liberada con su venta todavía ABIERTA (venta 13291, Don Franco 15/12/2026).
 *
 * Con un delivery cargado en el PdV la comanda anterior seguía seleccionada por debajo, y
 * cobrar el delivery la liberaba con su cuenta abierta adentro: la venta quedaba sin lugar
 * desde donde cobrarla y trababa el cierre de caja.
 *
 * Verifica:
 *  [1] `cerrarComanda` rechaza (COMANDA_TIENE_VENTA_ABIERTA) si la comanda tiene una venta ABIERTA,
 *      y la comanda queda OCUPADO.
 *  [2] con la venta CONCLUIDA (cobrada) libera.
 *  [3] con la venta CANCELADA libera.
 *  [4] una comanda sin venta libera.
 *  [5] `debeCerrarComanda` (PdV): solo la comanda de la venta que se cerró.
 *  [6] una comanda huérfana (DISPONIBLE con venta ABIERTA) se recupera al abrirla otra vez.
 *
 * Uso: npm run test:comanda-huerfana
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import { DataSource } from 'typeorm';

import { invokeHandler } from '../electron/utils/handler-registry';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerVentasHandlers } from '../electron/handlers/ventas.handler';
import { debeCerrarComanda } from '../src/app/pages/ventas/pdv/pdv-comanda.util';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}

async function main() {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, 'test-comanda-huerfana.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);

  const base = getDataSourceOptions(tmpDir);
  const ds = new DataSource({ ...(base as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  await ds.runMigrations({ transaction: 'each' });
  console.log('[comanda-huerfana] Migraciones OK.');

  const E = (p: string) => require(`../src/app/database/entities/${p}`);
  const { Usuario } = E('personas/usuario.entity');
  const { Permission } = E('personas/permission.entity');
  const { Role } = E('personas/role.entity');
  const { RolePermission } = E('personas/role-permission.entity');
  const { UsuarioRole } = E('personas/usuario-role.entity');
  const { Caja } = E('financiero/caja.entity');
  const { Conteo } = E('financiero/conteo.entity');
  const { Dispositivo } = E('financiero/dispositivo.entity');
  const { Comanda } = E('ventas/comanda.entity');
  const save = (ent: any, data: any) => ds.getRepository(ent).save(ds.getRepository(ent).create(data as any) as any);

  const cajero: any = await save(Usuario, { nickname: 'cajero', password: 'x', activo: true });
  const rol: any = await save(Role, { descripcion: 'CAJERO', activo: true });
  const permPdv: any = await save(Permission, { codigo: 'VENTAS_PDV', descripcion: 'PDV', activo: true });
  await save(RolePermission, { role: rol, permission: permPdv });
  await save(UsuarioRole, { usuario: cajero, role: rol });
  registerVentasHandlers(ds, () => cajero);

  const dispositivo: any = await save(Dispositivo, { nombre: 'TEST-DEVICE', activo: true });
  const conteo: any = await save(Conteo, { totalEsperado: 0, totalReal: 0, diferencia: 0 });
  const caja: any = await save(Caja, {
    estado: 'ABIERTO', montoApertura: 0, fechaApertura: new Date(),
    dispositivo: { id: dispositivo.id }, conteoApertura: { id: conteo.id },
  });

  let seq = 0;
  const comandaOcupada = async (): Promise<any> => {
    const n = ++seq;
    return await save(Comanda, { codigo: `C-${n}`, numero: n, estado: 'OCUPADO', activo: true });
  };
  const ventaEn = async (comandaId: number): Promise<any> =>
    await invokeHandler('createVenta', { estado: 'ABIERTA', caja: { id: caja.id }, comanda: { id: comandaId } });
  const estadoComanda = async (id: number) => (await ds.query(`SELECT estado FROM comandas WHERE id = ${id}`))[0]?.estado;
  const setEstadoVenta = (id: number, e: string) => ds.query(`UPDATE ventas SET estado = '${e}' WHERE id = ${id}`);
  const cerrar = async (id: number): Promise<string> => {
    try { await invokeHandler('cerrarComanda', id); return ''; } catch (e: any) { return String(e?.message || e); }
  };

  console.log('\n[1] cerrarComanda con la cuenta ABIERTA');
  {
    const c = await comandaOcupada(); const v = await ventaEn(c.id);
    const err = await cerrar(c.id);
    ok(err.includes('COMANDA_TIENE_VENTA_ABIERTA'), '1: rechaza con COMANDA_TIENE_VENTA_ABIERTA', err);
    ok(await estadoComanda(c.id) === 'OCUPADO', '1: la comanda sigue OCUPADO');
    const ve = (await ds.query(`SELECT estado FROM ventas WHERE id = ${v.id}`))[0]?.estado;
    ok(ve === 'ABIERTA', '1: la venta sigue ABIERTA y enganchada a la comanda', ve);
  }

  console.log('\n[2] venta CONCLUIDA (cobrada)');
  {
    const c = await comandaOcupada(); const v = await ventaEn(c.id);
    await setEstadoVenta(v.id, 'CONCLUIDA');
    const err = await cerrar(c.id);
    ok(err === '', '2: libera sin error', err);
    ok(await estadoComanda(c.id) === 'DISPONIBLE', '2: la comanda queda DISPONIBLE');
  }

  console.log('\n[3] venta CANCELADA');
  {
    const c = await comandaOcupada(); const v = await ventaEn(c.id);
    await setEstadoVenta(v.id, 'CANCELADA');
    const err = await cerrar(c.id);
    ok(err === '', '3: libera sin error', err);
    ok(await estadoComanda(c.id) === 'DISPONIBLE', '3: la comanda queda DISPONIBLE');
  }

  console.log('\n[4] comanda sin venta');
  {
    const c = await comandaOcupada();
    const err = await cerrar(c.id);
    ok(err === '', '4: libera sin error', err);
    ok(await estadoComanda(c.id) === 'DISPONIBLE', '4: la comanda queda DISPONIBLE');
  }

  console.log('\n[5] debeCerrarComanda (PdV)');
  ok(debeCerrarComanda({ venta: { id: 10 } }, 10) === true, '5a: misma venta → se libera');
  ok(debeCerrarComanda({ venta: { id: 10 } }, 11) === false, '5b: se cobró otra venta (el delivery) → NO se libera');
  ok(debeCerrarComanda({ venta: null }, 11) === true, '5c: comanda sin venta local → se libera (el servidor frena si hay una ABIERTA)');
  ok(debeCerrarComanda(null, 11) === false, '5d: sin comanda → nada');
  ok(debeCerrarComanda({ venta: { id: '10' as any } }, 10) === true, '5e: id como texto (Postgres) → compara bien');

  console.log('\n[6] huérfana previa se recupera al abrir la comanda');
  {
    const c = await comandaOcupada(); const v = await ventaEn(c.id);
    await ds.query(`UPDATE comandas SET estado = 'DISPONIBLE' WHERE id = ${c.id}`);
    await invokeHandler('abrirComanda', c.id, {});
    const con: any = await invokeHandler('getComandaWithVenta', c.id);
    ok(con?.estado === 'OCUPADO', '6: la comanda vuelve a OCUPADO', con?.estado);
    ok(con?.venta?.id === v.id, '6: y trae su venta ABIERTA para cobrarla', con?.venta?.id);
  }

  await ds.destroy();
  console.log(`\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
  console.log(`  ✓ ${passed}   ✗ ${failed}   Total: ${passed + failed}`);
  console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`);
  // El worker de reintento de comandas deja un intervalo vivo.
  process.exit(failed > 0 ? 1 : 0);
}

main().catch(e => { console.error('ERROR FATAL:', e); process.exit(1); });
