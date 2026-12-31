import { Component, Inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TicketDisenoHistorial, TicketDisenoRow, TicketDisenosService } from '../ticket-disenos.service';

const ACCIONES: { [k: string]: string } = {
  CREAR: 'Creado', CREADO: 'Creado', EDITAR: 'Editado', EDITADO: 'Editado', GUARDAR: 'Guardado',
  ACTIVAR: 'Activado', ACTIVADO: 'Activado', DESACTIVAR: 'Restaurado a fábrica', DESACTIVADO: 'Restaurado a fábrica',
  BORRAR: 'Borrado', ELIMINAR: 'Borrado', DUPLICAR: 'Duplicado',
};

@Component({
  selector: 'app-historial-ticket-diseno-dialog',
  standalone: true,
  imports: [CommonModule, MatDialogModule, MatButtonModule, MatIconModule, MatProgressSpinnerModule],
  template: `
    <h2 mat-dialog-title>Historial: {{ data.diseno.nombre }}</h2>
    <mat-dialog-content>
      <div *ngIf="cargando" class="center"><mat-spinner diameter="32"></mat-spinner></div>
      <div *ngIf="!cargando && error" class="vacio">{{ error }}</div>
      <div *ngIf="!cargando && !error && filas.length === 0" class="vacio">Sin movimientos registrados.</div>
      <div class="fila" *ngFor="let h of filas">
        <mat-icon class="ico">history</mat-icon>
        <div class="txt">
          <div class="accion">{{ etiqueta(h.accion) }}</div>
          <div class="meta">{{ h.createdAt | date:'dd/MM/yyyy HH:mm' }} · {{ h.usuario?.nickname || 'Sistema' }}</div>
        </div>
      </div>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close>Cerrar</button>
    </mat-dialog-actions>
  `,
  styles: [`
    .center { display: flex; justify-content: center; padding: 24px; }
    .vacio { padding: 16px 0; opacity: .7; text-align: center; }
    .fila { display: flex; gap: 10px; align-items: center; padding: 6px 0; border-bottom: 1px solid rgba(128,128,128,.2); }
    .ico { opacity: .6; }
    .accion { font-weight: 600; }
    .meta { font-size: 12px; opacity: .7; }
  `],
})
export class HistorialTicketDisenoDialogComponent implements OnInit {
  filas: TicketDisenoHistorial[] = [];
  cargando = true;
  error = '';

  constructor(
    @Inject(MAT_DIALOG_DATA) public data: { diseno: TicketDisenoRow },
    private svc: TicketDisenosService,
  ) {}

  async ngOnInit(): Promise<void> {
    try {
      this.filas = (await this.svc.historial(this.data.diseno.id)) || [];
    } catch (e: any) {
      this.error = e?.message || 'No se pudo cargar el historial.';
    } finally {
      this.cargando = false;
    }
  }

  etiqueta(accion: string): string {
    return ACCIONES[String(accion || '').toUpperCase()] || accion;
  }
}
