/**
 * Punto único donde un ticket de fábrica se cambia por el diseño del usuario
 * (PLAN-disenador-tickets §6 y §12).
 *
 * Garantías:
 *  - sin diseño activo devuelve las MISMAS líneas de fábrica (mismo array);
 *  - cualquier error del diseño (JSON roto, render que falla, imagen que no
 *    llega en 8 s) se loguea y devuelve fábrica: la cocina nunca se queda sin
 *    comanda por un diseño mal hecho;
 *  - en IMAGEN con una impresora que solo recibe texto (fallback CUPS) se
 *    imprime el mismo diseño por ESC/POS en lista.
 */
import { AsyncLocalStorage } from 'async_hooks';
import type { DataSource } from 'typeorm';
import type { DefinicionDiseno, TipoDocumentoTicket } from '../../../src/app/database/entities/sistema/ticket-diseno.model';
import type { TicketLine } from '../ticket.utils';
import { ContextoTicket, SeccionesTicket, renderDiseno } from './render-escpos';
import { flujoAHtml, libreAHtml, archivoADataUrl } from './render-html';

export interface DisenoActivo {
  id: number;
  tipoDocumento: TipoDocumentoTicket;
  impresoraId: number | null;
  modo: 'ESCPOS' | 'IMAGEN';
  layout: 'FLUJO' | 'LIBRE';
  definicion: DefinicionDiseno;
}

// ─── Caché de diseños activos (TTL 30 s, auditoría §12.4) ───────────────────

const TTL_MS = 30_000;
let cache: { hasta: number; disenos: DisenoActivo[] } | null = null;

export function invalidarCacheDisenos(): void { cache = null; }

async function disenosActivos(ds: DataSource): Promise<DisenoActivo[]> {
  if (cache && cache.hasta > Date.now()) return cache.disenos;
  let filas: any[] = [];
  try {
    filas = await ds.getRepository('TicketDiseno').find({ where: { activo: true } });
  } catch (e) {
    // Base sin migrar todavía (o tabla inexistente): todo sale de fábrica.
    console.warn('[ticket-disenos] no pude leer los diseños, uso fábrica:', (e as any)?.message || e);
    filas = [];
  }
  const disenos: DisenoActivo[] = [];
  for (const f of filas) {
    try {
      disenos.push({
        id: f.id, tipoDocumento: f.tipoDocumento, impresoraId: f.impresoraId ?? null,
        modo: f.modo === 'IMAGEN' ? 'IMAGEN' : 'ESCPOS', layout: f.layout === 'LIBRE' ? 'LIBRE' : 'FLUJO',
        definicion: JSON.parse(f.definicion),
      });
    } catch (e) {
      console.warn(`[ticket-disenos] diseño #${f.id} con JSON roto, se ignora`);
    }
  }
  cache = { hasta: Date.now() + TTL_MS, disenos };
  return disenos;
}

/** Impresora → tipo → fábrica (null). */
export function elegirDiseno(disenos: DisenoActivo[], tipo: TipoDocumentoTicket, impresoraId?: number | null): DisenoActivo | null {
  const delTipo = disenos.filter(d => d.tipoDocumento === tipo);
  return (impresoraId != null && delTipo.find(d => d.impresoraId === impresoraId))
    || delTipo.find(d => d.impresoraId == null)
    || null;
}

export async function resolverDiseno(ds: DataSource, tipo: TipoDocumentoTicket, impresoraId?: number | null): Promise<DisenoActivo | null> {
  return elegirDiseno(await disenosActivos(ds), tipo, impresoraId);
}

// ─── Render a imagen (inyectable para tests) ────────────────────────────────

export type RenderPng = (html: string, widthPx: number) => Promise<Buffer>;
let renderPngImpl: RenderPng | null = null;

/** Solo tests: reemplaza la ventana offscreen. */
export function __setRenderPngForTests(fn: RenderPng | null): void { renderPngImpl = fn; }

async function renderPng(html: string, widthPx: number): Promise<Buffer> {
  if (renderPngImpl) return renderPngImpl(html, widthPx);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { renderHtmlTicketAPng } = require('./render-imagen');
  return renderHtmlTicketAPng(html, widthPx);
}

export const TIMEOUT_IMAGEN_MS = 8000;

function conTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`render de imagen: más de ${ms} ms`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/** La impresora solo recibe texto plano (fallback CUPS de ticket.utils). */
export function impresoraSoloTexto(printer: any): boolean {
  return !!(printer && printer.connectionType === 'usb' && typeof printer.address === 'string' && printer.address.startsWith('ticket-'));
}

/** Logo de la empresa en disco (el mismo que usa el encabezado de fábrica). */
function logoDeSecciones(secciones: SeccionesTicket): string | null {
  for (const lines of Object.values(secciones)) {
    for (const l of lines) if (l.type === 'image') return l.path;
  }
  return null;
}

// ─── Captura para la vista previa ───────────────────────────────────────────
//
// La vista previa necesita lo mismo que arma cada builder con un documento
// real (contexto + secciones). En vez de duplicar los builders, se corre la
// función de impresión dentro de `capturarMuestra`: al llegar a
// `aplicarDiseno` se guarda lo armado y se corta con `CapturaTicket`, ANTES de
// mandar nada a la impresora y antes de registrar ninguna impresión.

export class CapturaTicket extends Error {
  constructor(public muestra: { ctx: ContextoTicket; secciones: SeccionesTicket; lines: TicketLine[]; width: number }) {
    super('captura de ticket para vista previa');
  }
}
const captura = new AsyncLocalStorage<{ tipo: TipoDocumentoTicket }>();

export async function capturarMuestra(
  tipo: TipoDocumentoTicket,
  fn: () => Promise<any>,
): Promise<{ ctx: ContextoTicket; secciones: SeccionesTicket; lines: TicketLine[]; width: number } | null> {
  try {
    await captura.run({ tipo }, fn);
  } catch (e) {
    if (e instanceof CapturaTicket) return e.muestra;
    throw e;
  }
  return null;
}

/** Contadores para los tests (cuántas veces salió un diseño y cuántas cayó a fábrica). */
export const estadisticasAplicar = { disenosAplicados: 0, fallbacks: 0 };

export interface AplicarOpts {
  /** Ruta del logo para el bloque «logo» (si no, se toma del encabezado de fábrica). */
  logoPath?: string | null;
}

/**
 * Devuelve las líneas a imprimir: las de fábrica, las del diseño, o una sola
 * línea `imageBuffer` con el ticket entero rasterizado.
 */
export async function aplicarDiseno(
  ds: DataSource,
  tipo: TipoDocumentoTicket,
  printer: any,
  width: number,
  ctx: ContextoTicket,
  secciones: SeccionesTicket,
  lineasFabrica: TicketLine[],
  opts: AplicarOpts = {},
): Promise<TicketLine[]> {
  const cap = captura.getStore();
  if (cap && cap.tipo === tipo) throw new CapturaTicket({ ctx, secciones, lines: lineasFabrica, width });
  let diseno: DisenoActivo | null = null;
  try {
    diseno = await resolverDiseno(ds, tipo, printer?.id ?? null);
  } catch (e) {
    console.warn('[ticket-disenos] error resolviendo diseño, uso fábrica:', e);
    return lineasFabrica;
  }
  if (!diseno) return lineasFabrica;
  try {
    const out = await lineasDeDiseno(diseno, printer, width, ctx, secciones, opts);
    estadisticasAplicar.disenosAplicados++;
    return out;
  } catch (e: any) {
    estadisticasAplicar.fallbacks++;
    console.error(`[ticket-disenos] el diseño #${diseno.id} (${tipo}) falló, imprimo fábrica:`, e?.message || e);
    return lineasFabrica;
  }
}

export async function lineasDeDiseno(
  diseno: Pick<DisenoActivo, 'modo' | 'layout' | 'definicion'>,
  printer: any,
  width: number,
  ctx: ContextoTicket,
  secciones: SeccionesTicket,
  opts: AplicarOpts = {},
): Promise<TicketLine[]> {
  const logoPath = opts.logoPath ?? logoDeSecciones(secciones);
  const escpos = () => renderDiseno(diseno.definicion, ctx, secciones, width, { logoPath });
  if (diseno.modo !== 'IMAGEN') return escpos();
  if (impresoraSoloTexto(printer)) {
    console.warn('[ticket-disenos] impresora de solo texto: el diseño en imagen sale por ESC/POS en lista');
    return escpos();
  }
  const html = htmlDeDiseno(diseno, width, ctx, secciones, logoPath);
  const png = await conTimeout(renderPng(html, width <= 32 ? 384 : 576), TIMEOUT_IMAGEN_MS);
  if (!png || !png.length) throw new Error('render de imagen vacío');
  // Lo mismo que hará `printImageBuffer`: si el PNG no se decodifica, que
  // falle acá (y salga fábrica) y no en la impresora con el papel en blanco.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('pngjs').PNG.sync.read(png);
  return [{ type: 'imageBuffer', png }];
}

export function htmlDeDiseno(
  diseno: Pick<DisenoActivo, 'layout' | 'definicion'>,
  width: number,
  ctx: ContextoTicket,
  secciones: SeccionesTicket,
  logoPath?: string | null,
): string {
  const logo = archivoADataUrl(logoPath ?? logoDeSecciones(secciones));
  return diseno.layout === 'LIBRE'
    ? libreAHtml(diseno.definicion, ctx, secciones, width, { logo, logoPath })
    : flujoAHtml(diseno.definicion, ctx, secciones, width, { logo, logoPath });
}
