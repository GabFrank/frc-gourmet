import { Component, inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterOutlet, RouterLink } from '@angular/router';
import { CartService } from './core/cart.service';
import { AuthService } from './core/auth.service';
import { ConfigService } from './core/config.service';
import { MesaService } from './core/mesa.service';
import { TotemService } from './core/totem.service';
import { IconComponent } from './core/icon.component';
import { TPipe } from './core/t.pipe';
import { BANDERA_IDIOMA, NOMBRE_IDIOMA, Idioma } from './core/i18n';

@Component({
  selector: 'sf-root',
  standalone: true,
  imports: [CommonModule, RouterOutlet, RouterLink, IconComponent, TPipe],
  template: `
    <ng-container *ngIf="!esLlamador">
    <header class="topbar">
      <a routerLink="/" class="brand">{{ config.config.nombreComercio || 'Pedí Online' }}</a>
      <nav class="nav">
        <button class="nav-link nav-login" *ngIf="totem.enTotem && !totem.bienvenida" (click)="totem.reiniciar()">{{ 'nav.empezar' | t }}</button>
        <ng-container *ngIf="!totem.enTotem">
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
    .brand { color: var(--sf-primary); text-decoration: none; font-weight: 800; font-size: 18px; letter-spacing: -.2px; }
    .nav { display: flex; align-items: center; gap: 6px; }
    .nav-link { display: inline-flex; align-items: center; justify-content: center; min-width: 40px; height: 40px; text-decoration: none; color: var(--sf-text); border-radius: 50%; }
    .nav-link:hover { background: var(--sf-surface-alt); }
    .nav-link .ic { font-size: 19px; }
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

  ngOnInit(): void {
    this.config.load();
    if (this.esLlamador) return;
    this.totem.capturar();
    if (!this.totem.enTotem) this.mesa.capturar();
  }
}
