import { Component, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatChipsModule } from '@angular/material/chips';
import { MatListModule } from '@angular/material/list';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { Subscription, firstValueFrom } from 'rxjs';
import { TabsService } from '../../../../services/tabs.service';
import { ConfirmationDialogComponent } from '../../../../shared/components/confirmation-dialog/confirmation-dialog.component';
import {
  CatalogoTipo,
  DefinicionDiseno,
  TIPOS_DOCUMENTO_TICKET,
  TipoDocumentoTicket,
  disenoBase,
} from '../../../../database/entities/sistema/ticket-diseno.model';
import { TicketDisenoRow, TicketDisenosService } from '../ticket-disenos.service';
import { DisenadorTicketComponent, DisenadorTicketData } from '../disenador-ticket/disenador-ticket.component';
import { HistorialTicketDisenoDialogComponent } from '../historial-dialog/historial-ticket-diseno-dialog.component';

interface ResumenTipo {
  tipo: TipoDocumentoTicket;
  etiqueta: string;
  cat?: CatalogoTipo;
  /** Diseño activo para todas las impresoras (null = fábrica). */
  global: TicketDisenoRow | null;
  /** Diseños activos para una impresora puntual. */
  excepciones: TicketDisenoRow[];
  total: number;
}

@Component({
  selector: 'app-list-ticket-disenos',
  standalone: true,
  imports: [
    CommonModule,
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatTooltipModule,
    MatChipsModule,
    MatListModule,
    MatProgressSpinnerModule,
    MatSnackBarModule,
    MatDialogModule,
  ],
  templateUrl: './list-ticket-disenos.component.html',
  styleUrls: ['./list-ticket-disenos.component.scss'],
})
export class ListTicketDisenosComponent implements OnInit, OnDestroy {
  isLoading = false;
  error = '';
  catalogo: CatalogoTipo[] = [];
  disenos: TicketDisenoRow[] = [];
  resumen: ResumenTipo[] = [];
  seleccionado?: ResumenTipo;
  disenosTipo: TicketDisenoRow[] = [];
  ocupado: { [id: number]: boolean } = {};

  private sub?: Subscription;

  constructor(
    private svc: TicketDisenosService,
    private tabsService: TabsService,
    private dialog: MatDialog,
    private snackBar: MatSnackBar,
  ) {}

  ngOnInit(): void {
    this.sub = this.svc.cambios$.subscribe(() => this.cargarDisenos());
    this.load();
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
  }

  async load(): Promise<void> {
    this.isLoading = true;
    this.error = '';
    try {
      this.catalogo = await this.svc.catalogo(true);
      await this.cargarDisenos();
    } catch (e: any) {
      console.error('Error cargando diseños de tickets:', e);
      this.error = e?.message || 'No se pudieron cargar los diseños.';
    } finally {
      this.isLoading = false;
    }
  }

  async cargarDisenos(): Promise<void> {
    try {
      this.disenos = (await this.svc.list()) || [];
    } catch (e: any) {
      this.snackBar.open(e?.message || 'Error al cargar los diseños', 'Cerrar', { duration: 4000 });
      return;
    }
    const tipoSel = this.seleccionado?.tipo;
    this.resumen = TIPOS_DOCUMENTO_TICKET.map((tipo) => {
      const cat = this.catalogo.find((c) => c.tipo === tipo);
      const delTipo = this.disenos.filter((d) => d.tipoDocumento === tipo);
      return {
        tipo,
        etiqueta: cat?.etiqueta || tipo,
        cat,
        global: delTipo.find((d) => d.activo && d.impresoraId == null) || null,
        excepciones: delTipo.filter((d) => d.activo && d.impresoraId != null),
        total: delTipo.length,
      };
    });
    this.seleccionar(this.resumen.find((r) => r.tipo === tipoSel) || this.resumen[0]);
  }

  seleccionar(r?: ResumenTipo): void {
    this.seleccionado = r;
    this.disenosTipo = r
      ? this.disenos
        .filter((d) => d.tipoDocumento === r.tipo)
        .sort((a, b) => Number(b.activo) - Number(a.activo) || a.nombre.localeCompare(b.nombre))
      : [];
  }

  nombreImpresora(d: TicketDisenoRow): string {
    if (d.impresoraId == null) return 'Todas';
    return d.impresora?.name || `Impresora ${d.impresoraId}`;
  }

  // ─── acciones ────────────────────────────────────────────────────────────

  nuevo(): void {
    const r = this.seleccionado;
    if (!r?.cat) {
      this.snackBar.open('Este documento no tiene catálogo de variables todavía.', 'Cerrar', { duration: 4000 });
      return;
    }
    this.abrirEditor({
      tipoDocumento: r.tipo,
      nombre: `${r.etiqueta} personalizado`,
      definicion: disenoBase(r.cat),
    });
  }

  editar(d: TicketDisenoRow): void {
    this.abrirEditor({ disenoId: d.id, tipoDocumento: d.tipoDocumento });
  }

  private abrirEditor(data: Omit<DisenadorTicketData, 'tabId'>): void {
    const tabId = data.disenoId ? `ticket-diseno-${data.disenoId}` : `ticket-diseno-nuevo-${Date.now()}`;
    const titulo = data.disenoId
      ? `Ticket: ${this.disenos.find((x) => x.id === data.disenoId)?.nombre || data.disenoId}`
      : `Nuevo ticket: ${this.seleccionado?.etiqueta || ''}`;
    this.tabsService.openTabWithData(titulo, DisenadorTicketComponent, { ...data, tabId }, tabId, true);
  }

  async duplicar(d: TicketDisenoRow): Promise<void> {
    let definicion: DefinicionDiseno;
    try {
      definicion = JSON.parse(d.definicion);
    } catch {
      this.snackBar.open('El diseño tiene una definición dañada y no se puede duplicar.', 'Cerrar', { duration: 4000 });
      return;
    }
    await this.ejecutar(d, async () => {
      await this.svc.save({
        tipoDocumento: d.tipoDocumento,
        nombre: `Copia de ${d.nombre}`,
        impresoraId: d.impresoraId,
        modo: d.modo,
        layout: d.layout,
        definicion,
      });
    }, 'Diseño duplicado');
  }

  activar(d: TicketDisenoRow): void {
    this.ejecutar(d, () => this.svc.activar(d.id), `«${d.nombre}» activo para ${d.impresoraId == null ? 'todas las impresoras' : this.nombreImpresora(d)}`);
  }

  async restaurarFabrica(d: TicketDisenoRow): Promise<void> {
    const destino = d.impresoraId == null ? 'todas las impresoras' : `la impresora ${this.nombreImpresora(d)}`;
    const ok = await this.confirmar(
      'Restaurar fábrica',
      `Se desactiva «${d.nombre}» y ${this.seleccionado?.etiqueta || 'este documento'} vuelve a imprimirse como de fábrica en ${destino}.\nEl diseño no se borra.`,
    );
    if (ok) this.ejecutar(d, () => this.svc.desactivar(d.id), 'Restaurado el ticket de fábrica');
  }

  async borrar(d: TicketDisenoRow): Promise<void> {
    const ok = await this.confirmar('Borrar diseño', `¿Borrar el diseño «${d.nombre}»?${d.activo ? '\nEstá activo: se vuelve a imprimir el ticket de fábrica.' : ''}`);
    if (ok) this.ejecutar(d, () => this.svc.delete(d.id), 'Diseño borrado');
  }

  historial(d: TicketDisenoRow): void {
    this.dialog.open(HistorialTicketDisenoDialogComponent, { width: '480px', data: { diseno: d } });
  }

  private async ejecutar(d: TicketDisenoRow, fn: () => Promise<void>, ok: string): Promise<void> {
    this.ocupado[d.id] = true;
    try {
      await fn();
      this.snackBar.open(ok, 'Cerrar', { duration: 2500 });
    } catch (e: any) {
      this.snackBar.open(e?.message || 'No se pudo completar la acción', 'Cerrar', { duration: 5000 });
    } finally {
      this.ocupado[d.id] = false;
    }
  }

  private confirmar(title: string, message: string): Promise<boolean> {
    const ref = this.dialog.open(ConfirmationDialogComponent, { width: '420px', data: { title, message } });
    return firstValueFrom(ref.afterClosed()).then((r) => !!r);
  }
}
