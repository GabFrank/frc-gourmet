import { Component, Inject, OnInit, HostListener, ViewChild, ElementRef, AfterViewInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatDialogRef, MAT_DIALOG_DATA, MatDialogModule, MatDialog } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatDividerModule } from '@angular/material/divider';
import { MatTableModule } from '@angular/material/table';
import { MatMenuModule } from '@angular/material/menu';
import { MatTooltipModule } from '@angular/material/tooltip';
import { firstValueFrom } from 'rxjs';

import { RepositoryService } from '../../../database/repository.service';
import { esCajaCerrada, mensajeDeErrorCaja } from '../../utils/caja-error.util';
import { Venta, VentaEstado } from '../../../database/entities/ventas/venta.entity';
import { VentaItem, EstadoVentaItem } from '../../../database/entities/ventas/venta-item.entity';
import { Moneda } from '../../../database/entities/financiero/moneda.entity';
import { MonedaCambio } from '../../../database/entities/financiero/moneda-cambio.entity';
import { Caja } from '../../../database/entities/financiero/caja.entity';
import { FormasPago } from '../../../database/entities/compras/forma-pago.entity';
import { Pago } from '../../../database/entities/compras/pago.entity';
import { PagoEstado } from '../../../database/entities/compras/estado.enum';
import { PagoDetalle, TipoDetalle } from '../../../database/entities/compras/pago-detalle.entity';
import { AjusteCobrarDialogComponent } from './ajuste-cobrar-dialog.component';
import { EditDetalleDialogComponent } from './edit-detalle-dialog.component';
import { CobroPosDialogComponent, CobroPosDialogResult } from '../cobro-pos-dialog/cobro-pos-dialog.component';
import { ConfirmationDialogComponent } from '../confirmation-dialog/confirmation-dialog.component';
import { CobrarCreditoDialogComponent, CobrarCreditoDialogData } from './cobrar-credito-dialog.component';
import { CurrencyInputDirective } from '../../directives/currency-input.directive';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { Cliente } from '../../../database/entities/personas/cliente.entity';
import { CreateEditClienteDialogComponent } from '../../../pages/personas/clientes/create-edit-cliente-dialog/create-edit-cliente-dialog.component';
import { FacturarDialogComponent } from '../../../pages/facturacion/facturas/facturar-dialog/facturar-dialog.component';

export interface CobrarVentaDialogData {
  venta: Venta;
  items: VentaItem[];
  monedas: Moneda[];
  exchangeRates: MonedaCambio[];
  principalMoneda: Moneda;
  caja: Caja;
  /**
   * Costo del envío de un delivery. Es un cargo de la venta, no un ítem, así
   * que el llamador lo pasa aparte y acá se suma al total.
   *
   * Sin esto el envío NO se cobraba: el diálogo sumaba únicamente
   * `ítems − descuento` y el valor de la zona de entrega era decorativo.
   * Si no viene, se lee de `venta.costoDelivery`.
   */
  costoDelivery?: number;

  /**
   * Gate de "terminal ajena". Cuando esta caja se abrió en OTRA terminal, la
   * configuración del PdV decide por separado si acá se pueden registrar pagos
   * y si se puede finalizar la venta.
   *
   * `undefined` ⇒ permitido: el diálogo se abre desde dos lugares y ninguno
   * tenía estos campos antes.
   */
  puedeAgregarPagos?: boolean;
  puedeFinalizar?: boolean;
  /** Nombre de la terminal dueña de la caja, para explicar el bloqueo. */
  terminalDeLaCaja?: string;
}

interface DetalleRow {
  id: number;
  moneda: Moneda;
  formaPago: FormasPago;
  valor: number;
  tipo: TipoDetalle;
  tipoLabel: string;
  observacion?: string;
  valorDisplay: string; // pre-formatted: "PYG 40,000" or "USD 6.35"
  maquinaPosId?: number; // máquina POS elegida para esta línea (si la formaPago tiene maquinasPos)
  maquinaPosNombre?: string;
  /** Medio del pago con POS (QR / DEBITO / CREDITO): define la regla de acreditación (#320). */
  medioPos?: string;
  cuentaBancariaId?: number; // cuenta bancaria elegida (transferencia / PIX). Acreditacion instantanea.
  cuentaBancariaNombre?: string;
  /**
   * Ronda de cobro parcial que imputó esta línea. Si está seteada, la línea NO
   * se puede borrar suelta: deshacerla es anular la ronda, que además recomputa
   * la cobertura por ítem. El backend lo rechaza; acá se deshabilita el botón
   * para no ofrecer una acción que va a fallar.
   */
  cobroParcialId?: number | null;
  /** Pre-computado para el template (regla 4: sin funciones ni getters). */
  puedeEliminarse?: boolean;
  /** Cobro hecho con un POS integrado: el monto no se edita ni se duplica. */
  posIntentoId?: number | null;
}

/** Cobro con POS de esta venta que necesita atención (en curso, sin respuesta o aprobado sin registrar). */
interface PosPendienteRow {
  token: string;
  estado: string;
  maquinaPosId: number;
  monto: number;
  texto: string;
  esHuerfano: boolean;
}

interface ItemCobroRow {
  id: number;
  nombre: string;
  cantidad: number;
  netoBruto: number;      // precio con descuento propio, SIN descuento global
  cubierto: number;       // ya pagado en rondas previas (bruto)
  saldoItem: number;      // netoBruto - cubierto
  estado: 'PENDIENTE' | 'PARCIAL' | 'PAGADO';
  seleccionado: boolean;  // entra en la ronda actual
  brutoACobrar: number;   // cuánto de su saldo se cobra en esta ronda (input)
}

interface CurrencyDisplay {
  moneda: Moneda;
  total: number;
  saldo: number;
  vuelto: number;
  cotizacion: number;
  isPrincipal: boolean;
  totalDisplay: string;
  saldoDisplay: string;
  vueltoDisplay: string;
}

@Component({
  selector: 'app-cobrar-venta-dialog',
  templateUrl: './cobrar-venta-dialog.component.html',
  styleUrls: ['./cobrar-venta-dialog.component.scss'],
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    MatDialogModule,
    MatButtonModule,
    MatIconModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatDividerModule,
    MatTableModule,
    MatMenuModule,
    MatTooltipModule,
    MatSnackBarModule,
    MatAutocompleteModule,
    MatCheckboxModule,
    ReactiveFormsModule,
    CurrencyInputDirective,
  ],
})
export class CobrarVentaDialogComponent implements OnInit, AfterViewInit {
  // Valor siempre última (antes del menú): es lo que el cajero mira.
  readonly DISPLAY_COLUMNS = ['numero', 'moneda', 'formaPago', 'tipo', 'valor', 'actions'];

  @ViewChild('monedaSelect') monedaSelectRef!: ElementRef;
  @ViewChild('valorInputRef') valorInputRef!: ElementRef;
  @ViewChild('selectionPanel') selectionPanelRef?: ElementRef<HTMLElement>;

  // Selections
  selectedMoneda: Moneda | null = null;
  selectedFormaPago: FormasPago | null = null;
  selectedMaquinaPosId: number | null = null;
  /** Medio del pago con POS. Por defecto crédito; queda el último elegido en el diálogo. Nunca bloquea el cobro. */
  selectedMedioPos: 'QR' | 'DEBITO' | 'CREDITO' = 'CREDITO';
  readonly mediosPos: { valor: 'QR' | 'DEBITO' | 'CREDITO'; label: string }[] = [
    { valor: 'CREDITO', label: 'Crédito' },
    { valor: 'DEBITO', label: 'Débito' },
    { valor: 'QR', label: 'QR' },
  ];
  selectedCuentaBancariaId: number | null = null;
  // ── POS integrado ──
  /** La máquina elegida cobra por sistema: "Agregar" pasa a ser "Cobrar en POS". */
  maquinaSelIntegrada = false;
  maquinaSelNombre = '';
  escaneandoPos = false;
  codigoPosEscaneado = '';
  posPendientes: PosPendienteRow[] = [];
  private currentDeviceId: number | null = null;
  private cargaManualPosPendiente = false;
  valorInput = 0;
  observacionInput = '';

  // Data
  formasPago: FormasPago[] = [];
  detalleRows: DetalleRow[] = [];
  pago: Pago | null = null;

  // Pre-computed for template
  currencyDisplays: CurrencyDisplay[] = [];
  activeItems: VentaItem[] = [];
  subtotal = 0;
  /** Costo del envío del delivery, si la venta es de delivery. */
  costoDelivery = 0;
  /**
   * Último `venta.costoDelivery` leído del servidor. `null` hasta la primera
   * lectura: sirve para distinguir «el envío cambió por debajo» de «la venta
   * nunca tuvo la columna cargada», que son cosas distintas.
   */
  private envioServidor: number | null = null;
  descuentoTotal = 0;
  totalPrincipal = 0;
  saldoPrincipal = 0;
  vueltoPrincipal = 0;

  // ─── Cobro parcial por ítems ───────────────────────────────────────────
  itemsCobro: ItemCobroRow[] = [];
  // Tab del panel izquierdo: 'pagos' (default) | 'items' (cobro parcial).
  leftTab: 'pagos' | 'items' = 'pagos';
  // Estado de cobro ANTES de las líneas de esta sesión (base del factor).
  pendienteBrutoInicial = 0;
  saldoDineroInicial = 0;
  // IDs de PagoDetalle preexistentes (rondas previas) — para separar lo de esta ronda.
  private preexistingDetalleIds = new Set<number>();
  // Totales del panel de ítems (pre-computados para el template).
  brutoSeleccionado = 0;
  cashSugeridoRonda = 0;
  saldoTrasCobrar = 0;
  hayItemsPendientes = false;
  estadoDeudaBruta = 0;
  estadoTotalCubierto = 0;

  // Indicates if the current input line will be PAGO or VUELTO
  currentLineType: 'PAGO' | 'VUELTO' = 'PAGO';

  // Decimales de la moneda actualmente seleccionada (para appCurrencyInput)
  decimalesMoneda = 0;

  // Costo
  costoTotal = 0;
  showCosto = false;

  // División de cuenta
  divisionPersonas = 1;
  divisionValorDisplay = '';

  // State
  processing = false;
  addingLine = false;

  private formatValor(valor: number, moneda: Moneda): string {
    const dec = moneda.decimales || 0;
    return moneda.simbolo + ' ' + valor.toLocaleString('es-PY', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }

  // Pre-computed flags para el botón "Cobrar a crédito"
  canCobrarCredito = false;
  cobrarCreditoTooltip = '';

  // Cliente asignado a la venta + autocomplete para asignar / cambiar
  selectedCliente: Cliente | null = null;
  clienteControl = new FormControl<Cliente | string | null>(null);
  clientes: Cliente[] = [];
  filteredClientes: Cliente[] = [];
  clienteLabel = '';
  clienteChipColor: 'success' | 'info' = 'info';
  savingCliente = false;

  // ─── Gate de terminal ajena ─────────────────────────────────────────────
  // Pre-computados (nada de getters ni funciones en el template, regla 4).
  puedeAgregarPagos = true;
  puedeFinalizar = true;
  /** Texto del aviso superior. Vacío = no se muestra el banner. */
  avisoTerminal = '';
  tooltipAgregarPago = '';
  tooltipFinalizar = '';
  /** Ambos ejes bloqueados: el diálogo queda en modo consulta. */
  soloLectura = false;

  // `canFinalizar` / `canCobroParcial` eran getters usados en el template.
  // Pasan a propiedades recomputadas (mismo patrón que `canCobrarCredito`), que
  // es hacia donde el repo ya venía migrando, y además permite colgarles un
  // tooltip explicativo sin agregar más llamadas en el HTML.
  canFinalizar = false;
  canCobroParcial = false;

  constructor(
    public dialogRef: MatDialogRef<CobrarVentaDialogComponent>,
    @Inject(MAT_DIALOG_DATA) public data: CobrarVentaDialogData,
    private repositoryService: RepositoryService,
    private dialog: MatDialog,
    private snackBar: MatSnackBar,
  ) {}

  async ngOnInit(): Promise<void> {
    this.currentDeviceId = (window as any).api?.getDeviceId ? (window as any).api.getDeviceId() : null;
    this.aplicarGateTerminal();
    this.activeItems = this.data.items.filter(i => i.estado === EstadoVentaItem.ACTIVO);
    this.calculateTotals();
    await this.loadFormasPago();
    await this.loadExistingPago();
    await this.cargarPosPendientes();
    // Líneas ya persistidas = rondas previas. Base del factor de esta ronda.
    this.preexistingDetalleIds = new Set(this.detalleRows.map(r => r.id));
    this.saldoDineroInicial = this.saldoPrincipal;
    await this.loadEstadoCobro();
    await this.loadClientes();
    this.setupClienteAutocomplete();
    this.refreshClienteLabel();

    if (this.data.monedas.length > 0) {
      this.selectedMoneda = this.data.principalMoneda || this.data.monedas[0];
      this.autoFillValor();
    }
  }

  private async loadClientes(): Promise<void> {
    try {
      const list = await firstValueFrom(this.repositoryService.getClientes({ activo: true }));
      this.clientes = (list || []).map((c: any) => {
        c._label = this.clienteDisplayLabel(c);
        return c;
      });
      this.filteredClientes = this.clientes.slice(0, 50);
      // Si la venta ya tiene cliente, preseleccionar
      const c: any = this.data.venta?.cliente;
      if (c?.id) {
        const existente = this.clientes.find((x: any) => x.id === c.id) || c;
        this.selectedCliente = existente as Cliente;
      }
    } catch (e) {
      console.error('Error cargando clientes en cobrar-venta:', e);
    }
  }

  private clienteDisplayLabel(c: Cliente | null): string {
    if (!c) return '';
    const p: any = (c as any).persona;
    const apellido = p?.apellido ? ` ${p.apellido}` : '';
    const nombre = `${p?.nombre || ''}${apellido}`.trim();
    return nombre || (c as any).razon_social || `#${c.id}`;
  }

  private setupClienteAutocomplete(): void {
    this.clienteControl.valueChanges.subscribe((value) => {
      if (typeof value === 'string') {
        const filter = value.toUpperCase();
        this.filteredClientes = this.clientes
          .filter((c) => this.clienteDisplayLabel(c).toUpperCase().includes(filter))
          .slice(0, 50);
      } else {
        this.filteredClientes = this.clientes.slice(0, 50);
      }
    });
  }

  displayCliente = (c: any): string => (c && typeof c === 'object' ? this.clienteDisplayLabel(c) : '');

  private refreshClienteLabel(): void {
    if (this.selectedCliente) {
      this.clienteLabel = this.clienteDisplayLabel(this.selectedCliente);
      this.clienteChipColor = (this.selectedCliente as any).credito ? 'success' : 'info';
    } else {
      this.clienteLabel = '';
      this.clienteChipColor = 'info';
    }
    this.recomputeCobrarCredito();
  }

  async onClienteSelected(cliente: Cliente): Promise<void> {
    if (this.savingCliente || cliente?.id === (this.selectedCliente as any)?.id) return;
    this.savingCliente = true;
    try {
      await firstValueFrom(
        this.repositoryService.updateVenta(this.data.venta.id!, { cliente: { id: cliente.id! } as any }),
      );
      this.selectedCliente = cliente;
      (this.data.venta as any).cliente = cliente;
      this.snackBar.open(`Cliente asignado: ${this.clienteDisplayLabel(cliente)}`, 'Cerrar', { duration: 2000 });
      this.refreshClienteLabel();
      this.clienteControl.setValue(cliente, { emitEvent: false });
    } catch (e) {
      console.error('Error asignando cliente:', e);
      this.snackBar.open('Error al asignar cliente', 'Cerrar', { duration: 3000 });
    } finally {
      this.savingCliente = false;
    }
  }

  async clearCliente(): Promise<void> {
    if (!this.selectedCliente || this.savingCliente) return;
    this.savingCliente = true;
    try {
      await firstValueFrom(
        this.repositoryService.updateVenta(this.data.venta.id!, { cliente: null as any }),
      );
      this.selectedCliente = null;
      (this.data.venta as any).cliente = null;
      this.clienteControl.setValue('', { emitEvent: false });
      this.filteredClientes = this.clientes.slice(0, 50);
      this.snackBar.open('Cliente removido de la venta', 'Cerrar', { duration: 2000 });
      this.refreshClienteLabel();
    } catch (e) {
      console.error('Error removiendo cliente:', e);
      this.snackBar.open('Error al remover cliente', 'Cerrar', { duration: 3000 });
    } finally {
      this.savingCliente = false;
    }
  }

  abrirNuevoCliente(): void {
    const ref = this.dialog.open(CreateEditClienteDialogComponent, {
      width: '760px',
      maxHeight: '90vh',
      data: { cliente: null },
      disableClose: true,
    });
    ref.afterClosed().subscribe(async (result) => {
      if (result?.saved && result.cliente) {
        await this.loadClientes();
        const nuevo = this.clientes.find((c) => c.id === result.cliente.id) || result.cliente;
        if (nuevo) await this.onClienteSelected(nuevo as Cliente);
      }
    });
  }

  private async loadExistingPago(): Promise<void> {
    try {
      // Fetch venta fresh with pago relation
      const ventaFresh = await firstValueFrom(this.repositoryService.getVenta(this.data.venta.id));
      // El costo del envío se refresca acá aunque no sea una línea de pago: es
      // un cargo de la venta que otra pantalla puede mover con el diálogo
      // abierto (cambiar la zona, o convertir el pedido entre delivery y
      // retiro), y hasta ahora `ventaFresh` se traía entero y se descartaba
      // todo salvo `.pago`. El total se recalculaba una sola vez al abrir, así
      // que la venta se cerraba con el envío viejo — o sin cobrarlo.
      if (ventaFresh) {
        const envioFresco = Number((ventaFresh as any).costoDelivery ?? 0) || 0;
        // Se compara contra el ÚLTIMO valor leído del servidor, no contra
        // `this.costoDelivery`. El llamador puede haber pasado un envío que la
        // venta no tiene: los deliveries anteriores a la columna
        // `costoDelivery` lo derivan de la zona (`precioDelivery.valor`), y
        // pisarlo con el 0 de la primera lectura dejaría de cobrar el envío en
        // esos pedidos viejos. Lo que interesa es el CAMBIO, no el valor.
        if (this.envioServidor !== null && envioFresco !== this.envioServidor) {
          (this.data.venta as any).costoDelivery = envioFresco;
          this.data.costoDelivery = envioFresco;
          this.calculateTotals();
        }
        this.envioServidor = envioFresco;
      }
      if (ventaFresh?.pago?.id) {
        this.pago = ventaFresh.pago;
        const detalles = await firstValueFrom(this.repositoryService.getPagoDetalles(ventaFresh.pago.id));
        this.detalleRows = detalles
          .filter((d: any) => d.activo)
          .map((d: any) => {
            const moneda = d.moneda || this.data.principalMoneda;
            return {
              id: d.id,
              moneda,
              formaPago: d.formaPago || this.formasPago[0],
              valor: Number(d.valor),
              tipo: d.tipo as TipoDetalle,
              tipoLabel: d.tipo as string,
              observacion: d.observacion,
              valorDisplay: this.formatValor(Number(d.valor), moneda),
              // El destino de acreditación ahora se persiste. Antes se perdía al
              // recargar y la `AcreditacionPos` / la transferencia no se creaban
              // nunca, en silencio (el bloque que las genera no bloquea).
              maquinaPosId: d.maquinaPosId ?? undefined,
              medioPos: d.medioPos ?? undefined,
              cuentaBancariaId: d.cuentaBancariaId ?? undefined,
              cobroParcialId: d.cobroParcialId ?? null,
              puedeEliminarse: d.cobroParcialId == null,
              posIntentoId: d.posIntentoId ?? null,
            };
          });
        this.updateCurrencyDisplays();
        this.autoFillValor();
      }
    } catch (error) {
      console.error('Error loading existing pago:', error);
    }
  }

  ngAfterViewInit(): void {
    // Focus moneda select on open
    setTimeout(() => {
      const monedaEl = document.querySelector('.moneda-select .mat-mdc-select-trigger') as HTMLElement;
      if (monedaEl) monedaEl.focus();
    }, 300);
  }

  /**
   * Carga el estado de cobro por ítem (backend, en bruto) y arma el panel.
   * Los ítems pendientes/parciales quedan seleccionados por defecto con su saldo
   * → un cobro total no exige tocar el panel.
   */
  private async loadEstadoCobro(): Promise<void> {
    try {
      const estado: any = await firstValueFrom(this.repositoryService.getEstadoCobroVenta(this.data.venta.id));
      if (!estado) return;
      this.pendienteBrutoInicial = Number(estado.pendienteBruto || 0);
      this.estadoDeudaBruta = Number(estado.deudaBruta || 0);
      this.estadoTotalCubierto = Number(estado.totalCubierto || 0);
      const nombrePorId = new Map<number, { nombre: string; cantidad: number }>();
      for (const it of this.activeItems) {
        nombrePorId.set(it.id, {
          nombre: (it as any).ensambladoDescripcion || (it as any).producto?.nombre || `Ítem #${it.id}`,
          cantidad: Number(it.cantidad || 0),
        });
      }
      this.itemsCobro = (estado.items || []).map((e: any) => {
        const meta = nombrePorId.get(e.id) || { nombre: `Ítem #${e.id}`, cantidad: 0 };
        const netoBruto = Number(e.netoBruto || 0);
        const cubierto = Number(e.montoCubierto || 0);
        const saldoItem = Math.max(0, netoBruto - cubierto);
        const pendiente = e.estado !== 'PAGADO' && saldoItem > 0.5;
        return {
          id: e.id,
          nombre: meta.nombre,
          cantidad: meta.cantidad,
          netoBruto,
          cubierto,
          saldoItem,
          estado: e.estado,
          seleccionado: pendiente,
          brutoACobrar: pendiente ? saldoItem : 0,
        } as ItemCobroRow;
      });
      this.recomputeSeleccionItems();
    } catch (e) {
      console.error('Error cargando estado de cobro por ítems:', e);
    }
  }

  /** Factor de la ronda: dinero aún adeudado (antes de los pagos de esta sesión,
   *  incluyendo ajustes globales F9) / bruto pendiente inicial. */
  private computeFactorRonda(): number {
    if (this.pendienteBrutoInicial <= 0) return 1;
    let priorPaidNet = 0;
    let descuentos = 0;
    let aumentos = 0;
    for (const d of this.detalleRows) {
      const enPrincipal = this.convertToPrincipal(d.valor, d.moneda.id);
      if (d.tipo === TipoDetalle.DESCUENTO) descuentos += enPrincipal;
      else if (d.tipo === TipoDetalle.AUMENTO) aumentos += enPrincipal;
      else if (this.preexistingDetalleIds.has(d.id)) {
        if (d.tipo === TipoDetalle.PAGO) priorPaidNet += enPrincipal;
        else if (d.tipo === TipoDetalle.VUELTO) priorPaidNet -= enPrincipal;
      }
    }
    const totalDeuda = this.totalPrincipal + aumentos - descuentos;
    const saldoAntesRonda = totalDeuda - priorPaidNet;
    const factor = saldoAntesRonda / this.pendienteBrutoInicial;
    return factor > 0 ? factor : 1;
  }

  /** Cash neto (principal) cobrado en las líneas de ESTA sesión. */
  private computeCashRonda(): number {
    let cash = 0;
    for (const d of this.detalleRows) {
      if (this.preexistingDetalleIds.has(d.id)) continue;
      const enPrincipal = this.convertToPrincipal(d.valor, d.moneda.id);
      if (d.tipo === TipoDetalle.PAGO) cash += enPrincipal;
      else if (d.tipo === TipoDetalle.VUELTO) cash -= enPrincipal;
    }
    return cash;
  }

  /** Recalcula totales del panel de ítems (bruto seleccionado y cash sugerido). */
  recomputeSeleccionItems(): void {
    let bruto = 0;
    for (const it of this.itemsCobro) {
      if (it.seleccionado) {
        const v = Math.min(Math.max(0, Number(it.brutoACobrar) || 0), it.saldoItem);
        it.brutoACobrar = v;
        bruto += v;
      }
    }
    this.brutoSeleccionado = bruto;
    this.cashSugeridoRonda = Math.round(bruto * this.computeFactorRonda());
    this.saldoTrasCobrar = Math.max(0, this.pendienteBrutoInicial - bruto);
    this.hayItemsPendientes = this.itemsCobro.some(i => i.saldoItem > 0.5);
  }

  toggleItemCobro(it: ItemCobroRow): void {
    if (it.saldoItem <= 0.5) return;
    it.seleccionado = !it.seleccionado;
    it.brutoACobrar = it.seleccionado ? it.saldoItem : 0;
    this.recomputeSeleccionItems();
  }

  onBrutoACobrarChange(): void {
    this.recomputeSeleccionItems();
  }

  /** Precarga el input de valor con el cash sugerido para los ítems elegidos
   *  (en la moneda seleccionada, respetando el factor). */
  cobrarSeleccionados(): void {
    this.recomputeSeleccionItems();
    if (!this.selectedMoneda || this.cashSugeridoRonda <= 0) return;
    const enMoneda = this.convertFromPrincipal(this.cashSugeridoRonda, this.selectedMoneda.id);
    const dec = Number(this.selectedMoneda.decimales) || 0;
    this.valorInput = dec > 0 ? Math.round(enMoneda * Math.pow(10, dec)) / Math.pow(10, dec) : Math.round(enMoneda);
    this.currentLineType = 'PAGO';
    // Volver a Pagos para agregar/ver la línea con el valor ya cargado.
    this.leftTab = 'pagos';
  }

  /**
   * Construye las imputaciones item→bruto para una ronda, derivadas del cash real
   * cobrado (cash/factor) y distribuidas entre los ítems seleccionados (proporción
   * a lo que se pidió cobrar de cada uno, capado a su saldo). Así el bruto cubierto
   * siempre queda consistente con la plata (money = verdad).
   */
  private buildImputaciones(items: ItemCobroRow[], cashRonda: number, factor: number): Array<{ ventaItemId: number; brutoCubierto: number; cantidad?: number }> {
    const seleccion = items.filter(i => i.saldoItem > 0.5 && (i.brutoACobrar || 0) > 0);
    const pedidoTotal = seleccion.reduce((s, i) => s + Number(i.brutoACobrar || 0), 0);
    if (pedidoTotal <= 0) return [];
    const brutoTotalRonda = factor > 0 ? cashRonda / factor : pedidoTotal;
    const imps: Array<{ ventaItemId: number; brutoCubierto: number; cantidad?: number }> = [];
    for (const it of seleccion) {
      const proporcion = Number(it.brutoACobrar || 0) / pedidoTotal;
      let bruto = brutoTotalRonda * proporcion;
      if (bruto > it.saldoItem) bruto = it.saldoItem; // cap
      bruto = Math.round(bruto * 100) / 100;
      if (bruto > 0) imps.push({ ventaItemId: it.id, brutoCubierto: bruto });
    }
    return imps;
  }

  /** IDs de PagoDetalle PAGO/VUELTO creados en esta sesión (para taguear la ronda). */
  private roundPagoDetalleIds(): number[] {
    return this.detalleRows
      .filter(d => !this.preexistingDetalleIds.has(d.id) && (d.tipo === TipoDetalle.PAGO || d.tipo === TipoDetalle.VUELTO))
      .map(d => d.id);
  }

  private async loadFormasPago(): Promise<void> {
    this.formasPago = await firstValueFrom(this.repositoryService.getFormasPago());
    this.formasPago = this.formasPago.filter(fp => fp.activo);
    this.formasPago.sort((a, b) => a.orden - b.orden);
    if (this.formasPago.length > 0) {
      this.selectedFormaPago = this.formasPago.find(fp => fp.principal) || this.formasPago[0];
    }
    this.onFormaPagoChange();
  }

  // Cuando cambia la forma de pago, autoselecciona maquina POS / cuenta bancaria si solo hay 1
  onFormaPagoChange(): void {
    this.mostrarSelectorPos();
    const maquinas = this.maquinasPosDisponibles;
    // POS integrado: la máquina predeterminada de esta caja (dispositivo) gana.
    const deEstaCaja = this.currentDeviceId
      ? maquinas.filter((m: any) => m.dispositivo?.id === this.currentDeviceId)
        .sort((a: any, b: any) => String(a.nombre).localeCompare(String(b.nombre)))[0]
      : null;
    if (deEstaCaja) {
      this.selectedMaquinaPosId = deEstaCaja.id;
      this.aplicarMonedaDeMaquinaPos(deEstaCaja);
    } else if (maquinas.length === 1) {
      this.selectedMaquinaPosId = maquinas[0].id;
      this.aplicarMonedaDeMaquinaPos(maquinas[0]);
    } else {
      this.selectedMaquinaPosId = null;
    }
    this.actualizarMaquinaSel();

    const cuentas = this.cuentasBancariasDisponibles;
    if (cuentas.length === 1) {
      this.selectedCuentaBancariaId = cuentas[0].id;
      this.aplicarMonedaDeCuentaBancaria(cuentas[0]);
    } else {
      this.selectedCuentaBancariaId = null;
    }
  }

  onMedioPosSelected(medio: 'QR' | 'DEBITO' | 'CREDITO'): void {
    this.selectedMedioPos = medio;
  }

  onMaquinaPosSelected(mp: any): void {
    this.selectedMaquinaPosId = mp.id;
    this.aplicarMonedaDeMaquinaPos(mp);
    this.actualizarMaquinaSel();
    this.mostrarSelectorPos();
  }

  // ── POS integrado ──────────────────────────────────────────────────────

  private actualizarMaquinaSel(): void {
    const m: any = this.maquinasPosDisponibles.find((x: any) => x.id === this.selectedMaquinaPosId);
    this.maquinaSelIntegrada = !!m?.integracion;
    this.maquinaSelNombre = m?.nombre ?? '';
  }

  toggleEscaneoPos(): void {
    this.escaneandoPos = !this.escaneandoPos;
    this.codigoPosEscaneado = '';
    if (this.escaneandoPos) {
      setTimeout(() => (document.querySelector('.escaneo-pos input') as HTMLInputElement | null)?.focus(), 50);
    }
  }

  /** El lector manda el código y Enter: se resuelve recién ahí (sin filtrar al tipear). */
  async onCodigoPosEscaneado(): Promise<void> {
    const codigo = this.codigoPosEscaneado.trim();
    if (!codigo) return;
    const r = await firstValueFrom(this.repositoryService.getMaquinaPosPorCodigo(codigo)).catch(() => null);
    this.codigoPosEscaneado = '';
    if (!r?.ok) {
      this.snackBar.open(r?.mensaje || 'No se encontró ese POS', 'CERRAR', { duration: 4000 });
      return;
    }
    const id = r.maquina.id;
    // Si la forma de pago actual no usa ese POS, se pasa a la primera que sí.
    if (!this.maquinasPosDisponibles.some((m: any) => m.id === id)) {
      const forma = this.formasPago.find((fp: any) => (fp.maquinasPos || []).some((m: any) => m.id === id));
      if (!forma) {
        this.snackBar.open(`El POS ${r.maquina.nombre} no está habilitado en ninguna forma de pago`, 'CERRAR', { duration: 5000 });
        return;
      }
      this.selectedFormaPago = forma;
      this.onFormaPagoChange();
    }
    const mp = this.maquinasPosDisponibles.find((m: any) => m.id === id);
    if (mp) this.onMaquinaPosSelected(mp);
    this.escaneandoPos = false;
    this.snackBar.open(`POS ${r.maquina.nombre}`, undefined, { duration: 1500 });
  }

  /** Cobros con POS de esta venta que necesitan atención. */
  private async cargarPosPendientes(): Promise<void> {
    if (!this.data.venta?.id) return;
    try {
      const r = await firstValueFrom(this.repositoryService.posCobrosPendientesVenta(this.data.venta.id));
      const nombres = new Map<number, string>();
      for (const fp of this.formasPago as any[]) for (const m of fp.maquinasPos || []) nombres.set(m.id, m.nombre);
      this.posPendientes = (r?.ok ? r.intentos : []).map((i: any) => {
        const esHuerfano = i.estado === 'APROBADO';
        const monto = Number(i.monto).toLocaleString('es-PY');
        const pos = nombres.get(i.maquinaPosId) ?? 'POS';
        let texto = `Cobro en curso en ${pos} por ₲ ${monto}`;
        if (esHuerfano) texto = `Cobro aprobado en ${pos} por ₲ ${monto} sin registrar en la venta`;
        else if (i.estado === 'SIN_RESPUESTA') texto = `Cobro en ${pos} por ₲ ${monto} sin respuesta: puede haber cobrado`;
        return { token: i.token, estado: i.estado, maquinaPosId: i.maquinaPosId, monto: Number(i.monto), esHuerfano, texto };
      });
    } catch {
      this.posPendientes = [];
    }
  }

  private async asegurarPago(): Promise<void> {
    if (this.pago) return;
    this.pago = await firstValueFrom(this.repositoryService.createPago({
      estado: PagoEstado.ABIERTO,
      caja: this.data.caja,
      activo: true,
      ventaId: this.data.venta.id,
      validarDispositivoCaja: true,
    } as any));
    await firstValueFrom(this.repositoryService.updateVenta(this.data.venta.id, { pago: this.pago! }));
  }

  /** Abre el cobro con el POS; con la aprobación crea la línea (que nace del intento en el backend). */
  async cobrarEnPos(tokenExistente: string | null = null, maquinaPosId: number | null = null, montoExistente: number | null = null): Promise<void> {
    if (!this.puedeAgregarPagos || this.addingLine) return;
    const idMaquina = maquinaPosId ?? this.selectedMaquinaPosId;
    let maquina: any = null;
    let forma: any = null;
    for (const fp of this.formasPago as any[]) {
      const m = (fp.maquinasPos || []).find((x: any) => x.id === idMaquina);
      if (!m) continue;
      maquina = m;
      if (!forma || fp.id === this.selectedFormaPago?.id) forma = fp;
    }
    if (!maquina || !forma) {
      this.snackBar.open('Elegí la máquina POS', 'CERRAR', { duration: 3000 });
      return;
    }
    // El POS cobra en la moneda de la cuenta de la máquina (guaraníes). Si el cajero está en otra
    // moneda, se convierte con la cotización del cobro y se muestran los dos montos (D4).
    const monedaPos: any = maquina.cuentaBancaria?.moneda;
    let monto = Math.round(Number(this.valorInput) || 0);
    let conversion: { montoOrigen: number; monedaOrigenId: number; cotizacion: number; equivalencia: string } | null = null;
    if (!tokenExistente && monedaPos?.id && this.selectedMoneda && this.selectedMoneda.id !== monedaPos.id) {
      if (!this.tieneCotizacion(this.selectedMoneda.id) || !this.tieneCotizacion(monedaPos.id)) {
        this.snackBar.open(`No hay cotización de ${this.selectedMoneda.denominacion} para cobrar en el POS`, 'CERRAR', { duration: 5000 });
        return;
      }
      const enPrincipal = this.convertToPrincipal(Number(this.valorInput) || 0, this.selectedMoneda.id);
      monto = Math.round(monedaPos.id === this.data.principalMoneda?.id ? enPrincipal : this.convertFromPrincipal(enPrincipal, monedaPos.id));
      const origen = Number(this.valorInput) || 0;
      conversion = {
        montoOrigen: origen, monedaOrigenId: this.selectedMoneda.id,
        cotizacion: origen ? monto / origen : 0,
        equivalencia: `= ${origen.toLocaleString('es-PY')} ${this.selectedMoneda.simbolo}`,
      };
    }
    if (tokenExistente && montoExistente) monto = montoExistente;
    if (!tokenExistente && monto <= 0) return;
    this.addingLine = true;
    let manual = false;
    try {
      await this.asegurarPago();
      const ref = this.dialog.open(CobroPosDialogComponent, {
        width: '560px',
        data: {
          maquina: { id: maquina.id, nombre: maquina.nombre, integracion: maquina.integracion, permitirManualSiFalla: maquina.permitirManualSiFalla },
          monto, ventaId: this.data.venta.id, pagoId: this.pago?.id ?? null, medioElegido: this.selectedMedioPos,
          tokenExistente, equivalencia: conversion?.equivalencia ?? null,
          conversion: conversion ? { montoOrigen: conversion.montoOrigen, monedaOrigenId: conversion.monedaOrigenId, cotizacion: conversion.cotizacion } : null,
        },
      });
      const res: CobroPosDialogResult | null | undefined = await firstValueFrom(ref.afterClosed());
      if (res?.tipo === 'APROBADO' && res.intento) {
        await this.registrarLineaPos(res.intento.id, forma, maquina);
      } else if (res?.tipo === 'MANUAL') {
        manual = true;
      }
    } catch (error) {
      this.mostrarErrorCobro(error, 'No se pudo cobrar con el POS');
    } finally {
      this.addingLine = false;
      await this.cargarPosPendientes();
    }
    if (manual) {
      // El POS no respondió y la máquina permite la carga a mano: la línea de siempre, marcada.
      this.cargaManualPosPendiente = true;
      try {
        await this.addDetalle();
      } finally {
        this.cargaManualPosPendiente = false;
      }
    }
  }

  private async registrarLineaPos(posIntentoId: number, forma: any, maquina: any): Promise<void> {
    await this.asegurarPago();
    const linea: any = await firstValueFrom(this.repositoryService.createPagoDetalle({
      posIntentoId, pago: this.pago!, formaPago: forma, validarDispositivoCaja: true,
    } as any));
    if (this.detalleRows.some((d) => d.id === linea.id)) return;
    const moneda = linea.moneda || this.data.principalMoneda;
    this.detalleRows = [...this.detalleRows, {
      id: linea.id,
      puedeEliminarse: true,
      moneda,
      formaPago: linea.formaPago || forma,
      valor: Number(linea.valor),
      tipo: TipoDetalle.PAGO,
      tipoLabel: 'PAGO',
      observacion: linea.observacion,
      valorDisplay: this.formatValor(Number(linea.valor), moneda),
      maquinaPosId: maquina.id,
      maquinaPosNombre: maquina.nombre,
      medioPos: linea.medioPos ?? undefined,
      posIntentoId,
    }];
    this.observacionInput = '';
    this.updateCurrencyDisplays();
    this.autoFillValor();
  }

  async atenderPosPendiente(p: PosPendienteRow): Promise<void> {
    if (!p.esHuerfano) {
      await this.cobrarEnPos(p.token, p.maquinaPosId, p.monto);
      return;
    }
    // Aprobado sin línea: se registra en esta venta.
    const forma: any = (this.formasPago as any[]).find((fp) => (fp.maquinasPos || []).some((m: any) => m.id === p.maquinaPosId));
    if (!forma) {
      this.snackBar.open('Ninguna forma de pago usa ese POS', 'CERRAR', { duration: 4000 });
      return;
    }
    const maquina = forma.maquinasPos.find((m: any) => m.id === p.maquinaPosId);
    try {
      const r = await firstValueFrom(this.repositoryService.posCobroEstado(p.token));
      if (r?.ok) await this.registrarLineaPos(r.intento.id, forma, maquina);
    } catch (error) {
      this.mostrarErrorCobro(error, 'No se pudo registrar el cobro');
    }
    await this.cargarPosPendientes();
  }

  /** Con máquina POS + medio el panel derecho no entra entero: lo baja para que se vean (#320). */
  private mostrarSelectorPos(): void {
    setTimeout(() => {
      const el = this.selectionPanelRef?.nativeElement;
      if (el && this.muestraSelectorMaquinaPos) el.querySelector('.medio-buttons')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  }

  onCuentaBancariaSelected(cb: any): void {
    this.selectedCuentaBancariaId = cb.id;
    this.aplicarMonedaDeCuentaBancaria(cb);
  }

  // Cambia la moneda seleccionada para que coincida con la de la cuenta bancaria de la maquina POS.
  // Busca la moneda en la lista habilitada (data.monedas); si no esta, deja la actual.
  private aplicarMonedaDeMaquinaPos(mp: any): void {
    const monedaId = mp?.cuentaBancaria?.moneda?.id;
    if (!monedaId) return;
    const m = this.data.monedas.find(x => x.id === monedaId);
    if (m) {
      this.selectedMoneda = m;
      this.autoFillValor();
    }
  }

  private aplicarMonedaDeCuentaBancaria(cb: any): void {
    const monedaId = cb?.moneda?.id;
    if (!monedaId) return;
    const m = this.data.monedas.find(x => x.id === monedaId);
    if (m) {
      this.selectedMoneda = m;
      this.autoFillValor();
    }
  }

  get maquinasPosDisponibles(): any[] {
    return (this.selectedFormaPago as any)?.maquinasPos || [];
  }

  get cuentasBancariasDisponibles(): any[] {
    return (this.selectedFormaPago as any)?.cuentasBancarias || [];
  }

  get requiereSeleccionMaquinaPos(): boolean {
    return this.maquinasPosDisponibles.length >= 2;
  }

  get requiereSeleccionCuentaBancaria(): boolean {
    return this.cuentasBancariasDisponibles.length >= 2;
  }

  get muestraSelectorMaquinaPos(): boolean {
    return this.maquinasPosDisponibles.length >= 1;
  }

  get muestraSelectorCuentaBancaria(): boolean {
    return this.cuentasBancariasDisponibles.length >= 1;
  }

  private calculateTotals(): void {
    this.subtotal = 0;
    this.descuentoTotal = 0;

    // Number() en cada término, no por prolijidad: `precioVentaUnitario`,
    // `precioAdicionales` y `cantidad` son `decimal` y en Postgres llegan como
    // STRING. `"150000.00" + "5000.00"` concatena, y el producto termina en
    // NaN: verificado contra un Postgres real, el subtotal de cualquier ítem
    // con adicionales daba NaN en modo servidor.
    for (const item of this.activeItems) {
      const cantidad = Number(item.cantidad) || 0;
      const unitario = Number(item.precioVentaUnitario) || 0;
      const adicionales = Number(item.precioAdicionales) || 0;
      this.subtotal += (unitario + adicionales) * cantidad;
      this.descuentoTotal += (Number(item.descuentoUnitario) || 0) * cantidad;
    }

    // Costo del envío (delivery). `costoDelivery` es `decimal` → string en
    // Postgres: sin el Number() se concatenaría en vez de sumarse.
    this.costoDelivery = Number(
      this.data.costoDelivery ?? (this.data.venta as any)?.costoDelivery ?? 0,
    ) || 0;

    this.totalPrincipal = this.subtotal - this.descuentoTotal + this.costoDelivery;

    // Calcular costo total
    this.costoTotal = 0;
    for (const item of this.activeItems) {
      this.costoTotal += (Number(item.precioCostoUnitario) || 0) * (Number(item.cantidad) || 0);
    }

    this.updateCurrencyDisplays();
  }

  private getExchangeRate(monedaId: number): number {
    if (this.data.principalMoneda && monedaId === this.data.principalMoneda.id) {
      return 1;
    }
    // Aceptamos rate en cualquier sentido. compraLocal expresa cuántos
    // PRINCIPAL vale 1 OTRA, así que la fórmula es la misma en ambos casos.
    const rate = this.data.exchangeRates.find(
      r =>
        (r.monedaOrigen?.id === this.data.principalMoneda?.id && r.monedaDestino?.id === monedaId) ||
        (r.monedaOrigen?.id === monedaId && r.monedaDestino?.id === this.data.principalMoneda?.id)
    );
    return rate?.compraLocal || 1;
  }

  /** Hay cotización real (no el 1 por defecto de `getExchangeRate`). */
  private tieneCotizacion(monedaId: number): boolean {
    if (this.data.principalMoneda && monedaId === this.data.principalMoneda.id) return true;
    return this.data.exchangeRates.some(
      r => ((r.monedaOrigen?.id === this.data.principalMoneda?.id && r.monedaDestino?.id === monedaId)
        || (r.monedaOrigen?.id === monedaId && r.monedaDestino?.id === this.data.principalMoneda?.id)) && Number(r.compraLocal) > 0,
    );
  }

  private convertToPrincipal(valor: number, monedaId: number): number {
    const rate = this.getExchangeRate(monedaId);
    return valor * rate;
  }

  private convertFromPrincipal(principalAmount: number, monedaId: number): number {
    const rate = this.getExchangeRate(monedaId);
    return rate !== 0 ? principalAmount / rate : 0;
  }

  /**
   * Tolerancia de redondeo (en moneda principal) para dar por cuadrado el cobro.
   * Es el valor en principal de UNA unidad mínima de la moneda con la que se paga
   * (ej. 0,01 R$ = 10,9 Gs): como no se puede pagar menos que eso, un residuo por
   * debajo se considera 0. Se toma el mayor entre las monedas usadas en el cobro.
   * Sin pagos → 0 (no se tolera nada, sigue exigiendo pagar).
   */
  private toleranciaRedondeoPrincipal(): number {
    const hayPago = this.detalleRows.some(d => d.tipo === TipoDetalle.PAGO);
    if (!hayPago) return 0;
    let tol = 0;
    for (const d of this.detalleRows) {
      const dec = Number(d.moneda?.decimales) || 0;
      const rate = this.getExchangeRate(d.moneda.id);
      const unidadMinimaEnPrincipal = Math.pow(10, -dec) * rate;
      if (unidadMinimaEnPrincipal > tol) tol = unidadMinimaEnPrincipal;
    }
    return tol;
  }

  private updateCurrencyDisplays(): void {
    let totalPagadoPrincipal = 0;
    let totalDescuentoPrincipal = 0;
    let totalAumentoPrincipal = 0;
    let totalVueltoPrincipal = 0;
    for (const d of this.detalleRows) {
      if (d.tipo === TipoDetalle.PAGO) {
        totalPagadoPrincipal += this.convertToPrincipal(d.valor, d.moneda.id);
      } else if (d.tipo === TipoDetalle.DESCUENTO) {
        totalDescuentoPrincipal += this.convertToPrincipal(d.valor, d.moneda.id);
      } else if (d.tipo === TipoDetalle.AUMENTO) {
        totalAumentoPrincipal += this.convertToPrincipal(d.valor, d.moneda.id);
      } else if (d.tipo === TipoDetalle.VUELTO) {
        totalVueltoPrincipal += this.convertToPrincipal(d.valor, d.moneda.id);
      }
    }

    // Lo que se debe = total + aumentos - descuentos
    const totalDeuda = this.totalPrincipal + totalAumentoPrincipal - totalDescuentoPrincipal;
    // Lo que se recibió neto = pagos - vueltos
    const totalRecibidoNeto = totalPagadoPrincipal - totalVueltoPrincipal;

    // Tolerancia de redondeo por conversión de moneda: al pagar en una moneda con
    // decimales (ej. Real/Dólar), el monto convertido a la principal casi nunca
    // cae exacto sobre el total en guaraníes (ej. R$ 50,73 = 55.295,7 → faltan
    // ~4 Gs). Como no se puede pagar menos de una unidad mínima de esa moneda, se
    // tolera un residuo menor a esa unidad (0,01 R$ ≈ 10,9 Gs) y se considera
    // cuadrado — así no hace falta agregar un "aumento" de 2/4/8 Gs a mano.
    const decPrincipal = Number(this.data.principalMoneda?.decimales) || 0;
    const factor = Math.pow(10, decPrincipal);
    let saldoNeto = totalDeuda - totalRecibidoNeto;
    const tolerancia = this.toleranciaRedondeoPrincipal();
    if (Math.abs(saldoNeto) <= tolerancia + 1e-6) {
      saldoNeto = 0;
    } else {
      saldoNeto = Math.round(saldoNeto * factor) / factor;
    }

    this.saldoPrincipal = saldoNeto > 0 ? saldoNeto : 0;
    this.vueltoPrincipal = saldoNeto < 0 ? Math.abs(saldoNeto) : 0;

    this.recomputeCobrarCredito();

    this.currencyDisplays = this.data.monedas.map(moneda => {
      const rate = this.getExchangeRate(moneda.id);
      const isPrincipal = this.data.principalMoneda?.id === moneda.id;
      const total = isPrincipal ? this.totalPrincipal : this.convertFromPrincipal(this.totalPrincipal, moneda.id);
      const saldo = isPrincipal ? this.saldoPrincipal : this.convertFromPrincipal(this.saldoPrincipal, moneda.id);
      const vuelto = isPrincipal ? this.vueltoPrincipal : this.convertFromPrincipal(this.vueltoPrincipal, moneda.id);
      const dec = moneda.decimales || 0;
      const fmt = (v: number) => v.toLocaleString('es-PY', { minimumFractionDigits: dec, maximumFractionDigits: dec });
      return {
        moneda, total, saldo, vuelto, cotizacion: rate, isPrincipal,
        totalDisplay: fmt(total),
        saldoDisplay: fmt(saldo),
        vueltoDisplay: fmt(vuelto),
      };
    });

    // Único punto por el que pasan todos los cambios de líneas y de saldo, así
    // que es donde se recalculan los habilitadores de los botones de cierre.
    this.recomputeAcciones();
  }

  autoFillValor(): void {
    if (!this.selectedMoneda) return;
    const dec = Number(this.selectedMoneda.decimales);
    this.decimalesMoneda = Number.isFinite(dec) ? dec : 0;
    const display = this.currencyDisplays.find(cd => cd.moneda.id === this.selectedMoneda!.id);
    if (!display) return;

    if (this.saldoPrincipal > 0) {
      // Still owed — pre-fill with saldo as PAGO
      this.valorInput = display.isPrincipal ? Math.round(display.saldo) : Math.round(display.saldo * 100) / 100;
      this.currentLineType = 'PAGO';
    } else if (this.vueltoPrincipal > 0) {
      // Overpaid — pre-fill with vuelto as VUELTO
      this.valorInput = display.isPrincipal ? Math.round(display.vuelto) : Math.round(display.vuelto * 100) / 100;
      this.currentLineType = 'VUELTO';
    } else {
      this.valorInput = 0;
      this.currentLineType = 'PAGO';
    }
  }

  // --- Form navigation ---

  onMonedaSelectEnter(): void {
    // Move focus to forma pago select
    const fpEl = document.querySelector('.fp-select .mat-mdc-select-trigger') as HTMLElement;
    if (fpEl) fpEl.focus();
  }

  onFpSelectEnter(): void {
    // Move focus to valor input and select all
    this.focusValorInput();
  }

  focusValorInput(): void {
    setTimeout(() => {
      if (this.valorInputRef?.nativeElement) {
        this.valorInputRef.nativeElement.focus();
        this.valorInputRef.nativeElement.select();
      }
    }, 50);
  }

  onValorEnter(): void {
    this.addDetalle();
  }

  onMonedaChange(): void {
    this.autoFillValor();
  }

  // --- Payment line management ---

  async addDetalle(): Promise<void> {
    if (!this.puedeAgregarPagos) return;
    if (!this.selectedMoneda || !this.selectedFormaPago || this.valorInput <= 0 || this.addingLine) return;

    const tipo = this.currentLineType === 'VUELTO' ? TipoDetalle.VUELTO : TipoDetalle.PAGO;

    // Si la formaPago tiene maquinasPos vinculadas y no se eligió una, bloquear
    if (tipo === TipoDetalle.PAGO && this.maquinasPosDisponibles.length > 0 && !this.selectedMaquinaPosId) {
      if (this.maquinasPosDisponibles.length === 1) {
        this.selectedMaquinaPosId = this.maquinasPosDisponibles[0].id;
      } else {
        return;
      }
    }

    // Si la formaPago tiene cuentasBancarias vinculadas y no se eligió una, bloquear
    if (tipo === TipoDetalle.PAGO && this.cuentasBancariasDisponibles.length > 0 && !this.selectedCuentaBancariaId) {
      if (this.cuentasBancariasDisponibles.length === 1) {
        this.selectedCuentaBancariaId = this.cuentasBancariasDisponibles[0].id;
      } else {
        return;
      }
    }

    // POS integrado: la línea la crea el cobro aprobado, no el cajero.
    this.actualizarMaquinaSel();
    if (tipo === TipoDetalle.PAGO && this.maquinaSelIntegrada && !this.cargaManualPosPendiente) {
      await this.cobrarEnPos();
      return;
    }

    this.addingLine = true;
    const descripcion = tipo === TipoDetalle.VUELTO ? 'VUELTO' : 'COBRO DE VENTA';

    try {
      if (!this.pago) {
        this.pago = await firstValueFrom(this.repositoryService.createPago({
          estado: PagoEstado.ABIERTO,
          caja: this.data.caja,
          activo: true,
          // `this.data.caja` es la caja del PdV, que NO siempre es la de la
          // venta (un delivery pendiente de otro turno, una cuenta de mesa de la
          // caja anterior). Con `ventaId` el backend resuelve la caja desde la
          // venta y descarta la del payload: es lo que impide que un cobro
          // termine imputado al arqueo equivocado.
          ventaId: this.data.venta.id,
          // El backend valida que este dispositivo sea el dueño de la caja.
          // Si no lo es, rechaza el cobro (COBRO_NO_PERMITIDO_EN_ESTE_DISPOSITIVO).
          validarDispositivoCaja: true,
        } as any));
        // Vincular pago a venta inmediatamente
        await firstValueFrom(this.repositoryService.updateVenta(this.data.venta.id, {
          pago: this.pago!,
        }));
      }

      const obs = this.observacionInput.trim().toUpperCase() || undefined;
      const detalle = await firstValueFrom(this.repositoryService.createPagoDetalle({
        valor: this.valorInput,
        descripcion,
        tipo,
        pago: this.pago!,
        moneda: this.selectedMoneda,
        formaPago: this.selectedFormaPago,
        activo: true,
        observacion: obs,
        // El destino de la acreditación se persiste: al reabrir el diálogo (o al
        // finalizar desde otra terminal) tiene que seguir estando, si no la
        // AcreditacionPos / la transferencia no se generan nunca.
        maquinaPosId: tipo === TipoDetalle.PAGO ? (this.selectedMaquinaPosId || null) : null,
        medioPos: tipo === TipoDetalle.PAGO && this.selectedMaquinaPosId ? this.selectedMedioPos : null,
        cuentaBancariaId: tipo === TipoDetalle.PAGO ? (this.selectedCuentaBancariaId || null) : null,
        // El backend valida que esta terminal pueda registrar pagos en la caja.
        validarDispositivoCaja: true,
        // POS integrado que no respondió: carga a mano (el backend exige que la máquina lo permita).
        cargaManualPos: this.cargaManualPosPendiente || undefined,
      } as any));

      const maquinaSeleccionada = this.maquinasPosDisponibles.find(m => m.id === this.selectedMaquinaPosId);
      const cuentaSeleccionada = this.cuentasBancariasDisponibles.find(c => c.id === this.selectedCuentaBancariaId);

      this.detalleRows = [...this.detalleRows, {
        id: detalle.id,
        puedeEliminarse: true,
        moneda: this.selectedMoneda,
        formaPago: this.selectedFormaPago,
        valor: this.valorInput,
        tipo,
        tipoLabel: this.currentLineType,
        observacion: obs,
        valorDisplay: this.formatValor(this.valorInput, this.selectedMoneda),
        maquinaPosId: tipo === TipoDetalle.PAGO ? (this.selectedMaquinaPosId || undefined) : undefined,
        maquinaPosNombre: tipo === TipoDetalle.PAGO ? (maquinaSeleccionada?.nombre || undefined) : undefined,
        medioPos: tipo === TipoDetalle.PAGO && this.selectedMaquinaPosId ? this.selectedMedioPos : undefined,
        cuentaBancariaId: tipo === TipoDetalle.PAGO ? (this.selectedCuentaBancariaId || undefined) : undefined,
        cuentaBancariaNombre: tipo === TipoDetalle.PAGO ? (cuentaSeleccionada?.nombre || undefined) : undefined,
      }];

      this.observacionInput = '';
      this.updateCurrencyDisplays();
      this.autoFillValor();

      // Focus back to moneda select for next line
      setTimeout(() => {
        const monedaEl = document.querySelector('.moneda-select .mat-mdc-select-trigger') as HTMLElement;
        if (monedaEl) monedaEl.focus();
      }, 100);
    } catch (error) {
      console.error('Error al agregar línea de pago:', error);
      this.mostrarErrorCobro(error, 'No se pudo agregar la línea de pago');
    } finally {
      this.addingLine = false;
    }
  }

  async deleteDetalle(row: DetalleRow): Promise<void> {
    if (!this.puedeAgregarPagos) return;
    if (row.puedeEliminarse === false) return;
    if (row.posIntentoId) {
      const ok = await firstValueFrom(this.dialog.open(ConfirmationDialogComponent, {
        width: '440px',
        data: {
          title: 'Quitar cobro con POS',
          message: 'Se quita la línea, pero el cobro en el POS NO se anula: queda pendiente en «Cobros con POS» para anularlo o volver a registrarlo.',
          confirmText: 'Quitar',
          cancelText: 'Volver',
        },
      }).afterClosed());
      if (!ok) return;
    }
    try {
      await firstValueFrom(this.repositoryService.deletePagoDetalle(row.id));
      this.detalleRows = this.detalleRows.filter(d => d.id !== row.id);
      this.updateCurrencyDisplays();
      this.autoFillValor();
      if (row.posIntentoId) await this.cargarPosPendientes();
    } catch (error) {
      console.error('Error al eliminar línea de pago:', error);
      this.mostrarErrorCobro(error, 'No se pudo eliminar la línea de pago');
    }
  }

  editObservacion(row: DetalleRow): void {
    if (!this.puedeAgregarPagos) return;
    const dialogRef = this.dialog.open(EditDetalleDialogComponent, {
      width: '400px',
      data: { modo: 'observacion', observacionActual: row.observacion },
    });
    dialogRef.afterClosed().subscribe(async (result: any) => {
      if (result === null || result === undefined) return;
      row.observacion = result.observacion || undefined;
      await firstValueFrom(this.repositoryService.updatePagoDetalle(row.id, { observacion: result.observacion || '' }));
      this.detalleRows = [...this.detalleRows];
    });
  }

  async duplicarDetalle(row: DetalleRow): Promise<void> {
    if (!this.puedeAgregarPagos) return;
    if (!this.pago) return;
    if (row.posIntentoId) {
      this.snackBar.open('Un cobro con POS no se duplica: cobrá de nuevo en el POS', 'CERRAR', { duration: 4000 });
      return;
    }
    try {
      const detalle = await firstValueFrom(this.repositoryService.createPagoDetalle({
        valor: row.valor,
        descripcion: row.tipo === TipoDetalle.VUELTO ? 'VUELTO' : 'COBRO DE VENTA',
        tipo: row.tipo,
        pago: this.pago!,
        moneda: row.moneda,
        formaPago: row.formaPago,
        activo: true,
        observacion: row.observacion,
        maquinaPosId: row.maquinaPosId ?? null,
        medioPos: row.medioPos ?? null,
        cuentaBancariaId: row.cuentaBancariaId ?? null,
        validarDispositivoCaja: true,
      } as any));
      this.detalleRows = [...this.detalleRows, {
        ...row,
        id: detalle.id,
        cobroParcialId: null,
        puedeEliminarse: true,
      }];
      this.updateCurrencyDisplays();
      this.autoFillValor();
    } catch (error) {
      console.error('Error al duplicar detalle:', error);
      this.mostrarErrorCobro(error, 'No se pudo duplicar la línea de pago');
    }
  }

  editValor(row: DetalleRow): void {
    if (!this.puedeAgregarPagos) return;
    if (row.posIntentoId) {
      this.snackBar.open('El monto de un cobro con POS no se edita', 'CERRAR', { duration: 4000 });
      return;
    }
    const dialogRef = this.dialog.open(EditDetalleDialogComponent, {
      width: '400px',
      data: { modo: 'valor', valorActual: row.valor, monedaSimbolo: row.moneda.simbolo },
    });
    dialogRef.afterClosed().subscribe(async (result: any) => {
      if (result === null || result === undefined) return;
      row.valor = result.valor;
      row.valorDisplay = this.formatValor(result.valor, row.moneda);
      await firstValueFrom(this.repositoryService.updatePagoDetalle(row.id, { valor: result.valor }));
      this.detalleRows = [...this.detalleRows];
      this.updateCurrencyDisplays();
      this.autoFillValor();
    });
  }

  openAjusteDialog(): void {
    // Un descuento/aumento es una línea de pago más: mismo gate. Era el agujero
    // más grande del gate por terminal — este camino creaba el `Pago` sin el
    // flag `validarDispositivoCaja`, así que servía para saltearlo por completo.
    if (!this.puedeAgregarPagos) return;
    // Siempre trabajar en moneda principal para ajustes
    const monedaPrincipal = this.data.principalMoneda;
    if (!monedaPrincipal) return;

    // Pre-determinar tipo según saldo
    const tipoSugerido: 'descuento' | 'aumento' = this.saldoPrincipal > 0 ? 'descuento' : 'aumento';
    // Pre-cargar valor con el saldo/vuelto restante en moneda principal
    const valorSugerido = this.saldoPrincipal > 0 ? this.saldoPrincipal : this.vueltoPrincipal;

    const dialogRef = this.dialog.open(AjusteCobrarDialogComponent, {
      width: '400px',
      data: {
        total: this.totalPrincipal,
        moneda: monedaPrincipal,
        tipoSugerido,
        valorSugerido,
        costoTotal: this.costoTotal,
      },
    });

    dialogRef.afterClosed().subscribe(async (result: any) => {
      if (!result) return;

      const tipo = result.valor >= 0 ? TipoDetalle.DESCUENTO : TipoDetalle.AUMENTO;
      const valor = Math.abs(result.valor);
      const descripcion = result.motivo || (tipo === TipoDetalle.DESCUENTO ? 'DESCUENTO' : 'AUMENTO/REDONDEO');
      const fpPrincipal = this.formasPago.find(fp => fp.principal) || this.selectedFormaPago || this.formasPago[0];

      try {
        if (!this.pago) {
          this.pago = await firstValueFrom(this.repositoryService.createPago({
            estado: PagoEstado.ABIERTO,
            caja: this.data.caja,
            activo: true,
            // Ídem `agregarLinea`: la caja del Pago la decide la venta.
            ventaId: this.data.venta.id,
            validarDispositivoCaja: true,
          } as any));
          await firstValueFrom(this.repositoryService.updateVenta(this.data.venta.id, {
            pago: this.pago!,
          }));
        }

        const detalle = await firstValueFrom(this.repositoryService.createPagoDetalle({
          valor,
          descripcion,
          tipo,
          pago: this.pago!,
          moneda: monedaPrincipal,
          formaPago: fpPrincipal!,
          activo: true,
          validarDispositivoCaja: true,
        } as any));

        this.detalleRows = [...this.detalleRows, {
          id: detalle.id,
          puedeEliminarse: true,
          moneda: monedaPrincipal,
          formaPago: fpPrincipal!,
          valor,
          tipo,
          tipoLabel: tipo === TipoDetalle.DESCUENTO ? 'DESCUENTO' : 'AUMENTO',
          valorDisplay: this.formatValor(valor, monedaPrincipal),
        }];

        this.updateCurrencyDisplays();
        this.autoFillValor();
      } catch (error) {
        console.error('Error al agregar ajuste:', error);
        this.mostrarErrorCobro(error, 'No se pudo registrar el ajuste');
      }
    });
  }

  // --- División de cuenta ---

  recalcularDivision(): void {
    if (this.divisionPersonas <= 1) {
      this.divisionValorDisplay = '';
      return;
    }
    const valorPorPersona = this.totalPrincipal / this.divisionPersonas;
    const dec = this.data.principalMoneda?.decimales || 0;
    this.divisionValorDisplay = this.data.principalMoneda?.simbolo + ' ' +
      valorPorPersona.toLocaleString('es-PY', { minimumFractionDigits: dec, maximumFractionDigits: dec });

    // Auto-llenar el input con el valor por persona
    if (this.selectedMoneda?.id === this.data.principalMoneda?.id) {
      this.valorInput = Math.round(valorPorPersona);
      this.currentLineType = 'PAGO';
    }
  }

  // --- Ver costo ---

  toggleCosto(): void {
    if (this.showCosto) {
      this.showCosto = false;
      return;
    }
    // Pedir credenciales para mostrar costo
    const dialogRef = this.dialog.open(EditDetalleDialogComponent, {
      width: '400px',
      data: { modo: 'password' },
    });
    dialogRef.afterClosed().subscribe(async (result: any) => {
      console.log('Auth dialog result:', result);
      if (!result?.nickname || !result?.password) return;
      try {
        const validationResult = await firstValueFrom(this.repositoryService.validateCredentials({
          nickname: result.nickname,
          password: result.password,
        }));
        console.log('Validation result:', validationResult);
        if (validationResult?.success) {
          this.showCosto = true;
        }
      } catch (error) {
        console.error('Error validating credentials:', error);
      }
    });
  }

  // --- Finalize ---

  /**
   * Recalcula los habilitadores de los botones de cierre.
   *
   * Se llama desde `calculateTotals()` (que es lo que corre después de cada
   * cambio de líneas) y desde `aplicarGateTerminal()`.
   */
  /**
   * `processing` deshabilita los botones de cierre. Antes eran getters y se
   * reevaluaban solos; como propiedades hay que recomputar al tocarlo.
   */
  private setProcessing(v: boolean): void {
    this.processing = v;
    this.recomputeAcciones();
  }

  private recomputeAcciones(): void {
    this.recomputeCobrarCredito();
    // Saldo en 0: pagado completo y sin vuelto pendiente de resolver.
    this.canFinalizar = this.detalleRows.length > 0
      && this.saldoPrincipal <= 0
      && this.vueltoPrincipal === 0
      && !this.processing
      && this.puedeFinalizar;

    this.canCobroParcial = this.detalleRows.length > 0
      && this.saldoPrincipal > 0
      && !this.processing
      && this.puedeAgregarPagos;
  }

  /**
   * Traduce el gate de terminal ajena que mandó el llamador a los flags y
   * textos que usa el template.
   *
   * `undefined ⇒ true`: el diálogo se abre desde el PdV y desde el diálogo de
   * delivery, y hasta 2026-08 ninguno de los dos mandaba estos campos.
   */
  private aplicarGateTerminal(): void {
    this.puedeAgregarPagos = this.data.puedeAgregarPagos !== false;
    this.puedeFinalizar = this.data.puedeFinalizar !== false;
    this.soloLectura = !this.puedeAgregarPagos && !this.puedeFinalizar;

    const terminal = this.data.terminalDeLaCaja || 'la terminal donde se abrió la caja';
    if (this.puedeAgregarPagos && this.puedeFinalizar) {
      this.avisoTerminal = '';
      this.tooltipAgregarPago = '';
      this.tooltipFinalizar = '';
      this.recomputeAcciones();
      return;
    }
    if (this.soloLectura) {
      this.avisoTerminal = `Esta caja se abrió en ${terminal}. Desde acá el cobro es solo de consulta.`;
    } else if (!this.puedeFinalizar) {
      this.avisoTerminal = `Esta caja se abrió en ${terminal}. Podés registrar los pagos; la venta la finaliza esa terminal.`;
    } else {
      this.avisoTerminal = `Esta caja se abrió en ${terminal}. Podés finalizar, pero no cargar formas de pago desde acá.`;
    }
    this.tooltipAgregarPago = this.puedeAgregarPagos ? '' : `Solo se registran pagos en ${terminal}`;
    this.tooltipFinalizar = this.puedeFinalizar ? '' : `Solo se finaliza la venta en ${terminal}`;
    this.recomputeAcciones();
  }

  /**
   * Mensaje legible para los rechazos del gate por terminal y del guard de
   * caja. El backend devuelve códigos; hasta 2026-08 el `catch` solo hacía
   * `console.error` y el cajero veía que "no pasaba nada".
   *
   * `CAJA_CERRADA` es distinto de los otros dos: no hay nada que reintentar en
   * esta pantalla (la caja de la venta no se reabre), así que se avisa, se
   * CIERRA el diálogo y se le dice al llamador —el PdV o el panel de
   * deliveries— con `cajaCerrada: true`, para que revalide su caja en vez de
   * quedarse con un diálogo que va a rechazar todo. Sin esto el rechazo caía
   * en el `fallback` genérico ("No se pudo finalizar el cobro") y el PdV nunca
   * se enteraba.
   */
  private mostrarErrorCobro(error: any, fallback: string): void {
    const msg = String(error?.message || error || '');
    if (esCajaCerrada(error)) {
      this.snackBar.open(mensajeDeErrorCaja(error, fallback), 'CERRAR', { duration: 9000 });
      this.dialogRef.close({ success: false, cajaCerrada: true });
      return;
    }
    let texto = fallback;
    if (msg.includes('COBRO_NO_PERMITIDO_EN_ESTE_DISPOSITIVO')) {
      texto = `No se pueden registrar pagos desde esta terminal: la caja se abrió en ${this.data.terminalDeLaCaja || 'otra terminal'}.`;
    } else if (msg.includes('FINALIZACION_NO_PERMITIDA_EN_ESTE_DISPOSITIVO')) {
      texto = `La venta solo se finaliza en ${this.data.terminalDeLaCaja || 'la terminal donde se abrió la caja'}.`;
    } else {
      // Errores del POS integrado: el mensaje va después del código (`POS_…: mensaje`).
      const pos = msg.match(/POS_[A-Z_]+:\s*([^\n]+)/);
      const permiso = msg.match(/PERMISO REQUERIDO:\s*([A-Z_]+)/);
      if (permiso) {
        texto = permiso[1] === 'POS_RESOLVER_COBROS'
          ? 'Quitar un cobro con POS lo tiene que hacer un supervisor (permiso «Resolver cobros con POS»)'
          : `Falta el permiso ${permiso[1]}`;
      } else if (pos) {
        texto = pos[1];
        void this.cargarPosPendientes();
      }
    }
    this.snackBar.open(texto, 'CERRAR', { duration: 6000 });
  }

  /** Finaliza sin imprimir el ticket de venta (comportamiento por defecto). */
  async finalizar(imprimirTicket = false): Promise<void> {
    if (!this.canFinalizar) return;
    // Una venta ya concluida no se vuelve a finalizar. El diálogo se puede abrir
    // sobre una (delivery EN_CAMINO con cobro anticipado: las líneas ya están y
    // el saldo da 0, así que `canFinalizar` es true), y `updateVenta` no frena
    // la transición CONCLUIDA→CONCLUIDA. El resultado era una SEGUNDA
    // `AcreditacionPos` y una segunda suma al saldo bancario: `acreditar-
    // transferencia-bancaria` no es idempotente.
    if ((this.data.venta as any)?.estado === VentaEstado.CONCLUIDA) {
      this.snackBar.open('Esta venta ya fue cobrada.', 'CERRAR', { duration: 4000 });
      return;
    }
    this.setProcessing(true);

    try {
      // Con la caja compartida, otra terminal pudo cargar líneas mientras este
      // diálogo estaba abierto: el saldo que se ve acá quedaría viejo y se
      // cerraría la venta con una cuenta que no cierra. Se relee antes de tocar
      // nada y, si cambió, se aborta para que el cajero mire el detalle nuevo.
      // La relectura va SIEMPRE, no sólo con un pago ya creado: el envío puede
      // haber cambiado sin que exista ninguna línea de cobro todavía, y ése es
      // justo el caso del pedido que se convierte de retiro a delivery mientras
      // el cajero tiene esta pantalla abierta.
      const firmaPrevia = this.firmaDetalles();
      const envioPrevio = this.costoDelivery;
      await this.loadExistingPago();
      if (this.pago?.id && this.firmaDetalles() !== firmaPrevia) {
        this.setProcessing(false);
        this.snackBar.open(
          'Otra terminal modificó los pagos de esta venta. Se actualizó el detalle: revisalo y volvé a finalizar.',
          'CERRAR',
          { duration: 8000 },
        );
        return;
      }
      if (this.costoDelivery !== envioPrevio) {
        this.setProcessing(false);
        this.snackBar.open(
          'El costo de envío de este pedido cambió mientras cobrabas. Se actualizó el total: revisalo y volvé a finalizar.',
          'CERRAR',
          { duration: 8000 },
        );
        return;
      }

      // Ronda final de cobro por ítems: cubre TODO lo pendiente (queda PAGADO)
      // y taguea las líneas de esta sesión. No bloquea el cierre si falla.
      try {
        const pendientes = this.itemsCobro.filter(i => i.saldoItem > 0.5);
        if (pendientes.length) {
          const imputaciones = pendientes.map(i => ({ ventaItemId: i.id, brutoCubierto: i.saldoItem }));
          await firstValueFrom(this.repositoryService.registrarCobroParcial(this.data.venta.id, {
            imputaciones,
            pagoDetalleIds: this.roundPagoDetalleIds(),
            cashTotalPrincipal: this.computeCashRonda(),
            factorAplicado: this.computeFactorRonda(),
          }));
        }
      } catch (e) {
        console.error('Error registrando ronda final de cobro por ítems (no-blocking):', e);
      }

      const principalFp = this.detalleRows
        .filter(d => d.tipo === TipoDetalle.PAGO)
        .sort((a, b) => this.convertToPrincipal(b.valor, b.moneda.id) - this.convertToPrincipal(a.valor, a.moneda.id))[0]?.formaPago;

      // La venta se cierra PRIMERO y el pago después. El orden inverso dejaba
      // el `Pago` en PAGADO con la `Venta` todavía ABIERTA si el cierre fallaba
      // — y con el gate por terminal, fallar es un desenlace normal, no una
      // rareza.
      await firstValueFrom(this.repositoryService.updateVenta(this.data.venta.id, {
        estado: VentaEstado.CONCLUIDA,
        formaPago: principalFp || this.selectedFormaPago!,
        pago: this.pago!,
        fechaCierre: new Date(),
        // Controla explícitamente la impresión del ticket para esta venta,
        // por encima del config global. "Finalizar" no imprime; "Finalizar +
        // Ticket" sí.
        __imprimirTicketVenta: imprimirTicket,
        // El backend valida que esta terminal pueda finalizar en esta caja.
        __validarDispositivoCaja: true,
      } as any));

      // Actualizar pago a PAGADO
      await firstValueFrom(this.repositoryService.updatePago(this.pago!.id, {
        estado: PagoEstado.PAGADO,
      }));

      await this.registrarAcreditaciones();

      // Procesar stock (fire-and-forget, no bloquea la venta)
      this.repositoryService.procesarStockVenta(this.data.venta.id).subscribe({
        next: (r) => console.log('Stock procesado:', r),
        error: (e) => console.error('Error procesando stock (no-blocking):', e),
      });

      this.dialogRef.close({ success: true, pago: this.pago });
    } catch (error) {
      console.error('Error al finalizar cobro:', error);
      this.mostrarErrorCobro(error, 'No se pudo finalizar el cobro');
      this.setProcessing(false);
    }
  }

  /** Atajo F4–F7: elige la n-ésima forma de pago y reinicia su destino. */
  private seleccionarFormaPagoRapida(indice: number): void {
    const fp = this.formasPago[indice];
    if (!fp) return;
    this.selectedFormaPago = fp;
    this.onFormaPagoChange();
  }

  /**
   * Crea la `AcreditacionPos` de cada línea pagada con máquina POS y acredita la
   * cuenta bancaria de cada transferencia.
   *
   * Vivía embebido en `finalizar()`, y por eso el **cobro a crédito no lo
   * ejecutaba nunca**: en un cobro mixto (parte con tarjeta, el resto a crédito)
   * la CPC se creaba bien y la plata de la tarjeta no entraba al ledger
   * bancario, no se conciliaba y no descontaba comisión. Desaparecía.
   *
   * Cada línea va en su propio try: antes un solo `try` envolvía el bucle, así
   * que si fallaba la segunda de tres, la tercera **ni se intentaba** y el
   * usuario veía un cobro exitoso. Ahora se sigue de largo y se avisa cuántas
   * quedaron sin registrar — que es lo mínimo para que alguien las cargue a
   * mano.
   */
  private async registrarAcreditaciones(): Promise<void> {
    let fallidas = 0;

    // POS: se procesan al cumplir los minutos configurados.
    for (const det of this.detalleRows.filter(d => d.tipo === TipoDetalle.PAGO && d.maquinaPosId)) {
      try {
        await firstValueFrom(this.repositoryService.createAcreditacionPos({
          maquinaPosId: det.maquinaPosId!,
          // Sin medio (líneas viejas) el backend usa el % de la máquina, como antes.
          medio: det.medioPos,
          montoOriginal: det.valor,
          // La moneda de la línea: el backend rechaza si no coincide con la de
          // la cuenta destino, para no acreditar 40 dólares como 40 guaraníes.
          monedaId: det.moneda?.id,
          ventaId: this.data.venta.id,
          fechaTransaccion: new Date(),
        } as any));
      } catch (e) {
        fallidas++;
        console.error('Error creando acreditacion POS (no-blocking):', e);
      }
    }

    // Transferencia / PIX: acreditación instantánea, sin comisión ni demora.
    for (const det of this.detalleRows.filter(d => d.tipo === TipoDetalle.PAGO && d.cuentaBancariaId)) {
      try {
        await firstValueFrom(this.repositoryService.acreditarTransferenciaBancaria({
          cuentaBancariaId: det.cuentaBancariaId!,
          monto: det.valor,
          monedaId: det.moneda?.id,
        } as any));
      } catch (e) {
        fallidas++;
        console.error('Error acreditando transferencia bancaria (no-blocking):', e);
      }
    }

    if (fallidas > 0) {
      this.snackBar.open(
        `${fallidas} acreditación(es) no se registraron. Revisá Bancos y cargalas a mano.`,
        'CERRAR',
        { duration: 10000 },
      );
    }
  }

  /**
   * Huella del detalle de pago actual, para detectar que otra terminal lo tocó
   * mientras este diálogo estaba abierto.
   */
  private firmaDetalles(): string {
    return this.detalleRows
      .map(d => `${d.id}:${d.tipo}:${d.valor}:${d.moneda?.id}`)
      .sort()
      .join('|');
  }

  /** Finaliza e imprime el ticket de venta. */
  finalizarConTicket(): Promise<void> {
    return this.finalizar(true);
  }

  private recomputeCobrarCredito(): void {
    // Cerrar la venta como crédito ES finalizarla, así que responde al mismo
    // eje que el botón FINALIZAR.
    if (!this.puedeFinalizar) {
      this.canCobrarCredito = false;
      this.cobrarCreditoTooltip = this.tooltipFinalizar
        || 'Esta terminal no puede finalizar ventas de esta caja';
      return;
    }
    const cliente: any = this.data.venta?.cliente;
    if (!cliente?.id) {
      this.canCobrarCredito = false;
      this.cobrarCreditoTooltip = 'Asigne un cliente a la venta para vender a crédito';
      return;
    }
    if (!cliente.credito) {
      this.canCobrarCredito = false;
      this.cobrarCreditoTooltip = `El cliente "${cliente.persona?.nombre || cliente.razon_social || cliente.id}" no tiene crédito habilitado`;
      return;
    }
    if (this.saldoPrincipal <= 0) {
      this.canCobrarCredito = false;
      this.cobrarCreditoTooltip = 'No hay saldo pendiente para financiar';
      return;
    }
    if (this.processing) {
      this.canCobrarCredito = false;
      this.cobrarCreditoTooltip = 'Procesando…';
      return;
    }
    this.canCobrarCredito = true;
    this.cobrarCreditoTooltip = 'Cerrar la venta como crédito y generar la cuenta por cobrar';
  }

  async cobrarCredito(): Promise<void> {
    if (!this.canCobrarCredito) {
      if (this.cobrarCreditoTooltip) {
        this.snackBar.open(this.cobrarCreditoTooltip, 'Cerrar', { duration: 3500 });
      }
      return;
    }
    const cliente: any = this.data.venta.cliente;
    const nombreCliente = cliente.persona
      ? `${cliente.persona.nombre || ''}${cliente.persona.apellido ? ' ' + cliente.persona.apellido : ''}`.trim()
      : (cliente.razon_social || '—');

    const dialogData: CobrarCreditoDialogData = {
      ventaId: this.data.venta.id!,
      clienteId: cliente.id,
      clienteNombre: nombreCliente || '—',
      saldoActual: Number(cliente.saldoActual) || 0,
      limiteCredito: Number(cliente.limite_credito) || 0,
      monto: this.saldoPrincipal,
      monedaId: this.data.principalMoneda.id!,
      monedaSimbolo: this.data.principalMoneda.simbolo,
    };

    const ref = this.dialog.open(CobrarCreditoDialogComponent, {
      width: '720px',
      maxHeight: '90vh',
      data: dialogData,
      disableClose: true,
    });

    ref.afterClosed().subscribe(async (result) => {
      if (result?.success) {
        // Un cobro mixto cierra parte con tarjeta/transferencia y el resto a
        // crédito. Esas líneas también tienen que llegar al ledger bancario: el
        // camino del crédito no pasa por `finalizar()`, así que sin esto la
        // plata cobrada por POS se perdía en silencio.
        await this.registrarAcreditaciones();
        // Stock fire-and-forget (igual que finalizar())
        this.repositoryService.procesarStockVenta(this.data.venta.id!).subscribe({
          next: (r) => console.log('Stock procesado:', r),
          error: (e) => console.error('Error procesando stock (no-blocking):', e),
        });
        this.dialogRef.close({ success: true, credito: true, ventaId: result.ventaId, cpcId: result.cpcId });
      } else if (result?.cajaCerrada) {
        // `cobrar-venta-credito` también rechaza con `CAJA_CERRADA`. El aviso
        // lo mostró el sub-diálogo; acá sólo se propaga para que el PdV
        // revalide su caja.
        this.dialogRef.close({ success: false, cajaCerrada: true });
      }
    });
  }

  /**
   * Abre el dialogo de emision de factura precargado con el cliente y los
   * items del cobro. El usuario puede ajustar/vincular productos y emitir.
   */
  /**
   * Emitir factura es un acto post-cobro sobre una venta ya cerrada: no
   * registra pagos ni concluye nada, así que no responde al gate por terminal.
   * Queda documentado para que no se lo bloquee de más por analogía.
   */
  facturar(): void {
    const ref = this.dialog.open(FacturarDialogComponent, {
      width: '1000px',
      maxWidth: '95vw',
      maxHeight: '92vh',
      disableClose: true,
      data: {
        venta: this.data.venta,
        items: this.activeItems,
        cliente: this.selectedCliente,
        moneda: this.data.principalMoneda,
        total: this.totalPrincipal,
      },
    });
    ref.afterClosed().subscribe((result) => {
      if (result?.factura?.numeroCompleto) {
        this.snackBar.open(`Factura ${result.factura.numeroCompleto} emitida`, 'Cerrar', { duration: 3500 });
      }
    });
  }

  async cobroParcial(): Promise<void> {
    if (!this.canCobroParcial) return;
    this.setProcessing(true);
    try {
      // Registrar la ronda: imputa la plata de esta sesión a los ítems elegidos
      // (derivado de cash/factor → coherente con el dinero). Las líneas ya están
      // persistidas; acá se taguean a la ronda y se actualiza la cobertura.
      const factor = this.computeFactorRonda();
      const cashRonda = this.computeCashRonda();
      const imputaciones = this.buildImputaciones(this.itemsCobro, cashRonda, factor);
      if (imputaciones.length) {
        await firstValueFrom(this.repositoryService.registrarCobroParcial(this.data.venta.id, {
          imputaciones,
          pagoDetalleIds: this.roundPagoDetalleIds(),
          cashTotalPrincipal: cashRonda,
          factorAplicado: factor,
        }));
      }
      this.dialogRef.close({ success: false, partial: true, pago: this.pago });
    } catch (e) {
      console.error('Error en cobro parcial:', e);
      // `registrarCobroParcial` también pasa por el guard de caja (§5.1), así
      // que el rechazo se traduce en el mismo lugar que los demás.
      this.mostrarErrorCobro(e, 'No se pudo registrar el cobro parcial');
      this.setProcessing(false);
    }
  }

  onCancel(): void {
    this.dialogRef.close(null);
  }

  // --- Keyboard shortcuts ---

  @HostListener('document:keydown', ['$event'])
  onKeyDown(event: KeyboardEvent): void {
    // Don't handle shortcuts if a select is open
    const target = event.target as HTMLElement;
    const isInSelect = target.closest('mat-select') || target.closest('.mat-mdc-select');

    if (isInSelect && event.key === 'Enter') {
      // Let the select handle Enter, then move to next field
      return;
    }

    switch (event.key) {
      case 'F1':
        event.preventDefault();
        if (this.data.monedas[0]) { this.selectedMoneda = this.data.monedas[0]; this.autoFillValor(); }
        break;
      case 'F2':
        event.preventDefault();
        if (this.data.monedas[1]) { this.selectedMoneda = this.data.monedas[1]; this.autoFillValor(); }
        break;
      case 'F3':
        event.preventDefault();
        if (this.data.monedas[2]) { this.selectedMoneda = this.data.monedas[2]; this.autoFillValor(); }
        break;
      // F4–F7 eligen forma de pago. Van por `seleccionarFormaPagoRapida` y no
      // asignando `selectedFormaPago` a mano: el atajo se salteaba
      // `onFormaPagoChange()`, así que la máquina POS / cuenta bancaria de la
      // forma ANTERIOR quedaba seleccionada. El guard de `addDetalle` sólo mira
      // que haya una elegida, así que la línea se persistía apuntando a la
      // cuenta equivocada y la plata se acreditaba en otro banco.
      case 'F4':
        event.preventDefault();
        this.seleccionarFormaPagoRapida(0);
        break;
      case 'F5':
        event.preventDefault();
        this.seleccionarFormaPagoRapida(1);
        break;
      case 'F6':
        event.preventDefault();
        this.seleccionarFormaPagoRapida(2);
        break;
      case 'F7':
        event.preventDefault();
        this.seleccionarFormaPagoRapida(3);
        break;
      case 'F9':
        event.preventDefault();
        this.openAjusteDialog();
        break;
      case 'F10':
        event.preventDefault();
        this.finalizar();
        break;
      case 'F11':
        event.preventDefault();
        this.finalizarConTicket();
        break;
    }
  }
}
