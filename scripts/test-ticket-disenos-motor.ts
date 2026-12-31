/**
 * Motor del diseñador de tickets (PLAN-disenador-tickets §8.2), sin base ni
 * impresora: bloques, condiciones, anchos, CP437, validación y los respaldos a
 * fábrica de `aplicarDiseno` (JSON roto, imagen que falla o no responde,
 * impresora de solo texto), más la resolución impresora → tipo → fábrica.
 *
 * Uso: npm run test:ticket-disenos-motor
 */
import 'reflect-metadata';
import './_electron-mock';
import {
  renderDiseno, renderBloque, repartirAnchos, interpolar, cumpleCondicion, envolver, ContextoTicket,
} from '../electron/utils/ticket-disenos/render-escpos';
import { MarcasSecciones } from '../electron/utils/ticket-disenos/secciones';
import {
  aplicarDiseno, elegirDiseno, invalidarCacheDisenos, __setRenderPngForTests, estadisticasAplicar, TIMEOUT_IMAGEN_MS,
} from '../electron/utils/ticket-disenos/aplicar';
import { lineasAHtml, libreAHtml, flujoAHtml, esc } from '../electron/utils/ticket-disenos/render-html';
import { muestraDeEjemplo } from '../electron/utils/ticket-disenos/muestras';
import { CATALOGO } from '../electron/utils/ticket-disenos/catalogo';
import { validarDiseno, disenoBase, TIPOS_DOCUMENTO_TICKET } from '../src/app/database/entities/sistema/ticket-diseno.model';
import { ticketText, ticketKv, renderTicketToPlainText, TicketLine } from '../electron/utils/ticket.utils';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}
const plano = (lines: TicketLine[], w: number) => renderTicketToPlainText({ printerWidth: w, lines, cutAtEnd: false });

/** DataSource falso: solo `getRepository('TicketDiseno').find`. */
function dsCon(filas: any[]): any {
  return { getRepository: () => ({ find: async () => filas }) };
}

const ctx: ContextoTicket = {
  vars: { venta: { id: 77, total: 150000, cliente: 'ÁNGEL PÉREZ', esDelivery: true }, sector: 'COCINA', vacia: '' },
  listas: { items: [
    { cantidad: 2, nombre: 'PIZZA GRANDE', total: 120000, adicionales: ['EXTRA QUESO', 'BORDE'] },
    { cantidad: 1, nombre: 'GASEOSA', total: 30000, adicionales: [] },
  ] },
};

async function main() {
  console.log('\n[motor] bloques');
  const fab: TicketLine[] = [ticketText('ENCABEZADO'), ticketKv('TOTAL', '150.000', true)];
  const secciones = { encabezado: [fab[0]], totales: [fab[1]] };
  const l1 = renderDiseno({ version: 1, bloques: [
    { id: 'a', tipo: 'seccion', seccion: 'encabezado' },
    { id: 'b', tipo: 'texto', texto: 'VENTA {{venta.id}} - {{venta.total|monto}}', align: 'C', bold: true },
    { id: 'c', tipo: 'variable', etiqueta: 'CLIENTE', variable: 'venta.cliente' },
    { id: 'd', tipo: 'texto', texto: 'SOLO DELIVERY', condicion: { variable: 'venta.esDelivery', op: 'novacio' } },
    { id: 'e', tipo: 'texto', texto: 'NO SALE', condicion: { variable: 'vacia', op: 'novacio' } },
    { id: 'f', tipo: 'texto', texto: 'X{{no.existe}}X' },
    { id: 'g', tipo: 'seccion', seccion: 'totales' },
    { id: 'h', tipo: 'seccion', seccion: 'no-existe' },
  ] } as any, ctx, secciones, 32);
  const t1 = plano(l1, 32);
  ok(l1[0] === fab[0] && l1.includes(fab[1]), 'la sección devuelve los mismos objetos de fábrica');
  ok(t1.includes('VENTA 77 - 150.000'), 'interpola variables con formato monto', t1);
  ok(t1.includes('ANGEL P'), 'sanea a CP437 (Á → A, É se conserva)', t1);
  ok(t1.includes('SOLO DELIVERY') && !t1.includes('NO SALE'), 'condiciones novacio');
  ok(t1.includes('XX'), 'variable inexistente imprime vacío');
  ok(cumpleCondicion({ variable: 'sector', op: '=', valor: 'COCINA' }, (k) => (ctx.vars as any)[k]), 'condición =');
  ok(!cumpleCondicion({ variable: 'sector', op: '!=', valor: 'COCINA' }, (k) => (ctx.vars as any)[k]), 'condición !=');
  ok(interpolar('{{ a | cantidad }}', () => 1.5) === '1,5', 'formato cantidad');

  console.log('\n[motor] lista y anchos');
  for (const w of [32, 48]) {
    const anchos = repartirAnchos([15, 60, 25], w);
    ok(anchos.reduce((a, b) => a + b, 0) === w, `columnas suman ${w}`, anchos);
    const ls = renderBloque({ id: 'l', tipo: 'lista', lista: 'items', encabezado: true,
      columnas: [{ campo: 'cantidad', ancho: 15, titulo: 'Cant' }, { campo: 'nombre', ancho: 60, titulo: 'Producto' }, { campo: 'total', ancho: 25, align: 'R', formato: 'monto', titulo: 'Total' }],
      sublineas: [{ campo: 'adicionales', prefijo: '  + ' }] } as any, ctx, {}, w);
    const t = plano(ls, w).split('\n');
    ok(t.every((x) => x.length <= w), `ninguna línea pasa de ${w} columnas`, t);
    ok(t.some((x) => x.includes('PIZZA') && x.trimEnd().endsWith('120.000')), `fila con total alineado a la derecha (${w})`, t);
    ok(t.filter((x) => x.includes('+ ')).length === 2, `sublíneas de adicionales (${w})`, t);
  }
  ok(envolver('UNA PALABRA LARGUISIMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 10).every((x) => x.length <= 10), 'envolver corta palabras largas');
  const grande = renderBloque({ id: 'g', tipo: 'texto', texto: 'X'.repeat(30), size: 'big' } as any, ctx, {}, 32);
  ok(grande.length === 2, 'texto grande envuelve a la mitad del ancho', grande.length);

  console.log('\n[motor] secciones');
  const lines: TicketLine[] = [];
  const m = new MarcasSecciones();
  m.marcar('a', lines); lines.push(ticketText('1'), ticketText('2'));
  m.marcar('b', lines);
  m.marcar('c', lines); lines.push(ticketText('3'));
  const cs = m.cortar(lines);
  ok(cs.a.length === 2 && cs.b.length === 0 && cs.c.length === 1, 'cortar respeta tramos, incluso vacíos');
  ok([...cs.a, ...cs.b, ...cs.c].every((l, i) => l === lines[i]), 'concatenar los tramos da el array de fábrica');

  console.log('\n[motor] validación y catálogo');
  ok(TIPOS_DOCUMENTO_TICKET.every((t) => !!CATALOGO[t]), 'los 13 tipos tienen catálogo');
  for (const t of TIPOS_DOCUMENTO_TICKET) {
    const errs = validarDiseno(disenoBase(CATALOGO[t]), CATALOGO[t], 'ESCPOS', 'FLUJO');
    if (errs.length) ok(false, `diseño base de ${t} válido`, errs);
  }
  ok(true, 'los diseños base de los 13 tipos validan');
  const sinLeyenda = disenoBase(CATALOGO.PAGARE_CPC);
  sinLeyenda.bloques = sinLeyenda.bloques.filter((b: any) => b.seccion !== 'leyenda');
  ok(validarDiseno(sinLeyenda, CATALOGO.PAGARE_CPC, 'ESCPOS', 'FLUJO').some((e) => /Leyenda/.test(e)), 'pagaré sin leyenda: rechazado');
  const condicionada = disenoBase(CATALOGO.VALE);
  (condicionada.bloques.find((b: any) => b.seccion === 'firma') as any).condicion = { variable: 'x', op: 'novacio' };
  ok(validarDiseno(condicionada, CATALOGO.VALE, 'ESCPOS', 'FLUJO').some((e) => /Firma/.test(e)), 'vale con firma condicionada: rechazado');
  ok(validarDiseno(disenoBase(CATALOGO.VENTA), CATALOGO.VENTA, 'ESCPOS', 'LIBRE').some((e) => /lienzo libre/.test(e)), 'lienzo libre en ESC/POS: rechazado');
  ok(validarDiseno({ version: 1, bloques: [...disenoBase(CATALOGO.RETIRO_CAJA).bloques, { id: 'i', tipo: 'imagen', origen: 'base64', base64: 'data:text/html;base64,PHNjcmlwdD4=' }] } as any,
    CATALOGO.RETIRO_CAJA, 'IMAGEN', 'FLUJO').some((e) => /PNG o JPG/.test(e)), 'imagen que no es png/jpg: rechazada');

  console.log('\n[motor] HTML seguro');
  const h = lineasAHtml([ticketText('<img src=x onerror=alert(1)>')], 32);
  ok(!h.includes('<img src=x') && h.includes('&lt;img'), 'el texto se escapa', h.slice(-200));
  ok(/Content-Security-Policy" content="default-src 'none'; img-src data:/.test(h), 'CSP sin red, solo imágenes data:');
  const hl = libreAHtml({ version: 1, bloques: [{ id: 'i', tipo: 'imagen', origen: 'base64', base64: 'https://evil/x.png', pos: { x: 0, y: 0, w: 100 } }] } as any, ctx, {}, 32);
  ok(!hl.includes('evil'), 'una imagen que no es data: no entra al HTML');
  ok(esc(`"'&`) === '&quot;&#39;&amp;', 'esc');

  console.log('\n[motor] aplicarDiseno: resolución y respaldos');
  const base = { tipoDocumento: 'VENTA', modo: 'ESCPOS', layout: 'FLUJO', activo: true };
  const defMarca = (txt: string) => JSON.stringify({ version: 1, bloques: [{ id: 'a', tipo: 'texto', texto: txt }] });
  const disenos = [
    { id: 1, ...base, impresoraId: null, definicion: defMarca('GLOBAL') },
    { id: 2, ...base, impresoraId: 9, definicion: defMarca('IMPRESORA 9') },
  ];
  const dsA = dsCon(disenos);
  const sacar = async (ds: any, printer: any, fabrica = fab) => { invalidarCacheDisenos(); return aplicarDiseno(ds, 'VENTA', printer, 32, ctx, secciones, fabrica); };
  ok(plano(await sacar(dsA, { id: 9 }), 32).includes('IMPRESORA 9'), 'excepción por impresora gana');
  ok(plano(await sacar(dsA, { id: 3 }), 32).includes('GLOBAL'), 'otra impresora usa el diseño del tipo');
  ok((await sacar(dsCon([]), { id: 3 })) === fab, 'sin diseño: devuelve el MISMO array de fábrica');
  ok(elegirDiseno([], 'COMANDA', 1) === null, 'elegirDiseno sin diseños = fábrica');
  ok((await sacar(dsCon([{ id: 5, ...base, impresoraId: null, definicion: '{roto' }]), {})) === fab, 'JSON roto: fábrica');
  const dsTablaFalta: any = { getRepository: () => ({ find: async () => { throw new Error('no such table'); } }) };
  ok((await sacar(dsTablaFalta, {})) === fab, 'tabla inexistente (base sin migrar): fábrica');

  const img = [{ id: 6, ...base, modo: 'IMAGEN', impresoraId: null, definicion: defMarca('IMG') }];
  const { PNG } = require('pngjs');
  const png = new PNG({ width: 8, height: 8 }); const pngBuf = PNG.sync.write(png);
  __setRenderPngForTests(async () => pngBuf);
  const r1 = await sacar(dsCon(img), { id: 1, connectionType: 'network' });
  ok(r1.length === 1 && r1[0].type === 'imageBuffer', 'modo imagen: una línea imageBuffer');
  const r2 = await sacar(dsCon(img), { id: 1, connectionType: 'usb', address: 'ticket-caja' });
  ok(plano(r2, 32).includes('IMG') && r2[0].type !== 'imageBuffer', 'impresora de solo texto: el diseño sale por ESC/POS');
  __setRenderPngForTests(async () => { throw new Error('render roto'); });
  const antes = estadisticasAplicar.fallbacks;
  ok((await sacar(dsCon(img), { id: 1 })) === fab && estadisticasAplicar.fallbacks === antes + 1, 'render que falla: fábrica');
  __setRenderPngForTests(async () => Buffer.from('no es png'));
  ok((await sacar(dsCon(img), { id: 1 })) === fab, 'PNG inválido: fábrica');
  __setRenderPngForTests(() => new Promise(() => { /* nunca responde */ }));
  const t0 = Date.now();
  ok((await sacar(dsCon(img), { id: 1 })) === fab, `render que no responde: fábrica a los ${TIMEOUT_IMAGEN_MS} ms`);
  ok(Date.now() - t0 < TIMEOUT_IMAGEN_MS + 2000, 'el timeout corta a tiempo', Date.now() - t0);
  __setRenderPngForTests(null);

  console.log('\n[motor] caché con TTL');
  let consultas = 0;
  const dsCuenta: any = { getRepository: () => ({ find: async () => { consultas++; return disenos; } }) };
  invalidarCacheDisenos();
  await aplicarDiseno(dsCuenta, 'VENTA', {}, 32, ctx, secciones, fab);
  await aplicarDiseno(dsCuenta, 'VENTA', {}, 32, ctx, secciones, fab);
  ok(consultas === 1, 'dentro de los 30 s no vuelve a consultar', consultas);
  const realNow = Date.now;
  Date.now = () => realNow() + 31_000;
  await aplicarDiseno(dsCuenta, 'VENTA', {}, 32, ctx, secciones, fab);
  Date.now = realNow;
  ok(consultas === 2, 'pasados 30 s vuelve a leer (vale un UPDATE directo o de otra PC)', consultas);

  console.log('\n[motor] letra propia (modo imagen)');
  {
    const catV = (CATALOGO as any)['VENTA'];
    const base = disenoBase(catV);
    const conLetra = (extra: any) => ({ ...base, bloques: [...base.bloques, { id: 'L', tipo: 'texto', texto: 'GRACIAS {{venta.cliente}}', ...extra }] });
    ok(validarDiseno(conLetra({ fuente: 'georgia', tamanoPx: 36, cursiva: true }) as any, catV, 'IMAGEN', 'FLUJO').length === 0, 'fuente, tamaño y cursiva válidos se aceptan');
    ok(validarDiseno(conLetra({ fuente: 'comic;}body{x' }) as any, catV, 'IMAGEN', 'FLUJO').some((e) => /fuente/.test(e)), 'fuente fuera de la lista se rechaza');
    for (const t of [9, 73, 20.5, '30', NaN]) {
      ok(validarDiseno(conLetra({ tamanoPx: t }) as any, catV, 'IMAGEN', 'FLUJO').some((e) => /entero entre 10 y 72/.test(e)), `tamaño ${String(t)} se rechaza`);
    }
    const def = conLetra({ fuente: 'georgia', tamanoPx: 36, cursiva: true, align: 'C', bold: true });
    const html = flujoAHtml(def as any, ctx, {}, 48);
    ok(/font-family:Georgia,serif;font-size:36px/.test(html) && /font-style:italic/.test(html) && /text-align:center/.test(html) && /font-weight:bold/.test(html), 'el HTML de imagen lleva fuente, tamaño, cursiva, alineación y negrita');
    ok(html.includes('GRACIAS ÁNGEL PÉREZ'), 'el texto con letra propia interpola variables (y conserva acentos en imagen)');
    const libre = libreAHtml({ ...def, bloques: def.bloques.map((b: any, i: number) => ({ ...b, pos: { x: 0, y: i * 40, w: 300 } })) } as any, ctx, {}, 48);
    ok(/font-size:36px/.test(libre), 'en el lienzo libre también');
    const inj = flujoAHtml(conLetra({ fuente: 'nope', tamanoPx: 999, texto: '<img src=x onerror=1>' }) as any, ctx, {}, 48);
    ok(!/<img src=x/.test(inj) && /font-size:72px/.test(inj) && /DejaVu Sans Mono/.test(inj), 'sin validar: el texto se escapa, la fuente desconocida cae a la de siempre y el tamaño se acota a 72');
    const sinLetra = renderDiseno(conLetra({}) as any, ctx, {}, 32);
    const conLetraEsc = renderDiseno(conLetra({ fuente: 'georgia', tamanoPx: 36, cursiva: true }) as any, ctx, {}, 32);
    ok(JSON.stringify(sinLetra) === JSON.stringify(conLetraEsc), 'ESC/POS ignora fuente, tamaño en px y cursiva (mismas líneas)');
    const v = flujoAHtml({ version: 1, bloques: [{ id: 'v', tipo: 'variable', etiqueta: 'TOTAL', variable: 'venta.total', formato: 'monto', tamanoPx: 40 }] } as any, ctx, {}, 48);
    ok(/TOTAL: 150\.000/.test(v) && /font-size:40px/.test(v), 'una variable con letra propia sale «ETIQUETA: valor» con su tamaño');
  }

  console.log('\n[motor] ticket de ejemplo de la vista previa');
  for (const tipo of TIPOS_DOCUMENTO_TICKET) {
    for (const w of [32, 48]) {
      const m = muestraDeEjemplo(tipo, w);
      const lineas = m ? Object.values(m.secciones).flat() : [];
      const texto = m ? plano(lineas as any, w) : '';
      ok(!!m && lineas.length > 3 && !/\[ [A-ZÁÉÍÓÚ]/.test(texto), `${tipo}@${w}: ticket de ejemplo completo (${lineas.length} líneas)`);
    }
  }
  const mv = muestraDeEjemplo('VENTA', 48)!;
  const fechas: any[] = [];
  const buscar = (x: any) => { if (x instanceof Date) fechas.push(x); else if (x && typeof x === 'object') Object.values(x).forEach(buscar); };
  buscar(mv.ctx);
  ok(fechas.length > 0 && fechas.every((d) => !isNaN(d.getTime())), `las fechas del ejemplo vuelven a ser Date (${fechas.length})`);
  (mv.secciones as any).x = [];
  ok(!(muestraDeEjemplo('VENTA', 48)!.secciones as any).x, 'cada pedido recibe una copia nueva del ejemplo');

  console.log(`\n[ticket-disenos-motor] ${passed} OK, ${failed} FALLARON`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
