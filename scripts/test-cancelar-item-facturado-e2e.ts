/**
 * E2E #412: cancelar un ítem que ya salió en una factura emitida.
 *
 * Decisión del propietario (27/12/2026): se permite, con aviso y registro. El
 * servidor cancela igual, devuelve `avisoFactura` con los números de factura y
 * anota la cancelación en el historial del ítem. Con la factura ANULADA, o sin
 * factura, no hay aviso.
 *
 * Uso: npm run test:cancelar-item-facturado
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import { DataSource } from 'typeorm';

import { invokeHandlerWithContext } from '../electron/utils/handler-registry';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerVentasHandlers } from '../electron/handlers/ventas.handler';
import { historialConCancelacionFacturada } from '../electron/utils/venta-item-facturado.utils';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}

async function main() {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, 'test-cancelar-item-facturado.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);

  const base = getDataSourceOptions(tmpDir);
  const ds = new DataSource({ ...(base as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  await ds.runMigrations({ transaction: 'each' });
  console.log('[cancelar-item-facturado] Migraciones OK.');

  const E = (p: string) => require(`../src/app/database/entities/${p}`);
  const { Usuario } = E('personas/usuario.entity');
  const { Permission } = E('personas/permission.entity');
  const { Role } = E('personas/role.entity');
  const { RolePermission } = E('personas/role-permission.entity');
  const { UsuarioRole } = E('personas/usuario-role.entity');
  const { Venta } = E('ventas/venta.entity');
  const { VentaItem } = E('ventas/venta-item.entity');
  const { Factura } = E('facturacion/factura.entity');
  const { FacturaItem } = E('facturacion/factura-item.entity');
  const save = (ent: any, data: any) => ds.getRepository(ent).save(ds.getRepository(ent).create(data as any) as any);

  const admin: any = await save(Usuario, { nickname: 'cajero1', password: 'x', activo: true });
  const rol: any = await save(Role, { descripcion: 'ADMIN', activo: true });
  const perm: any = await save(Permission, { codigo: 'VENTAS_PDV', descripcion: 'PDV', activo: true });
  await save(RolePermission, { role: rol, permission: perm });
  await save(UsuarioRole, { usuario: admin, role: rol });
  registerVentasHandlers(ds, () => admin);

  const venta: any = await save(Venta, { estado: 'ABIERTA' });
  const mkItem = (pvu: number) => save(VentaItem, {
    venta, precioCostoUnitario: 0, precioVentaUnitario: pvu, cantidad: 1, estado: 'ACTIVO',
  });
  const facturado: any = await mkItem(50000);
  const libre: any = await mkItem(20000);
  const conAnulada: any = await mkItem(30000);

  const emitida: any = await save(Factura, {
    venta, fecha: new Date(), total: 50000, estado: 'EMITIDA', numeroCompleto: '001-001-0000123',
  });
  await save(FacturaItem, { factura: emitida, ventaItem: facturado, descripcion: 'PIZZA', cantidad: 1, precioUnitario: 50000, total: 50000 });
  const anulada: any = await save(Factura, {
    venta, fecha: new Date(), total: 30000, estado: 'ANULADA', numeroCompleto: '001-001-0000124',
  });
  await save(FacturaItem, { factura: anulada, ventaItem: conAnulada, descripcion: 'COCA', cantidad: 1, precioUnitario: 30000, total: 30000 });

  const cancelar = (id: number, extra: any = {}) =>
    invokeHandlerWithContext('updateVentaItem', undefined, id, { estado: 'CANCELADO', horaCancelado: new Date(), ...extra });
  const recargar = (id: number) => ds.getRepository(VentaItem).findOne({ where: { id } }) as Promise<any>;

  console.log('\n[A] Ítem con factura EMITIDA: se cancela, con aviso y registro');
  {
    await ds.getRepository(VentaItem).update(facturado.id, { historialCambios: JSON.stringify([{ previo: true }]) });
    // El PdV manda su copia (vieja) del historial: el registro parte de la base igual.
    const r: any = await cancelar(facturado.id, { historialCambios: '[]' });
    ok(r?.estado === 'CANCELADO', 'el ítem queda CANCELADO (no se bloquea)', r?.estado);
    ok(!!r?.avisoFactura, 'la respuesta trae avisoFactura', r?.avisoFactura);
    ok(JSON.stringify(r?.avisoFactura?.facturas) === JSON.stringify(['001-001-0000123']), 'el aviso nombra la factura', r?.avisoFactura?.facturas);
    ok(/anulala y volvé a emitirla/.test(r?.avisoFactura?.mensaje || ''), 'el mensaje dice cómo corregirlo');
    const db = await recargar(facturado.id);
    const h = JSON.parse(db.historialCambios || '[]');
    ok(h.length === 2 && h[0].previo === true, 'el historial previo se conserva', h);
    const ult = h[h.length - 1];
    ok(ult?.accion === 'CANCELADO_CON_FACTURA_EMITIDA', 'queda registrada la cancelación con factura', ult);
    ok(ult?.usuarioId === admin.id && ult?.usuario === 'cajero1', 'el registro dice quién la canceló', ult);
    ok(JSON.stringify(ult?.facturas) === JSON.stringify(['001-001-0000123']), 'el registro dice qué factura', ult);
    const f = await ds.getRepository(Factura).findOne({ where: { id: emitida.id } }) as any;
    ok(f.estado === 'EMITIDA' && Number(f.total) === 50000, 'la factura no se toca');
  }

  console.log('\n[B] Volver a guardar el ítem ya cancelado no duplica el registro');
  {
    const r: any = await cancelar(facturado.id);
    ok(!r?.avisoFactura, 'sin aviso la segunda vez');
    const h = JSON.parse((await recargar(facturado.id)).historialCambios || '[]');
    ok(h.filter((x: any) => x.accion === 'CANCELADO_CON_FACTURA_EMITIDA').length === 1, 'un solo registro');
  }

  console.log('\n[C] Ítem sin factura: igual que antes');
  {
    const r: any = await cancelar(libre.id);
    ok(r?.estado === 'CANCELADO' && !r?.avisoFactura, 'cancelado sin aviso');
    ok(!(await recargar(libre.id)).historialCambios, 'sin registro nuevo');
  }

  console.log('\n[D] Ítem solo en una factura ANULADA: sin aviso');
  {
    const r: any = await cancelar(conAnulada.id);
    ok(r?.estado === 'CANCELADO' && !r?.avisoFactura, 'cancelado sin aviso');
  }

  console.log('\n[E] Editar un ítem facturado sin cancelarlo: sin aviso');
  {
    const otro: any = await mkItem(10000);
    await save(FacturaItem, { factura: emitida, ventaItem: otro, descripcion: 'AGUA', cantidad: 1, precioUnitario: 10000, total: 10000 });
    const r: any = await invokeHandlerWithContext('updateVentaItem', undefined, otro.id, { cantidad: 2 });
    ok(r?.estado === 'ACTIVO' && !r?.avisoFactura, 'cambiar cantidad no avisa');
  }

  console.log('\n[F] historialConCancelacionFacturada tolera historial roto');
  {
    const h = JSON.parse(historialConCancelacionFacturada('no-json', [{ id: 1, numero: 'X' }], null));
    ok(h.length === 1 && h[0].usuario === 'N/A' && h[0].usuarioId === null, 'arranca de cero', h);
    const h2 = JSON.parse(historialConCancelacionFacturada('{"a":1}', [], { id: 3 }));
    ok(h2.length === 1, 'un objeto no-array se reemplaza');
  }

  await ds.destroy();
  console.log(`\n[cancelar-item-facturado] ${passed} OK, ${failed} FALLARON`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
