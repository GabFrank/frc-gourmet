/** #306: funciones puras del listado de compras (se testean en scripts/test-clasificacion-compras-e2e.ts). */
/**
 * #306: valida el filtro que manda el dashboard (o cualquier otro tab). Lo que no es válido
 * se ignora (no viaja al backend) y se devuelve en `ignorados` para avisar.
 */
export function validarFiltroClaseInicial(f: any): {
  claseId: number | 'SIN_CLASE' | null; destino: string | null; monedaId: number | null;
  estados: string[] | null; fechaDesde: Date | null; fechaHasta: Date | null; ignorados: string[];
} {
  const ignorados: string[] = [];
  const entero = (v: any) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
  let claseId: number | 'SIN_CLASE' | null = null;
  if (f?.claseId != null && f.claseId !== '') {
    claseId = f.claseId === 'SIN_CLASE' ? 'SIN_CLASE' : entero(f.claseId);
    if (claseId === null) ignorados.push('clase');
  }
  let destino: string | null = null;
  if (f?.destino) {
    destino = ['CMV', 'GASTO_OPERATIVO', 'REVENTA'].includes(String(f.destino)) ? String(f.destino) : null;
    if (!destino) ignorados.push('destino');
  }
  let monedaId: number | null = null;
  if (f?.monedaId != null && f.monedaId !== '') {
    monedaId = entero(f.monedaId);
    if (monedaId === null) ignorados.push('moneda');
  }
  let estados: string[] | null = null;
  if (Array.isArray(f?.estados) && f.estados.length) {
    const validos = ['ABIERTO', 'ACTIVO', 'FINALIZADO', 'CANCELADO'];
    estados = f.estados.every((e: any) => validos.includes(e)) ? f.estados.slice() : null;
    if (!estados) ignorados.push('estados');
  }
  const fecha = (v: any, nombre: string): Date | null => {
    if (!v) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v));
    if (!m) { ignorados.push(nombre); return null; }
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  };
  return {
    claseId, destino, monedaId, estados,
    fechaDesde: fecha(f?.desde, 'desde'), fechaHasta: fecha(f?.hasta, 'hasta'), ignorados,
  };
}
