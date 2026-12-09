import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatDialog, MatDialogRef, MatDialogModule } from '@angular/material/dialog';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { firstValueFrom } from 'rxjs';
import { RepositoryService } from 'src/app/database/repository.service';
import { ConfirmationDialogComponent } from 'src/app/shared/components/confirmation-dialog/confirmation-dialog.component';

@Component({
  selector: 'app-generar-liquidacion-dialog',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    MatDialogModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatSnackBarModule,
    MatCheckboxModule,
  ],
  template: `
    <h2 mat-dialog-title>Generar liquidacion (BORRADOR)</h2>
    <mat-dialog-content>
      <p class="info">Crea o regenera la liquidacion del periodo. Items manuales se preservan.</p>
      <form [formGroup]="form" class="form">
        <mat-form-field appearance="outline">
          <mat-label>Funcionario</mat-label>
          <mat-select formControlName="funcionarioId">
            <mat-option *ngFor="let f of funcionarios" [value]="f.id">
              {{ f.persona?.nombre }} {{ f.persona?.apellido || '' }}
            </mat-option>
          </mat-select>
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Mes de pago (AAAA-MM)</mat-label>
          <input matInput formControlName="periodo" placeholder="2026-12" />
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Mes trabajado (AAAA-MM)</mat-label>
          <input matInput formControlName="periodoTrabajado" placeholder="2026-11" />
          <mat-hint>Horas extra, bonos y multas de este mes</mat-hint>
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Moneda pago</mat-label>
          <mat-select formControlName="monedaPagoId">
            <mat-option [value]="null">-- Usar moneda salario --</mat-option>
            <mat-option *ngFor="let m of monedas" [value]="m.id">{{ m.denominacion }}</mat-option>
          </mat-select>
        </mat-form-field>
        <mat-checkbox formControlName="incluirAguinaldo" class="full">
          Incluir aguinaldo aprobado (si no, se paga aparte desde Aguinaldos)
        </mat-checkbox>
      </form>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button (click)="cancel()" [disabled]="saving">Cancelar</button>
      <button mat-flat-button color="primary" (click)="submit()" [disabled]="form.invalid || saving">
        Generar
      </button>
    </mat-dialog-actions>
  `,
  styles: [`
    .info { opacity: 0.8; }
    .form { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 12px; min-width: 600px; margin-top: 12px; }
    .full { grid-column: 1 / -1; }
  `],
})
export class GenerarLiquidacionDialogComponent implements OnInit {
  saving = false;
  form: FormGroup;
  funcionarios: any[] = [];
  monedas: any[] = [];

  constructor(
    private dialogRef: MatDialogRef<GenerarLiquidacionDialogComponent>,
    private fb: FormBuilder,
    private repositoryService: RepositoryService,
    private snackBar: MatSnackBar,
    private dialog: MatDialog,
  ) {
    const now = new Date();
    const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const periodo = ym(now);
    // Por defecto se paga el mes anterior (el que se trabajó).
    const periodoTrabajado = ym(new Date(now.getFullYear(), now.getMonth() - 1, 1));
    this.form = this.fb.group({
      funcionarioId: [null, Validators.required],
      periodo: [periodo, [Validators.required, Validators.pattern(/^\d{4}-(0[1-9]|1[0-2])$/)]],
      periodoTrabajado: [periodoTrabajado, [Validators.required, Validators.pattern(/^\d{4}-(0[1-9]|1[0-2])$/)]],
      incluirAguinaldo: [false],
      monedaPagoId: [null],
    });
  }

  async ngOnInit(): Promise<void> {
    try {
      const [funcs, monedas] = await Promise.all([
        firstValueFrom(this.repositoryService.getFuncionarios({ soloActivos: true })),
        firstValueFrom(this.repositoryService.getMonedas()),
      ]);
      this.funcionarios = funcs || [];
      this.monedas = monedas || [];
    } catch (e) {
      console.error(e);
    }
  }

  cancel(): void { this.dialogRef.close(); }

  async submit(): Promise<void> {
    if (this.form.invalid) return;
    this.saving = true;
    try {
      let liq: any;
      try {
        liq = await firstValueFrom(this.repositoryService.generarLiquidacionBorrador(this.form.value));
      } catch (e: any) {
        const msg = String(e?.message || '');
        const i = msg.indexOf('CONFIRMAR_MES_LEGADO:');
        if (i < 0) throw e;
        // Liquidación vieja (sin mes trabajado) que puede ser ya el sueldo de ese mes.
        const ref = this.dialog.open(ConfirmationDialogComponent, {
          data: {
            title: 'Revisar antes de generar',
            message: msg.slice(i + 'CONFIRMAR_MES_LEGADO:'.length).trim(),
            confirmText: 'Generar igual',
            cancelText: 'Cancelar',
          },
        });
        if (!(await firstValueFrom(ref.afterClosed()))) return;
        liq = await firstValueFrom(this.repositoryService.generarLiquidacionBorrador({ ...this.form.value, confirmarMesLegado: true }));
      }
      const adv: string[] = (liq as any)?.advertencias || [];
      this.snackBar.open(adv.length ? 'BORRADOR generado. ' + adv.join(' ') : 'Liquidacion BORRADOR generada', 'Cerrar', { duration: adv.length ? 15000 : 3000 });
      this.dialogRef.close({ saved: true, liquidacion: liq });
    } catch (e: any) {
      console.error(e);
      this.snackBar.open('Error: ' + (e?.message || ''), 'Cerrar', { duration: 4500 });
    } finally {
      this.saving = false;
    }
  }
}
