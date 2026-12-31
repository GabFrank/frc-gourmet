/**
 * E2E get-clientes-paginated: buscador de clientes del PdV y delivery.
 * Pagina en SQL (total + skip/take), busca por nombre, RUC, CI y teléfono (sin espacios ni
 * guiones) y calcula el crédito disponible con la misma regla que el cobro a crédito:
 * límite − saldo − pedidos web a cuenta sin aceptar; null sin crédito o límite 0; nunca negativo.
 *
 * Uso: npm run test:clientes-paginado
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import { DataSource } from 'typeorm';

import { invokeHandler } from '../electron/utils/handler-registry';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerPersonasHandlers } from '../electron/handlers/personas.handler';
import { reservadoWeb, reservadoWebPorClientes, creditoDisponibleCliente } from '../electron/utils/credito-tienda.utils';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}

async function main() {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, 'test-clientes-paginado.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);

  const base = getDataSourceOptions(tmpDir);
  const ds = new DataSource({ ...(base as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  await ds.runMigrations({ transaction: 'each' });
  console.log('[clientes-paginado] Migraciones OK.');

  const E = (p: string) => require(`../src/app/database/entities/${p}`);
  const { Usuario } = E('personas/usuario.entity');
  const { Persona } = E('personas/persona.entity');
  const { Cliente } = E('personas/cliente.entity');
  const { PedidoOnline } = E('pedidos-online/pedido-online.entity');
  const save = (ent: any, data: any) =>
    ds.getRepository(ent).save(ds.getRepository(ent).create(data as any) as any);

  const admin: any = await save(Usuario, { nickname: 'admin', password: 'x', activo: true });
  registerPersonasHandlers(ds, () => admin);

  const cli = async (nombre: string, extra: any = {}, persona: any = {}) =>
    save(Cliente, {
      persona: await save(Persona, { nombre, activo: true, ...persona }),
      saldoActual: 0, activo: true, credito: false, limite_credito: 0, ...extra,
    });

  // 45 clientes de relleno (AAA 00..44) para paginar.
  for (let i = 0; i < 45; i++) await cli(`AAA ${String(i).padStart(2, '0')}`);
  const sosa: any = await cli('CARLOS SOSA', { credito: true, limite_credito: 100000, saldoActual: 189000, ruc: '4444444-1' },
    { documento: '4.444.444', telefono: '0981 123-456' });
  const conCred: any = await cli('ZULMA CREDITO', { credito: true, limite_credito: 600000, saldoActual: 100000 });
  const sinLimite: any = await cli('ZACARIAS SINLIMITE', { credito: true, limite_credito: 0 });
  const inactivo: any = await cli('ZZ INACTIVO', { activo: false, credito: true, limite_credito: 500000 });

  let n = 0;
  const pedido = (clienteId: number, total: number, extra: any = {}) => save(PedidoOnline, {
    numero: `PO-CP-${++n}`, tipoPedido: 'PICKUP', estado: 'RECIBIDO', subtotal: total, total,
    metodoPago: 'CREDITO', clienteId, ...extra,
  });
  await pedido(conCred.id, 50000);
  await pedido(conCred.id, 25000, { estado: 'ACEPTADO' });
  await pedido(conCred.id, 999999, { estado: 'CANCELADO' }); // no reserva
  await pedido(conCred.id, 777777, { metodoPago: 'EFECTIVO' }); // no es a cuenta

  console.log('\n[1] Paginado');
  const p0: any = await invokeHandler('get-clientes-paginated', { page: 0, pageSize: 20 });
  ok(p0.total === 49 && p0.items.length === 20, '1: total 49 y 20 por página', { total: p0.total, n: p0.items.length });
  ok(p0.items[0].persona.nombre === 'AAA 00' && p0.items[19].persona.nombre === 'AAA 19', '1: orden por nombre');
  const p2: any = await invokeHandler('get-clientes-paginated', { page: 2, pageSize: 20 });
  ok(p2.items.length === 9 && p2.items[0].persona.nombre === 'AAA 40', '1: última página con el resto', p2.items.map((x: any) => x.persona.nombre));
  const big: any = await invokeHandler('get-clientes-paginated', { pageSize: 5000 });
  ok(big.items.length === 49 && big.total === 49, '1: pageSize se topea (100)');
  const big2: any = await invokeHandler('get-clientes-paginated', { pageSize: 500 });
  ok(big2.items.length <= 100, '1: nunca más de 100 por página');
  const act: any = await invokeHandler('get-clientes-paginated', { activo: true, pageSize: 100 });
  ok(act.total === 48 && !act.items.some((x: any) => x.id === inactivo.id), '1: activo=true excluye inactivos');

  console.log('\n[2] Búsqueda');
  const bn: any = await invokeHandler('get-clientes-paginated', { termino: 'sosa' });
  ok(bn.total === 1 && bn.items[0].id === sosa.id, '2: por nombre (sin mayúsculas)');
  const br: any = await invokeHandler('get-clientes-paginated', { termino: '4444444-1' });
  ok(br.total === 1 && br.items[0].id === sosa.id, '2: por RUC');
  const bt: any = await invokeHandler('get-clientes-paginated', { termino: '0981123456' });
  ok(bt.total === 1 && bt.items[0].id === sosa.id, '2: por teléfono sin espacios ni guiones');
  const bt2: any = await invokeHandler('get-clientes-paginated', { termino: '123-456' });
  ok(bt2.total === 1 && bt2.items[0].id === sosa.id, '2: por parte del teléfono con guion');
  const bd: any = await invokeHandler('get-clientes-paginated', { termino: '4.444.444' });
  ok(bd.total === 1, '2: por CI con puntos');
  const bnada: any = await invokeHandler('get-clientes-paginated', { termino: 'NOEXISTE' });
  ok(bnada.total === 0 && bnada.items.length === 0, '2: sin resultados');
  const bid: any = await invokeHandler('get-clientes-paginated', { id: conCred.id, pageSize: 1 });
  ok(bid.total === 1 && bid.items[0].id === conCred.id, '2: por id');
  const sc: any = await invokeHandler('get-clientes-paginated', { soloCredito: true, activo: true });
  ok(sc.total === 3, '2: soloCredito', sc.total);

  console.log('\n[3] Crédito disponible');
  const get = async (id: number) => ((await invokeHandler('get-clientes-paginated', { id })) as any).items[0];
  ok((await get(conCred.id)).creditoDisponible === 600000 - 100000 - 75000, '3: límite − saldo − reservado web (RECIBIDO + ACEPTADO)');
  ok((await get(sosa.id)).creditoDisponible === 0, '3: pasado del límite → 0, nunca negativo');
  ok((await get(sinLimite.id)).creditoDisponible === null, '3: límite 0 → sin crédito (null)');
  ok((await get(inactivo.id)).creditoDisponible === null, '3: inactivo → sin crédito (null)');
  const sinCred = p0.items[0];
  ok(sinCred.creditoDisponible === null, '3: sin crédito → null');
  ok(creditoDisponibleCliente(null) === null && creditoDisponibleCliente({ credito: true, limite_credito: '1000', saldoActual: '250.5' }) === 749.5,
    '3: helper con decimales en texto');

  console.log('\n[4] Reservado web agrupado = reservadoWeb por cliente');
  const mapa = await reservadoWebPorClientes(ds.manager, [conCred.id, sosa.id]);
  ok(mapa.get(conCred.id) === await reservadoWeb(ds.manager, conCred.id), '4: coincide con reservadoWeb', [...mapa.entries()]);
  ok(!mapa.has(sosa.id) && (await reservadoWeb(ds.manager, sosa.id)) === 0, '4: sin pedidos → no aparece (0)');
  ok((await reservadoWebPorClientes(ds.manager, [])).size === 0, '4: lista vacía no consulta');

  await ds.destroy();
  console.log(`\n[clientes-paginado] ${passed} ok, ${failed} fallas`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
