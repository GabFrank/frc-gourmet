import { Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatSelectModule } from '@angular/material/select';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { RepositoryService } from '../../../database/repository.service';

/**
 * Config de la TIENDA ONLINE (cierre MVP). Una sola fila: apertura, tipos de
 * pedido, prep-time, mínimo, aceptación automática y branding.
 * Ver .claude/skills/frc-gourmet-expert/domains/pedidos-online.md.
 */
@Component({
  selector: 'app-tienda-online-config',
  standalone: true,
  imports: [
    CommonModule, FormsModule, MatCardModule, MatFormFieldModule, MatInputModule,
    MatSlideToggleModule, MatSelectModule, MatButtonModule, MatIconModule, MatSnackBarModule,
  ],
  template: `
    <div class="config-container">
      <h2>Configuración de la tienda online</h2>
      <p class="muted" *ngIf="cargando">Cargando…</p>

      <mat-card class="config-card" *ngIf="!cargando">
        <mat-slide-toggle [(ngModel)]="cfg.activa" color="primary" class="row-toggle">
          Tienda activa (toma pedidos)
        </mat-slide-toggle>
        <span class="estado-chip" [class.abierta]="cfg.abiertaAhora">
          {{ cfg.abiertaAhora ? 'Abierta ahora' : 'Cerrada ahora' }}
        </span>

        <div class="grid">
          <mat-form-field appearance="outline">
            <mat-label>Nombre del comercio</mat-label>
            <input matInput [(ngModel)]="cfg.nombreComercio" maxlength="150">
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Color de marca (hex)</mat-label>
            <input matInput [(ngModel)]="cfg.colorPrimario" placeholder="#c0392b" maxlength="20">
          </mat-form-field>
          <mat-form-field appearance="outline" class="full">
            <mat-label>Mensaje de bienvenida</mat-label>
            <input matInput [(ngModel)]="cfg.mensajeBienvenida" maxlength="300">
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Prep-time (minutos)</mat-label>
            <input matInput type="number" min="0" [(ngModel)]="cfg.prepTimeMinutos">
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Monto mínimo de pedido</mat-label>
            <input matInput type="number" min="0" [(ngModel)]="cfg.montoMinimoPedido">
          </mat-form-field>
        </div>

        <div class="toggles">
          <mat-slide-toggle [(ngModel)]="cfg.permitePickup" color="primary">Permite retiro (pickup)</mat-slide-toggle>
          <mat-slide-toggle [(ngModel)]="cfg.permiteDelivery" color="primary">Permite delivery</mat-slide-toggle>
          <mat-slide-toggle [(ngModel)]="cfg.aceptacionAutomatica" color="warn">
            Aceptación automática (sin revisión en el PdV)
          </mat-slide-toggle>
        </div>

        <h3 class="sub">Tótem de autoatención</h3>
        <div class="toggles">
          <mat-slide-toggle [(ngModel)]="cfg.permiteTotem" color="primary">Permitir tótem (los tótems se configuran en «Tótems de autoatención»)</mat-slide-toggle>
          <mat-slide-toggle [(ngModel)]="cfg.listoDesdeKds" color="primary">
            Pasar a «listo» solo cuando cocina termina todo en el KDS (tótem y retiro)
          </mat-slide-toggle>
          <mat-slide-toggle [(ngModel)]="cfg.ocultarSinStock" color="warn">
            Mostrar «Agotado» en bebidas y reventa sin stock (tienda, mesa y tótem)
          </mat-slide-toggle>
        </div>
        <mat-form-field appearance="outline" class="lan-field">
          <mat-label>Sugerir en el tótem («¿Le sumás algo?», hasta 6)</mat-label>
          <mat-select multiple [(ngModel)]="sugeridos" (selectionChange)="limitarSugeridos()">
            <mat-option *ngFor="let p of productosOnline" [value]="p.id">{{ p.nombre }}</mat-option>
          </mat-select>
          <mat-hint>Solo productos publicados online. Los agotados o pausados no se ofrecen.</mat-hint>
        </mat-form-field>

        <h3 class="sub">Pedidos en mesa (QR autoservicio)</h3>
        <div class="toggles">
          <mat-slide-toggle [(ngModel)]="cfg.permiteMesa" color="primary">Permite pedidos en mesa (QR)</mat-slide-toggle>
          <mat-slide-toggle [(ngModel)]="cfg.requiereLanMesa" color="warn">
            Exigir la red del local (WiFi) para pedir en mesa
          </mat-slide-toggle>
        </div>
        <mat-form-field appearance="outline" class="lan-field" *ngIf="cfg.requiereLanMesa">
          <mat-label>IPs / CIDR permitidos para mesa (separados por coma)</mat-label>
          <input matInput [(ngModel)]="cfg.rangoLanMesa" placeholder="Ej: 190.10.20.30 (IP pública del local)" maxlength="255">
          <mat-hint>Detrás de proxy en la nube: la IP pública de egreso del local. Vacío = rangos privados. Desactivá el toggle en desarrollo.</mat-hint>
        </mat-form-field>

        <div class="actions">
          <button mat-flat-button color="primary" [disabled]="guardando" (click)="guardar()">
            <mat-icon>save</mat-icon> Guardar
          </button>
        </div>
      </mat-card>
    </div>
  `,
  styles: [`
    .config-container { padding: 16px; height: 100%; overflow-y: auto; box-sizing: border-box; }
    h2 { color: var(--text-primary); margin: 0 0 16px; }
    .muted { color: var(--text-secondary); }
    .config-card { max-width: 760px; padding: 20px; }
    .row-toggle { margin-right: 12px; }
    .estado-chip { font-size: 12px; font-weight: 700; padding: 3px 10px; border-radius: 20px; background: var(--surface-variant); color: var(--error-color); border: 1px solid var(--error-color); }
    .estado-chip.abierta { color: var(--success-color); border-color: var(--success-color); }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin: 18px 0 6px; }
    .grid .full { grid-column: 1 / -1; }
    .toggles { display: flex; flex-direction: column; gap: 10px; margin: 8px 0 18px; }
    .sub { color: var(--text-primary); margin: 8px 0 4px; font-size: 15px; }
    .lan-field { width: 100%; margin-bottom: 8px; }
    .actions { display: flex; justify-content: flex-end; }
    @media (max-width: 600px) { .grid { grid-template-columns: 1fr; } }
  `],
})
export class TiendaOnlineConfigComponent implements OnInit {
  private repo = inject(RepositoryService);
  private snack = inject(MatSnackBar);

  cfg: any = { activa: true, permitePickup: true, permiteDelivery: true, prepTimeMinutos: 30, montoMinimoPedido: 0 };
  cargando = true;
  guardando = false;
  /** Fase 2 del tótem: productos sugeridos (ids) y candidatos (carta online). */
  sugeridos: number[] = [];
  productosOnline: { id: number; nombre: string }[] = [];

  ngOnInit(): void {
    this.cargarProductosOnline();
    this.repo.getTiendaOnlineConfig().subscribe({
      next: (c) => { this.cfg = c || this.cfg; this.sugeridos = this.parseSugeridos(this.cfg.totemSugeridos); this.cargando = false; },
      error: () => { this.cargando = false; },
    });
  }

  private parseSugeridos(v: any): number[] {
    try { const a = typeof v === 'string' ? JSON.parse(v) : v; return Array.isArray(a) ? a.map(Number) : []; } catch { return []; }
  }

  private async cargarProductosOnline(): Promise<void> {
    try {
      const menu = await (window as any).api.callIpc('get-menu-online');
      this.productosOnline = (menu?.productos || []).map((p: any) => ({ id: p.id, nombre: p.nombre }));
    } catch { this.productosOnline = []; }
  }

  limitarSugeridos(): void {
    if (this.sugeridos.length > 6) {
      this.sugeridos = this.sugeridos.slice(0, 6);
      this.snack.open('Máximo 6 sugeridos', 'OK', { duration: 2000 });
    }
  }

  guardar(): void {
    this.guardando = true;
    this.cfg.totemSugeridos = this.sugeridos;
    this.repo.updateTiendaOnlineConfig(this.cfg).subscribe({
      next: (res) => {
        this.guardando = false;
        if (res?.success) {
          this.cfg = res.config;
          this.sugeridos = this.parseSugeridos(this.cfg.totemSugeridos);
          this.snack.open('Configuración guardada', 'OK', { duration: 2500 });
        } else {
          this.snack.open('No se pudo guardar', 'OK', { duration: 3000 });
        }
      },
      error: (e) => {
        this.guardando = false;
        this.snack.open('Error: ' + (e?.message || ''), 'OK', { duration: 3500 });
      },
    });
  }
}
