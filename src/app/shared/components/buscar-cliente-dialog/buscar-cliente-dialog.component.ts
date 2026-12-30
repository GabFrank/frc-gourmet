import { Component, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { MatDialogRef, MatDialogModule } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatTableModule } from '@angular/material/table';
import { MatPaginatorModule, PageEvent } from '@angular/material/paginator';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { Subscription, debounceTime, distinctUntilChanged, firstValueFrom } from 'rxjs';

import { RepositoryService, ClienteConCredito } from '../../../database/repository.service';

/**
 * Buscador de clientes (crear delivery, asociar cliente en el PdV, facturar, cuentas web).
 * Busca en el servidor y pagina (antes traía todos los clientes y filtraba en memoria).
 * Muestra el crédito disponible con la misma regla que el cobro a crédito.
 */
@Component({
  selector: 'app-buscar-cliente-dialog',
  templateUrl: './buscar-cliente-dialog.component.html',
  styleUrls: ['./buscar-cliente-dialog.component.scss'],
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    MatDialogModule,
    MatButtonModule,
    MatIconModule,
    MatFormFieldModule,
    MatInputModule,
    MatTableModule,
    MatPaginatorModule,
    MatProgressBarModule,
    MatSnackBarModule,
  ],
})
export class BuscarClienteDialogComponent implements OnInit, OnDestroy {
  readonly pageSize = 20;
  clientes: ClienteConCredito[] = [];
  total = 0;
  page = 0;
  loading = false;
  searchControl = new FormControl('', { nonNullable: true });
  displayedColumns = ['nombre', 'ruc', 'telefono', 'credito', 'acciones'];

  private subs = new Subscription();
  /** Descarta respuestas viejas si el usuario siguió escribiendo. */
  private reqSeq = 0;

  constructor(
    public dialogRef: MatDialogRef<BuscarClienteDialogComponent>,
    private repositoryService: RepositoryService,
    private snackBar: MatSnackBar,
  ) {}

  ngOnInit(): void {
    this.subs.add(this.searchControl.valueChanges
      .pipe(debounceTime(300), distinctUntilChanged())
      .subscribe(() => { this.page = 0; this.cargar(); }));
    this.cargar();
  }

  ngOnDestroy(): void {
    this.subs.unsubscribe();
  }

  /** Enter o botón buscar: busca ya, sin esperar el debounce. */
  filtrar(): void {
    this.page = 0;
    this.cargar();
  }

  onPage(ev: PageEvent): void {
    this.page = ev.pageIndex;
    this.cargar();
  }

  async cargar(): Promise<void> {
    const seq = ++this.reqSeq;
    this.loading = true;
    try {
      const res = await firstValueFrom(this.repositoryService.getClientesPaginated({
        termino: this.searchControl.value.trim() || undefined,
        page: this.page,
        pageSize: this.pageSize,
        activo: true,
      }));
      if (seq !== this.reqSeq) return;
      this.clientes = res?.items || [];
      this.total = res?.total || 0;
    } catch (error) {
      if (seq !== this.reqSeq) return;
      console.error('Error buscando clientes:', error);
      this.clientes = [];
      this.total = 0;
      this.snackBar.open('No se pudo buscar clientes. Revisá la conexión con el servidor.', 'Cerrar', { duration: 4000 });
    } finally {
      if (seq === this.reqSeq) this.loading = false;
    }
  }

  nombreCliente(c: ClienteConCredito): string {
    const persona = [c.persona?.nombre, c.persona?.apellido].filter(Boolean).join(' ');
    return [persona, c.razon_social].filter(Boolean).join(' · ') || `CLIENTE #${c.id}`;
  }

  tieneCredito(c: ClienteConCredito): boolean {
    return c.creditoDisponible !== null && c.creditoDisponible !== undefined;
  }

  seleccionar(cliente: ClienteConCredito): void {
    this.dialogRef.close(cliente);
  }

  cancelar(): void {
    this.dialogRef.close(null);
  }
}
