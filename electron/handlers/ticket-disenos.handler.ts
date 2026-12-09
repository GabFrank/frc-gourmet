/**
 * IPC del diseñador de tickets (PLAN-disenador-tickets §7).
 *
 * Todo pasa por TICKETS_DISENAR. Guardar y activar validan la definición con
 * el catálogo (secciones obligatorias incluidas) y dejan registro en
 * `ticket_disenos_historial`. Cada cambio invalida la caché de diseños activos.
 */
import { ipcMain } from 'electron';
import type { DataSource } from 'typeorm';
import { TicketDiseno } from '../../src/app/database/entities/sistema/ticket-diseno.entity';
import { TicketDisenoHistorial } from '../../src/app/database/entities/sistema/ticket-diseno-historial.entity';
import {
  DefinicionDiseno, LayoutDiseno, ModoDiseno, TIPOS_DOCUMENTO_TICKET, TipoDocumentoTicket, validarDiseno,
} from '../../src/app/database/entities/sistema/ticket-diseno.model';
import { Printer } from '../../src/app/database/entities/printer.entity';
import type { Usuario } from '../../src/app/database/entities/personas/usuario.entity';
import { ensurePermission } from '../utils/auth.utils';
import { catalogoCompleto, catalogoDe } from '../utils/ticket-disenos/catalogo';
import { invalidarCacheDisenos, lineasDeDiseno, htmlDeDiseno, impresoraSoloTexto } from '../utils/ticket-disenos/aplicar';
import { ContextoTicket, SeccionesTicket } from '../utils/ticket-disenos/render-escpos';
import { lineasAHtml } from '../utils/ticket-disenos/render-html';
import { muestraDeEjemplo } from '../utils/ticket-disenos/muestras';
import { TicketLine, printTicketSpec, printerWidthToChars, ticketText } from '../utils/ticket.utils';

type GetCurrentUser = () => Usuario | null;

const PERMISO = 'TICKETS_DISENAR';

/** Datos para la vista previa: lo que arma el builder con un documento real. */
export interface MuestraTicket { ctx: ContextoTicket; secciones: SeccionesTicket; lines: TicketLine[] }
export type GeneradorMuestra = (ds: DataSource, width: number) => Promise<MuestraTicket | null>;

const generadores = new Map<TipoDocumentoTicket, GeneradorMuestra>();

/** Los builders registran cómo armar una muestra con el último documento real. */
export function registrarGeneradorMuestra(tipo: TipoDocumentoTicket, fn: GeneradorMuestra): void {
  generadores.set(tipo, fn);
}

/** Muestra de ejemplo: variables con su `ejemplo` y cada sección como un rótulo. */
export function muestraEjemplo(tipo: TipoDocumentoTicket): MuestraTicket {
  const cat = catalogoDe(tipo);
  const vars: Record<string, any> = {};
  for (const v of cat.variables) {
    const valor = v.ejemplo ?? (v.formato === 'monto' ? 150000 : v.formato === 'fecha' || v.formato === 'fechahora' ? new Date() : v.etiqueta.toUpperCase());
    // Las claves con punto se guardan anidadas, como en el contexto real.
    const partes = v.clave.split('.');
    let cur = vars;
    partes.slice(0, -1).forEach((p) => { cur = cur[p] = cur[p] || {}; });
    cur[partes[partes.length - 1]] = valor;
  }
  const listas: Record<string, any[]> = {};
  for (const l of cat.listas) {
    listas[l.clave] = [1, 2].map((n) => Object.fromEntries(l.campos.map((c) => [c.clave,
      c.formato === 'monto' ? 25000 * n : c.formato === 'cantidad' ? n : c.formato === 'fecha' ? new Date() : `${c.etiqueta.toUpperCase()} ${n}`])));
  }
  const secciones: SeccionesTicket = {};
  for (const s of cat.secciones) secciones[s.clave] = [ticketText(`[ ${s.etiqueta.toUpperCase()} ]`, { align: 'C' })];
  return { ctx: { vars, listas }, secciones, lines: Object.values(secciones).flat() };
}

function validar(tipo: string, modo: string, layout: string, def: any): { tipo: TipoDocumentoTicket; modo: ModoDiseno; layout: LayoutDiseno; def: DefinicionDiseno } {
  if (!(TIPOS_DOCUMENTO_TICKET as readonly string[]).includes(tipo)) throw new Error(`Tipo de ticket desconocido: ${tipo}`);
  if (modo !== 'ESCPOS' && modo !== 'IMAGEN') throw new Error('Modo inválido');
  if (layout !== 'FLUJO' && layout !== 'LIBRE') throw new Error('Armado inválido');
  const definicion: DefinicionDiseno = typeof def === 'string' ? JSON.parse(def) : def;
  const errores = validarDiseno(definicion, catalogoDe(tipo as TipoDocumentoTicket), modo, layout);
  if (errores.length) throw new Error(errores.join(' '));
  return { tipo: tipo as TipoDocumentoTicket, modo, layout, def: definicion };
}

async function registrarHistorial(ds: DataSource, d: TicketDiseno, accion: string, user: Usuario | null, anterior?: string | null) {
  await ds.getRepository(TicketDisenoHistorial).save(ds.getRepository(TicketDisenoHistorial).create({
    disenoId: d.id, tipoDocumento: d.tipoDocumento, accion, usuarioId: (user as any)?.id ?? null,
    definicionAnterior: anterior ?? null,
  }));
}

export async function muestraPara(
  ds: DataSource, tipo: TipoDocumentoTicket, width: number, opts: { soloReal?: boolean } = {},
): Promise<{ muestra: MuestraTicket; ejemplo: 'REAL' | 'EJEMPLO' | 'ROTULOS' }> {
  const gen = generadores.get(tipo);
  if (gen) {
    try {
      const m = await gen(ds, width);
      if (m) return { muestra: m, ejemplo: 'REAL' };
    } catch (e) {
      console.warn(`[ticket-disenos] no pude armar la muestra real de ${tipo}:`, (e as any)?.message || e);
    }
  }
  if (opts.soloReal) return { muestra: muestraEjemplo(tipo), ejemplo: 'ROTULOS' };
  // Sin documentos reales: el ticket completo de ejemplo (datos ficticios).
  const ej = muestraDeEjemplo(tipo, width);
  if (ej) return { muestra: { ...ej, lines: Object.values(ej.secciones).flat() }, ejemplo: 'EJEMPLO' };
  return { muestra: muestraEjemplo(tipo), ejemplo: 'ROTULOS' };
}

export function registerTicketDisenosHandlers(dataSource: DataSource, getCurrentUser: GetCurrentUser) {
  const repo = () => dataSource.getRepository(TicketDiseno);

  ipcMain.handle('ticket-disenos-catalogo', async () => {
    await ensurePermission(dataSource, getCurrentUser, PERMISO);
    return catalogoCompleto();
  });

  ipcMain.handle('ticket-disenos-list', async (_e, params: { tipoDocumento?: string } = {}) => {
    await ensurePermission(dataSource, getCurrentUser, PERMISO);
    return repo().find({
      where: params?.tipoDocumento ? { tipoDocumento: params.tipoDocumento as any } : {},
      relations: ['impresora'],
      order: { tipoDocumento: 'ASC', id: 'ASC' },
    });
  });

  ipcMain.handle('ticket-disenos-get', async (_e, params: { id: number }) => {
    await ensurePermission(dataSource, getCurrentUser, PERMISO);
    return repo().findOne({ where: { id: params.id }, relations: ['impresora'] });
  });

  ipcMain.handle('ticket-disenos-save', async (_e, p: {
    id?: number; tipoDocumento: string; nombre: string; impresoraId?: number | null;
    modo: string; layout: string; definicion: any;
  }) => {
    const user = await ensurePermission(dataSource, getCurrentUser, PERMISO);
    const v = validar(p.tipoDocumento, p.modo, p.layout, p.definicion);
    const nombre = String(p.nombre || '').trim().slice(0, 80);
    if (!nombre) throw new Error('El diseño necesita un nombre.');
    const impresoraId = p.impresoraId ? Number(p.impresoraId) : null;
    if (impresoraId && !(await dataSource.getRepository(Printer).findOne({ where: { id: impresoraId } }))) {
      throw new Error('La impresora elegida no existe.');
    }
    const json = JSON.stringify(v.def);
    if (p.id) {
      const actual = await repo().findOne({ where: { id: p.id } });
      if (!actual) throw new Error('El diseño no existe.');
      if (actual.tipoDocumento !== v.tipo) throw new Error('No se puede cambiar el tipo de un diseño.');
      const anterior = actual.definicion;
      if (actual.activo && impresoraId !== (actual.impresoraId ?? null)) {
        // Cambia de impresora estando activo: respetar «uno activo por par».
        await desactivarOtros(v.tipo, impresoraId, actual.id);
      }
      Object.assign(actual, { nombre, impresoraId, modo: v.modo, layout: v.layout, definicion: json, updatedBy: user });
      const guardado = await repo().save(actual);
      await registrarHistorial(dataSource, guardado, 'EDITAR', user, anterior);
      invalidarCacheDisenos();
      return guardado;
    }
    const nuevo = await repo().save(repo().create({
      tipoDocumento: v.tipo, nombre, impresoraId, modo: v.modo, layout: v.layout, definicion: json,
      activo: false, version: 1, createdBy: user, updatedBy: user,
    }));
    await registrarHistorial(dataSource, nuevo, 'CREAR', user);
    return nuevo;
  });

  async function desactivarOtros(tipo: string, impresoraId: number | null, exceptoId: number, mgr = dataSource.manager) {
    const qb = mgr.createQueryBuilder().update(TicketDiseno).set({ activo: false })
      .where('tipo_documento = :tipo AND activo = :act AND id <> :id', { tipo, act: true, id: exceptoId });
    if (impresoraId == null) qb.andWhere('impresora_id IS NULL');
    else qb.andWhere('impresora_id = :imp', { imp: impresoraId });
    await qb.execute();
  }

  ipcMain.handle('ticket-disenos-activar', async (_e, params: { id: number }) => {
    const user = await ensurePermission(dataSource, getCurrentUser, PERMISO);
    const d = await repo().findOne({ where: { id: params.id } });
    if (!d) throw new Error('El diseño no existe.');
    validar(d.tipoDocumento, d.modo, d.layout, d.definicion); // por si el catálogo cambió
    await dataSource.transaction(async (mgr) => {
      await desactivarOtros(d.tipoDocumento, d.impresoraId ?? null, d.id, mgr);
      await mgr.update(TicketDiseno, { id: d.id }, { activo: true, updatedBy: user } as any);
    });
    await registrarHistorial(dataSource, d, 'ACTIVAR', user);
    invalidarCacheDisenos();
    return { ok: true };
  });

  ipcMain.handle('ticket-disenos-desactivar', async (_e, params: { id: number }) => {
    const user = await ensurePermission(dataSource, getCurrentUser, PERMISO);
    const d = await repo().findOne({ where: { id: params.id } });
    if (!d) throw new Error('El diseño no existe.');
    await repo().update({ id: d.id }, { activo: false, updatedBy: user } as any);
    await registrarHistorial(dataSource, d, 'DESACTIVAR', user);
    invalidarCacheDisenos();
    return { ok: true };
  });

  ipcMain.handle('ticket-disenos-delete', async (_e, params: { id: number }) => {
    const user = await ensurePermission(dataSource, getCurrentUser, PERMISO);
    const d = await repo().findOne({ where: { id: params.id } });
    if (!d) return { ok: true };
    await registrarHistorial(dataSource, d, 'BORRAR', user, d.definicion);
    await repo().delete({ id: d.id });
    invalidarCacheDisenos();
    return { ok: true };
  });

  ipcMain.handle('ticket-disenos-historial', async (_e, params: { disenoId: number }) => {
    await ensurePermission(dataSource, getCurrentUser, PERMISO);
    return dataSource.getRepository(TicketDisenoHistorial).find({
      where: { disenoId: params.disenoId }, relations: ['usuario'], order: { id: 'DESC' }, take: 100,
    });
  });

  ipcMain.handle('ticket-disenos-preview', async (_e, p: {
    tipoDocumento: string; modo: string; layout: string; definicion: any; width?: number;
  }) => {
    await ensurePermission(dataSource, getCurrentUser, PERMISO);
    const width = Number(p.width) <= 32 ? 32 : 48;
    const tipo = p.tipoDocumento as TipoDocumentoTicket;
    const advertencias: string[] = [];
    let def: DefinicionDiseno;
    try {
      def = validar(p.tipoDocumento, p.modo, p.layout, p.definicion).def;
    } catch (e: any) {
      advertencias.push(e?.message || String(e));
      def = typeof p.definicion === 'string' ? JSON.parse(p.definicion) : p.definicion;
    }
    const { muestra, ejemplo } = await muestraPara(dataSource, tipo, width);
    const diseno = { modo: p.modo as ModoDiseno, layout: p.layout as LayoutDiseno, definicion: def };
    let html: string;
    if (p.modo === 'IMAGEN') {
      html = htmlDeDiseno(diseno, width, muestra.ctx, muestra.secciones);
      advertencias.push('En modo imagen el ticket tarda más en salir; en impresoras de solo texto sale como texto.');
    } else {
      const lines = await lineasDeDiseno({ ...diseno, layout: 'FLUJO' }, null, width, muestra.ctx, muestra.secciones);
      html = lineasAHtml(lines, width);
    }
    return { html, ejemplo, advertencias };
  });

  ipcMain.handle('ticket-disenos-imprimir-prueba', async (_e, p: {
    tipoDocumento: string; modo: string; layout: string; definicion: any; printerId: number;
  }) => {
    await ensurePermission(dataSource, getCurrentUser, PERMISO);
    const v = validar(p.tipoDocumento, p.modo, p.layout, p.definicion);
    const printer = await dataSource.getRepository(Printer).findOne({ where: { id: p.printerId } });
    if (!printer) return { ok: false, error: 'La impresora no existe.' };
    const width = printerWidthToChars(printer.width);
    const { muestra } = await muestraPara(dataSource, v.tipo, width);
    const lines = await lineasDeDiseno({ modo: v.modo, layout: v.layout, definicion: v.def }, printer, width, muestra.ctx, muestra.secciones);
    const res = await printTicketSpec(printer, {
      printerWidth: width,
      lines: [ticketText('*** PRUEBA DE DISEÑO ***', { align: 'C', bold: true }), ...lines],
      cutAtEnd: true,
    });
    return { ...res, soloTexto: impresoraSoloTexto(printer) };
  });
}
