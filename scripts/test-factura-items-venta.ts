/**
 * #325 + #240: la factura desde el cobro refleja lo cobrado (adicionales,
 * descuento del ítem) y `create-factura` valida los ítems vinculados a la
 * venta y recalcula los importes en el servidor.
 *
 * Uso: npm run test:factura-items-venta            (SQLite)
 *      FRC_TEST_PG=1 npm run test:factura-items-venta   (Postgres, FRC_PG_*)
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
  calcularTotalesFactura, precioUnitarioFacturable,
} from '../src/app/shared/utils/factura-totales.util';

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
      database: process.env['FRC_PG_DATABASE'] || 'frc_gourmet_factura_items',
      username: process.env['FRC_PG_USERNAME'] || process.env['USER'] || 'postgres',
      password: process.env['FRC_PG_PASSWORD'] || undefined,
    } as any);
    const ds = new DataSource({ ...base, synchronize: false, migrationsRun: false } as any);
    await ds.initialize();
    await ds.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    return ds;
  }
  const dbFile = path.join(tmpDir, 'test-factura-items-venta.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const base = getDataSourceOptions(tmpDir);
  const ds = new DataSource({ ...(base as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  return ds;
}

async function main() {
  // ═══════ [A] Precio facturable (puro) ═══════
  console.log('\n[A] precioUnitarioFacturable');
  ok(precioUnitarioFacturable({ precioVentaUnitario: 90000, precioAdicionales: 10000, descuentoUnitario: 5000 }) === 95000,
    'precio + adicionales − descuento');
  ok(precioUnitarioFacturable({ precioVentaUnitario: '90000.00', precioAdicionales: '10000.00', descuentoUnitario: '0.00' } as any) === 100000,
    'strings de Postgres se suman, no se concatenan');
  ok(precioUnitarioFacturable({ precioVentaUnitario: 1000, descuentoUnitario: 5000 }) === 0, 'nunca negativo');
  const t = calcularTotalesFactura([
    { cantidad: 1, precioUnitario: 110000, ivaTipo: 10 },
    { cantidad: '2.000', precioUnitario: '10500.00', ivaTipo: 5 },
    { cantidad: 1, precioUnitario: 5000, ivaTipo: 0 },
  ], 1000);
  // #415: el descuento de 1.000 se reparte entre las tasas (110/136, 21/136).
  ok(t.gravada10 === 110000 && t.iva10 === 9926 && t.gravada5 === 21000 && t.iva5 === 993 && t.exenta === 5000 && t.total === 135000,
    'totales por tasa e IVA sobre la base neta', t);

  const ds = await abrir();
  await ds.runMigrations({ transaction: 'each' });
  const pg = ds.options.type === 'postgres';
  console.log(`[factura-items] Migraciones OK (${pg ? 'Postgres' : 'SQLite'}).`);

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
  const { Venta } = E('ventas/venta.entity');
  const { VentaItem } = E('ventas/venta-item.entity');
  const save = (ent: any, data: any) => ds.getRepository(ent).save(ds.getRepository(ent).create(data as any) as any);

  const admin: any = await save(Usuario, { nickname: 'admin', password: 'x', activo: true });
  const rol: any = await save(Role, { descripcion: 'ADMIN', activo: true });
  const perm: any = await save(Permission, { codigo: 'FACTURACION_EMITIR', descripcion: 'EMITIR', activo: true });
  await save(RolePermission, { role: rol, permission: perm });
  await save(UsuarioRole, { usuario: admin, role: rol });
  const pyg: any = await save(Moneda, { denominacion: 'GUARANI', simbolo: 'Gs', principal: true, decimales: 0, activo: true });
  const timbrado: any = await save(Timbrado, {
    numero: '12345678', fechaInicio: new Date(), fechaFin: new Date(Date.now() + 9e10), activo: true,
  });
  const detalle: any = await save(TimbradoDetalle, {
    timbrado, establecimiento: '001', puntoExpedicion: '001', rangoDesde: 1, rangoHasta: 9999, numeroActual: 1, activo: true,
  });

  // Venta 8191 de la issue: coca 12.000 + pizza 90.000 con borde 10.000, y un
  // descuento de 2.000 en la coca; envío 8.000. Cobrado: 118.000.
  const venta: any = await save(Venta, { estado: 'CONCLUIDA', costoDelivery: 8000 });
  const otraVenta: any = await save(Venta, { estado: 'CONCLUIDA' });
  const mk = (v: any, d: any) => save(VentaItem, { venta: v, precioCostoUnitario: 0, cantidad: 1, estado: 'ACTIVO', ...d });
  const coca: any = await mk(venta, { precioVentaUnitario: 12000, descuentoUnitario: 2000 });
  const pizza: any = await mk(venta, { precioVentaUnitario: 90000, precioAdicionales: 10000 });
  const cancelado: any = await mk(venta, { precioVentaUnitario: 50000, estado: 'CANCELADO' });
  const ajeno: any = await mk(otraVenta, { precioVentaUnitario: 7000 });

  registerFacturacionHandlers(ds, () => admin);

  const numeroActual = async () => Number((await ds.getRepository(TimbradoDetalle).findOneBy({ id: detalle.id }) as any).numeroActual);
  const linea = (vi: any, precio: number, extra: any = {}) => ({
    descripcion: 'X', cantidad: 1, precioUnitario: precio, ivaTipo: 10, ventaItem: { id: vi.id }, ...extra,
  });
  const facturar = (items: any[], extra: any = {}) => invokeHandler('create-factura', {
    factura: {
      timbradoDetalleId: detalle.id, venta: { id: venta.id }, moneda: { id: pyg.id },
      condicionVenta: 'CONTADO', nombreCliente: 'SIN NOMBRE', ruc: '44444401-7', total: 1, ...extra,
    },
    items,
  });

  // ═══════ [B] Caso feliz: factura = cobrado ═══════
  console.log('\n[B] Venta con adicional, descuento del ítem y envío');
  {
    const items = [
      linea(coca, precioUnitarioFacturable(coca)),
      linea(pizza, precioUnitarioFacturable(pizza)),
      { descripcion: 'COSTO DE ENVIO', cantidad: 1, precioUnitario: 8000, ivaTipo: 10 },
    ];
    const f: any = await facturar(items, { gravada10: 1, iva10: 1 });
    ok(Number(f.total) === 118000, 'total 118.000 = lo cobrado (incluye adicional, descuento y envío)', f.total);
    ok(Number(f.gravada10) === 118000 && Number(f.iva10) === Math.round(118000 / 11), 'gravada e IVA recalculados en el servidor', [f.gravada10, f.iva10]);
    ok(f.items.length === 3 && f.items.every((i: any) => Number(i.total) === Number(i.cantidad) * Number(i.precioUnitario)),
      'total de cada línea = cantidad × precio');
  }

  // ═══════ [C]-[F] Rechazos (#240) ═══════
  console.log('\n[C-F] Ítems inválidos se rechazan sin consumir número');
  {
    const antes = await numeroActual();
    const facturasAntes = await ds.getRepository(Factura).count();
    await rechaza(() => facturar([linea(cancelado, 50000)]), /no es un ítem activo/, '[C] ítem CANCELADO');
    await rechaza(() => facturar([linea(ajeno, 7000)]), /no es un ítem activo/, '[D] ítem de otra venta');
    await rechaza(() => facturar([linea(coca, 10000), linea(coca, 10000)]), /repetido/, '[E] ítem repetido');
    await rechaza(() => facturar([linea(coca, 10000, { cantidad: 2 })]), /supera la vendida/, '[E] cantidad mayor a la vendida');
    await rechaza(() => facturar([linea(coca, 10000)], { venta: undefined }), /no indica la venta/, '[F] ítem de venta sin venta');
    await rechaza(() => facturar([linea(coca, 10000, { cantidad: 0 })]), /mayor a 0/, '[K] cantidad 0');
    await rechaza(() => facturar([{ descripcion: 'X', cantidad: 1, precioUnitario: -5000, ivaTipo: 10 }]), /negativo/, '[K] precio negativo');
    await rechaza(() => facturar([{ descripcion: 'X', cantidad: 1, precioUnitario: 5000, ivaTipo: 7 }]), /IVA inválido/, '[K] IVA 7');
    await rechaza(() => facturar([{ descripcion: 'X', cantidad: 1, precioUnitario: 5000, ivaTipo: 10 }], { descuento: 6000 }), /descuento/, '[K] descuento mayor a la suma');
    await rechaza(() => facturar([{ descripcion: 'X', cantidad: 1, precioUnitario: Infinity, ivaTipo: 10 }]), /inválido/, '[K] precio infinito');
    ok(await numeroActual() === antes, '[L] el número del timbrado no avanzó', [antes, await numeroActual()]);
    ok(await ds.getRepository(Factura).count() === facturasAntes, 'no quedó ninguna factura guardada');
  }

  // ═══════ [G] CONSUMISION a mano sigue funcionando ═══════
  console.log('\n[G] CONSUMISION por más que la venta (práctica del local)');
  {
    const f: any = await facturar([{ descripcion: 'CONSUMISION', cantidad: 1, precioUnitario: 500000, ivaTipo: 10 }]);
    ok(Number(f.total) === 500000 && !!f.numeroCompleto, 'se emite por 500.000 con número', [f.total, f.numeroCompleto]);
  }

  // ═══════ [H] Totales mentirosos e [I]/[J] campos del servidor ═══════
  console.log('\n[H-J] El payload no impone totales, ítems en cascada ni id');
  {
    const previa: any = await ds.getRepository(Factura).findOne({ where: {}, order: { id: 'ASC' } });
    const f: any = await facturar(
      [{ descripcion: 'CONSUMISION', cantidad: 1, precioUnitario: 22000, ivaTipo: 10 }],
      {
        total: 1, gravada10: 1, iva10: 99999, descuento: 2000, id: previa.id, estado: 'ANULADA',
        items: [{ descripcion: 'COLADO', cantidad: 1, precioUnitario: 1, ivaTipo: 10, total: 1 }],
      },
    );
    ok(Number(f.total) === 20000 && Number(f.iva10) === Math.round(20000 / 11), '[H] total e IVA recalculados (22.000 − 2.000, IVA del neto #415)', [f.total, f.iva10]);
    ok(f.id !== previa.id && f.estado === 'EMITIDA', '[J] un id existente no pisa otra factura; estado EMITIDA', [f.id, previa.id, f.estado]);
    ok(f.items.length === 1 && f.items[0].descripcion === 'CONSUMISION', '[I] factura.items del payload se ignora', f.items.map((i: any) => i.descripcion));
    const previaDespues: any = await ds.getRepository(Factura).findOneBy({ id: previa.id });
    ok(Number(previaDespues.total) === Number(previa.total), '[J] la factura previa quedó igual');
  }

  // ═══════ [M] Sin líneas: importes en cero ═══════
  console.log('\n[M] Factura con items vacío no toma los importes del payload');
  {
    const f: any = await facturar([], { total: 999999, gravada10: 999999, iva10: 90909, descuento: 5 });
    ok(Number(f.total) === 0 && Number(f.gravada10) === 0 && Number(f.iva10) === 0 && Number(f.descuento) === 0,
      'total, gravada, IVA y descuento en 0', [f.total, f.gravada10, f.iva10, f.descuento]);
  }

  // ═══════ [N] #415: IVA con descuento global, guardado ═══════
  console.log('\n[N] Descuento global prorrateado en el IVA (#415)');
  {
    const f: any = await facturar([
      { descripcion: 'PIZZA', cantidad: 1, precioUnitario: 110000, ivaTipo: 10 },
      { descripcion: 'VINO', cantidad: 1, precioUnitario: 42000, ivaTipo: 5 },
    ], { descuento: 15200 });
    // 10 %: 110.000 − 11.000 = 99.000 → 9.000; 5 %: 42.000 − 4.200 = 37.800 → 1.800.
    ok(Number(f.total) === 136800 && Number(f.iva10) === 9000 && Number(f.iva5) === 1800,
      'IVA 10 % y 5 % del neto', [f.total, f.iva10, f.iva5]);
    ok(Number(f.gravada10) === 110000 && Number(f.gravada5) === 42000, 'gravadas en bruto, como las columnas', [f.gravada10, f.gravada5]);
  }

  // ═══════ [O] #416: factura por encima de la venta se emite y se registra ═══════
  console.log('\n[O] Factura mayor que la venta: solo aviso (#416)');
  {
    const avisos: string[] = [];
    const warn = console.warn;
    console.warn = (...a: any[]) => { avisos.push(a.map(String).join(' ')); };
    let f: any;
    try {
      f = await facturar([{ descripcion: 'CONSUMISION', cantidad: 1, precioUnitario: 1000000, ivaTipo: 10 }]);
    } finally { console.warn = warn; }
    ok(Number(f.total) === 1000000 && !!f.numeroCompleto, 'se emite igual, con número', [f.total, f.numeroCompleto]);
    ok(avisos.some((m) => m.includes('por encima de la venta') && m.includes('882000')), 'queda en el log con la diferencia', avisos);
    const avisos2: string[] = [];
    console.warn = (...a: any[]) => { avisos2.push(a.map(String).join(' ')); };
    try {
      await facturar([{ descripcion: 'CONSUMISION', cantidad: 1, precioUnitario: 118000, ivaTipo: 10 }]);
    } finally { console.warn = warn; }
    ok(!avisos2.some((m) => m.includes('por encima de la venta')), 'igual a la venta: sin aviso', avisos2);
  }

  // ═══════ [P] IVA con los decimales de la moneda (#418) ═══════
  console.log('\n[P] IVA redondeado a los decimales de la moneda (#418)');
  {
    const usd: any = await save(Moneda, { denominacion: 'DOLAR', simbolo: 'US$', principal: false, decimales: 2, activo: true });
    const f: any = await facturar([{ descripcion: 'CONSUMISION', cantidad: 1, precioUnitario: 15, ivaTipo: 10 }], { moneda: { id: usd.id } });
    ok(Number(f.iva10) === 1.36, 'USD: IVA 10 % = 1,36 (no 1)', f.iva10);
    const g: any = await facturar([{ descripcion: 'CONSUMISION', cantidad: 1, precioUnitario: 15, ivaTipo: 10 }]);
    ok(Number(g.iva10) === 1, 'guaraníes: IVA entero, como siempre', g.iva10);
    const h: any = await facturar([{ descripcion: 'CONSUMISION', cantidad: 1, precioUnitario: 15, ivaTipo: 10 }], { moneda: null });
    ok(Number(h.iva10) === 1, 'sin moneda: IVA entero', h.iva10);
  }

  await ds.destroy();
  console.log(`\n[factura-items] ${passed} OK, ${failed} fallas.`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
