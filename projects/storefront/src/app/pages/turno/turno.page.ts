import { Component, OnDestroy, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute } from '@angular/router';
import { TotemService } from '../../core/totem.service';

/** Tótem: el número del cliente después de confirmar. A los 20 s vuelve a la bienvenida. */
@Component({
  selector: 'sf-turno',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="turno">
      <p class="t-label">Tu número es</p>
      <div class="t-num">{{ numero }}</div>
      <p class="t-total" *ngIf="total">Total: {{ total | number:'1.0-0' }}</p>
      <p class="t-paso">Retirá tu ticket y <strong>pagá en caja</strong> con este número{{ minutos ? ' en los próximos ' + minutos + ' minutos' : '' }}.</p>
      <p class="t-paso">Te llamamos cuando esté listo. ¡Gracias!</p>
      <button class="t-btn" (click)="terminar()">Listo</button>
      <p class="t-muted">La pantalla vuelve al inicio en {{ restante }} s</p>
    </div>
  `,
  styles: [`
    .turno { min-height: calc(100vh - var(--sf-header-h)); display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 32px; }
    .t-label { font-size: 32px; margin: 0; }
    .t-num { font-size: 180px; font-weight: 900; line-height: 1; color: var(--sf-primary); margin: 8px 0 16px; }
    .t-total { font-size: 28px; font-weight: 700; }
    .t-paso { font-size: 26px; margin: 6px 0; }
    .t-btn { margin-top: 32px; min-width: 320px; min-height: 80px; font-size: 28px; font-weight: 700; border: 0; border-radius: 20px; background: var(--sf-primary); color: #fff; cursor: pointer; }
    .t-muted { opacity: .6; font-size: 18px; margin-top: 16px; }
  `],
})
export class TurnoPage implements OnInit, OnDestroy {
  private route = inject(ActivatedRoute);
  private totem = inject(TotemService);
  get minutos(): number | null { return this.totem.ctx?.minutosExpira || null; }
  numero = '';
  total = 0;
  restante = 20;
  private timer: any = null;

  ngOnInit(): void {
    const q = this.route.snapshot.queryParamMap;
    this.numero = q.get('n') || '';
    this.total = Number(q.get('total')) || 0;
    this.totem.suspendido = true;
    this.timer = setInterval(() => {
      this.restante--;
      if (this.restante <= 0) this.terminar();
    }, 1000);
  }

  terminar(): void {
    clearInterval(this.timer);
    this.timer = null;
    this.totem.reiniciar();
  }

  ngOnDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
