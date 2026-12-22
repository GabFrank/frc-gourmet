import { Component, Inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatRadioModule } from '@angular/material/radio';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { firstValueFrom } from 'rxjs';
import { RepositoryService } from 'src/app/database/repository.service';

/**
 * Enlaza a un aguinaldo un egreso ya cargado por fuera (Caja Mayor o banco),
 * sin generar otro egreso (PLAN-aguinaldo-manual-parcial). Lista los egresos
 * con «AGUINALDO» (o el texto buscado) que todavía no están enlazados.
 */
@Component({
  selector: 'app-enlazar-pago-aguinaldo-dialog',
  standalone: true,
  imports: [CommonModule, FormsModule, MatDialogModule, MatButtonModule, MatFormFieldModule, MatInputModule, MatRadioModule, MatIconModule, MatSnackBarModule],
  template: `
    <h2 mat-dialog-title>Enlazar pago hecho por fuera</h2>
    <mat-dialog-content>
      <p class="resumen">
        {{ data.aguinaldo.funcionario?.persona?.nombre }} {{ data.aguinaldo.funcionario?.persona?.apellido || '' }} ·
        saldo <strong>{{ saldo | number:'1.0-0' }}</strong>
      </p>
      <div class="buscar">
        <mat-form-field appearance="outline">
          <mat-label>Texto en la observación</mat-label>
          <input matInput [(ngModel)]="texto" (keyup.enter)="buscar()" />
        </mat-form-field>
        <button mat-stroked-button (click)="buscar()"><mat-icon>search</mat-icon> Buscar</button>
      </div>
      <div *ngIf="!movimientos.length && !cargando" class="vacio">No hay egresos sin enlazar con ese texto desde el 1/12.</div>
      <mat-radio-group [(ngModel)]="elegido" class="lista">
        <mat-radio-button *ngFor="let m of movimientos" [value]="m" (change)="montoEnlace = minimo(m.monto)">
          <span class="fecha">{{ m.fecha | date:'dd/MM HH:mm' }}</span>
          <span class="fuente">{{ m.fuente === 'CUENTA_BANCARIA' ? 'Banco' : 'Caja Mayor' }} · {{ m.cuenta }}</span>
          <strong>{{ m.monto | number:'1.0-0' }}</strong>
          <span class="obs">{{ m.observacion }}</span>
        </mat-radio-button>
      </mat-radio-group>
      <mat-form-field appearance="outline" *ngIf="elegido">
        <mat-label>Monto que es aguinaldo</mat-label>
        <input matInput type="number" min="1" [(ngModel)]="montoEnlace" />
      </mat-form-field>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button (click)="ref.close()" [disabled]="saving">Cancelar</button>
      <button mat-flat-button color="primary" (click)="enlazar()" [disabled]="!valido() || saving">Enlazar</button>
    </mat-dialog-actions>
  `,
  styles: [`
    .resumen { font-size: 14px; margin: 0 0 8px; }
    .buscar { display: flex; gap: 8px; align-items: center; }
    .lista { display: flex; flex-direction: column; gap: 6px; margin: 8px 0 12px; min-width: 620px; }
    .fecha { display: inline-block; width: 90px; opacity: 0.8; }
    .fuente { display: inline-block; width: 200px; }
    .obs { margin-left: 12px; opacity: 0.7; font-size: 12px; }
    .vacio { opacity: 0.7; padding: 8px 0; }
  `],
})
export class EnlazarPagoAguinaldoDialogComponent implements OnInit {
  texto = 'AGUINALDO';
  movimientos: any[] = [];
  elegido: any = null;
  montoEnlace: number | null = null;
  cargando = false;
  saving = false;
  saldo = 0;

  constructor(
    public ref: MatDialogRef<EnlazarPagoAguinaldoDialogComponent>,
    @Inject(MAT_DIALOG_DATA) public data: { aguinaldo: any },
    private repositoryService: RepositoryService,
    private snackBar: MatSnackBar,
  ) {
    const a = data.aguinaldo;
    this.saldo = a.saldoPendiente != null ? Number(a.saldoPendiente) : Number(a.montoAPagar ?? a.montoCalculado ?? 0);
  }

  ngOnInit(): void {
    this.buscar();
  }

  minimo(monto: number): number {
    return Math.min(Number(monto), this.saldo);
  }

  async buscar(): Promise<void> {
    this.cargando = true;
    this.elegido = null;
    try {
      this.movimientos = await firstValueFrom(this.repositoryService.getMovimientosAguinaldoSinEnlazar({ anio: this.data.aguinaldo.anio, texto: this.texto }));
    } catch (e) {
      console.error(e);
      this.movimientos = [];
    } finally {
      this.cargando = false;
    }
  }

  valido(): boolean {
    return !!this.elegido && Number(this.montoEnlace) > 0 && Number(this.montoEnlace) <= Math.min(Number(this.elegido.monto), this.saldo) + 0.001;
  }

  async enlazar(): Promise<void> {
    if (!this.valido()) return;
    this.saving = true;
    try {
      const m = this.elegido;
      const payload = m.fuente === 'CUENTA_BANCARIA'
        ? { movimientoBancarioId: m.movimientoBancarioId, monto: Number(this.montoEnlace) }
        : { movimientoId: m.movimientoId, monto: Number(this.montoEnlace) };
      const res = await firstValueFrom(this.repositoryService.marcarAguinaldoPagadoExterno(this.data.aguinaldo.id, payload));
      this.snackBar.open(res?.estado === 'PAGADO' ? 'Pago enlazado: aguinaldo PAGADO' : 'Pago enlazado', 'Cerrar', { duration: 3000 });
      this.ref.close(res);
    } catch (e: any) {
      console.error(e);
      this.snackBar.open('Error: ' + (e?.message || ''), 'Cerrar', { duration: 5000 });
    } finally {
      this.saving = false;
    }
  }
}
