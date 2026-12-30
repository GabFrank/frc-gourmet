import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { drCall, drMensajeError } from '../dr-mobile.utils';
import { ResultadoPreguntaVM, ResultadoSesionVM, fechaCorta, mapResultado } from '../votacion/votacion.models';

/**
 * Mis resultados (PWA) — `/rrhh/disciplina/mis-resultados`. Por sesión publicada: mi promedio
 * por pregunta frente al promedio del grupo (dr-mis-resultados). Resguardo §3: si el backend
 * marca `suficiente=false` no se muestra el promedio (pocas respuestas lo harían identificable).
 * La posición solo viene si estoy en el top publicado.
 */
@Component({
  selector: 'app-dr-mis-resultados',
  standalone: true,
  imports: [CommonModule, RouterLink, MatIconModule, MatButtonModule, MatProgressBarModule],
  template: `
    <div class="crud-page mres-page">
      <mat-progress-bar *ngIf="loading" mode="indeterminate"></mat-progress-bar>
      <p *ngIf="error" class="crud-error">{{ error }}</p>
      <button *ngIf="error" mat-stroked-button type="button" class="mres-btn-full" (click)="cargar()">
        <mat-icon>refresh</mat-icon> Reintentar
      </button>

      <ng-container *ngIf="!loading && !error">
        <div *ngIf="!resultados.length" class="mres-vacio">
          <mat-icon>insights</mat-icon>
          <h2>Todavía no hay resultados publicados</h2>
        </div>

        <section *ngFor="let r of resultados" class="mres-sesion">
          <header class="mres-head">
            <a class="mres-titulo" [routerLink]="['/rrhh/disciplina/votacion', r.periodoId]">{{ r.titulo }}</a>
            <span class="mres-fecha" *ngIf="r.fecha">{{ fechaCorta(r.fecha) }}</span>
          </header>
          <div *ngIf="r.posicion !== null" class="mres-posicion">
            <mat-icon>emoji_events</mat-icon> Quedaste en el puesto {{ r.posicion }}
          </div>

          <div class="mres-leyenda">
            <span><i class="mres-dot yo"></i> Mi promedio</span>
            <span><i class="mres-dot grupo"></i> Promedio del grupo</span>
          </div>

          <div class="mres-preg" *ngFor="let q of r.preguntas">
            <div class="mres-q">{{ q.texto }}</div>
            <ng-container *ngIf="q.suficiente && q.miPromedio !== null; else poco">
              <div class="mres-valores">
                <span class="mres-yo">{{ q.miPromedio | number: '1.1-1' }}</span>
                <span class="mres-vs">vs.</span>
                <span class="mres-grupo">{{ q.promedioGrupo !== null ? (q.promedioGrupo | number: '1.1-1') : '—' }}</span>
                <mat-icon *ngIf="q.promedioGrupo !== null" class="mres-tend" [class.up]="arriba(q)">
                  {{ arriba(q) ? 'trending_up' : 'trending_down' }}
                </mat-icon>
              </div>
              <span class="mres-cant">{{ q.cantidad }} {{ q.cantidad === 1 ? 'respuesta' : 'respuestas' }}</span>
            </ng-container>
            <ng-template #poco><p class="mres-poco">Pocas respuestas para mostrar</p></ng-template>
          </div>
          <p *ngIf="!r.preguntas.length" class="mres-poco">Sin preguntas con resultado.</p>
        </section>
      </ng-container>
    </div>
  `,
  styles: [
    `
      .mres-page { padding-bottom: 24px; }
      .mres-btn-full { width: 100%; min-height: 48px; }
      .mres-vacio { text-align: center; color: var(--text-secondary); padding: 32px 16px; }
      .mres-vacio h2 { color: var(--text-primary); margin: 8px 0 4px; font-size: 1.1rem; }
      .mres-vacio mat-icon { font-size: 56px; width: 56px; height: 56px; }
      .mres-sesion {
        border: 1px solid var(--border-color);
        background: var(--card-background);
        border-radius: 12px;
        padding: 12px;
        margin-bottom: 12px;
      }
      .mres-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
      .mres-titulo { font-weight: 700; color: var(--text-primary); text-decoration: none; font-size: 1.05rem; }
      .mres-fecha { font-size: 0.8rem; color: var(--text-secondary); flex: 0 0 auto; }
      .mres-posicion {
        display: flex; align-items: center; gap: 6px; margin-top: 8px; font-weight: 700; color: var(--warning-color);
      }
      .mres-leyenda { display: flex; gap: 16px; font-size: 0.75rem; color: var(--text-secondary); margin: 10px 0 4px; }
      .mres-dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 4px; vertical-align: middle; }
      .mres-dot.yo, .mres-yo { color: var(--info-color); }
      .mres-dot.yo { background: var(--info-color); }
      .mres-dot.grupo { background: var(--text-secondary); }
      .mres-preg { border-top: 1px solid var(--border-color); padding: 10px 0 4px; }
      .mres-q { font-size: 0.9rem; color: var(--text-primary); margin-bottom: 4px; }
      .mres-valores { display: flex; align-items: center; gap: 8px; }
      .mres-yo { font-size: 1.3rem; font-weight: 700; }
      .mres-vs { font-size: 0.8rem; color: var(--text-secondary); }
      .mres-grupo { font-size: 1.05rem; font-weight: 600; color: var(--text-secondary); }
      .mres-tend { color: var(--warning-color); }
      .mres-tend.up { color: var(--success-color); }
      .mres-cant { font-size: 0.75rem; color: var(--text-secondary); }
      .mres-poco { font-size: 0.85rem; color: var(--text-secondary); font-style: italic; margin: 2px 0 4px; }
    `,
  ],
})
export class MisResultadosPage implements OnInit {
  resultados: ResultadoSesionVM[] = [];
  loading = true;
  error: string | null = null;

  readonly fechaCorta = fechaCorta;

  ngOnInit(): void {
    this.cargar();
  }

  arriba(q: ResultadoPreguntaVM): boolean {
    return (q.miPromedio ?? 0) >= (q.promedioGrupo ?? 0);
  }

  async cargar(): Promise<void> {
    this.loading = true;
    this.error = null;
    try {
      const lista: any[] = (await drCall('dr-mis-resultados')) ?? [];
      this.resultados = lista.map(mapResultado);
    } catch (e) {
      this.error = drMensajeError(e);
    } finally {
      this.loading = false;
    }
  }
}
