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

export interface RedMovPlata {
  fuente: 'CAJA_MAYOR' | 'BANCO'; cajaMayorId?: number | null; cuentaBancariaId?: number | null;
  monedaIso?: string | null; monto: string | number; cotizacion?: string | number | null;
}
export interface RedMovimientoRow {
  id: number; uuid: string; deudaId: number; tipo: string; lado: string; monto: string; monedaSalida?: string | null;
  montoSalida?: string | null; devuelve?: string | null; estado: string; detalle?: string | null; motivoDiferencia?: string | null;
  montoRecibido?: string | null; createdAt: string;
}
export interface RedCompItemRow { id: number; deudaId: number; deudaUuid: string; monto: string; reservaActiva: boolean }
export interface RedCompensacionRow {
  id: number; uuid: string; empresaParId: number; rolPropio: string; monedaIso?: string | null; monto?: string | null;
  estado: string; venceEn?: string | null; motivo?: string | null; errorAplicacion?: string | null; createdAt: string; items: RedCompItemRow[];
}
export interface RedCompItemPedido { deuda: string; monto: number | string }
export interface RedVinculoRow {
  id: number; empresaParId: number; tipoDoc: string; documentoCanonico: string; idRemoto: string; nombre?: string | null;
  clienteId?: number | null; estado: string; autorizacionDescuento: boolean; fechaAutorizacion?: string | null;
  motivoRevision?: string | null; fechaIngreso?: string | null; fechaEgreso?: string | null; altaAutomatica: boolean; createdAt: string;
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

  // G2b: pagos, desembolsos y devoluciones
  movimientos(deudaId: number) { return this.call<RedMovimientoRow[]>('red-convenios-movimientos', deudaId); }
  pagar(deudaUuid: string, plata: RedMovPlata) { return this.call<RedMovimientoRow>('red-convenios-mov-pagar', deudaUuid, null, plata); }
  desembolsar(deudaUuid: string, plata: RedMovPlata) { return this.call<RedMovimientoRow>('red-convenios-mov-desembolsar', deudaUuid, null, plata); }
  devolver(movOriginalUuid: string, plata: RedMovPlata, motivo?: string) {
    return this.call<RedMovimientoRow>('red-convenios-mov-devolver', movOriginalUuid, null, plata, motivo);
  }
  conciliarMov(movUuid: string, plata: RedMovPlata, motivoDiferencia?: string | null) {
    return this.call<RedMovimientoRow>('red-convenios-mov-conciliar', movUuid, plata, motivoDiferencia ?? null);
  }
  diferenciaMov(movUuid: string, motivo: string) { return this.call<RedMovimientoRow>('red-convenios-mov-diferencia', movUuid, motivo); }
  pedirAnulacionMov(movUuid: string, motivo: string) { return this.call<RedMovimientoRow>('red-convenios-mov-pedir-anulacion', movUuid, motivo); }

  // G2c: compensaciones
  compensaciones() { return this.call<RedCompensacionRow[]>('red-convenios-comp-listar'); }
  proponerComp(items: RedCompItemPedido[], horasRespuesta?: number) { return this.call<RedCompensacionRow>('red-convenios-comp-proponer', items, horasRespuesta); }
  confirmarComp(uuid: string) { return this.call<RedCompensacionRow>('red-convenios-comp-confirmar', uuid); }
  rechazarComp(uuid: string, motivo: string) { return this.call<RedCompensacionRow>('red-convenios-comp-rechazar', uuid, motivo); }
  retirarComp(uuid: string) { return this.call<RedCompensacionRow>('red-convenios-comp-retirar', uuid); }
  pedirAnulacionComp(uuid: string, motivo: string) { return this.call<RedCompensacionRow>('red-convenios-comp-pedir-anulacion', uuid, motivo); }
  aceptarAnulacionComp(uuid: string) { return this.call<RedCompensacionRow>('red-convenios-comp-aceptar-anulacion', uuid); }
  rechazarAnulacionComp(uuid: string, motivo: string) { return this.call<RedCompensacionRow>('red-convenios-comp-rechazar-anulacion', uuid, motivo); }

  // G3: vínculos de funcionarios
  vinculos(empresaParId?: number | null, estado?: string | null) {
    return this.call<RedVinculoRow[]>('red-convenios-vinculo-listar', { empresaParId: empresaParId || undefined, estado: estado || undefined });
  }
  aprobarVinculo(id: number, limite: number) { return this.call<RedVinculoRow>('red-convenios-vinculo-aprobar', id, limite); }
  revisarVinculo(id: number, motivo: string) { return this.call<RedVinculoRow>('red-convenios-vinculo-revisar', id, motivo); }
  vincularCliente(id: number, clienteId: number) { return this.call<RedVinculoRow>('red-convenios-vinculo-vincular', id, clienteId); }
  autorizacionDescuento(id: number, autorizado: boolean) { return this.call<RedVinculoRow>('red-convenios-vinculo-autorizacion', id, autorizado); }

  // G4 v2: ventas a crédito de la red, venta por venta
  ventas(f: { rol?: string; empresaParId?: number | null; estado?: string; periodo?: string }) {
    return this.call<RedVentaRow[]>('red-venta-listar', {
      rol: f.rol || undefined, empresaParId: f.empresaParId || undefined, estado: f.estado || undefined, periodo: f.periodo || undefined,
    });
  }
  reclamarVenta(uuid: string, motivo: string, nota: string) { return this.call<RedVentaRow>('red-venta-reclamar', uuid, motivo, nota); }
  retirarReclamo(uuid: string) { return this.call<RedVentaRow>('red-venta-retirar-reclamo', uuid); }
  noDescontar(uuid: string, motivo: string) { return this.call<RedVentaRow>('red-venta-no-descontar', uuid, motivo); }
  vincularVenta(uuid: string, funcionarioId: number) { return this.call<RedVentaRow>('red-venta-vincular', uuid, funcionarioId); }
  anularVenta(uuid: string, motivo: string) { return this.call<RedVentaRow>('red-venta-anular', uuid, motivo); }
  corregirVenta(uuid: string, montoNuevo: number, motivo: string) { return this.call<RedVentaRow>('red-venta-corregir', uuid, montoNuevo, motivo); }
  rechazarReclamo(uuid: string, evidencia: string) { return this.call<RedVentaRow>('red-venta-rechazar-reclamo', uuid, evidencia); }
  sincronizarVentas(empresaParId: number) { return this.call<number>('red-venta-sincronizar', empresaParId); }

  // G4 v2: cierres del período
  cierres(empresaParId?: number | null, rol?: string) {
    return this.call<RedCierreRow[]>('red-cierre-listar', { empresaParId: empresaParId || undefined, rol: rol || undefined });
  }
  cerrarPeriodo(empresaParId: number, periodo: string) { return this.call<any>('red-cierre-cerrar', empresaParId, periodo); }
  cancelarSaldo(empresaParId: number, periodo: string) { return this.call<any>('red-cierre-cancelar-saldo', empresaParId, periodo); }
}

export interface RedVentaRow {
  id: number; uuid: string; rol: 'VENDEDORA' | 'EMPLEADORA'; empresaParId: number; version: number; versionEmpleadora: number;
  idRemotoFuncionario: string; documentoCanonico?: string | null; nombre?: string | null; numeroComprobante?: string | null;
  fecha: string; periodo: string; fueraTermino: boolean; monto: number | string; montoOriginal: number | string;
  montoDescontado: number | string; estado: string; reclamoMotivo?: string | null; reclamoNota?: string | null;
  motivo?: string | null; cierreUuid?: string | null; funcionarioId?: number | null; ventaId?: number | null;
}
export interface RedCierreRow {
  id: number; uuid: string; version: number; rol: 'VENDEDORA' | 'EMPLEADORA'; empresaParId: number; periodo: string;
  total: number | string; saldoAnterior: number | string; estado: string; detalle?: string | null; absorbidoPor?: string | null;
  deudaUuid?: string | null; createdAt: string;
}
