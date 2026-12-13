import { Component, OnInit, ViewChild } from '@angular/core';
import { CommonModule, DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule, ReactiveFormsModule, FormBuilder, FormControl, FormGroup } from '@angular/forms';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { MatTableModule } from '@angular/material/table';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { validarFiltroClaseInicial } from './list-compras.filtros';
import { MatMenuModule } from '@angular/material/menu';
import { MatChipsModule } from '@angular/material/chips';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSnackBarModule, MatSnackBar } from '@angular/material/snack-bar';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatPaginatorModule, MatPaginator, PageEvent } from '@angular/material/paginator';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { MatInputModule } from '@angular/material/input';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatNativeDateModule } from '@angular/material/core';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { firstValueFrom } from 'rxjs';
import { RepositoryService, QrUploadedFile } from 'src/app/database/repository.service';
import { QrUploadDialogComponent } from 'src/app/shared/components/qr-upload-dialog/qr-upload-dialog.component';
import { PromptDialogComponent, PromptDialogData } from 'src/app/shared/components/prompt-dialog/prompt-dialog.component';
import { TabsService } from 'src/app/services/tabs.service';
import { CreateEditCompraComponent } from '../create-edit-compra/create-edit-compra.component';
import { CrearCompraSimplificadaDialogComponent } from '../crear-compra-simplificada-dialog/crear-compra-simplificada-dialog.component';
import { CompraDetalleComponent } from '../compra-detalle/compra-detalle.component';
import { RevisarFacturaComponent } from '../revisar-factura/revisar-factura.component';
import { FacturaImportService } from 'src/app/services/factura-import.service';
import { TableToolbarComponent } from 'src/app/shared/components/table-toolbar/table-toolbar.component';
import { HasPermissionDirective } from 'src/app/shared/directives/has-permission.directive';

@Component({
  selector: 'app-list-compras',
  templateUrl: './list-compras.component.html',
  styleUrls: ['./list-compras.component.scss'],
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    MatAutocompleteModule,
    MatTableModule,
    MatButtonModule,
    MatIconModule,
    MatMenuModule,
    MatChipsModule,
    MatProgressSpinnerModule,
    MatSnackBarModule,
    MatDialogModule,
    MatTooltipModule,
    MatPaginatorModule,
    MatFormFieldModule,
    MatSelectModule,
    MatInputModule,
    MatDatepickerModule,
    MatNativeDateModule,
    MatSlideToggleModule,
    DatePipe,
    DecimalPipe,
    TableToolbarComponent,
    HasPermissionDirective,
  ]
})
export class ListComprasComponent implements OnInit {
  @ViewChild(MatPaginator) paginator?: MatPaginator;

  compras: any[] = [];
  proveedores: any[] = [];
  filteredProveedores: any[] = [];
  proveedorControl = new FormControl<any | string | null>(null);
  selectedProveedor: any | null = null;
  categorias: any[] = [];
  dispositivos: any[] = [];

  total = 0;
  pageSize = 25;
  pageIndex = 0;
  loading = false;
  showFiltros = false;
  filtrosForm!: FormGroup;

  estadoOptions = ['ABIERTO', 'FINALIZADO', 'CANCELADO'];
  creditoOptions: { label: string; value: any }[] = [
    { label: 'Todos', value: null },
    { label: 'Solo contado', value: false },
    { label: 'Solo crédito', value: true },
  ];

  displayedColumns = ['id', 'fecha', 'proveedor', 'categoria', 'numeroNota', 'total', 'pago', 'estadoPago', 'estado', 'actions'];

  importing = false;

  /** #306: filtros por clase de ítem y destino. */
  clases: any[] = [];
  readonly destinoOpciones = [
    { value: 'CMV', label: 'CMV' },
    { value: 'GASTO_OPERATIVO', label: 'Gasto operativo' },
    { value: 'REVENTA', label: 'Reventa' },
  ];
  filtroReporteTexto = '';
  private datosIniciales: any = null;

  constructor(
    private repositoryService: RepositoryService,
    private dialog: MatDialog,
    private snackBar: MatSnackBar,
    private fb: FormBuilder,
    private tabsService: TabsService,
    private facturaImport: FacturaImportService,
  ) {}

  ngOnInit(): void {
    this.filtrosForm = this.fb.group({
      proveedorId: [null],
      compraCategoriaId: [null],
      estado: [null],
      credito: [null],
      fechaDesde: [null],
      fechaHasta: [null],
      search: [''],
      dispositivoId: [null],
      destino: [null],
      claseId: [null],
      monedaId: [null],
      estados: [null],
    });
    this.aplicarDatosIniciales();
    this.loadCatalogos();
    this.loadData();
  }

  /** Datos del tab (llega antes de ngOnInit). #306: `filtroClase` viene del reporte por clase del dashboard. */
  setData(d: any): void {
    this.datosIniciales = d || null;
    if (this.filtrosForm) { this.aplicarDatosIniciales(); this.aplicarFiltros(); }
  }

  private aplicarDatosIniciales(): void {
    const f = this.datosIniciales?.filtroClase;
    if (!f || !this.filtrosForm) return;
    const v = validarFiltroClaseInicial(f);
    if (v.ignorados.length) {
      this.snackBar.open(`Filtro no válido, se ignoró: ${v.ignorados.join(', ')}`, 'Cerrar', { duration: 5000 });
    }
    this.filtrosForm.patchValue({
      claseId: v.claseId, destino: v.destino, monedaId: v.monedaId,
      estados: v.estados, fechaDesde: v.fechaDesde, fechaHasta: v.fechaHasta,
    });
    this.filtroReporteTexto = f.etiqueta ? String(f.etiqueta) : 'Desde el reporte por clase';
    this.showFiltros = true;
  }

  /** Quita moneda y estados que vinieron del reporte (la clase y las fechas quedan editables). */
  quitarFiltroReporte(): void {
    this.filtroReporteTexto = '';
    this.filtrosForm.patchValue({ monedaId: null, estados: null });
    this.aplicarFiltros();
  }

  /** Clases para el combo: si hay destino elegido, solo las de ese destino. */
  get clasesFiltradas(): any[] {
    const d = this.filtrosForm?.value?.destino;
    return d ? this.clases.filter((c) => c.destino === d) : this.clases;
  }

  onDestinoChange(): void {
    const claseId = this.filtrosForm.value.claseId;
    if (claseId && claseId !== 'SIN_CLASE' && !this.clasesFiltradas.some((c) => c.id === claseId)) {
      this.filtrosForm.patchValue({ claseId: null });
    }
  }

  async loadCatalogos(): Promise<void> {
    try {
      const [provs, cats, disps, clases] = await Promise.all([
        firstValueFrom(this.repositoryService.getProveedores()),
        firstValueFrom(this.repositoryService.getCompraCategorias()),
        firstValueFrom(this.repositoryService.getDispositivos()),
        firstValueFrom(this.repositoryService.getCompraItemClases({ incluirInactivas: true })).catch(() => []),
      ]);
      this.clases = ((clases as any[]) || []).slice().sort((a: any, b: any) => (a.orden ?? 0) - (b.orden ?? 0));
      this.proveedores = (provs as any[]) || [];
      this.filteredProveedores = this.proveedores.slice(0, 50);
      this.setupProveedorAutocomplete();
      this.categorias = (cats as any[]) || [];
      this.dispositivos = ((disps as any[]) || []).filter((d: any) => d.activo);
    } catch (e) {
      console.error('Error cargando catalogos', e);
    }
  }

  private setupProveedorAutocomplete(): void {
    this.proveedorControl.valueChanges.subscribe(value => {
      if (typeof value === 'string') {
        const filter = value.toUpperCase();
        this.filteredProveedores = this.proveedores
          .filter(p => (p.nombre || '').toUpperCase().includes(filter))
          .slice(0, 50);
        if (this.selectedProveedor && (this.selectedProveedor.nombre || '').toUpperCase() !== filter) {
          this.selectedProveedor = null;
          this.filtrosForm.patchValue({ proveedorId: null });
        }
      } else {
        this.filteredProveedores = this.proveedores.slice(0, 50);
      }
    });
  }

  displayProveedor = (p: any): string => (p && typeof p === 'object') ? (p.nombre || '') : '';

  onProveedorSelected(proveedor: any): void {
    this.selectedProveedor = proveedor;
    this.filtrosForm.patchValue({ proveedorId: proveedor.id });
  }

  clearProveedor(): void {
    this.selectedProveedor = null;
    this.proveedorControl.setValue('');
    this.filtrosForm.patchValue({ proveedorId: null });
    this.filteredProveedores = this.proveedores.slice(0, 50);
  }

  async loadData(): Promise<void> {
    this.loading = true;
    try {
      const f = this.filtrosForm?.value || {};
      const params: any = {
        page: this.pageIndex + 1,
        pageSize: this.pageSize,
      };
      if (f.proveedorId) params.proveedorId = f.proveedorId;
      if (f.compraCategoriaId) params.compraCategoriaId = f.compraCategoriaId;
      if (f.estado) params.estado = f.estado;
      if (f.credito !== null && f.credito !== undefined && f.credito !== '') params.credito = f.credito;
      if (f.fechaDesde) params.fechaDesde = this.formatDate(f.fechaDesde);
      if (f.fechaHasta) params.fechaHasta = this.formatDate(f.fechaHasta);
      if (f.search) params.search = String(f.search).trim();
      if (f.dispositivoId) params.dispositivoId = f.dispositivoId;
      if (f.destino) params.destino = f.destino;
      if (f.claseId) params.claseId = f.claseId;
      if (f.monedaId) params.monedaId = f.monedaId;
      if (f.estados?.length) params.estados = f.estados;

      const res: any = await firstValueFrom(this.repositoryService.getComprasPaginado(params));
      this.compras = res?.items || [];
      this.total = res?.total || 0;
    } catch (e: any) {
      console.error('Error loading compras', e);
      this.snackBar.open(this.extraerError(e), 'Cerrar', { duration: 5000, panelClass: 'error-snackbar' });
    } finally {
      this.loading = false;
    }
  }

  onPage(event: PageEvent): void {
    this.pageIndex = event.pageIndex;
    this.pageSize = event.pageSize;
    this.loadData();
  }

  toggleFiltros(): void {
    this.showFiltros = !this.showFiltros;
  }

  aplicarFiltros(): void {
    this.pageIndex = 0;
    if (this.paginator) this.paginator.firstPage();
    this.loadData();
  }

  limpiarFiltros(): void {
    this.filtrosForm.reset({
      proveedorId: null,
      compraCategoriaId: null,
      estado: null,
      credito: null,
      fechaDesde: null,
      fechaHasta: null,
      search: '',
      dispositivoId: null,
      destino: null,
      claseId: null,
      monedaId: null,
      estados: null,
    });
    this.filtroReporteTexto = '';
    this.selectedProveedor = null;
    this.proveedorControl.setValue('', { emitEvent: false });
    this.aplicarFiltros();
  }

  nuevaCompra(): void {
    this.tabsService.openTab(
      'Nueva compra',
      CreateEditCompraComponent,
      { mode: 'create', onSaved: () => this.loadData() },
      `nueva-compra-${Date.now()}`,
      true,
    );
  }

  compraSimplificada(): void {
    const ref = this.dialog.open(CrearCompraSimplificadaDialogComponent, {
      width: '680px',
      maxWidth: '95vw',
    });
    ref.afterClosed().subscribe((ok: boolean) => {
      if (ok) this.loadData();
    });
  }

  async importarConIA(): Promise<void> {
    if (this.importing) return;
    try {
      const pick = await firstValueFrom(this.facturaImport.pickFile());
      if (pick.canceled || !pick.filePath) return;

      this.importing = true;
      this.snackBar.open('Procesando con IA, esto puede tardar 10-30s...', 'Cerrar', { duration: 5000 });
      const proc = await firstValueFrom(this.facturaImport.process(pick.filePath));
      this.importing = false;

      if (!proc.success || !proc.documentoId) {
        this.snackBar.open('Error al procesar: ' + (proc.error || 'desconocido'), 'Cerrar', { duration: 7000 });
        return;
      }

      this.abrirRevisionTab(proc.documentoId);
    } catch (e: any) {
      this.importing = false;
      this.snackBar.open('Error: ' + e?.message, 'Cerrar', { duration: 6000 });
    }
  }

  async importarConIAQr(): Promise<void> {
    if (this.importing) return;
    const ref = this.dialog.open(QrUploadDialogComponent, {
      data: { carpeta: 'factura-imports', accept: 'image/*,application/pdf', maxSizeMB: 5, multiple: false },
      width: '420px',
      maxWidth: '95vw',
    });
    const files: QrUploadedFile[] | undefined = await firstValueFrom(ref.afterClosed());
    const f = files?.[0];
    if (!f) return;
    try {
      this.importing = true;
      this.snackBar.open('Procesando con IA, esto puede tardar 10-30s...', 'Cerrar', { duration: 5000 });
      const proc = await firstValueFrom(this.facturaImport.processFromUrl(f.url));
      this.importing = false;
      // Limpiar el temporal subido (el proceso ya copió su propia versión al bucket).
      this.repositoryService.deleteFile(f.url).subscribe({ error: () => { /* best-effort */ } });
      if (!proc.success || !proc.documentoId) {
        this.snackBar.open('Error al procesar: ' + (proc.error || 'desconocido'), 'Cerrar', { duration: 7000 });
        return;
      }
      this.abrirRevisionTab(proc.documentoId);
    } catch (e: any) {
      this.importing = false;
      this.snackBar.open('Error: ' + e?.message, 'Cerrar', { duration: 6000 });
    }
  }

  abrirRevisionTab(documentoId: number): void {
    const tabId = `revisar-factura-${documentoId}`;
    this.tabsService.openTab(
      `Revisar factura #${documentoId}`,
      RevisarFacturaComponent,
      { documentoId, tabId },
      tabId,
      true,
    );
  }

  editarBorrador(compra: any): void {
    if (compra.estado !== 'ABIERTO') {
      this.snackBar.open('Solo las compras en BORRADOR se pueden editar', 'Cerrar', { duration: 4000 });
      return;
    }
    this.tabsService.openTab(
      `Compra #${compra.id} (borrador)`,
      CreateEditCompraComponent,
      { mode: 'edit', compraId: compra.id, onSaved: () => this.loadData() },
      `editar-compra-${compra.id}`,
      true,
    );
  }

  verDetalle(compra: any): void {
    this.tabsService.openTab(
      `Compra #${compra.id}`,
      CompraDetalleComponent,
      { compraId: compra.id },
      `detalle-compra-${compra.id}`,
      true,
    );
  }

  async anular(compra: any): Promise<void> {
    const ref = this.dialog.open(PromptDialogComponent, {
      width: '480px',
      data: {
        title: `Anular compra #${compra.id}`,
        message: compra.estado === 'FINALIZADO'
          ? '¿Confirmás la anulación? Se revertirán stock, costo y caja mayor (o se cancelará el CPP). Esta acción es definitiva.'
          : '¿Confirmás la anulación de este borrador?',
        label: 'Motivo de anulación (opcional)',
        confirmText: 'Anular',
        cancelText: 'Cancelar',
      } as PromptDialogData,
    });
    const motivo = await firstValueFrom(ref.afterClosed());
    if (motivo === undefined) return; // canceló
    try {
      await firstValueFrom(this.repositoryService.anularCompra(compra.id, motivo || null));
      this.snackBar.open('Compra anulada', 'Cerrar', { duration: 3000 });
      this.loadData();
    } catch (e: any) {
      this.snackBar.open(this.extraerError(e), 'Cerrar', { duration: 8000, panelClass: 'error-snackbar' });
    }
  }

  estadoChipClass(estado: string): string {
    switch (estado) {
      case 'ABIERTO': return 'chip-amarillo';
      case 'FINALIZADO': return 'chip-verde';
      case 'CANCELADO': return 'chip-rojo';
      default: return 'chip-gris';
    }
  }

  estadoLabel(estado: string): string {
    switch (estado) {
      case 'ABIERTO': return 'Borrador';
      case 'FINALIZADO': return 'Finalizada';
      case 'CANCELADO': return 'Anulada';
      default: return estado;
    }
  }

  formatDate(d: Date | string): string {
    const dt = typeof d === 'string' ? new Date(d) : d;
    const yyyy = dt.getFullYear();
    const mm = String(dt.getMonth() + 1).padStart(2, '0');
    const dd = String(dt.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  extraerError(e: any): string {
    const msg = e?.message || String(e);
    return msg.replace(/^Error invoking remote method '[^']+': Error: /, '');
  }
}

