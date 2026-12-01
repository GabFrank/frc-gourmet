/**
 * Catálogo de operaciones que una caja le puede pedir a un POS integrado.
 *
 * Es DATOS, no tipos: una empresa nueva con una operación que no está acá agrega una fila, y su
 * driver la declara en `capacidades`. La UI y el servicio sólo leen este catálogo.
 *
 * Lo comparten el proceso principal y el renderer (sin imports de Node).
 */

/** Medio con el que se calcula la acreditación (reglas de `maquinas_pos_reglas`). */
export type MedioAcreditacion = 'CREDITO' | 'DEBITO' | 'QR';

export interface ParametroOperacionDef {
  clave: string;
  etiqueta: string;
  tipo: 'texto' | 'numero';
  requerido: boolean;
  patron?: string;
  ayuda?: string;
}

export interface OperacionPosDef {
  codigo: string;
  etiqueta: string;
  icono: string;
  /**
   * `null` = el medio lo dice el POS (emisor de la tarjeta); si no lo dice, el que eligió el cajero.
   */
  medioAcreditacion: MedioAcreditacion | null;
  /** La caja la ofrece como cobro de una venta. */
  esCobro: boolean;
  parametros: ParametroOperacionDef[];
  /** Texto para la pantalla de espera. */
  instruccion: string;
}

export const CATALOGO_OPERACIONES_POS: readonly OperacionPosDef[] = [
  { codigo: 'TARJETA_CONTADO', etiqueta: 'Tarjeta', icono: 'credit_card', medioAcreditacion: null, esCobro: true,
    parametros: [], instruccion: 'Pedile al cliente que pase, inserte o acerque la tarjeta en el POS' },
  { codigo: 'TARJETA_CUOTAS', etiqueta: 'Tarjeta en cuotas', icono: 'credit_score', medioAcreditacion: 'CREDITO', esCobro: true,
    parametros: [{ clave: 'cuotas', etiqueta: 'Cuotas', tipo: 'numero', requerido: true, patron: '^([2-9]|[1-9][0-9])$', ayuda: 'De 2 a 99' }],
    instruccion: 'Pedile al cliente que pase, inserte o acerque la tarjeta en el POS' },
  { codigo: 'QR', etiqueta: 'QR (elige en el POS)', icono: 'qr_code_2', medioAcreditacion: 'QR', esCobro: true,
    parametros: [], instruccion: 'Elegí el tipo de QR en el POS y pedile al cliente que lo escanee' },
  { codigo: 'QR_CREDITO', etiqueta: 'QR crédito', icono: 'qr_code', medioAcreditacion: 'QR', esCobro: true,
    parametros: [], instruccion: 'Pedile al cliente que escanee el QR del POS' },
  { codigo: 'QR_DEBITO_SIP', etiqueta: 'QR débito (SIP)', icono: 'qr_code', medioAcreditacion: 'QR', esCobro: true,
    parametros: [], instruccion: 'Pedile al cliente que escanee el QR del POS (tiene hasta 5 minutos)' },
  { codigo: 'QR_PIX', etiqueta: 'PIX', icono: 'pix', medioAcreditacion: 'QR', esCobro: true,
    parametros: [{ clave: 'pixCpf', etiqueta: 'CPF del cliente', tipo: 'texto', requerido: false, patron: '^[0-9.\\-]{0,15}$' }],
    instruccion: 'Pedile al cliente que escanee el QR PIX del POS' },
  { codigo: 'QR_ARGENTINA', etiqueta: 'QR Argentina', icono: 'qr_code', medioAcreditacion: 'QR', esCobro: true,
    parametros: [], instruccion: 'Pedile al cliente que escanee el QR del POS' },
  { codigo: 'BILLETERA_PERSONAL', etiqueta: 'Billetera Personal', icono: 'account_balance_wallet', medioAcreditacion: 'QR', esCobro: true,
    parametros: [{ clave: 'celular', etiqueta: 'Celular del cliente', tipo: 'texto', requerido: true, patron: '^0?9[0-9]{8}$', ayuda: '09XXXXXXXX' }],
    instruccion: 'El cliente confirma el pago en su celular' },
  { codigo: 'BILLETERA_CLARO', etiqueta: 'Billetera Claro', icono: 'account_balance_wallet', medioAcreditacion: 'QR', esCobro: true,
    parametros: [{ clave: 'celular', etiqueta: 'Celular del cliente', tipo: 'texto', requerido: true, patron: '^0?9[0-9]{8}$', ayuda: '09XXXXXXXX' }],
    instruccion: 'El cliente confirma el pago en su celular' },
  { codigo: 'SPI', etiqueta: 'SPI (transferencia)', icono: 'swap_horiz', medioAcreditacion: 'QR', esCobro: true,
    parametros: [{ clave: 'alias', etiqueta: 'Alias SPI del cliente', tipo: 'texto', requerido: true, patron: '^.{1,128}$' }],
    instruccion: 'El cliente confirma la transferencia en su banco' },
  // A confirmar con el proveedor cómo se liquida el canje (backlog).
  { codigo: 'PUNTOS_CANJE', etiqueta: 'Canje de puntos', icono: 'loyalty', medioAcreditacion: 'CREDITO', esCobro: true,
    parametros: [], instruccion: 'Pedile al cliente que pase la tarjeta en el POS' },
  // Declarada por los drivers que la soportan, NO se ofrece en la caja: no es cobro de una venta.
  { codigo: 'ADELANTO', etiqueta: 'Adelanto de efectivo', icono: 'payments', medioAcreditacion: 'CREDITO', esCobro: false,
    parametros: [], instruccion: '' },
];

const POR_CODIGO = new Map(CATALOGO_OPERACIONES_POS.map((o) => [o.codigo, o]));

export function operacionPos(codigo: string): OperacionPosDef | undefined {
  return POR_CODIGO.get(codigo);
}

/**
 * Valida y normaliza los parámetros que manda el cajero. Devuelve el mensaje de error o null.
 * Sólo se conservan las claves que el catálogo declara.
 */
export function normalizarParametros(codigo: string, crudo: Record<string, any> | null | undefined):
  { parametros: Record<string, string | number>; error: string | null } {
  const def = operacionPos(codigo);
  const parametros: Record<string, string | number> = {};
  if (!def) return { parametros, error: `Operación desconocida: ${codigo}` };
  for (const p of def.parametros) {
    const v = crudo?.[p.clave];
    const texto = v == null ? '' : String(v).trim();
    if (!texto) {
      if (p.requerido) return { parametros, error: `Falta ${p.etiqueta.toLowerCase()}` };
      continue;
    }
    if (p.patron && !new RegExp(p.patron).test(texto)) return { parametros, error: `${p.etiqueta}: valor inválido` };
    parametros[p.clave] = p.tipo === 'numero' ? Number(texto) : texto;
  }
  return { parametros, error: null };
}
