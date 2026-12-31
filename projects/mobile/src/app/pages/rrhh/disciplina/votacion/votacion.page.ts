import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { drCall, drMensajeError } from '../dr-mobile.utils';
import { ESTADO_SESION_TEXTO, SesionItemVM, fechaHora, mapSesionItem } from './votacion.models';

/**
 * Votaciones (PWA): lista las sesiones del usuario (dr-mis-sesiones) con enlace al detalle
 * `/rrhh/disciplina/votacion/:periodoId`, donde se vota o se ve el estado/resultado.
 */
@Component({
  selector: 'app-votacion',
  standalone: true,
  imports: [CommonModule, RouterLink, MatIconModule, MatButtonModule, MatProgressBarModule],
  template: `
    <div class="crud-page vl-page">
      <mat-progress-bar *ngIf="loading" mode="indeterminate"></mat-progress-bar>
      <p *ngIf="error" class="crud-error">{{ error }}</p>
      <button *ngIf="error" mat-stroked-button type="button" class="vl-btn-full" (click)="cargar()">
        <mat-icon>refresh</mat-icon> Reintentar
      </button>

      <ng-container *ngIf="!loading && !error">
        <div *ngIf="!sesiones.length" class="vl-vacio">
          <mat-icon>how_to_vote</mat-icon>
          <h2>No tenés votaciones por ahora</h2>
        </div>

        <a
          *ngFor="let s of sesiones"
          class="vl-item"
          [class.pendiente]="pendiente(s)"
          [routerLink]="['/rrhh/disciplina/votacion', s.periodoId]"
        >
          <mat-icon class="vl-icon">{{ icono(s) }}</mat-icon>
          <div class="vl-main">
            <span class="vl-titulo">{{ s.titulo }}</span>
            <span class="vl-sub">
              {{ estadoTexto(s) }}
              <ng-container *ngIf="s.estado === 'ABIERTO' && s.cierraEn"> · cierra {{ fechaHora(s.cierraEn) }}</ng-container>
            </span>
          </div>
          <span *ngIf="pendiente(s)" class="vl-chip">Votar</span>
          <mat-icon class="vl-chev">chevron_right</mat-icon>
        </a>

        <a mat-stroked-button class="vl-btn-full vl-resultados" routerLink="/rrhh/disciplina/mis-resultados">
          <mat-icon>insights</mat-icon> Mis resultados
        </a>
      </ng-container>
    </div>
  `,
  styles: [
    `
      .vl-page { padding-bottom: 24px; }
      .vl-btn-full { width: 100%; min-height: 48px; }
      .vl-resultados { margin-top: 16px; }
      .vl-vacio { text-align: center; color: var(--text-secondary); padding: 32px 16px; }
      .vl-vacio h2 { color: var(--text-primary); margin: 8px 0 4px; font-size: 1.1rem; }
      .vl-vacio mat-icon { font-size: 56px; width: 56px; height: 56px; color: var(--text-secondary); }
      .vl-item {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 12px;
        margin-bottom: 10px;
        border-radius: 12px;
        border: 1px solid var(--border-color);
        background: var(--card-background);
        color: var(--text-primary);
        text-decoration: none;
        min-height: 56px;
      }
      .vl-item.pendiente { border-color: var(--info-color); }
      .vl-icon { color: var(--text-secondary); flex: 0 0 auto; }
      .vl-item.pendiente .vl-icon { color: var(--info-color); }
      .vl-main { display: flex; flex-direction: column; flex: 1; min-width: 0; }
      .vl-titulo { font-weight: 700; }
      .vl-sub { font-size: 0.8rem; color: var(--text-secondary); }
      .vl-chip {
        flex: 0 0 auto;
        font-size: 0.75rem;
        font-weight: 700;
        padding: 4px 10px;
        border-radius: 999px;
        color: var(--info-color);
        background: color-mix(in srgb, var(--info-color) 18%, transparent);
      }
      .vl-chev { color: var(--text-secondary); flex: 0 0 auto; }
    `,
  ],
})
export class VotacionPage implements OnInit {
  sesiones: SesionItemVM[] = [];
  loading = true;
  error: string | null = null;

  readonly fechaHora = fechaHora;

  ngOnInit(): void {
    this.cargar();
  }

  async cargar(): Promise<void> {
    this.loading = true;
    this.error = null;
    try {
      const lista: any[] = (await drCall('dr-mis-sesiones')) ?? [];
      // Primero las abiertas sin votar; después el resto en el orden del backend.
      this.sesiones = lista.map(mapSesionItem).sort((a, b) => Number(this.pendiente(b)) - Number(this.pendiente(a)));
    } catch (e) {
      this.error = drMensajeError(e);
    } finally {
      this.loading = false;
    }
  }

  pendiente(s: SesionItemVM): boolean {
    return s.estado === 'ABIERTO' && !s.yaVote;
  }

  icono(s: SesionItemVM): string {
    if (s.estado === 'APROBADO') return 'emoji_events';
    if (s.estado === 'CERRADO') return 'lock';
    return s.yaVote ? 'task_alt' : 'how_to_vote';
  }

  estadoTexto(s: SesionItemVM): string {
    if (s.estado === 'ABIERTO') return s.yaVote ? 'Ya votaste' : 'Abierta';
    return ESTADO_SESION_TEXTO[s.estado] ?? s.estado;
  }
}
