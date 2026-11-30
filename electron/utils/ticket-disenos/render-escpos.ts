/**
 * Motor del diseñador de tickets: definición de bloques + contexto → `TicketLine[]`.
 *
 * Puro, sin IO: lo usa la impresión (modo ESCPOS), el render a imagen (modo
 * IMAGEN, armado en lista) y la vista previa del diseñador.
 *
 * Reglas que no se negocian (PLAN-disenador-tickets §5):
 *  - el bloque `seccion` devuelve las líneas de fábrica tal cual (mismos objetos);
 *  - todo texto que arma el motor pasa por `sanitizarParaTicket` (CP437);
 *  - una variable que no existe imprime vacío, nunca rompe el ticket.
 */
import type {
  BloqueTicket, CondicionBloque, DefinicionDiseno, FormatoValor, AlineacionBloque,
} from '../../../src/app/database/entities/sistema/ticket-diseno.model';
import {
  TicketLine, ticketText, ticketKv, ticketColumns, ticketSeparador, ticketBlank,
  ticketCut, ticketBeep, ticketFmtMonto, ticketFmtFecha, ticketFmtFechaHora, sanitizarParaTicket,
} from '../ticket.utils';

/** Datos de un documento para el diseñador: variables sueltas y listas de filas. */
export interface ContextoTicket {
  vars: Record<string, any>;
  listas: Record<string, Record<string, any>[]>;
}

/** Tramos del ticket de fábrica, por clave de sección. */
export type SeccionesTicket = Record<string, TicketLine[]>;

export function contextoVacio(): ContextoTicket { return { vars: {}, listas: {} }; }

/** Lee `a.b.c` de las variables. */
export function leerVariable(ctx: ContextoTicket, clave: string): any {
  if (!clave) return undefined;
  if (Object.prototype.hasOwnProperty.call(ctx.vars, clave)) return ctx.vars[clave];
  let cur: any = ctx.vars;
  for (const parte of clave.split('.')) {
    if (cur == null) return undefined;
    cur = cur[parte];
  }
  return cur;
}

export function formatear(valor: any, formato?: FormatoValor): string {
  if (valor === null || valor === undefined) return '';
  switch (formato) {
    case 'monto': {
      const n = Number(valor);
      return Number.isFinite(n) ? ticketFmtMonto(n) : String(valor);
    }
    case 'cantidad': {
      const n = Number(valor);
      if (!Number.isFinite(n)) return String(valor);
      return Number.isInteger(n) ? String(n) : n.toLocaleString('es-PY', { maximumFractionDigits: 3 });
    }
    case 'fecha': return ticketFmtFecha(valor);
    case 'fechahora': return ticketFmtFechaHora(valor);
    default: return String(valor);
  }
}

/** Reemplaza `{{clave}}` y `{{clave|formato}}` en un texto libre. */
export function interpolar(texto: string, leer: (clave: string) => any): string {
  return String(texto || '').replace(/\{\{\s*([\w.]+)\s*(?:\|\s*(\w+)\s*)?\}\}/g, (_m, clave, fmt) =>
    formatear(leer(clave), fmt as FormatoValor));
}

export function cumpleCondicion(cond: CondicionBloque | undefined, leer: (clave: string) => any): boolean {
  if (!cond || !cond.variable) return true;
  const v = leer(cond.variable);
  const vacio = v === null || v === undefined || v === '' || v === false || v === 0
    || (Array.isArray(v) && v.length === 0);
  switch (cond.op) {
    case 'vacio': return vacio;
    case 'novacio': return !vacio;
    case '=': return String(v ?? '') === String(cond.valor ?? '');
    case '!=': return String(v ?? '') !== String(cond.valor ?? '');
    default: return true;
  }
}

/** Reparte el ancho (en columnas de impresora) según los % de cada columna. */
export function repartirAnchos(porcentajes: number[], width: number): number[] {
  const total = porcentajes.reduce((a, p) => a + Math.max(0, Number(p) || 0), 0) || 1;
  const crudos = porcentajes.map(p => (Math.max(0, Number(p) || 0) / total) * width);
  const anchos = crudos.map(Math.floor);
  let resto = width - anchos.reduce((a, b) => a + b, 0);
  // El sobrante va a las columnas con mayor parte fraccionaria.
  const orden = crudos.map((c, i) => ({ i, f: c - Math.floor(c) })).sort((a, b) => b.f - a.f);
  for (let k = 0; resto > 0 && orden.length; k = (k + 1) % orden.length, resto--) anchos[orden[k].i]++;
  return anchos;
}

/** Corta un texto en renglones de `ancho` caracteres (por palabras). */
export function envolver(texto: string, ancho: number): string[] {
  const out: string[] = [];
  for (const parrafo of String(texto || '').split('\n')) {
    let linea = '';
    for (const palabra of parrafo.split(/\s+/).filter(Boolean)) {
      let p = palabra;
      while (p.length > ancho) {
        if (linea) { out.push(linea); linea = ''; }
        out.push(p.slice(0, ancho));
        p = p.slice(ancho);
      }
      if (!linea) linea = p;
      else if (linea.length + 1 + p.length <= ancho) linea += ' ' + p;
      else { out.push(linea); linea = p; }
    }
    out.push(linea);
  }
  return out;
}

function anchoTexto(size: string | undefined, width: number): number {
  return size === 'wide' || size === 'big' ? Math.floor(width / 2) : width;
}

function textoEnLineas(texto: string, width: number, opts: {
  align?: AlineacionBloque; bold?: boolean; size?: any; invert?: boolean; underline?: boolean;
}): TicketLine[] {
  const ancho = anchoTexto(opts.size, width);
  return envolver(sanitizarParaTicket(texto), ancho).map(t => ticketText(t, {
    align: opts.align || 'L',
    ...(opts.bold ? { bold: true } : {}),
    ...(opts.size && opts.size !== 'normal' ? { size: opts.size } : {}),
    ...(opts.invert ? { invert: true } : {}),
    ...(opts.underline ? { underline: true } : {}),
  }));
}

/** Rinde un bloque. `leer` resuelve variables (del documento o de la fila). */
export function renderBloque(
  b: BloqueTicket,
  ctx: ContextoTicket,
  secciones: SeccionesTicket,
  width: number,
  opts: { logoPath?: string | null } = {},
): TicketLine[] {
  const leer = (clave: string) => leerVariable(ctx, clave);
  if (!cumpleCondicion(b.condicion, leer)) return [];
  switch (b.tipo) {
    case 'seccion':
      return secciones[b.seccion] || [];
    case 'texto':
      return textoEnLineas(interpolar(b.texto, leer), width, b);
    case 'variable': {
      const valor = formatear(leer(b.variable), b.formato);
      if (b.estilo === 'linea' || !b.etiqueta) {
        const t = b.etiqueta ? `${b.etiqueta} ${valor}` : valor;
        return textoEnLineas(t, width, { align: b.align, bold: b.bold });
      }
      return [ticketKv(b.etiqueta, valor, !!b.bold)];
    }
    case 'totales':
      return (b.filas || []).map(f => ticketKv(f.etiqueta, formatear(leer(f.variable), f.formato || 'monto'), !!f.bold));
    case 'lista': {
      const filas = ctx.listas[b.lista] || [];
      const cols = b.columnas || [];
      if (!cols.length) return [];
      const anchos = repartirAnchos(cols.map(c => c.ancho), width);
      const out: TicketLine[] = [];
      if (b.encabezado) {
        out.push(ticketColumns(cols.map((c, i) => ({ text: (c.titulo || '').toUpperCase(), width: anchos[i], align: c.align || 'L' }))));
        out.push(ticketSeparador('-'));
      }
      for (const fila of filas) {
        const leerFila = (clave: string) =>
          Object.prototype.hasOwnProperty.call(fila, clave) ? fila[clave] : leer(clave);
        out.push(ticketColumns(cols.map((c, i) => ({
          text: formatear(leerFila(c.campo), c.formato), width: anchos[i], align: c.align || 'L',
        }))));
        for (const s of b.sublineas || []) {
          const v = leerFila(s.campo);
          const valores = Array.isArray(v) ? v : (v === null || v === undefined || v === '' ? [] : [v]);
          for (const item of valores) {
            for (const t of envolver(sanitizarParaTicket(`${s.prefijo ?? '  '}${String(item)}`), width)) {
              out.push(ticketText(t, { align: 'L' }));
            }
          }
        }
      }
      return out;
    }
    case 'separador':
      return [ticketSeparador((b.caracter || '-').slice(0, 1))];
    case 'espacio':
      return [ticketBlank(Math.min(10, Math.max(1, Number(b.lineas) || 1)))];
    case 'qr': {
      const dato = interpolar(b.dato, leer);
      if (!dato) return [];
      return [{ type: 'qr', data: dato, size: Math.min(8, Math.max(1, Number(b.tamano) || 6)) }];
    }
    case 'imagen':
      // En ESC/POS solo sale el logo de la empresa (ya está en disco). Una
      // imagen subida se imprime en modo IMAGEN, que la rasteriza junto al resto.
      if (b.origen === 'logo' && opts.logoPath) return [{ type: 'image', path: opts.logoPath }];
      return [];
    case 'corte':
      return [ticketCut()];
    case 'beep':
      return [ticketBeep()];
    default:
      return [];
  }
}

/** Definición completa → líneas, en el orden de la lista. */
export function renderDiseno(
  def: DefinicionDiseno,
  ctx: ContextoTicket,
  secciones: SeccionesTicket,
  width: number,
  opts: { logoPath?: string | null } = {},
): TicketLine[] {
  const out: TicketLine[] = [];
  for (const b of def.bloques || []) out.push(...renderBloque(b, ctx, secciones, width, opts));
  return out;
}
