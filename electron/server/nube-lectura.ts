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

/**
 * Permiso para entrar a la nube (login, renovación y cada RPC). La mayoría de los handlers de
 * lectura no chequean permiso (270 de 323 al 24/12): en el local eso lo acota la LAN; en la nube,
 * solo entran los usuarios que tienen este permiso explícito (además de la lista de Access).
 */
export const PERMISO_NUBE_ACCESO = 'NUBE_ACCESO';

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

/**
 * Errores de base en el nodo de la nube, traducidos para la pantalla (plan 3.5): la imagen
 * puede ser más nueva que la copia (el local todavía no instaló la versión) y una pantalla
 * pide una columna o tabla que la copia no tiene; o algo intenta escribir en la copia.
 * Devuelve null si no es uno de esos casos (sigue el 500 de siempre).
 */
export function traducirErrorNube(err: any): { status: number; error: string } | null {
  const code = String(err?.driverError?.code ?? err?.code ?? '');
  if (['42703', '42P01', '42883', '42704'].includes(code)) {
    return {
      status: 409,
      error: 'ESTA PANTALLA NECESITA DATOS DE UNA VERSIÓN MÁS NUEVA QUE LA DEL LOCAL: SE VA A VER CUANDO EL LOCAL SE ACTUALICE',
    };
  }
  if (['25006', '42501'].includes(code)) {
    return { status: 403, error: 'NUBE DE SOLO LECTURA: esta operación se hace en el local' };
  }
  if (/DataSource is not initialized|Connection terminated|pool.*(ended|closed)/i.test(String(err?.message ?? ''))) {
    return { status: 503, error: 'LA NUBE ESTÁ CAMBIANDO DE COPIA, REINTENTE EN UNOS SEGUNDOS' };
  }
  return null;
}
