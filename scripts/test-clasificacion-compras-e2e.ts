/**
 * E2E: clasificación de ítems de compra (docs/planes/PLAN-clasificacion-items-compras.md).
 *
 * - Migración: semilla de 7 clases, columnas nuevas, idempotente (corre 2 veces).
 * - resolverClaseLinea: línea → producto → subfamilia → null.
 * - Borrador: guarda la clase heredada y la de override; reclasificar el producto
 *   después no cambia la línea. Cliente viejo sin claseId hereda.
 * - Finalizar: stock y costo igual que siempre (no dependen de la clase).
 * - Alias: upsert crea, actualiza marca/contenido, respeta la unique, se desactiva.
 * - Reporte: agrupa por destino y clase, prorratea al total (diferencia 0),
 *   «Sin clasificar», «Sin detalle» (simplificada), excluye anuladas, borradores aparte,
 *   clase desactivada sigue saliendo marcada.
 *
 * Uso: npm run test:clasificacion-compras  (Postgres: CLASIF_PG=<base vacía> npm run test:clasificacion-compras)
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import { DataSource } from 'typeorm';

import { invokeHandler } from '../electron/utils/handler-registry';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerComprasHandlers } from '../electron/handlers/compras.handler';
import { registerCompraClasesHandlers } from '../electron/handlers/compra-clases.handler';
import { registerFacturaImportHandlers } from '../electron/handlers/factura-import.handler';
import { resolverClaseLinea, agruparReporteCompras } from '../electron/utils/compra-clase.utils';
import { validarFiltroClaseInicial } from '../src/app/pages/compras/list-compras/list-compras.filtros';
import { ClasificacionItemsCompra1794356000000 } from '../src/app/database/migrations/1794356000000-ClasificacionItemsCompra';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}
async function esperaError(fn: () => Promise<any>, patron: RegExp, name: string) {
  try { await fn(); ok(false, name, 'no lanzó'); }
  catch (e: any) { ok(patron.test(e?.message || ''), name, e?.message); }
}

async function main() {
  // ---- Puras ----
  console.log('[clasif] resolverClaseLinea');
  ok(resolverClaseLinea(null, { claseId: null, subfamilia: { claseId: 3 } }) === 3, 'hereda de la subfamilia');
  ok(resolverClaseLinea(null, { claseId: 2, subfamilia: { claseId: 3 } }) === 2, 'producto pisa subfamilia');
  ok(resolverClaseLinea(5, { claseId: 2, subfamilia: { claseId: 3 } }) === 5, 'línea pisa producto');
  ok(resolverClaseLinea(undefined, { subfamilia: null }) === null, 'sin nada → null');
  ok(resolverClaseLinea(null, null) === null, 'sin producto → null');

  const rp = agruparReporteCompras(
    [{ id: 1, total: 100, monedaId: 1, simplificada: false }],
    [{ compraId: 1, subtotal: 33.33, claseId: 1 }, { compraId: 1, subtotal: 33.33, claseId: 1 }, { compraId: 1, subtotal: 33.33, claseId: null }],
    [{ id: 1, nombre: 'X', destino: 'CMV', activo: true }],
  );
  ok(rp.porMoneda[0].diferencia === 0, 'prorrateo cierra exacto con el total', rp.porMoneda);

  console.log('[clasif] Filtro inicial del listado (#306)');
  const fv = validarFiltroClaseInicial({ claseId: 3, monedaId: 1, estados: ['FINALIZADO', 'ACTIVO'], desde: '2026-12-01', hasta: '2026-12-31' });
  ok(fv.claseId === 3 && fv.monedaId === 1 && fv.estados?.length === 2 && fv.fechaDesde?.getDate() === 1 && fv.fechaHasta?.getDate() === 31 && !fv.ignorados.length, 'filtro del reporte válido pasa entero', fv);
  ok(validarFiltroClaseInicial({ claseId: 'SIN_CLASE' }).claseId === 'SIN_CLASE', 'SIN_CLASE pasa');
  const fm = validarFiltroClaseInicial({ claseId: 'abc', destino: 'COSA', monedaId: -1, estados: ['ROTO'], desde: '01/12/2026' });
  ok(fm.claseId === null && fm.destino === null && fm.monedaId === null && fm.estados === null && fm.fechaDesde === null
    && fm.ignorados.join(',') === 'clase,destino,moneda,estados,desde', 'valores inválidos se ignoran y se informan', fm);

  // ---- BD ----
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, 'test-clasificacion-compras.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  // CLASIF_PG=<base vacía> corre lo mismo en Postgres (127.0.0.1, PGUSER o postgres).
  const pgDb = process.env['CLASIF_PG'];
  const ds = pgDb
    ? new DataSource({ ...(getDataSourceOptions(tmpDir, { type: 'postgres', host: process.env['PGHOST'] || '127.0.0.1', database: pgDb, username: process.env['PGUSER'] || 'postgres', password: process.env['PGPASSWORD'] || '' } as any) as any), synchronize: false, migrationsRun: false })
    : new DataSource({ ...(getDataSourceOptions(tmpDir) as any), database: dbFile, synchronize: false, migrationsRun: false });
  console.log(`[clasif] ${pgDb ? 'postgres' : 'sqlite'}`);
  await ds.initialize();
  await ds.runMigrations({ transaction: 'each' });
  console.log('[clasif] Migraciones OK.');

  const qr = ds.createQueryRunner();
  await new ClasificacionItemsCompra1794356000000().up(qr);
  await qr.release();
  const semilla: any[] = await ds.query(`SELECT * FROM compra_item_clase ORDER BY orden`);
  ok(semilla.length === 7, 'semilla de 7 clases, idempotente (migración corrida 2 veces)', semilla.length);
  ok(semilla.filter((c) => c.destino === 'CMV').length === 2, '2 clases a CMV (insumo y packaging)');
  ok(semilla.some((c) => c.nombre === 'BEBIDA DE REVENTA' && c.destino === 'REVENTA'), 'bebida de reventa → REVENTA');

  const E = (p: string) => require(`../src/app/database/entities/${p}`);
  const { Usuario } = E('personas/usuario.entity');
  const { Role } = E('personas/role.entity');
  const { Permission } = E('personas/permission.entity');
  const { RolePermission } = E('personas/role-permission.entity');
  const { UsuarioRole } = E('personas/usuario-role.entity');
  const { Moneda } = E('financiero/moneda.entity');
  const { Familia } = E('productos/familia.entity');
  const { Subfamilia } = E('productos/subfamilia.entity');
  const { Producto } = E('productos/producto.entity');
  const { Presentacion } = E('productos/presentacion.entity');
  const { Proveedor } = E('compras/proveedor.entity');
  const { Compra } = E('compras/compra.entity');
  const { CompraDetalle } = E('compras/compra-detalle.entity');
  const { StockMovimiento } = E('productos/stock-movimiento.entity');

  const save = (ent: any, data: any) => ds.getRepository(ent).save(ds.getRepository(ent).create(data as any) as any);

  const admin: any = await save(Usuario, { nickname: 'admin', password: 'x', activo: true });
  const role: any = await save(Role, { descripcion: 'ADMIN', activo: true });
  for (const cod of ['COMPRAS_GESTIONAR', 'COMPRAS_VER', 'COMPRAS_DASHBOARD_VER', 'COMPRAS_IMPORTAR_FACTURA']) {
    const perm: any = await save(Permission, { codigo: cod, descripcion: cod, activo: true });
    await save(RolePermission, { role, permission: perm });
  }
  await save(UsuarioRole, { usuario: admin, role });
  const sinPermiso: any = await save(Usuario, { nickname: 'mozo', password: 'x', activo: true });
  let actual: any = admin;
  registerComprasHandlers(ds, () => actual);
  registerCompraClasesHandlers(ds, () => actual);
  registerFacturaImportHandlers(ds, () => actual);

  const pyg: any = await save(Moneda, { denominacion: 'GUARANI', simbolo: 'Gs', principal: true, decimales: 0, activo: true });
  const usd: any = await save(Moneda, { denominacion: 'DOLAR', simbolo: 'US$', principal: false, decimales: 2, activo: true });
  const clase = (n: string) => semilla.find((c) => c.nombre === n).id as number;
  const INSUMO = clase('INSUMO DE PRODUCCIÓN'), BEBIDA = clase('BEBIDA DE REVENTA'), LIMPIEZA = clase('LIMPIEZA E HIGIENE');
  const PACK = clase('DESCARTABLE/PACKAGING');

  const fam: any = await save(Familia, { nombre: 'LIMPIEZA E HIGIENE', activo: true });
  const subLimpieza: any = await save(Subfamilia, { nombre: 'GENERAL', activo: true, familia: fam, claseId: LIMPIEZA });
  const famC: any = await save(Familia, { nombre: 'COCINA', activo: true });
  const subCocina: any = await save(Subfamilia, { nombre: 'INSUMOS', activo: true, familia: famC, claseId: INSUMO });
  const lavandina: any = await save(Producto, { nombre: 'LAVANDINA 1 L', tipo: 'RETAIL', activo: true, esComprable: true, controlaStock: false, subfamilia: subLimpieza });
  const harina: any = await save(Producto, { nombre: 'HARINA 000', tipo: 'RETAIL', activo: true, esComprable: true, controlaStock: true, subfamilia: subCocina });
  const cerveza: any = await save(Producto, { nombre: 'CORONA 600 ML', tipo: 'RETAIL', activo: true, esComprable: true, controlaStock: true, claseId: BEBIDA });
  const sinClase: any = await save(Producto, { nombre: 'VARIOS', tipo: 'RETAIL', activo: true, esComprable: true, controlaStock: false });
  const pres = async (p: any, nombre: string, cantidad: number) => save(Presentacion, { producto: p, nombre, cantidad, principal: true, activo: true });
  const pLav: any = await pres(lavandina, 'UNIDAD', 1);
  const pHar: any = await pres(harina, 'BOLSA 25 KG', 25);
  const pCer: any = await pres(cerveza, 'CAJA X12', 12);
  const pVar: any = await pres(sinClase, 'UNIDAD', 1);
  const prov: any = await save(Proveedor, { nombre: 'EMBALACLEAN', activo: true });

  // ---- Clases: ABM ----
  console.log('[clasif] ABM de clases');
  await esperaError(() => invokeHandler('create-compra-item-clase', { nombre: 'X', destino: 'COSA' }), /Destino inválido/, 'destino inválido se rechaza');
  await esperaError(() => invokeHandler('create-compra-item-clase', { nombre: 'otros', destino: 'CMV' }), /Ya existe/, 'nombre repetido se rechaza');
  actual = sinPermiso;
  await esperaError(() => invokeHandler('create-compra-item-clase', { nombre: 'GAS', destino: 'GASTO_OPERATIVO' }), /permis/i, 'sin COMPRAS_GESTIONAR no crea');
  actual = admin;
  const gas: any = await invokeHandler('create-compra-item-clase', { nombre: 'gas', destino: 'GASTO_OPERATIVO', controlaStockPorDefecto: false, orden: 80 });
  ok(gas.nombre === 'GAS' && gas.activo === true, 'crea clase en mayúsculas');
  const activas: any[] = await invokeHandler('get-compra-item-clases');
  ok(activas.length === 8, 'lista 8 activas');

  // ---- Borrador ----
  console.log('[clasif] Borrador guarda la clase');
  const hoy = new Date().toISOString().slice(0, 10);
  const borr: any = await invokeHandler('create-compra-borrador', {
    proveedorId: prov.id, monedaId: pyg.id, fechaCompra: hoy, detalles: [
      { productoId: lavandina.id, presentacionId: pLav.id, cantidad: 10, costoUnitarioPresentacion: 8000, textoOriginal: 'LAVANDINA AYUDIN 1L' },
      { productoId: harina.id, presentacionId: pHar.id, cantidad: 2, costoUnitarioPresentacion: 150000 },
      { productoId: cerveza.id, presentacionId: pCer.id, cantidad: 3, costoUnitarioPresentacion: 157628 },
      { productoId: harina.id, presentacionId: pHar.id, cantidad: 1, costoUnitarioPresentacion: 20000, claseId: PACK },
      { productoId: sinClase.id, presentacionId: pVar.id, cantidad: 1, costoUnitarioPresentacion: 5000 },
    ],
  });
  const det = (i: number) => borr.detalles.sort((a: any, b: any) => a.id - b.id)[i];
  ok(det(0).claseId === LIMPIEZA, 'lavandina hereda limpieza de la subfamilia', det(0).claseId);
  ok(det(0).textoOriginal === 'LAVANDINA AYUDIN 1L', 'guarda el texto original');
  ok(det(1).claseId === INSUMO, 'harina hereda insumo');
  ok(det(2).claseId === BEBIDA, 'cerveza toma la clase del producto');
  ok(det(3).claseId === PACK, 'override por línea se respeta');
  ok(det(4).claseId === null, 'producto sin clase queda «Sin clasificar»');

  // Reclasificar el producto después no cambia la línea guardada
  await ds.getRepository(Producto).update(lavandina.id, { claseId: gas.id });
  const relee: any = await invokeHandler('getCompra', borr.id);
  ok(relee.detalles.find((d: any) => d.id === det(0).id).claseId === LIMPIEZA, 'reclasificar el producto no cambia la línea');

  // update-compra-borrador (reemplaza detalles): cliente viejo sin claseId hereda la clase NUEVA del producto
  const upd: any = await invokeHandler('update-compra-borrador', borr.id, {
    detalles: borr.detalles.map((d: any) => ({
      productoId: d.producto.id, presentacionId: d.presentacion.id, cantidad: Number(d.cantidad),
      costoUnitarioPresentacion: Number(d.costoUnitarioPresentacion),
      ...(d.claseId === PACK ? { claseId: PACK } : {}),
    })),
  });
  const lav2 = upd.detalles.find((d: any) => d.producto.id === lavandina.id);
  ok(lav2.claseId === gas.id, 'al reemplazar sin claseId hereda la clase vigente');
  ok(upd.detalles.some((d: any) => d.claseId === PACK), 'override se conserva al reemplazar');
  await ds.getRepository(Producto).update(lavandina.id, { claseId: null });

  // ---- Finalizar: stock/costo como siempre ----
  console.log('[clasif] Finalizar');
  await invokeHandler('finalizar-compra', borr.id, {});
  const movHar = await ds.getRepository(StockMovimiento).createQueryBuilder('m').where('m.producto_id = :p', { p: harina.id }).getMany();
  const movLav = await ds.getRepository(StockMovimiento).createQueryBuilder('m').where('m.producto_id = :p', { p: lavandina.id }).getMany();
  ok(movHar.reduce((s: number, m: any) => s + Number(m.cantidad), 0) === 75, 'harina suma 75 kg (3 bolsas de 25)', movHar.map((m: any) => m.cantidad));
  ok(movLav.length === 0, 'lavandina (no controla stock) no mueve stock');

  // ---- Alias ----
  console.log('[clasif] Alias con marca');
  const a1: any = await invokeHandler('upsert-alias-producto', { proveedorId: prov.id, textoOcr: 'LAVANDINA AYUDIN 1L', productoId: lavandina.id, presentacionId: pLav.id, marca: 'Ayudín', contenido: '1 L', codigoProveedor: 'A-123' });
  ok(a1.marca === 'Ayudín' && a1.contenido === '1 L' && a1.codigoProveedor === 'A-123', 'crea alias con marca/contenido/código');
  const a2: any = await invokeHandler('upsert-alias-producto', { proveedorId: prov.id, textoOcr: 'LAVANDINA AYUDIN 1L', productoId: lavandina.id, marca: 'Ayudín Original' });
  ok(a2.id === a1.id && a2.marca === 'Ayudín Original' && a2.contenido === '1 L', 'mismo proveedor+texto+producto actualiza, conserva lo no enviado');
  await invokeHandler('upsert-alias-producto', { proveedorId: prov.id, textoOcr: 'LAVANDINA SANITOL 1L', productoId: lavandina.id, marca: 'Sanitol' });
  let lista: any[] = await invokeHandler('get-alias-productos-proveedor', prov.id);
  ok(lista.length === 2, 'dos marcas → dos alias del mismo genérico', lista.length);
  await invokeHandler('upsert-alias-producto', { id: a1.id, activo: false });
  lista = await invokeHandler('get-alias-productos-proveedor', prov.id);
  ok(lista.length === 1, 'alias desactivado no se lista');
  await esperaError(() => invokeHandler('upsert-alias-producto', { proveedorId: prov.id }), /necesita/, 'alias incompleto se rechaza');

  // ---- Importación de factura: clase, texto original, alias con marca ----
  console.log('[clasif] Confirmar factura importada');
  const { DocumentoCompraImportado } = E('compras/documento-compra-importado.entity');
  const doc: any = await save(DocumentoCompraImportado, { archivoUrl: 'x.png', archivoNombre: 'x.png', archivoTipo: 'IMAGE', estado: 'REQUIERE_REVISION', intentos: 1 });
  const conf: any = await invokeHandler('factura-import-confirm', {
    documentoId: doc.id,
    datosCompra: { numeroNota: '001-001-0000123', fechaCompra: hoy, monedaId: pyg.id, tipoBoleta: 'COMUN' },
    itemsVinculados: [
      { indice: 0, productoId: lavandina.id, presentacionId: pLav.id, cantidad: 2, costoUnitario: 9000, descripcionOcr: 'LAVANDINA SANITOL 1L', omitir: false, marca: 'Sanitol', contenido: '1 L' },
      { indice: 1, productoId: harina.id, presentacionId: pHar.id, cantidad: 1, costoUnitario: 10000, descripcionOcr: 'BOLSA PAPEL KRAFT', omitir: false, claseId: PACK },
    ],
    aliasProveedor: { textoOcr: 'EMBALACLEAN SA', rucOcr: null, proveedorId: prov.id },
  });
  const cImp: any = await invokeHandler('getCompra', conf.compraId);
  const dLav = cImp.detalles.find((d: any) => d.producto.id === lavandina.id);
  const dBol = cImp.detalles.find((d: any) => d.producto.id === harina.id);
  ok(dLav.claseId === LIMPIEZA && dLav.textoOriginal === 'LAVANDINA SANITOL 1L', 'importación hereda la clase y guarda el texto de la factura', dLav);
  ok(dBol.claseId === PACK, 'importación respeta la clase elegida en la línea');
  const aliasSanitol = (await invokeHandler('get-alias-productos-proveedor', prov.id)).find((a: any) => a.textoOcr === 'LAVANDINA SANITOL 1L');
  ok(dLav.aliasId === aliasSanitol?.id, 'la línea queda vinculada a su alias', { aliasId: dLav.aliasId, alias: aliasSanitol?.id });
  ok(aliasSanitol?.marca === 'Sanitol' && aliasSanitol?.vecesUsado === 2, 'la importación refuerza el alias y conserva la marca', aliasSanitol);
  await invokeHandler('anular-compra', conf.compraId, 'solo prueba de importación').catch(() => null);
  await ds.getRepository(Compra).update(conf.compraId, { estado: 'CANCELADO' });

  // ---- Reporte ----
  console.log('[clasif] Reporte por clase');
  // Simplificada (sin detalle) y una anulada
  await save(Compra, { estado: 'FINALIZADO', simplificada: true, activo: true, total: 300000, fechaCompra: hoy, moneda: pyg, proveedor: prov, credito: false });
  const anulada: any = await invokeHandler('create-compra-borrador', { proveedorId: prov.id, monedaId: pyg.id, fechaCompra: hoy, detalles: [{ productoId: harina.id, presentacionId: pHar.id, cantidad: 1, costoUnitarioPresentacion: 999999 }] });
  await invokeHandler('finalizar-compra', anulada.id, {});
  await invokeHandler('anular-compra', anulada.id, 'prueba de anulación');
  // Borrador abierto
  const abierto: any = await invokeHandler('create-compra-borrador', { proveedorId: prov.id, monedaId: pyg.id, fechaCompra: hoy, detalles: [{ productoId: harina.id, presentacionId: pHar.id, cantidad: 1, costoUnitarioPresentacion: 1000 }] });
  // Otra moneda
  const dol: any = await invokeHandler('create-compra-borrador', { proveedorId: prov.id, monedaId: usd.id, fechaCompra: hoy, detalles: [{ productoId: cerveza.id, presentacionId: pCer.id, cantidad: 1, costoUnitarioPresentacion: 20 }] });
  await invokeHandler('finalizar-compra', dol.id, {});
  // Clase desactivada sigue saliendo
  await invokeHandler('update-compra-item-clase', PACK, { activo: false });

  const rep: any = await invokeHandler('get-reporte-compras-por-clase', { desde: hoy, hasta: hoy });
  const fila = (m: number, dest: string, cid: number | null) => rep.filas.find((f: any) => f.monedaId === m && f.destino === dest && f.claseId === cid);
  ok(fila(pyg.id, 'CMV', INSUMO)?.monto === 300000, 'CMV insumo = 2 × 150.000', fila(pyg.id, 'CMV', INSUMO));
  ok(fila(pyg.id, 'CMV', PACK)?.monto === 20000 && fila(pyg.id, 'CMV', PACK)?.claseActiva === false, 'packaging (clase inactiva) sale marcado');
  ok(fila(pyg.id, 'REVENTA', BEBIDA)?.monto === 472884, 'reventa = 3 × 157.628');
  ok(fila(pyg.id, 'GASTO_OPERATIVO', gas.id)?.monto === 80000, 'lavandina quedó en la clase que tomó al reemplazar el borrador (10 × 8.000)');
  ok(fila(pyg.id, 'SIN_CLASIFICAR', null)?.monto === 5000, '«Sin clasificar» = 5.000');
  ok(fila(pyg.id, 'SIN_DETALLE', null)?.monto === 300000, 'simplificada sale como «Sin detalle»');
  ok(fila(usd.id, 'REVENTA', BEBIDA)?.monto === 20, 'otra moneda aparte, sin convertir');
  const mPyg = rep.porMoneda.find((m: any) => m.monedaId === pyg.id);
  ok(mPyg.totalCompras === 1177884 && mPyg.diferencia === 0, 'total de compras PYG (sin la anulada) concilia, diferencia 0', mPyg);
  ok(rep.compras === 3, '3 compras no anuladas (mixta, simplificada, USD)', rep.compras);
  ok(rep.borradores.find((b: any) => b.monedaId === pyg.id)?.cantidad === 1, 'borrador informado aparte');
  const soloUsd: any = await invokeHandler('get-reporte-compras-por-clase', { desde: hoy, hasta: hoy, monedaId: usd.id });
  ok(soloUsd.filas.every((f: any) => f.monedaId === usd.id), 'filtro por moneda');
  await esperaError(() => invokeHandler('get-reporte-compras-por-clase', { desde: '10/11/2026', hasta: hoy }), /AAAA-MM-DD/, 'fecha mal formada se rechaza');

  // ---- #306: filtros del listado por clase y destino ----
  console.log('[clasif] Listado filtrado por clase/destino (#306)');
  const ids = async (p: any) => {
    const r: any = await invokeHandler('get-compras-paginado', { pageSize: 200, ...p });
    return { ids: r.items.map((c: any) => c.id).sort((a: number, b: number) => a - b), total: r.total };
  };
  const todas = await ids({});
  ok(todas.ids.includes(borr.id) && todas.ids.includes(abierto.id) && todas.ids.includes(anulada.id), 'sin filtros nuevos: igual que antes (ve todas)', todas);
  const porGas = await ids({ claseId: gas.id });
  ok(JSON.stringify(porGas.ids) === JSON.stringify([borr.id]) && porGas.total === 1, 'clase gas → solo la mixta', porGas);
  const porInsumo = await ids({ claseId: INSUMO });
  ok(porInsumo.ids.includes(borr.id) && porInsumo.ids.includes(anulada.id) && porInsumo.ids.includes(abierto.id) && porInsumo.total === porInsumo.ids.length, 'clase insumo: mixta (2 líneas, sin duplicar), anulada y borrador; total sin duplicados', porInsumo);
  ok(new Set(porInsumo.ids).size === porInsumo.ids.length, 'sin filas repetidas con 2 líneas de la misma clase');
  const vigInsumo = await ids({ claseId: INSUMO, estados: 'FINALIZADO,ACTIVO' });
  ok(JSON.stringify(vigInsumo.ids) === JSON.stringify([borr.id]), 'clase insumo + estados del reporte → solo la mixta (sin anulada ni borrador)', vigInsumo);
  const cmv = await ids({ destino: 'CMV', estados: ['FINALIZADO', 'ACTIVO'] });
  ok(JSON.stringify(cmv.ids) === JSON.stringify([borr.id]), 'destino CMV vigente → solo la mixta', cmv);
  const reventaUsd = await ids({ destino: 'REVENTA', monedaId: usd.id, estados: 'FINALIZADO,ACTIVO' });
  ok(JSON.stringify(reventaUsd.ids) === JSON.stringify([dol.id]), 'reventa + moneda USD → solo la de dólares', reventaUsd);
  const sinClaseF = await ids({ claseId: 'SIN_CLASE' });
  ok(JSON.stringify(sinClaseF.ids) === JSON.stringify([borr.id]), 'SIN_CLASE → solo la que tiene una línea sin clase (la simplificada no sale)', sinClaseF);
  const combo = await ids({ claseId: gas.id, destino: 'CMV' });
  ok(combo.ids.length === 0, 'clase y destino se cumplen en la misma línea (gas no es CMV)', combo);
  // Línea inactiva no cuenta
  const lineaGas: any = await ds.getRepository(CompraDetalle).findOne({ where: { compra: { id: borr.id }, claseId: gas.id } as any });
  await ds.getRepository(CompraDetalle).update(lineaGas.id, { activo: false } as any);
  const porGasInact = await ids({ claseId: gas.id });
  ok(porGasInact.ids.length === 0, 'línea inactiva de la clase no hace aparecer la compra', porGasInact);
  await ds.getRepository(CompraDetalle).update(lineaGas.id, { activo: true } as any);
  await esperaError(() => invokeHandler('get-compras-paginado', { destino: 'COSA' }), /Destino inválido/, 'destino inválido se rechaza');
  await esperaError(() => invokeHandler('get-compras-paginado', { claseId: 'abc' }), /claseId/, 'claseId inválido se rechaza');
  await esperaError(() => invokeHandler('get-compras-paginado', { estados: 'FINALIZADO,ROTO' }), /Estado de compra inválido/, 'estado inválido se rechaza');
  actual = sinPermiso;
  await esperaError(() => invokeHandler('get-reporte-compras-por-clase', { desde: hoy, hasta: hoy }), /permis/i, 'reporte pide COMPRAS_DASHBOARD_VER');
  await esperaError(() => invokeHandler('get-alias-productos-proveedor', prov.id), /permis/i, 'alias pide COMPRAS_VER');
  actual = admin;

  await ds.destroy();
  console.log(`\n[clasif] ${passed} OK, ${failed} fallaron`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
