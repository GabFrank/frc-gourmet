import { Component, Input, OnChanges } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { RedCierreRow, RedConveniosService, RedEmpresaParRow } from './red-convenios.service';
import { formatoRed, RED_ESTILOS } from './red-estilos';

/**
 * Red de convenios, G4 v2 (#381): cierres del período. El día 1 la vendedora cierra el mes anterior con cada empresa;
 * la otra lo confirma y queda una sola deuda. Un saldo a favor de la otra empresa pasa al cierre siguiente o se
 * cancela a mano.
 */
@Component({
  selector: 'app-red-cierres',
  standalone: true,
  imports: [
    CommonModule, FormsModule, MatButtonModule, MatIconModule, MatFormFieldModule, MatInputModule, MatSelectModule,
    MatTooltipModule, MatSnackBarModule,
  ],
  template: `
  <h3>Cierres del período
    <mat-form-field appearance="outline" class="filtro">
      <mat-label>Empresa</mat-label>
      <mat-select [(ngModel)]="empresaId" (selectionChange)="cargar()">
        <mat-option [value]="null">Todas</mat-option>
        <mat-option *ngFor="let e of empresas" [value]="e.id">{{ e.nombre }}</mat-option>
      </mat-select>
    </mat-form-field>
  </h3>
  <div class="error" *ngIf="error">{{ error }}</div>
  <div class="fila">
    <mat-form-field appearance="outline" class="corto"><mat-label>Período</mat-label>
      <input matInput placeholder="aaaa-mm" [(ngModel)]="periodo"></mat-form-field>
    <button mat-stroked-button [disabled]="!empresaId" (click)="cerrar()"
      matTooltip="Cierra ahora el período con la empresa elegida (normalmente lo hace el sistema el día 1)">
      <mat-icon>lock_clock</mat-icon> Cerrar período</button>
  </div>
  <table class="tabla">
    <tr><th>Período</th><th>Empresa</th><th>Nosotros</th><th>Versión</th><th class="num">Saldo anterior</th><th class="num">Total</th><th>Estado</th><th></th></tr>
    <tr *ngFor="let c of cierres">
      <td>{{ c.periodo }}</td>
      <td>{{ nombre(c.empresaParId) }}</td>
      <td>{{ c.rol === 'VENDEDORA' ? 'Vendimos' : 'Compraron nuestros funcionarios' }}</td>
      <td>{{ c.version }}</td>
      <td class="num">{{ fmt(c.saldoAnterior) }}</td>
      <td class="num">{{ fmt(c.total) }}</td>
      <td><span class="chip" [class.ok]="c.estado === 'CONFIRMADO'" [class.mal]="c.estado === 'DESCUADRE'">{{ c.estado }}</span>
        <div class="err" *ngIf="c.estado === 'DESCUADRE' && c.detalle">{{ c.detalle }}</div>
        <div class="vacio" *ngIf="c.absorbidoPor">{{ c.absorbidoPor === 'CANCELADO' ? 'saldo cancelado a mano' : 'saldo pasado al cierre siguiente' }}</div></td>
      <td class="acciones">
        <button mat-icon-button *ngIf="c.rol === 'VENDEDORA' && c.estado === 'CONFIRMADO' && +c.total < 0 && !c.absorbidoPor"
          matTooltip="Cancelar el saldo a favor de la otra empresa con una deuda (en vez de pasarlo al cierre siguiente)"
          (click)="cancelar(c)"><mat-icon>price_check</mat-icon></button>
      </td>
    </tr>
    <tr *ngIf="!cierres.length"><td colspan="8" class="vacio">Sin cierres</td></tr>
  </table>`,
  styles: [RED_ESTILOS],
})
export class RedCierresComponent implements OnChanges {
  @Input() empresas: RedEmpresaParRow[] = [];
  empresaId: number | null = null;
  periodo = '';
  cierres: RedCierreRow[] = [];
  error = '';
  private iniciado = false;

  constructor(private red: RedConveniosService, private snack: MatSnackBar) {}

  ngOnChanges(): void {
    if (!this.iniciado) { this.iniciado = true; this.cargar(); }
  }

  nombre(id: number) { return this.empresas.find((e) => e.id === id)?.nombre ?? String(id); }
  fmt(m: number | string | null | undefined) { return formatoRed(m == null ? null : String(m), 'PYG'); }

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
    await this.hacer(async () => { this.cierres = await this.red.cierres(this.empresaId); });
  }

  async cerrar() {
    const p = this.periodo.trim();
    if (!/^\d{4}-\d{2}$/.test(p)) { this.error = 'Escribí el período como aaaa-mm'; return; }
    if (await this.hacer(() => this.red.cerrarPeriodo(this.empresaId as number, p), 'Cierre enviado')) await this.cargar();
  }

  async cancelar(c: RedCierreRow) {
    if (await this.hacer(() => this.red.cancelarSaldo(c.empresaParId, c.periodo), 'Saldo cancelado: la otra empresa tiene que confirmar la deuda')) await this.cargar();
  }
}
