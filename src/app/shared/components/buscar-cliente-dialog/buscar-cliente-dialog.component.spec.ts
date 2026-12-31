import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { MatDialogRef } from '@angular/material/dialog';
import { of, throwError } from 'rxjs';

import { RepositoryService } from 'src/app/database/repository.service';
import { BuscarClienteDialogComponent } from './buscar-cliente-dialog.component';

/**
 * El buscador ya no trae todos los clientes: busca en el servidor, pagina y muestra
 * el crédito disponible que calcula el backend (null = sin crédito).
 */
describe('BuscarClienteDialogComponent', () => {
  const ITEMS = [
    { id: 1, persona: { nombre: 'CARLOS', apellido: 'SOSA', telefono: '0981' }, credito: true, limite_credito: 100000, creditoDisponible: 0 },
    { id: 2, persona: { nombre: 'ZULMA' }, credito: true, limite_credito: 600000, creditoDisponible: 425000 },
    { id: 3, persona: { nombre: 'JUAN' }, credito: false, creditoDisponible: null },
  ];
  let repo: jasmine.SpyObj<RepositoryService>;
  let dialogRef: jasmine.SpyObj<MatDialogRef<BuscarClienteDialogComponent>>;

  beforeEach(() => {
    repo = jasmine.createSpyObj('RepositoryService', ['getClientesPaginated', 'getClientes']);
    repo.getClientesPaginated.and.returnValue(of({ items: ITEMS as any, total: 45 }));
    dialogRef = jasmine.createSpyObj('MatDialogRef', ['close']);
    TestBed.configureTestingModule({
      imports: [BuscarClienteDialogComponent, NoopAnimationsModule],
      providers: [
        { provide: RepositoryService, useValue: repo },
        { provide: MatDialogRef, useValue: dialogRef },
      ],
    });
  });

  it('carga la primera página de activos sin traer todos los clientes', fakeAsync(() => {
    const f = TestBed.createComponent(BuscarClienteDialogComponent);
    f.detectChanges();
    tick();
    expect(repo.getClientes).not.toHaveBeenCalled();
    expect(repo.getClientesPaginated).toHaveBeenCalledWith({ termino: undefined, page: 0, pageSize: 20, activo: true });
    expect(f.componentInstance.total).toBe(45);
    expect(f.componentInstance.clientes.length).toBe(3);
  }));

  it('busca en el servidor con el término (debounce) y vuelve a la página 0', fakeAsync(() => {
    const f = TestBed.createComponent(BuscarClienteDialogComponent);
    f.detectChanges();
    tick();
    f.componentInstance.onPage({ pageIndex: 2, pageSize: 20, length: 45 });
    tick();
    expect(repo.getClientesPaginated).toHaveBeenCalledWith(jasmine.objectContaining({ page: 2 }));
    f.componentInstance.searchControl.setValue(' sosa ');
    tick(300);
    expect(repo.getClientesPaginated).toHaveBeenCalledWith({ termino: 'sosa', page: 0, pageSize: 20, activo: true });
  }));

  it('muestra el crédito disponible y «—» sin crédito', fakeAsync(() => {
    const f = TestBed.createComponent(BuscarClienteDialogComponent);
    f.detectChanges();
    tick();
    f.detectChanges();
    const el: HTMLElement = f.nativeElement;
    const chips = Array.from(el.querySelectorAll('.credito-chip')).map((x) => x.textContent?.replace(/\s+/g, ' ').trim());
    expect(chips.length).toBe(2);
    expect(chips[1]).toContain('425,000');
    expect(el.querySelectorAll('.credito-chip.agotado').length).toBe(1);
    expect(el.querySelectorAll('.sin-credito').length).toBe(1);
  }));

  it('si la búsqueda falla deja la lista vacía sin romper', fakeAsync(() => {
    repo.getClientesPaginated.and.returnValue(throwError(() => new Error('rpc caído')));
    const f = TestBed.createComponent(BuscarClienteDialogComponent);
    f.detectChanges();
    tick(5000);
    expect(f.componentInstance.clientes).toEqual([]);
    expect(f.componentInstance.loading).toBeFalse();
  }));

  it('devuelve el cliente elegido', () => {
    const f = TestBed.createComponent(BuscarClienteDialogComponent);
    f.componentInstance.seleccionar(ITEMS[1] as any);
    expect(dialogRef.close).toHaveBeenCalledWith(ITEMS[1]);
  });
});
