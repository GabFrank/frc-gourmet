import { Component, OnInit, ViewChild } from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, FormGroup } from '@angular/forms';
import { MatTableModule } from '@angular/material/table';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatCardModule } from '@angular/material/card';
import { MatChipsModule } from '@angular/material/chips';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSnackBarModule, MatSnackBar } from '@angular/material/snack-bar';
import { MatDialogModule, MatDialog } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatPaginatorModule, MatPaginator, PageEvent } from '@angular/material/paginator';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { MatInputModule } from '@angular/material/input';
import { firstValueFrom } from 'rxjs';
import { RepositoryService } from 'src/app/database/repository.service';
import { ConfirmationDialogComponent } from 'src/app/shared/components/confirmation-dialog/confirmation-dialog.component';
import { PromptDialogComponent } from 'src/app/shared/components/prompt-dialog/prompt-dialog.component';
import { CreateCuentaPorCobrarDialogComponent } from '../create-cuenta-por-cobrar-dialog/create-cuenta-por-cobrar-dialog.component';
import { CuentaPorCobrarDetalleComponent } from '../cuenta-por-cobrar-detalle/cuenta-por-cobrar-detalle.component';
import { CobroConsolidadoComponent } from 'src/app/pages/personas/convenios/cobro-consolidado/cobro-consolidado.component';
import { TabsService } from 'src/app/services/tabs.service';
import { HasPermissionDirective } from 'src/app/shared/directives/has-permission.directive';

@Component({
  selector: 'app-list-cuentas-por-cobrar',
  templateUrl: './list-cuentas-por-cobrar.component.html',
  styleUrls: ['./list-cuentas-por-cobrar.component.scss'],
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    MatTableModule,
    MatButtonModule,
    MatIconModule,
    MatMenuModule,
    MatCardModule,
    MatChipsModule,
    MatProgressSpinnerModule,
    MatSnackBarModule,
    MatDialogModule,
    MatTooltipModule,
    MatPaginatorModule,
    MatFormFieldModule,
    MatSelectModule,
    MatInputModule,
    DatePipe,
    HasPermissionDirective,
  ]
})
export class ListCuentasPorCobrarComponent implements OnInit {
  @ViewChild(MatPaginator) paginator?: MatPaginator;

  cuentas: any[] = [];
  total = 0;
  pageSize = 15;
  pageIndex = 0;
  loading = false;
  showFiltros = false;
  conveniosActivos: any[] = [];
  filtrosForm!: FormGroup;
  estadoOptions = ['ACTIVO', 'COBRADO', 'CANCELADO'];
  tipoOptions = ['CREDITO_VENTA', 'PRESTAMO_CLIENTE', 'OTRO'];

  displayedColumns = ['cliente', 'tipo', 'descripcion', 'montoTotal', 'montoCobrado', 'restante', 'cuotas', 'fechaInicio', 'estado', 'actions'];

  constructor(
    private repositoryService: RepositoryService,
    private dialog: MatDialog,
    private snackBar: MatSnackBar,
    private fb: FormBuilder,
    private tabsService: TabsService,
  ) {}

  ngOnInit(): void {
    this.filtrosForm = this.fb.group({
      estado: [null],
      tipo: [null],
      cliente: [''],
    });
    this.loadData();
    this.loadConvenios();
  }

  async loadConvenios(): Promise<void> {
    try {
      const convenios: any = await firstValueFrom(this.repositoryService.getConvenios({ activo: true }));
      this.conveniosActivos = convenios || [];
    } catch (e) {
      console.error(e);
    }
  }

  setData(_d: any): void {}

  async loadData(): Promise<void> {
    this.loading = true;
    try {
      const f = this.filtrosForm.value;
      const filtros: any = { page: this.pageIndex, pageSize: this.pageSize };
      if (f.estado) filtros.estado = f.estado;
      if (f.tipo) filtros.tipo = f.tipo;
      if (f.cliente && f.cliente.trim()) filtros.cliente = f.cliente.trim();
      const r: any = await firstValueFrom(this.repositoryService.getCuentasPorCobrar(filtros));
      this.cuentas = r?.items || [];
      this.total = r?.total || 0;
    } catch (e) {
      console.error(e);
      this.snackBar.open('Error al cargar', 'Cerrar', { duration: 3000 });
    } finally {
      this.loading = false;
    }
  }

  onPageChange(e: PageEvent): void {
    this.pageIndex = e.pageIndex;
    this.pageSize = e.pageSize;
    this.loadData();
  }

  toggleFiltros(): void { this.showFiltros = !this.showFiltros; }

  aplicarFiltros(): void {
    this.pageIndex = 0;
    if (this.paginator) this.paginator.firstPage();
    this.loadData();
  }

  limpiarFiltros(): void {
    this.filtrosForm.reset();
    this.pageIndex = 0;
    if (this.paginator) this.paginator.firstPage();
    this.loadData();
  }

  crear(): void {
    const ref = this.dialog.open(CreateCuentaPorCobrarDialogComponent, { width: '700px' });
    ref.afterClosed().subscribe(r => { if (r) this.loadData(); });
  }

  verDetalle(c: any): void {
    this.tabsService.openTab(`CPC #${c.id}`, CuentaPorCobrarDetalleComponent, { cuentaPorCobrarId: c.id });
  }

  abrirCobroConsolidado(convenio: any): void {
    this.tabsService.openTab(
      `Cobro: ${convenio.nombre}`,
      CobroConsolidadoComponent,
      { convenioId: convenio.id },
      `cobro-consolidado-${convenio.id}`,
      true,
    );
  }

  async cancelar(c: any): Promise<void> {
    const ref = this.dialog.open(ConfirmationDialogComponent, {
      data: {
        title: 'Cancelar Cuenta',
        message: `¿Cancelar la cuenta "${c.descripcion || 'CPC #' + c.id}"? No se eliminará pero pasará a estado CANCELADO.`,
      },
    });
    const ok = await firstValueFrom(ref.afterClosed());
    if (!ok) return;
    try {
      await firstValueFrom(this.repositoryService.cancelarCuentaPorCobrar({ id: c.id, motivo: 'CANCELACION MANUAL' }));
      this.snackBar.open('Cuenta cancelada', 'Cerrar', { duration: 3000 });
      this.loadData();
    } catch (e: any) {
      console.error(e);
      this.snackBar.open(e?.message || 'Error al cancelar', 'Cerrar', { duration: 3000 });
    }
  }

  /** #380: deshace una cancelación manual; el servidor valida el resto. */
  async reactivar(c: any): Promise<void> {
    const ref = this.dialog.open(PromptDialogComponent, {
      data: {
        title: 'Reactivar Cuenta',
        message: `La cuenta "${c.descripcion || 'CPC #' + c.id}" vuelve a ACTIVO y su monto vuelve al saldo del cliente.`,
        label: 'Motivo',
        required: true,
        confirmText: 'Reactivar',
      },
    });
    const motivo: string | undefined = await firstValueFrom(ref.afterClosed());
    if (!motivo?.trim()) return;
    try {
      await firstValueFrom(this.repositoryService.reactivarCuentaPorCobrar({ id: c.id, motivo: motivo.trim() }));
      this.snackBar.open('Cuenta reactivada', 'Cerrar', { duration: 3000 });
      this.loadData();
    } catch (e: any) {
      console.error(e);
      this.snackBar.open(e?.message || 'Error al reactivar', 'Cerrar', { duration: 4000 });
    }
  }

  estadoColor(estado: string): string {
    switch (estado) {
      case 'ACTIVO': return 'primary';
      case 'COBRADO': return 'accent';
      default: return '';
    }
  }

  restante(c: any): number {
    return +(Number(c.montoTotal || 0) - Number(c.montoCobrado || 0)).toFixed(2);
  }

  clienteNombre(c: any): string {
    return c.cliente?.razon_social || c.cliente?.persona?.nombre || '-';
  }
}
