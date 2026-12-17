import { Component, Input, OnChanges } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { RedConveniosService, RedEmpresaParRow, RedVinculoRow } from './red-convenios.service';
import { RED_ESTILOS } from './red-estilos';

/**
 * Red de convenios, G3 (#381): funcionarios de las empresas par que pueden comprar a crédito. Llegan de la otra
 * empresa; acá se vinculan a un cliente, se aprueban con un límite y se marca si autorizaron el descuento.
 */
@Component({
  selector: 'app-red-funcionarios',
  standalone: true,
  imports: [
    CommonModule, FormsModule, MatButtonModule, MatIconModule, MatFormFieldModule, MatInputModule, MatSelectModule,
    MatTooltipModule, MatSlideToggleModule, MatSnackBarModule,
  ],
  template: `
  <h3>Funcionarios
    <mat-form-field appearance="outline" class="filtro">
      <mat-label>Empresa</mat-label>
      <mat-select [(ngModel)]="empresaId" (selectionChange)="cargar()">
        <mat-option [value]="null">Todas</mat-option>
        <mat-option *ngFor="let e of empresas" [value]="e.id">{{ e.nombre }}</mat-option>
      </mat-select>
    </mat-form-field>
    <mat-form-field appearance="outline" class="filtro">
      <mat-label>Estado</mat-label>
      <mat-select [(ngModel)]="estado" (selectionChange)="cargar()">
        <mat-option value="">Todos</mat-option>
        <mat-option *ngFor="let s of estados" [value]="s">{{ s }}</mat-option>
      </mat-select>
    </mat-form-field>
  </h3>
  <div class="error" *ngIf="error">{{ error }}</div>
  <div class="fila">
    <mat-form-field appearance="outline"><mat-label>Límite de crédito (para aprobar)</mat-label>
      <input matInput type="number" min="0" [(ngModel)]="limite"></mat-form-field>
    <mat-form-field appearance="outline"><mat-label>N.º de cliente (para vincular)</mat-label>
      <input matInput type="number" [(ngModel)]="clienteId"></mat-form-field>
    <mat-form-field appearance="outline" class="ancho"><mat-label>Motivo (para mandar a revisar)</mat-label>
      <input matInput [(ngModel)]="motivo" maxlength="300"></mat-form-field>
  </div>
  <table class="tabla">
    <tr><th>Funcionario</th><th>Documento</th><th>Empresa</th><th>Cliente</th><th>Estado</th><th>Ingreso / egreso</th><th>Autorizó descuento</th><th></th></tr>
    <tr *ngFor="let v of vinculos">
      <td>{{ v.nombre || '—' }}<div class="err" *ngIf="v.motivoRevision">{{ v.motivoRevision }}</div></td>
      <td>{{ v.tipoDoc }} {{ v.documentoCanonico }}</td>
      <td>{{ nombre(v.empresaParId) }}</td>
      <td>{{ v.clienteId || 'sin cliente' }}</td>
      <td><span class="chip" [class.ok]="v.estado === 'VINCULADO'" [class.mal]="v.estado === 'REVISAR' || v.estado === 'BAJA'">{{ v.estado }}</span></td>
      <td>{{ v.fechaIngreso || '—' }} / {{ v.fechaEgreso || '—' }}</td>
      <td><mat-slide-toggle [checked]="v.autorizacionDescuento" [disabled]="v.estado === 'BAJA'" (change)="autorizacion(v, $event.checked)"></mat-slide-toggle>
        <div *ngIf="v.fechaAutorizacion" class="vacio">{{ v.fechaAutorizacion }}</div></td>
      <td class="acciones">
        <button mat-icon-button *ngIf="v.estado !== 'BAJA'" matTooltip="Vincular al n.º de cliente de arriba" (click)="accion('vincular', v)"><mat-icon>link</mat-icon></button>
        <button mat-icon-button *ngIf="v.estado !== 'BAJA' && v.clienteId" matTooltip="Aprobar con el límite de arriba" (click)="accion('aprobar', v)"><mat-icon>check_circle</mat-icon></button>
        <button mat-icon-button *ngIf="v.estado !== 'BAJA' && v.estado !== 'REVISAR'" matTooltip="Mandar a revisar (con motivo)" (click)="accion('revisar', v)"><mat-icon>flag</mat-icon></button>
      </td>
    </tr>
    <tr *ngIf="!vinculos.length"><td colspan="8" class="vacio">Sin funcionarios</td></tr>
  </table>`,
  styles: [RED_ESTILOS],
})
export class RedFuncionariosComponent implements OnChanges {
  @Input() empresas: RedEmpresaParRow[] = [];
  readonly estados = ['VINCULADO', 'PENDIENTE_APROBAR', 'REVISAR', 'BAJA'];
  empresaId: number | null = null;
  estado = '';
  vinculos: RedVinculoRow[] = [];
  limite: number | null = null;
  clienteId: number | null = null;
  motivo = '';
  error = '';
  private iniciado = false;

  constructor(private red: RedConveniosService, private snack: MatSnackBar) {}

  ngOnChanges(): void {
    if (!this.iniciado) { this.iniciado = true; this.cargar(); }
  }

  nombre(id: number) { return this.empresas.find((e) => e.id === id)?.nombre ?? String(id); }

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
    await this.hacer(async () => { this.vinculos = await this.red.vinculos(this.empresaId, this.estado); });
  }

  async accion(que: 'aprobar' | 'revisar' | 'vincular', v: RedVinculoRow) {
    const m = this.motivo.trim();
    if (que === 'revisar' && !m) { this.error = 'Escribí el motivo arriba de la tabla'; return; }
    if (que === 'aprobar' && !(Number(this.limite) >= 0 && this.limite !== null)) { this.error = 'Escribí el límite de crédito'; return; }
    if (que === 'vincular' && !Number(this.clienteId)) { this.error = 'Escribí el número de cliente'; return; }
    const ops = {
      aprobar: () => this.red.aprobarVinculo(v.id, Number(this.limite)),
      revisar: () => this.red.revisarVinculo(v.id, m),
      vincular: () => this.red.vincularCliente(v.id, Number(this.clienteId)),
    };
    const textos = { aprobar: 'Funcionario aprobado', revisar: 'Mandado a revisar', vincular: 'Vinculado al cliente' };
    if (await this.hacer(ops[que], textos[que])) { this.motivo = ''; await this.cargar(); }
  }

  async autorizacion(v: RedVinculoRow, autorizado: boolean) {
    await this.hacer(() => this.red.autorizacionDescuento(v.id, autorizado), autorizado ? 'Descuento autorizado' : 'Autorización quitada');
    await this.cargar();
  }
}
