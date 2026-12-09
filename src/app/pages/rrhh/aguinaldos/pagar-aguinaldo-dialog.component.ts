import { Component, Inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { firstValueFrom } from 'rxjs';
import { RepositoryService } from 'src/app/database/repository.service';

/**
 * Paga un aguinaldo APROBADO aparte del sueldo: desde Caja Mayor o desde una
 * cuenta bancaria. Monto entero, sin descontar vales ni préstamos.
 */
@Component({
  selector: 'app-pagar-aguinaldo-dialog',
  standalone: true,
  imports: [CommonModule, FormsModule, MatDialogModule, MatButtonModule, MatFormFieldModule, MatSelectModule, MatButtonToggleModule, MatSnackBarModule],
  template: `
    <h2 mat-dialog-title>Pagar aguinaldo {{ data.aguinaldo.anio }}</h2>
    <mat-dialog-content>
      <p class="resumen">
        {{ data.aguinaldo.funcionario?.persona?.nombre }} {{ data.aguinaldo.funcionario?.persona?.apellido || '' }}:
        <strong>{{ data.aguinaldo.montoCalculado | number:'1.0-0' }}</strong>
      </p>
      <p class="info">Se paga entero: no descuenta vales, préstamos ni IPS.</p>
      <mat-button-toggle-group [(ngModel)]="fuente" class="fuente">
        <mat-button-toggle value="CAJA_MAYOR">Caja Mayor</mat-button-toggle>
        <mat-button-toggle value="CUENTA_BANCARIA">Cuenta bancaria</mat-button-toggle>
      </mat-button-toggle-group>
      <div class="form" *ngIf="fuente === 'CAJA_MAYOR'">
        <mat-form-field appearance="outline">
          <mat-label>Caja Mayor</mat-label>
          <mat-select [(ngModel)]="cajaMayorId">
            <mat-option *ngFor="let c of cajas" [value]="c.id">{{ c.nombre || ('Caja #' + c.id) }}</mat-option>
          </mat-select>
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Moneda</mat-label>
          <mat-select [(ngModel)]="monedaId">
            <mat-option *ngFor="let m of monedas" [value]="m.id">{{ m.denominacion }}</mat-option>
          </mat-select>
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Forma de pago</mat-label>
          <mat-select [(ngModel)]="formaPagoId">
            <mat-option *ngFor="let f of formasPago" [value]="f.id">{{ f.nombre }}</mat-option>
          </mat-select>
        </mat-form-field>
      </div>
      <div class="form" *ngIf="fuente === 'CUENTA_BANCARIA'">
        <mat-form-field appearance="outline" class="full">
          <mat-label>Cuenta bancaria</mat-label>
          <mat-select [(ngModel)]="cuentaBancariaId">
            <mat-option *ngFor="let cb of cuentas" [value]="cb.id">{{ cb.nombre }} {{ cb.banco ? '(' + cb.banco + ')' : '' }}</mat-option>
          </mat-select>
        </mat-form-field>
      </div>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button (click)="ref.close()" [disabled]="saving">Cancelar</button>
      <button mat-flat-button color="primary" (click)="pagar()" [disabled]="!valido() || saving">Pagar</button>
    </mat-dialog-actions>
  `,
  styles: [`
    .resumen { font-size: 15px; margin: 0 0 4px; }
    .info { opacity: 0.75; font-size: 13px; margin: 0 0 12px; }
    .fuente { margin-bottom: 12px; }
    .form { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 12px; min-width: 560px; }
    .full { grid-column: 1 / -1; }
  `],
})
export class PagarAguinaldoDialogComponent implements OnInit {
  fuente: 'CAJA_MAYOR' | 'CUENTA_BANCARIA' = 'CAJA_MAYOR';
  cajas: any[] = [];
  monedas: any[] = [];
  formasPago: any[] = [];
  cuentas: any[] = [];
  cajaMayorId: number | null = null;
  monedaId: number | null = null;
  formaPagoId: number | null = null;
  cuentaBancariaId: number | null = null;
  saving = false;

  constructor(
    public ref: MatDialogRef<PagarAguinaldoDialogComponent>,
    @Inject(MAT_DIALOG_DATA) public data: { aguinaldo: any },
    private repositoryService: RepositoryService,
    private snackBar: MatSnackBar,
  ) {}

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
      if (this.cajas.length === 1) this.cajaMayorId = this.cajas[0].id;
      this.monedaId = this.data.aguinaldo.funcionario?.monedaSalario?.id
        ?? (this.monedas.find((m: any) => m.principal)?.id ?? null);
    } catch (e) {
      console.error(e);
    }
  }

  valido(): boolean {
    return this.fuente === 'CAJA_MAYOR'
      ? !!(this.cajaMayorId && this.monedaId && this.formaPagoId)
      : !!this.cuentaBancariaId;
  }

  async pagar(): Promise<void> {
    if (!this.valido()) return;
    this.saving = true;
    try {
      const payload = this.fuente === 'CAJA_MAYOR'
        ? { fuente: this.fuente, cajaMayorId: this.cajaMayorId, monedaId: this.monedaId, formaPagoId: this.formaPagoId }
        : { fuente: this.fuente, cuentaBancariaId: this.cuentaBancariaId };
      const res = await firstValueFrom(this.repositoryService.pagarAguinaldo(this.data.aguinaldo.id, payload));
      this.snackBar.open('Aguinaldo pagado', 'Cerrar', { duration: 3000 });
      this.ref.close(res);
    } catch (e: any) {
      console.error(e);
      this.snackBar.open('Error: ' + (e?.message || ''), 'Cerrar', { duration: 5000 });
    } finally {
      this.saving = false;
    }
  }
}
