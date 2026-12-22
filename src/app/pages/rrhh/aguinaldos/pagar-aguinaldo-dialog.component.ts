import { Component, Inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { MatInputModule } from '@angular/material/input';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { firstValueFrom } from 'rxjs';
import { RepositoryService } from 'src/app/database/repository.service';

interface LineaPago {
  fuente: 'CAJA_MAYOR' | 'CUENTA_BANCARIA';
  monto: number | null;
  cajaMayorId: number | null;
  monedaId: number | null;
  formaPagoId: number | null;
  cuentaBancariaId: number | null;
}

/**
 * Paga un aguinaldo APROBADO o PARCIAL aparte del sueldo, en una o varias
 * líneas (Caja Mayor y/o banco). Puede pagar una parte: queda PARCIAL con saldo.
 * Sin descontar vales, préstamos ni IPS (PLAN-aguinaldo-manual-parcial).
 */
@Component({
  selector: 'app-pagar-aguinaldo-dialog',
  standalone: true,
  imports: [CommonModule, FormsModule, MatDialogModule, MatButtonModule, MatFormFieldModule, MatSelectModule, MatInputModule, MatIconModule, MatSnackBarModule],
  template: `
    <h2 mat-dialog-title>Pagar aguinaldo {{ data.aguinaldo.anio }}</h2>
    <mat-dialog-content>
      <p class="resumen">
        {{ data.aguinaldo.funcionario?.persona?.nombre }} {{ data.aguinaldo.funcionario?.persona?.apellido || '' }}:
        a pagar <strong>{{ aPagar | number:'1.0-0' }}</strong>
        <span *ngIf="pagado > 0"> · pagado {{ pagado | number:'1.0-0' }} · saldo <strong>{{ saldo | number:'1.0-0' }}</strong></span>
      </p>
      <p class="info">No descuenta vales, préstamos ni IPS. Podés pagar una parte o repartirlo entre caja y banco.</p>
      <div class="linea" *ngFor="let l of lineas; let i = index">
        <mat-form-field appearance="outline">
          <mat-label>Desde</mat-label>
          <mat-select [(ngModel)]="l.fuente">
            <mat-option value="CAJA_MAYOR">Caja Mayor</mat-option>
            <mat-option value="CUENTA_BANCARIA">Cuenta bancaria</mat-option>
          </mat-select>
        </mat-form-field>
        <ng-container *ngIf="l.fuente === 'CAJA_MAYOR'">
          <mat-form-field appearance="outline">
            <mat-label>Caja Mayor</mat-label>
            <mat-select [(ngModel)]="l.cajaMayorId">
              <mat-option *ngFor="let c of cajas" [value]="c.id">{{ c.nombre || ('Caja #' + c.id) }}</mat-option>
            </mat-select>
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Moneda</mat-label>
            <mat-select [(ngModel)]="l.monedaId">
              <mat-option *ngFor="let m of monedas" [value]="m.id">{{ m.denominacion }}</mat-option>
            </mat-select>
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Forma de pago</mat-label>
            <mat-select [(ngModel)]="l.formaPagoId">
              <mat-option *ngFor="let f of formasPago" [value]="f.id">{{ f.nombre }}</mat-option>
            </mat-select>
          </mat-form-field>
        </ng-container>
        <mat-form-field appearance="outline" class="doble" *ngIf="l.fuente === 'CUENTA_BANCARIA'">
          <mat-label>Cuenta bancaria</mat-label>
          <mat-select [(ngModel)]="l.cuentaBancariaId">
            <mat-option *ngFor="let cb of cuentas" [value]="cb.id">{{ cb.nombre }} {{ cb.banco ? '(' + cb.banco + ')' : '' }}</mat-option>
          </mat-select>
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Monto</mat-label>
          <input matInput type="number" min="1" [(ngModel)]="l.monto" />
        </mat-form-field>
        <button mat-icon-button (click)="quitar(i)" [disabled]="lineas.length === 1" aria-label="Quitar"><mat-icon>delete</mat-icon></button>
      </div>
      <button mat-stroked-button (click)="agregar()"><mat-icon>add</mat-icon> Otra forma de pago</button>
      <p class="total" [class.error]="total() > saldo + 0.001">
        Total de este pago: <strong>{{ total() | number:'1.0-0' }}</strong>
        <span *ngIf="total() > saldo + 0.001"> · pasa el saldo ({{ saldo | number:'1.0-0' }})</span>
        <span *ngIf="total() > 0 && total() < saldo - 0.001"> · queda saldo {{ saldo - total() | number:'1.0-0' }} (PARCIAL)</span>
      </p>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button (click)="ref.close()" [disabled]="saving">Cancelar</button>
      <button mat-flat-button color="primary" (click)="pagar()" [disabled]="!valido() || saving">Pagar</button>
    </mat-dialog-actions>
  `,
  styles: [`
    .resumen { font-size: 15px; margin: 0 0 4px; }
    .info { opacity: 0.75; font-size: 13px; margin: 0 0 12px; }
    .linea { display: grid; grid-template-columns: 150px 1fr 1fr 1fr 140px 40px; gap: 8px; align-items: center; min-width: 760px; }
    .doble { grid-column: span 3; }
    .total { margin: 12px 0 0; }
    .total.error { color: #c62828; }
  `],
})
export class PagarAguinaldoDialogComponent implements OnInit {
  cajas: any[] = [];
  monedas: any[] = [];
  formasPago: any[] = [];
  cuentas: any[] = [];
  lineas: LineaPago[] = [];
  saving = false;
  aPagar = 0;
  pagado = 0;
  saldo = 0;
  private monedaDefault: number | null = null;

  constructor(
    public ref: MatDialogRef<PagarAguinaldoDialogComponent>,
    @Inject(MAT_DIALOG_DATA) public data: { aguinaldo: any },
    private repositoryService: RepositoryService,
    private snackBar: MatSnackBar,
  ) {
    const a = data.aguinaldo;
    this.aPagar = Number(a.montoAPagar ?? a.montoManual ?? a.montoCalculado ?? 0);
    this.pagado = Number(a.montoPagado || 0);
    this.saldo = a.saldoPendiente != null ? Number(a.saldoPendiente) : this.aPagar - this.pagado;
  }

  async ngOnInit(): Promise<void> {
    try {
      const [cajas, monedas, formas, cuentas] = await Promise.all([
        firstValueFrom(this.repositoryService.getCajasMayor()),
        firstValueFrom(this.repositoryService.getMonedas()),
        firstValueFrom(this.repositoryService.getFormasPago()),
        firstValueFrom(this.repositoryService.getCuentasBancarias()),
      ]);
      this.cajas = cajas || [];
      this.monedas = monedas || [];
      this.formasPago = (formas || []).filter((f: any) => f.activo !== false);
      this.cuentas = (cuentas || []).filter((c: any) => c.activo !== false);
      this.monedaDefault = this.data.aguinaldo.funcionario?.monedaSalario?.id
        ?? (this.monedas.find((m: any) => m.principal)?.id ?? null);
    } catch (e) {
      console.error(e);
    }
    this.agregar();
  }

  agregar(): void {
    const resto = Math.max(0, this.saldo - this.total());
    this.lineas.push({
      fuente: 'CAJA_MAYOR', monto: resto || null,
      cajaMayorId: this.cajas.length === 1 ? this.cajas[0].id : null,
      monedaId: this.monedaDefault, formaPagoId: null, cuentaBancariaId: null,
    });
  }

  quitar(i: number): void {
    this.lineas.splice(i, 1);
  }

  total(): number {
    return this.lineas.reduce((s, l) => s + (Number(l.monto) || 0), 0);
  }

  valido(): boolean {
    if (!this.lineas.length || this.total() > this.saldo + 0.001) return false;
    return this.lineas.every((l) => Number(l.monto) > 0 && (l.fuente === 'CAJA_MAYOR'
      ? !!(l.cajaMayorId && l.monedaId && l.formaPagoId)
      : !!l.cuentaBancariaId));
  }

  async pagar(): Promise<void> {
    if (!this.valido()) return;
    this.saving = true;
    try {
      const lineas = this.lineas.map((l) => l.fuente === 'CAJA_MAYOR'
        ? { fuente: l.fuente, monto: Number(l.monto), cajaMayorId: l.cajaMayorId, monedaId: l.monedaId, formaPagoId: l.formaPagoId }
        : { fuente: l.fuente, monto: Number(l.monto), cuentaBancariaId: l.cuentaBancariaId });
      const res = await firstValueFrom(this.repositoryService.pagarAguinaldo(this.data.aguinaldo.id, { lineas }));
      this.snackBar.open(res?.estado === 'PARCIAL' ? 'Pago parcial registrado' : 'Aguinaldo pagado', 'Cerrar', { duration: 3000 });
      this.ref.close(res);
    } catch (e: any) {
      console.error(e);
      this.snackBar.open('Error: ' + (e?.message || ''), 'Cerrar', { duration: 5000 });
    } finally {
      this.saving = false;
    }
  }
}
