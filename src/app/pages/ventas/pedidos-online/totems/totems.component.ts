import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';

interface TotemAdmin {
  id?: number;
  nombre: string;
  activo: boolean;
  dispositivoId: number | null;
  printerId: number | null;
  consumoLocal: boolean;
  paraLlevar: boolean;
  cocinaSinCobrar: boolean;
  minutosExpira: number;
  idiomas: string[];
  urlTotem?: string;
  urlLlamador?: string;
  qrTotem?: string;
}

const ERRORES: Record<string, string> = {
  falta_nombre: 'Poné un nombre al tótem.',
  falta_caja: 'Elegí el puesto de caja donde se cobran sus pedidos.',
  caja_no_encontrada: 'Ese puesto de caja no existe.',
  falta_consumo: 'Habilitá «Comer acá», «Para llevar» o los dos.',
};

/**
 * Tótems de autoatención (canal TOTEM). Ver docs/planes/PLAN-totem-autoatencion.md.
 *
 * Alta/edición de cada tótem: puesto de caja donde se cobra, impresora del
 * ticket, consumo permitido, «cocina sin cobrar» y vencimiento; enlaces del
 * tótem y del llamador para configurar los aparatos. El enlace tiene que usar la
 * dirección del servidor en la red del local (no la pública): el tótem solo
 * acepta pedidos que llegan por la red local.
 */
@Component({
  selector: 'app-totems',
  standalone: true,
  imports: [
    CommonModule, FormsModule, MatCardModule, MatButtonModule, MatIconModule, MatFormFieldModule,
    MatInputModule, MatSelectModule, MatSlideToggleModule, MatSnackBarModule,
  ],
  template: `
  <div class="totems-page">
    <div class="toolbar">
      <mat-form-field appearance="outline" class="url-field">
        <mat-label>Dirección del servidor en la red del local</mat-label>
        <input matInput [(ngModel)]="baseUrl" placeholder="http://192.168.0.10:3000" />
      </mat-form-field>
      <button mat-stroked-button color="primary" (click)="cargar()" [disabled]="cargando"><mat-icon>refresh</mat-icon> Actualizar</button>
      <button mat-flat-button color="primary" (click)="nuevo()"><mat-icon>add</mat-icon> Nuevo tótem</button>
    </div>
    <p class="hint">El tótem solo toma pedidos desde la red del local y cuando su puesto de caja tiene una caja abierta. Para que funcione, prendé también «Permitir tótem» en la configuración de la tienda online.</p>

    <mat-card class="editor" *ngIf="editando as e">
      <h3>{{ e.id ? 'Editar tótem' : 'Nuevo tótem' }}</h3>
      <div class="row">
        <mat-form-field appearance="outline"><mat-label>Nombre</mat-label><input matInput [(ngModel)]="e.nombre" /></mat-form-field>
        <mat-form-field appearance="outline"><mat-label>Puesto de caja (donde se cobra)</mat-label>
          <mat-select [(ngModel)]="e.dispositivoId"><mat-option *ngFor="let d of dispositivos" [value]="d.id">{{ d.nombre }}</mat-option></mat-select>
        </mat-form-field>
        <mat-form-field appearance="outline"><mat-label>Impresora del ticket</mat-label>
          <mat-select [(ngModel)]="e.printerId"><mat-option [value]="null">Sin impresora</mat-option><mat-option *ngFor="let p of impresoras" [value]="p.id">{{ p.name || p.nombre }}</mat-option></mat-select>
        </mat-form-field>
        <mat-form-field appearance="outline" class="corto"><mat-label>Cancelar sin cobrar a los (min)</mat-label><input matInput type="number" min="5" max="240" [(ngModel)]="e.minutosExpira" /></mat-form-field>
      </div>
      <div class="row toggles">
        <mat-slide-toggle [(ngModel)]="e.activo">Activo</mat-slide-toggle>
        <mat-slide-toggle [(ngModel)]="e.consumoLocal">Comer acá</mat-slide-toggle>
        <mat-slide-toggle [(ngModel)]="e.paraLlevar">Para llevar</mat-slide-toggle>
        <mat-slide-toggle [(ngModel)]="e.cocinaSinCobrar">Mandar a cocina sin cobrar</mat-slide-toggle>
      </div>
      <div class="row toggles">
        <span class="hint">Idiomas de la pantalla (siempre en español):</span>
        <mat-slide-toggle [ngModel]="tieneIdioma(e, 'pt')" (ngModelChange)="toggleIdioma(e, 'pt', $event)">Português</mat-slide-toggle>
        <mat-slide-toggle [ngModel]="tieneIdioma(e, 'en')" (ngModelChange)="toggleIdioma(e, 'en', $event)">English</mat-slide-toggle>
      </div>
      <p class="hint" *ngIf="e.cocinaSinCobrar">⚠️ Con esto el pedido va a cocina apenas el cliente lo confirma, aunque después no lo pague.</p>
      <div class="row">
        <button mat-flat-button color="primary" (click)="guardar()" [disabled]="guardando">Guardar</button>
        <button mat-button (click)="editando = null">Cancelar</button>
      </div>
    </mat-card>

    <div class="grid">
      <mat-card *ngFor="let t of totems" class="totem" [class.inactivo]="!t.activo">
        <div class="head"><strong>{{ t.nombre }}</strong><span class="estado">{{ t.activo ? 'Activo' : 'Apagado' }}</span></div>
        <div class="detalle">Puesto: {{ nombreDispositivo(t.dispositivoId) }} · {{ t.consumoLocal ? 'Comer acá' : '' }}{{ t.consumoLocal && t.paraLlevar ? ' / ' : '' }}{{ t.paraLlevar ? 'Para llevar' : '' }}</div>
        <div class="detalle">{{ t.cocinaSinCobrar ? 'Va a cocina al pedir' : 'Va a cocina al cobrar' }} · vence a los {{ t.minutosExpira }} min · {{ (t.idiomas || ['es']).join(' / ').toUpperCase() }}</div>
        <img *ngIf="t.qrTotem" class="qr" [src]="t.qrTotem" alt="QR del tótem" />
        <div class="url"><span>Tótem:</span> <code>{{ t.urlTotem }}</code> <button mat-icon-button (click)="copiar(t.urlTotem)"><mat-icon>content_copy</mat-icon></button></div>
        <div class="url"><span>Llamador:</span> <code>{{ t.urlLlamador }}</code> <button mat-icon-button (click)="copiar(t.urlLlamador)"><mat-icon>content_copy</mat-icon></button></div>
        <div class="acciones">
          <button mat-stroked-button (click)="editar(t)"><mat-icon>edit</mat-icon> Editar</button>
          <button mat-button (click)="rotar(t, 'TOTEM')">Cambiar enlace del tótem</button>
          <button mat-button (click)="rotar(t, 'LLAMADOR')">Cambiar enlace del llamador</button>
        </div>
      </mat-card>
    </div>
    <p *ngIf="!cargando && totems.length === 0">Todavía no hay tótems.</p>
  </div>`,
  styles: [`
    .totems-page { padding: 16px; }
    .toolbar { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
    .url-field { min-width: 360px; }
    .hint { opacity: .8; font-size: 13px; }
    .editor { margin: 12px 0; padding: 16px; }
    .row { display: flex; gap: 12px; flex-wrap: wrap; align-items: center; }
    .row mat-form-field { min-width: 220px; }
    .row .corto { min-width: 160px; max-width: 200px; }
    .toggles { margin: 8px 0 12px; gap: 24px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 12px; margin-top: 12px; }
    .totem { padding: 16px; }
    .totem.inactivo { opacity: .6; }
    .head { display: flex; justify-content: space-between; font-size: 16px; margin-bottom: 6px; }
    .detalle { font-size: 13px; opacity: .85; }
    .qr { width: 140px; height: 140px; margin: 8px 0; background: #fff; }
    .url { font-size: 12px; display: flex; align-items: center; gap: 4px; word-break: break-all; }
    .acciones { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
  `],
})
export class TotemsComponent implements OnInit {
  baseUrl = '';
  totems: TotemAdmin[] = [];
  dispositivos: any[] = [];
  impresoras: any[] = [];
  editando: TotemAdmin | null = null;
  cargando = false;
  guardando = false;

  constructor(private snackBar: MatSnackBar) {}

  private get api(): any {
    return (window as any).api;
  }

  ngOnInit(): void {
    const origin = window.location?.origin || '';
    this.baseUrl = /^https?:\/\//i.test(origin) ? origin : '';
    this.cargar();
  }

  async cargar(): Promise<void> {
    this.cargando = true;
    try {
      const [totems, dispositivos, impresoras] = await Promise.all([
        this.api.callIpc('get-totems', { baseUrl: this.baseUrl }),
        this.api.callIpc('get-dispositivos').catch(() => []),
        this.api.callIpc('get-printers').catch(() => []),
      ]);
      this.totems = Array.isArray(totems) ? totems : [];
      this.dispositivos = (Array.isArray(dispositivos) ? dispositivos : []).filter((d: any) => d?.activo !== false);
      this.impresoras = Array.isArray(impresoras) ? impresoras : [];
    } catch (e: any) {
      this.snackBar.open('No se pudieron cargar los tótems: ' + (e?.message || e), 'OK', { duration: 5000 });
    } finally {
      this.cargando = false;
    }
  }

  nombreDispositivo(id: number | null): string {
    return this.dispositivos.find((d) => d.id === id)?.nombre || `#${id}`;
  }

  nuevo(): void {
    this.editando = {
      nombre: '', activo: true, dispositivoId: null, printerId: null,
      consumoLocal: true, paraLlevar: true, cocinaSinCobrar: false, minutosExpira: 30, idiomas: ['es'],
    };
  }

  editar(t: TotemAdmin): void {
    this.editando = { ...t, idiomas: [...(t.idiomas || ['es'])] };
  }

  tieneIdioma(t: TotemAdmin, idioma: string): boolean {
    return (t.idiomas || []).includes(idioma);
  }

  toggleIdioma(t: TotemAdmin, idioma: string, on: boolean): void {
    const set = new Set(t.idiomas || ['es']);
    if (on) set.add(idioma); else set.delete(idioma);
    set.add('es');
    t.idiomas = ['es', 'pt', 'en'].filter((x) => set.has(x));
  }

  async guardar(): Promise<void> {
    if (!this.editando) return;
    this.guardando = true;
    try {
      const res = await this.api.callIpc('guardar-totem', { ...this.editando, baseUrl: this.baseUrl });
      if (!res?.success) {
        this.snackBar.open(ERRORES[res?.error] || 'No se pudo guardar el tótem.', 'OK', { duration: 5000 });
        return;
      }
      this.editando = null;
      await this.cargar();
    } finally {
      this.guardando = false;
    }
  }

  async rotar(t: TotemAdmin, cual: 'TOTEM' | 'LLAMADOR'): Promise<void> {
    const msg = cual === 'TOTEM'
      ? 'El enlace viejo del tótem deja de funcionar y hay que configurar el aparato con el nuevo. ¿Seguimos?'
      : 'El enlace viejo del llamador deja de funcionar. ¿Seguimos?';
    if (!confirm(msg)) return;
    await this.api.callIpc('rotar-token-totem', t.id, { cual, baseUrl: this.baseUrl });
    await this.cargar();
  }

  copiar(texto?: string): void {
    if (!texto) return;
    navigator.clipboard?.writeText(texto).then(
      () => this.snackBar.open('Enlace copiado', '', { duration: 1500 }),
      () => this.snackBar.open(texto, 'OK', { duration: 8000 }),
    );
  }
}
