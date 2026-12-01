import { Component, Inject } from '@angular/core';
import { CommonModule, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { firstValueFrom } from 'rxjs';
import { RepositoryService } from '../../../database/repository.service';
import { ConfirmationDialogComponent } from '../confirmation-dialog/confirmation-dialog.component';

export interface RegistrarComprobantePosData {
  token: string;
  monto: number;
  maquinaNombre: string;
}

/** Códigos con los que el servidor pide forzar (boleta repetida o venta ya cobrada). */
const PIDEN_FORZAR = new Set(['POS_REFERENCIA_USADA', 'POS_VENTA_YA_COBRADA']);

/**
 * El POS cobró pero no se lo confirmó al sistema: un supervisor lo registra con los datos del ticket
 * impreso. Queda aprobado A REVISAR. Devuelve el intento actualizado, o null si se canceló.
 */
@Component({
  selector: 'app-registrar-comprobante-pos-dialog',
  standalone: true,
  imports: [CommonModule, FormsModule, MatDialogModule, MatButtonModule, MatIconModule, MatFormFieldModule, MatInputModule, MatCheckboxModule],
  templateUrl: './registrar-comprobante-pos-dialog.component.html',
  styleUrls: ['./registrar-comprobante-pos-dialog.component.scss'],
})
export class RegistrarComprobantePosDialogComponent {
  codigoAutorizacion = '';
  numeroReferencia = '';
  ultimos4 = '';
  montoTicket: number | null = null;
  observacion = '';
  forzar = false;
  /** El servidor frenó por boleta repetida o venta ya cobrada: recién ahí se ofrece forzar. */
  ofrecerForzar = false;
  valido = false;
  ocupado = false;
  error = '';

  /** El monto escrito no es el del cobro (se avisa antes de mandarlo). */
  montoDistinto = false;
  private readonly decimal = new DecimalPipe('es-PY');

  constructor(
    @Inject(MAT_DIALOG_DATA) public data: RegistrarComprobantePosData,
    private ref: MatDialogRef<RegistrarComprobantePosDialogComponent>,
    private repo: RepositoryService,
    private dialog: MatDialog,
  ) {}

  onCambio(): void {
    this.montoDistinto = this.montoTicket != null && String(this.montoTicket) !== '' && Number(this.montoTicket) !== this.data.monto;
    this.valido = /^[A-Za-z0-9]{4,12}$/.test(this.codigoAutorizacion.trim())
      && /^[A-Za-z0-9]{1,30}$/.test(this.numeroReferencia.trim())
      && /^\d{4}$/.test(this.ultimos4.trim())
      && Number(this.montoTicket) === this.data.monto
      && this.observacion.trim().length >= 5
      && (!this.ofrecerForzar || this.forzar);
  }

  async registrar(): Promise<void> {
    if (!this.valido || this.ocupado) return;
    const seguro = await firstValueFrom(this.dialog.open(ConfirmationDialogComponent, {
      width: '460px',
      data: {
        title: 'Registrar cobro del comprobante',
        message: `Sólo si el ticket impreso dice APROBADO y es de ESTA venta (₲ ${this.decimal.transform(this.data.monto, '1.0-2')}). `
          + 'El cobro queda registrado como aprobado y marcado A REVISAR.',
        confirmText: 'Registrar', cancelText: 'Volver',
      },
    }).afterClosed());
    if (!seguro) return;
    this.ocupado = true;
    this.error = '';
    try {
      const r = await firstValueFrom(this.repo.posCobroRegistrarComprobante({
        token: this.data.token,
        codigoAutorizacion: this.codigoAutorizacion.trim(),
        numeroReferencia: this.numeroReferencia.trim(),
        ultimos4: this.ultimos4.trim(),
        montoTicket: Number(this.montoTicket),
        observacion: this.observacion.trim(),
        forzar: this.ofrecerForzar && this.forzar,
      }));
      if (r?.ok) { this.ref.close(r.intento); return; }
      if (PIDEN_FORZAR.has(r?.codigo)) {
        this.ofrecerForzar = true;
        this.forzar = false;
        this.onCambio();
      }
      this.error = r?.codigo === 'FORBIDDEN' ? 'Lo tiene que registrar un supervisor (permiso «Resolver cobros con POS»)' : (r?.mensaje || 'No se pudo registrar');
    } finally {
      this.ocupado = false;
    }
  }

  cancelar(): void {
    this.ref.close(null);
  }
}
