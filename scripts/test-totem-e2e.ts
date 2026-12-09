/**
 * E2E: canal TOTEM (tótem de autoatención). Ver docs/planes/PLAN-totem-autoatencion.md.
 *
 * Código REAL contra SQLite (migraciones incluidas):
 *  - red: loopback (túnel) rechazado, LAN aceptada, rango configurado,
 *  - `crear-pedido-online` rama TOTEM: gates (permiteTotem, token, inactivo, caja
 *    cerrada, nombre, consumo, RUC, anti-abuso) + happy path con turno,
 *  - idempotencia por clave, cocina al cobrar (no materializa) vs cocinaSinCobrar,
 *  - materialización en la caja del tótem aunque haya 2 cajas abiertas, como RETIRO,
 *  - llamador (solo turnos), expiración de pedidos sin cobrar, migración down/up.
 *
 * Uso: npm run test:totem
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import { DataSource } from 'typeorm';

import { invokeHandlerWithContext } from '../electron/utils/handler-registry';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerVentasHandlers, materializarPedidoOnlineEnVenta } from '../electron/handlers/ventas.handler';
import { registerPedidosOnlinePedidosHandlers } from '../electron/handlers/pedidos-online-pedidos.handler';
import { registerPedidosOnlineConfigHandlers } from '../electron/handlers/pedidos-online-config.handler';
import {
  registerTotemHandlers, ipValidaParaTotem, rucValido, expirarPedidosTotem, _resetLimiteIpTotem, imprimirTicketTotem,
} from '../electron/handlers/totem.handler';
import { TotemAutoatencion1795400000000 } from '../src/app/database/migrations/1795400000000-TotemAutoatencion';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}

async function main() {
  console.log('\n[A] red y RUC (puro)');
  ok(ipValidaParaTotem('127.0.0.1') === false, 'loopback IPv4 (túnel en el servidor) → rechazado');
  ok(ipValidaParaTotem('::1') === false, 'loopback IPv6 → rechazado');
  ok(ipValidaParaTotem('::ffff:127.0.0.1') === false, 'loopback mapeado → rechazado');
  ok(ipValidaParaTotem('192.168.1.50') === true, 'IP de la LAN → aceptada');
  ok(ipValidaParaTotem('200.1.2.3') === false, 'IP pública → rechazada');
  ok(ipValidaParaTotem('10.0.0.5', '192.168.0.0/16') === false, 'fuera del rango configurado → rechazada');
  ok(rucValido('80012345-6') && rucValido('1234567') && !rucValido('ABC') && !rucValido('12-345'), 'formato de RUC');

  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, 'test-totem.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const baseOptions = getDataSourceOptions(tmpDir);
  const ds = new DataSource({ ...(baseOptions as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  await ds.runMigrations({ transaction: 'each' });
  console.log('\n[setup] Migraciones OK.');

  const E = (n: string) => require(`../src/app/database/entities/${n}`);
  const { Usuario } = E('personas/usuario.entity');
  const { Permission } = E('personas/permission.entity');
  const { Role } = E('personas/role.entity');
  const { RolePermission } = E('personas/role-permission.entity');
  const { UsuarioRole } = E('personas/usuario-role.entity');
  const { Moneda } = E('financiero/moneda.entity');
  const { TipoPrecio } = E('financiero/tipo-precio.entity');
  const { Dispositivo } = E('financiero/dispositivo.entity');
  const { Conteo } = E('financiero/conteo.entity');
  const { Caja } = E('financiero/caja.entity');
  const { Familia } = E('productos/familia.entity');
  const { Subfamilia } = E('productos/subfamilia.entity');
  const { Producto } = E('productos/producto.entity');
  const { Presentacion } = E('productos/presentacion.entity');
  const { PrecioVenta } = E('productos/precio-venta.entity');
  const { PrecioCosto } = E('productos/precio-costo.entity');
  const { Venta } = E('ventas/venta.entity');
  const { VentaItem } = E('ventas/venta-item.entity');
  const { PedidoOnline } = E('pedidos-online/pedido-online.entity');
  const { Printer } = E('printer.entity');
  const { Totem } = E('pedidos-online/totem.entity');
  const R = (e: any) => ds.getRepository(e);
  const save = (e: any, data: any) => R(e).save(R(e).create(data));

  const admin = await save(Usuario, { nickname: 'admin', password: 'x', activo: true });
  const role = await save(Role, { descripcion: 'ADMIN', activo: true });
  for (const codigo of ['VENTAS_PDV', 'PEDIDOS_ONLINE_VER', 'PEDIDOS_ONLINE_GESTIONAR', 'PEDIDOS_ONLINE_CONFIGURAR']) {
    const permiso = await save(Permission, { codigo, descripcion: codigo, activo: true });
    await save(RolePermission, { role, permission: permiso });
  }
  await save(UsuarioRole, { usuario: admin, role });
  const moneda = await save(Moneda, { denominacion: 'GUARANI', simbolo: 'Gs', principal: true });
  const tipoPrecio = await save(TipoPrecio, { descripcion: 'NORMAL', activo: true });
  const disp1 = await save(Dispositivo, { nombre: 'CAJA1', activo: true });
  const disp2 = await save(Dispositivo, { nombre: 'CAJA2', activo: true });
  const ayer = new Date(Date.now() - 20 * 3600_000);
  const caja1 = await save(Caja, { estado: 'ABIERTO', fechaApertura: ayer, dispositivo: disp1, conteoApertura: await save(Conteo, {}), activo: true });
  const caja2 = await save(Caja, { estado: 'ABIERTO', fechaApertura: new Date(), dispositivo: disp2, conteoApertura: await save(Conteo, {}), activo: true });
  const disp3 = await save(Dispositivo, { nombre: 'CAJA3', activo: true });
  const cajaCerrada = await save(Caja, { estado: 'CERRADO', fechaApertura: ayer, dispositivo: disp3, conteoApertura: await save(Conteo, {}), activo: true });

  const familia = await save(Familia, { nombre: 'GENERAL', activo: true });
  const subfamilia = await save(Subfamilia, { nombre: 'GENERAL', activo: true, familia });
  const producto = await save(Producto, {
    nombre: 'HAMBURGUESA', tipo: 'RETAIL', activo: true, esVendible: true,
    disponibleOnline: true, pausadoOnline: false, iva: 10, subfamilia,
  });
  const presentacion = await save(Presentacion, { nombre: 'UNIDAD', cantidad: 1, principal: true, producto });
  await save(PrecioVenta, { valor: 35000, principal: true, activo: true, moneda, tipoPrecio, presentacion });
  await save(PrecioCosto, { valor: 15000, activo: true, moneda, producto, fuente: 'MANUAL', fecha: new Date() });
  const pausado = await save(Producto, {
    nombre: 'PAUSADO', tipo: 'RETAIL', activo: true, esVendible: true,
    disponibleOnline: true, pausadoOnline: true, iva: 10, subfamilia,
  });

  registerVentasHandlers(ds, () => admin);
  registerPedidosOnlineConfigHandlers(ds, () => admin);
  registerPedidosOnlinePedidosHandlers(ds);
  registerTotemHandlers(ds, () => admin);

  console.log('\n[B] administración de tótems');
  const g = await invokeHandlerWithContext('guardar-totem', {}, { nombre: 'Tótem entrada', dispositivoId: disp1.id, baseUrl: 'https://x.com' });
  ok(g?.success && g.totem.dispositivoId === disp1.id && /tienda\?totem=/.test(g.totem.urlTotem), 'crea tótem con caja y URL', g);
  const t1 = await R(Totem).findOne({ where: { id: g.totem.id } });
  ok(t1.nombre === 'TÓTEM ENTRADA' && t1.token.length >= 30 && t1.tokenLlamador !== t1.token, 'tokens opacos y distintos');
  ok((await invokeHandlerWithContext('guardar-totem', {}, { nombre: 'X' }))?.error === 'falta_caja', 'sin caja → error');
  ok((await invokeHandlerWithContext('guardar-totem', {}, { nombre: 'X', dispositivoId: disp1.id, consumoLocal: false, paraLlevar: false }))?.error === 'falta_consumo', 'sin consumo → error');
  const rot = await invokeHandlerWithContext('rotar-token-totem', {}, t1.id, { cual: 'LLAMADOR' });
  const t1b = await R(Totem).findOne({ where: { id: t1.id } });
  ok(rot?.success && t1b.tokenLlamador !== t1.tokenLlamador && t1b.token === t1.token, 'rotar llamador no cambia el token del tótem');
  const lista = await invokeHandlerWithContext('get-totems', {}, { baseUrl: 'https://x.com' });
  ok(Array.isArray(lista) && lista.length === 1 && !!lista[0].qrTotem, 'get-totems con QR');

  console.log('\n[C] gates de crear-pedido-online TOTEM');
  const LAN = { clientIp: '192.168.1.50' };
  const items = [{ productoId: producto.id, presentacionId: presentacion.id, cantidad: 2 }];
  const base = (extra: any = {}) => ({ tipoPedido: 'TOTEM', totemToken: t1.token, nombreCliente: 'Ana Pérez', consumo: 'LOCAL', items, ...extra });
  const call = (data: any, ctx: any = LAN) => invokeHandlerWithContext('crear-pedido-online', { customerId: null, ...ctx }, data);
  const envejecer = async () => { await ds.query(`UPDATE pedidos_online SET created_at = datetime(created_at, '-60 seconds') WHERE totem_id IS NOT NULL`); _resetLimiteIpTotem(); };

  let r = await call(base());
  ok(r?.error === 'totem_no_disponible', 'permiteTotem apagado (default) → no disponible', r);
  await invokeHandlerWithContext('update-tienda-online-config', {}, { permiteTotem: true });
  const pub = await invokeHandlerWithContext('get-tienda-online-config-public', {});
  ok(pub.permiteTotem === true, 'config pública expone permiteTotem');
  r = await call(base({ totemToken: 'no-existe' }));
  ok(r?.error === 'totem_invalido', 'token inválido', r);
  r = await call(base(), { clientIp: '127.0.0.1' });
  ok(r?.error === 'fuera_de_red_local', 'por el túnel (loopback) → rechazado', r);
  r = await call(base(), { clientIp: '200.1.2.3' });
  ok(r?.error === 'fuera_de_red_local', 'IP pública → rechazado', r);
  r = await call(base({ nombreCliente: '  ' }));
  ok(r?.error === 'falta_nombre', 'sin nombre', r);
  r = await call(base({ consumo: '' }));
  ok(r?.error === 'falta_consumo', 'sin consumo', r);
  r = await call(base({ ruc: 'ABC', razonSocial: 'X' }));
  ok(r?.error === 'ruc_invalido', 'RUC inválido', r);
  r = await call(base({ ruc: '80012345-6' }));
  ok(r?.error === 'falta_razon_social', 'RUC sin razón social', r);
  r = await call(base({ items: [{ productoId: pausado.id, cantidad: 1 }] }));
  ok(String(r?.error || '').startsWith('producto_no_disponible'), 'producto pausado', r);

  console.log('\n[D] happy path: turno, cocina al cobrar, idempotencia');
  const ventasAntes = await R(Venta).count();
  const r1 = await call(base({ ruc: '80012345-6', razonSocial: 'Empresa SA', claveIdempotencia: 'k-1' }));
  ok(r1?.success && r1.turno === 1, 'primer pedido → turno 1', r1);
  const p1 = await R(PedidoOnline).findOne({ where: { id: r1.pedidoId } });
  ok(p1.tipoPedido === 'TOTEM' && p1.canalOrigen === 'TOTEM' && p1.metodoPago === 'EFECTIVO', 'tipo, canal y método');
  ok(p1.nombreCliente === 'T1 · ANA PÉREZ', 'nombre con el turno adelante', p1.nombreCliente);
  ok(p1.estado === 'RECIBIDO' && !p1.ventaId, 'cocina al cobrar: queda RECIBIDO, sin venta');
  ok(p1.ruc === '80012345-6' && p1.razonSocial === 'EMPRESA SA' && p1.consumo === 'LOCAL', 'RUC, razón social y consumo');
  ok(p1.fechaTurno === (() => { const d = caja1.fechaApertura; const z = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; })(), 'día de negocio = apertura de la caja', p1.fechaTurno);
  ok(Number(p1.total) === 70000, 'precio recalculado en el servidor', p1.total);
  ok((await R(Venta).count()) === ventasAntes, 'no se creó ninguna venta');
  const rDup = await call(base({ claveIdempotencia: 'k-1' }));
  ok(rDup?.success && rDup.repetido && rDup.pedidoId === r1.pedidoId, 'misma clave → mismo pedido (sin duplicar)', rDup);
  r = await call(base());
  ok(r?.error === 'totem_ocupado', 'segundo pedido antes de 20 s → totem_ocupado', r);
  await envejecer();
  const r2 = await call(base({ nombreCliente: 'Beto', consumo: 'LLEVAR' }));
  ok(r2?.success && r2.turno === 2, 'siguiente pedido → turno 2', r2);

  console.log('\n[E] cobrar: materializa en la caja del tótem como RETIRO');
  const mat = await materializarPedidoOnlineEnVenta(ds, r1.pedidoId);
  const v1 = await R(Venta).findOne({ where: { id: mat.ventaId }, relations: ['caja', 'delivery', 'mesa'] });
  ok(v1?.caja?.id === caja1.id, 'con 2 cajas abiertas usa la caja abierta del puesto del tótem', v1?.caja?.id);
  ok(!v1?.mesa && v1?.delivery?.modo === 'RETIRO', 'venta sin mesa, en la lista de retiros (RETIRO)', v1?.delivery?.modo);
  ok(v1?.nombreCliente === 'T1 · ANA PÉREZ', 'la venta muestra el turno', v1?.nombreCliente);
  ok((await R(VentaItem).count({ where: { venta: { id: mat.ventaId } } })) === 1, 'ítems copiados a la venta');
  const p1b = await R(PedidoOnline).findOne({ where: { id: r1.pedidoId } });
  ok(p1b.estado === 'EN_PREPARACION', 'pedido pasa a EN_PREPARACION (cocina)');

  console.log('\n[F] llamador');
  const ll = await invokeHandlerWithContext('get-totem-llamador', {}, t1b.tokenLlamador);
  ok(ll?.success && ll.enPreparacion.includes(1) && !ll.enPreparacion.includes(2), 'muestra solo los cobrados (turno 1)', ll);
  ok(JSON.stringify(ll).indexOf('ANA') === -1 && JSON.stringify(ll).indexOf('70000') === -1, 'sin nombres ni montos');
  await R(PedidoOnline).update({ id: r1.pedidoId }, { estado: 'LISTO' });
  const ll2 = await invokeHandlerWithContext('get-totem-llamador', {}, t1b.tokenLlamador);
  ok(ll2.listos.includes(1) && !ll2.enPreparacion.includes(1), 'LISTO pasa a la columna de listos');
  ok((await invokeHandlerWithContext('get-totem-llamador', {}, t1b.token))?.error === 'llamador_invalido', 'el token del tótem no abre el llamador');

  console.log('\n[G] cocinaSinCobrar y caja cerrada');
  const g2 = await invokeHandlerWithContext('guardar-totem', {}, { nombre: 'Tótem 2', dispositivoId: disp2.id, cocinaSinCobrar: true, consumoLocal: false });
  const t2 = await R(Totem).findOne({ where: { id: g2.totem.id } });
  r = await call(base({ totemToken: t2.token, consumo: 'LOCAL' }), { clientIp: '192.168.1.51' });
  ok(r?.error === 'consumo_no_permitido', 'consumo no permitido por el tótem', r);
  const r3 = await call(base({ totemToken: t2.token, consumo: 'LLEVAR' }), { clientIp: '192.168.1.51' });
  ok(r3?.success && !!r3.ventaId && r3.turno === 1, 'cocinaSinCobrar → va a cocina al pedir, turno propio del tótem', r3);
  const v3 = await R(Venta).findOne({ where: { id: r3.ventaId }, relations: ['caja'] });
  ok(v3?.caja?.id === caja2.id, 'en la caja de ese tótem');
  const g3 = await invokeHandlerWithContext('guardar-totem', {}, { nombre: 'Tótem 3', dispositivoId: disp3.id });
  const t3 = await R(Totem).findOne({ where: { id: g3.totem.id } });
  const ctx3 = await invokeHandlerWithContext('get-totem-online-por-token', {}, t3.token);
  ok(ctx3?.success && ctx3.disponible === false && ctx3.motivo === 'totem_sin_caja', 'caja cerrada → fuera de servicio', ctx3);
  r = await call(base({ totemToken: t3.token }), { clientIp: '192.168.1.52' });
  ok(r?.error === 'totem_sin_caja', 'caja cerrada → no toma pedidos', r);
  // Al día siguiente se abre otra caja en el mismo puesto: el tótem vuelve solo.
  await save(Caja, { estado: 'ABIERTO', fechaApertura: new Date(), dispositivo: disp3, conteoApertura: await save(Conteo, {}), activo: true });
  const ctx3b = await invokeHandlerWithContext('get-totem-online-por-token', {}, t3.token);
  ok(ctx3b.disponible === true, 'nueva caja abierta en el puesto → el tótem vuelve a estar disponible', ctx3b);
  await invokeHandlerWithContext('guardar-totem', {}, { id: t1.id, nombre: 'Tótem entrada', dispositivoId: disp1.id, activo: false });
  const ctx1 = await invokeHandlerWithContext('get-totem-online-por-token', {}, t1.token);
  ok(ctx1.disponible === false && ctx1.motivo === 'totem_inactivo', 'tótem apagado → fuera de servicio');

  console.log('\n[H] expiración de pedidos sin cobrar');
  const exp = await expirarPedidosTotem(ds, new Date(Date.now() + 31 * 60_000));
  const p2 = await R(PedidoOnline).findOne({ where: { id: r2.pedidoId } });
  const p1c = await R(PedidoOnline).findOne({ where: { id: r1.pedidoId } });
  ok(exp === 1 && p2.estado === 'CANCELADO', 'el turno 2 sin cobrar se cancela a los 30 min', { exp, estado: p2.estado });
  ok(p1c.estado === 'LISTO', 'el cobrado no se toca');

  console.log('\n[J] ticket del cliente en la impresora del tótem');
  {
    const prn: any = await R(Printer).save(R(Printer).create({ name: 'TOTEM', type: 'EPSON', connectionType: 'NETWORK', address: '127.0.0.1', port: 1, width: 80 } as any));
    await R(Totem).update({ id: t1.id }, { printerId: prn.id } as any);
    const ticketUtils = require('../electron/utils/ticket.utils');
    const original = ticketUtils.printTicketSpec;
    let capturado: any = null;
    ticketUtils.printTicketSpec = async (printer: any, spec: any) => { capturado = { printer, spec }; return { ok: true }; };
    const rt = await imprimirTicketTotem(ds, r1.pedidoId);
    const textos = (capturado?.spec?.lines || []).map((l: any) => l.text || l.key || '').join(' | ');
    ok(rt.ok && capturado?.printer?.id === prn.id, 'el ticket sale en la impresora del tótem', rt);
    ok(/TU TURNO/.test(textos) && /PAGA EN CAJA/.test(textos) && /VALIDO POR 30 MINUTOS/.test(textos), 'el ticket trae turno, «pagá en caja» y la validez', textos);
    ticketUtils.printTicketSpec = original;
    // Impresora apagada (puerto cerrado): no tira excepción, solo devuelve ok=false.
    const rf = await imprimirTicketTotem(ds, r1.pedidoId);
    ok(rf.ok === false, 'un fallo de impresión no rompe nada (ok=false, sin excepción)', rf);
  }

  console.log('\n[I] migración down/up');
  const qr = ds.createQueryRunner();
  await new TotemAutoatencion1795400000000().down(qr);
  const tablas = await qr.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='totems'`);
  ok(tablas.length === 0, 'down elimina la tabla totems');
  const pedidosTrasDown = await qr.query(`SELECT count(*) AS n FROM pedidos_online`);
  ok(Number(pedidosTrasDown[0].n) >= 3, 'down no borra pedidos');
  await new TotemAutoatencion1795400000000().up(qr);
  await new TotemAutoatencion1795400000000().up(qr);
  const tablas2 = await qr.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='totems'`);
  ok(tablas2.length === 1, 'up vuelve a crear (idempotente)');
  await qr.release();

  await ds.destroy();
  console.log(`\n${failed === 0 ? '✅' : '❌'} TOTEM: ${passed} OK, ${failed} fallos.`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
