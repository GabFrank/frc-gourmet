import { Component, HostListener, inject, OnInit } from '@angular/core';
import { filter } from 'rxjs/operators';
import { CommonModule } from '@angular/common';
import { NavigationEnd, Router, RouterOutlet, RouterLink } from '@angular/router';
import { CartService } from './core/cart.service';
import { AuthService } from './core/auth.service';
import { ConfigService } from './core/config.service';
import { MesaService } from './core/mesa.service';
import { TotemService } from './core/totem.service';
import { IconComponent } from './core/icon.component';
import { destinoAtras } from './core/navegacion';
import { MonedasService } from './core/monedas.service';
import { TPipe } from './core/t.pipe';
import { BANDERA_IDIOMA, NOMBRE_IDIOMA, Idioma } from './core/i18n';

@Component({
  selector: 'sf-root',
  standalone: true,
  imports: [CommonModule, RouterOutlet, RouterLink, IconComponent, TPipe],
  template: `
    <ng-container *ngIf="!esLlamador">
    <header class="topbar">
      <a *ngIf="atras" [routerLink]="atras" class="nav-link back" aria-label="Volver"><sf-icon name="back" [size]="21"></sf-icon></a>
      <a routerLink="/" class="brand">{{ config.config.nombreComercio || 'Pedí Online' }}</a>
      <nav class="nav">
        <button class="nav-link nav-login" *ngIf="totem.enTotem && !totem.bienvenida" (click)="totem.reiniciar()">{{ 'nav.empezar' | t }}</button>
        <ng-container *ngIf="!totem.enTotem">
        <div class="moneda" *ngIf="monedas.hayOtras">
          <button type="button" class="nav-link nav-moneda" (click)="menuMoneda = !menuMoneda; $event.stopPropagation()"
                  [attr.aria-expanded]="menuMoneda" aria-haspopup="menu" aria-controls="menu-moneda"
                  [attr.aria-label]="'Ver precios en ' + (monedas.seleccionada?.denominacion || '')">
            {{ monedas.seleccionada?.simbolo }} <sf-icon name="chevron-down" [size]="14"></sf-icon>
          </button>
          <div class="moneda-menu" id="menu-moneda" *ngIf="menuMoneda" role="menu" aria-label="Ver precios en">
            <button type="button" *ngFor="let m of monedas.monedas" role="menuitemradio" [attr.aria-checked]="m.id === monedas.seleccionada?.id"
                    [class.activa]="m.id === monedas.seleccionada?.id" (click)="elegirMoneda(m)">
              <span class="sim">{{ m.simbolo }}</span> {{ m.denominacion }}
            </button>
          </div>
        </div>
        <a routerLink="/mis-pedidos" class="nav-link" *ngIf="auth.isAuthenticated" aria-label="Mis pedidos">
          <sf-icon name="receipt" [size]="21"></sf-icon>
        </a>
        <a routerLink="/cuenta" class="nav-link" *ngIf="auth.isAuthenticated" aria-label="Cuenta">
          <sf-icon name="user" [size]="21"></sf-icon>
        </a>
        <a routerLink="/login" class="nav-link nav-login" *ngIf="!auth.isAuthenticated && !mesa.enMesa">Ingresar</a>
        </ng-container>
      </nav>
    </header>
    <div class="moneda-aviso" *ngIf="monedas.esOtra" role="status">
      Precios aproximados en {{ monedas.seleccionada?.simbolo }} · se cobra en {{ monedas.principal?.simbolo }}
    </div>
    <div class="mesa-banner" *ngIf="totem.enTotem && !totem.bienvenida && totem.consumo">
      {{ (totem.consumo === 'LLEVAR' ? 'banner.llevar' : 'banner.local') | t }} · {{ 'banner.pagas' | t }}
    </div>
    </ng-container>
    <div class="mesa-banner" *ngIf="mesa.enMesa">
      <sf-icon name="pin" [size]="15"></sf-icon>
      <span *ngIf="mesa.ctx">Estás en la <strong>Mesa {{ mesa.ctx.numero }}</strong></span>
      <span *ngIf="!mesa.ctx">Mesa</span>
    </div>
    <main><router-outlet></router-outlet></main>

    <!-- Tótem: fuera de servicio -->
    <div class="tt-overlay" *ngIf="totem.enTotem && !esLlamador && totem.ctx && !totem.ctx.disponible">
      <div class="tt-box">
        <h1>{{ totem.ctx.nombreComercio || config.config.nombreComercio || ('fuera.titulo' | t) }}</h1>
        <p class="tt-big">{{ 'fuera.texto' | t }}</p>
        <p>{{ 'fuera.caja' | t }}</p>
      </div>
    </div>
    <!-- Tótem: bienvenida -->
    <div class="tt-overlay" *ngIf="totem.enTotem && !esLlamador && totem.bienvenida && (!totem.ctx || totem.ctx.disponible)">
      <div class="tt-box">
        <div class="tt-idiomas" *ngIf="totem.idiomasDisponibles.length">
          <button *ngFor="let i of totem.idiomasDisponibles" class="tt-idioma" [class.activo]="totem.idioma === i"
                  (click)="totem.elegirIdioma(i)">{{ bandera(i) }} {{ nombreIdioma(i) }}</button>
        </div>
        <h1>{{ totem.ctx?.nombreComercio || config.config.nombreComercio || ('bienvenida.titulo' | t) }}</h1>
        <p class="tt-big">{{ 'bienvenida.tocar' | t }}</p>
        <div class="tt-opciones">
          <button class="tt-btn" *ngIf="totem.ctx?.consumoLocal !== false" (click)="totem.empezar('LOCAL')">🍽️<span>{{ 'bienvenida.comerAca' | t }}</span></button>
          <button class="tt-btn" *ngIf="totem.ctx?.paraLlevar !== false" (click)="totem.empezar('LLEVAR')">🛍️<span>{{ 'bienvenida.llevar' | t }}</span></button>
        </div>
        <p class="tt-muted">{{ 'bienvenida.pagas' | t }}</p>
      </div>
    </div>
    <!-- Tótem: aviso de inactividad -->
    <div class="tt-overlay tt-aviso" *ngIf="totem.enTotem && totem.avisoVisible">
      <div class="tt-box">
        <p class="tt-big">{{ 'aviso.titulo' | t }}</p>
        <p>{{ 'aviso.texto' | t:{ n: totem.avisoRestante } }}</p>
        <button class="tt-btn tt-btn--wide" (click)="totem.sigoAca()">{{ 'aviso.sigo' | t }}</button>
      </div>
    </div>
  `,
  styles: [`
    :host { display: block; min-height: 100%; }
    .topbar {
      position: sticky; top: 0; z-index: 30;
      height: var(--sf-header-h);
      display: flex; align-items: center; justify-content: space-between;
      padding: 0 16px;
      background: var(--sf-surface);
      border-bottom: 1px solid var(--sf-divider);
    }
    .back { margin-left: -8px; margin-right: 4px; }
    .brand { margin-right: auto; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--sf-primary); text-decoration: none; font-weight: 800; font-size: 18px; letter-spacing: -.2px; }
    .nav { display: flex; align-items: center; gap: 6px; }
    .nav-link { display: inline-flex; align-items: center; justify-content: center; min-width: 40px; height: 40px; text-decoration: none; color: var(--sf-text); border-radius: 50%; }
    .nav-link:hover { background: var(--sf-surface-alt); }
    .nav-link .ic { font-size: 19px; }
    .moneda { position: relative; }
    .nav-moneda { gap: 2px; padding: 0 10px; width: auto; border: none; background: none; font: inherit; font-weight: 700; cursor: pointer; border-radius: var(--sf-pill); }
    .moneda-menu {
      position: absolute; right: 0; top: 44px; z-index: 40; min-width: 170px; padding: 6px 0;
      display: flex; flex-direction: column;
      background: var(--sf-surface); border-radius: var(--sf-radius); box-shadow: var(--sf-shadow-raised);
    }
    .moneda-menu button { text-align: left; min-height: 44px; padding: 0 14px; border: none; background: none; font: inherit; cursor: pointer; font-size: 14px; color: var(--sf-text); }
    .moneda-menu button:hover, .moneda-menu button:focus-visible { background: var(--sf-surface-alt); outline: none; }
    .moneda-menu button.activa { color: var(--sf-primary); font-weight: 700; }
    .moneda-menu .sim { display: inline-block; min-width: 34px; font-weight: 700; }
    .moneda-aviso { padding: 6px 16px; font-size: 12px; text-align: center; color: var(--sf-text); background: var(--sf-warning-bg); }
    .nav-login { color: var(--sf-primary); font-weight: 600; width: auto; padding: 0 12px; border-radius: var(--sf-pill); }
    .mesa-banner {
      position: sticky; top: var(--sf-header-h); z-index: 29;
      display: flex; align-items: center; gap: 6px;
      padding: 6px 16px; font-size: 13px; font-weight: 600;
      color: #fff; background: var(--sf-primary);
    }
    main { min-height: calc(100vh - var(--sf-header-h)); }
    .tt-overlay { position: fixed; inset: 0; z-index: 100; background: var(--sf-surface, #fff); display: flex; align-items: center; justify-content: center; text-align: center; padding: 32px; }
    .tt-aviso { background: rgba(0,0,0,.55); }
    .tt-box { max-width: 720px; width: 100%; background: var(--sf-surface, #fff); border-radius: 24px; padding: 40px 32px; }
    .tt-box h1 { color: var(--sf-primary); font-size: 44px; margin: 0 0 16px; }
    .tt-big { font-size: 32px; font-weight: 700; margin: 8px 0 24px; }
    .tt-muted { opacity: .7; font-size: 20px; margin-top: 24px; }
    .tt-opciones { display: flex; gap: 24px; justify-content: center; flex-wrap: wrap; }
    .tt-btn { display: flex; flex-direction: column; align-items: center; gap: 12px; min-width: 240px; min-height: 200px; justify-content: center; font-size: 64px; border: 3px solid var(--sf-primary); background: #fff; color: var(--sf-text); border-radius: 24px; cursor: pointer; }
    .tt-btn span { font-size: 28px; font-weight: 700; }
    .tt-idiomas { display: flex; gap: 12px; justify-content: center; margin-bottom: 20px; flex-wrap: wrap; }
    .tt-idioma { min-height: 56px; padding: 0 20px; font-size: 22px; border-radius: 999px; border: 2px solid var(--sf-border, #ddd); background: #fff; color: var(--sf-text); cursor: pointer; }
    .tt-idioma.activo { border-color: var(--sf-primary); font-weight: 700; }
    .tt-btn--wide { min-height: 80px; min-width: 320px; font-size: 28px; font-weight: 700; background: var(--sf-primary); color: #fff; margin: 16px auto 0; }
  `],
})
export class AppComponent implements OnInit {
  cart = inject(CartService);
  auth = inject(AuthService);
  config = inject(ConfigService);
  mesa = inject(MesaService);
  totem = inject(TotemService);
  bandera(i: string): string { return BANDERA_IDIOMA[i as Idioma] || ''; }
  nombreIdioma(i: string): string { return NOMBRE_IDIOMA[i as Idioma] || i; }
  /** Pantalla de llamado (tele del mostrador): sin barra ni overlays del tótem. */
  esLlamador = typeof window !== 'undefined' && /\/llamador/.test(window.location.pathname);

  private router = inject(Router);
  monedas = inject(MonedasService);
  menuMoneda = false;

  elegirMoneda(m: any): void {
    this.monedas.elegir(m);
    this.menuMoneda = false;
  }

  /** El menú de moneda se cierra con Escape, con un clic afuera y al navegar. */
  @HostListener('document:keydown.escape') cerrarMenuMonedaEsc(): void { this.menuMoneda = false; }
  @HostListener('document:click') cerrarMenuMonedaFuera(): void { this.menuMoneda = false; }
  /** Adónde vuelve la flecha de la barra; null en la carta y en las fichas (tienen la suya sobre la foto). */
  atras: string | null = null;

  ngOnInit(): void {
    this.config.load();
    if (this.esLlamador) return;
    this.monedas.cargar();
    this.totem.capturar();
    if (!this.totem.enTotem) this.mesa.capturar();
    this.router.events.pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd))
      .subscribe((e) => { this.atras = destinoAtras(e.urlAfterRedirects); this.menuMoneda = false; });
  }
}

