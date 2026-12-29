import { Component, Inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatButtonModule } from '@angular/material/button';
import { MatSelectModule } from '@angular/material/select';
import { MatIconModule } from '@angular/material/icon';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatNativeDateModule } from '@angular/material/core';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { firstValueFrom } from 'rxjs';

import { RepositoryService } from 'src/app/database/repository.service';
import { esCajaCerrada, mensajeDeErrorCaja } from 'src/app/shared/utils/caja-error.util';
import { ConfirmationDialogComponent } from 'src/app/shared/components/confirmation-dialog/confirmation-dialog.component';
import { ImprimirPagareDialogComponent } from './imprimir-pagare-dialog.component';

export interface CobrarCreditoDialogData {
  ventaId: number;
  clienteId: number;
  clienteNombre: string;
  saldoActual: number;
  limiteCredito: number;
  monto: number;
  monedaId: number;
  monedaSimbolo?: string;
}

@Component({
  selector: 'app-cobrar-credito-dialog',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatButtonModule,
    MatSelectModule,
    MatIconModule,
    MatDatepickerModule,
    MatNativeDateModule,
    MatProgressSpinnerModule,
    MatSnackBarModule,
  ],
  templateUrl: './cobrar-credito-dialog.component.html',
  styleUrls: ['./cobrar-credito-dialog.component.scss'],
})
export class CobrarCreditoDialogComponent implements OnInit {
  form!: FormGroup;
  saving = false;

  saldoProyectado = 0;
  excedeLimite = false;
  saldoClass: 'ok' | 'warn' | 'over' = 'ok';

  // Decisión de impresión del pagaré (se pregunta una sola vez, por defecto No).
  private imprimirPagare = false;
  private imprimirPagarePreguntado = false;

  // Vista previa de cuotas (pre-computado, no funciones en template)
  cuotasPreview: { numero: number; monto: number; vencimiento: Date }[] = [];

  frecuenciaOptions = [
    { value: 30, label: 'Mensual' },
    { value: 15, label: 'Quincenal' },
    { value: 7, label: 'Semanal' },
  ];

  constructor(
    private fb: FormBuilder,
    private repositoryService: RepositoryService,
    private dialogRef: MatDialogRef<CobrarCreditoDialogComponent>,
    private dialog: MatDialog,
    private snackBar: MatSnackBar,
    @Inject(MAT_DIALOG_DATA) public data: CobrarCreditoDialogData,
  ) {}

  ngOnInit(): void {
    this.form = this.fb.group({
      cantidadCuotas: [1, [Validators.required, Validators.min(1), Validators.max(60)]],
      frecuenciaDias: [30, Validators.required],
      fechaInicio: [new Date(), Validators.required],
      descripcion: [''],
    });
    this.recomputeSaldoProyectado();
    this.recomputeCuotas();
    this.cargarLiberadoLiquidacion();
    this.form.valueChanges.subscribe(() => this.recomputeCuotas());
  }

  /** Lo que ya descuenta una liquidación aprobada no ocupa crédito (decisión 16/12/2026). */
  liberadoLiquidacion = 0;

  private async cargarLiberadoLiquidacion(): Promise<void> {
    try {
      const r: any = await firstValueFrom(this.repositoryService.getSaldoCliente(this.data.clienteId));
      this.liberadoLiquidacion = Math.max(0, Number(r?.liberadoLiquidacion) || 0);
      this.recomputeSaldoProyectado();
    } catch {
      /* sin el dato, el control queda como antes; el servidor valida igual */
    }
  }

  private recomputeSaldoProyectado(): void {
    const saldoOcupa = Math.max(0, (this.data.saldoActual || 0) - this.liberadoLiquidacion);
    this.saldoProyectado = saldoOcupa + (this.data.monto || 0);
    const limite = this.data.limiteCredito || 0;
    // El límite se respeta: sin límite no hay crédito, y pasarse no se puede aprobar.
    this.sinLimite = limite <= 0;
    if (limite <= 0) {
      this.excedeLimite = false;
      this.saldoClass = 'over';
    } else if (this.saldoProyectado > limite) {
      this.excedeLimite = true;
      this.saldoClass = 'over';
    } else if (this.saldoProyectado / limite >= 0.8) {
      this.excedeLimite = false;
      this.saldoClass = 'warn';
    } else {
      this.excedeLimite = false;
      this.saldoClass = 'ok';
    }
  }

  private recomputeCuotas(): void {
    const cantidad = Math.max(1, Number(this.form.get('cantidadCuotas')?.value) || 1);
    const frecuencia = Number(this.form.get('frecuenciaDias')?.value) || 30;
    const inicio = this.form.get('fechaInicio')?.value || new Date();
    const monto = this.data.monto || 0;
    const montoCuota = +(monto / cantidad).toFixed(2);
    const arr: { numero: number; monto: number; vencimiento: Date }[] = [];
    for (let i = 0; i < cantidad; i++) {
      const venc = new Date(inicio);
      if (frecuencia === 30) {
        venc.setMonth(venc.getMonth() + i);
      } else {
        venc.setDate(venc.getDate() + frecuencia * i);
      }
      const m = i === cantidad - 1
        ? +(monto - montoCuota * (cantidad - 1)).toFixed(2)
        : montoCuota;
      arr.push({ numero: i + 1, monto: m, vencimiento: venc });
    }
    this.cuotasPreview = arr;
  }

  cancel(): void {
    this.dialogRef.close();
  }

  /** El cliente no tiene límite cargado: no se puede vender a crédito. */
  sinLimite = false;

  async submit(forzar = false): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    if (this.sinLimite || this.excedeLimite) return;
    // Preguntar una sola vez si se imprime el pagaré (por defecto No). En el
    // re-submit con `forzar` no se vuelve a preguntar.
    if (!this.imprimirPagarePreguntado) {
      const resp = await firstValueFrom(
        this.dialog.open(ImprimirPagareDialogComponent, { width: '360px' }).afterClosed()
      );
      this.imprimirPagare = resp === true;
      this.imprimirPagarePreguntado = true;
    }
    this.saving = true;
    const v = this.form.value;
    const payload: any = {
      ventaId: this.data.ventaId,
      clienteId: this.data.clienteId,
      montoTotal: this.data.monto,
      monedaId: this.data.monedaId,
      cantidadCuotas: Number(v.cantidadCuotas),
      frecuenciaDias: Number(v.frecuenciaDias),
      fechaInicio: this.toIsoDate(v.fechaInicio),
      descripcion: v.descripcion?.trim() || null,
      imprimirPagare: this.imprimirPagare,
      forzar,
      // Cerrar la venta a crédito la concluye, así que pasa por el mismo gate de
      // terminal ajena que el botón FINALIZAR.
      __validarDispositivoCaja: true,
    };
    try {
      const res: any = await firstValueFrom(this.repositoryService.cobrarVentaCredito(payload));
      if (res?.requiereConfirmacion) {
        this.saving = false;
        const confirmRef = this.dialog.open(ConfirmationDialogComponent, {
          width: '440px',
          data: {
            title: 'Excede el límite de crédito',
            message: `${res.message}. ¿Aprobar la venta a crédito de todas formas?`,
            confirmText: 'Aprobar',
            cancelText: 'Cancelar',
          },
        });
        confirmRef.afterClosed().subscribe((ok) => {
          if (ok) this.submit(true);
        });
        return;
      }
      if (res?.avisoRed) {
        // Red de convenios sin conexión o con envíos en error: la venta vale y queda en la bandeja. Aviso fijo hasta cerrarlo.
        this.snackBar.open(`Venta a crédito registrada. ${res.avisoRed}`, 'Entendido', { panelClass: ['error-snackbar'] });
      } else {
        this.snackBar.open('Venta a crédito registrada', 'Cerrar', { duration: 2500 });
      }
      // El backend imprime el ticket de venta según config y el pagaré solo si
      // el usuario lo pidió (imprimirPagare) — cobrar-venta-credito.
      this.dialogRef.close({ success: true, ventaId: res?.ventaId, cpcId: res?.cpcId });
    } catch (e: any) {
      console.error('Error cobrarVentaCredito:', e);
      const raw = String(e?.message || '');
      // `cobrar-venta-credito` pasa por el guard de caja: el rechazo se traduce
      // con el util (el código viaja dentro del `message`, y en modo cliente el
      // texto crudo sería el JSON del 500) y se cierra el diálogo avisando al
      // padre, que lo propaga al PdV para que revalide su caja.
      if (esCajaCerrada(e)) {
        this.snackBar.open(mensajeDeErrorCaja(e, 'Error al registrar la venta a crédito'), 'CERRAR', { duration: 9000 });
        this.dialogRef.close({ success: false, cajaCerrada: true });
        return;
      }
      const msg = raw.includes('FINALIZACION_NO_PERMITIDA_EN_ESTE_DISPOSITIVO')
        ? 'La venta solo se finaliza en la terminal donde se abrió la caja'
        : raw.includes('Error invoking remote method')
          ? 'Error al registrar la venta a crédito'
          : raw || 'Error al registrar la venta a crédito';
      this.snackBar.open(msg, 'Cerrar', { duration: 4000 });
    } finally {
      this.saving = false;
    }
  }

  private toIsoDate(d: any): string {
    const date = d instanceof Date ? d : new Date(d);
    return date.toISOString().split('T')[0];
  }
}
