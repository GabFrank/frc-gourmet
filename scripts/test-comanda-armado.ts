/**
 * Comanda completa en cocina — piezas en memoria.
 *
 * BUG QUE CUBRE: la comanda se imprimía con un retardo fijo de 2,5 s después de
 * crear el ítem; si los adicionales/observaciones (que el PdV guarda después)
 * tardaban más, el ítem salía incompleto y quedaba `impreso=true`. Además dos
 * trabajos a la misma térmica podían superponerse y cortar el papel.
 *
 * Acá se prueba:
 * - el registro de ítems «en armado» (aviso de listo, respaldo, aviso tardío);
 * - la serialización por venta (`enSerie`);
 * - la cola por impresora (`enColaDeImpresora`): orden, sin solapamiento, y un
 *   trabajo que falla no frena al siguiente; las colas se limpian solas.
 *
 * Uso: npm run test:comanda-armado
 */
import 'reflect-metadata';
import './_electron-mock';
import {
  registrarItemEnArmado, liberarItemsEnArmado, estaEnArmado, _resetItemsEnArmado,
  enSerie, cadenasActivas, RESPALDO_ARMADO_MS,
} from '../electron/utils/comanda-armado.utils';
import { huboCambioParaCocina } from '../src/app/shared/utils/cambio-cocina.util';
import { enColaDeImpresora, colasImpresoraActivas } from '../electron/utils/ticket.utils';
import * as path from 'path';
import * as fs from 'fs';
import { DataSource } from 'typeorm';
import { getDataSourceOptions } from '../src/app/database/database.config';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}
const esperar = (ms: number) => new Promise(r => setTimeout(r, ms));

async function main() {
  console.log('\n[armado] registro de ítems en armado');
  {
    _resetItemsEnArmado();
    let vencio = 0;
    registrarItemEnArmado(1, () => vencio++, 80);
    ok(estaEnArmado(1), 'recién creado, el ítem está en armado (no se imprime)');
    const r = liberarItemsEnArmado([1]);
    ok(!estaEnArmado(1), 'con el aviso de listo sale del registro');
    ok(r.tardios.length === 0, 'aviso a tiempo: no es tardío');
    await esperar(120);
    ok(vencio === 0, 'liberado a tiempo, el respaldo no se dispara');
  }
  {
    _resetItemsEnArmado();
    let vencio = 0;
    registrarItemEnArmado(2, () => vencio++, 50);
    await esperar(100);
    ok(vencio === 1, 'sin aviso, el respaldo imprime una sola vez');
    ok(!estaEnArmado(2), 'vencido el respaldo, ya no está en armado');
    const r = liberarItemsEnArmado([2]);
    ok(r.tardios.length === 1 && r.tardios[0] === 2, 'aviso que llega después del respaldo → tardío (se reimprime MODIFICADO)');
    ok(liberarItemsEnArmado([2]).tardios.length === 0, 'el tardío se informa una sola vez');
  }
  {
    _resetItemsEnArmado();
    let vencio = 0;
    registrarItemEnArmado(3, () => vencio++, 60);
    registrarItemEnArmado(4, () => vencio++, 60);
    liberarItemsEnArmado([3]);
    ok(!estaEnArmado(3) && estaEnArmado(4), 'dos ítems: liberar el primero no libera el segundo (no lo arrastra)');
    await esperar(100);
    ok(vencio === 1, 'solo el que quedó sin aviso sale por el respaldo');
    ok(liberarItemsEnArmado([999]).tardios.length === 0, 'id desconocido: no rompe ni es tardío');
    _resetItemsEnArmado();
  }

  console.log('\n[armado] una venta a la vez (enSerie)');
  {
    const log: string[] = [];
    const t = (n: string, ms: number) => enSerie('venta-1', async () => {
      log.push(`in-${n}`); await esperar(ms); log.push(`out-${n}`); return n;
    });
    const otra = enSerie('venta-2', async () => { log.push('in-otra'); await esperar(5); log.push('out-otra'); });
    const [a, b] = await Promise.all([t('a', 40), t('b', 5), otra]);
    const ia = log.indexOf('in-b'), oa = log.indexOf('out-a');
    ok(a === 'a' && b === 'b', 'cada trabajo devuelve su resultado');
    ok(oa < ia, 'la misma venta no se imprime en paralelo', log);
    ok(log.indexOf('out-otra') < oa, 'otra venta no espera a la primera', log);
    const falla = enSerie('venta-3', async () => { throw new Error('x'); });
    const sigue = enSerie('venta-3', async () => 'ok');
    let fallo = false; try { await falla; } catch { fallo = true; }
    ok(fallo && (await sigue) === 'ok', 'un trabajo que falla no frena al siguiente de la misma venta');
    await esperar(5);
    ok(cadenasActivas() === 0, 'las cadenas por venta se limpian (sin fuga de memoria)');
  }

  console.log('\n[armado] cola por impresora');
  {
    const log: string[] = [];
    const p1 = { id: 10 }, p2 = { id: 11 };
    let activos = 0, maxActivos = 0;
    const trabajo = (n: string, ms: number, falla = false) => async () => {
      activos++; maxActivos = Math.max(maxActivos, activos);
      log.push(`in-${n}`); await esperar(ms); log.push(`out-${n}`); activos--;
      if (falla) throw new Error('papel');
      return n;
    };
    const j1 = enColaDeImpresora(p1, trabajo('1', 30, true));
    const j2 = enColaDeImpresora(p1, trabajo('2', 5));
    const j3 = enColaDeImpresora({ id: 10 }, trabajo('3', 5));
    let fallo1 = false; try { await j1; } catch { fallo1 = true; }
    const r = await Promise.all([j2, j3]);
    ok(fallo1, 'el trabajo que falla devuelve su error');
    ok(r[0] === '2' && r[1] === '3', 'los siguientes de la misma impresora salen igual');
    ok(log.join(',') === 'in-1,out-1,in-2,out-2,in-3,out-3', 'misma impresora: en orden y sin solaparse', log);
    ok(maxActivos === 1, 'nunca dos trabajos a la vez en la misma térmica', { maxActivos });

    const log2: string[] = [];
    const a = enColaDeImpresora(p1, async () => { log2.push('in-a'); await esperar(40); log2.push('out-a'); });
    const b = enColaDeImpresora(p2, async () => { log2.push('in-b'); await esperar(5); log2.push('out-b'); });
    await Promise.all([a, b]);
    ok(log2.indexOf('out-b') < log2.indexOf('out-a'), 'otra impresora no espera a la primera', log2);
    await esperar(5);
    ok(colasImpresoraActivas() === 0, 'las colas por impresora se limpian (sin fuga de memoria)');

    const sinId = enColaDeImpresora({ connectionType: 'network', address: '10.0.0.5', port: 9100 }, async () => 'x');
    ok((await sinId) === 'x', 'impresora sin id: la clave sale de la dirección');
  }

  console.log('\n[armado] respaldo de 15 s');
  {
    _resetItemsEnArmado();
    ok(RESPALDO_ARMADO_MS === 15_000, 'el respaldo es de 15 s', RESPALDO_ARMADO_MS);
    const real = global.setTimeout;
    let demora: number | undefined;
    (global as any).setTimeout = (fn: any, ms: number, ...a: any[]) => { demora = ms; return real(fn, ms, ...a); };
    try { registrarItemEnArmado(50, () => undefined); } finally { (global as any).setTimeout = real; }
    ok(demora === 15_000, 'sin indicar tiempo, el ítem espera 15 s antes de salir por el respaldo', demora);
    ok(estaEnArmado(50), 'mientras tanto sigue en armado');
    _resetItemsEnArmado();
  }

  console.log('\n[armado] sin comandaDiferida (tótem y pedidos online)');
  {
    // Solo el PdV y la app de mozos crean ítems «en armado». El tótem y los
    // pedidos online arman el ítem completo de una: no deben mandar la marca.
    const raiz = path.resolve(__dirname, '..');
    const buscar = (dir: string): string[] => {
      const abs = path.join(raiz, dir);
      if (!fs.existsSync(abs)) return [];
      return fs.readdirSync(abs, { withFileTypes: true }).flatMap(d => {
        const rel = path.join(dir, d.name);
        if (d.isDirectory()) return d.name === 'node_modules' ? [] : buscar(rel);
        return /\.ts$/.test(d.name) && fs.readFileSync(path.join(raiz, rel), 'utf8').includes('comandaDiferida') ? [rel] : [];
      });
    };
    const conMarca = [...buscar('electron'), ...buscar('projects/storefront/src')]
      .filter(f => !/comanda-armado\.utils\.ts$|ventas\.handler\.ts$/.test(f));
    ok(conMarca.length === 0, 'ningún camino del servidor ni de la tienda/tótem crea ítems en armado', conMarca);
  }

  console.log('\n[armado] editar sin cambios para cocina no imprime');
  {
    const base = { cantidad: 2, observacionIds: [3, 1], observacionLibre: 'SIN SAL' };
    ok(!huboCambioParaCocina(base, { cantidad: '2', observacionIds: ['1', '3'], observacionLibre: ' SIN SAL ' }),
      'misma cantidad y mismas observaciones (en otro orden): no se reimprime');
    ok(huboCambioParaCocina(base, { ...base, cantidad: 3 }), 'cambia la cantidad: sale MODIFICADO');
    ok(huboCambioParaCocina(base, { ...base, observacionIds: [1] }), 'se saca una observación: sale MODIFICADO');
    ok(huboCambioParaCocina(base, { ...base, observacionLibre: 'BIEN COCIDO' }), 'cambia la nota libre: sale MODIFICADO');
    ok(!huboCambioParaCocina({ cantidad: 1 }, { cantidad: 1, observacionIds: [], observacionLibre: null }),
      'sin observaciones antes ni después: no se reimprime');
  }

  await pruebaConBase();

  console.log(`\n${failed === 0 ? '✅' : '❌'} comanda-armado: ${passed} pasaron, ${failed} fallaron\n`);
  process.exit(failed === 0 ? 0 : 1);
}

/**
 * Con base real: una mesa con dos ítems, el segundo todavía en armado. La
 * comanda sale con el primero solo; el segundo sale completo (con su
 * observación) recién con el aviso de listo; editarlo después reimprime solo
 * ese ítem marcado MODIFICADO.
 */
async function pruebaConBase() {
  console.log('\n[armado] comanda con base de datos');
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, 'test-comanda-armado.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const ds = new DataSource({ ...(getDataSourceOptions(tmpDir) as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  await ds.runMigrations({ transaction: 'each' });

  const E = (p: string) => require(`../src/app/database/entities/${p}`);
  const { Printer } = E('printer.entity');
  const { Producto } = E('productos/producto.entity');
  const { Sector } = E('ventas/sector.entity');
  const { ProductoSector } = E('productos/producto-sector.entity');
  const { SectorImpresora } = E('ventas/sector-impresora.entity');
  const { PdvMesa } = E('ventas/pdv-mesa.entity');
  const { PdvConfig } = E('ventas/pdv-config.entity');
  const { Venta } = E('ventas/venta.entity');
  const { VentaItem } = E('ventas/venta-item.entity');
  const { VentaItemObservacion } = E('ventas/venta-item-observacion.entity');
  const { Observacion } = E('productos/observacion.entity');
  const save = (ent: any, data: any) => ds.getRepository(ent).save(ds.getRepository(ent).create(data as any) as any) as any;

  await save(PdvConfig, { cantidad_mesas: 5, activo: true, autoImprimirComanda: true });
  const printer = await save(Printer, { name: 'COCINA', type: 'EPSON', connectionType: 'network', address: '127.0.0.1', port: 9197, width: 48 });
  const cocina = await save(Sector, { nombre: 'COCINA', activo: true });
  await save(SectorImpresora, { sector: { id: cocina.id }, printer: { id: printer.id }, rol: 'COMANDA', activo: true });
  const milanesa = await save(Producto, { nombre: 'MILANESA', tipo: 'RETAIL', activo: true, requiereComanda: true });
  const pizza = await save(Producto, { nombre: 'PIZZA', tipo: 'RETAIL', activo: true, requiereComanda: true });
  for (const p of [milanesa, pizza]) await save(ProductoSector, { producto: { id: p.id }, sector: { id: cocina.id }, activo: true, prioridad: 1 });
  const mesa = await save(PdvMesa, { numero: 9, estado: 'OCUPADO', activo: true, reservado: false });
  const venta = await save(Venta, { estado: 'ABIERTA', mesa: { id: mesa.id } });
  const item = (prod: any) => save(VentaItem, {
    venta: { id: venta.id }, producto: { id: prod.id }, cantidad: 1, precioVentaUnitario: 10000,
    precioAdicionales: 0, descuentoUnitario: 0, precioCostoUnitario: 0, montoCubierto: 0, estado: 'ACTIVO',
  });

  // La térmica: se captura el texto de cada ticket de cocina.
  const tickets: string[] = [];
  const tu = require('../electron/utils/ticket.utils');
  const original = tu.printTicketSpec;
  tu.printTicketSpec = async (_p: any, spec: any) => {
    tickets.push((spec.lines || []).map((l: any) => l.text ?? l.left ?? '').join('\n'));
    return { ok: true };
  };
  const { printComandaInternal } = require('../electron/handlers/documentos-tickets.handler');
  const { comandaItemsListos, reimprimirComandaItemModificado } = require('../electron/handlers/ventas.handler');
  try {
    _resetItemsEnArmado();
    const mila = await item(milanesa);
    const piz = await item(pizza);
    registrarItemEnArmado(piz.id, () => undefined, 60_000);

    await printComandaInternal(ds, venta.id, { soloItemsNoImpresos: true });
    ok(tickets.length === 1 && /MILANESA/.test(tickets[0]) && !/PIZZA/.test(tickets[0]),
      'la comanda del primer ítem NO arrastra al segundo que está en armado', tickets);

    // El PdV guarda la observación del segundo (tarde) y recién después avisa.
    const sinCebolla = await save(Observacion, { descripcion: 'SIN CEBOLLA', activo: true });
    await save(VentaItemObservacion, { ventaItem: { id: piz.id }, observacion: { id: sinCebolla.id } });
    tickets.length = 0;
    const r = await comandaItemsListos(ds, venta.id, [piz.id]);
    // El aviso dispara la impresión con retardo 0 (setTimeout): esperar el tick.
    for (let i = 0; i < 40 && tickets.length === 0; i++) await esperar(25);
    ok(r.tardios.length === 0, 'aviso a tiempo');
    ok(tickets.length === 1 && /PIZZA/.test(tickets[0]) && /SIN CEBOLLA/.test(tickets[0]) && !/MILANESA/.test(tickets[0]),
      'con el aviso de listo, la pizza sale completa (con su observación) y sin repetir la milanesa', tickets);

    tickets.length = 0;
    const m = await reimprimirComandaItemModificado(ds, venta.id, [piz.id]);
    ok(m.reimpresos === 1 && tickets.length === 1 && /MODIFICADO/.test(tickets[0]) && /PIZZA/.test(tickets[0]) && !/MILANESA/.test(tickets[0]),
      'editar un ítem ya lanzado reimprime solo ese ítem, marcado MODIFICADO', { m, tickets });

    const nuevo = await item(milanesa);
    tickets.length = 0;
    const m2 = await reimprimirComandaItemModificado(ds, venta.id, [nuevo.id]);
    ok(m2.reimpresos === 0 && tickets.length === 0, 'un ítem que todavía no salió no se reimprime como MODIFICADO', { m2, tickets });

    // Aviso tardío: el respaldo ya imprimió, y después llega el aviso con un adicional nuevo.
    const tarde = await item(pizza);
    let resp = 0;
    registrarItemEnArmado(tarde.id, () => { resp++; printComandaInternal(ds, venta.id, { soloItemsNoImpresos: true }); }, 30);
    await esperar(150);
    ok(resp === 1, 'sin aviso, el respaldo imprime');
    const bienCocida = await save(Observacion, { descripcion: 'BIEN COCIDA', activo: true });
    await save(VentaItemObservacion, { ventaItem: { id: tarde.id }, observacion: { id: bienCocida.id } });
    tickets.length = 0;
    const rt = await comandaItemsListos(ds, venta.id, [tarde.id]);
    for (let i = 0; i < 40 && !tickets.some(t => /MODIFICADO/.test(t)); i++) await esperar(25);
    ok(rt.tardios.includes(tarde.id) && tickets.some(t => /MODIFICADO/.test(t) && /BIEN COCIDA/.test(t)),
      'aviso tardío: el ítem sale de nuevo, MODIFICADO y con lo que faltaba', { rt, tickets });
    // Sin comandaDiferida (tótem, pedidos online): el ítem sale en la primera comanda.
    const directo = await item(milanesa);
    tickets.length = 0;
    await printComandaInternal(ds, venta.id, { soloItemsNoImpresos: true });
    ok(!estaEnArmado(directo.id) && tickets.length === 1 && /MILANESA/.test(tickets[0]),
      'un ítem creado sin la marca sale de una, sin esperar aviso', tickets);

    // El hook de alta y el worker de reintentos a la vez: una sola comanda.
    const doble = await item(pizza);
    tickets.length = 0;
    await Promise.all([
      printComandaInternal(ds, venta.id, { soloItemsNoImpresos: true }),
      printComandaInternal(ds, venta.id, { soloItemsNoImpresos: true }),
    ]);
    const conDoble = tickets.filter(t => /PIZZA/.test(t));
    ok(conDoble.length === 1, 'hook y worker a la vez no duplican la comanda', { doble: doble.id, tickets });
  } finally {
    tu.printTicketSpec = original;
    _resetItemsEnArmado();
    await ds.destroy();
  }
}

main().catch(e => { console.error(e); process.exit(1); });
