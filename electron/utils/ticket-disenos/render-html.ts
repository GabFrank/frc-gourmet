/**
 * Ticket → HTML autocontenido, para la vista previa del diseñador y para el
 * modo IMAGEN (la ventana offscreen lo rasteriza a PNG).
 *
 * Seguridad (auditoría del plan §12.2): todo texto se escapa, la página lleva
 * una CSP que no deja cargar nada de afuera (solo imágenes `data:`) y no hay
 * scripts. Las imágenes van siempre inline en base64.
 *
 * Medidas: 12 px por carácter, así 32 columnas = 384 px (58 mm) y 48 = 576 px
 * (80 mm), el ancho real del cabezal de 203 dpi.
 */
import * as fs from 'fs';
import type { BloqueTicket, DefinicionDiseno } from '../../../src/app/database/entities/sistema/ticket-diseno.model';
import { FUENTES_IMAGEN, TAMANO_PX_MAX, TAMANO_PX_MIN, pxPapel, tieneLetraPropia } from '../../../src/app/database/entities/sistema/ticket-diseno.model';
import type { TicketLine } from '../ticket.utils';
import {
  ContextoTicket, SeccionesTicket, cumpleCondicion, formatear, interpolar, leerVariable, renderBloque,
} from './render-escpos';

const PX_CHAR = 12;
const FONT_PX = 20; // monoespaciada: 0,6 em ≈ 12 px

export function esc(s: any): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

/** Solo data URLs de imagen; cualquier otra cosa se descarta. */
export function dataUrlSegura(u: string | null | undefined): string | null {
  return u && /^data:image\/(png|jpe?g|gif|bmp);base64,[A-Za-z0-9+/=\s]+$/.test(u) ? u.replace(/\s/g, '') : null;
}

export function archivoADataUrl(p: string | null | undefined): string | null {
  if (!p) return null;
  try {
    const ext = p.toLowerCase().endsWith('.png') ? 'png' : 'jpeg';
    return `data:image/${ext};base64,${fs.readFileSync(p).toString('base64')}`;
  } catch { return null; }
}

function lineaHtml(l: TicketLine, width: number, logo: string | null): string {
  const fila = (txt: string, extra = '') => `<div class="l"${extra}>${esc(txt) || '&nbsp;'}</div>`;
  switch (l.type) {
    case 'text': {
      const cls = ['l', `a${l.align || 'L'}`, l.bold ? 'b' : '', l.underline ? 'u' : '', l.invert ? 'i' : '', l.size && l.size !== 'normal' ? `s-${l.size}` : '']
        .filter(Boolean).join(' ');
      return `<div class="${cls}">${esc(l.text) || '&nbsp;'}</div>`;
    }
    case 'separator': return fila((l.char || '-').repeat(width));
    case 'blank': return Array.from({ length: l.count || 1 }, () => fila('')).join('');
    case 'kv': {
      const pad = Math.max(1, width - l.key.length - l.value.length);
      return `<div class="l${l.bold ? ' b' : ''}">${esc(l.key + ' '.repeat(pad) + l.value)}</div>`;
    }
    case 'columns': {
      const out = l.cols.map((c) => {
        const t = String(c.text || '').slice(0, c.width);
        const pad = c.width - t.length;
        if (c.align === 'R') return ' '.repeat(pad) + t;
        if (c.align === 'C') return ' '.repeat(Math.floor(pad / 2)) + t + ' '.repeat(Math.ceil(pad / 2));
        return t + ' '.repeat(pad);
      }).join('');
      return fila(out);
    }
    case 'qr': return `<div class="qr">[ QR: ${esc(l.data.slice(0, 40))} ]</div>`;
    case 'image': {
      const src = archivoADataUrl(l.path) || logo;
      return src ? `<div class="img"><img src="${src}"></div>` : '';
    }
    case 'cut': return '<div class="cut"></div>';
    default: return '';
  }
}

function pagina(width: number, cuerpo: string, alto?: number): string {
  const px = pxPapel(width);
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<style>
  html,body{margin:0;padding:0;background:#fff;color:#000}
  body{width:${px}px;font-family:"DejaVu Sans Mono","Courier New",monospace;font-size:${FONT_PX}px;line-height:1.25}
  .p{position:relative;width:${px}px;${alto ? `height:${alto}px;` : ''}overflow:hidden}
  .l{white-space:pre;overflow:hidden}
  .aC{text-align:center}.aR{text-align:right}.b{font-weight:bold}.u{text-decoration:underline}
  .i{background:#000;color:#fff}
  .s-tall{transform:scaleY(2);transform-origin:top;margin-bottom:1.25em}
  .s-wide{letter-spacing:${PX_CHAR}px}
  .s-big{font-size:${FONT_PX * 2}px;line-height:1.2}
  .img{text-align:center}.img img{max-width:100%}
  .qr{text-align:center;border:2px dashed #000;margin:6px auto;width:60%;padding:18px 0}
  .cut{border-top:2px dashed #999;margin:8px 0}
  .abs{position:absolute;overflow:hidden}
</style></head><body><div class="p">${cuerpo}</div></body></html>`;
}

/**
 * Bloque de texto o variable con letra propia (solo modo imagen): un párrafo con
 * esa fuente, tamaño y cursiva, que corta las líneas solo según el ancho real.
 * La fuente sale de la lista cerrada FUENTES_IMAGEN (nunca del texto del usuario)
 * y el tamaño se acota, así que no se puede inyectar CSS.
 */
export function bloqueConLetraHtml(b: any, ctx: ContextoTicket): string {
  const leer = (clave: string) => leerVariable(ctx, clave);
  if (!cumpleCondicion(b.condicion, leer)) return '';
  const texto = b.tipo === 'texto'
    ? interpolar(b.texto || '', leer)
    : [b.etiqueta, formatear(leer(b.variable), b.formato)].filter((x) => x != null && x !== '').join(b.estilo === 'linea' ? ' ' : ': ');
  if (!texto) return '';
  const fuente = (FUENTES_IMAGEN[b.fuente] || FUENTES_IMAGEN['mono']).css;
  const px = Math.min(TAMANO_PX_MAX, Math.max(TAMANO_PX_MIN, Math.round(Number(b.tamanoPx) || FONT_PX)));
  const estilo = [
    `font-family:${fuente}`, `font-size:${px}px`, 'line-height:1.2', 'white-space:pre-wrap', 'overflow-wrap:anywhere',
    `text-align:${b.align === 'C' ? 'center' : b.align === 'R' ? 'right' : 'left'}`,
    b.bold ? 'font-weight:bold' : '', b.cursiva ? 'font-style:italic' : '', b.underline ? 'text-decoration:underline' : '',
    b.invert ? 'background:#000;color:#fff' : '',
  ].filter(Boolean).join(';');
  return `<div class="letra" style="${estilo}">${esc(texto)}</div>`;
}

/** Armado en lista: las mismas líneas que saldrían por ESC/POS, dibujadas. */
export function lineasAHtml(lines: TicketLine[], width: number, opts: { logo?: string | null } = {}): string {
  return pagina(width, lines.map((l) => lineaHtml(l, width, opts.logo ?? null)).join(''));
}

/**
 * Lienzo libre (solo IMAGEN): cada bloque en su caja x/y/w. Dentro de la caja,
 * el bloque se dibuja con las líneas del motor ESC/POS, a la cantidad de
 * columnas que entran en su ancho.
 */
export function libreAHtml(
  def: DefinicionDiseno, ctx: ContextoTicket, secciones: SeccionesTicket, width: number,
  opts: { logo?: string | null; logoPath?: string | null } = {},
): string {
  const px = pxPapel(width);
  let alto = def.altoLibre || 0;
  const cajas: string[] = [];
  for (const b of def.bloques as BloqueTicket[]) {
    const pos = b.pos || { x: 0, y: 0, w: px };
    const w = Math.max(PX_CHAR * 4, Math.min(px, pos.w || px));
    const x = Math.max(0, Math.min(px - PX_CHAR, pos.x || 0));
    const y = Math.max(0, pos.y || 0);
    const cols = Math.max(4, Math.floor(w / PX_CHAR));
    let html: string;
    if (b.tipo === 'imagen') {
      const src = b.origen === 'logo' ? (opts.logo ?? null) : dataUrlSegura(b.base64);
      html = src ? `<img src="${src}" style="width:100%">` : '';
    } else if (tieneLetraPropia(b)) {
      html = bloqueConLetraHtml(b, ctx);
    } else {
      html = renderBloque(b, ctx, secciones, cols, { logoPath: opts.logoPath }).map((l) => lineaHtml(l, cols, opts.logo ?? null)).join('');
    }
    if (!html) continue;
    cajas.push(`<div class="abs" style="left:${x}px;top:${y}px;width:${w}px${pos.h ? `;height:${pos.h}px` : ''}">${html}</div>`);
    alto = Math.max(alto, y + (pos.h || 40));
  }
  return pagina(width, cajas.join(''), Math.min(6000, alto + 24));
}

/** Armado en lista en modo IMAGEN: como ESC/POS, más las imágenes subidas. */
export function flujoAHtml(
  def: DefinicionDiseno, ctx: ContextoTicket, secciones: SeccionesTicket, width: number,
  opts: { logo?: string | null; logoPath?: string | null } = {},
): string {
  const partes: string[] = [];
  for (const b of def.bloques as BloqueTicket[]) {
    if (b.tipo === 'imagen') {
      const src = b.origen === 'logo' ? (opts.logo ?? null) : dataUrlSegura(b.base64);
      const ancho = Math.min(100, Math.max(10, Number(b.ancho) || 100));
      if (src && renderBloque({ ...b, origen: 'logo' } as any, ctx, secciones, width, { logoPath: 'x' }).length) {
        partes.push(`<div class="img"><img src="${src}" style="width:${ancho}%"></div>`);
      }
      continue;
    }
    if (tieneLetraPropia(b)) {
      partes.push(bloqueConLetraHtml(b, ctx));
      continue;
    }
    for (const l of renderBloque(b, ctx, secciones, width, { logoPath: opts.logoPath })) {
      partes.push(lineaHtml(l, width, opts.logo ?? null));
    }
  }
  return pagina(width, partes.join(''));
}
