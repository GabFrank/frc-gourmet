/**
 * Modelo del diseñador de tickets térmicos (docs/planes/PLAN-disenador-tickets.md).
 *
 * Lo comparten el motor (electron/utils/ticket-disenos) y la página del
 * diseñador (Angular). Sin imports: tiene que compilar en los dos lados.
 *
 * Un diseño es una lista de bloques. El motor los convierte en `TicketLine[]`
 * (modo ESCPOS) o en una imagen (modo IMAGEN). El bloque `seccion` inserta tal
 * cual un tramo del ticket de fábrica, así el diseño base de cada tipo (sus
 * secciones en orden) imprime exactamente lo mismo que hoy.
 */

export const TIPOS_DOCUMENTO_TICKET = [
  'COMANDA', 'VENTA', 'PRECUENTA', 'DELIVERY', 'FICHA', 'CIERRE_CAJA', 'CONTEO_CAJA',
  'RETIRO_CAJA', 'VALE', 'PAGARE_CPC', 'RECIBO_COBRO_CUOTA', 'RECIBO_PAGO_CUOTA', 'ACREDITACION_POS',
  'PEDIDO_TOTEM',
] as const;
export type TipoDocumentoTicket = typeof TIPOS_DOCUMENTO_TICKET[number];

export type ModoDiseno = 'ESCPOS' | 'IMAGEN';
export type LayoutDiseno = 'FLUJO' | 'LIBRE';

export type AlineacionBloque = 'L' | 'C' | 'R';
export type TamanoBloque = 'normal' | 'tall' | 'wide' | 'big';
export type FormatoValor = 'texto' | 'monto' | 'fecha' | 'fechahora' | 'cantidad';

/**
 * Letra propia de un bloque de texto o variable. Solo en modo IMAGEN: por ESC/POS
 * la impresora usa su fuente interna y estos campos se ignoran.
 */
export const FUENTES_IMAGEN: Record<string, { etiqueta: string; css: string }> = {
  mono: { etiqueta: 'Monoespaciada (la de siempre)', css: '"DejaVu Sans Mono","Courier New",monospace' },
  arial: { etiqueta: 'Arial', css: 'Arial,Helvetica,sans-serif' },
  verdana: { etiqueta: 'Verdana', css: 'Verdana,Geneva,sans-serif' },
  tahoma: { etiqueta: 'Tahoma', css: 'Tahoma,Verdana,sans-serif' },
  times: { etiqueta: 'Times New Roman', css: '"Times New Roman",Times,serif' },
  georgia: { etiqueta: 'Georgia', css: 'Georgia,serif' },
  impact: { etiqueta: 'Impact', css: 'Impact,"Arial Black",sans-serif' },
  courier: { etiqueta: 'Courier New', css: '"Courier New",Courier,monospace' },
};
export const TAMANO_PX_MIN = 10;
export const TAMANO_PX_MAX = 72;

export interface LetraBloque {
  fuente?: string;            // clave de FUENTES_IMAGEN
  tamanoPx?: number;          // entero, TAMANO_PX_MIN..TAMANO_PX_MAX
  cursiva?: boolean;
}

/** El bloque pide letra propia (fuente, tamaño o cursiva). */
export function tieneLetraPropia(b: any): boolean {
  return !!b && (b.tipo === 'texto' || b.tipo === 'variable') && (!!b.fuente || b.tamanoPx != null || !!b.cursiva);
}

export interface CondicionBloque {
  variable: string;
  op: '=' | '!=' | 'vacio' | 'novacio';
  valor?: string;
}

/** Posición en modo LIBRE, en px de papel (576 de ancho en 80 mm, 384 en 58 mm). */
export interface PosicionLibre { x: number; y: number; w: number; h?: number }

interface BloqueBase {
  id: string;
  condicion?: CondicionBloque;
  pos?: PosicionLibre;
}

export interface BloqueTexto extends BloqueBase, LetraBloque {
  tipo: 'texto';
  texto: string;              // admite {{variable}} y {{variable|formato}}
  align?: AlineacionBloque;
  bold?: boolean;
  size?: TamanoBloque;
  invert?: boolean;
  underline?: boolean;
}

export interface BloqueVariable extends BloqueBase, LetraBloque {
  tipo: 'variable';
  etiqueta?: string;
  variable: string;
  formato?: FormatoValor;
  estilo?: 'kv' | 'linea';
  bold?: boolean;
  align?: AlineacionBloque;
}

export interface ColumnaLista {
  campo: string;
  titulo?: string;
  ancho: number;              // % del ancho del papel
  align?: AlineacionBloque;
  formato?: FormatoValor;
}

export interface BloqueLista extends BloqueBase {
  tipo: 'lista';
  lista: string;              // clave de la lista en el contexto (items, pagos...)
  columnas: ColumnaLista[];
  encabezado?: boolean;
  /** Campos de la fila que van debajo, en su propia línea (observación, adicionales). */
  sublineas?: { campo: string; prefijo?: string }[];
}

export interface BloqueTotales extends BloqueBase {
  tipo: 'totales';
  filas: { etiqueta: string; variable: string; formato?: FormatoValor; bold?: boolean }[];
}

export interface BloqueSeccion extends BloqueBase {
  tipo: 'seccion';
  seccion: string;
}

export interface BloqueSeparador extends BloqueBase { tipo: 'separador'; caracter?: string }
export interface BloqueEspacio extends BloqueBase { tipo: 'espacio'; lineas?: number }
export interface BloqueQr extends BloqueBase { tipo: 'qr'; dato: string; tamano?: number }
export interface BloqueImagen extends BloqueBase {
  tipo: 'imagen';
  origen: 'logo' | 'base64';
  base64?: string;            // data URL (png/jpg), ≤ 300 KB
  ancho?: number;             // % del papel (solo IMAGEN)
}
export interface BloqueCorte extends BloqueBase { tipo: 'corte' }
export interface BloqueBeep extends BloqueBase { tipo: 'beep' }

export type BloqueTicket =
  | BloqueTexto | BloqueVariable | BloqueLista | BloqueTotales | BloqueSeccion
  | BloqueSeparador | BloqueEspacio | BloqueQr | BloqueImagen | BloqueCorte | BloqueBeep;

export type TipoBloque = BloqueTicket['tipo'];

export interface DefinicionDiseno {
  version: 1;
  bloques: BloqueTicket[];
  /** Alto del lienzo en modo LIBRE (px de papel). */
  altoLibre?: number;
}

// ─── Catálogo ───────────────────────────────────────────────────────────────

export interface VariableCatalogo { clave: string; etiqueta: string; formato?: FormatoValor; ejemplo?: string }
export interface ListaCatalogo { clave: string; etiqueta: string; campos: VariableCatalogo[] }
export interface SeccionCatalogo { clave: string; etiqueta: string; obligatoria?: boolean }

export interface CatalogoTipo {
  tipo: TipoDocumentoTicket;
  etiqueta: string;
  variables: VariableCatalogo[];
  listas: ListaCatalogo[];
  /** Secciones de fábrica en el orden en que se imprimen hoy. */
  secciones: SeccionCatalogo[];
}

export const BYTES_MAX_IMAGEN = 300 * 1024;
export const PX_PAPEL: Record<number, number> = { 32: 384, 48: 576 };
export function pxPapel(width: number): number { return width <= 32 ? 384 : 576; }

/** Diseño base de un tipo: sus secciones de fábrica en orden. Imprime igual que hoy. */
export function disenoBase(cat: CatalogoTipo): DefinicionDiseno {
  return {
    version: 1,
    bloques: cat.secciones.map((s, i) => ({ id: `s${i + 1}`, tipo: 'seccion' as const, seccion: s.clave })),
  };
}

/**
 * Valida una definición. Devuelve la lista de errores (vacía = válida).
 * Lo usan el handler (al guardar/activar) y la UI (antes de guardar).
 */
export function validarDiseno(
  def: DefinicionDiseno | null | undefined,
  cat: CatalogoTipo,
  modo: ModoDiseno,
  layout: LayoutDiseno,
): string[] {
  const errores: string[] = [];
  if (!def || !Array.isArray(def.bloques)) return ['El diseño no tiene bloques.'];
  if (layout === 'LIBRE' && modo !== 'IMAGEN') errores.push('El lienzo libre solo funciona en modo imagen.');
  if (def.bloques.length > 200) errores.push('El diseño tiene más de 200 bloques.');
  const ids = new Set<string>();
  const seccionesUsadas = new Set<string>();
  const clavesSeccion = new Set(cat.secciones.map(s => s.clave));
  const listas = new Set(cat.listas.map(l => l.clave));
  for (const b of def.bloques) {
    if (!b || typeof b !== 'object' || !b.tipo) { errores.push('Hay un bloque inválido.'); continue; }
    if (ids.has(b.id)) errores.push(`Bloque repetido: ${b.id}.`);
    ids.add(b.id);
    if (b.tipo === 'seccion') {
      if (!clavesSeccion.has(b.seccion)) errores.push(`La sección «${b.seccion}» no existe en ${cat.etiqueta}.`);
      // Una sección obligatoria con condición podría no imprimirse: no cuenta.
      if (!b.condicion) seccionesUsadas.add(b.seccion);
    }
    if (b.tipo === 'lista' && !listas.has(b.lista)) errores.push(`La lista «${b.lista}» no existe en ${cat.etiqueta}.`);
    if (b.tipo === 'imagen' && b.origen === 'base64') {
      const largo = (b.base64 || '').length * 0.75;
      if (!/^data:image\/(png|jpe?g);base64,/.test(b.base64 || '')) errores.push('La imagen tiene que ser PNG o JPG.');
      else if (largo > BYTES_MAX_IMAGEN) errores.push('La imagen pesa más de 300 KB.');
    }
    if (b.tipo === 'texto' || b.tipo === 'variable') {
      const l = b as LetraBloque;
      if (l.fuente != null && !Object.prototype.hasOwnProperty.call(FUENTES_IMAGEN, l.fuente)) {
        errores.push(`El bloque ${b.id} tiene una fuente que no existe.`);
      }
      if (l.tamanoPx != null && (typeof l.tamanoPx !== 'number' || !Number.isInteger(l.tamanoPx)
        || l.tamanoPx < TAMANO_PX_MIN || l.tamanoPx > TAMANO_PX_MAX)) {
        errores.push(`El tamaño de letra del bloque ${b.id} tiene que ser un número entero entre ${TAMANO_PX_MIN} y ${TAMANO_PX_MAX}.`);
      }
    }
    if (layout === 'LIBRE' && !b.pos && b.tipo !== 'corte' && b.tipo !== 'beep') {
      errores.push(`El bloque ${b.id} no tiene posición en el lienzo.`);
    }
  }
  for (const s of cat.secciones) {
    if (s.obligatoria && !seccionesUsadas.has(s.clave)) {
      errores.push(`«${s.etiqueta}» es obligatoria en ${cat.etiqueta}: no se puede quitar ni condicionar.`);
    }
  }
  return errores;
}
