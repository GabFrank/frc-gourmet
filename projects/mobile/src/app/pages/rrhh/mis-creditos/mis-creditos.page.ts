import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { ftCall, ftMensajeError } from '../funciones-tareas/ft-mobile.utils';

/** Lo que devuelve `red-mis-creditos` (electron/services/red/red-mis-creditos.ts). */
export interface CompraRedVM { uuid: string; comprobante: string | null; fecha: string; periodo: string; estado: string; monto: number; pendiente: number }
export interface CreditoRedVM { empresaParId: number; empresa: string; limite: number; usado: number; disponible: number; cantidadCompras: number; compras: CompraRedVM[] }

export const RED_ESTADO_ETIQUETA: Record<string, string> = {
  VIGENTE: 'Pendiente',
  PENDIENTE_VINCULO: 'En revisión',
  EN_RECLAMO: 'En reclamo',
};

/** Porcentaje usado del límite (0..100) para la barra; sin límite, 100 si hay algo usado. */
export function porcentajeUsado(c: Pick<CreditoRedVM, 'limite' | 'usado'>): number {
  if (!(c.limite > 0)) return c.usado > 0 ? 100 : 0;
  return Math.min(100, Math.round((c.usado / c.limite) * 100));
}

/**
 * Mis créditos (PWA, RRHH_DR_MIS_DATOS, #425): el crédito del funcionario en cada empresa de la red de
 * convenios (Bodega, Farmacia…): límite, usado, disponible y las compras abiertas. Ver PLAN-pwa-creditos-red.md.
 */
@Component({
  selector: 'app-mis-creditos',
  standalone: true,
  imports: [CommonModule, MatCardModule, MatIconModule, MatButtonModule, MatProgressBarModule],
  template: `
    <div class="crud-page mc">
      <mat-progress-bar *ngIf="loading" mode="indeterminate"></mat-progress-bar>
      <p *ngIf="error" class="crud-error">{{ error }}</p>

      <p *ngIf="!loading && !error && !creditos.length" class="mc-nota mc-vacio">
        <mat-icon>credit_card_off</mat-icon><br />
        Todavía no tenés crédito habilitado en las empresas de la red de convenios.
      </p>

      <mat-card appearance="outlined" class="mc-card" *ngFor="let c of creditos">
        <div class="mc-titulo">Crédito en {{ c.empresa }}</div>
        <div class="mc-disp">
          <span>Disponible</span>
          <b>₲ {{ c.disponible | number:'1.0-0' }}</b>
        </div>
        <mat-progress-bar mode="determinate" [value]="porcentaje(c)" [color]="porcentaje(c) >= 90 ? 'warn' : 'primary'"></mat-progress-bar>
        <div class="mc-fila"><span>Límite</span><span>₲ {{ c.limite | number:'1.0-0' }}</span></div>
        <div class="mc-fila"><span>Usado</span><span>₲ {{ c.usado | number:'1.0-0' }}</span></div>

        <div class="mc-sub" *ngIf="c.compras.length">Compras pendientes ({{ c.cantidadCompras }})</div>
        <div class="mc-compra" *ngFor="let v of c.compras">
          <div class="mc-fila">
            <span>{{ v.fecha | date:'dd/MM/yyyy' }}<ng-container *ngIf="v.comprobante"> · N.º {{ v.comprobante }}</ng-container></span>
            <b>₲ {{ v.pendiente | number:'1.0-0' }}</b>
          </div>
          <small>
            <span class="mc-estado" [attr.data-estado]="v.estado">{{ etiqueta[v.estado] || v.estado }}</span>
            <ng-container *ngIf="v.pendiente !== v.monto"> · de ₲ {{ v.monto | number:'1.0-0' }}</ng-container>
          </small>
        </div>
        <p class="mc-nota" *ngIf="c.cantidadCompras > c.compras.length">Se muestran las {{ c.compras.length }} más recientes.</p>
      </mat-card>

      <p *ngIf="creditos.length" class="mc-nota">
        Es un saldo de referencia: el límite real lo controla la caja de cada empresa, y una compra reciente puede tardar en aparecer.
      </p>
      <button mat-stroked-button (click)="cargar()" [disabled]="loading"><mat-icon>refresh</mat-icon> Actualizar</button>
    </div>
  `,
  styles: [`
    .mc { padding: 12px; display: flex; flex-direction: column; gap: 10px; }
    .mc-card { padding: 12px; display: flex; flex-direction: column; gap: 6px; }
    .mc-titulo { font-weight: 600; font-size: 16px; }
    .mc-disp { display: flex; justify-content: space-between; align-items: baseline; }
    .mc-disp b { font-size: 22px; }
    .mc-fila { display: flex; justify-content: space-between; gap: 8px; font-size: 14px; }
    .mc-sub { font-weight: 600; margin-top: 8px; }
    .mc-compra { padding: 6px 0; border-top: 1px solid rgba(127,127,127,.2); }
    .mc-estado { font-size: 12px; padding: 1px 8px; border-radius: 10px; background: rgba(127,127,127,.18); }
    .mc-estado[data-estado='EN_RECLAMO'] { background: rgba(245,124,0,.25); }
    .mc-nota { opacity: .75; margin: 4px 0; font-size: 13px; }
    .mc-vacio { text-align: center; padding: 24px 8px; }
  `],
})
export class MisCreditosPage implements OnInit {
  loading = false;
  error = '';
  creditos: CreditoRedVM[] = [];
  readonly etiqueta = RED_ESTADO_ETIQUETA;
  readonly porcentaje = porcentajeUsado;

  ngOnInit(): void { void this.cargar(); }

  async cargar(): Promise<void> {
    this.loading = true;
    this.error = '';
    try {
      this.creditos = (await ftCall('red-mis-creditos') as CreditoRedVM[]) || [];
    } catch (e) {
      this.error = ftMensajeError(e, 'No se pudieron cargar tus créditos');
    } finally {
      this.loading = false;
    }
  }
}
