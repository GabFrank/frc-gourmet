import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatTableModule } from '@angular/material/table';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatIconModule } from '@angular/material/icon';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { firstValueFrom } from 'rxjs';
import { RepositoryService } from 'src/app/database/repository.service';

/**
 * RRHH › Jornales (docs/planes/PLAN-pago-jornal-pdv.md): lo pagado desde el PdV
 * con «Pago de jornal», por persona, semana y mes; alerta de habitualidad y
 * cuánto personal sigue saliendo por «Gastos» común (transición).
 */
@Component({
  selector: 'app-reporte-jornales',
  standalone: true,
  imports: [
    CommonModule, FormsModule, MatTableModule, MatButtonModule, MatButtonToggleModule, MatIconModule,
    MatFormFieldModule, MatInputModule, MatProgressSpinnerModule, MatSnackBarModule,
  ],
  template: `
  <div class="rj">
    <div class="rj-filtros">
      <mat-form-field appearance="outline"><mat-label>Desde</mat-label><input matInput type="date" [(ngModel)]="desde" /></mat-form-field>
      <mat-form-field appearance="outline"><mat-label>Hasta</mat-label><input matInput type="date" [(ngModel)]="hasta" /></mat-form-field>
      <mat-form-field appearance="outline" class="rj-umbral"><mat-label>Alerta desde (días en 30)</mat-label><input matInput type="number" min="1" [(ngModel)]="umbral" /></mat-form-field>
      <button mat-raised-button color="primary" (click)="cargar()" [disabled]="cargando">ACTUALIZAR</button>
      <button mat-stroked-button (click)="exportar()" [disabled]="!datos">EXPORTAR CSV</button>
    </div>

    <div *ngIf="cargando" class="rj-cargando"><mat-spinner diameter="32"></mat-spinner></div>

    <ng-container *ngIf="datos && !cargando">
      <div class="rj-aviso" *ngIf="datos.personalSinVincular?.cantidad">
        <mat-icon>info</mat-icon>
        En el período, {{ datos.personalSinVincular.cantidad }} pagos de PERSONAL
        (Gs {{ datos.personalSinVincular.total | number:'1.0-0' }}) salieron por «Gastos» común, sin la persona.
      </div>

      <h3>Por persona</h3>
      <table mat-table [dataSource]="datos.porPersona" class="rj-tabla">
        <ng-container matColumnDef="nombre"><th mat-header-cell *matHeaderCellDef>Jornalero</th><td mat-cell *matCellDef="let r">{{ r.nombre }}</td></ng-container>
        <ng-container matColumnDef="dias"><th mat-header-cell *matHeaderCellDef>Días</th><td mat-cell *matCellDef="let r">{{ r.dias }}</td></ng-container>
        <ng-container matColumnDef="turnos"><th mat-header-cell *matHeaderCellDef>Turnos</th><td mat-cell *matCellDef="let r">{{ r.turnos }}</td></ng-container>
        <ng-container matColumnDef="extras"><th mat-header-cell *matHeaderCellDef>Extras</th><td mat-cell *matCellDef="let r">{{ r.extras | number:'1.0-0' }}</td></ng-container>
        <ng-container matColumnDef="total"><th mat-header-cell *matHeaderCellDef>Total Gs</th><td mat-cell *matCellDef="let r"><b>{{ r.total | number:'1.0-0' }}</b></td></ng-container>
        <ng-container matColumnDef="montosDistintos"><th mat-header-cell *matHeaderCellDef>Monto cambiado</th><td mat-cell *matCellDef="let r">{{ r.montosDistintos || '' }}</td></ng-container>
        <ng-container matColumnDef="alerta"><th mat-header-cell *matHeaderCellDef>Últimos 30 días</th>
          <td mat-cell *matCellDef="let r"><span [class.rj-alerta]="r.alertaHabitualidad">{{ r.diasUltimos30 }} días{{ r.alertaHabitualidad ? ' · HABITUAL' : '' }}</span></td></ng-container>
        <tr mat-header-row *matHeaderRowDef="colsPersona"></tr>
        <tr mat-row *matRowDef="let row; columns: colsPersona"></tr>
      </table>
      <p class="rj-vacio" *ngIf="!datos.porPersona.length">Sin pagos de jornal en el período.</p>

      <div class="rj-periodo">
        <h3>Por {{ vista === 'semana' ? 'semana' : 'mes' }}</h3>
        <mat-button-toggle-group [(ngModel)]="vista">
          <mat-button-toggle value="semana">SEMANA</mat-button-toggle>
          <mat-button-toggle value="mes">MES</mat-button-toggle>
        </mat-button-toggle-group>
      </div>
      <table mat-table [dataSource]="vista === 'semana' ? datos.porSemana : datos.porMes" class="rj-tabla">
        <ng-container matColumnDef="periodo"><th mat-header-cell *matHeaderCellDef>{{ vista === 'semana' ? 'Semana del' : 'Mes' }}</th><td mat-cell *matCellDef="let r">{{ r.periodo }}</td></ng-container>
        <ng-container matColumnDef="nombre"><th mat-header-cell *matHeaderCellDef>Jornalero</th><td mat-cell *matCellDef="let r">{{ r.nombre }}</td></ng-container>
        <ng-container matColumnDef="dias"><th mat-header-cell *matHeaderCellDef>Días</th><td mat-cell *matCellDef="let r">{{ r.dias }}</td></ng-container>
        <ng-container matColumnDef="total"><th mat-header-cell *matHeaderCellDef>Total Gs</th><td mat-cell *matCellDef="let r">{{ r.total | number:'1.0-0' }}</td></ng-container>
        <tr mat-header-row *matHeaderRowDef="colsPeriodo"></tr>
        <tr mat-row *matRowDef="let row; columns: colsPeriodo"></tr>
      </table>

      <h3>Entregadores (no registrados)</h3>
      <table mat-table [dataSource]="datos.entregadores" class="rj-tabla">
        <ng-container matColumnDef="nombre"><th mat-header-cell *matHeaderCellDef>Nombre</th><td mat-cell *matCellDef="let r">{{ r.nombre }}</td></ng-container>
        <ng-container matColumnDef="pagos"><th mat-header-cell *matHeaderCellDef>Pagos</th><td mat-cell *matCellDef="let r">{{ r.pagos }}</td></ng-container>
        <ng-container matColumnDef="dias"><th mat-header-cell *matHeaderCellDef>Días</th><td mat-cell *matCellDef="let r">{{ r.dias }}</td></ng-container>
        <ng-container matColumnDef="total"><th mat-header-cell *matHeaderCellDef>Total Gs</th><td mat-cell *matCellDef="let r">{{ r.total | number:'1.0-0' }}</td></ng-container>
        <tr mat-header-row *matHeaderRowDef="colsEntregador"></tr>
        <tr mat-row *matRowDef="let row; columns: colsEntregador"></tr>
      </table>
      <p class="rj-vacio" *ngIf="!datos.entregadores.length">Sin pagos a entregadores en el período.</p>
    </ng-container>
  </div>`,
  styles: [`
    .rj { padding: 16px; }
    .rj-filtros { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
    .rj-umbral { width: 190px; }
    .rj-cargando { display: flex; justify-content: center; padding: 32px; }
    .rj-tabla { width: 100%; margin-bottom: 8px; }
    .rj-aviso { display: flex; gap: 8px; align-items: center; padding: 8px 12px; border-radius: 6px;
      border: 1px solid var(--warning-color); color: var(--warning-color); margin-bottom: 8px; }
    .rj-alerta { color: var(--warn-color, #e53935); font-weight: 600; }
    .rj-periodo { display: flex; gap: 16px; align-items: center; }
    .rj-vacio { opacity: 0.7; font-size: 0.9rem; }
    h3 { margin: 20px 0 8px; }
  `],
})
export class ReporteJornalesComponent implements OnInit {
  desde = '';
  hasta = '';
  umbral = 15;
  vista: 'semana' | 'mes' = 'semana';
  cargando = false;
  datos: any = null;
  colsPersona = ['nombre', 'dias', 'turnos', 'extras', 'total', 'montosDistintos', 'alerta'];
  colsPeriodo = ['periodo', 'nombre', 'dias', 'total'];
  colsEntregador = ['nombre', 'pagos', 'dias', 'total'];

  constructor(private repositoryService: RepositoryService, private snackBar: MatSnackBar) {}

  ngOnInit(): void {
    const hoy = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    const iso = (d: Date) => `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    this.hasta = iso(hoy);
    this.desde = iso(new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() - 30));
    this.cargar();
  }

  async cargar(): Promise<void> {
    this.cargando = true;
    try {
      this.datos = await firstValueFrom(this.repositoryService.getReporteJornales({
        desde: this.desde, hasta: this.hasta, umbralDias: Number(this.umbral) || 15,
      }));
    } catch (e: any) {
      this.snackBar.open(e?.message || 'Error al cargar el reporte', 'Cerrar', { duration: 4000 });
    } finally {
      this.cargando = false;
    }
  }

  exportar(): void {
    if (!this.datos) return;
    const filas = [['Jornalero', 'Dias', 'Turnos', 'Extras', 'Total', 'Dias ultimos 30', 'Habitual']];
    for (const r of this.datos.porPersona) {
      filas.push([r.nombre, r.dias, r.turnos, r.extras, r.total, r.diasUltimos30, r.alertaHabitualidad ? 'SI' : 'NO']);
    }
    filas.push([]);
    filas.push(['Entregador', 'Pagos', 'Dias', '', 'Total']);
    for (const e of this.datos.entregadores) filas.push([e.nombre, e.pagos, e.dias, '', e.total]);
    const csv = filas.map((f) => f.map((c: any) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(';')).join('\n');
    const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `jornales-${this.desde}-a-${this.hasta}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }
}
