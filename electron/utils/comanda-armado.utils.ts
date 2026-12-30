/**
 * Ítems «en armado»: el PdV y la app de mozos crean el `VentaItem` y RECIÉN
 * DESPUÉS guardan sus adicionales, observaciones, sabores y modificaciones,
 * en llamadas separadas. Mientras eso pasa, el ítem no se puede imprimir en
 * cocina: saldría incompleto y quedaría `impreso=true` para siempre.
 *
 * El cliente que crea el ítem con `comandaDiferida: true` lo registra acá y,
 * cuando terminó de guardar todo, avisa con `comanda-items-listos`. Si el aviso
 * no llega (se cayó la terminal, error de red), el respaldo lo libera a los
 * `RESPALDO_ARMADO_MS` y lo imprime con lo que tenga guardado.
 *
 * Vive en memoria: Gourmet corre un único proceso de servidor (Electron main).
 */

export const RESPALDO_ARMADO_MS = 15_000;
/** Cuánto se recuerda que un ítem salió por el respaldo, para reimprimirlo si el aviso llega tarde. */
const RECUERDO_VENCIDOS_MS = 10 * 60_000;

const enArmado = new Map<number, NodeJS.Timeout>();
const vencidos = new Map<number, number>(); // itemId → instante en que salió por el respaldo

/** Registra un ítem en armado. `alVencer` corre si no llega el aviso de listo a tiempo. */
export function registrarItemEnArmado(itemId: number, alVencer: () => void, ms = RESPALDO_ARMADO_MS): void {
  if (!itemId) return;
  const previo = enArmado.get(itemId);
  if (previo) clearTimeout(previo);
  const t = setTimeout(() => {
    enArmado.delete(itemId);
    vencidos.set(itemId, Date.now());
    console.warn(`[comanda] ítem ${itemId}: no llegó el aviso de «listo» en ${ms} ms; se imprime con lo guardado`);
    try { alVencer(); } catch (e) { console.warn('[comanda] respaldo de ítem en armado falló:', e); }
  }, ms);
  // No retener el proceso abierto por un respaldo pendiente.
  (t as any).unref?.();
  enArmado.set(itemId, t);
}

/**
 * Saca los ítems del registro. Devuelve los que ya habían salido por el
 * respaldo (el aviso llegó tarde): esos se reimprimen marcados MODIFICADO.
 */
export function liberarItemsEnArmado(itemIds: number[]): { tardios: number[] } {
  const tardios: number[] = [];
  const ahora = Date.now();
  for (const [id, cuando] of vencidos) if (ahora - cuando > RECUERDO_VENCIDOS_MS) vencidos.delete(id);
  for (const id of itemIds) {
    const t = enArmado.get(id);
    if (t) { clearTimeout(t); enArmado.delete(id); }
    else if (vencidos.has(id)) { tardios.push(id); vencidos.delete(id); }
  }
  return { tardios };
}

export function estaEnArmado(itemId: number): boolean {
  return enArmado.has(itemId);
}

/** Solo para tests. */
export function _resetItemsEnArmado(): void {
  for (const t of enArmado.values()) clearTimeout(t);
  enArmado.clear();
  vencidos.clear();
}

/**
 * Serializa trabajos por clave (una venta): el hook, el aviso de listo y el
 * worker de reintentos no imprimen la misma venta en paralelo.
 */
const cadenas = new Map<string, Promise<unknown>>();
export function enSerie<T>(clave: string, trabajo: () => Promise<T>): Promise<T> {
  const previa = cadenas.get(clave) ?? Promise.resolve();
  const actual = previa.catch(() => undefined).then(trabajo);
  const cola = actual.catch(() => undefined);
  cadenas.set(clave, cola);
  cola.then(() => { if (cadenas.get(clave) === cola) cadenas.delete(clave); });
  return actual;
}
export function cadenasActivas(): number {
  return cadenas.size;
}
