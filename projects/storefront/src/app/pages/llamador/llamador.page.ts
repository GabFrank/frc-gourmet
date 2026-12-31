import { Component, OnDestroy, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { PublicApiService } from '../../core/public-api.service';
import { ConfigService } from '../../core/config.service';

/**
 * Pantalla de llamado del tótem (tele del mostrador): solo números de turno,
 * sin nombres ni montos. `/llamador?llamador=<token>`; se actualiza cada 5 s.
 */
@Component({
  selector: 'sf-llamador',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="ll" *ngIf="!error; else err">
      <section class="col prep">
        <h2>En preparación</h2>
        <div class="nums"><span *ngFor="let n of enPreparacion">{{ n }}</span></div>
      </section>
      <section class="col listo">
        <h2>¡Listo! Retirá</h2>
        <div class="nums"><span *ngFor="let n of listos">{{ n }}</span></div>
      </section>
    </div>
    <ng-template #err><div class="ll-err">{{ error }}</div></ng-template>
  `,
  styles: [`
    :host { display: block; height: 100vh; background: #fff; }
    .ll { display: grid; grid-template-columns: 1fr 1fr; height: 100vh; }
    .col { padding: 32px; }
    .col h2 { font-size: 48px; margin: 0 0 24px; text-align: center; }
    .prep { background: #f4f4f4; }
    .listo { background: #e8f7ec; }
    .listo h2 { color: #1b7a35; }
    .nums { display: flex; flex-wrap: wrap; gap: 24px; justify-content: center; }
    .nums span { font-size: 96px; font-weight: 900; min-width: 180px; text-align: center; }
    .listo .nums span { color: #1b7a35; }
    .ll-err { display: flex; align-items: center; justify-content: center; height: 100vh; font-size: 32px; padding: 32px; text-align: center; }
  `],
})
export class LlamadorPage implements OnInit, OnDestroy {
  private api = inject(PublicApiService);
  config = inject(ConfigService);
  enPreparacion: number[] = [];
  listos: number[] = [];
  error: string | null = null;
  private token = '';
  private timer: any = null;

  ngOnInit(): void {
    try { this.token = new URLSearchParams(window.location.search).get('llamador') || ''; } catch { /* noop */ }
    if (!this.token) { this.error = 'Falta el enlace del llamador.'; return; }
    this.cargar();
    this.timer = setInterval(() => this.cargar(), 5000);
  }

  private cargar(): void {
    this.api.call<any>('totem.llamador', [this.token]).subscribe({
      next: (res) => {
        if (res?.success) {
          this.error = null;
          this.enPreparacion = res.enPreparacion || [];
          this.listos = res.listos || [];
        } else if (res?.error === 'llamador_invalido') {
          this.error = 'Este enlace del llamador ya no es válido.';
        }
      },
      error: () => { /* sin red: se mantiene lo último que se vio */ },
    });
  }

  ngOnDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
