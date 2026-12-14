import { Component, EventEmitter, Input, OnChanges, Output, SimpleChanges, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { drCall, drMensajeError } from '../dr-mobile.utils';
import { PreguntaVM, SesionVM, Valor } from './votacion.models';

/**
 * Formulario de voto de una sesión (PWA): un paso por compañero con todas las preguntas, una
 * revisión y un ÚNICO envío (dr-votar). El backend no guarda quién votó qué en las anónimas:
 * las respuestas nunca se registran en consola ni en logs.
 */
@Component({
  selector: 'app-votacion-form',
  standalone: true,
  imports: [
    CommonModule, FormsModule, MatIconModule, MatButtonModule, MatFormFieldModule, MatInputModule,
    MatProgressBarModule, MatSnackBarModule,
  ],
  template: `
    <div class="vt-page">
      <div class="vt-anonimo" *ngIf="sesion.anonima; else nominal">
        <mat-icon>lock</mat-icon>
        <span>Tus votos son <b>anónimos</b>: nadie, ni el administrador, ve qué votaste.</span>
      </div>
      <ng-template #nominal>
        <div class="vt-anonimo vt-nominal">
          <mat-icon>visibility</mat-icon>
          <span>Esta votación <b>no es anónima</b>: el administrador puede ver qué votaste.</span>
        </div>
      </ng-template>

      <ng-container *ngIf="sesion as enc">
          <h2 class="vt-titulo">{{ enc.titulo }}</h2>

          <div *ngIf="!enc.evaluados.length || !enc.preguntas.length" class="vt-listo">
            <mat-icon>info</mat-icon>
            <p *ngIf="!enc.evaluados.length">No hay compañeros para evaluar en esta encuesta.</p>
            <p *ngIf="!enc.preguntas.length">La encuesta no tiene preguntas activas.</p>
          </div>

          <ng-container *ngIf="enc.evaluados.length && enc.preguntas.length">
            <div class="vt-progreso">
              <span *ngIf="!enRevision">Compañero {{ paso + 1 }} de {{ enc.evaluados.length }}</span>
              <span *ngIf="enRevision">Revisión</span>
              <span>{{ completos }} / {{ enc.evaluados.length }} completos</span>
            </div>
            <mat-progress-bar mode="determinate" [value]="progreso"></mat-progress-bar>

            <!-- Un compañero por pantalla -->
            <ng-container *ngIf="!enRevision && enc.evaluados[paso] as ev">
              <h3 class="vt-nombre">{{ ev.nombre }}</h3>

              <div class="vt-pregunta" *ngFor="let q of enc.preguntas">
                <div class="vt-q-texto">
                  {{ q.texto }} <span *ngIf="q.obligatoria" class="vt-oblig" aria-label="Obligatoria">*</span>
                </div>

                <div *ngIf="q.tipo === 'ESCALA'" class="vt-escala">
                  <button
                    *ngFor="let v of q.valores"
                    type="button"
                    class="vt-opcion"
                    [class.sel]="resp(ev.id, q.id) === v"
                    [attr.aria-pressed]="resp(ev.id, q.id) === v"
                    (click)="set(ev.id, q.id, v)"
                  >
                    {{ v }}
                  </button>
                </div>

                <div *ngIf="q.tipo === 'SI_NO'" class="vt-escala">
                  <button
                    type="button"
                    class="vt-opcion si"
                    [class.sel]="resp(ev.id, q.id) === true"
                    [attr.aria-pressed]="resp(ev.id, q.id) === true"
                    (click)="set(ev.id, q.id, true)"
                  >
                    Sí
                  </button>
                  <button
                    type="button"
                    class="vt-opcion no"
                    [class.sel]="resp(ev.id, q.id) === false"
                    [attr.aria-pressed]="resp(ev.id, q.id) === false"
                    (click)="set(ev.id, q.id, false)"
                  >
                    No
                  </button>
                </div>

                <p *ngIf="q.tipo === 'TEXTO'" class="vt-texto-aviso">
                  <mat-icon>info</mat-icon> Tu comentario lo lee el administrador; evitá datos que te identifiquen.
                </p>
                <mat-form-field *ngIf="q.tipo === 'TEXTO'" appearance="outline" class="vt-texto">
                  <mat-label>Tu comentario{{ q.obligatoria ? '' : ' (opcional)' }}</mat-label>
                  <textarea
                    matInput
                    rows="3"
                    maxlength="500"
                    autocomplete="off"
                    [ngModel]="resp(ev.id, q.id) ?? ''"
                    (ngModelChange)="set(ev.id, q.id, $event)"
                  ></textarea>
                </mat-form-field>
              </div>

              <p *ngIf="!completo(ev.id)" class="vt-falta">Respondé las preguntas obligatorias (*) para seguir.</p>

              <div class="vt-nav">
                <button mat-stroked-button type="button" class="vt-nav-btn" [disabled]="paso === 0" (click)="mover(-1)">
                  <mat-icon>chevron_left</mat-icon> Anterior
                </button>
                <button
                  mat-flat-button
                  color="primary"
                  type="button"
                  class="vt-nav-btn"
                  [disabled]="!completo(ev.id)"
                  (click)="mover(1)"
                >
                  {{ paso === enc.evaluados.length - 1 ? 'Revisar' : 'Siguiente' }}
                  <mat-icon iconPositionEnd>chevron_right</mat-icon>
                </button>
              </div>
            </ng-container>

            <!-- Revisión -->
            <ng-container *ngIf="enRevision">
              <div class="vt-rev" *ngFor="let ev of enc.evaluados; let i = index">
                <div class="vt-rev-head">
                  <span class="vt-rev-nombre">{{ ev.nombre }}</span>
                  <button mat-button type="button" (click)="irA(i)"><mat-icon>edit</mat-icon> Editar</button>
                </div>
                <div class="vt-rev-row" *ngFor="let q of enc.preguntas">
                  <span class="vt-rev-q">{{ q.texto }}</span>
                  <span class="vt-rev-v">{{ mostrar(ev.id, q) }}</span>
                </div>
              </div>

              <div class="vt-anonimo vt-anonimo-final">
                <mat-icon>lock</mat-icon>
                <span>Se envía una sola vez y no se puede cambiar después.<ng-container *ngIf="enc.anonima"> Nadie, ni el administrador, verá qué votaste.</ng-container></span>
              </div>

              <div class="vt-nav">
                <button mat-stroked-button type="button" class="vt-nav-btn" [disabled]="enviando" (click)="mover(-1)">
                  <mat-icon>chevron_left</mat-icon> Volver
                </button>
                <button
                  mat-flat-button
                  color="primary"
                  type="button"
                  class="vt-nav-btn"
                  [disabled]="enviando || completos < enc.evaluados.length"
                  (click)="enviar()"
                >
                  <mat-icon>send</mat-icon> Enviar voto
                </button>
              </div>
              <mat-progress-bar *ngIf="enviando" mode="indeterminate"></mat-progress-bar>
            </ng-container>
          </ng-container>
      </ng-container>
    </div>
  `,
  styles: [
    `
      .vt-page { padding-bottom: 24px; }
      .vt-anonimo {
        display: flex;
        gap: 10px;
        align-items: flex-start;
        padding: 10px 12px;
        margin-bottom: 12px;
        border-radius: 12px;
        font-size: 0.85rem;
        color: var(--text-primary);
        background: color-mix(in srgb, var(--info-color) 14%, transparent);
        border: 1px solid color-mix(in srgb, var(--info-color) 40%, transparent);
      }
      .vt-anonimo mat-icon { color: var(--info-color); flex: 0 0 auto; }
      .vt-anonimo-final { margin-top: 12px; }
      .vt-nominal { background: color-mix(in srgb, var(--warning-color) 14%, transparent);
        border-color: color-mix(in srgb, var(--warning-color) 40%, transparent); }
      .vt-nominal mat-icon { color: var(--warning-color); }
      .vt-texto-aviso { display: flex; gap: 6px; align-items: center; font-size: 0.78rem;
        color: var(--text-secondary); margin: 0 0 6px; }
      .vt-texto-aviso mat-icon { font-size: 16px; width: 16px; height: 16px; }
      .vt-encuestas { display: flex; gap: 8px; overflow-x: auto; padding: 0 0 12px; }
      .vt-chip {
        flex: 0 0 auto;
        border: 1px solid var(--border-color);
        background: transparent;
        color: var(--text-secondary);
        border-radius: 999px;
        padding: 8px 16px;
        font-size: 0.85rem;
        font-weight: 600;
        cursor: pointer;
      }
      .vt-chip.active {
        background: color-mix(in srgb, var(--info-color) 22%, transparent);
        border-color: var(--info-color);
        color: var(--info-color);
      }
      .vt-titulo { margin: 4px 0 8px; font-size: 1.1rem; font-weight: 700; color: var(--text-primary); }
      .vt-progreso {
        display: flex;
        justify-content: space-between;
        font-size: 0.8rem;
        color: var(--text-secondary);
        margin: 4px 0 6px;
      }
      .vt-nombre { margin: 16px 0 12px; font-size: 1.35rem; font-weight: 700; color: var(--text-primary); }
      .vt-pregunta {
        background: var(--card-background);
        border: 1px solid var(--border-color);
        border-radius: 12px;
        padding: 12px;
        margin-bottom: 10px;
      }
      .vt-q-texto { font-weight: 600; color: var(--text-primary); margin-bottom: 10px; }
      .vt-oblig { color: var(--error-color); }
      .vt-escala { display: flex; gap: 8px; flex-wrap: wrap; }
      .vt-opcion {
        flex: 1 1 0;
        min-width: 48px;
        min-height: 56px;
        border-radius: 12px;
        border: 2px solid var(--border-color);
        background: transparent;
        color: var(--text-primary);
        font-size: 1.25rem;
        font-weight: 700;
        cursor: pointer;
      }
      .vt-opcion.sel {
        background: color-mix(in srgb, var(--info-color) 22%, transparent);
        border-color: var(--info-color);
        color: var(--info-color);
      }
      .vt-opcion.si.sel {
        background: color-mix(in srgb, var(--success-color) 22%, transparent);
        border-color: var(--success-color);
        color: var(--success-color);
      }
      .vt-opcion.no.sel {
        background: color-mix(in srgb, var(--error-color) 22%, transparent);
        border-color: var(--error-color);
        color: var(--error-color);
      }
      .vt-texto { width: 100%; }
      .vt-falta { font-size: 0.8rem; color: var(--warning-color); text-align: center; margin: 8px 0 0; }
      .vt-nav { display: flex; gap: 10px; margin-top: 16px; }
      .vt-nav-btn { flex: 1; min-height: 52px; font-size: 1rem; }
      .vt-btn-full { width: 100%; min-height: 48px; }
      .vt-rev {
        background: var(--card-background);
        border: 1px solid var(--border-color);
        border-radius: 12px;
        padding: 8px 12px 12px;
        margin-top: 10px;
      }
      .vt-rev-head { display: flex; justify-content: space-between; align-items: center; }
      .vt-rev-nombre { font-weight: 700; color: var(--text-primary); }
      .vt-rev-row {
        display: flex;
        justify-content: space-between;
        gap: 12px;
        padding: 6px 0;
        border-top: 1px solid var(--border-color);
        font-size: 0.85rem;
      }
      .vt-rev-q { color: var(--text-secondary); }
      .vt-rev-v { color: var(--text-primary); font-weight: 600; text-align: right; max-width: 50%; word-break: break-word; }
      .vt-listo { text-align: center; color: var(--text-secondary); padding: 32px 16px; }
      .vt-listo h2 { color: var(--text-primary); margin: 8px 0 4px; }
      .vt-listo mat-icon { font-size: 56px; width: 56px; height: 56px; color: var(--success-color); }
    `,
  ],
})
export class VotacionFormComponent implements OnChanges {
  private readonly snack = inject(MatSnackBar);

  @Input() sesion!: SesionVM;
  /** Voto registrado con éxito. */
  @Output() readonly votado = new EventEmitter<void>();
  /** El backend avisó que ya votó o que la sesión cerró: hay que recargar el detalle. */
  @Output() readonly refrescar = new EventEmitter<void>();

  /** 0..evaluados.length-1 = compañero; evaluados.length = revisión. */
  paso = 0;
  enviando = false;

  /** Respuestas en memoria: `${evaluadoId}|${preguntaId}` -> valor. Nunca se loguean. */
  private respuestas = new Map<string, Valor>();

  ngOnChanges(ch: SimpleChanges): void {
    const prev: SesionVM | undefined = ch['sesion']?.previousValue;
    if (!prev || prev.periodoId !== this.sesion?.periodoId) {
      this.paso = 0;
      this.respuestas = new Map();
    }
  }

  get enRevision(): boolean {
    return !!this.sesion && this.paso >= this.sesion.evaluados.length;
  }

  get completos(): number {
    return this.sesion ? this.sesion.evaluados.filter((e) => this.completo(e.id)).length : 0;
  }

  get progreso(): number {
    const n = this.sesion?.evaluados.length ?? 0;
    return n ? (Math.min(this.paso, n) / n) * 100 : 0;
  }

  /** Hay respuestas cargadas sin enviar (para avisar antes de salir). */
  get sucio(): boolean {
    return this.respuestas.size > 0 && !this.enviando;
  }

  private k(ev: number, q: number): string {
    return `${ev}|${q}`;
  }

  resp(ev: number, q: number): Valor | undefined {
    return this.respuestas.get(this.k(ev, q));
  }

  set(ev: number, q: number, v: Valor): void {
    this.respuestas.set(this.k(ev, q), v);
  }

  private vacio(v: Valor | undefined): boolean {
    return v === null || v === undefined || (typeof v === 'string' && !v.trim());
  }

  completo(ev: number): boolean {
    return !!this.sesion?.preguntas.every((q) => !q.obligatoria || !this.vacio(this.resp(ev, q.id)));
  }

  mostrar(ev: number, q: PreguntaVM): string {
    const v = this.resp(ev, q.id);
    if (this.vacio(v)) return '—';
    if (q.tipo === 'SI_NO') return v ? 'Sí' : 'No';
    return String(v);
  }

  mover(d: number): void {
    if (!this.sesion) return;
    const n = this.paso + d;
    if (n < 0 || n > this.sesion.evaluados.length) return;
    this.paso = n;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  irA(i: number): void {
    this.paso = i;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async enviar(): Promise<void> {
    const enc = this.sesion;
    if (!enc || this.enviando) return;
    if (this.completos < enc.evaluados.length) {
      this.snack.open('Faltan respuestas obligatorias', 'Cerrar', { duration: 4000 });
      return;
    }
    const respuestas: { evaluadoId: number; preguntaId: number; valor: Valor }[] = [];
    for (const ev of enc.evaluados) {
      for (const q of enc.preguntas) {
        const v = this.resp(ev.id, q.id);
        respuestas.push({
          evaluadoId: ev.id,
          preguntaId: q.id,
          valor: this.vacio(v) ? null : typeof v === 'string' ? v.trim() : (v as Valor),
        });
      }
    }
    this.enviando = true;
    try {
      await drCall('dr-votar', enc.periodoId, respuestas);
      this.respuestas = new Map();
      this.snack.open(enc.anonima ? '¡Gracias! Tu voto anónimo fue registrado' : '¡Gracias! Tu voto fue registrado', 'OK', {
        duration: 4000,
      });
      this.votado.emit();
    } catch (e) {
      const msg = drMensajeError(e);
      this.snack.open(msg, 'Cerrar', { duration: 6000 });
      // Ya votó (otro dispositivo) o la sesión cerró: se recarga el detalle.
      if (/YA VOTASTE|YA CERR|CERRAD/i.test(msg)) {
        this.respuestas = new Map();
        this.refrescar.emit();
      }
    } finally {
      this.enviando = false;
    }
  }
}
