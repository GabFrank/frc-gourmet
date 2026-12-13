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
  enSerie, cadenasActivas,
} from '../electron/utils/comanda-armado.utils';
import { enColaDeImpresora, colasImpresoraActivas } from '../electron/utils/ticket.utils';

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

  console.log(`\n${failed === 0 ? '✅' : '❌'} comanda-armado: ${passed} pasaron, ${failed} fallaron\n`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(e => { console.error(e); process.exit(1); });
