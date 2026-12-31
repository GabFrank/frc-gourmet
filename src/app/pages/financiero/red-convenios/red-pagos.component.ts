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
import { RedConveniosService, RedDeudaRow, RedEmpresaParRow, RedMovimientoRow, RedMovPlata } from './red-convenios.service';
import { RED_ESTILOS, formatoRed } from './red-estilos';

/**
 * Red de convenios, G2b (#381): pagos, desembolsos y devoluciones de una deuda. Quien mueve la plata la informa
 * (saliendo de caja mayor o de una cuenta bancaria) y la otra empresa la concilia con lo que recibió o marca diferencia.
 */
@Component({
  selector: 'app-red-pagos',
  standalone: true,
  imports: [
    CommonModule, FormsModule, MatCardModule, MatButtonModule, MatIconModule, MatFormFieldModule, MatInputModule,
    MatSelectModule, MatTooltipModule, MatSnackBarModule,
  ],
  template: `
  <h3>Pagos y desembolsos
    <mat-form-field appearance="outline" class="filtro">
      <mat-label>Empresa</mat-label>
      <mat-select [(ngModel)]="empresaId" (selectionChange)="cargarDeudas()">
        <mat-option *ngFor="let e of empresas" [value]="e.id">{{ e.nombre }}</mat-option>
      </mat-select>
    </mat-form-field>
    <mat-form-field appearance="outline" class="filtro">
      <mat-label>Deuda</mat-label>
      <mat-select [(ngModel)]="deudaId" (selectionChange)="cargar()">
        <mat-option *ngFor="let d of deudas" [value]="d.id">{{ d.fechaDocumento }} · {{ d.monedaIso }} {{ formato(d.monto, d.monedaIso) }} · {{ d.concepto }}</mat-option>
      </mat-select>
    </mat-form-field>
  </h3>
  <div class="error" *ngIf="error">{{ error }}</div>
  <ng-container *ngIf="deuda() as d">
    <mat-card class="form">
      <mat-card-title>Plata</mat-card-title>
      <mat-card-subtitle>Se usa para pagar, desembolsar, devolver o conciliar lo recibido</mat-card-subtitle>
      <mat-card-content class="fila">
        <mat-form-field appearance="outline"><mat-label>Desde / hacia</mat-label>
          <mat-select [(ngModel)]="plata.fuente">
            <mat-option value="CAJA_MAYOR">Caja mayor</mat-option>
            <mat-option value="BANCO">Cuenta bancaria</mat-option>
          </mat-select></mat-form-field>
        <mat-form-field appearance="outline" *ngIf="plata.fuente === 'CAJA_MAYOR'"><mat-label>N.º de caja mayor</mat-label>
          <input matInput type="number" [(ngModel)]="plata.cajaMayorId"></mat-form-field>
        <mat-form-field appearance="outline" *ngIf="plata.fuente === 'BANCO'"><mat-label>N.º de cuenta bancaria</mat-label>
          <input matInput type="number" [(ngModel)]="plata.cuentaBancariaId"></mat-form-field>
        <mat-form-field appearance="outline" class="corto"><mat-label>Moneda</mat-label>
          <mat-select [(ngModel)]="plata.monedaIso">
            <mat-option [value]="null">La de la deuda</mat-option>
            <mat-option value="PYG">PYG</mat-option><mat-option value="USD">USD</mat-option><mat-option value="BRL">BRL</mat-option>
          </mat-select></mat-form-field>
        <mat-form-field appearance="outline"><mat-label>Monto</mat-label><input matInput [(ngModel)]="plata.monto"></mat-form-field>
        <mat-form-field appearance="outline" class="corto"><mat-label>Cotización</mat-label><input matInput [(ngModel)]="plata.cotizacion"></mat-form-field>
      </mat-card-content>
      <mat-card-actions>
        <button mat-flat-button color="primary" *ngIf="d.rolPropio === 'DEUDORA'" (click)="mover('pagar')" [disabled]="!plata.monto">Pagar</button>
        <button mat-flat-button color="primary" *ngIf="d.rolPropio === 'ACREEDORA' && d.tipo === 'PRESTAMO'" (click)="mover('desembolsar')" [disabled]="!plata.monto">Desembolsar</button>
      </mat-card-actions>
    </mat-card>

    <mat-form-field appearance="outline" class="motivo">
      <mat-label>Motivo (devolución, diferencia o anulación)</mat-label>
      <input matInput [(ngModel)]="motivo" maxlength="300">
    </mat-form-field>
    <table class="tabla">
      <tr><th>Fecha</th><th>Tipo</th><th>Lado</th><th>Monto</th><th>Salida</th><th>Estado</th><th>Detalle</th><th></th></tr>
      <tr *ngFor="let m of movs">
        <td>{{ m.createdAt | date:'dd/MM/yy HH:mm' }}</td><td>{{ m.tipo }}</td><td>{{ m.lado }}</td>
        <td class="num">{{ d.monedaIso }} {{ formato(m.monto, d.monedaIso) }}</td>
        <td class="num">{{ m.monedaSalida || '' }} {{ formato(m.montoSalida, m.monedaSalida) }}</td>
        <td><span class="chip" [class.ok]="m.estado === 'CONCILIADO'" [class.mal]="m.estado === 'DIFERENCIA'">{{ m.estado }}</span>
          <div class="err" *ngIf="m.motivoDiferencia">{{ m.motivoDiferencia }}{{ m.montoRecibido ? ' · recibido ' + m.montoRecibido : '' }}</div></td>
        <td>{{ m.detalle }}</td>
        <td class="acciones">
          <button mat-icon-button *ngIf="m.estado === 'INFORMADO'" matTooltip="Conciliar con la plata de arriba (motivo si hay diferencia)" (click)="accion('conciliar', m)"><mat-icon>fact_check</mat-icon></button>
          <button mat-icon-button *ngIf="m.estado === 'INFORMADO'" matTooltip="Marcar diferencia (con motivo)" (click)="accion('diferencia', m)"><mat-icon>report</mat-icon></button>
          <button mat-icon-button *ngIf="m.estado === 'CONCILIADO' && m.tipo !== 'DEVOLUCION'" matTooltip="Devolver con la plata de arriba" (click)="accion('devolver', m)"><mat-icon>keyboard_return</mat-icon></button>
          <button mat-icon-button *ngIf="m.estado === 'INFORMADO' || m.estado === 'CONCILIADO'" matTooltip="Pedir anulación (con motivo)" (click)="accion('anular', m)"><mat-icon>undo</mat-icon></button>
        </td>
      </tr>
      <tr *ngIf="!movs.length"><td colspan="8" class="vacio">Sin movimientos en esta deuda</td></tr>
    </table>
  </ng-container>`,
  styles: [RED_ESTILOS],
})
export class RedPagosComponent implements OnChanges {
  @Input() empresas: RedEmpresaParRow[] = [];
  empresaId: number | null = null;
  deudaId: number | null = null;
  deudas: RedDeudaRow[] = [];
  movs: RedMovimientoRow[] = [];
  motivo = '';
  error = '';
  plata: RedMovPlata = this.nuevaPlata();
  formato = formatoRed;

  constructor(private red: RedConveniosService, private snack: MatSnackBar) {}

  ngOnChanges(): void {
    if (!this.empresaId && this.empresas?.length) { this.empresaId = this.empresas[0].id; this.cargarDeudas(); }
  }

  private nuevaPlata(): RedMovPlata {
    return { fuente: 'CAJA_MAYOR', cajaMayorId: null, cuentaBancariaId: null, monedaIso: null, monto: '', cotizacion: null };
  }

  deuda() { return this.deudas.find((d) => d.id === this.deudaId) ?? null; }

  private plataLimpia(): RedMovPlata {
    const p = this.plata;
    return {
      fuente: p.fuente, monto: String(p.monto ?? '').trim(), monedaIso: p.monedaIso || null,
      cajaMayorId: p.fuente === 'CAJA_MAYOR' ? Number(p.cajaMayorId) || null : null,
      cuentaBancariaId: p.fuente === 'BANCO' ? Number(p.cuentaBancariaId) || null : null,
      cotizacion: p.cotizacion ? String(p.cotizacion).trim() : null,
    };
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
    await this.hacer(async () => {
      const r = await this.red.deudas(this.empresaId);
      this.deudas = r.deudas.filter((d) => d.estado === 'APLICADO' || d.estado === 'CONFIRMADO');
      if (!this.deudas.some((d) => d.id === this.deudaId)) this.deudaId = this.deudas[0]?.id ?? null;
    });
    await this.cargar();
  }

  async cargar() {
    if (!this.deudaId) { this.movs = []; return; }
    await this.hacer(async () => { this.movs = await this.red.movimientos(this.deudaId!); });
  }

  async mover(que: 'pagar' | 'desembolsar') {
    const d = this.deuda();
    if (!d) return;
    const p = this.plataLimpia();
    const fn = que === 'pagar' ? () => this.red.pagar(d.uuid, p) : () => this.red.desembolsar(d.uuid, p);
    if (await this.hacer(fn, que === 'pagar' ? 'Pago informado: la otra empresa tiene que conciliarlo' : 'Desembolso informado')) {
      this.plata = this.nuevaPlata();
      await this.cargar();
    }
  }

  async accion(que: 'conciliar' | 'diferencia' | 'devolver' | 'anular', m: RedMovimientoRow) {
    const mot = this.motivo.trim();
    if ((que === 'diferencia' || que === 'anular') && !mot) { this.error = 'Escribí el motivo arriba de la tabla'; return; }
    if ((que === 'conciliar' || que === 'devolver') && !this.plata.monto) { this.error = 'Completá la plata (caja o cuenta y monto)'; return; }
    const p = this.plataLimpia();
    const ops = {
      conciliar: () => this.red.conciliarMov(m.uuid, p, mot || null),
      diferencia: () => this.red.diferenciaMov(m.uuid, mot),
      devolver: () => this.red.devolver(m.uuid, p, mot || undefined),
      anular: () => this.red.pedirAnulacionMov(m.uuid, mot),
    };
    const textos = { conciliar: 'Conciliado', diferencia: 'Diferencia informada', devolver: 'Devolución informada', anular: 'Anulación pedida' };
    if (await this.hacer(ops[que], textos[que])) { this.motivo = ''; await this.cargar(); }
  }
}
