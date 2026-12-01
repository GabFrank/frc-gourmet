import { Component, OnInit } from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatTableModule } from '@angular/material/table';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatCardModule } from '@angular/material/card';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatPaginatorModule, PageEvent } from '@angular/material/paginator';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { MatInputModule } from '@angular/material/input';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatNativeDateModule } from '@angular/material/core';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { firstValueFrom } from 'rxjs';
import { RepositoryService } from 'src/app/database/repository.service';
import { ConfirmationDialogComponent } from 'src/app/shared/components/confirmation-dialog/confirmation-dialog.component';
import { CATALOGO_OPERACIONES_POS } from 'src/app/shared/utils/pos-operaciones.util';
import { DetalleCobroPosDialogComponent } from './detalle-cobro-pos-dialog.component';
import { HasPermissionDirective } from 'src/app/shared/directives/has-permission.directive';
import { RegistrarComprobantePosDialogComponent } from 'src/app/shared/components/registrar-comprobante-pos-dialog/registrar-comprobante-pos-dialog.component';

interface FilaCobroPos {
  token: string;
  createdAt: string;
  maquinaNombre: string;
  operacionLabel: string;
  monto: number;
  estado: string;
  estadoLabel: string;
  estadoClase: string;
  tarjeta: string;
  autorizacion: string;
  ventaId: number | null;
  revisar: boolean;
  motivoRevision: string | null;
  mensaje: string | null;
  puedeConsultar: boolean;
  puedeDescartar: boolean;
  /** El POS pudo cobrar al leer la tarjeta: declararlo sin cobro exige buscarlo en su reporte. */
  verificarEnPos: boolean;
  puedeRegistrarComprobante: boolean;
  puedeAnularApi: boolean;
  puedeAnulacionManual: boolean;
  puedeVincular: boolean;
  maquinaPosId: number;
}

const ETIQUETA_ESTADO: Record<string, string> = {
  CREADO: 'EN CURSO', ENVIADO_PASO1: 'EN CURSO', ESPERANDO_PASO2: 'EN CURSO', ENVIADO_PASO2: 'EN CURSO',
  APROBADO: 'APROBADO', RECHAZADO: 'RECHAZADO', ERROR: 'ERROR', SIN_COBRO: 'SIN COBRO', SIN_RESPUESTA: 'SIN RESPUESTA',
  CANCELADO: 'CANCELADO', DESCARTADO: 'DECLARADO SIN COBRO', ANULADO: 'ANULADO', ANULACION_SOLICITADA: 'ANULACIÓN PEDIDA',
};

/** Cobros con POS integrado: auditoría, huérfanos, sin respuesta y anulaciones. */
@Component({
  selector: 'app-list-cobros-pos',
  standalone: true,
  imports: [
    CommonModule, FormsModule, MatTableModule, MatButtonModule, MatIconModule, MatMenuModule, MatCardModule,
    MatProgressSpinnerModule, MatSnackBarModule, MatDialogModule, MatTooltipModule, MatPaginatorModule,
    MatFormFieldModule, MatSelectModule, MatInputModule, MatDatepickerModule, MatNativeDateModule, MatCheckboxModule, DatePipe, HasPermissionDirective,
  ],
  templateUrl: './list-cobros-pos.component.html',
  styleUrls: ['./list-cobros-pos.component.scss'],
})
export class ListCobrosPosComponent implements OnInit {
  readonly columnas = ['fecha', 'maquina', 'operacion', 'monto', 'estado', 'tarjeta', 'venta', 'actions'];
  filas: FilaCobroPos[] = [];
  total = 0;
  pageSize = 50;
  pageIndex = 0;
  loading = false;
  maquinas: any[] = [];
  readonly estados = Object.keys(ETIQUETA_ESTADO).filter((e) => !['CREADO', 'ENVIADO_PASO1', 'ESPERANDO_PASO2', 'ENVIADO_PASO2'].includes(e));
  readonly etiquetaEstado = ETIQUETA_ESTADO;
  // Filtros (se aplican con el botón, sin filtrar en vivo)
  fDesde: Date | null = null;
  fHasta: Date | null = null;
  fMaquinaId: number | null = null;
  fEstado: string | null = null;
  fSoloHuerfanos = false;
  fSoloRevisar = false;
  private conAnulacion = new Set<string>();

  constructor(private repo: RepositoryService, private dialog: MatDialog, private snack: MatSnackBar) {}

  async ngOnInit(): Promise<void> {
    try {
      this.maquinas = ((await firstValueFrom(this.repo.getMaquinasPos())) || []).filter((m: any) => m.integracion);
      const d = await firstValueFrom(this.repo.posDriversList());
      this.conAnulacion = new Set((d?.drivers ?? []).filter((x: any) => (x.capacidades || []).includes('ANULACION')).map((x: any) => x.id));
    } catch { /* sigue con lo que haya */ }
    await this.cargar();
  }

  async cargar(): Promise<void> {
    this.loading = true;
    try {
      const hasta = this.fHasta ? new Date(this.fHasta.getFullYear(), this.fHasta.getMonth(), this.fHasta.getDate(), 23, 59, 59) : null;
      const r = await firstValueFrom(this.repo.posCobrosList({
        desde: this.fDesde ? this.fDesde.toISOString() : null, hasta: hasta ? hasta.toISOString() : null,
        maquinaPosId: this.fMaquinaId, estado: this.fEstado, soloHuerfanos: this.fSoloHuerfanos, soloRevisar: this.fSoloRevisar,
        pagina: this.pageIndex, tamano: this.pageSize,
      }));
      if (!r?.ok) {
        this.snack.open(r?.mensaje || 'No se pudieron cargar los cobros', 'CERRAR', { duration: 4000 });
        return;
      }
      this.total = r.total;
      this.filas = r.intentos.map((i: any) => this.aFila(i));
    } finally {
      this.loading = false;
    }
  }

  private aFila(i: any): FilaCobroPos {
    const huerfano = i.estado === 'APROBADO' && !i.pagoDetalleId;
    const enCurso = ['CREADO', 'ENVIADO_PASO1', 'ESPERANDO_PASO2', 'ENVIADO_PASO2'].includes(i.estado);
    let estadoClase = 'rojo';
    if (i.estado === 'APROBADO') estadoClase = huerfano ? 'naranja' : 'verde';
    else if (i.estado === 'SIN_RESPUESTA' || enCurso) estadoClase = 'amarillo';
    else if (['ANULADO', 'ANULACION_SOLICITADA', 'DESCARTADO', 'CANCELADO', 'SIN_COBRO'].includes(i.estado)) estadoClase = 'celeste';
    const f: FilaCobroPos = {
      token: i.token,
      createdAt: i.createdAt,
      maquinaNombre: i.maquinaNombre,
      operacionLabel: CATALOGO_OPERACIONES_POS.find((o) => o.codigo === i.operacion)?.etiqueta ?? i.operacion,
      monto: Number(i.monto),
      estado: i.estado,
      estadoLabel: huerfano ? 'SIN REGISTRAR' : (ETIQUETA_ESTADO[i.estado] ?? i.estado),
      estadoClase,
      tarjeta: [i.marca, i.panEnmascarado].filter(Boolean).join(' '),
      autorizacion: i.codigoAutorizacion ? `Aut. ${i.codigoAutorizacion}` : '',
      ventaId: i.ventaId,
      revisar: !!i.revisar,
      motivoRevision: i.motivoRevision,
      mensaje: i.mensaje,
      puedeConsultar: i.estado === 'SIN_RESPUESTA',
      puedeDescartar: i.estado === 'SIN_RESPUESTA',
      verificarEnPos: !!i.verificarEnPos,
      puedeRegistrarComprobante: ['SIN_RESPUESTA', 'DESCARTADO', 'SIN_COBRO', 'RECHAZADO'].includes(i.estado) && !i.pagoDetalleId,
      puedeAnularApi: huerfano && this.conAnulacion.has(i.integracion),
      puedeAnulacionManual: huerfano,
      puedeVincular: huerfano,
      maquinaPosId: i.maquinaPosId,
    };
    return f;
  }

  aplicarFiltros(): void { this.pageIndex = 0; void this.cargar(); }

  limpiarFiltros(): void {
    this.fDesde = null; this.fHasta = null; this.fMaquinaId = null; this.fEstado = null;
    this.fSoloHuerfanos = false; this.fSoloRevisar = false;
    this.aplicarFiltros();
  }

  onPage(e: PageEvent): void { this.pageIndex = e.pageIndex; this.pageSize = e.pageSize; void this.cargar(); }

  verDetalle(f: FilaCobroPos): void {
    this.dialog.open(DetalleCobroPosDialogComponent, { width: '820px', maxHeight: '90vh', data: { token: f.token } });
  }

  async consultar(f: FilaCobroPos): Promise<void> {
    this.snack.open('Consultando al POS…', undefined, { duration: 2000 });
    const r = await firstValueFrom(this.repo.posCobroConsultar(f.token));
    this.snack.open(r?.ok ? `Estado: ${ETIQUETA_ESTADO[r.intento.estado] ?? r.intento.estado}. ${r.intento.mensaje ?? ''}` : (r?.mensaje || 'No se pudo consultar'), 'CERRAR', { duration: 6000 });
    await this.cargar();
  }

  private pedirTexto(title: string, message: string, inputLabel: string, confirmText: string): Promise<string | null> {
    return firstValueFrom(this.dialog.open(ConfirmationDialogComponent, {
      width: '460px', data: { title, message, showInput: true, inputLabel, confirmText, cancelText: 'Volver' },
    }).afterClosed()).then((v) => (typeof v === 'string' && v.trim() ? v : null));
  }

  async descartar(f: FilaCobroPos): Promise<void> {
    const obs = await this.pedirTexto('Declarar sin cobro',
      'Confirmá en el POS que NO cobró. Si cobró y lo declarás sin cobro, el cliente pagó y la venta no lo registra.',
      'Por qué no hubo cobro', 'Declarar');
    if (!obs) return;
    let verificadoEnPos = false;
    if (f.verificarEnPos) {
      verificadoEnPos = !!(await firstValueFrom(this.dialog.open(ConfirmationDialogComponent, {
        width: '460px',
        data: {
          title: '¿Lo buscaste en el POS?',
          message: 'Este POS puede cobrar apenas lee la tarjeta. Buscá la venta en su reporte (Consultar transacción): si figura aprobada, NO la declares sin cobro; registrala con el comprobante.',
          confirmText: 'No figura, declarar', cancelText: 'Volver',
        },
      }).afterClosed()));
      if (!verificadoEnPos) return;
    }
    let r = await firstValueFrom(this.repo.posCobroDescartar({ token: f.token, observacion: obs, verificadoEnPos }));
    if (!r?.ok && r?.codigo === 'POS_NO_CONFIRMA_LIBRE') {
      const forzar = await firstValueFrom(this.dialog.open(ConfirmationDialogComponent, {
        width: '460px',
        data: { title: 'El POS no confirma', message: `${r.mensaje}\n\n¿Lo verificaste en el aparato y no cobró?`, confirmText: 'Sí, declarar', cancelText: 'Volver' },
      }).afterClosed());
      if (!forzar) return;
      r = await firstValueFrom(this.repo.posCobroDescartar({ token: f.token, observacion: obs, forzar: true, verificadoEnPos }));
    }
    this.snack.open(r?.ok ? 'Declarado sin cobro' : (r?.mensaje || 'No se pudo declarar'), 'CERRAR', { duration: 5000 });
    await this.cargar();
  }

  async registrarComprobante(f: FilaCobroPos): Promise<void> {
    const intento = await firstValueFrom(this.dialog.open(RegistrarComprobantePosDialogComponent, {
      width: '520px', data: { token: f.token, monto: f.monto, maquinaNombre: f.maquinaNombre },
    }).afterClosed());
    if (!intento) return;
    this.snack.open('Registrado como aprobado (a revisar). Registralo en su venta', 'CERRAR', { duration: 6000 });
    await this.cargar();
  }

  async anular(f: FilaCobroPos, manual: boolean): Promise<void> {
    const obs = await this.pedirTexto(
      manual ? 'Registrar anulación pedida' : 'Anular en el POS',
      manual ? 'Registra que la anulación se pidió al proveedor (no se hace por sistema).' : 'El POS va a anular este cobro y devolverle el dinero al cliente.',
      'Motivo', manual ? 'Registrar' : 'Anular');
    if (!obs) return;
    const r = await firstValueFrom(this.repo.posCobroAnular({ token: f.token, observacion: obs, manual }));
    this.snack.open(r?.ok ? (manual ? 'Anulación registrada' : 'Cobro anulado') : (r?.mensaje || 'No se pudo anular'), 'CERRAR', { duration: 5000 });
    await this.cargar();
  }

  async vincular(f: FilaCobroPos): Promise<void> {
    const num = await this.pedirTexto('Registrar en una venta', 'Número de la venta donde se registra este cobro.', 'Número de venta', 'Registrar');
    const ventaId = Number(num);
    if (!ventaId) return;
    try {
      const venta: any = await firstValueFrom(this.repo.getVenta(ventaId));
      if (!venta?.pago?.id) {
        this.snack.open('Esa venta no tiene un cobro abierto: abrí el cobro desde el PdV y registralo ahí', 'CERRAR', { duration: 6000 });
        return;
      }
      const formas: any[] = await firstValueFrom(this.repo.getFormasPago());
      const forma = (formas || []).find((fp) => (fp.maquinasPos || []).some((m: any) => m.id === f.maquinaPosId));
      if (!forma) {
        this.snack.open('Ninguna forma de pago usa ese POS', 'CERRAR', { duration: 5000 });
        return;
      }
      const r = await firstValueFrom(this.repo.posCobroVincular({ token: f.token, pagoId: venta.pago.id, formaPagoId: forma.id, otraVenta: true }));
      this.snack.open(r?.ok ? `Registrado en la venta ${ventaId}` : (r?.mensaje || 'No se pudo registrar'), 'CERRAR', { duration: 5000 });
    } catch (e: any) {
      this.snack.open(e?.message || 'No se pudo registrar', 'CERRAR', { duration: 5000 });
    }
    await this.cargar();
  }
}
