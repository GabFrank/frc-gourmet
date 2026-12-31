import { Component, Inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { MatInputModule } from '@angular/material/input';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { firstValueFrom } from 'rxjs';
import { RepositoryService } from 'src/app/database/repository.service';

/**
 * Monto del aguinaldo a mano (PLAN-aguinaldo-manual-parcial). Con `aguinaldo`
 * lo fija en uno existente; sin él crea el aguinaldo del año para cualquier
 * funcionario (jornaleros o sin liquidaciones), ya APROBADO.
 */
@Component({
  selector: 'app-monto-aguinaldo-dialog',
  standalone: true,
  imports: [CommonModule, FormsModule, MatDialogModule, MatButtonModule, MatFormFieldModule, MatSelectModule, MatInputModule, MatSnackBarModule],
  template: `
    <h2 mat-dialog-title>{{ data.aguinaldo ? 'Fijar monto del aguinaldo' : 'Nuevo aguinaldo' }} {{ data.anio }}</h2>
    <mat-dialog-content>
      <p *ngIf="data.aguinaldo" class="resumen">
        {{ data.aguinaldo.funcionario?.persona?.nombre }} {{ data.aguinaldo.funcionario?.persona?.apellido || '' }} ·
        calculado {{ data.aguinaldo.montoCalculado | number:'1.0-0' }}
        <span *ngIf="data.aguinaldo.montoPagado > 0"> · ya pagado {{ data.aguinaldo.montoPagado | number:'1.0-0' }}</span>
      </p>
      <div class="form">
        <mat-form-field appearance="outline" class="full" *ngIf="!data.aguinaldo">
          <mat-label>Funcionario</mat-label>
          <mat-select [(ngModel)]="funcionarioId">
            <mat-option *ngFor="let f of funcionarios" [value]="f.id">{{ f.persona?.nombre }} {{ f.persona?.apellido || '' }}</mat-option>
          </mat-select>
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Monto a pagar</mat-label>
          <input matInput type="number" min="1" [(ngModel)]="monto" />
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Motivo</mat-label>
          <input matInput [(ngModel)]="motivo" maxlength="300" />
        </mat-form-field>
      </div>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button *ngIf="data.aguinaldo?.montoManual != null && !(data.aguinaldo?.montoPagado > 0)" (click)="quitar()" [disabled]="saving">Volver al calculado</button>
      <button mat-button (click)="ref.close()" [disabled]="saving">Cancelar</button>
      <button mat-flat-button color="primary" (click)="guardar()" [disabled]="!valido() || saving">Guardar</button>
    </mat-dialog-actions>
  `,
  styles: [`
    .resumen { font-size: 14px; margin: 0 0 12px; }
    .form { display: grid; grid-template-columns: 1fr 2fr; gap: 12px; min-width: 520px; }
    .full { grid-column: 1 / -1; }
  `],
})
export class MontoAguinaldoDialogComponent implements OnInit {
  funcionarios: any[] = [];
  funcionarioId: number | null = null;
  monto: number | null = null;
  motivo = '';
  saving = false;

  constructor(
    public ref: MatDialogRef<MontoAguinaldoDialogComponent>,
    @Inject(MAT_DIALOG_DATA) public data: { anio: number; aguinaldo?: any; existentes?: number[] },
    private repositoryService: RepositoryService,
    private snackBar: MatSnackBar,
  ) {
    const a = data.aguinaldo;
    if (a) {
      this.monto = Number(a.montoManual ?? a.montoCalculado) || null;
      this.motivo = a.montoManualMotivo || '';
    }
  }

  async ngOnInit(): Promise<void> {
    if (this.data.aguinaldo) return;
    try {
      const todos = await firstValueFrom(this.repositoryService.getFuncionarios());
      const usados = new Set(this.data.existentes || []);
      this.funcionarios = (todos || [])
        .filter((f: any) => f.activo !== false && !usados.has(f.id))
        .sort((x: any, y: any) => String(x.persona?.nombre || '').localeCompare(String(y.persona?.nombre || '')));
    } catch (e) {
      console.error(e);
    }
  }

  valido(): boolean {
    return Number(this.monto) > 0 && !!this.motivo.trim() && (!!this.data.aguinaldo || !!this.funcionarioId);
  }

  async guardar(): Promise<void> {
    if (!this.valido()) return;
    await this.ejecutar(this.data.aguinaldo
      ? this.repositoryService.fijarMontoAguinaldo(this.data.aguinaldo.id, { monto: Number(this.monto), motivo: this.motivo.trim() })
      : this.repositoryService.crearAguinaldoManual({ funcionarioId: this.funcionarioId!, anio: this.data.anio, monto: Number(this.monto), motivo: this.motivo.trim() }),
    this.data.aguinaldo ? 'Monto fijado' : 'Aguinaldo creado');
  }

  async quitar(): Promise<void> {
    await this.ejecutar(this.repositoryService.fijarMontoAguinaldo(this.data.aguinaldo.id, { monto: null }), 'Vuelve al monto calculado');
  }

  private async ejecutar(obs: any, ok: string): Promise<void> {
    this.saving = true;
    try {
      const res = await firstValueFrom(obs);
      this.snackBar.open(ok, 'Cerrar', { duration: 2500 });
      this.ref.close(res || true);
    } catch (e: any) {
      console.error(e);
      this.snackBar.open('Error: ' + (e?.message || ''), 'Cerrar', { duration: 5000 });
    } finally {
      this.saving = false;
    }
  }
}
