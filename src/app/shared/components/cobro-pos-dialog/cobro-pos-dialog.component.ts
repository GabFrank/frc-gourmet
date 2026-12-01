import { Component, Inject, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';
import { firstValueFrom } from 'rxjs';
import { RepositoryService } from '../../../database/repository.service';
import { CATALOGO_OPERACIONES_POS, OperacionPosDef, ParametroOperacionDef } from '../../utils/pos-operaciones.util';
import { HasPermissionDirective } from '../../directives/has-permission.directive';
import { RegistrarComprobantePosDialogComponent } from '../registrar-comprobante-pos-dialog/registrar-comprobante-pos-dialog.component';

export interface CobroPosDialogData {
  maquina: { id: number; nombre: string; integracion: string; permitirManualSiFalla?: boolean };
  /** Guaraníes enteros. */
  monto: number;
  ventaId: number;
  pagoId?: number | null;
  medioElegido?: string | null;
  /** Retomar un cobro ya iniciado (sin respuesta, en curso). */
  tokenExistente?: string | null;
  /** Texto con el equivalente en la moneda de la venta, si no era guaraníes. */
  equivalencia?: string | null;
  /** Si el monto se convirtió desde otra moneda: lo que se registra en el intento. */
  conversion?: { montoOrigen: number; monedaOrigenId: number; cotizacion: number } | null;
}

export interface CobroPosDialogResult {
  tipo: 'APROBADO' | 'MANUAL';
  intento?: any;
}

type Fase = 'preparando' | 'sin-conexion' | 'elegir' | 'esperando' | 'aprobado' | 'fallido' | 'sin-respuesta' | 'sin-seguimiento';

interface OperacionVista extends OperacionPosDef {
  valores: Record<string, string>;
}

const TERMINALES_FALLIDOS = new Set(['RECHAZADO', 'ERROR', 'SIN_COBRO', 'CANCELADO', 'DESCARTADO', 'ANULADO', 'ANULACION_SOLICITADA']);

/**
 * Cobro con un POS integrado: elige la operación, manda el monto, espera al aparato y devuelve el
 * intento aprobado. El cobro corre en el servidor: cerrar este diálogo no lo corta, y al reabrir el
 * cobro de la venta se retoma desde «pendientes».
 */
@Component({
  selector: 'app-cobro-pos-dialog',
  standalone: true,
  imports: [CommonModule, FormsModule, MatDialogModule, MatButtonModule, MatIconModule, MatFormFieldModule, MatInputModule, MatCheckboxModule, MatProgressSpinnerModule, MatTooltipModule, HasPermissionDirective],
  templateUrl: './cobro-pos-dialog.component.html',
  styleUrls: ['./cobro-pos-dialog.component.scss'],
})
export class CobroPosDialogComponent implements OnInit, OnDestroy {
  fase: Fase = 'preparando';
  operaciones: OperacionVista[] = [];
  operacionSel: OperacionVista | null = null;
  parametrosSel: ParametroOperacionDef[] = [];
  advertencias: string[] = [];
  mensaje = '';
  instruccion = '';
  segundos = 0;
  token: string | null = null;
  intento: any = null;
  ocupado = false;
  /** Datos del aprobado ya formateados para el template. */
  resumenAprobado = '';
  // Declarar sin cobro
  mostrandoDescarte = false;
  observacionDescarte = '';
  forzarDescarte = false;
  /** El POS no confirmó estar libre: recién ahí se ofrece declarar igual. */
  ofrecerForzar = false;
  descarteValido = false;
  /** El POS pudo cobrar ya al leer la tarjeta: declarar sin cobro exige haberlo buscado en su reporte. */
  requiereVerificarEnPos = false;
  verificadoEnPos = false;
  permiteManual = false;
  /** Cobro que la consulta encontró sin certeza: lo confirma un supervisor. */
  candidato: string | null = null;
  private fallosSeguidos = 0;

  private timer: any = null;
  private reloj: any = null;

  constructor(
    private repo: RepositoryService,
    private ref: MatDialogRef<CobroPosDialogComponent, CobroPosDialogResult | null>,
    @Inject(MAT_DIALOG_DATA) public data: CobroPosDialogData,
    private dialog: MatDialog,
  ) {
    this.ref.disableClose = true;
  }

  async ngOnInit(): Promise<void> {
    this.permiteManual = this.data.maquina.permitirManualSiFalla !== false;
    try {
      const r = await firstValueFrom(this.repo.posDriversList());
      const driver = (r?.drivers ?? []).find((d: any) => d.id === this.data.maquina.integracion);
      this.advertencias = driver?.advertencias ?? [];
      const ops: string[] = driver?.operacionesCobro ?? [];
      this.operaciones = CATALOGO_OPERACIONES_POS.filter((o) => ops.includes(o.codigo)).map((o) => ({ ...o, valores: {} }));
    } catch {
      this.operaciones = [];
    }
    if (!this.operaciones.length && !this.data.tokenExistente) {
      this.mensaje = 'No se pudo leer qué operaciones ofrece este POS: revisá la configuración de la máquina';
    }
    if (this.data.tokenExistente) {
      this.token = this.data.tokenExistente;
      this.fase = 'esperando';
      this.iniciarSeguimiento();
      return;
    }
    await this.verificarConexion();
  }

  ngOnDestroy(): void {
    this.detener();
  }

  async verificarConexion(): Promise<void> {
    this.fase = 'preparando';
    this.mensaje = '';
    const r = await firstValueFrom(this.repo.posProbarConexion({ maquinaPosId: this.data.maquina.id })).catch((e) => ({ ok: false, mensaje: e?.message }));
    if (r?.ok && r.conectado) {
      this.fase = 'elegir';
      if (this.operaciones.length === 1) this.elegir(this.operaciones[0]);
    } else {
      this.fase = 'sin-conexion';
      this.mensaje = r?.mensaje || 'El POS no responde';
    }
  }

  elegir(op: OperacionVista): void {
    this.operacionSel = op;
    this.parametrosSel = op.parametros;
    this.mensaje = '';
  }

  async cobrar(): Promise<void> {
    if (!this.operacionSel || this.ocupado) return;
    this.ocupado = true;
    this.mensaje = '';
    try {
      const r = await firstValueFrom(this.repo.posCobroIniciar({
        maquinaPosId: this.data.maquina.id,
        ventaId: this.data.ventaId,
        pagoId: this.data.pagoId ?? null,
        monto: this.data.monto,
        operacion: this.operacionSel.codigo,
        parametros: this.operacionSel.valores,
        medioElegido: this.data.medioElegido ?? null,
        montoOrigen: this.data.conversion?.montoOrigen ?? null,
        monedaOrigenId: this.data.conversion?.monedaOrigenId ?? null,
        cotizacion: this.data.conversion?.cotizacion ?? null,
      }));
      if (!r?.ok) {
        this.mensaje = r?.mensaje || 'No se pudo iniciar el cobro';
        return;
      }
      this.token = r.token;
      this.instruccion = this.operacionSel.instruccion;
      this.fase = 'esperando';
      this.iniciarSeguimiento();
    } catch (e: any) {
      this.mensaje = e?.message || 'No se pudo iniciar el cobro';
    } finally {
      this.ocupado = false;
    }
  }

  private iniciarSeguimiento(): void {
    this.detener();
    this.segundos = 0;
    this.reloj = setInterval(() => { this.segundos++; }, 1000);
    this.fallosSeguidos = 0;
    const tick = async () => {
      if (!this.token) return;
      try {
        const r = await firstValueFrom(this.repo.posCobroEstado(this.token));
        if (r?.ok) { this.fallosSeguidos = 0; this.aplicar(r.intento); }
        else this.fallosSeguidos++;
      } catch { this.fallosSeguidos++; /* red: reintenta */ }
      if (this.fallosSeguidos >= 10 && this.fase === 'esperando') {
        // Sin noticias del servidor: el cobro sigue allá; no se pierde, se retoma desde la venta.
        this.detener();
        this.fase = 'sin-seguimiento';
        this.mensaje = 'Se perdió la conexión con el servidor. El cobro sigue en curso: retomalo desde la venta.';
        return;
      }
      if (this.fase === 'esperando') this.timer = setTimeout(tick, 1000);
    };
    void tick();
  }

  private detener(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.reloj) clearInterval(this.reloj);
    this.timer = null;
    this.reloj = null;
  }

  private aplicar(i: any): void {
    this.intento = i;
    this.requiereVerificarEnPos = !!i?.verificarEnPos;
    if (!this.instruccion) {
      this.instruccion = CATALOGO_OPERACIONES_POS.find((o) => o.codigo === i.operacion)?.instruccion ?? 'Esperando al POS';
    }
    // Paso 2: la tarjeta ya se leyó; pedirle al cliente que la pase confundiría al cajero.
    if (i.estado === 'ESPERANDO_PASO2' || i.estado === 'ENVIADO_PASO2') {
      this.instruccion = 'Tarjeta leída: esperando la autorización';
    }
    if (i.estado === 'APROBADO') {
      this.detener();
      this.fase = 'aprobado';
      this.resumenAprobado = [
        i.marca || i.nombreTarjeta, i.panEnmascarado, i.codigoAutorizacion ? `Aut. ${i.codigoAutorizacion}` : null,
        i.cuotasInformadas > 1 ? `${i.cuotasInformadas} cuotas` : null,
      ].filter(Boolean).join(' · ');
      if (i.pagoDetalleId) {
        // Ya estaba registrado (p. ej. se retomó un cobro ya vinculado).
        this.ref.close({ tipo: 'APROBADO', intento: i });
        return;
      }
      // Pausa breve para que el cajero vea la aprobación.
      setTimeout(() => this.ref.close({ tipo: 'APROBADO', intento: i }), 900);
    } else if (i.estado === 'SIN_RESPUESTA') {
      this.detener();
      this.fase = 'sin-respuesta';
      this.mensaje = i.mensaje || 'El POS no respondió: puede haber cobrado';
    } else if (TERMINALES_FALLIDOS.has(i.estado)) {
      this.detener();
      this.fase = 'fallido';
      // Declarado sin cobro: el mensaje guardado es el del POS («puede haber cobrado»), que ya no aplica.
      this.mensaje = i.estado === 'DESCARTADO'
        ? ['Declarado sin cobro', i.observacionResolucion].filter(Boolean).join(': ')
        : (i.mensaje || i.estado);
    }
  }

  async cancelar(): Promise<void> {
    if (!this.token || this.ocupado) return;
    this.ocupado = true;
    try {
      const r = await firstValueFrom(this.repo.posCobroCancelar(this.token)).catch(() => null);
      if (r?.ok && r.intento?.estado === 'CANCELADO') {
        this.aplicar(r.intento);
      } else {
        this.mensaje = 'El POS ya recibió el pedido: cancelá la operación en el aparato; el resultado se actualiza solo';
      }
    } finally {
      this.ocupado = false;
    }
  }

  onObservacionDescarte(): void {
    this.descarteValido = this.observacionDescarte.trim().length >= 5 && (!this.requiereVerificarEnPos || this.verificadoEnPos);
  }

  async consultar(): Promise<void> {
    if (!this.token || this.ocupado) return;
    this.ocupado = true;
    this.mensaje = 'Consultando al POS…';
    try {
      const r = await firstValueFrom(this.repo.posCobroConsultar(this.token));
      if (r?.ok) this.aplicar(r.intento);
      else this.mensaje = r?.mensaje || 'No se pudo consultar';
      this.candidato = r?.ok ? r.candidato ?? null : null;
      if (r?.ok && r.intento?.estado === 'SIN_RESPUESTA') this.mensaje = r.intento.mensaje || 'El POS sigue sin confirmar';
    } finally {
      this.ocupado = false;
    }
  }

  /** Un supervisor confirma que el cobro que encontró la consulta es éste. */
  async confirmarCandidato(): Promise<void> {
    if (!this.token || this.ocupado) return;
    this.ocupado = true;
    try {
      const r = await firstValueFrom(this.repo.posCobroConsultar(this.token, { confirmar: true }));
      if (r?.ok) { this.candidato = null; this.aplicar(r.intento); }
      else this.mensaje = r?.codigo === 'FORBIDDEN' ? 'Lo tiene que confirmar un supervisor (permiso «Resolver cobros con POS»)' : (r?.mensaje || 'No se pudo confirmar');
    } finally {
      this.ocupado = false;
    }
  }

  async declararSinCobro(): Promise<void> {
    if (!this.token || this.ocupado) return;
    this.ocupado = true;
    try {
      const r = await firstValueFrom(this.repo.posCobroDescartar({ token: this.token, observacion: this.observacionDescarte, forzar: this.ofrecerForzar && this.forzarDescarte, verificadoEnPos: this.verificadoEnPos }));
      if (r?.ok) {
        this.mostrandoDescarte = false;
        this.aplicar(r.intento);
      } else if (r?.codigo === 'POS_NO_CONFIRMA_LIBRE') {
        this.ofrecerForzar = true;
        this.mensaje = r.mensaje;
      } else {
        this.mensaje = r?.codigo === 'FORBIDDEN' ? 'Necesitás el permiso «Resolver cobros con POS» (o pedíselo a un supervisor)' : (r?.mensaje || 'No se pudo declarar');
      }
    } finally {
      this.ocupado = false;
    }
  }

  /** El POS cobró pero no lo confirmó: un supervisor lo registra con los datos del ticket. */
  async registrarConComprobante(): Promise<void> {
    if (!this.token || this.ocupado) return;
    const intento = await firstValueFrom(this.dialog.open(RegistrarComprobantePosDialogComponent, {
      width: '520px',
      data: { token: this.token, monto: Number(this.intento?.monto ?? this.data.monto), maquinaNombre: this.data.maquina.nombre },
    }).afterClosed());
    if (intento) this.aplicar(intento);
  }

  reintentar(): void {
    this.token = null;
    this.intento = null;
    this.instruccion = '';
    // Cobro nuevo: el motivo y la casilla de un descarte anterior no se arrastran.
    this.mostrandoDescarte = false;
    this.observacionDescarte = '';
    this.descarteValido = false;
    this.forzarDescarte = false;
    this.ofrecerForzar = false;
    this.verificadoEnPos = false;
    void this.verificarConexion();
  }

  cargarManual(): void {
    this.ref.close({ tipo: 'MANUAL' });
  }

  cerrar(): void {
    this.detener();
    this.ref.close(null);
  }
}
