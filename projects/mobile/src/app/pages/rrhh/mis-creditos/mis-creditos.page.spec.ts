import { TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { MisCreditosPage, porcentajeUsado, CreditoRedVM } from './mis-creditos.page';

/** PWA «Mis créditos» (#425): tarjeta por empresa, lista de compras y estado vacío. */
describe('MisCreditosPage', () => {
  const CREDITOS: CreditoRedVM[] = [{
    empresaParId: 1, empresa: 'BODEGA', limite: 300000, usado: 125000, disponible: 175000, cantidadCompras: 2,
    compras: [
      { uuid: 'a', comprobante: '1001', fecha: '2026-12-20T12:00:00-03:00', periodo: '2026-12', estado: 'VIGENTE', monto: 100000, pendiente: 100000 },
      { uuid: 'b', comprobante: null, fecha: '2026-12-10T12:00:00-03:00', periodo: '2026-12', estado: 'EN_RECLAMO', monto: 40000, pendiente: 25000 },
    ],
  }];
  let respuesta: any;
  let llamado: string[];

  beforeEach(() => {
    llamado = [];
    (window as any).api = { callIpc: (canal: string) => { llamado.push(canal); return Promise.resolve(respuesta); } };
    TestBed.configureTestingModule({ imports: [MisCreditosPage, NoopAnimationsModule] });
  });
  afterEach(() => { delete (window as any).api; });

  async function render(): Promise<HTMLElement> {
    const fx = TestBed.createComponent(MisCreditosPage);
    fx.detectChanges();
    await fx.whenStable();
    fx.detectChanges();
    return fx.nativeElement as HTMLElement;
  }

  it('muestra la tarjeta por empresa con límite, usado, disponible y las compras', async () => {
    respuesta = CREDITOS;
    const el = await render();
    expect(llamado).toEqual(['red-mis-creditos']);
    const txt = el.textContent || '';
    expect(txt).toContain('Crédito en BODEGA');
    expect(txt).toContain('175,000');
    expect(txt).toContain('Compras pendientes (2)');
    expect(txt).toContain('N.º 1001');
    expect(txt).toContain('En reclamo');
    expect(txt).toContain('de ₲ 40,000');
    expect(txt).toContain('saldo de referencia');
  });

  it('sin créditos muestra el estado vacío', async () => {
    respuesta = [];
    const el = await render();
    expect(el.textContent).toContain('Todavía no tenés crédito habilitado');
  });

  it('porcentajeUsado', () => {
    expect(porcentajeUsado({ limite: 300000, usado: 150000 })).toBe(50);
    expect(porcentajeUsado({ limite: 100000, usado: 120000 })).toBe(100);
    expect(porcentajeUsado({ limite: 0, usado: 0 })).toBe(0);
    expect(porcentajeUsado({ limite: 0, usado: 1 })).toBe(100);
  });
});
