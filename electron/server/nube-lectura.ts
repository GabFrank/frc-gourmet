/**
 * Nube fase 0 (docs/planes/PLAN-nube-fase0.md, 3.4): en modo `cloud-readonly` el
 * nodo de la nube sirve una copia de la base del local y no puede escribir nada.
 * El router RPC deja pasar solo lecturas (lista blanca por prefijo) y los métodos
 * de la bandeja de pedidos remotos. Todo lo demás se rechaza con 403.
 *
 * La lista blanca va por prefijo y no por nombre para que un handler de lectura
 * nuevo funcione solo; el riesgo inverso (un `get-*` que escribe) lo cubre
 * scripts/test-nube-lectura.ts, que revisa el cuerpo de cada handler de lectura
 * y falla si encuentra una escritura que no esté en `LECTURAS_QUE_ESCRIBEN`.
 */

export const MODO_NUBE_LECTURA = 'cloud-readonly';

const PREFIJOS_LECTURA = [
  'get-',
  'list-',
  'listar-',
  'buscar-',
  'search-',
  'obtener-',
  'consultar-',
  'reporte-',
  'count-',
  'contar-',
  'ver-',
  'export-',
  'exportar-',
];

/** Métodos de la bandeja de pedidos remotos: escriben en `nube_bandeja`, no en la copia. */
const PREFIJOS_BANDEJA = ['nube-'];

/**
 * Handlers con nombre de lectura que escriben (crean por defecto, registran
 * vistas, etc.). En la nube se bloquean igual. Los detecta el test.
 */
export const LECTURAS_QUE_ESCRIBEN = new Set<string>([
  'get-facturacion-config',
  'get-movimientos-aguinaldo-sin-enlazar',
  'get-qr-mesas',
  'get-vales-pendientes-funcionario',
  'get-zonas-delivery-online',
]);

export function modoNubeLectura(): boolean {
  return process.env['FRC_MODO'] === MODO_NUBE_LECTURA;
}

export function esLecturaNube(method: string): boolean {
  if (LECTURAS_QUE_ESCRIBEN.has(method)) return false;
  // También los de módulo con prefijo propio: `dr-get-periodos`, `rrhh-listar-...`.
  return PREFIJOS_LECTURA.some((p) => method.startsWith(p) || method.includes(`-${p}`));
}

export function permitidoEnNube(method: string): boolean {
  return esLecturaNube(method) || PREFIJOS_BANDEJA.some((p) => method.startsWith(p));
}
