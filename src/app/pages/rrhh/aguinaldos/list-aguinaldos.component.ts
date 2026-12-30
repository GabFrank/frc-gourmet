import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatTableModule } from '@angular/material/table';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatCardModule } from '@angular/material/card';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSnackBarModule, MatSnackBar } from '@angular/material/snack-bar';
import { MatDialogModule, MatDialog } from '@angular/material/dialog';
import { MatMenuModule } from '@angular/material/menu';
import { firstValueFrom } from 'rxjs';
import { RepositoryService } from 'src/app/database/repository.service';
import { DocumentoService } from 'src/app/services/documento.service';
import { ConfirmationDialogComponent } from 'src/app/shared/components/confirmation-dialog/confirmation-dialog.component';
import { HasPermissionDirective } from 'src/app/shared/directives/has-permission.directive';

@Component({
  selector: 'app-list-aguinaldos',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    MatTableModule,
    MatButtonModule,
    MatIconModule,
    MatCardModule,
    MatProgressSpinnerModule,
    MatFormFieldModule,
    MatInputModule,
    MatSnackBarModule,
    MatDialogModule,
    HasPermissionDirective,
    MatMenuModule,
  ],
  template: `
    <div class="page">
      <mat-card>
        <mat-card-content>
          <div class="header">
            <div class="title"><mat-icon>star</mat-icon> <h2>Aguinaldos (13o salario)</h2></div>
            <div class="actions-header">
              <mat-form-field appearance="outline" class="anio">
                <mat-label>Anio</mat-label>
                <input matInput type="number" [(ngModel)]="anio" />
              </mat-form-field>
              <button mat-stroked-button color="primary" (click)="load()">
                <mat-icon>search</mat-icon> Buscar
              </button>
              <button *appHasPermission="'RRHH_AGUINALDO_APROBAR'" mat-stroked-button color="primary" (click)="nuevo()">
                <mat-icon>add</mat-icon> Nuevo aguinaldo
              </button>
              <button *appHasPermission="'RRHH_LIQUIDACION_GENERAR'" mat-flat-button color="primary" (click)="recalcular()">
                <mat-icon>calculate</mat-icon> Recalcular {{ anio }}
              </button>
            </div>
          </div>
          <p class="info">Aguinaldo = salario base × meses trabajados en el año / 12 (proporcional desde el ingreso). Se aprueba desde diciembre y se paga aparte o, si se marca al generar, dentro del sueldo. Sin IPS. El monto se puede fijar a mano (queda el calculado como referencia) y pagar en partes, desde varias fuentes, o enlazando egresos ya cargados.</p>
        </mat-card-content>
      </mat-card>

      <mat-card>
        <mat-card-content>
          <div *ngIf="loading" class="spinner"><mat-progress-spinner mode="indeterminate" diameter="40"></mat-progress-spinner></div>
          <table mat-table [dataSource]="aguinaldos" class="full" *ngIf="!loading">
            <ng-container matColumnDef="anio">
              <th mat-header-cell *matHeaderCellDef>Anio</th>
              <td mat-cell *matCellDef="let a">{{ a.anio }}</td>
            </ng-container>
            <ng-container matColumnDef="funcionario">
              <th mat-header-cell *matHeaderCellDef>Funcionario</th>
              <td mat-cell *matCellDef="let a">{{ a.funcionario?.persona?.nombre }} {{ a.funcionario?.persona?.apellido || '' }}</td>
            </ng-container>
            <ng-container matColumnDef="meses">
              <th mat-header-cell *matHeaderCellDef>Meses trab.</th>
              <td mat-cell *matCellDef="let a">{{ a.mesesTrabajados }}</td>
            </ng-container>
            <ng-container matColumnDef="monto">
              <th mat-header-cell *matHeaderCellDef>Calculado</th>
              <td mat-cell *matCellDef="let a">{{ a.montoCalculado | number:'1.0-0' }}</td>
            </ng-container>
            <ng-container matColumnDef="aPagar">
              <th mat-header-cell *matHeaderCellDef>A pagar</th>
              <td mat-cell *matCellDef="let a">
                <strong>{{ a.montoAPagar | number:'1.0-0' }}</strong>
                <span *ngIf="a.montoManual != null" class="sub" [title]="a.montoManualMotivo || ''">a mano: {{ a.montoManualMotivo }}</span>
              </td>
            </ng-container>
            <ng-container matColumnDef="pagado">
              <th mat-header-cell *matHeaderCellDef>Pagado</th>
              <td mat-cell *matCellDef="let a">
                {{ a.montoPagado | number:'1.0-0' }}
                <span *ngIf="a.saldoPendiente > 0 && a.montoPagado > 0" class="sub">saldo {{ a.saldoPendiente | number:'1.0-0' }}</span>
                <span *ngIf="a.pagos?.length" class="sub">{{ resumenPagos(a) }}</span>
              </td>
            </ng-container>
            <ng-container matColumnDef="proyectado">
              <th mat-header-cell *matHeaderCellDef>Al 31/12</th>
              <td mat-cell *matCellDef="let a">{{ a.montoProyectado != null ? (a.montoProyectado | number:'1.0-0') : '-' }}</td>
            </ng-container>
            <ng-container matColumnDef="estado">
              <th mat-header-cell *matHeaderCellDef>Estado</th>
              <td mat-cell *matCellDef="let a">
                {{ a.estado }}
                <span *ngIf="a.liquidacionId" class="sub">en liquidación #{{ a.liquidacionId }}</span>
              </td>
            </ng-container>
            <ng-container matColumnDef="fechaPago">
              <th mat-header-cell *matHeaderCellDef>Fecha pago</th>
              <td mat-cell *matCellDef="let a">{{ (a.fechaPago | date:'shortDate') || '-' }}</td>
            </ng-container>
            <ng-container matColumnDef="acciones">
              <th mat-header-cell *matHeaderCellDef></th>
              <td mat-cell *matCellDef="let a">
                <button mat-icon-button [matMenuTriggerFor]="menu"><mat-icon>more_vert</mat-icon></button>
                <mat-menu #menu="matMenu">
                  <button *appHasPermission="'RRHH_AGUINALDO_APROBAR'" mat-menu-item (click)="fijarMonto(a)" [disabled]="a.estado === 'PAGADO' || a.liquidacionId">
                    <mat-icon>edit</mat-icon> Fijar monto
                  </button>
                  <button *appHasPermission="'RRHH_AGUINALDO_APROBAR'" mat-menu-item (click)="aprobar(a)" [disabled]="a.estado !== 'CALCULADO'">
                    <mat-icon>check_circle</mat-icon> Aprobar
                  </button>
                  <button *appHasPermission="'RRHH_AGUINALDO_APROBAR'" mat-menu-item (click)="volverCalculado(a)" [disabled]="a.estado !== 'APROBADO' || a.liquidacionId">
                    <mat-icon>undo</mat-icon> Volver a calculado
                  </button>
                  <button *appHasPermission="'RRHH_AGUINALDO_PAGAR'" mat-menu-item (click)="pagar(a)" [disabled]="(a.estado !== 'APROBADO' && a.estado !== 'PARCIAL') || a.liquidacionId">
                    <mat-icon>payments</mat-icon> Pagar aparte
                  </button>
                  <button *appHasPermission="'RRHH_AGUINALDO_PAGAR'" mat-menu-item (click)="enlazar(a)" [disabled]="a.estado === 'PAGADO' || a.liquidacionId">
                    <mat-icon>link</mat-icon> Enlazar pago hecho por fuera
                  </button>
                  <button *appHasPermission="'RRHH_AGUINALDO_PAGAR'" mat-menu-item (click)="anularPago(a)" [disabled]="!pagosVigentes(a).length || a.liquidacionId">
                    <mat-icon>block</mat-icon> Anular pagos
                  </button>
                  <button mat-menu-item (click)="recibo(a)" [disabled]="a.estado !== 'APROBADO' && a.estado !== 'PARCIAL' && a.estado !== 'PAGADO'">
                    <mat-icon>receipt_long</mat-icon> Recibo
                  </button>
                </mat-menu>
              </td>
            </ng-container>
            <tr mat-header-row *matHeaderRowDef="cols"></tr>
            <tr mat-row *matRowDef="let row; columns: cols"></tr>
          </table>
          <div *ngIf="!loading && aguinaldos.length === 0" class="empty">Sin aguinaldos para {{ anio }}.</div>
        </mat-card-content>
      </mat-card>
    </div>
  `,
  styles: [`
    .page { display: flex; flex-direction: column; gap: 16px; padding: 16px; }
    .header { display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; }
    .title { display: flex; align-items: center; gap: 8px; h2 { margin: 0; font-size: 20px; } }
    .actions-header { display: flex; gap: 12px; align-items: center; }
    .anio { width: 120px; }
    .info { opacity: 0.75; font-size: 13px; margin: 8px 0 0; }
    .spinner { display: flex; justify-content: center; padding: 24px; }
    table { width: 100%; }
    .empty { padding: 16px; text-align: center; opacity: 0.7; }
    .sub { display: block; font-size: 11px; opacity: 0.7; }
  `],
})
export class ListAguinaldosComponent implements OnInit {
  aguinaldos: any[] = [];
  loading = false;
  cols = ['anio', 'funcionario', 'meses', 'monto', 'aPagar', 'pagado', 'estado', 'fechaPago', 'acciones'];
  anio: number = new Date().getFullYear();

  constructor(
    private repositoryService: RepositoryService,
    private snackBar: MatSnackBar,
    private dialog: MatDialog,
    private documentoService: DocumentoService,
  ) {}

  ngOnInit(): void {
    this.load();
  }

  async load(): Promise<void> {
    this.loading = true;
    try {
      this.aguinaldos = await firstValueFrom(this.repositoryService.getAguinaldos({ anio: this.anio }));
    } catch (e) { console.error(e); }
    finally { this.loading = false; }
  }

  async recalcular(): Promise<void> {
    const ref = this.dialog.open(ConfirmationDialogComponent, {
      data: {
        title: 'Recalcular aguinaldos',
        message: `¿Recalcular aguinaldos para ${this.anio}? Los aguinaldos PAGADOS no seran modificados.`,
        confirmText: 'Recalcular',
        cancelText: 'Cancelar',
      },
    });
    const ok = await firstValueFrom(ref.afterClosed());
    if (!ok) return;
    try {
      await firstValueFrom(this.repositoryService.calcularAguinaldosAnio(this.anio));
      this.snackBar.open('Aguinaldos calculados', 'Cerrar', { duration: 2500 });
      this.load();
    } catch (e: any) {
      console.error(e);
      this.snackBar.open('Error: ' + (e?.message || ''), 'Cerrar', { duration: 4500 });
    }
  }

  private async confirmar(title: string, message: string, confirmText: string): Promise<boolean> {
    const ref = this.dialog.open(ConfirmationDialogComponent, { data: { title, message, confirmText, cancelText: 'Cancelar' } });
    return !!(await firstValueFrom(ref.afterClosed()));
  }

  private async ejecutar(obs: any, ok: string): Promise<void> {
    try {
      await firstValueFrom(obs);
      this.snackBar.open(ok, 'Cerrar', { duration: 2500 });
      this.load();
    } catch (e: any) {
      console.error(e);
      this.snackBar.open('Error: ' + (e?.message || ''), 'Cerrar', { duration: 5000 });
    }
  }

  async aprobar(a: any): Promise<void> {
    if (!(await this.confirmar('Aprobar aguinaldo', `Se recalcula a hoy y queda fijo. ¿Aprobar el aguinaldo ${a.anio}?`, 'Aprobar'))) return;
    await this.ejecutar(this.repositoryService.aprobarAguinaldo(a.id), 'Aguinaldo aprobado');
  }

  async volverCalculado(a: any): Promise<void> {
    if (!(await this.confirmar('Volver a calculado', '¿Volver el aguinaldo a CALCULADO? Se va a recalcular.', 'Volver'))) return;
    await this.ejecutar(this.repositoryService.volverCalculadoAguinaldo(a.id), 'Aguinaldo vuelto a CALCULADO');
  }

  async pagar(a: any): Promise<void> {
    const { PagarAguinaldoDialogComponent } = await import('./pagar-aguinaldo-dialog.component');
    const ref = this.dialog.open(PagarAguinaldoDialogComponent, { data: { aguinaldo: a } });
    if (await firstValueFrom(ref.afterClosed())) this.load();
  }

  async anularPago(a: any): Promise<void> {
    const msg = '¿Anular todos los pagos del aguinaldo? Lo pagado desde acá vuelve a su origen; '
      + 'lo enlazado por fuera solo se desenlaza (el egreso queda como estaba). Queda APROBADO.';
    if (!(await this.confirmar('Anular pagos', msg, 'Anular'))) return;
    await this.ejecutar(this.repositoryService.anularPagoAguinaldo(a.id, 'Anulado desde Aguinaldos'), 'Pagos anulados');
  }

  async nuevo(): Promise<void> {
    const { MontoAguinaldoDialogComponent } = await import('./monto-aguinaldo-dialog.component');
    const existentes = this.aguinaldos.filter((a) => a.anio === this.anio).map((a) => a.funcionario?.id);
    const ref = this.dialog.open(MontoAguinaldoDialogComponent, { data: { anio: this.anio, existentes } });
    if (await firstValueFrom(ref.afterClosed())) this.load();
  }

  async fijarMonto(a: any): Promise<void> {
    const { MontoAguinaldoDialogComponent } = await import('./monto-aguinaldo-dialog.component');
    const ref = this.dialog.open(MontoAguinaldoDialogComponent, { data: { anio: a.anio, aguinaldo: a } });
    if (await firstValueFrom(ref.afterClosed())) this.load();
  }

  async enlazar(a: any): Promise<void> {
    const { EnlazarPagoAguinaldoDialogComponent } = await import('./enlazar-pago-aguinaldo-dialog.component');
    const ref = this.dialog.open(EnlazarPagoAguinaldoDialogComponent, { data: { aguinaldo: a } });
    if (await firstValueFrom(ref.afterClosed())) this.load();
  }

  pagosVigentes(a: any): any[] {
    return (a.pagos || []).filter((p: any) => !p.anulado);
  }

  resumenPagos(a: any): string {
    return this.pagosVigentes(a)
      .map((p: any) => `${p.fuente === 'CUENTA_BANCARIA' ? 'banco' : 'caja'}${p.externo ? ' (enlazado)' : ''} ${Number(p.monto).toLocaleString('es-PY')}`)
      .join(' + ');
  }

  async recibo(a: any): Promise<void> {
    try {
      const result = await firstValueFrom(this.repositoryService.exportReciboAguinaldoPdf(a.id));
      if (result) this.documentoService.abrirEnVisor(result);
    } catch (e: any) {
      console.error(e);
      this.snackBar.open('Error al generar el recibo: ' + (e?.message || ''), 'Cerrar', { duration: 4500 });
    }
  }
}
