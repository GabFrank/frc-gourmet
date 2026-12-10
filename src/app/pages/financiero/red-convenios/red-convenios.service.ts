import { Injectable } from '@angular/core';

/** Red de convenios entre empresas (#381): acceso a los handlers `red-convenios-*` (solo escritorio). */
export interface RedClaveEntranteRow { id: number; prefijo: string; activa: boolean; createdAt: string; revocadaEn?: string | null }
export interface RedEmpresaParRow {
  id: number; nombre: string; ruc: string; urlApi: string; activo: boolean;
  clienteId?: number | null; proveedorId?: number | null; convenioId?: number | null;
  diaCorte?: number | null; inicioRed?: string | null;
  tieneClaveSaliente: boolean; clavesEntrantes: RedClaveEntranteRow[];
}
export interface RedEstado { habilitada: boolean; bandeja: Record<string, number>; empresas: RedEmpresaParRow[] }
export interface RedEnvioRow {
  id: number; uuid: string; empresaParId: number; tipo: string; estado: string; intentos: number;
  proximoIntento: number; ultimoError?: string | null; enviadoEn?: number | null; createdAt: string;
}

export interface RedDeudaRow {
  id: number; uuid: string; empresaParId: number; rolPropio: 'ACREEDORA' | 'DEUDORA'; tipo: string; monedaIso: string;
  monto: string; fechaDocumento: string; fechaVencimiento?: string | null; cuotas?: number | null; interes?: string | null;
  concepto: string; estado: string; propuestoPor: 'PROPIO' | 'PAR'; errorAplicacion?: string | null;
  cuentaPorCobrarId?: number | null; cuentaPorPagarId?: number | null; manualDesde?: string | null; createdAt: string;
}
export interface RedDeudaEventoRow { id: number; estadoDesde?: string | null; estadoHasta: string; origen: string; detalle?: string | null; createdAt: string }
export interface RedPropuestaDeuda {
  empresaParId: number; rolPropio: 'ACREEDORA' | 'DEUDORA'; tipo: 'SALDO_INICIAL' | 'PRESTAMO'; monedaIso: string; monto: string;
  fechaDocumento?: string | null; fechaVencimiento?: string | null; cuotas?: number | null; interes?: string | null; concepto: string; forzar?: boolean;
}

@Injectable({ providedIn: 'root' })
export class RedConveniosService {
  private async call<T>(channel: string, ...args: any[]): Promise<T> {
    const api = (window as any).api;
    if (!api?.callIpc) throw new Error('Disponible solo en la aplicación de escritorio.');
    try {
      return await api.callIpc(channel, ...args);
    } catch (e: any) {
      const msg = String(e?.message || e || 'Error');
      throw new Error(msg.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, ''));
    }
  }

  estado() { return this.call<RedEstado>('red-convenios-estado'); }
  habilitar(v: boolean) { return this.call<{ habilitada: boolean }>('red-convenios-habilitar', v); }
  guardarEmpresa(e: Partial<RedEmpresaParRow>) { return this.call<RedEmpresaParRow>('red-convenios-guardar-empresa', e); }
  emitirClave(empresaParId: number) { return this.call<{ clave: string }>('red-convenios-emitir-clave', empresaParId); }
  revocarClave(claveId: number) { return this.call<{ ok: boolean }>('red-convenios-revocar-clave', claveId); }
  guardarClaveSaliente(empresaParId: number, clave: string) {
    return this.call<{ ok: boolean }>('red-convenios-guardar-clave-saliente', empresaParId, clave);
  }
  ping(empresaParId: number) { return this.call<{ uuid: string }>('red-convenios-ping', empresaParId); }
  bandeja(estado?: string) { return this.call<RedEnvioRow[]>('red-convenios-bandeja', { estado: estado || undefined, limite: 100 }); }
  reintentar(envioId: number) { return this.call<{ ok: boolean }>('red-convenios-reintentar', envioId); }

  deudas(empresaParId?: number | null, estado?: string | null) {
    return this.call<{ deudas: RedDeudaRow[]; saldos: { monedaIso: string; saldo: string }[] }>('red-convenios-deudas', { empresaParId, estado: estado || undefined });
  }
  eventosDeuda(deudaId: number) { return this.call<RedDeudaEventoRow[]>('red-convenios-deuda-eventos', deudaId); }
  proponerDeuda(p: RedPropuestaDeuda) { return this.call<RedDeudaRow>('red-convenios-deuda-proponer', p); }
  confirmarDeuda(uuid: string) { return this.call<RedDeudaRow>('red-convenios-deuda-confirmar', uuid); }
  rechazarDeuda(uuid: string, motivo: string) { return this.call<RedDeudaRow>('red-convenios-deuda-rechazar', uuid, motivo); }
  pedirAnulacionDeuda(uuid: string, motivo: string) { return this.call<RedDeudaRow>('red-convenios-deuda-pedir-anulacion', uuid, motivo); }
  resolverDescuadreDeuda(uuid: string, motivo: string) { return this.call<RedDeudaRow>('red-convenios-deuda-resolver-descuadre', uuid, motivo); }
  aplicarDeuda(uuid: string) { return this.call<RedDeudaRow>('red-convenios-deuda-aplicar', uuid); }
}
