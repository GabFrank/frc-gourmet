import { Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink, Router } from '@angular/router';
import { CartService, avisosRevalidacion } from '../../core/cart.service';
import { MenuService } from '../../core/menu.service';
import { AppImgPipe } from '../../core/app-img.pipe';
import { IconComponent } from '../../core/icon.component';
import { GuaraniPipe } from '../../core/guarani.pipe';
import { PrecioPipe } from '../../core/precio.pipe';
import { MonedasService } from '../../core/monedas.service';
import { TotemService } from '../../core/totem.service';
import { TPipe } from '../../core/t.pipe';
import { MenuProducto } from '../../core/models';

/** Máximo de sugeridos en pantalla (la config admite 6; se muestran los que no están en el carrito). */
const MAX_SUGERIDOS_PANTALLA = 4;

@Component({
  selector: 'sf-cart',
  standalone: true,
  imports: [GuaraniPipe, PrecioPipe, CommonModule, RouterLink, AppImgPipe, IconComponent, TPipe],
  template: `
    <div class="sf-container cart-body">
      <h1 class="title">{{ totem.enTotem ? ('carrito.titulo' | t) : 'Tu pedido' }}</h1>

      <div class="aviso sf-card" *ngIf="avisos.length" role="status">
        <div *ngFor="let a of avisos">{{ a }}</div>
      </div>

      <div class="empty sf-card" *ngIf="cart.items.length === 0">
        <div class="empty-ic"><sf-icon name="cart" [size]="40"></sf-icon></div>
        <p>{{ totem.enTotem ? ('carrito.vacio' | t) : 'Tu carrito está vacío.' }}</p>
        <a routerLink="/" class="sf-btn sf-btn--ghost">{{ totem.enTotem ? ('carrito.verCarta' | t) : 'Ver la carta' }}</a>
      </div>

      <div class="line" *ngFor="let it of cart.items">
        <div class="line-photo" [style.background-image]="(it.imageUrl | appImg) ? 'url(' + (it.imageUrl | appImg) + ')' : null">
          <sf-icon *ngIf="!(it.imageUrl | appImg)" name="bag" [size]="22"></sf-icon>
        </div>
        <div class="line-main">
          <div class="line-top">
            <span class="line-nombre">{{ it.nombreProducto }}</span>
            <button class="line-del" (click)="cart.quitar(it.uid)" aria-label="Quitar"><sf-icon name="x" [size]="16"></sf-icon></button>
          </div>
          <div class="line-perso sf-muted" *ngIf="cart.resumen(it)">{{ cart.resumen(it) }}</div>
          <div class="line-bottom">
            <div class="sf-stepper sm">
              <button (click)="cart.cambiarCantidad(it.uid, -1)">−</button>
              <span class="qty">{{ it.cantidad }}</span>
              <button (click)="cart.cambiarCantidad(it.uid, 1)">+</button>
            </div>
            <span class="line-total">{{ it.precioUnitario * it.cantidad | precio: monedas.seleccionada }}</span>
          </div>
        </div>
      </div>

      <a routerLink="/" class="seguir" *ngIf="cart.items.length > 0">
        <sf-icon name="plus" [size]="18"></sf-icon> Agregar más productos
      </a>

      <div class="resumen sf-card" *ngIf="cart.items.length > 0">
        <div class="row"><span>Subtotal</span><strong>{{ cart.subtotal | precio: monedas.seleccionada }}</strong></div>
      </div>
    </div>

    <div class="sf-sticky-bar" *ngIf="cart.items.length > 0">
      <button class="sf-btn sf-btn--block" [disabled]="revalidando" (click)="continuar()">{{ totem.enTotem ? ('carrito.continuar' | t) : 'Continuar' }} · {{ cart.subtotal | precio: monedas.seleccionada }}</button>
    </div>

    <!-- Tótem fase 2: «¿Le sumás algo?», una sola vez por pedido -->
    <div class="sug-overlay" *ngIf="sugeridos.length">
      <div class="sug-box">
        <h2>{{ 'sugeridos.titulo' | t }}</h2>
        <div class="sug-grid">
          <div class="sug-card" *ngFor="let p of sugeridos">
            <div class="sug-photo" *ngIf="p.imageUrl | appImg as img" [style.background-image]="'url(' + img + ')'"></div>
            <div class="sug-nombre">{{ p.nombre }}</div>
            <div class="sug-precio">{{ p.precioDesde | precio: monedas.seleccionada }}</div>
            <button class="sug-add" [disabled]="agregados.has(p.id)" (click)="agregarSugerido(p)">
              {{ (agregados.has(p.id) ? 'sugeridos.agregado' : 'sugeridos.agregar') | t }}
            </button>
          </div>
        </div>
        <button class="sug-no" (click)="irACheckout()">{{ (agregados.size ? 'sugeridos.seguir' : 'sugeridos.no') | t }}</button>
      </div>
    </div>
  `,
  styles: [`
    .cart-body { padding-bottom: 90px; }
    .title { font-size: 22px; font-weight: 800; margin: 4px 0 16px; }
    .empty { text-align: center; padding: 32px 16px; }
    .empty-ic { color: var(--sf-text-muted); margin-bottom: 8px; display: flex; justify-content: center; }
    .empty p { color: var(--sf-text-muted); margin: 0 0 16px; }
    .line { display: flex; gap: 12px; align-items: flex-start; background: var(--sf-surface); border-radius: var(--sf-radius); box-shadow: var(--sf-shadow-card); padding: 14px; margin-bottom: 10px; }
    .aviso { background: var(--sf-primary-surface); color: var(--sf-text); font-size: 14px; line-height: 1.4; margin-bottom: 12px; }
    .line-photo { display: flex; align-items: center; justify-content: center; color: var(--sf-text-muted); width: 56px; height: 56px; border-radius: var(--sf-radius-sm); background-size: cover; background-position: center; background-color: var(--sf-surface-alt); flex-shrink: 0; }
    .line-main { flex: 1; min-width: 0; }
    .line-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
    .line-nombre { font-weight: 600; font-size: 15px; }
    .line-del { border: none; background: none; color: var(--sf-text-muted); display: inline-flex; align-items: center; padding: 0; }
    .line-perso { font-size: 13px; margin-top: 4px; line-height: 1.4; }
    .line-bottom { display: flex; align-items: center; justify-content: space-between; margin-top: 12px; }
    .sf-stepper.sm button { width: 32px; height: 32px; font-size: 18px; }
    .line-total { font-weight: 700; font-size: 15px; }
    .seguir { display: flex; align-items: center; justify-content: center; gap: 6px; padding: 12px; margin: 2px 0 10px; color: var(--sf-primary); font-weight: 600; text-decoration: none; border: 1px dashed var(--sf-divider); border-radius: var(--sf-radius); }
    .resumen { margin-top: 6px; }
    .resumen .row { display: flex; justify-content: space-between; font-size: 16px; }
    .sug-overlay { position: fixed; inset: 0; z-index: 90; background: rgba(0,0,0,.55); display: flex; align-items: center; justify-content: center; padding: 24px; }
    .sug-box { background: var(--sf-surface, #fff); border-radius: 24px; padding: 32px; max-width: 900px; width: 100%; text-align: center; }
    .sug-box h2 { font-size: 36px; margin: 0 0 24px; color: var(--sf-primary); }
    .sug-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 16px; }
    .sug-card { border: 2px solid var(--sf-border, #e5e5e5); border-radius: 18px; padding: 14px; display: flex; flex-direction: column; gap: 8px; align-items: center; }
    .sug-photo { width: 100%; aspect-ratio: 4/3; border-radius: 12px; background-size: cover; background-position: center; background-color: var(--sf-surface-alt); }
    .sug-nombre { font-weight: 700; font-size: 20px; }
    .sug-precio { font-size: 18px; color: var(--sf-text-muted); }
    .sug-add { min-height: 60px; width: 100%; border: 0; border-radius: 14px; background: var(--sf-primary); color: #fff; font-size: 22px; font-weight: 700; cursor: pointer; }
    .sug-add:disabled { background: var(--sf-success, #2e7d32); }
    .sug-no { margin-top: 24px; min-height: 80px; min-width: 360px; border: 3px solid var(--sf-primary); background: #fff; color: var(--sf-text); border-radius: 20px; font-size: 26px; font-weight: 700; cursor: pointer; }
  `],
})
export class CartPage implements OnInit {
  /** F8: moneda en que se ven los precios (argumento del pipe `precio`). */
  monedas = inject(MonedasService);
  cart = inject(CartService);
  private menu = inject(MenuService);
  private router = inject(Router);
  avisos: string[] = [];
  revalidando = false;

  ngOnInit(): void {
    // F9: «Repetir» / «Modificar» avisan qué productos ya no se pudieron volver a poner.
    const previos: string[] = Array.isArray(history.state?.avisosRepetir) ? history.state.avisosRepetir.map(String) : [];
    this.avisos = previos;
    if (!this.cart.items.length) return;
    this.revalidando = true;
    this.menu.cargar(true).subscribe({
      next: (m) => { this.avisos = [...previos, ...avisosRevalidacion(this.cart.revalidar(m))]; this.revalidando = false; },
      error: () => (this.revalidando = false), // sin carta: el server igual valida al confirmar
    });
  }

  totem = inject(TotemService);
  sugeridos: MenuProducto[] = [];
  agregados = new Set<number>();

  continuar(): void {
    if (this.totem.enTotem && !this.totem.sugeridosMostrados) {
      this.totem.sugeridosMostrados = true;
      const ids = this.totem.ctx?.sugeridos || [];
      const enCarrito = new Set(this.cart.items.map((i) => i.productoId));
      this.sugeridos = ids
        .map((id) => this.menu.producto(id))
        .filter((p): p is MenuProducto => !!p && !p.agotado && !p.esPizza && !enCarrito.has(p.id))
        .slice(0, MAX_SUGERIDOS_PANTALLA);
      if (this.sugeridos.length) return;
    }
    this.irACheckout();
  }

  /** Producto de una sola opción y sin pizza: se agrega directo; si no, abre su ficha. */
  agregarSugerido(p: MenuProducto): void {
    this.totem.tocar();
    if (p.opciones.length !== 1) {
      this.sugeridos = [];
      this.router.navigate(['/producto', p.id]);
      return;
    }
    const op: any = p.opciones[0];
    this.cart.agregar({
      productoId: p.id,
      nombreProducto: p.nombre,
      imageUrl: p.imageUrl,
      opcion: { tipo: op.tipo, label: op.label, presentacionId: op.presentacionId, recetaId: op.recetaId },
      adicionales: [],
      observaciones: [],
      notaLibre: null,
      cantidad: 1,
      precioUnitario: Number(op.precio) || 0,
    });
    this.agregados.add(p.id);
  }

  irACheckout(): void {
    this.sugeridos = [];
    this.router.navigate(['/checkout']);
  }
}
