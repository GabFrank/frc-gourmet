import { Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { ftCall, ftMensajeError } from '../funciones-tareas/ft-mobile.utils';
import { SOL_ESTADO_ETIQUETA, solMensajeError } from './solicitudes-mobile.utils';

/**
 * Bandeja de solicitudes (PWA, RRHH_SOLICITUD_GESTIONAR): consultar, autorizar o rechazar.
 * Autorizar NO paga: el vale queda pendiente de pago en la caja (PdV o caja mayor).
 */
@Component({
  selector: 'app-solicitudes-bandeja',
  standalone: true,
  imports: [CommonModule, FormsModule, MatCardModule, MatIconModule, MatButtonModule, MatButtonToggleModule,
    MatFormFieldModule, MatInputModule, MatProgressBarModule, MatSnackBarModule],
  template: `
    <div class="crud-page sb">
      <mat-button-toggle-group [(ngModel)]="filtro" (change)="cargar()">
        <mat-button-toggle value="">Abiertas</mat-button-toggle>
        <mat-button-toggle value="APROBADA">Autorizadas</mat-button-toggle>
        <mat-button-toggle value="RECHAZADA">Rechazadas</mat-button-toggle>
      </mat-button-toggle-group>
      <mat-progress-bar *ngIf="loading" mode="indeterminate"></mat-progress-bar>
      <p *ngIf="error" class="crud-error">{{ error }}</p>
      <p *ngIf="!loading && !lista.length" class="sb-nota">No hay solicitudes.</p>

      <mat-card appearance="outlined" class="sb-card" *ngFor="let s of lista">
        <div class="sb-fila">
          <b>{{ s.funcionario }}</b>
          <span class="sb-estado" [attr.data-estado]="s.estado">{{ etiqueta[s.estado] || s.estado }}</span>
        </div>
        <div>Vale <b>{{ s.datos?.monto | number:'1.0-0' }}</b> · {{ s.creadaEn | date:'dd/MM HH:mm' }}</div>
        <small *ngIf="s.datos?.nota">{{ s.datos.nota }}</small>
        <div class="sb-msg" *ngFor="let m of s.mensajes"><b>{{ m.autor }}:</b> {{ m.texto }}</div>
        <div class="sb-msg" *ngIf="s.respuesta"><b>{{ s.resueltaPor }}:</b> {{ s.respuesta }}</div>
        <ng-container *ngIf="s.estado === 'PENDIENTE'">
          <mat-form-field appearance="outline" class="sb-full">
            <mat-label>Consulta, motivo de rechazo o comentario</mat-label>
            <input matInput [(ngModel)]="textos[s.id]" maxlength="500" />
          </mat-form-field>
          <div class="sb-acciones">
            <button mat-flat-button color="primary" (click)="aprobar(s)" [disabled]="guardando">Autorizar</button>
            <button mat-stroked-button (click)="consultar(s)" [disabled]="guardando || !textos[s.id]?.trim()">Consultar</button>
            <button mat-button color="warn" (click)="rechazar(s)" [disabled]="guardando || !textos[s.id]?.trim()">Rechazar</button>
          </div>
        </ng-container>
      </mat-card>
    </div>
  `,
  styles: [`
    .sb { padding: 12px; display: flex; flex-direction: column; gap: 10px; }
    .sb-card { padding: 12px; display: flex; flex-direction: column; gap: 6px; }
    .sb-full { width: 100%; }
    .sb-nota { opacity: .75; }
    .sb-fila { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .sb-acciones { display: flex; gap: 8px; flex-wrap: wrap; }
    .sb-estado { font-size: 12px; padding: 2px 8px; border-radius: 10px; background: rgba(127,127,127,.18); }
    .sb-estado[data-estado='APROBADA'] { background: rgba(46,125,50,.2); }
    .sb-estado[data-estado='RECHAZADA'] { background: rgba(198,40,40,.2); }
    .sb-estado[data-estado='CONSULTA'] { background: rgba(245,124,0,.25); }
    .sb-msg { font-size: 13px; padding: 4px 8px; border-left: 3px solid rgba(127,127,127,.4); }
  `],
})
export class SolicitudesBandejaPage implements OnInit {
  private snack = inject(MatSnackBar);
  loading = false;
  guardando = false;
  error = '';
  filtro = '';
  lista: any[] = [];
  textos: Record<number, string | undefined> = {};
  readonly etiqueta = SOL_ESTADO_ETIQUETA;

  ngOnInit(): void { void this.cargar(); }

  async cargar(): Promise<void> {
    this.loading = true;
    this.error = '';
    try {
      // Sin estado, el servidor devuelve las abiertas (pendientes y en consulta).
      this.lista = await ftCall('sol-bandeja', this.filtro ? { estado: this.filtro } : {});
    } catch (e) {
      this.error = ftMensajeError(e, 'No se pudo cargar la bandeja');
    } finally {
      this.loading = false;
    }
  }

  private async accion(fn: () => Promise<any>, ok: string): Promise<void> {
    this.guardando = true;
    try {
      await fn();
      this.snack.open(ok, 'OK', { duration: 2500 });
    } catch (e) {
      this.snack.open(solMensajeError(e, 'No se pudo completar'), 'OK', { duration: 5000 });
    } finally {
      this.guardando = false;
      await this.cargar();
    }
  }

  aprobar(s: any): Promise<void> {
    return this.accion(() => ftCall('sol-aprobar', s.id, this.textos[s.id]?.trim() || undefined), 'Vale autorizado: queda pendiente de pago en caja');
  }

  consultar(s: any): Promise<void> {
    return this.accion(() => ftCall('sol-consultar', s.id, this.textos[s.id]!.trim()), 'Consulta enviada');
  }

  rechazar(s: any): Promise<void> {
    return this.accion(() => ftCall('sol-rechazar', s.id, this.textos[s.id]!.trim()), 'Solicitud rechazada');
  }
}
