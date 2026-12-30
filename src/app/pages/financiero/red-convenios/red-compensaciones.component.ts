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
import { RedCompensacionRow, RedConveniosService, RedDeudaRow, RedEmpresaParRow } from './red-convenios.service';
import { RED_ESTILOS, formatoRed } from './red-estilos';

/**
 * Red de convenios, G2c (#381): compensación de saldos cruzados con una empresa par. Se eligen deudas de los dos
 * lados (nos debe / le debemos) y cuánto cancela cada una; la otra empresa confirma o rechaza.
 */
@Component({
  selector: 'app-red-compensaciones',
  standalone: true,
  imports: [
    CommonModule, FormsModule, MatCardModule, MatButtonModule, MatIconModule, MatFormFieldModule, MatInputModule,
    MatSelectModule, MatTooltipModule, MatSnackBarModule,
  ],
  template: `
  <h3>Compensaciones
    <mat-form-field appearance="outline" class="filtro">
      <mat-label>Empresa</mat-label>
      <mat-select [(ngModel)]="empresaId" (selectionChange)="cargarDeudas()">
        <mat-option *ngFor="let e of empresas" [value]="e.id">{{ e.nombre }}</mat-option>
      </mat-select>
    </mat-form-field>
  </h3>
  <div class="error" *ngIf="error">{{ error }}</div>

  <mat-card class="form" *ngIf="empresaId">
    <mat-card-title>Proponer compensación con {{ nombre(empresaId) }}</mat-card-title>
    <mat-card-subtitle>Elegí deudas de los dos lados; lo que se cancela de un lado tiene que igualar al otro</mat-card-subtitle>
    <mat-card-content>
      <table class="tabla">
        <tr><th></th><th>Deuda</th><th>Lado</th><th>Monto</th><th>A compensar</th></tr>
        <tr *ngFor="let d of deudas">
          <td><input type="checkbox" [(ngModel)]="elegidas[d.uuid]"></td>
          <td>{{ d.fechaDocumento }} · {{ d.concepto }}</td>
          <td>{{ d.rolPropio === 'ACREEDORA' ? 'Nos debe' : 'Le debemos' }}</td>
          <td class="num">{{ d.monedaIso }} {{ formato(d.monto, d.monedaIso) }}</td>
          <td><input class="monto" [(ngModel)]="montos[d.uuid]" [disabled]="!elegidas[d.uuid]" placeholder="monto"></td>
        </tr>
        <tr *ngIf="!deudas.length"><td colspan="5" class="vacio">Sin deudas aplicadas con esta empresa</td></tr>
      </table>
      <div class="fila">
        <mat-form-field appearance="outline" class="corto"><mat-label>Horas para responder</mat-label>
          <input matInput type="number" min="1" [(ngModel)]="horas"></mat-form-field>
        <span>Nos debe: <b>{{ total('ACREEDORA') }}</b> · Le debemos: <b>{{ total('DEUDORA') }}</b></span>
      </div>
    </mat-card-content>
    <mat-card-actions><button mat-flat-button color="primary" (click)="proponer()" [disabled]="!items().length">Proponer</button></mat-card-actions>
  </mat-card>

  <mat-form-field appearance="outline" class="motivo">
    <mat-label>Motivo (para rechazar o pedir anulación)</mat-label>
    <input matInput [(ngModel)]="motivo" maxlength="300">
  </mat-form-field>
  <table class="tabla">
    <tr><th>Fecha</th><th>Empresa</th><th>Rol</th><th>Monto</th><th>Deudas</th><th>Estado</th><th>Vence</th><th></th></tr>
    <tr *ngFor="let c of comps">
      <td>{{ c.createdAt | date:'dd/MM/yy HH:mm' }}</td><td>{{ nombre(c.empresaParId) }}</td>
      <td>{{ c.rolPropio === 'PROPONENTE' ? 'Propusimos' : 'Nos propusieron' }}</td>
      <td class="num">{{ c.monedaIso }} {{ formato(c.monto, c.monedaIso) }}</td>
      <td>{{ c.items.length }}</td>
      <td><span class="chip" [class.ok]="c.estado === 'APLICADO'" [class.mal]="c.estado === 'DESCUADRE' || !!c.errorAplicacion">{{ c.estado }}</span>
        <div class="err" *ngIf="c.errorAplicacion">{{ c.errorAplicacion }}</div>
        <div *ngIf="c.motivo">{{ c.motivo }}</div></td>
      <td>{{ c.venceEn | date:'dd/MM/yy HH:mm' }}</td>
      <td class="acciones">
        <button mat-icon-button *ngIf="c.rolPropio === 'ARBITRA' && c.estado === 'PROPUESTO'" matTooltip="Confirmar" (click)="accion('confirmar', c)"><mat-icon>check_circle</mat-icon></button>
        <button mat-icon-button *ngIf="c.rolPropio === 'ARBITRA' && c.estado === 'PROPUESTO'" matTooltip="Rechazar (con motivo)" (click)="accion('rechazar', c)"><mat-icon>cancel</mat-icon></button>
        <button mat-icon-button *ngIf="c.rolPropio === 'PROPONENTE' && c.estado === 'PROPUESTO'" matTooltip="Retirar" (click)="accion('retirar', c)"><mat-icon>remove_circle</mat-icon></button>
        <button mat-icon-button *ngIf="c.estado === 'APLICADO' || c.estado === 'CONFIRMADO'" matTooltip="Pedir anulación (con motivo)" (click)="accion('anular', c)"><mat-icon>undo</mat-icon></button>
        <button mat-icon-button *ngIf="c.estado === 'ANULACION_PENDIENTE'" matTooltip="Aceptar anulación" (click)="accion('aceptarAnulacion', c)"><mat-icon>done_all</mat-icon></button>
        <button mat-icon-button *ngIf="c.estado === 'ANULACION_PENDIENTE'" matTooltip="Rechazar anulación (con motivo)" (click)="accion('rechazarAnulacion', c)"><mat-icon>block</mat-icon></button>
      </td>
    </tr>
    <tr *ngIf="!comps.length"><td colspan="8" class="vacio">Sin compensaciones</td></tr>
  </table>`,
  styles: [RED_ESTILOS, `.monto { width: 120px; background: transparent; color: inherit; border: 1px solid rgba(127,127,127,.5); border-radius: 4px; padding: 4px; }`],
})
export class RedCompensacionesComponent implements OnChanges {
  @Input() empresas: RedEmpresaParRow[] = [];
  empresaId: number | null = null;
  deudas: RedDeudaRow[] = [];
  comps: RedCompensacionRow[] = [];
  elegidas: Record<string, boolean> = {};
  montos: Record<string, string> = {};
  horas = 72;
  motivo = '';
  error = '';
  formato = formatoRed;

  constructor(private red: RedConveniosService, private snack: MatSnackBar) {}

  ngOnChanges(): void {
    if (!this.empresaId && this.empresas?.length) { this.empresaId = this.empresas[0].id; this.cargarDeudas(); this.cargar(); }
  }

  nombre(id: number | null) { return this.empresas.find((e) => e.id === id)?.nombre ?? ''; }

  items() {
    return this.deudas.filter((d) => this.elegidas[d.uuid] && String(this.montos[d.uuid] ?? '').trim())
      .map((d) => ({ deuda: d.uuid, monto: String(this.montos[d.uuid]).trim() }));
  }

  total(rol: 'ACREEDORA' | 'DEUDORA') {
    const t = this.deudas.filter((d) => d.rolPropio === rol && this.elegidas[d.uuid])
      .reduce((s, d) => s + (Number(String(this.montos[d.uuid] ?? '').replace(',', '.')) || 0), 0);
    return t.toLocaleString('es-PY');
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

  async cargarDeudas() {
    if (!this.empresaId) return;
    this.elegidas = {}; this.montos = {};
    await this.hacer(async () => {
      const r = await this.red.deudas(this.empresaId, 'APLICADO');
      this.deudas = r.deudas;
    });
  }

  async cargar() {
    await this.hacer(async () => { this.comps = await this.red.compensaciones(); });
  }

  async proponer() {
    if (await this.hacer(() => this.red.proponerComp(this.items(), Number(this.horas) || 72), 'Compensación propuesta: la otra empresa tiene que confirmarla')) {
      await this.cargarDeudas();
      await this.cargar();
    }
  }

  async accion(que: 'confirmar' | 'rechazar' | 'retirar' | 'anular' | 'aceptarAnulacion' | 'rechazarAnulacion', c: RedCompensacionRow) {
    const m = this.motivo.trim();
    if ((que === 'rechazar' || que === 'anular' || que === 'rechazarAnulacion') && !m) { this.error = 'Escribí el motivo arriba de la tabla'; return; }
    const ops = {
      confirmar: () => this.red.confirmarComp(c.uuid),
      rechazar: () => this.red.rechazarComp(c.uuid, m),
      retirar: () => this.red.retirarComp(c.uuid),
      anular: () => this.red.pedirAnulacionComp(c.uuid, m),
      aceptarAnulacion: () => this.red.aceptarAnulacionComp(c.uuid),
      rechazarAnulacion: () => this.red.rechazarAnulacionComp(c.uuid, m),
    };
    const textos = {
      confirmar: 'Compensación confirmada', rechazar: 'Compensación rechazada', retirar: 'Compensación retirada',
      anular: 'Anulación pedida', aceptarAnulacion: 'Anulación aceptada', rechazarAnulacion: 'Anulación rechazada',
    };
    if (await this.hacer(ops[que], textos[que])) { this.motivo = ''; await this.cargar(); }
  }
}
