/**
 * Nube fase 0 (PLAN-nube-fase0.md, 3.3): ninguna columna con nombre de secreto
 * (token, secret, password, api key, clave) viaja a la copia sin una decisión.
 * Cada una tiene que estar en EXCLUIR_TABLAS, LIMPIAR_COLUMNAS o NO_SENSIBLES.
 * También falla si una lista nombra una tabla o columna que ya no existe.
 *
 * Uso: npm run test:nube-copia-exclusiones
 */
import * as fs from 'fs';
import * as path from 'path';
import { EXCLUIR_TABLAS, LIMPIAR_COLUMNAS, NO_SENSIBLES } from '../electron/services/nube/copia-exclusiones';

const RAIZ = path.resolve(__dirname, '../src/app/database/entities');
const SECRETO = /(token|secret|password|api_?key|clave)/i;

function entidades(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...entidades(p));
    else if (e.name.endsWith('.entity.ts')) out.push(p);
  }
  return out;
}

const columnas = new Map<string, Set<string>>();
for (const f of entidades(RAIZ)) {
  const src = fs.readFileSync(f, 'utf8');
  const tabla = /@Entity\(\s*['"]([^'"]+)['"]/.exec(src)?.[1];
  if (!tabla) continue;
  const cols = columnas.get(tabla) ?? new Set<string>();
  const lineas = src.split('\n');
  for (let i = 0; i < lineas.length; i++) {
    if (!/@(Column|PrimaryColumn)\(/.test(lineas[i])) continue;
    let nombre: string | undefined;
    for (let j = i; j < Math.min(i + 12, lineas.length); j++) {
      const n = /name:\s*['"]([^'"]+)['"]/.exec(lineas[j]);
      if (n && !nombre) nombre = n[1];
      const prop = /^\s+(\w+)[!?]?\s*:/.exec(lineas[j]);
      if (j > i && prop && !/^\s+(name|type|nullable|default|length|precision|scale|enum|transformer|unique|select|comment)\s*:/.test(lineas[j])) {
        cols.add(nombre ?? prop[1]);
        break;
      }
    }
  }
  columnas.set(tabla, cols);
}

let fallas = 0;
const check = (ok: boolean, msg: string) => { if (ok) console.log(`  ✓ ${msg}`); else { fallas++; console.error(`  ✗ ${msg}`); } };

const excluidas = new Set(EXCLUIR_TABLAS);
const decididas = new Set([...LIMPIAR_COLUMNAS, ...NO_SENSIBLES].map(([t, c]) => `${t}.${c}`));
const sinDecision: string[] = [];
let sensibles = 0;
for (const [tabla, cols] of columnas) {
  for (const c of cols) {
    if (!SECRETO.test(c)) continue;
    sensibles++;
    if (!excluidas.has(tabla) && !decididas.has(`${tabla}.${c}`)) sinDecision.push(`${tabla}.${c}`);
  }
}
console.log(`Tablas: ${columnas.size} · columnas con nombre de secreto: ${sensibles}`);
for (const s of sinDecision) console.error(`     sin decisión: ${s}`);
check(sinDecision.length === 0, 'toda columna con nombre de secreto tiene decisión');

const tablasViejas = EXCLUIR_TABLAS.filter((t) => !columnas.has(t));
check(tablasViejas.length === 0, `EXCLUIR_TABLAS existe: ${tablasViejas.join(', ') || 'todas'}`);
const colsViejas = [...LIMPIAR_COLUMNAS, ...NO_SENSIBLES].filter(([t, c]) => !columnas.get(t)?.has(c)).map(([t, c]) => `${t}.${c}`);
check(colsViejas.length === 0, `columnas de las listas existen: ${colsViejas.join(', ') || 'todas'}`);
check(!excluidas.has('usuarios') && !excluidas.has('funcionarios') && !excluidas.has('vales'), 'usuarios, funcionarios y vales viajan (decisión de Gabriel 24/12)');

console.log(fallas ? `\n${fallas} falla(s)` : '\nOK');
process.exit(fallas ? 1 : 0);
