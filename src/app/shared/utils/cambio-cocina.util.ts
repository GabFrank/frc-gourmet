/**
 * ¿La edición de un ítem cambia algo que cocina tiene que saber? Solo la
 * cantidad y las observaciones (del catálogo o la nota libre); el descuento o
 * el precio no. Si no cambia nada, no se reimprime la comanda como MODIFICADO.
 */
export interface EstadoCocinaItem {
  cantidad: number | string;
  observacionIds?: Array<number | string>;
  observacionLibre?: string | null;
}

const firmaObservaciones = (ids: Array<number | string> = [], libre?: string | null) =>
  [...ids.map(x => String(x)).sort(), String(libre || '').trim()].join('|');

export function huboCambioParaCocina(antes: EstadoCocinaItem, despues: EstadoCocinaItem): boolean {
  if (Number(antes.cantidad) !== Number(despues.cantidad)) return true;
  return firmaObservaciones(antes.observacionIds, antes.observacionLibre)
    !== firmaObservaciones(despues.observacionIds, despues.observacionLibre);
}
