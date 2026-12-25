/**
 * Nube fase 0 (PLAN-nube-fase0.md, 3.4): la lista blanca del modo cloud-readonly.
 *
 * 1. Recorre todos los handlers registrados con ipcMain.handle en electron/ y
 *    clasifica cada canal con permitidoEnNube().
 * 2. Para cada canal que pasa como lectura, revisa su cuerpo y falla si escribe
 *    (save/insert/update/delete/remove/softDelete/increment, SQL de escritura o
 *    transaction) y no está en LECTURAS_QUE_ESCRIBEN.
 * 3. Verifica casos fijos: create-vale, crear-vale-confirmado, cobros y cierres
 *    quedan bloqueados; get-vales y nube-* pasan.
 *
 * Uso: npx ts-node --transpile-only --prefer-ts-exts --project tsconfig.typeorm.json scripts/test-nube-lectura.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { esLecturaNube, permitidoEnNube, LECTURAS_QUE_ESCRIBEN } from '../electron/server/nube-lectura';

const RAIZ = path.resolve(__dirname, '..', 'electron');
const ESCRITURA = /\.(save|insert|update|delete|remove|softDelete|softRemove|increment|decrement|upsert|clear)\s*\(|\btransaction\s*\(|\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|TRUNCATE|ALTER\s+TABLE|DROP\s+TABLE)\b/i;

function archivosTs(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...archivosTs(p));
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

interface Canal { nombre: string; archivo: string; cuerpo: string }

function canales(): Canal[] {
  const res: Canal[] = [];
  const re = /ipcMain\.handle\(\s*['"`]([^'"`]+)['"`]/g;
  for (const archivo of archivosTs(RAIZ)) {
    const src = fs.readFileSync(archivo, 'utf8');
    const marcas: { nombre: string; idx: number }[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) marcas.push({ nombre: m[1], idx: m.index });
    marcas.forEach((mk, i) => {
      const fin = i + 1 < marcas.length ? marcas[i + 1].idx : src.length;
      res.push({ nombre: mk.nombre, archivo: path.relative(RAIZ, archivo), cuerpo: src.slice(mk.idx, fin) });
    });
  }
  return res;
}

let fallas = 0;
function check(ok: boolean, msg: string): void {
  if (ok) console.log(`  ✓ ${msg}`);
  else { fallas++; console.error(`  ✗ ${msg}`); }
}

const todos = canales();
const lecturas = todos.filter((c) => esLecturaNube(c.nombre));
const bloqueados = todos.filter((c) => !permitidoEnNube(c.nombre));
console.log(`Canales: ${todos.length} · pasan como lectura: ${lecturas.length} · bloqueados en la nube: ${bloqueados.length}`);

console.log('\n1) Ninguna lectura permitida escribe');
const sospechosos = lecturas.filter((c) => ESCRITURA.test(c.cuerpo));
for (const c of sospechosos) console.error(`     ${c.nombre} (${c.archivo})`);
check(sospechosos.length === 0, `lecturas con escritura fuera de LECTURAS_QUE_ESCRIBEN: ${sospechosos.length}`);

console.log('\n2) LECTURAS_QUE_ESCRIBEN no tiene nombres que ya no existen');
const nombres = new Set(todos.map((c) => c.nombre));
const viejos = [...LECTURAS_QUE_ESCRIBEN].filter((n) => !nombres.has(n));
check(viejos.length === 0, `entradas sin handler: ${viejos.join(', ') || 'ninguna'}`);

console.log('\n3) Casos fijos');
for (const n of ['create-vale', 'crear-vale-confirmado', 'update-vale', 'delete-vale', 'reset-database', 'create-venta']) {
  check(!permitidoEnNube(n), `${n} bloqueado`);
}
for (const n of ['get-vales', 'get-vale', 'nube-pedido-vale-crear']) {
  check(permitidoEnNube(n), `${n} permitido`);
}
check(nombres.has('create-vale') && nombres.has('get-vales'), 'el escáner encuentra los handlers de vales');

console.log(fallas ? `\n${fallas} falla(s)` : '\nOK');
process.exit(fallas ? 1 : 0);
