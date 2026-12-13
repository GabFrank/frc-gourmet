import { Component, Inject, OnInit, Optional } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatDialogModule, MatDialogRef, MAT_DIALOG_DATA } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatChipsModule } from '@angular/material/chips';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { firstValueFrom } from 'rxjs';

import { RepositoryService } from 'src/app/database/repository.service';
import { CurrencyInputDirective } from 'src/app/shared/directives/currency-input.directive';

interface Jornalero { id: number; nombre: string; valorJornal: number | null; }

/**
 * Pago de jornal desde el cajón del PdV (docs/planes/PLAN-pago-jornal-pdv.md).
 *
 * - Jornalero: funcionario cargado como jornalero; un gasto (y una asistencia)
 *   por turno, monto precargado con su jornal. Si el cajero cambia el monto,
 *   tiene que poner el motivo.
 * - Entregador: alguien no registrado, con el nombre en la descripción.
 *
 * ⚠️ Igual que el resto de los utilitarios del PdV, nunca manda `ajuste`.
 */
@Component({
  selector: 'app-pago-jornal-dialog',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatButtonModule,
    MatButtonToggleModule,
    MatChipsModule,
    MatAutocompleteModule,
    MatProgressSpinnerModule,
    MatSnackBarModule,
    CurrencyInputDirective,
  ],
  templateUrl: './pago-jornal-dialog.component.html',
  styleUrls: ['./pago-jornal-dialog.component.scss'],
})
export class PagoJornalDialogComponent implements OnInit {
  cajaId = 0;
  cajaNombre = '';
  cargando = true;
  saving = false;

  tipo: 'JORNAL' | 'ENTREGADOR' = 'JORNAL';

  jornaleros: Jornalero[] = [];
  turnos: { id: number; nombre: string }[] = [];
  entregadoresUsados: string[] = [];

  // Jornalero
  filtro = '';
  jornalero: Jornalero | null = null;
  turnoIds: number[] = [];
  monto: number | null = null;
  montoMotivo = '';
  extraMonto: number | null = null;
  extraMotivo = '';
  /** Mensaje del backend cuando ese turno ya se pagó hoy: pide confirmar. */
  avisoDuplicado = '';

  // Entregador
  entregadorNombre = '';
  entregadorMonto: number | null = null;
  observacion = '';

  monedaId: number | null = null;
  formaPagoId: number | null = null;

  constructor(
    private repositoryService: RepositoryService,
    private snackBar: MatSnackBar,
    @Optional() public dialogRef: MatDialogRef<PagoJornalDialogComponent>,
    @Optional() @Inject(MAT_DIALOG_DATA) public data: any,
  ) {}

  async ngOnInit(): Promise<void> {
    this.cajaId = this.data?.cajaId || 0;
    this.cajaNombre = this.data?.cajaNombre || '';
    try {
      const [info, monedas, formasPago] = await Promise.all([
        firstValueFrom(this.repositoryService.getJornalerosPdv()),
        firstValueFrom(this.repositoryService.getMonedas()),
        firstValueFrom(this.repositoryService.getFormasPago()),
      ]);
      this.jornaleros = info?.jornaleros || [];
      this.turnos = info?.turnos || [];
      this.entregadoresUsados = info?.entregadores || [];
      const m = (monedas || []).find((x: any) => x.principal) || (monedas || [])[0];
      this.monedaId = m?.id ?? null;
      const fps = (formasPago || []).filter((f: any) => f.activo !== false);
      const fp = fps.find((f: any) => (f.nombre || '').toUpperCase().includes('EFECTIVO')) || fps.find((f: any) => f.principal) || fps[0];
      this.formaPagoId = fp?.id ?? null;
    } catch (e: any) {
      this.snackBar.open(e?.message || 'Error al cargar los jornaleros', 'Cerrar', { duration: 4000 });
    } finally {
      this.cargando = false;
    }
  }

  get jornalerosFiltrados(): Jornalero[] {
    const f = this.filtro.trim().toUpperCase();
    return f ? this.jornaleros.filter((j) => j.nombre.includes(f)) : this.jornaleros;
  }

  get entregadoresFiltrados(): string[] {
    const f = this.entregadorNombre.trim().toUpperCase();
    return f ? this.entregadoresUsados.filter((n) => n.includes(f)) : this.entregadoresUsados;
  }

  elegirJornalero(j: Jornalero): void {
    this.jornalero = j;
    this.monto = j.valorJornal;
    this.montoMotivo = '';
    this.avisoDuplicado = '';
  }

  toggleTurno(id: number): void {
    this.avisoDuplicado = '';
    this.turnoIds = this.turnoIds.includes(id) ? this.turnoIds.filter((t) => t !== id) : [...this.turnoIds, id];
  }

  /** El monto se apartó del jornal cargado (o no hay jornal): pide motivo. */
  get montoDistinto(): boolean {
    if (!this.jornalero) return false;
    const vj = this.jornalero.valorJornal;
    return vj == null || Number(this.monto) !== Number(vj);
  }

  get totalJornal(): number {
    return (Number(this.monto) || 0) * this.turnoIds.length + (Number(this.extraMonto) || 0);
  }

  get puedePagar(): boolean {
    if (this.saving || !this.cajaId) return false;
    if (this.tipo === 'ENTREGADOR') {
      return !!this.entregadorNombre.trim() && Number(this.entregadorMonto) > 0;
    }
    if (!this.jornalero || !this.turnoIds.length || !(Number(this.monto) > 0)) return false;
    if (this.montoDistinto && !this.montoMotivo.trim()) return false;
    if (Number(this.extraMonto) > 0 && !this.extraMotivo.trim()) return false;
    return true;
  }

  async pagar(confirmarDuplicado = false): Promise<void> {
    if (!this.puedePagar) return;
    this.saving = true;
    try {
      const base = { cajaId: this.cajaId, monedaId: this.monedaId, formaPagoId: this.formaPagoId };
      const payload = this.tipo === 'ENTREGADOR'
        ? { ...base, tipo: 'ENTREGADOR', beneficiarioNombre: this.entregadorNombre, monto: Number(this.entregadorMonto), observacion: this.observacion }
        : {
            ...base,
            tipo: 'JORNAL',
            funcionarioId: this.jornalero!.id,
            turnoIds: this.turnoIds,
            monto: Number(this.monto),
            montoMotivo: this.montoDistinto ? this.montoMotivo : undefined,
            extra: Number(this.extraMonto) > 0 ? { monto: Number(this.extraMonto), motivo: this.extraMotivo } : null,
            confirmarDuplicado,
          };
      await firstValueFrom(this.repositoryService.createPagoJornal(payload));
      this.snackBar.open(this.tipo === 'ENTREGADOR' ? 'Pago al entregador registrado' : 'Jornal pagado', 'Cerrar', { duration: 2500 });
      this.dialogRef?.close({ success: true });
    } catch (e: any) {
      const msg = String(e?.message || '');
      const m = msg.match(/JORNAL_DUPLICADO:\s*(.*)$/);
      if (m) {
        this.avisoDuplicado = m[1];
      } else {
        const limpio = msg.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '');
        this.snackBar.open(limpio || 'Error al registrar el pago', 'Cerrar', { duration: 4500 });
      }
    } finally {
      this.saving = false;
    }
  }

  cancelar(): void {
    this.dialogRef?.close();
  }
}
