/**
 * Ticket de ejemplo para la vista previa del diseñador (PLAN-disenador-tickets §13).
 *
 * Cuando no hay ningún documento real de un tipo (base nueva, tipos poco usados),
 * la vista previa muestra un ticket completo armado con los datos semilla de la
 * prueba dorada: nombres ficticios, nunca datos de clientes. Las muestras viven
 * en `muestras-ejemplo.ts` (módulo TS para que entre en el instalador) y se
 * regeneran con `npm run test:ticket-disenos-dorado -- --grabar-muestras`; la
 * prueba dorada falla si quedaron desactualizadas.
 */
import * as path from 'path';
import type { ContextoTicket, SeccionesTicket } from './render-escpos';

export interface MuestraGuardada { ctx: ContextoTicket; secciones: SeccionesTicket }

export const RUTA_MUESTRAS = path.join(__dirname, 'muestras-ejemplo.ts');

/** Fechas ISO completas (las que deja JSON.stringify de un Date). */
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/** Convierte los Date a ISO y arma el módulo TS que se guarda. */
export function serializarMuestras(muestras: Record<string, MuestraGuardada>): string {
  const ordenado = Object.fromEntries(Object.keys(muestras).sort().map((k) => [k, muestras[k]]));
  return [
    '/* eslint-disable */',
    '// GENERADO por `npm run test:ticket-disenos-dorado -- --grabar-muestras`. No editar a mano.',
    '// Datos semilla ficticios de la prueba dorada: ticket de ejemplo de la vista previa del diseñador.',
    `export const MUESTRAS_EJEMPLO: Record<string, any> = ${JSON.stringify(ordenado, null, 1)};`,
    '',
  ].join('\n');
}

/** Las cadenas ISO de las variables y listas vuelven a ser Date, como en el contexto real. */
export function revivirFechas<T>(x: T): T {
  if (typeof x === 'string') return (ISO.test(x) ? new Date(x) : x) as any;
  if (Array.isArray(x)) return x.map(revivirFechas) as any;
  if (x && typeof x === 'object') {
    return Object.fromEntries(Object.entries(x as any).map(([k, v]) => [k, revivirFechas(v)])) as any;
  }
  return x;
}

let cargadas: Record<string, any> | null = null;

/** Muestra de ejemplo de un tipo y ancho (32 o 48), o null si no hay. */
export function muestraDeEjemplo(tipo: string, width: number): MuestraGuardada | null {
  if (!cargadas) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      cargadas = require('./muestras-ejemplo').MUESTRAS_EJEMPLO || {};
    } catch {
      cargadas = {};
    }
  }
  const m = cargadas![`${tipo}@${width <= 32 ? 32 : 48}`];
  if (!m) return null;
  // Copia nueva cada vez: la vista previa no puede modificar la guardada.
  return { ctx: revivirFechas(m.ctx), secciones: JSON.parse(JSON.stringify(m.secciones)) };
}
