import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';
import {
  CatalogoTipo,
  DefinicionDiseno,
  LayoutDiseno,
  ModoDiseno,
  TipoDocumentoTicket,
} from '../../../database/entities/sistema/ticket-diseno.model';

/** Fila de `ticket_disenos` tal como la devuelve el handler. */
export interface TicketDisenoRow {
  id: number;
  tipoDocumento: TipoDocumentoTicket;
  nombre: string;
  impresoraId: number | null;
  impresora?: { id: number; name: string } | null;
  activo: boolean;
  modo: ModoDiseno;
  layout: LayoutDiseno;
  definicion: string;
  updatedAt?: string;
}

export interface TicketDisenoGuardar {
  id?: number;
  tipoDocumento: TipoDocumentoTicket;
  nombre: string;
  impresoraId: number | null;
  modo: ModoDiseno;
  layout: LayoutDiseno;
  definicion: DefinicionDiseno;
}

export interface TicketDisenoHistorial {
  id: number;
  accion: string;
  usuario?: { nickname?: string } | null;
  createdAt: string;
}

export interface TicketDisenoPreview {
  html: string;
  ejemplo: 'REAL' | 'EJEMPLO' | 'ROTULOS';
  advertencias: string[];
}

export interface ImpresoraOpcion { id: number; name: string; width?: number }

/**
 * Acceso a los handlers `ticket-disenos-*` del proceso principal por el
 * passthrough genérico `window.api.callIpc` (mismo patrón que imprimir el
 * cierre de caja). Solo existe en la app de escritorio.
 */
@Injectable({ providedIn: 'root' })
export class TicketDisenosService {
  /** Avisa a la lista cuando el editor guarda, activa o borra algo. */
  readonly cambios$ = new Subject<void>();

  private catalogoCache?: Promise<CatalogoTipo[]>;

  private async call<T>(channel: string, params?: any): Promise<T> {
    const api = (window as any).api;
    if (!api?.callIpc) throw new Error('Disponible solo en la aplicación de escritorio.');
    try {
      return await api.callIpc(channel, params);
    } catch (e: any) {
      // ipcRenderer.invoke envuelve el mensaje: "Error invoking remote method 'x': Error: ..."
      const msg = String(e?.message || e || 'Error');
      throw new Error(msg.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, ''));
    }
  }

  catalogo(forzar = false): Promise<CatalogoTipo[]> {
    if (!this.catalogoCache || forzar) {
      this.catalogoCache = this.call<CatalogoTipo[]>('ticket-disenos-catalogo').catch((e) => {
        this.catalogoCache = undefined;
        throw e;
      });
    }
    return this.catalogoCache;
  }

  list(tipoDocumento?: TipoDocumentoTicket): Promise<TicketDisenoRow[]> {
    return this.call('ticket-disenos-list', tipoDocumento ? { tipoDocumento } : {});
  }

  get(id: number): Promise<TicketDisenoRow> {
    return this.call('ticket-disenos-get', { id });
  }

  async save(d: TicketDisenoGuardar): Promise<TicketDisenoRow> {
    const r = await this.call<TicketDisenoRow>('ticket-disenos-save', d);
    this.cambios$.next();
    return r;
  }

  async delete(id: number): Promise<void> {
    await this.call('ticket-disenos-delete', { id });
    this.cambios$.next();
  }

  async activar(id: number): Promise<void> {
    await this.call('ticket-disenos-activar', { id });
    this.cambios$.next();
  }

  /** Desactiva el diseño: ese tipo/impresora vuelve a imprimir el ticket de fábrica. */
  async desactivar(id: number): Promise<void> {
    await this.call('ticket-disenos-desactivar', { id });
    this.cambios$.next();
  }

  historial(disenoId: number): Promise<TicketDisenoHistorial[]> {
    return this.call('ticket-disenos-historial', { disenoId });
  }

  preview(p: {
    tipoDocumento: TipoDocumentoTicket; modo: ModoDiseno; layout: LayoutDiseno;
    definicion: DefinicionDiseno; width: 32 | 48;
  }): Promise<TicketDisenoPreview> {
    return this.call('ticket-disenos-preview', p);
  }

  imprimirPrueba(p: {
    tipoDocumento: TipoDocumentoTicket; modo: ModoDiseno; layout: LayoutDiseno;
    definicion: DefinicionDiseno; printerId: number;
  }): Promise<{ ok: boolean; error?: string }> {
    return this.call('ticket-disenos-imprimir-prueba', p);
  }

  /** Impresoras configuradas (mismo canal que la pantalla Impresoras). */
  async impresoras(): Promise<ImpresoraOpcion[]> {
    const api = (window as any).api;
    if (!api?.getPrinters) return [];
    const list: any[] = (await api.getPrinters()) || [];
    return list
      .filter((p) => p?.id != null)
      .map((p) => ({ id: Number(p.id), name: String(p.name || `Impresora ${p.id}`), width: p.width != null ? Number(p.width) : undefined }));
  }
}
