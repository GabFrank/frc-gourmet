import { Injectable, NgZone, inject } from '@angular/core';
import { Router } from '@angular/router';
import { PublicApiService } from './public-api.service';
import { CartService } from './cart.service';
import { Idioma, resetIdioma, setIdioma, idiomaActual } from './i18n';

const KEY = 'sf_totem_token';
/** Segundos sin tocar la pantalla antes del aviso, y duración del aviso. */
export const TOTEM_INACTIVIDAD_SEG = 90;
export const TOTEM_AVISO_SEG = 20;

/** ¿Este navegador es un tótem? (`?totem=` en la URL o ya configurado). */
export function esModoTotem(): boolean {
  try {
    if (new URLSearchParams(window.location.search).get('totem')) return true;
    return !!localStorage.getItem(KEY);
  } catch {
    return false;
  }
}

export interface TotemCtx {
  nombre: string;
  consumoLocal: boolean;
  paraLlevar: boolean;
  disponible: boolean;
  motivo: string | null;
  nombreComercio?: string | null;
  minutosExpira?: number;
  /** Fase 2: idiomas de la bienvenida (siempre con «es») y productos sugeridos. */
  idiomas?: string[];
  sugeridos?: number[];
}

/**
 * Modo TÓTEM (autoatención en el local). Ver docs/planes/PLAN-totem-autoatencion.md.
 *
 * - El token queda en localStorage: el aparato sigue siendo tótem aunque se recargue.
 * - Datos del cliente (consumo, nombre, RUC) solo en memoria; `reiniciar()` los
 *   borra junto con el carrito y vuelve a la bienvenida.
 * - Inactividad: a los 90 s sin toques aparece el aviso con cuenta regresiva de
 *   20 s y «Sigo acá»; si nadie toca, se reinicia. Se suspende en la bienvenida,
 *   mientras se envía el pedido y en la pantalla del turno.
 */
@Injectable({ providedIn: 'root' })
export class TotemService {
  private api = inject(PublicApiService);
  private cart = inject(CartService);
  private router = inject(Router);
  private zone = inject(NgZone);

  token: string | null = null;
  ctx: TotemCtx | null = null;
  cargando = false;

  // Datos del cliente actual (memoria).
  bienvenida = true;
  consumo: 'LOCAL' | 'LLEVAR' | null = null;
  nombre = '';
  conFactura = false;
  ruc = '';
  razonSocial = '';
  /** «¿Le sumás algo?» se muestra una sola vez por pedido. */
  sugeridosMostrados = false;

  // Inactividad
  avisoVisible = false;
  avisoRestante = TOTEM_AVISO_SEG;
  suspendido = false;
  private ultimoToque = Date.now();
  private tick: any = null;
  private ctxTimer: any = null;

  get enTotem(): boolean {
    return !!this.token;
  }

  capturar(): void {
    let token: string | null = null;
    try { token = new URLSearchParams(window.location.search).get('totem'); } catch { /* noop */ }
    if (!token) {
      try { token = localStorage.getItem(KEY); } catch { /* noop */ }
    }
    if (!token) return;
    this.token = token;
    try { localStorage.setItem(KEY, token); } catch { /* noop */ }
    document.body.classList.add('sf-totem');
    this.resolver();
    // La disponibilidad (caja abierta, tótem prendido) cambia durante el día.
    this.ctxTimer = setInterval(() => this.resolver(), 60_000);
    this.iniciarInactividad();
  }

  resolver(): void {
    if (!this.token) return;
    this.cargando = true;
    this.api.call<any>('totem.get', [this.token]).subscribe({
      next: (res) => { this.cargando = false; this.ctx = res?.success ? res : null; },
      error: () => { this.cargando = false; },
    });
  }

  empezar(consumo: 'LOCAL' | 'LLEVAR'): void {
    this.consumo = consumo;
    this.bienvenida = false;
    this.tocar();
  }

  /** Borra todo lo del cliente actual y vuelve a la bienvenida. */
  reiniciar(): void {
    this.cart.limpiar();
    this.consumo = null;
    this.nombre = '';
    this.conFactura = false;
    this.ruc = '';
    this.razonSocial = '';
    this.sugeridosMostrados = false;
    resetIdioma();
    this.avisoVisible = false;
    this.suspendido = false;
    this.bienvenida = true;
    this.router.navigate(['/']);
  }

  get idioma(): Idioma { return idiomaActual(); }

  get idiomasDisponibles(): string[] {
    const l = this.ctx?.idiomas || ['es'];
    return l.length > 1 ? l : [];
  }

  elegirIdioma(i: string): void {
    setIdioma(i);
    this.tocar();
  }

  tocar(): void {
    this.ultimoToque = Date.now();
    if (this.avisoVisible) this.avisoVisible = false;
  }

  sigoAca(): void {
    this.tocar();
  }

  private iniciarInactividad(): void {
    const marcar = () => this.ultimoToque = Date.now();
    for (const ev of ['pointerdown', 'keydown', 'touchstart', 'wheel']) {
      document.addEventListener(ev, marcar, { passive: true, capture: true });
    }
    this.zone.runOutsideAngular(() => {
      this.tick = setInterval(() => {
        if (this.bienvenida || this.suspendido) return;
        const quieto = (Date.now() - this.ultimoToque) / 1000;
        if (quieto < TOTEM_INACTIVIDAD_SEG) {
          if (this.avisoVisible) this.zone.run(() => this.avisoVisible = false);
          return;
        }
        const restante = Math.max(0, Math.ceil(TOTEM_INACTIVIDAD_SEG + TOTEM_AVISO_SEG - quieto));
        this.zone.run(() => {
          this.avisoVisible = true;
          this.avisoRestante = restante;
          if (restante <= 0) this.reiniciar();
        });
      }, 1000);
    });
  }
}
