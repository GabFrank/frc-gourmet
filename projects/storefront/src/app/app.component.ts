import { Component, inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterOutlet, RouterLink } from '@angular/router';
import { CartService } from './core/cart.service';
import { AuthService } from './core/auth.service';
import { ConfigService } from './core/config.service';
import { MesaService } from './core/mesa.service';
import { TotemService } from './core/totem.service';
import { IconComponent } from './core/icon.component';

@Component({
  selector: 'sf-root',
  standalone: true,
  imports: [CommonModule, RouterOutlet, RouterLink, IconComponent],
  template: `
    <ng-container *ngIf="!esLlamador">
    <header class="topbar">
      <a routerLink="/" class="brand">{{ config.config.nombreComercio || 'Pedí Online' }}</a>
      <nav class="nav">
        <button class="nav-link nav-login" *ngIf="totem.enTotem && !totem.bienvenida" (click)="totem.reiniciar()">Empezar de nuevo</button>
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
      {{ totem.consumo === 'LLEVAR' ? 'Para llevar' : 'Para comer acá' }} · pagás en caja con tu número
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
        <h1>{{ totem.ctx.nombreComercio || config.config.nombreComercio || '¡Hola!' }}</h1>
        <p class="tt-big">Este tótem no está tomando pedidos ahora.</p>
        <p>Pedí en la caja, por favor. ¡Gracias!</p>
      </div>
    </div>
    <!-- Tótem: bienvenida -->
    <div class="tt-overlay" *ngIf="totem.enTotem && !esLlamador && totem.bienvenida && (!totem.ctx || totem.ctx.disponible)">
      <div class="tt-box">
        <h1>{{ totem.ctx?.nombreComercio || config.config.nombreComercio || '¡Bienvenido!' }}</h1>
        <p class="tt-big">Tocá para hacer tu pedido</p>
        <div class="tt-opciones">
          <button class="tt-btn" *ngIf="totem.ctx?.consumoLocal !== false" (click)="totem.empezar('LOCAL')">🍽️<span>Comer acá</span></button>
          <button class="tt-btn" *ngIf="totem.ctx?.paraLlevar !== false" (click)="totem.empezar('LLEVAR')">🛍️<span>Para llevar</span></button>
        </div>
        <p class="tt-muted">Pagás en la caja con el número de tu ticket.</p>
      </div>
    </div>
    <!-- Tótem: aviso de inactividad -->
    <div class="tt-overlay tt-aviso" *ngIf="totem.enTotem && totem.avisoVisible">
      <div class="tt-box">
        <p class="tt-big">¿Seguís ahí?</p>
        <p>Por tu privacidad, en {{ totem.avisoRestante }} segundos empezamos de nuevo.</p>
        <button class="tt-btn tt-btn--wide" (click)="totem.sigoAca()">Sigo acá</button>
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
    .tt-btn--wide { min-height: 80px; min-width: 320px; font-size: 28px; font-weight: 700; background: var(--sf-primary); color: #fff; margin: 16px auto 0; }
  `],
})
export class AppComponent implements OnInit {
  cart = inject(CartService);
  auth = inject(AuthService);
  config = inject(ConfigService);
  mesa = inject(MesaService);
  totem = inject(TotemService);
  /** Pantalla de llamado (tele del mostrador): sin barra ni overlays del tótem. */
  esLlamador = typeof window !== 'undefined' && /\/llamador/.test(window.location.pathname);

  ngOnInit(): void {
    this.config.load();
    if (this.esLlamador) return;
    this.totem.capturar();
    if (!this.totem.enTotem) this.mesa.capturar();
  }
}
