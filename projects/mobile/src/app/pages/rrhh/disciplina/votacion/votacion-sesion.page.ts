import { Component, OnDestroy, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Subscription } from 'rxjs';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { drCall, drMensajeError } from '../dr-mobile.utils';
import { VotacionFormComponent } from './votacion-form.component';
import { SesionVM, fechaHora, mapSesion } from './votacion.models';

/**
 * Detalle de una sesión de votación (PWA) — `/rrhh/disciplina/votacion/:periodoId`. Es la
 * pantalla que abren la notificación push y la bandeja (accionUrl). Según dr-get-sesion:
 * ABIERTO + puedoVotar + !yaVote → formulario; ya votó → aviso con cierre y avance;
 * CERRADO → resultados pendientes; APROBADO → ranking publicado (si viene) + Mis resultados.
 */
@Component({
  selector: 'app-votacion-sesion',
  standalone: true,
  imports: [CommonModule, RouterLink, MatIconModule, MatButtonModule, MatProgressBarModule, VotacionFormComponent],
  template: `
    <div class="crud-page vs-page">
      <mat-progress-bar *ngIf="loading" mode="indeterminate"></mat-progress-bar>
      <p *ngIf="error" class="crud-error">{{ error }}</p>
      <button *ngIf="error" mat-stroked-button type="button" class="vs-btn-full" (click)="cargar()">
        <mat-icon>refresh</mat-icon> Reintentar
      </button>

      <ng-container *ngIf="!loading && !error && sesion as s">
        <!-- Votar -->
        <ng-container *ngIf="puedeVotar(s); else estadoTpl">
          <p *ngIf="s.descripcion" class="vs-desc">{{ s.descripcion }}</p>
          <p *ngIf="s.cierraEn" class="vs-cierre"><mat-icon>schedule</mat-icon> Cierra el {{ fechaHora(s.cierraEn) }}</p>
          <app-votacion-form [sesion]="s" (votado)="cargar()" (refrescar)="cargar()"></app-votacion-form>
        </ng-container>

        <ng-template #estadoTpl>
          <h2 class="vs-titulo">{{ s.titulo }}</h2>
          <p *ngIf="s.descripcion" class="vs-desc">{{ s.descripcion }}</p>

          <!-- Abierta y ya votó -->
          <div *ngIf="s.estado === 'ABIERTO' && s.yaVote" class="vs-card ok">
            <mat-icon>task_alt</mat-icon>
            <div>
              <h3>Ya votaste.<ng-container *ngIf="s.cierraEn"> Cierra el {{ fechaHora(s.cierraEn) }}</ng-container></h3>
              <ng-container *ngTemplateOutlet="avanceTpl"></ng-container>
            </div>
          </div>

          <!-- Abierta pero no le toca -->
          <div *ngIf="s.estado === 'ABIERTO' && !s.yaVote && !s.puedoVotar" class="vs-card">
            <mat-icon>info</mat-icon>
            <div>
              <h3>No participás de esta votación.</h3>
              <p *ngIf="s.cierraEn">Cierra el {{ fechaHora(s.cierraEn) }}</p>
              <ng-container *ngTemplateOutlet="avanceTpl"></ng-container>
            </div>
          </div>

          <!-- Cerrada -->
          <div *ngIf="s.estado === 'CERRADO'" class="vs-card">
            <mat-icon>lock</mat-icon>
            <div>
              <h3>Votación cerrada, resultados pendientes de publicación.</h3>
              <ng-container *ngTemplateOutlet="avanceTpl"></ng-container>
            </div>
          </div>

          <!-- Publicada -->
          <ng-container *ngIf="s.estado === 'APROBADO'">
            <div class="vs-card ok">
              <mat-icon>emoji_events</mat-icon>
              <div><h3>Resultados publicados.</h3></div>
            </div>

            <div *ngIf="s.ranking?.length" class="vs-ranking">
              <div class="vs-rank-row" *ngFor="let r of s.ranking">
                <span class="vs-pos" [class.top]="r.posicion <= 3">{{ r.posicion }}</span>
                <span class="vs-nombre">{{ r.nombre }}</span>
                <span class="vs-puntaje" *ngIf="r.puntaje !== null">{{ r.puntaje | number: '1.0-2' }}</span>
              </div>
            </div>

            <a mat-flat-button color="primary" class="vs-btn-full vs-mt" routerLink="/rrhh/disciplina/mis-resultados">
              <mat-icon>insights</mat-icon> Mis resultados
            </a>
          </ng-container>
        </ng-template>

        <ng-template #avanceTpl>
          <ng-container *ngIf="s.avance && s.avance.total > 0">
            <p class="vs-avance">Votaron {{ s.avance.votaron }} de {{ s.avance.total }}</p>
            <mat-progress-bar mode="determinate" [value]="(s.avance.votaron / s.avance.total) * 100"></mat-progress-bar>
          </ng-container>
        </ng-template>

        <a mat-stroked-button class="vs-btn-full vs-mt" routerLink="/rrhh/disciplina/votacion">
          <mat-icon>list</mat-icon> Todas mis votaciones
        </a>
      </ng-container>
    </div>
  `,
  styles: [
    `
      .vs-page { padding-bottom: 24px; }
      .vs-btn-full { width: 100%; min-height: 48px; }
      .vs-mt { margin-top: 16px; }
      .vs-titulo { margin: 4px 0 8px; font-size: 1.15rem; font-weight: 700; color: var(--text-primary); }
      .vs-desc { color: var(--text-secondary); font-size: 0.9rem; margin: 0 0 10px; white-space: pre-line; }
      .vs-cierre { display: flex; align-items: center; gap: 6px; font-size: 0.85rem; color: var(--text-secondary); margin: 0 0 10px; }
      .vs-cierre mat-icon { font-size: 18px; width: 18px; height: 18px; }
      .vs-card {
        display: flex;
        gap: 12px;
        align-items: flex-start;
        padding: 14px;
        border-radius: 12px;
        border: 1px solid var(--border-color);
        background: var(--card-background);
        color: var(--text-primary);
      }
      .vs-card h3 { margin: 0 0 6px; font-size: 1rem; font-weight: 700; }
      .vs-card p { margin: 0 0 6px; color: var(--text-secondary); font-size: 0.85rem; }
      .vs-card > mat-icon { color: var(--text-secondary); flex: 0 0 auto; }
      .vs-card > div { flex: 1; min-width: 0; }
      .vs-card.ok > mat-icon { color: var(--success-color); }
      .vs-avance { margin: 4px 0 6px !important; }
      .vs-ranking {
        margin-top: 12px;
        border-radius: 12px;
        border: 1px solid var(--border-color);
        background: var(--card-background);
        overflow: hidden;
      }
      .vs-rank-row { display: flex; align-items: center; gap: 12px; padding: 10px 12px; border-top: 1px solid var(--border-color); }
      .vs-rank-row:first-child { border-top: none; }
      .vs-pos {
        flex: 0 0 32px;
        height: 32px;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        font-weight: 700;
        color: var(--text-secondary);
        border: 1px solid var(--border-color);
      }
      .vs-pos.top { color: var(--warning-color); border-color: var(--warning-color); }
      .vs-nombre { flex: 1; font-weight: 600; color: var(--text-primary); }
      .vs-puntaje { font-weight: 700; color: var(--text-primary); }
    `,
  ],
})
export class VotacionSesionPage implements OnInit, OnDestroy {
  private readonly route = inject(ActivatedRoute);
  private sub?: Subscription;

  periodoId: number | null = null;
  sesion: SesionVM | null = null;
  loading = true;
  error: string | null = null;

  readonly fechaHora = fechaHora;

  ngOnInit(): void {
    // paramMap: si una notificación navega a otra sesión con la página abierta, se recarga.
    this.sub = this.route.paramMap.subscribe((pm) => {
      const id = Number(pm.get('periodoId'));
      this.periodoId = Number.isInteger(id) && id > 0 ? id : null;
      this.sesion = null;
      this.cargar();
    });
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
  }

  async cargar(): Promise<void> {
    this.error = null;
    if (this.periodoId === null) {
      this.loading = false;
      this.error = 'Votación inválida';
      return;
    }
    this.loading = true;
    try {
      const data = await drCall('dr-get-sesion', this.periodoId);
      if (!data) throw new Error('No se encontró la votación');
      this.sesion = mapSesion(data);
    } catch (e) {
      this.error = drMensajeError(e);
    } finally {
      this.loading = false;
    }
  }

  puedeVotar(s: SesionVM): boolean {
    return s.estado === 'ABIERTO' && s.puedoVotar && !s.yaVote;
  }
}
