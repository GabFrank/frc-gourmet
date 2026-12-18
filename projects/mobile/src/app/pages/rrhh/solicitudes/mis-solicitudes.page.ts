import { Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { ftCall, ftMensajeError } from '../funciones-tareas/ft-mobile.utils';
import { SOL_ESTADO_ETIQUETA, solMensajeError } from './solicitudes-mobile.utils';

/**
 * Mis solicitudes (PWA, RRHH_SOLICITUD_PROPIA): pedir un vale (con el disponible del mes), ver el hilo,
 * responder una consulta y cancelar. Si la ficha está incompleta, el servidor lo rechaza y mandamos a Mi perfil.
 * Ver docs/planes/PLAN-solicitudes-funcionario.md.
 */
@Component({
  selector: 'app-mis-solicitudes',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, MatCardModule, MatIconModule, MatButtonModule, MatFormFieldModule,
    MatInputModule, MatProgressBarModule, MatSnackBarModule],
  template: `
    <div class="crud-page ms">
      <mat-progress-bar *ngIf="loading" mode="indeterminate"></mat-progress-bar>
      <p *ngIf="error" class="crud-error">{{ error }}</p>

      <mat-card appearance="outlined" class="ms-card" *ngIf="disp">
        <div class="ms-titulo">Pedir un vale</div>
        <div class="ms-disp">
          Disponible este mes: <b>{{ disp.moneda?.simbolo }} {{ disp.disponible | number:'1.0-0' }}</b>
          <small>({{ disp.porcentaje }}% de tu sueldo, menos lo ya pedido)</small>
        </div>
        <ng-container *ngIf="!abierta; else yaHay">
          <mat-form-field appearance="outline" class="ms-full">
            <mat-label>Monto</mat-label>
            <input matInput type="number" inputmode="numeric" [(ngModel)]="monto" min="1" />
          </mat-form-field>
          <mat-form-field appearance="outline" class="ms-full">
            <mat-label>Para qué (opcional)</mat-label>
            <input matInput [(ngModel)]="nota" maxlength="200" />
          </mat-form-field>
          <button mat-flat-button color="primary" class="ms-full" (click)="pedir()" [disabled]="guardando || !(monto > 0)">
            <mat-icon>send</mat-icon> Pedir vale
          </button>
        </ng-container>
        <ng-template #yaHay><p class="ms-nota">Ya tenés una solicitud en curso. Esperá la respuesta o cancelala.</p></ng-template>
      </mat-card>

      <div class="ms-titulo ms-sep">Mis solicitudes</div>
      <p *ngIf="!loading && !lista.length" class="ms-nota">Todavía no hiciste ninguna.</p>
      <mat-card appearance="outlined" class="ms-card" *ngFor="let s of lista">
        <div class="ms-fila">
          <b>Vale {{ disp?.moneda?.simbolo }} {{ s.datos?.monto | number:'1.0-0' }}</b>
          <span class="ms-estado" [attr.data-estado]="s.estado">{{ etiqueta[s.estado] || s.estado }}</span>
        </div>
        <small>{{ s.creadaEn | date:'dd/MM HH:mm' }}<ng-container *ngIf="s.datos?.nota"> · {{ s.datos.nota }}</ng-container></small>
        <div class="ms-msg" *ngFor="let m of s.mensajes"><b>{{ m.autor }}:</b> {{ m.texto }}</div>
        <div class="ms-msg" *ngIf="s.respuesta"><b>{{ s.resueltaPor }}:</b> {{ s.respuesta }}</div>
        <p class="ms-nota" *ngIf="s.estado === 'APROBADA'">Autorizado: retiralo en la caja.</p>
        <ng-container *ngIf="s.estado === 'CONSULTA'">
          <mat-form-field appearance="outline" class="ms-full">
            <mat-label>Tu respuesta</mat-label>
            <input matInput [(ngModel)]="respuestas[s.id]" maxlength="500" />
          </mat-form-field>
          <button mat-stroked-button (click)="responder(s)" [disabled]="guardando || !respuestas[s.id]?.trim()">Responder</button>
        </ng-container>
        <button mat-button color="warn" *ngIf="s.estado === 'PENDIENTE' || s.estado === 'CONSULTA'" (click)="cancelar(s)" [disabled]="guardando">Cancelar</button>
      </mat-card>
    </div>
  `,
  styles: [`
    .ms { padding: 12px; display: flex; flex-direction: column; gap: 10px; }
    .ms-card { padding: 12px; display: flex; flex-direction: column; gap: 6px; }
    .ms-titulo { font-weight: 600; font-size: 16px; }
    .ms-sep { margin-top: 8px; }
    .ms-full { width: 100%; }
    .ms-disp small { display: block; opacity: .7; }
    .ms-nota { opacity: .75; margin: 4px 0; }
    .ms-fila { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .ms-estado { font-size: 12px; padding: 2px 8px; border-radius: 10px; background: rgba(127,127,127,.18); }
    .ms-estado[data-estado='APROBADA'] { background: rgba(46,125,50,.2); }
    .ms-estado[data-estado='RECHAZADA'] { background: rgba(198,40,40,.2); }
    .ms-estado[data-estado='CONSULTA'] { background: rgba(245,124,0,.25); }
    .ms-msg { font-size: 13px; padding: 4px 8px; border-left: 3px solid rgba(127,127,127,.4); }
  `],
})
export class MisSolicitudesPage implements OnInit {
  private snack = inject(MatSnackBar);
  private router = inject(Router);
  loading = false;
  guardando = false;
  error = '';
  disp: any = null;
  lista: any[] = [];
  monto: any = null;
  nota = '';
  respuestas: Record<number, string | undefined> = {};
  readonly etiqueta = SOL_ESTADO_ETIQUETA;

  get abierta(): boolean { return this.lista.some((s) => s.estado === 'PENDIENTE' || s.estado === 'CONSULTA'); }

  ngOnInit(): void { void this.cargar(); }

  async cargar(): Promise<void> {
    this.loading = true;
    this.error = '';
    try {
      [this.disp, this.lista] = await Promise.all([ftCall('sol-vale-disponible'), ftCall('sol-mis-solicitudes')]);
    } catch (e) {
      this.error = ftMensajeError(e, 'No se pudieron cargar tus solicitudes');
    } finally {
      this.loading = false;
    }
  }

  private async accion(fn: () => Promise<any>, ok: string): Promise<void> {
    this.guardando = true;
    try {
      await fn();
      this.snack.open(ok, 'OK', { duration: 2500 });
      await this.cargar();
    } catch (e) {
      const msg = solMensajeError(e, 'No se pudo completar');
      if (/COMPLETÁ TU FICHA/i.test(msg)) {
        this.snack.open('Completá tu ficha antes de pedir un vale', 'OK', { duration: 4000 });
        void this.router.navigateByUrl('/rrhh/mi-perfil');
        return;
      }
      this.snack.open(msg, 'OK', { duration: 5000 });
    } finally {
      this.guardando = false;
    }
  }

  pedir(): Promise<void> {
    const datos = { monto: Number(this.monto), monedaId: this.disp?.moneda?.id, nota: this.nota?.trim() || null };
    return this.accion(async () => {
      await ftCall('sol-crear', { tipo: 'VALE', datos });
      this.monto = null;
      this.nota = '';
    }, 'Solicitud enviada');
  }

  responder(s: any): Promise<void> {
    return this.accion(() => ftCall('sol-responder-consulta', s.id, this.respuestas[s.id]!.trim()), 'Respuesta enviada');
  }

  cancelar(s: any): Promise<void> {
    return this.accion(() => ftCall('sol-cancelar', s.id), 'Solicitud cancelada');
  }
}
