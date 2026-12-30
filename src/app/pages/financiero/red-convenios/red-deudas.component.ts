import { Component, Input, OnChanges } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import {
  RedConveniosService, RedDeudaEventoRow, RedDeudaRow, RedEmpresaParRow, RedPropuestaDeuda,
} from './red-convenios.service';

/**
 * Red de convenios, G2a (#381): deudas entre empresas con una empresa par. Una empresa propone y la otra confirma o
 * rechaza; la que propuso solo puede pedir la anulación. Al confirmar, cada sistema crea su CxC o CxP.
 */
@Component({
  selector: 'app-red-deudas',
  standalone: true,
  imports: [
    CommonModule, FormsModule, MatCardModule, MatButtonModule, MatIconModule, MatFormFieldModule, MatInputModule,
    MatSelectModule, MatTooltipModule, MatSnackBarModule, MatSlideToggleModule,
  ],
  template: `
  <h3>Deudas entre empresas
    <mat-form-field appearance="outline" class="filtro">
      <mat-label>Empresa</mat-label>
      <mat-select [(ngModel)]="empresaId" (selectionChange)="cargar()">
        <mat-option *ngFor="let e of empresas" [value]="e.id">{{ e.nombre }}</mat-option>
      </mat-select>
    </mat-form-field>
  </h3>
  <div class="error" *ngIf="error">{{ error }}</div>
  <ng-container *ngIf="empresaId">
    <div class="saldos">
      <span>Saldo con {{ nombre() }}:</span>
      <span *ngFor="let s of saldos" class="chip" [class.ok]="!s.saldo.startsWith('-')" [class.mal]="s.saldo.startsWith('-')">
        {{ s.monedaIso }} {{ s.saldo.startsWith('-') ? 'le debemos' : 'nos debe' }} {{ formato(s.saldo, s.monedaIso) }}
      </span>
      <span *ngIf="!saldos.length" class="vacio">sin deudas aplicadas</span>
    </div>

    <mat-card class="form">
      <mat-card-title>Proponer deuda a {{ nombre() }}</mat-card-title>
      <mat-card-content class="fila">
        <mat-form-field appearance="outline"><mat-label>Nosotros somos</mat-label>
          <mat-select [(ngModel)]="form.rolPropio">
            <mat-option value="ACREEDORA">Acreedores (nos debe)</mat-option>
            <mat-option value="DEUDORA">Deudores (le debemos)</mat-option>
          </mat-select></mat-form-field>
        <mat-form-field appearance="outline"><mat-label>Tipo</mat-label>
          <mat-select [(ngModel)]="form.tipo">
            <mat-option value="SALDO_INICIAL">Saldo inicial</mat-option>
            <mat-option value="PRESTAMO">Préstamo</mat-option>
          </mat-select></mat-form-field>
        <mat-form-field appearance="outline" class="corto"><mat-label>Moneda</mat-label>
          <mat-select [(ngModel)]="form.monedaIso">
            <mat-option value="PYG">PYG</mat-option><mat-option value="USD">USD</mat-option><mat-option value="BRL">BRL</mat-option>
          </mat-select></mat-form-field>
        <mat-form-field appearance="outline"><mat-label>Monto</mat-label><input matInput [(ngModel)]="form.monto" placeholder="10421000"></mat-form-field>
        <mat-form-field appearance="outline"><mat-label>Fecha del documento</mat-label><input matInput type="date" [(ngModel)]="form.fechaDocumento"></mat-form-field>
        <mat-form-field appearance="outline"><mat-label>Vencimiento (opcional)</mat-label><input matInput type="date" [(ngModel)]="form.fechaVencimiento"></mat-form-field>
        <mat-form-field appearance="outline" class="ancho"><mat-label>Concepto</mat-label><input matInput [(ngModel)]="form.concepto" maxlength="500"></mat-form-field>
        <mat-slide-toggle [(ngModel)]="form.forzar" matTooltip="Solo si ya hay otra igual abierta y esta es distinta">Forzar</mat-slide-toggle>
      </mat-card-content>
      <mat-card-actions><button mat-flat-button color="primary" (click)="proponer()" [disabled]="!form.monto || !form.concepto">Proponer</button></mat-card-actions>
    </mat-card>

    <mat-form-field appearance="outline" class="ancho motivo">
      <mat-label>Motivo (para rechazar, pedir anulación o resolver un descuadre)</mat-label>
      <input matInput [(ngModel)]="motivo" maxlength="300">
    </mat-form-field>
    <table class="tabla">
      <tr><th>Fecha</th><th>Tipo</th><th>Nosotros</th><th>Monto</th><th>Concepto</th><th>Estado</th><th>Propuso</th><th></th></tr>
      <ng-container *ngFor="let d of deudas">
        <tr>
          <td>{{ d.fechaDocumento }}</td><td>{{ d.tipo }}</td><td>{{ d.rolPropio === 'ACREEDORA' ? 'Acreedores' : 'Deudores' }}</td>
          <td class="num">{{ d.monedaIso }} {{ formato(d.monto, d.monedaIso) }}</td><td>{{ d.concepto }}</td>
          <td><span class="chip" [class.ok]="d.estado === 'APLICADO'" [class.mal]="d.estado === 'DESCUADRE' || !!d.errorAplicacion">{{ d.estado }}</span>
            <div class="err" *ngIf="d.errorAplicacion">{{ d.errorAplicacion }}</div></td>
          <td>{{ d.propuestoPor === 'PROPIO' ? 'Nosotros' : nombre() }}</td>
          <td class="acciones">
            <button mat-icon-button *ngIf="d.propuestoPor === 'PAR' && d.estado === 'PROPUESTO'" matTooltip="Confirmar" (click)="accion('confirmar', d)"><mat-icon>check_circle</mat-icon></button>
            <button mat-icon-button *ngIf="d.propuestoPor === 'PAR' && d.estado === 'PROPUESTO'" matTooltip="Rechazar (con motivo)" (click)="accion('rechazar', d)"><mat-icon>cancel</mat-icon></button>
            <button mat-icon-button *ngIf="d.propuestoPor === 'PROPIO' && d.estado === 'PROPUESTO'" matTooltip="Pedir anulación (con motivo)" (click)="accion('anular', d)"><mat-icon>undo</mat-icon></button>
            <button mat-icon-button *ngIf="d.estado === 'CONFIRMADO'" matTooltip="Aplicar de nuevo" (click)="accion('aplicar', d)"><mat-icon>replay</mat-icon></button>
            <button mat-icon-button *ngIf="d.estado === 'DESCUADRE'" matTooltip="Pedir que la otra empresa revierta (con motivo)" (click)="accion('descuadre', d)"><mat-icon>build</mat-icon></button>
            <button mat-icon-button matTooltip="Historial" (click)="verHistorial(d)"><mat-icon>history</mat-icon></button>
          </td>
        </tr>
        <tr *ngIf="historialDe === d.id"><td colspan="8" class="historial">
          <div *ngFor="let h of historial">{{ h.createdAt | date:'dd/MM/yy HH:mm' }} · {{ h.estadoDesde || '—' }} → {{ h.estadoHasta }}
            ({{ h.origen === 'PAR' ? nombre() : 'nosotros' }}){{ h.detalle ? ': ' + h.detalle : '' }}</div>
        </td></tr>
      </ng-container>
      <tr *ngIf="!deudas.length"><td colspan="8" class="vacio">Sin deudas con esta empresa</td></tr>
    </table>
  </ng-container>`,
  styles: [`
    .filtro { width: 260px; margin-left: 12px; font-size: 13px; }
    .fila { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
    .ancho { min-width: 320px; flex: 1; }
    .corto { width: 110px; }
    .motivo { width: 100%; }
    .saldos { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; }
    .chip { display: inline-flex; padding: 2px 8px; border-radius: 12px; background: rgba(127,127,127,.2); font-size: 12px; }
    .chip.ok { background: rgba(76,175,80,.25); }
    .chip.mal { background: rgba(239,83,80,.3); }
    .error, .err { color: #ef5350; font-size: 12px; }
    .tabla { width: 100%; border-collapse: collapse; }
    .tabla th, .tabla td { padding: 6px 8px; border-bottom: 1px solid rgba(127,127,127,.25); text-align: left; vertical-align: top; }
    .num { text-align: right; white-space: nowrap; }
    .acciones { white-space: nowrap; }
    .historial { font-size: 12px; opacity: .85; }
    .vacio { opacity: .6; text-align: center; }
  `],
})
export class RedDeudasComponent implements OnChanges {
  @Input() empresas: RedEmpresaParRow[] = [];
  empresaId: number | null = null;
  deudas: RedDeudaRow[] = [];
  saldos: { monedaIso: string; saldo: string }[] = [];
  historial: RedDeudaEventoRow[] = [];
  historialDe: number | null = null;
  motivo = '';
  error = '';
  form: RedPropuestaDeuda & { forzar: boolean } = this.nuevo();

  constructor(private red: RedConveniosService, private snack: MatSnackBar) {}

  ngOnChanges(): void {
    if (!this.empresaId && this.empresas?.length) { this.empresaId = this.empresas[0].id; this.cargar(); }
  }

  private nuevo() {
    return { empresaParId: 0, rolPropio: 'ACREEDORA' as const, tipo: 'SALDO_INICIAL' as const, monedaIso: 'PYG', monto: '',
      fechaDocumento: new Date().toLocaleDateString('sv-SE'), fechaVencimiento: null, concepto: '', forzar: false };
  }

  nombre() { return this.empresas.find((e) => e.id === this.empresaId)?.nombre ?? ''; }

  /** Monto en texto exacto con separador de miles (sin pasar por float). */
  formato(monto: string, iso: string) {
    const neg = monto.startsWith('-');
    const [ent, dec] = monto.replace('-', '').split('.');
    const miles = ent.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    void neg;
    return miles + (dec && iso !== 'PYG' ? ',' + dec : '');
  }

  private async hacer(fn: () => Promise<any>, ok?: string) {
    this.error = '';
    try {
      const r = await fn();
      if (ok) this.snack.open(ok, 'OK', { duration: 3000 });
      return r ?? true;
    } catch (e: any) {
      this.error = e?.message || String(e);
      return null;
    }
  }

  async cargar() {
    if (!this.empresaId) return;
    await this.hacer(async () => {
      const r = await this.red.deudas(this.empresaId);
      this.deudas = r.deudas;
      this.saldos = r.saldos;
    });
  }

  async proponer() {
    const p = { ...this.form, empresaParId: this.empresaId!, monto: String(this.form.monto).trim(), fechaVencimiento: this.form.fechaVencimiento || null };
    if (await this.hacer(() => this.red.proponerDeuda(p), 'Deuda propuesta: la otra empresa tiene que confirmarla')) {
      this.form = this.nuevo();
      await this.cargar();
    }
  }

  async accion(que: 'confirmar' | 'rechazar' | 'anular' | 'aplicar' | 'descuadre', d: RedDeudaRow) {
    const m = this.motivo.trim();
    if ((que === 'rechazar' || que === 'anular' || que === 'descuadre') && !m) { this.error = 'Escribí el motivo arriba de la tabla'; return; }
    const ops = {
      confirmar: () => this.red.confirmarDeuda(d.uuid),
      rechazar: () => this.red.rechazarDeuda(d.uuid, m),
      anular: () => this.red.pedirAnulacionDeuda(d.uuid, m),
      aplicar: () => this.red.aplicarDeuda(d.uuid),
      descuadre: () => this.red.resolverDescuadreDeuda(d.uuid, m),
    };
    const textos = { confirmar: 'Deuda confirmada', rechazar: 'Deuda rechazada', anular: 'Anulación pedida', aplicar: 'Aplicada', descuadre: 'Reversión pedida' };
    if (await this.hacer(ops[que], textos[que])) { this.motivo = ''; await this.cargar(); }
  }

  async verHistorial(d: RedDeudaRow) {
    if (this.historialDe === d.id) { this.historialDe = null; return; }
    await this.hacer(async () => { this.historial = await this.red.eventosDeuda(d.id); this.historialDe = d.id; });
  }
}
