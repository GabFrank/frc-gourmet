/**
 * Nube fase 0 (PLAN-nube-fase0.md, 3.3 y sección 9): qué NO viaja a la copia de la nube.
 *
 * Decisión de Gabriel (24/12): los datos personales y bancarios se copian todos.
 * Lo que queda afuera son las claves, los tokens y las credenciales (y la salud del
 * funcionario cuando exista). El job de copia usa:
 *  - EXCLUIR_TABLAS → `pg_dump --exclude-table-data` (la tabla viaja vacía);
 *  - LIMPIAR_COLUMNAS → `UPDATE ... SET col = NULL` sobre la copia inactiva, antes de activarla.
 * scripts/test-nube-copia-exclusiones.ts escanea las entidades y falla si aparece una
 * columna con nombre de secreto que no esté en ninguna de las tres listas.
 */

export const EXCLUIR_TABLAS: string[] = [
  'refresh_tokens',
  'device_auth_codes',
  'password_reset_tokens',
  'customer_refresh_tokens',
  'tienda_tarjetas_guardadas',
  'totems',
  'red_empresas_par',
  'formas_pago_online',
  'tienda_online_config',
  'configuraciones_notificacion',
];

/** [tabla, columna]: se vacían en la copia. */
export const LIMPIAR_COLUMNAS: [string, string][] = [
  ['pdv_mesas', 'qr_token'],
  ['cuentas_cliente', 'password_hash'],
  ['pedidos_online', 'seguimiento_token_hash'],
];

/**
 * [tabla, columna, motivo]: tienen nombre de secreto pero no lo son, o hacen falta.
 */
export const NO_SENSIBLES: [string, string, string][] = [
  ['usuarios', 'password', 'hash bcrypt: hace falta para el login en la nube (plan 3.3)'],
  ['usuarios', 'must_change_password', 'marca, no es una clave'],
  ['pedidos_online', 'clave_idempotencia', 'identificador de reintento, no da acceso'],
  ['logs_notificacion', 'clave_dedupe', 'clave de deduplicación'],
  ['notificaciones_rrhh', 'clave_dedupe', 'clave de deduplicación'],
  ['configuraciones_rrhh', 'clave', 'nombre de la opción de configuración'],
  ['ft_aviso_enviado', 'clave', 'clave de deduplicación'],
  ['ft_config', 'clave', 'nombre de la opción de configuración'],
  ['documentos_compra_importados', 'tokens_prompt', 'conteo de tokens de IA'],
  ['documentos_compra_importados', 'tokens_completion', 'conteo de tokens de IA'],
];

/**
 * Contenido de deploy/nube/exclusiones.txt, que lee copiar.sh («tabla X» / «columna t.c»).
 * test:nube-init falla si el archivo no coincide con estas listas.
 */
export function textoExclusiones(): string {
  return [
    '# Generado desde electron/services/nube/copia-exclusiones.ts (textoExclusiones). No editar a mano.',
    ...EXCLUIR_TABLAS.map((t) => `tabla ${t}`),
    ...LIMPIAR_COLUMNAS.map(([t, c]) => `columna ${t}.${c}`),
  ].join('\n') + '\n';
}
