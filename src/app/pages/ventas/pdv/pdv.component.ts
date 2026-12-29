import { Component, OnInit, OnDestroy, HostListener, ElementRef } from '@angular/core';
import { huboCambioParaCocina } from '../../../shared/utils/cambio-cocina.util';
import { DecisionPagoOnlineService } from 'src/app/shared/components/decision-pago-online-dialog/decision-pago-online.service';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDividerModule } from '@angular/material/divider';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatTableModule } from '@angular/material/table';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatBadgeModule } from '@angular/material/badge';
import { MatGridListModule } from '@angular/material/grid-list';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { mensajeDeError } from 'src/app/shared/utils/error-message.util';
import { esCajaCerrada, esEstadoCajaCancelada, esEstadoCajaNoOperable }
  from 'src/app/shared/utils/caja-error.util';
import { FormControl, FormBuilder, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Observable, of, firstValueFrom, async, Subscription } from 'rxjs';
import { debounceTime, distinctUntilChanged, filter, map, skip, startWith, switchMap, catchError } from 'rxjs/operators';
import { animate, state, style, transition, trigger } from '@angular/animations';

import { RepositoryService } from '../../../database/repository.service';
import { CajaMoneda } from '../../../database/entities/financiero/caja-moneda.entity';
import { Producto } from '../../../database/entities/productos/producto.entity';
import { VentaItem, EstadoVentaItem } from '../../../database/entities/ventas/venta-item.entity';
import { PrecioVenta } from '../../../database/entities/productos/precio-venta.entity';
import { Moneda } from '../../../database/entities/financiero/moneda.entity';
import { MonedaCambio } from '../../../database/entities/financiero/moneda-cambio.entity';
import { PdvMesa, PdvMesaEstado } from '../../../database/entities/ventas/pdv-mesa.entity';
import { ProductoSearchDialogComponent } from '../../../shared/components/producto-search-dialog/producto-search-dialog.component';
import { Presentacion } from '../../../database/entities/productos/presentacion.entity';
import { Venta, VentaEstado } from 'src/app/database/entities/ventas/venta.entity';
import { PagoEstado } from 'src/app/database/entities/compras/estado.enum';
import { TipoDetalle } from 'src/app/database/entities/compras/pago-detalle.entity';
import { AuthService } from 'src/app/services/auth.service';
import { PermissionService } from 'src/app/services/permission.service';
import { Caja, CajaEstado } from 'src/app/database/entities/financiero/caja.entity';
import { anclaJornada, inicioDelDia } from 'src/app/shared/utils/dashboard-rangos.util';
import { CreateCajaDialogComponent } from '../../financiero/cajas/create-caja-dialog/create-caja-dialog.component';
import { SeleccionarCajaDialogComponent, SeleccionarCajaDialogData, SeleccionarCajaDialogResult } from '../../../shared/components/seleccionar-caja-dialog/seleccionar-caja-dialog.component';
import { TabsService } from 'src/app/services/tabs.service';
import { MesaSelectionDialogComponent } from '../../../shared/components/mesa-selection-dialog/mesa-selection-dialog.component';
import { ConfirmationDialogComponent } from 'src/app/shared/components/confirmation-dialog/confirmation-dialog.component';
import { MatMenuModule } from '@angular/material/menu';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatTableDataSource } from '@angular/material/table';
import { PdvAtajoGrupo } from 'src/app/database/entities/ventas/pdv-atajo-grupo.entity';
import { CobrarVentaDialogComponent, CobrarVentaDialogData } from 'src/app/shared/components/cobrar-venta-dialog/cobrar-venta-dialog.component';
import { CancelarVentaDialogComponent } from 'src/app/shared/components/cancelar-venta-dialog/cancelar-venta-dialog.component';
import { EditVentaItemDialogComponent } from 'src/app/shared/components/edit-venta-item-dialog/edit-venta-item-dialog.component';
import { derivarEstadoVisualMesa, derivarEstadoDetalleMesa } from 'src/app/shared/utils/mesa-estado.util';
import { HasPermissionDirective } from 'src/app/shared/directives/has-permission.directive';
import { TransferirDestinoDialogComponent, TransferirDestinoDialogData, TransferirDestinoResult }
  from 'src/app/shared/components/transferir-destino-dialog/transferir-destino-dialog.component';
import { BuscarClienteDialogComponent } from 'src/app/shared/components/buscar-cliente-dialog/buscar-cliente-dialog.component';
import { DescuentoDialogComponent } from 'src/app/shared/components/descuento-dialog/descuento-dialog.component';
import { DividirCuentaDialogComponent } from 'src/app/shared/components/dividir-cuenta-dialog/dividir-cuenta-dialog.component';
import { AtajoProductosDialogComponent } from 'src/app/shared/components/atajo-productos-dialog/atajo-productos-dialog.component';
import { AtajoConfigDialogComponent } from 'src/app/shared/components/atajo-config-dialog/atajo-config-dialog.component';
import { Sector } from 'src/app/database/entities/ventas/sector.entity';
import { DeliveryDialogComponent, DeliveryDialogData } from 'src/app/shared/components/delivery-dialog/delivery-dialog.component';
import { Delivery } from 'src/app/database/entities/ventas/delivery.entity';
import { PersonalizarProductoDialogComponent, PersonalizarProductoDialogResult, precioAdicionalesEnSabor } from 'src/app/shared/components/personalizar-producto-dialog/personalizar-producto-dialog.component';
import { SeleccionarVariacionDialogComponent, SeleccionarVariacionDialogData, SeleccionarVariacionDialogResult } from 'src/app/shared/components/seleccionar-variacion-dialog/seleccionar-variacion-dialog.component';
import { PesajeBuffetDialogComponent, PesajeBuffetDialogResult } from 'src/app/shared/components/pesaje-buffet-dialog/pesaje-buffet-dialog.component';
import { resolverPrecioVigente } from 'src/app/shared/utils/precio-vigencia.util';
import { parseEtiquetaBalanza } from 'src/app/shared/utils/balanza-ean13.util';
import { ProductoTipo } from 'src/app/database/entities/productos/producto-tipo.enum';
import { AbrirComandaDialogComponent, AbrirComandaDialogData, AbrirComandaDialogResult } from 'src/app/shared/components/abrir-comanda-dialog/abrir-comanda-dialog.component';
import { Comanda, ComandaEstado } from 'src/app/database/entities/ventas/comanda.entity';
import { UtilitariosDialogComponent } from './utilitarios-dialog/utilitarios-dialog.component';
import { debeCerrarComanda } from './pdv-comanda.util';

interface MonedaWithTotal {
  moneda: Moneda;
  total: number;
}

interface CurrencyDisplay {
  code: string;        // Currency code (e.g., 'PY', 'US', 'BR')
  symbol: string;      // Currency symbol (e.g., '$', '€')
  denominationCode: string; // Currency denomination code (e.g., 'PYG', 'USD', 'BRL')
  total: number;
  flag: string;
}

/**
 * Mesa con el color y el tooltip ya resueltos.
 *
 * La regla 4 del proyecto prohíbe funciones y getters en templates, así que el
 * estado visual se calcula una vez y se estampa acá. No son columnas: viven sólo
 * en el objeto que consume la grilla.
 */
type MesaVm = PdvMesa & { _claseEstado?: string; _tooltip?: string };

@Component({
  selector: 'app-pdv',
  templateUrl: './pdv.component.html',
  styleUrls: ['./pdv.component.scss'],
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    MatButtonModule,
    MatCardModule,
    MatDividerModule,
    MatIconModule,
    MatInputModule,
    MatTableModule,
    MatFormFieldModule,
    MatBadgeModule,
    MatGridListModule,
    MatProgressSpinnerModule,
    MatTooltipModule,
    MatDialogModule,
    MatMenuModule,
    MatCheckboxModule,
    // Sin esto, `*appHasPermission` desazucara a un <ng-template> que nadie
    // instancia: el boton desaparece en silencio, sin error de AOT ni de consola.
    HasPermissionDirective
  ],
  animations: [
    trigger('detailExpand', [
      state('collapsed', style({ height: '0px', minHeight: '0', overflow: 'hidden', visibility: 'hidden' })),
      state('expanded', style({ height: '*', visibility: 'visible' })),
      transition('expanded <=> collapsed', animate('225ms cubic-bezier(0.4, 0.0, 0.2, 1)')),
    ]),
  ],
})
export class PdvComponent implements OnInit, OnDestroy {
  // SSE: reemplazo de polling
  private mesasEventSource: EventSource | null = null;
  private pendingMesaRefreshes = new Set<number>();
  private pendingComandaRefreshes = new Set<number>();
  private coalesceTimer: any;
  private sseReconnectTimer: any;
  private fallbackPollTimer: any;
  private sseConnected = false;
  /**
   * Generación de la conexión SSE (M11). `conectarSSEMesas` tiene tres `await`
   * antes de asignar `this.mesasEventSource`, y desde que corre en cada
   * `aplicarCajaSeleccionada` puede solaparse consigo mismo: la segunda
   * invocación llamaba `desconectarSSEMesas()` cuando la primera todavía no
   * había asignado nada, así que el `EventSource` de la primera quedaba vivo
   * sin referencia y cada cambio de mesa refrescaba dos veces. Cada intento se
   * queda con su número y se descarta solo si otro arrancó mientras esperaba.
   */
  private sseGen = 0;
  
  private refreshingMesas = false;

  // Modo mover items
  moverItemsMode = false;
  selectedItemIds: Set<number> = new Set();
  // Table data
  ventaItemsDataSource = new MatTableDataSource<VentaItem>([]);
  displayedColumns: string[] = ['productoNombre', 'cantidad', 'precio', 'total', 'actions'];
  expandedElement: VentaItem | null = null;
  columnsToDisplayWithExpand: string[] = [...this.displayedColumns];

  // ─── Estado de cobro por ítem (cobro parcial) ──────────────────────────
  // Resumen en bruto para la barra Total/Pagado/Saldo del PdV.
  cobroDeudaBruta = 0;
  cobroPagado = 0;
  cobroSaldo = 0;
  hayCobroParcial = false; // true si algún ítem tiene cobertura parcial/total

  // Search form
  searchForm: FormGroup;

  // Currency management
  monedas: Moneda[] = [];
  monedasWithTotals: MonedaWithTotal[] = [];
  saldos: Map<number, number> = new Map<number, number>();
  exchangeRates: MonedaCambio[] = [];
  filteredMonedas: Moneda[] = [];
  currencyTotalsMap: Map<number, number> = new Map<number, number>();
  // Principal currency
  principalMoneda: Moneda | null = null;
  principalMonedaId: number | null = null;

  // Product demo data for grid
  productos: Producto[] = [];

  // Tables (mesas)
  mesas: MesaVm[] = [];
  loadingMesas = false;
  selectedMesa: PdvMesa | null = null;

  // Venta rápida (sin mesa)
  ventaRapidaActual: Venta | null = null;
  /**
   * El cajero eligió VENTA RÁPIDA pero todavía no cargó nada. La venta se crea
   * con el primer ítem (`getOrCreateVenta`): crearla al click dejaba una venta
   * ABIERTA vacía por cada click de más, y una huérfana si se cerraba la pestaña.
   */
  modoVentaRapida = false;

  // Tipos de venta habilitados (PdvConfig, global). Sin config legible, todos.
  mesasHabilitadas = true;
  comandasHabilitadas = true;
  ventaRapidaHabilitada = true;
  /** Sólo venta rápida: el PdV vive en ese modo y nunca pide mesa ni comanda. */
  soloVentaRapida = false;

  // Delivery activo (cuando se editan items de un delivery)
  deliveryActual: Delivery | null = null;
  /** Muestra el boton DELIVERY del PdV (Configuracion del PdV -> Delivery). */
  deliveryHabilitado = true;

  // Comandas (tarjetas de cuenta individual)
  comandas: any[] = [];
  loadingComandas = false;
  selectedComanda: any = null;
  activeTab: 'MESAS' | 'COMANDAS' = 'MESAS';
  mesasOcupadasCount = 0;
  comandasOcupadasCount = 0;
  /** Repartos vivos (ABIERTO / PARA_ENTREGA / EN_CAMINO). */
  deliveriesPendientesCount = 0;
  /** Pedidos de la web esperando que alguien los acepte. */
  pedidosOnlinePendientesCount = 0;
  /**
   * Con la tienda online apagada no entran pedidos web, así que su badge no
   * tiene nada que contar y el poll que lo alimenta no tiene a qué preguntarle.
   */
  tiendaOnlineActiva = false;
  private pedidosOnlineInterval: any;
  private ultimoConteoPedidosOnline = 0;
  private refreshingComandas = false;

  // Sector filter for tables
  sectores: Sector[] = [];
  selectedSectorId: number | null = null;

  // Pre-generated table numbers for template
  preGeneratedTableNumbers: number[] = [];

  // Loading states
  loadingExchangeRates = false;
  loadingConfig = false;

  // Cliente name editing
  isEditingClienteName = false;
  clienteNameForm: FormGroup;

  // Caja
  caja: Caja | null = null;
  // Dispositivo de este PC (snapshot del boot). Si coincide con el dispositivo
  // de la caja seleccionada, este equipo puede cobrar; si no, solo lanza items.
  currentDeviceId: number | null = null;
  // Gate de cobro por dispositivo: true solo en el dispositivo donde se abrio
  // la caja. Otros dispositivos (y la PWA) pueden lanzar items pero no cobrar.
  /**
   * Gate de terminal ajena. Se computa en dos etapas a propósito:
   *
   *  1. `aplicarCajaSeleccionada()` lo fija **síncrono** al unirse a la caja,
   *     con el criterio histórico (sólo la terminal dueña opera). Fail-closed.
   *  2. `recomputarGateTerminal()` lo **amplía** una vez leída la config del
   *     PdV, si el local habilitó alguno de los dos permisos.
   *
   * Si la lectura de config falla, quedan los valores de (1): la terminal dueña
   * nunca puede quedarse sin cobrar por un error de red.
   */
  esTerminalDeLaCaja = true;
  puedeCobrar = false;
  puedeFinalizarVenta = false;
  /** Texto del chip informativo en la barra de caja. Vacío = no se muestra. */
  avisoTerminal = '';
  /**
   * M3: la cuenta seleccionada (mesa, comanda, venta rápida o delivery en
   * edición) pertenece a una caja que **ya no está ABIERTO**.
   *
   * Pasa cada vez que el PdV reelige caja: la cuenta vieja sigue en memoria y
   * en la grilla, el gate de caja pasa (la caja NUEVA está abierta) y el cajero
   * se enteraba recién al cobrar. Agregar ítems sigue permitido a propósito
   * (decisión de producto pendiente): lo que se bloquea es el cobro, que el
   * backend rechaza con `CAJA_CERRADA`.
   */
  cuentaDeCajaCerrada = false;
  /** Texto del aviso de la cuenta en caja cerrada. Vacío = no se muestra. */
  avisoCuentaCajaCerrada = '';
  /** Detalle del aviso (tooltip del chip y de los botones de cobro). */
  tooltipCuentaCajaCerrada = '';
  tooltipCobrar = 'Cobrar (F1)';
  tooltipCobroRapido = 'Cobro rápido (F2)';
  // Nombre del dispositivo dueno de la caja (para el mensaje al usuario).
  dispositivoCajaNombre = '';

  // ─── Revalidación de la caja (D12) ──────────────────────────────────────
  /**
   * Una revalidación a la vez. Se dispara desde seis lugares (foco,
   * visibilidad, activación de la tab, IPC `CAJA_CAMBIO`, SSE y el polling de
   * respaldo): sin esto, cerrar la caja desde otra pestaña encadenaba tres
   * avisos sobre el mismo hecho y tres `inicializarCaja()` compitiendo — el
   * tercero podía pisar la caja que resolvió el primero.
   *
   * Los disparos concurrentes NO se descartan: se cuelgan de la revalidación
   * en vuelo (`revalidacionEnCurso`). Descartarlos haría que un click del
   * cajero se perdiera en silencio si justo había una revalidación de fondo.
   */
  private revalidandoCaja = false;
  private revalidacionEnCurso: Promise<boolean> | null = null;
  /** Una sola resolución de caja en vuelo (ver `inicializarCaja`). */
  private inicializacionEnCurso: Promise<void> | null = null;
  /** Un solo diálogo «esta caja ya fue cerrada» por hecho. */
  private avisoCajaCerradaAbierto = false;
  /**
   * Caja que ESTE PdV está cerrando (diálogo de conteo abierto desde
   * `cerrarCaja()`). El `update-caja` del cierre emite `CAJA_CAMBIO` mientras el
   * diálogo sigue abierto en su paso final, y sin esta marca el PdV tomaba su
   * propio cierre por uno ajeno: «ESTA CAJA YA FUE CERRADA» + re-resolución de
   * caja encima del diálogo, justo antes de cerrar la pestaña.
   */
  private cierrePropioCajaId: number | null = null;
  /** Desuscripción del IPC `mesa-updates` (null en web/PWA: no hay IPC). */
  private offMesaEvent: (() => void) | null = null;
  private activeTabSub: Subscription | null = null;

  /**
   * Sentinela interno: la acción se abortó porque no hay caja utilizable. El
   * aviso ya lo mostró `asegurarCajaAbierta`, así que los llamadores lo
   * descartan en silencio en vez de loguear un error que no agrega nada.
   */
  private static readonly SIN_CAJA = 'PDV_SIN_CAJA';

  // Atajos (accesos rápidos)
  atajoGrupos: any[] = [];
  selectedAtajoGrupo: any = null;
  atajoItemsDelGrupo: any[] = [];
  atajosGridSize = 3;
  atajosProductosGridSize = 3;
  pdvConfig: any = null;

  // tiempo abierto
  tiempoAbierto = '0h 0m';

  // Getter to combine loading states for currency display
  // get loadingCurrencies(): boolean {
  //   return this.loadingExchangeRates || this.loadingConfig;
  // }

  // Search constants
  readonly SEARCH_DIALOG_WIDTH = '800px';
  readonly SEARCH_DIALOG_HEIGHT = '600px';


  constructor(
    private repositoryService: RepositoryService,
    private dialog: MatDialog,
    private fb: FormBuilder,
    private decisionPago: DecisionPagoOnlineService,
    private authService: AuthService,
    private permissionService: PermissionService,
    private tabsService: TabsService,
    private snackBar: MatSnackBar,
    private elementRef: ElementRef
  ) {
    // Initialize form
    this.searchForm = this.fb.group({
      cantidad: [1],
      searchTerm: ['']
    });

    // Initialize cliente name form
    this.clienteNameForm = this.fb.group({
      nombre: ['']
    });
  }

  async ngOnInit(): Promise<void> {
    // Los pedidos de la web entran solos. Sin un aviso acá, el cajero se entera
    // recién si abre el diálogo de delivery por su cuenta: un pedido puede
    // quedar sin mirar mientras el cliente espera.
    this.refrescarContadoresDelivery();
    this.pedidosOnlineInterval = setInterval(() => this.refrescarContadoresDelivery(), 15000);

    // Dispositivo de este PC (para el gate de cobro por dispositivo).
    this.currentDeviceId = (window as any).api?.getDeviceId ? (window as any).api.getDeviceId() : null;

    // Selección de caja: cualquier usuario/dispositivo puede unirse a una caja
    // ABIERTA para lanzar items. Si hay 1 sola, se usa esa; si hay varias, se
    // muestra la lista para elegir; si no hay ninguna, se ofrece abrir una.
    if (this.authService.currentUser) {
      await this.inicializarCaja();
    }

    // Avisos de cambio de caja (IPC + activación de la tab). Se suscribe
    // DESPUÉS de resolver la caja: antes no hay nada que revalidar.
    this.escucharCambiosDeCaja();
    //set timeout and focus on searchTerm input
    setTimeout(() => {
      const searchTermInput = document.querySelector('input[formControlName="searchTerm"]');
      if (searchTermInput) {
        (searchTermInput as HTMLInputElement).focus();
      }
    }, 100);

    // set interval to update tiempoAbierto each 60 seconds
    setInterval(() => {
      this.tiempoAbierto = this.timeOpen();
    }, 60000);


  }

  /**
   * Cierra la pestaña del PdV, con los DOS ids posibles (M4).
   *
   * La hoja del menú la abre como `pdv-tab` (`menu-tree.ts`) y los atajos del
   * home y del dashboard de ventas como `pdv`. `removeTabById` busca por id
   * exacto, así que `removeTabById('pdv')` era un **no-op** cuando el cajero
   * había entrado por el menú: cancelar la selección de caja dejaba el PdV
   * abierto con `caja === null` y cada acción reabría el diálogo. Sólo puede
   * existir una (`addTab` deduplica por título), así que borrar los dos ids es
   * inocuo para home y para ventas-dashboard.
   */
  private cerrarPestanaPdv(): void {
    ['pdv', 'pdv-tab'].forEach((id) => this.tabsService.removeTabById(id));
  }

  /**
   * Resuelve a qué caja abierta se une este PdV: 1 → automática; varias →
   * diálogo de selección; ninguna → ofrecer abrir una nueva.
   *
   * Es **esperable en los tres caminos** (B10): `asegurarCajaAbierta` la
   * `await`ea y decide si la operación del cajero puede seguir. Cuando el
   * camino "ninguna caja" se resolvía con un `subscribe()` que retornaba al
   * instante —el caso más probable justo después de un cierre— la acción se
   * descartaba en silencio aunque un segundo después hubiera caja nueva.
   */
  private inicializarCaja(): Promise<void> {
    // Una sola resolución en vuelo. Dos acciones del cajero sin caja (o el
    // aviso de caja cerrada cruzado con un click) abrían dos diálogos de
    // selección apilados, y el segundo podía pisar la caja del primero.
    if (this.inicializacionEnCurso) return this.inicializacionEnCurso;
    this.inicializacionEnCurso = this.resolverCajaActiva()
      .finally(() => { this.inicializacionEnCurso = null; });
    return this.inicializacionEnCurso;
  }

  /**
   * El cuerpo de `inicializarCaja`. Se llama directo (sin pasar por el guard
   * de reentrancia) desde `ofrecerCerrarCaja`, que corre DENTRO de una
   * resolución en curso: pasar por el wrapper ahí devolvería la promesa que
   * está esperando a esta misma cadena, o sea un deadlock.
   */
  private async resolverCajaActiva(): Promise<void> {
    // La config del PdV se lee ACÁ: `inicializarCaja` corre en `ngOnInit`
    // ANTES de `loadInitialData`, y el corte de jornada de abajo la necesita.
    // Es una fila, y `refrescarGateTerminal` ya hace lo mismo.
    await this.asegurarPdvConfig();

    let cajasAbiertas: Caja[] = [];
    try {
      cajasAbiertas = (await firstValueFrom(this.repositoryService.getCajasAbiertas())) || [];
    } catch (e) {
      console.error('Error obteniendo cajas abiertas:', e);
      cajasAbiertas = [];
    }

    // D13: la única caja abierta viene de una jornada anterior. Unirse en
    // silencio es lo que hizo que el almuerzo del viernes cayera dentro de la
    // caja del jueves: se avisa y decide una persona.
    const deJornadaAnterior = cajasAbiertas.length === 1 && this.esDeJornadaAnterior(cajasAbiertas[0]);

    if (cajasAbiertas.length === 1 && !deJornadaAnterior) {
      this.aplicarCajaSeleccionada(cajasAbiertas[0]);
    } else if (cajasAbiertas.length > 1 || deJornadaAnterior) {
      const dialogRef = this.dialog.open(SeleccionarCajaDialogComponent, {
        width: '520px',
        disableClose: true,
        data: {
          cajas: cajasAbiertas,
          currentDeviceId: this.currentDeviceId,
          ...(deJornadaAnterior
            ? {
                avisoJornadaAnterior: this.textoJornadaAnterior(cajasAbiertas[0]),
                cajaParaCerrar: cajasAbiertas[0],
              }
            : {}),
        } as SeleccionarCajaDialogData,
      });
      const result: SeleccionarCajaDialogResult | null = await firstValueFrom(dialogRef.afterClosed());
      if (result?.caja) {
        this.aplicarCajaSeleccionada(result.caja);
      } else if (result?.abrirNueva) {
        await this.ofrecerAbrirCaja(false);
      } else if (result?.cerrar) {
        await this.ofrecerCerrarCaja(result.cerrar);
      } else {
        this.cerrarPestanaPdv();
      }
    } else {
      await this.ofrecerAbrirCaja(true);
    }
  }

  /**
   * Relee la configuración del PdV.
   *
   * ⚠️ `getPdvConfig()` puede devolver un **array** (el handler lista la tabla
   * de una fila). Sin normalizar, `config?.inicioJornadaHora` es `undefined`,
   * el corte de jornada caía al default 7 por casualidad y dejaba de respetar
   * lo que configuró el local.
   */
  private async asegurarPdvConfig(): Promise<void> {
    try {
      const cfg = await firstValueFrom(this.repositoryService.getPdvConfig());
      const config = Array.isArray(cfg) ? cfg[0] : cfg;
      if (config) this.pdvConfig = config;
    } catch {
      /* se sigue con lo que haya: el corte cae al default de 7 */
    }
  }

  /**
   * ¿Esta caja se abrió antes del comienzo de la jornada comercial en curso?
   *
   * Se reusan `anclaJornada` / `inicioDelDia` — la MISMA fuente que usan los
   * reportes y los dashboards. La lección de 2026-08-28 fue justamente que dos
   * cálculos de jornada distintos ponen el mismo hecho en días distintos según
   * la pantalla. `?? 7` y no `|| 7`: `inicioJornadaHora = 0` es válido y
   * significa "el día calendario".
   */
  private esDeJornadaAnterior(caja: Caja | null | undefined): boolean {
    const apertura = caja?.fechaApertura ? new Date(caja.fechaApertura) : null;
    if (!apertura || Number.isNaN(apertura.getTime())) return false;
    const crudo = Number(this.pdvConfig?.inicioJornadaHora ?? 7);
    const hora = Number.isFinite(crudo) ? crudo : 7;
    const corte = inicioDelDia(anclaJornada(new Date(), hora), hora);
    return apertura.getTime() < corte.getTime();
  }

  private textoJornadaAnterior(caja: Caja): string {
    const apertura = caja?.fechaApertura ? new Date(caja.fechaApertura) : null;
    const cuando = apertura && !Number.isNaN(apertura.getTime())
      ? apertura.toLocaleString()
      : 'una jornada anterior';
    return `La caja #${caja.id} está abierta desde ${cuando}, o sea de una jornada anterior. `
      + '¿La usás igual o la cerrás antes de vender?';
  }

  /**
   * Ofrece abrir una nueva caja. Si `preguntar` es true, primero confirma.
   * Devuelve la caja resuelta (o `null`) para que `inicializarCaja` pueda
   * esperarla — ver el comentario de arriba (B10).
   */
  private async ofrecerAbrirCaja(preguntar: boolean): Promise<Caja | null> {
    if (preguntar) {
      const quiere = await firstValueFrom(this.dialog.open(ConfirmationDialogComponent, {
        disableClose: true,
        data: {
          title: 'Caja abierta no encontrada',
          message: 'No hay una caja abierta, ¿desea abrir una nueva?',
        },
      }).afterClosed());
      if (!quiere) {
        this.cerrarPestanaPdv();
        return null;
      }
    }

    const cajaResult = await firstValueFrom(this.dialog.open(CreateCajaDialogComponent, {
      width: '60vw',
      height: '60vh',
      maxWidth: '100vw',
      maxHeight: '100vh',
      disableClose: true,
    }).afterClosed());
    if (!cajaResult?.success) {
      this.cerrarPestanaPdv();
      return null;
    }

    // Recargar la caja recién abierta de este usuario.
    let caja: Caja | null = null;
    try {
      caja = await firstValueFrom(
        this.repositoryService.getCajaAbiertaByUsuario(this.authService.currentUser!.id)
      );
    } catch (e) {
      console.error('Error recargando la caja recién abierta:', e);
    }
    if (!caja) {
      this.cerrarPestanaPdv();
      return null;
    }
    this.aplicarCajaSeleccionada(caja);
    return caja;
  }

  /**
   * Rama `{ cerrar: caja }` del diálogo de selección (A10): la caja quedó
   * abierta de ayer y el cajero eligió cerrarla antes de vender. Se abre el
   * MISMO diálogo de conteo que usa Financiero › Cajas — que ya revalida
   * contra el backend (D7) — y después se vuelve a resolver la caja.
   */
  private async ofrecerCerrarCaja(caja: Caja): Promise<void> {
    if (!this.permissionService.has('FINANCIERO_CAJA_OPERAR')) {
      await firstValueFrom(this.dialog.open(ConfirmationDialogComponent, {
        width: '440px',
        data: {
          title: 'NO PODÉS CERRAR ESTA CAJA',
          message: `Pedile a un encargado que cierre la caja #${caja.id} antes de seguir vendiendo.`,
          confirmText: 'ENTENDIDO',
          showCancel: false,
        },
      }).afterClosed());
      this.cerrarPestanaPdv();
      return;
    }

    const result = await firstValueFrom(this.dialog.open(CreateCajaDialogComponent, {
      width: '60vw',
      height: '60vh',
      maxWidth: '100vw',
      maxHeight: '100vh',
      disableClose: true,
      data: { mode: 'conteo', cajaId: caja.id },
    }).afterClosed());

    if (result?.success) {
      // Cerrada: se resuelve de nuevo (va a ofrecer abrir una nueva).
      await this.resolverCajaActiva();
    } else {
      // Se arrepintió a mitad del conteo: el PdV no se queda pegado a una caja
      // que el propio cajero marcó como problemática.
      this.cerrarPestanaPdv();
    }
  }

  /**
   * Fija la caja activa, computa si este dispositivo puede cobrar y carga datos.
   */
  private aplicarCajaSeleccionada(caja: Caja): void {
    this.caja = caja;
    const dispositivoCajaId = caja?.dispositivo?.id ?? null;
    this.dispositivoCajaNombre = caja?.dispositivo?.nombre || (dispositivoCajaId ? `Dispositivo #${dispositivoCajaId}` : '');
    // Solo el dispositivo donde se abrió la caja puede cobrar. Se bloquea SOLO
    // cuando se puede determinar positivamente que este dispositivo difiere del
    // dueño de la caja; si el dispositivo local no está identificado (ej.
    // standalone sin device configurado) no se bloquea, para no romper el cobro
    // en instalaciones de un solo equipo.
    this.esTerminalDeLaCaja =
      this.currentDeviceId == null || dispositivoCajaId == null || this.currentDeviceId === dispositivoCajaId;
    // Arranque fail-closed: la conducta histórica. `recomputarGateTerminal()`
    // sólo puede ampliar esto, nunca restringirlo.
    this.puedeCobrar = this.esTerminalDeLaCaja;
    this.puedeFinalizarVenta = this.esTerminalDeLaCaja;
    this.actualizarTextosTerminal(caja.id);
    // M3: si el PdV REELIGIÓ caja (la anterior se cerró), la cuenta que quedó
    // seleccionada es de la caja vieja. Se reevalúa acá porque este es el único
    // punto por donde pasan los tres caminos de resolución de caja.
    void this.evaluarCuentaDeCajaCerrada(this.ventaSeleccionadaId());
    this.loadInitialData();
  }

  /**
   * Amplía el gate según la configuración del PdV, una vez leída.
   *
   * `PdvConfig` puede habilitar por separado registrar pagos y finalizar ventas
   * desde una terminal que no abrió la caja. Nunca restringe: si la config no
   * se pudo leer o no habilita nada, quedan los valores fail-closed que fijó
   * `aplicarCajaSeleccionada`.
   */
  private recomputarGateTerminal(): void {
    if (this.esTerminalDeLaCaja) return;
    this.puedeCobrar = this.pdvConfig?.permitirPagosTerminalAjena === true;
    this.puedeFinalizarVenta = this.pdvConfig?.permitirFinalizarTerminalAjena === true;
    this.actualizarTextosTerminal(this.caja?.id);
  }

  /**
   * Textos del aviso y de los tooltips. Pre-computados: la regla 4 prohíbe
   * funciones y getters en el template.
   */
  private actualizarTextosTerminal(cajaId?: number | null): void {
    const terminal = this.dispositivoCajaNombre || 'la terminal donde se abrió la caja';
    if (this.esTerminalDeLaCaja) {
      this.avisoTerminal = '';
      this.tooltipCobrar = 'Cobrar (F1)';
      this.tooltipCobroRapido = 'Cobro rápido (F2)';
      this.aplicarMotivoCuentaEnTooltips();
      return;
    }
    const ref = cajaId ? `Caja #${cajaId}` : 'Caja';
    if (this.puedeCobrar && this.puedeFinalizarVenta) {
      this.avisoTerminal = `${ref} abierta en ${terminal} · cobro habilitado desde acá`;
    } else if (this.puedeCobrar) {
      this.avisoTerminal = `${ref} abierta en ${terminal} · podés cargar pagos, no finalizar`;
    } else if (this.puedeFinalizarVenta) {
      this.avisoTerminal = `${ref} abierta en ${terminal} · podés finalizar, no cargar pagos`;
    } else {
      this.avisoTerminal = `${ref} abierta en ${terminal} · el cobro se hace allá`;
    }
    this.tooltipCobrar = this.puedeCobrar || this.puedeFinalizarVenta
      ? 'Cobrar (F1)'
      : `El cobro solo se realiza en ${terminal}`;
    // El cobro rápido hace las dos cosas de una: cargar el pago y cerrar la
    // venta. Necesita los dos permisos.
    this.tooltipCobroRapido = this.puedeCobrar && this.puedeFinalizarVenta
      ? 'Cobro rápido (F2)'
      : `El cobro rápido registra y finaliza: solo se hace en ${terminal}`;
    this.aplicarMotivoCuentaEnTooltips();
  }

  // ────────────────────────────────────────────────────────────────────────────
  // M3 — La cuenta seleccionada quedó en una caja que ya no está ABIERTO
  //
  // Ni `getPdvMesas` ni `getComandas` traen `venta.caja` (el join de mesas mapea
  // la venta sin la relación), así que el estado se lee con `getVenta`, que sí
  // carga `caja`. Es una fila más por selección de cuenta, en el mismo lugar
  // donde ya se cargan ítems, personalizaciones y estado de cobro.
  // ────────────────────────────────────────────────────────────────────────────

  /**
   * ¿La caja de esta venta sigue operable? Marca (o limpia) el aviso y los
   * tooltips de cobro.
   *
   * Criterio: **cualquier estado distinto de `ABIERTO`** (M8), el mismo que usa
   * el guard del backend. Si el estado no viene, no se bloquea nada: el guard
   * server-side tiene la última palabra y el fail-open es el mismo que el de
   * `revalidarCajaInterno`.
   */
  private async evaluarCuentaDeCajaCerrada(ventaId: number | null | undefined): Promise<void> {
    const id = Number(ventaId) || 0;
    if (!id) { this.limpiarAvisoCuentaCajaCerrada(); return; }
    let venta: any = null;
    try {
      venta = await firstValueFrom(this.repositoryService.getVenta(id));
    } catch (e) {
      console.warn('[pdv] no se pudo leer la caja de la cuenta; se sigue (fail-open):', e);
      this.limpiarAvisoCuentaCajaCerrada();
      return;
    }
    const cajaDeLaVenta = venta?.caja;
    if (!esEstadoCajaNoOperable(cajaDeLaVenta?.estado)) {
      this.limpiarAvisoCuentaCajaCerrada();
      return;
    }
    const ref = cajaDeLaVenta?.id ? ` #${cajaDeLaVenta.id}` : '';
    const cancelada = esEstadoCajaCancelada(cajaDeLaVenta?.estado);
    const cual = cancelada ? `Cuenta de una caja cancelada${ref}` : `Cuenta de una caja cerrada${ref}`;
    // TRANSFERIR sólo existe para mesa y comanda (`resolverOrigenTransferencia`
    // devuelve null en venta rápida y delivery), así que no se ofrece una salida
    // que el botón no tiene.
    const puedeTransferir = !!this.resolverOrigenTransferencia();
    this.cuentaDeCajaCerrada = true;
    this.avisoCuentaCajaCerrada = puedeTransferir
      ? `${cual}: transferila (pasa a la caja activa) o cancelala`
      : `${cual}: cancelala y volvé a cargarla en la caja activa`;
    this.tooltipCuentaCajaCerrada = puedeTransferir
      ? 'No hay reapertura de cajas y el cobro lo rechaza el backend. Usá TRANSFERIR para pasar la '
        + 'cuenta a la caja activa (la plata del turno entra al cajón de hoy), o cancelala.'
      : 'No hay reapertura de cajas y el cobro lo rechaza el backend. Cancelá esta cuenta y volvé a '
        + 'cargarla en la caja activa.';
    this.actualizarTextosTerminal(this.caja?.id);
  }

  private limpiarAvisoCuentaCajaCerrada(): void {
    if (!this.cuentaDeCajaCerrada && !this.avisoCuentaCajaCerrada) return;
    this.cuentaDeCajaCerrada = false;
    this.avisoCuentaCajaCerrada = '';
    this.tooltipCuentaCajaCerrada = '';
    this.actualizarTextosTerminal(this.caja?.id);
  }

  /** Id de la venta de la cuenta seleccionada, sea mesa, comanda o rápida. */
  private ventaSeleccionadaId(): number | null {
    return this.ventaRapidaActual?.id
      || this.selectedComanda?.venta?.id
      || this.selectedMesa?.venta?.id
      || null;
  }

  /**
   * El motivo "caja cerrada" pisa el del gate de terminal en los dos tooltips
   * de cobro: es el bloqueo que manda, y el que explica por qué el botón está
   * deshabilitado.
   */
  private aplicarMotivoCuentaEnTooltips(): void {
    if (!this.cuentaDeCajaCerrada) return;
    this.tooltipCobrar = this.tooltipCuentaCajaCerrada;
    this.tooltipCobroRapido = this.tooltipCuentaCajaCerrada;
  }

  /**
   * Relee la config del PdV justo antes de cobrar.
   *
   * El diálogo de configuración no se abre desde el PdV (va por el menú, el
   * home o el dashboard), así que sin esto un cambio de los flags no surtía
   * efecto hasta cerrar y reabrir la pestaña. Es una sola fila.
   */
  private async refrescarGateTerminal(): Promise<void> {
    if (this.esTerminalDeLaCaja) return;
    try {
      const cfg = await firstValueFrom(this.repositoryService.getPdvConfig());
      const config = Array.isArray(cfg) ? cfg[0] : cfg;
      if (config) this.pdvConfig = config;
    } catch { /* se mantiene lo que ya estaba */ }
    this.recomputarGateTerminal();
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Revalidación de la caja (D12)
  //
  // El 24/09 esta pestaña se quedó con la caja #122 en memoria después de que
  // se cerrara y siguió operando cinco horas contra ella. `this.caja` es un
  // snapshot: la fuente de verdad es el backend, y se le pregunta antes de
  // cada operación de plata, al recuperar el foco y cuando llega un aviso.
  // ────────────────────────────────────────────────────────────────────────────

  /**
   * Gate previo a toda operación que imputa plata a la caja.
   *
   * Devuelve `false` cuando la operación NO debe seguir; en ese caso el aviso
   * al usuario ya se mostró. Es **fail-open ante error de red**: bloquear el
   * cobro porque no se pudo confirmar un estado deja al local sin facturar, y
   * el guard server-side de la Fase 1 tiene la última palabra igual.
   *
   * ⚠️ Si alguna vez se degradara ese guard del backend, este fail-open deja
   * de ser gratis y hay que revisarlo junto con la degradación.
   */
  private async asegurarCajaAbierta(accion: string): Promise<boolean> {
    if (!this.caja) {
      await this.inicializarCaja();
      // `inicializarCaja` la setea por efecto lateral, así que se relee: el
      // narrowing de TypeScript todavía la cree `null` acá.
      const resuelta = this.caja as Caja | null;
      if (!resuelta) {
        this.snackBar.open(`No hay una caja abierta para ${accion}.`, 'CERRAR', { duration: 5000 });
        return false;
      }
      // Deliberado: NO se reintenta la acción original (B10). Reintentar sería
      // cobrar contra una caja que el cajero acaba de elegir en un diálogo que
      // le apareció por sorpresa, sin confirmar que es la correcta — y un cobro
      // imputado a la caja equivocada es justo el bug que este PR arregla.
      this.snackBar.open(
        `Seleccionaste la caja #${resuelta.id}, volvé a intentar ${accion}.`,
        'CERRAR',
        { duration: 6000 },
      );
      return false;
    }
    return await this.revalidarCaja();
  }

  /**
   * Una sola revalidación en vuelo. Los disparos concurrentes (foco +
   * `activeTab$` + IPC juntos) se cuelgan de la misma promesa, así que hay un
   * solo aviso y una sola reinicialización (B11).
   */
  private revalidarCaja(): Promise<boolean> {
    if (this.revalidacionEnCurso) return this.revalidacionEnCurso;
    this.revalidandoCaja = true;
    this.revalidacionEnCurso = this.revalidarCajaInterno().finally(() => {
      this.revalidandoCaja = false;
      this.revalidacionEnCurso = null;
    });
    return this.revalidacionEnCurso;
  }

  private async revalidarCajaInterno(): Promise<boolean> {
    const cajaId = this.caja?.id;
    if (!cajaId) return false;

    let fresca: Caja | null = null;
    try {
      fresca = await firstValueFrom(this.repositoryService.getCaja(cajaId));
    } catch (e) {
      console.warn('[pdv] no se pudo revalidar la caja; se sigue (fail-open):', e);
      return true;
    }

    if (fresca && (fresca as any).estado === CajaEstado.ABIERTO) {
      this.caja = fresca;
      return true;
    }

    await this.avisarCajaCerrada(cajaId);
    return false;
  }

  /**
   * Revalidación de fondo (foco, visibilidad, activación de la tab, evento,
   * polling). Sale sin hacer nada si el PdV todavía no tiene caja o si ya hay
   * una revalidación corriendo: los disparos de fondo no necesitan colgarse de
   * la promesa en vuelo, a diferencia de un click del cajero.
   */
  private revalidarCajaEnFondo(): void {
    if (!this.caja || this.revalidandoCaja) return;
    // Cierre propio en curso: el cambio de estado lo provocó este PdV y el
    // diálogo de conteo ya informa el resultado (éxito o CAJA_CERRADA ajena).
    if (this.cierrePropioCajaId != null && Number(this.caja.id) === this.cierrePropioCajaId) return;
    void this.revalidarCaja();
  }

  /**
   * Un `CAJA_CAMBIO` puede ser de cualquier caja del local (otra terminal abrió
   * la suya). Sólo interesa el de la caja propia; para las demás no hay nada
   * que revalidar.
   *
   * ⚠️ El `seq` de `CAJA_CAMBIO` es un `Date.now()` y **no se compara** contra
   * los `seq` de mesa/comanda: son secuencias distintas y mezclarlas
   * descartaría eventos válidos (B14).
   */
  private manejarEventoCajaCambio(payload: any): void {
    if (payload?.tipo !== 'CAJA_CAMBIO') return;
    const cajaId = Number(payload?.cajaId) || 0;
    if (!cajaId || !this.caja || Number(this.caja.id) !== cajaId) return;
    this.revalidarCajaEnFondo();
  }

  /** Aviso único + vuelta a elegir/abrir caja. */
  private async avisarCajaCerrada(cajaId: number): Promise<void> {
    this.caja = null;
    if (!this.avisoCajaCerradaAbierto) {
      this.avisoCajaCerradaAbierto = true;
      try {
        await firstValueFrom(this.dialog.open(ConfirmationDialogComponent, {
          width: '460px',
          disableClose: true,
          data: {
            title: 'ESTA CAJA YA FUE CERRADA',
            message: cajaId
              ? `La caja #${cajaId} ya fue cerrada, así que no se pueden registrar más operaciones en ella.\n\n`
                + 'Elegí una caja abierta o abrí una nueva para seguir vendiendo.'
              : 'La caja ya fue cerrada. Elegí una caja abierta o abrí una nueva para seguir vendiendo.',
            confirmText: 'ENTENDIDO',
            showCancel: false,
          },
        }).afterClosed());
      } finally {
        this.avisoCajaCerradaAbierto = false;
      }
    }
    await this.inicializarCaja();
  }

  /**
   * Traduce el rechazo `CAJA_CERRADA` del backend.
   *
   * El código viaja en el `message` porque es lo único que sobrevive a los tres
   * transportes (IPC lo prefija, `/api/rpc` responde `500 {error}` y el modo
   * cliente lo envuelve en `HTTP 500: {...}`). Devuelve `true` si lo manejó,
   * para que el llamador no muestre además su mensaje genérico.
   */
  private manejarErrorCajaCerrada(error: any): boolean {
    if (!esCajaCerrada(error)) return false;
    void this.avisarCajaCerrada(this.caja?.id ?? 0);
    return true;
  }

  /** Suscripciones que avisan de un cambio de caja sin que el usuario toque nada. */
  private escucharCambiosDeCaja(): void {
    // IPC: llega en standalone y en server (el handler corre en esta máquina).
    // En `mode=client` el método no existe / no dispara nunca: allá el aviso
    // llega por foco, por acción o por el polling de respaldo (RB-4).
    try {
      this.offMesaEvent = window.api?.onMesaEvent?.(
        (payload: any) => this.manejarEventoCajaCambio(payload),
      ) ?? null;
    } catch (e) {
      console.warn('[pdv] no se pudo suscribir a mesa-updates:', e);
    }

    // `activeTab$` es un BehaviorSubject: emite al suscribirse. El `skip(1)` va
    // ANTES del `filter` (M10): detrás descartaba la primera emisión que
    // MATCHEA, no el valor inicial, así que si el PdV no era la pestaña activa
    // al suscribirse —`escucharCambiosDeCaja()` corre después de
    // `inicializarCaja()`, que puede quedarse minutos en diálogos— la primera
    // activación real se comía el skip y no revalidaba: justo el disparador que
    // pide D12.
    // Los dos ids conviven: la hoja del menú abre la tab como `pdv-tab` y los
    // atajos del home/dashboard como `pdv`.
    this.activeTabSub = this.tabsService.activeTab$
      .pipe(
        skip(1),
        distinctUntilChanged(),
        filter((id) => id === 'pdv' || id === 'pdv-tab'),
      )
      .subscribe(() => this.revalidarCajaEnFondo());
  }

  /**
   * La pestaña colgada de fondo es EXACTAMENTE el caso del bug: el cajero
   * cerró la caja desde otra tab (o desde la PWA) y volvió al PdV.
   */
  @HostListener('window:focus')
  onWindowFocus(): void {
    this.revalidarCajaEnFondo();
  }

  @HostListener('document:visibilitychange')
  onVisibilityChange(): void {
    if (document.visibilityState === 'visible') this.revalidarCajaEnFondo();
  }

  /**
   * Load initial data from database (monedas, exchange rates, products)
   */
  async loadInitialData(): Promise<void> {
    try {
      // Load monedas
      this.monedas = await firstValueFrom(this.repositoryService.getMonedas());

      // Find principal moneda (assuming it's marked in the database with a principal flag)
      const principalMonedas = this.monedas.filter(m => m.principal === true);

      if (principalMonedas.length > 0) {
        this.principalMoneda = principalMonedas[0];
        this.principalMonedaId = this.principalMoneda.id || null;
      } else {
        // Fallback if no principal currency is marked
        console.warn('No principal currency found in database');
        this.principalMoneda = this.monedas[0];
        this.principalMonedaId = this.principalMoneda?.id || null;
      }

      // Load filtered currencies based on CajaMoneda configuration
      await this.loadCajaMonedasConfig();

      // Load exchange rates
      await this.loadExchangeRates();

      // Load tables (mesas)
      await this.loadMesas();

      // Load sectores de MESA (chips para filtrar mesas)
      this.sectores = await firstValueFrom(this.repositoryService.getSectoresActivos('MESA'));

      // Load comandas
      await this.loadComandas();

      // Load PdV config for tab default
      try {
        const pdvConfigs = await firstValueFrom(this.repositoryService.getPdvConfig());
        if (pdvConfigs) {
          const config = Array.isArray(pdvConfigs) ? pdvConfigs[0] : pdvConfigs;
          this.pdvConfig = config;
          if (config?.pdvTabDefault) {
            this.activeTab = config.pdvTabDefault as 'MESAS' | 'COMANDAS';
          }
          if (config?.atajosGridSize) {
            this.atajosGridSize = config.atajosGridSize;
          }
          if (config?.atajosProductosGridSize) {
            this.atajosProductosGridSize = config.atajosProductosGridSize;
          }
          // `deliveryHabilitado` es nuevo: en una base sin migrar llega
          // undefined, y ahi el modulo tiene que seguir visible.
          this.deliveryHabilitado = config?.deliveryHabilitado !== false;
          this.aplicarTiposDeVenta(config);
        }
      } catch (e) { /* use default */ }
      finally {
        // En `finally`: si la lectura falla, el gate se queda en fail-closed y
        // el aviso sigue siendo el correcto.
        this.recomputarGateTerminal();
      }

      // Después de leer la config: retomar puede pisar el modo "venta rápida vacía".
      await this.retomarVentaRapidaAbierta();

      try {
        const tienda: any = await firstValueFrom(this.repositoryService.getTiendaOnlineConfig());
        this.tiendaOnlineActiva = !!tienda?.activa;
      } catch { /* sin config legible se asume apagada */ }

      // Load atajo grupos
      await this.loadAtajoGrupos();

      // Initialize demo data
      this.initDemoData();

      // Calculate totals
      this.calculateTotals();

    } catch (error) {
      console.error('Error loading initial data:', error);
    }

    // SSE: conectar al stream de mesas/comandas en lugar de polling
    this.conectarSSEMesas();
  }

  /**
   * Refresca los dos badges del botón DELIVERY y avisa con un sonido cuando
   * entra un pedido nuevo. El sonido se genera con WebAudio en vez de un
   * archivo: no hay assets de audio en el proyecto y empaquetar uno para un
   * beep no se justifica.
   */
  private async refrescarContadoresDelivery(): Promise<void> {
    if (!this.deliveryHabilitado) return;
    // F10: se cuenta aunque la tienda esté apagada (la cola del diálogo también muestra lo que quedó:
    // cancelaciones pedidas, devoluciones). Sin el permiso de ver pedidos web, el conteo falla y no se muestra.
    {
      try {
        const res: any = await firstValueFrom(this.repositoryService.contarPedidosOnlinePendientes());
        // F10: `pendientes` (nuevos, piden cancelar, sin cocina) hace sonar el aviso; `total` es lo
        // que muestra la cola del diálogo de delivery, devoluciones incluidas (mismo criterio).
        const urgentes = Number(res?.pendientes ?? 0) || 0;
        // Con la tienda apagada sólo una cancelación pedida puede crecer: también avisa.
        if (urgentes > this.ultimoConteoPedidosOnline) this.sonarAvisoPedido();
        this.ultimoConteoPedidosOnline = urgentes;
        this.pedidosOnlinePendientesCount = Number(res?.total ?? urgentes) || 0;
      } catch {
        /* el badge no puede romper el PdV */
      }
    }
    try {
      const caja = this.caja?.id;
      if (caja) {
        const r: any = await firstValueFrom(
          this.repositoryService.deliveryListarPdv(caja, { page: 1, pageSize: 200 }),
        );
        const vivos = (r?.data || []).filter((d: any) =>
          ['ABIERTO', 'PARA_ENTREGA', 'EN_CAMINO'].includes(d?.estado));
        this.deliveriesPendientesCount = vivos.length;
      }
    } catch {
      /* idem */
    }
  }

  /** Beep de aviso. Deliberadamente distinto del resto: el local tiene ruido. */
  private sonarAvisoPedido(): void {
    try {
      const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const tono = (freq: number, inicio: number, dur: number) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, ctx.currentTime + inicio);
        gain.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + inicio + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + inicio + dur);
        osc.connect(gain); gain.connect(ctx.destination);
        osc.start(ctx.currentTime + inicio);
        osc.stop(ctx.currentTime + inicio + dur + 0.02);
      };
      // Dos notas ascendentes: se distingue de cualquier beep de error.
      tono(880, 0, 0.16);
      tono(1320, 0.18, 0.22);
      setTimeout(() => ctx.close().catch(() => {}), 900);
    } catch {
      /* sin audio no pasa nada */
    }
  }

  ngOnDestroy(): void {
    // SSE: cerrar conexión y limpiar timers. El `sseGen++` invalida cualquier
    // `conectarSSEMesas` que haya quedado a mitad de camino: sin eso su
    // `new EventSource(...)` se abría después de destruir el componente y ya no
    // había quién lo cierre.
    this.sseGen++;
    this.desconectarSSEMesas();
    if (this.coalesceTimer) clearTimeout(this.coalesceTimer);
    if (this.sseReconnectTimer) clearTimeout(this.sseReconnectTimer);
    if (this.fallbackPollTimer) clearInterval(this.fallbackPollTimer);
    
    if (this.pedidosOnlineInterval) {
      clearInterval(this.pedidosOnlineInterval);
    }
    if (this.focusBuscadorTimeout) {
      clearTimeout(this.focusBuscadorTimeout);
    }
    // Revalidación de caja: el listener IPC vive en el proceso principal y el
    // `activeTab$` en un BehaviorSubject de toda la app — los dos sobreviven a
    // la pestaña si no se los suelta, y seguirían revalidando (y abriendo
    // diálogos) sobre un componente destruido.
    if (this.offMesaEvent) {
      try { this.offMesaEvent(); } catch { /* ya desuscripto */ }
      this.offMesaEvent = null;
    }
    if (this.activeTabSub) {
      this.activeTabSub.unsubscribe();
      this.activeTabSub = null;
    }
  }

  private focusBuscadorTimeout: any = null;

  /**
   * Reenfoca el input de búsqueda de producto tras un pequeño delay.
   * Se usa al hacer click en una mesa/comanda u otro lugar del PdV, para que el
   * usuario pueda seguir escaneando/escribiendo productos sin reubicar el foco a mano.
   * No roba el foco si el usuario está escribiendo en el input de nombre de cliente
   * (u otro input de texto), ni si hay un diálogo abierto.
   */
  private focusBuscadorConDelay(delayMs = 500): void {
    if (this.focusBuscadorTimeout) {
      clearTimeout(this.focusBuscadorTimeout);
    }
    this.focusBuscadorTimeout = setTimeout(() => {
      this.focusBuscadorTimeout = null;
      // No interrumpir la edición del nombre del cliente.
      if (this.isEditingClienteName) return;
      // No robar el foco si hay un diálogo abierto (ej. cobro, asociar cliente).
      if (this.dialog.openDialogs.length > 0) return;
      const active = document.activeElement as HTMLElement | null;
      if (active) {
        const tag = active.tagName;
        const esInputTexto = tag === 'INPUT' || tag === 'TEXTAREA';
        const esBuscador = active.getAttribute('formControlName') === 'searchTerm';
        // Si está escribiendo en otro input (ej. nombre cliente), no interrumpir.
        if (esInputTexto && !esBuscador) return;
      }
      const searchTermInput = document.querySelector('input[formControlName="searchTerm"]');
      if (searchTermInput) {
        (searchTermInput as HTMLInputElement).focus();
      }
    }, delayMs);
  }

  /**
   * Estampa en la mesa el color y el tooltip que le corresponden.
   *
   * El color responde UNA pregunta: ¿la mesa tiene cuenta propia? El badge, que
   * ya existía, carga la otra dimensión: ¿hay comandas sentadas acá? Son dos
   * señales ortogonales, y colapsarlas destruye la distinción que necesita el
   * cajero — "no hay nada que cobrarle a la mesa" vs "hay cuenta de mesa Y
   * además comandas".
   *
   *   verde            vacía
   *   amarillo + badge sin cuenta de mesa, N comandas sentadas
   *   naranja          cuenta de mesa
   *   naranja + badge  cuenta de mesa + comandas → ⚠️ 2 cuentas o más
   *   azul             reservada (pisa a las demás)
   *
   * Se estampa en vez de calcularse en el template porque la regla 4 del
   * proyecto prohíbe funciones y getters en templates. ⚠️ Hay SIETE caminos que
   * escriben `mesas`; si alguno no llama a esto, el color se congela — y el más
   * traicionero es el de la mesa SELECCIONADA, que `refreshMesasSilent` saltea a
   * propósito para no pisar datos en edición.
   */
  private estamparMesa(mesa: any): void {
    if (!mesa) return;
    // La matriz de decisión vive en `mesa-estado.util.ts`, fuera del componente,
    // para que el test la importe en vez de replicarla: una copia se queda vieja
    // en silencio el día que alguien cambia la regla acá.
    const { clase, tooltip } = derivarEstadoVisualMesa(mesa);
    mesa._claseEstado = clase;
    mesa._tooltip = tooltip;

    // La card de detalle muestra la misma verdad que la tarjeta del plano.
    if (this.selectedMesa && mesa.id === this.selectedMesa.id) this.estamparDetalleMesa();
  }

  /** Estado de la mesa seleccionada, para la card de detalle (regla 4: sin
   *  funciones ni getters en el template). Se recalcula al seleccionar y al
   *  estampar. */
  mesaDetalleClase = '';
  mesaDetalleTexto = '';

  private estamparDetalleMesa(): void {
    const { clase, texto } = derivarEstadoDetalleMesa(this.selectedMesa as any);
    this.mesaDetalleClase = clase;
    this.mesaDetalleTexto = texto;
  }

  /**
   * Abre una comanda sentada en la mesa seleccionada.
   *
   * ⚠️ Se busca por id dentro de `this.comandas`, NO se reusa el objeto que
   * viene en `mesa.comandas`: son grafos distintos y `refreshComandasSilent`
   * sólo actualiza los de `this.comandas`. Reusar la referencia de la mesa deja
   * la comanda seleccionada congelada.
   */
  async abrirComandaDeMesa(comandaDeLaMesa: any): Promise<void> {
    if (!comandaDeLaMesa?.id) return;
    // Se revalida el ESTADO, no sólo la existencia: `getComandasActivas` devuelve
    // también las DISPONIBLE, y si otro cajero liberó la comanda entre el render
    // del chip y el click, `selectComanda` abriría el diálogo de asignar
    // mesa/sector — otra cosa completamente distinta a lo que se pidió.
    const viva = this.comandas.find((c: any) => c.id === comandaDeLaMesa.id);
    if (!viva || viva.estado !== 'OCUPADO') {
      this.snackBar.open('Esa comanda ya no está abierta', 'CERRAR', { duration: 3000 });
      await this.loadMesas();
      return;
    }
    this.activeTab = 'COMANDAS';
    await this.selectComanda(viva);
  }

  /** Estampa todas y recalcula el contador del tab, que también deriva. */
  private estamparMesas(): void {
    for (const mesa of this.mesas) this.estamparMesa(mesa);
    this.estamparDetalleMesa();  // por si la seleccionada no está en el array
    // El badge del tab cuenta lo mismo que pinta de naranja: cuentas de mesa.
    // Antes contaba por la columna cruda y quedaba desalineado con los colores.
    this.mesasOcupadasCount = this.mesas.filter(m => !!(m as any).venta).length;
  }

  /**
   * Refresh mesas sin afectar la selección actual
   */
  private async refreshMesasSilent(): Promise<void> {
    if (this.refreshingMesas) return;
    this.refreshingMesas = true;
    try {
      const mesasFrescas = await firstValueFrom(this.repositoryService.getPdvMesas());
      const mesasActivas = mesasFrescas.filter(m => m.activo).sort((a, b) => a.numero - b.numero);

      // Actualizar estado de cada mesa sin perder la selección
      for (const mesaFresca of mesasActivas) {
        const mesaLocal = this.mesas.find(m => m.id === mesaFresca.id);
        if (mesaLocal) {
          mesaLocal.estado = mesaFresca.estado;
          mesaLocal.comandas = mesaFresca.comandas;
          // Actualizar venta solo si no es la mesa seleccionada (para no pisar datos en edición)
          if (!this.selectedMesa || this.selectedMesa.id !== mesaLocal.id) {
            mesaLocal.venta = mesaFresca.venta;
          }
        }
      }

      // Agregar mesas nuevas que no existían
      for (const mesaFresca of mesasActivas) {
        if (!this.mesas.find(m => m.id === mesaFresca.id)) {
          this.mesas.push(mesaFresca);
        }
      }

      this.mesas = [...this.mesas];
      this.estamparMesas();
    } catch (error) {
      // Silencioso — no interrumpir al usuario
    } finally {
      this.refreshingMesas = false;
    }
  }

  /**
   * Load tables (mesas) from the database
   */
  async loadMesas(): Promise<void> {
    this.loadingMesas = true;
    try {
      // Get all active tables
      this.mesas = await firstValueFrom(this.repositoryService.getPdvMesas()) as MesaVm[];

      // Filter for active tables
      this.mesas = this.mesas.filter(mesa => mesa.activo);

      // Sort tables by number
      this.mesas.sort((a, b) => a.numero - b.numero);
      this.estamparMesas();

      console.log(`Loaded ${this.mesas.length} tables`);
    } catch (error) {
      console.error('Error loading tables:', error);
      // Initialize empty array on error
      this.mesas = [];
    } finally {
      this.loadingMesas = false;
    }
  }

  /**
   * Load tables by sector
   */
  async loadMesasBySector(sectorId: number): Promise<void> {
    this.loadingMesas = true;
    try {
      this.selectedSectorId = sectorId;
      // Get tables by sector
      this.mesas = await firstValueFrom(this.repositoryService.getPdvMesasBySector(sectorId)) as MesaVm[];

      // Filter for active tables
      this.mesas = this.mesas.filter(mesa => mesa.activo);

      // Sort tables by number
      this.mesas.sort((a, b) => a.numero - b.numero);
      this.estamparMesas();

      console.log(`Loaded ${this.mesas.length} tables for sector ${sectorId}`);
    } catch (error) {
      console.error(`Error loading tables for sector ${sectorId}:`, error);
      // Initialize empty array on error
      this.mesas = [];
    } finally {
      this.loadingMesas = false;
    }
  }

  /**
   * Reset sector filter and load all tables
   */
  async resetMesasFilter(): Promise<void> {
    this.selectedSectorId = null;
    await this.loadMesas();
  }

  // --- Comandas ---

  async loadComandas(): Promise<void> {
    this.loadingComandas = true;
    try {
      this.comandas = await firstValueFrom(this.repositoryService.getComandasActivas());
      this.comandas.sort((a: any, b: any) => a.numero - b.numero);
      this.comandasOcupadasCount = this.comandas.filter((c: any) => c.estado === 'OCUPADO').length;
    } catch (error) {
      console.error('Error loading comandas:', error);
      this.comandas = [];
    } finally {
      this.loadingComandas = false;
    }
  }

  private async refreshComandasSilent(): Promise<void> {
    if (this.refreshingComandas) return;
    this.refreshingComandas = true;
    try {
      const comandasFrescas = await firstValueFrom(this.repositoryService.getComandasActivas());
      const sorted = comandasFrescas.sort((a: any, b: any) => a.numero - b.numero);

      // Para las ocupadas, cargar venta abierta
      for (const cf of sorted) {
        if (cf.estado === 'OCUPADO') {
          const conVenta = await firstValueFrom(this.repositoryService.getComandaWithVenta(cf.id));
          if (conVenta) {
            cf.venta = conVenta.venta;
          }
        }
      }

      // Actualizar sin perder selección
      for (const cf of sorted) {
        const local = this.comandas.find((c: any) => c.id === cf.id);
        if (local) {
          local.estado = cf.estado;
          local.pdv_mesa = cf.pdv_mesa;
          local.sector = cf.sector;
          if (!this.selectedComanda || this.selectedComanda.id !== local.id) {
            local.venta = cf.venta;
          }
        }
      }

      // Agregar nuevas
      for (const cf of sorted) {
        if (!this.comandas.find((c: any) => c.id === cf.id)) {
          this.comandas.push(cf);
        }
      }

      // Remover las que ya no están activas
      this.comandas = this.comandas.filter((c: any) => sorted.find((cf: any) => cf.id === c.id));
      this.comandasOcupadasCount = this.comandas.filter((c: any) => c.estado === 'OCUPADO').length;
    } catch (error) {
      // Silencioso
    } finally {
      this.refreshingComandas = false;
    }
  }

  /**
   * Con una venta rápida abierta no se cambia de contexto. Todas las
   * operaciones del PdV priorizan `ventaRapidaActual`: elegir una mesa la
   * mostraba pero seguía operando sobre la venta rápida, y elegir una comanda la
   * soltaba ABIERTA, huérfana y sin forma de volver a ella.
   */
  private bloqueaPorVentaRapida(): boolean {
    // Sin venta creada todavía (nada cargado) se sale sin preguntar.
    this.salirModoVentaRapidaVacio();
    if (!this.ventaRapidaActual || this.deliveryActual) return false;
    this.snackBar.open('Hay una venta rápida abierta: cobrala o cancelala (F4) antes de elegir una mesa o comanda.', 'OK', { duration: 5000 });
    return true;
  }

  async selectComanda(comanda: any): Promise<void> {
    if (this.bloqueaPorVentaRapida()) return;
    if (comanda.estado === 'DISPONIBLE') {
      // Abrir dialogo para asignar mesa/sector
      const dialogRef = this.dialog.open(AbrirComandaDialogComponent, {
        width: '450px',
        data: {
          comanda,
          mesas: this.mesas,
          sectores: this.sectores
        } as AbrirComandaDialogData
      });

      const result: AbrirComandaDialogResult | null = await firstValueFrom(dialogRef.afterClosed());
      if (!result) return;

      try {
        await firstValueFrom(this.repositoryService.abrirComanda(comanda.id, result));
        // Recargar comanda con venta
        const updated = await firstValueFrom(this.repositoryService.getComandaWithVenta(comanda.id));
        if (updated) {
          comanda.estado = updated.estado;
          comanda.pdv_mesa = updated.pdv_mesa;
          comanda.sector = updated.sector;
          comanda.observacion = updated.observacion;
          comanda.venta = updated.venta;
        }
      } catch (error) {
        console.error('Error abriendo comanda:', error);
        return;
      }
    }

    // Seleccionar comanda (OCUPADO)
    this.selectedComanda = comanda;
    this.selectedMesa = null;
    this.ventaRapidaActual = null;
    this.modoVentaRapida = this.soloVentaRapida;
    this.deliveryActual = null;
    this.isEditingClienteName = false;

    // Cargar nombre cliente si hay venta
    if (comanda.venta?.nombreCliente) {
      this.clienteNameForm.get('nombre')?.setValue(comanda.venta.nombreCliente);
    } else {
      this.clienteNameForm.get('nombre')?.setValue('');
    }

    // Cargar items de la venta
    if (comanda.venta?.id) {
      await this.loadVentaItemsForVenta(comanda.venta.id);
    } else {
      this.ventaItemsDataSource.data = [];
      this.calculateTotals();
      this.limpiarAvisoCuentaCajaCerrada();
    }

    // Devolver el foco al buscador de productos tras un pequeño delay.
    this.focusBuscadorConDelay();
  }

  private async loadVentaItemsForVenta(ventaId: number): Promise<void> {
    try {
      const items = await firstValueFrom(this.repositoryService.getVentaItems(ventaId));
      for (const item of items) {
        await this.cargarPersonalizacionesItem(item);
      }
      this.ventaItemsDataSource.data = items;
      this.calculateTotals();
      await this.loadEstadoCobroActual(ventaId);
      // M3: ¿esta cuenta quedó en una caja que ya se cerró?
      await this.evaluarCuentaDeCajaCerrada(ventaId);
    } catch (error) {
      console.error('Error loading venta items:', error);
      this.ventaItemsDataSource.data = [];
      this.calculateTotals();
      this.resetEstadoCobro();
    }
  }

  /**
   * Carga el estado de cobro por ítem (PAGADO/PARCIAL/PENDIENTE) y el resumen
   * en bruto. Estampa `_estadoCobro` y `_montoCubierto` en cada VentaItem para
   * el template (sin funciones en la vista).
   */
  private async loadEstadoCobroActual(ventaId: number): Promise<void> {
    try {
      const estado: any = await firstValueFrom(this.repositoryService.getEstadoCobroVenta(ventaId));
      if (!estado) { this.resetEstadoCobro(); return; }
      const map = new Map<number, any>();
      for (const e of (estado.items || [])) map.set(e.id, e);
      for (const item of this.ventaItemsDataSource.data) {
        const e = map.get(item.id);
        (item as any)._estadoCobro = e?.estado || 'PENDIENTE';
        (item as any)._montoCubierto = Number(e?.montoCubierto || 0);
      }
      this.ventaItemsDataSource.data = [...this.ventaItemsDataSource.data];
      this.cobroDeudaBruta = Number(estado.deudaBruta || 0);
      this.cobroPagado = Number(estado.totalCubierto || 0);
      this.cobroSaldo = Number(estado.pendienteBruto || 0);
      this.hayCobroParcial = this.cobroPagado > 0.5;
    } catch (error) {
      console.error('Error cargando estado de cobro:', error);
      this.resetEstadoCobro();
    }
  }

  private resetEstadoCobro(): void {
    this.cobroDeudaBruta = 0;
    this.cobroPagado = 0;
    this.cobroSaldo = 0;
    this.hayCobroParcial = false;
  }

  /**
   * Bloquea acciones sobre un ítem que ya tiene cobertura de pago (parcial o
   * total): editar, cancelar, personalizar o mover. Hay que anular la ronda de
   * cobro primero. Devuelve true si está bloqueado (y avisa).
   */
  private bloqueadoPorCobro(item: VentaItem, accion: string): boolean {
    if (Number((item as any)?._montoCubierto || 0) > 0.5) {
      this.snackBar.open(
        `No se puede ${accion} un ítem ya pagado. Anulá el cobro parcial primero.`,
        'OK',
        { duration: 4000 }
      );
      return true;
    }
    return false;
  }

  /** El mismo texto que manda el servidor (deuda-venta.utils, MENSAJE_VENTA_DEUDA_COBRADA). */
  private static readonly MENSAJE_DEUDA_COBRADA =
    'Esta venta tiene una deuda a cuenta con cobros y no se puede modificar. Para corregirla, anulá primero el cobro de la cuenta por cobrar.';

  private ventaIdDe(item?: VentaItem | null): number | null {
    const v: any = (item as any)?.venta || this.ventaRapidaActual || this.selectedComanda?.venta || this.selectedMesa?.venta;
    return Number(v?.id) || null;
  }

  /**
   * Una venta a cuenta cuya deuda ya tiene cobros no se edita (PLAN-tienda-deuda-editada). Se
   * pregunta ANTES de tocar nada: personalizar borra y vuelve a crear, y un rechazo a mitad de
   * camino dejaba el ítem sin sus personalizaciones. Si no se puede saber (modo cliente, error de
   * red) se deja seguir: el servidor lo frena igual.
   */
  private async bloqueadaPorDeuda(ventaId: number | null): Promise<boolean> {
    if (!ventaId) return false;
    try {
      const r = await firstValueFrom(this.repositoryService.getEstadoDeudaVenta(ventaId));
      if (!r?.bloqueada) return false;
    } catch {
      return false;
    }
    this.snackBar.open(PdvComponent.MENSAJE_DEUDA_COBRADA, 'CERRAR', { duration: 8000, panelClass: 'error-snackbar' });
    return true;
  }

  private async cerrarComandaActual(): Promise<void> {
    if (!this.selectedComanda) return;
    try {
      await firstValueFrom(this.repositoryService.cerrarComanda(this.selectedComanda.id));
      this.selectedComanda.estado = 'DISPONIBLE';
      this.selectedComanda.venta = null;
      this.selectedComanda.pdv_mesa = null;
      this.selectedComanda.sector = null;
      this.selectedComanda = null;
    } catch (error: any) {
      console.error('Error cerrando comanda:', error);
      if (String(error?.message || error).includes('COMANDA_TIENE_VENTA_ABIERTA')) {
        this.snackBar.open(
          `La comanda ${this.selectedComanda?.numero ?? ''} tiene otra cuenta abierta: no se liberó. Cobrala o cancelala desde la comanda.`,
          'CERRAR',
          { duration: 8000 },
        );
      }
    }
  }

  /**
   * Mover comanda a otra mesa/sector (cambia ubicación, no toca la venta)
   */
  moverComanda(): void {
    if (!this.selectedComanda || this.selectedComanda.estado !== 'OCUPADO') return;

    const dialogRef = this.dialog.open(AbrirComandaDialogComponent, {
      width: '450px',
      data: {
        comanda: this.selectedComanda,
        mesas: this.mesas,
        sectores: this.sectores,
        isEditing: true
      } as AbrirComandaDialogData
    });

    dialogRef.afterClosed().subscribe(async (result: AbrirComandaDialogResult | null) => {
      if (!result || !this.selectedComanda) return;
      try {
        const updateData: any = {
          pdv_mesa: result.mesaId ? { id: result.mesaId } : null,
          sector: result.sectorId ? { id: result.sectorId } : null,
          observacion: result.observacion || null,
        };
        await firstValueFrom(this.repositoryService.updateComanda(this.selectedComanda.id, updateData));

        // Recargar comanda
        const updated = await firstValueFrom(this.repositoryService.getComandaWithVenta(this.selectedComanda.id));
        if (updated) {
          this.selectedComanda.pdv_mesa = updated.pdv_mesa;
          this.selectedComanda.sector = updated.sector;
          this.selectedComanda.observacion = updated.observacion;
        }
      } catch (error) {
        console.error('Error al mover comanda:', error);
      }
    });
  }

  // --- Atajos (accesos rápidos) ---

  async loadAtajoGrupos(): Promise<void> {
    try {
      this.atajoGrupos = await firstValueFrom(this.repositoryService.getPdvAtajoGrupos());
      // Reload grid sizes from config
      try {
        const config = await firstValueFrom(this.repositoryService.getPdvConfig());
        const cfg = Array.isArray(config) ? config[0] : config;
        if (cfg?.atajosGridSize) this.atajosGridSize = cfg.atajosGridSize;
        if (cfg?.atajosProductosGridSize) this.atajosProductosGridSize = cfg.atajosProductosGridSize;
      } catch (e) { /* keep current */ }
      // Auto-select first grupo or reload current
      if (this.atajoGrupos.length > 0) {
        const currentGrupo = this.selectedAtajoGrupo
          ? this.atajoGrupos.find((g: any) => g.id === this.selectedAtajoGrupo.id) || this.atajoGrupos[0]
          : this.atajoGrupos[0];
        await this.selectAtajoGrupo(currentGrupo);
      }
    } catch (error) {
      console.error('Error loading atajo grupos:', error);
    }
  }

  async selectAtajoGrupo(grupo: any): Promise<void> {
    this.selectedAtajoGrupo = grupo;
    try {
      this.atajoItemsDelGrupo = await firstValueFrom(this.repositoryService.getPdvAtajoItemsByGrupo(grupo.id));
    } catch (error) {
      console.error('Error loading atajo items:', error);
      this.atajoItemsDelGrupo = [];
    }
  }

  onAtajoItemClick(item: any): void {
    const dialogRef = this.dialog.open(AtajoProductosDialogComponent, {
      width: '55%',
      height: '70%',
      panelClass: 'atajo-productos-dialog-container',
      data: {
        atajoItemId: item.id,
        atajoItemNombre: item.nombre,
        gridSize: this.atajosProductosGridSize,
        // Propagar la cantidad actual del buscador al panel de accesos directos.
        cantidad: Number(this.searchForm.get('cantidad')?.value) || 1,
      }
    });

    dialogRef.afterClosed().subscribe(async (result: any) => {
      if (result?.isVariacionSelection && result?.producto) {
        // ELABORADO_CON_VARIACION: abrir diálogo de selección de variaciones
        const cantidad = result.cantidad || 1;
        const variacionResult = await this.openSeleccionarVariacionDialog(result.producto, cantidad);
        if (variacionResult) {
          await this.addVariacionItem(result.producto, variacionResult);
        }
      } else if (result?.producto && result?.precioVenta) {
        const producto = result.producto;
        const presentacion = result.presentacion || producto.presentaciones?.[0] || null;
        const precioVenta = result.precioVenta;
        const cantidad = result.cantidad || 1;
        await this.addProduct(producto, presentacion, cantidad, precioVenta);
      }
    });
  }

  openAtajoConfig(): void {
    const dialogRef = this.dialog.open(AtajoConfigDialogComponent, {
      width: '90vw',
      maxWidth: '90vw',
      height: '80vh',
      panelClass: 'atajo-config-dialog-container'
    });

    dialogRef.afterClosed().subscribe(async () => {
      await this.loadAtajoGrupos();
    });
  }


  // Get all mesas (for template)
  get availableMesas(): PdvMesa[] {
    return this.mesas.filter(mesa => !mesa.reservado);
  }

  // Get reserved mesas (for template)
  get reservedMesas(): PdvMesa[] {
    return this.mesas.filter(mesa => mesa.reservado);
  }

  // Get table numbers (from loaded mesas)
  get tableNumbers(): number[] {
    return this.mesas.map(mesa => mesa.numero);
  }

  /**
   * Load caja-monedas configuration to filter currencies
   */
  async loadCajaMonedasConfig(): Promise<void> {
    this.loadingConfig = true;
    try {
      // Get active caja-monedas configuration
      const cajaMonedas = await firstValueFrom(this.repositoryService.getCajasMonedas());

      // Create a map for quick lookup and to maintain order
      const configuredMonedas = new Map<number, CajaMoneda>();

      // Filter for active configurations and sort by orden
      const activeCajaMonedas = cajaMonedas
        .filter(cm => cm.activo)
        .sort((a, b) => {
          const ordenA = a.orden ? parseInt(a.orden) : 999;
          const ordenB = b.orden ? parseInt(b.orden) : 999;
          return ordenA - ordenB;
        });

      // Add to map in order
      activeCajaMonedas.forEach(cm => {
        if (cm.moneda && cm.moneda.id) {
          configuredMonedas.set(cm.moneda.id, cm);
        }
      });

      // Filter monedas based on active caja-moneda configurations
      this.filteredMonedas = this.monedas.filter(moneda =>
        moneda.id && configuredMonedas.has(moneda.id)
      );

      // If principal moneda is not in filtered list, add it
      if (this.principalMoneda && !this.filteredMonedas.some(m => m.id === this.principalMoneda?.id)) {
        this.filteredMonedas.unshift(this.principalMoneda);
      }

      console.log(`Loaded ${this.filteredMonedas.length} configured currencies`);

    } catch (error) {
      console.error('Error loading caja-monedas configuration:', error);
      // On error, use all monedas as fallback
      this.filteredMonedas = [...this.monedas];
    } finally {
      this.loadingConfig = false;
    }
  }

  /**
   * Load exchange rates from the database
   */
  async loadExchangeRates(): Promise<void> {
    this.loadingExchangeRates = true;
    try {
      // Get all active exchange rates
      this.exchangeRates = await firstValueFrom(this.repositoryService.getMonedasCambio());

      // Filter for active exchange rates
      this.exchangeRates = this.exchangeRates.filter(rate => rate.activo);
    } catch (error) {
      console.error('Error loading exchange rates:', error);
    } finally {
      this.loadingExchangeRates = false;
    }
  }

  /**
   * Calculate totals for each currency based on items in cart
   */
  calculateTotals(): void {
    if (!this.principalMoneda) return;

    // Calculate grand total in principal currency if estado is ACTIVO only
    const totalInPrincipal = this.ventaItemsDataSource.data.filter(item => item.estado === EstadoVentaItem.ACTIVO).reduce((sum, item) => sum + (item.precioVentaUnitario + (item.precioAdicionales || 0) - item.descuentoUnitario) * item.cantidad, 0);

    // Clear previous calculations
    this.monedasWithTotals = [];

    // Add principal currency with its total
    this.monedasWithTotals.push({
      moneda: this.principalMoneda,
      total: totalInPrincipal
    });

    // Initialize saldos for principal currency
    this.saldos.set(this.principalMoneda.id!, totalInPrincipal);

    // For each filtered currency that is not the principal, calculate its total
    this.filteredMonedas.forEach(moneda => {
      if (moneda.id === this.principalMoneda?.id) return; // Skip principal

      // Tasa: cantidad de PRINCIPAL que vale 1 unidad de OTRA. Aceptamos un solo
      // sentido en BD ("USD->PYG: 7500" significa 1 USD = 7500 Gs), porque
      // PYG->X = totalPYG / 7500 funciona en ambos sentidos del registro.
      const rateRecord = this.exchangeRates.find(rate =>
        (rate.monedaOrigen?.id === this.principalMoneda?.id && rate.monedaDestino?.id === moneda.id) ||
        (rate.monedaOrigen?.id === moneda.id && rate.monedaDestino?.id === this.principalMoneda?.id)
      );

      if (rateRecord && rateRecord.compraLocal) {
        const total = totalInPrincipal / rateRecord.compraLocal;
        this.monedasWithTotals.push({ moneda: moneda, total });
        this.saldos.set(moneda.id!, total);
      } else {
        console.warn(`No exchange rate found between ${this.principalMoneda?.denominacion} and ${moneda.denominacion}`);
        this.monedasWithTotals.push({ moneda: moneda, total: 0 });
        this.saldos.set(moneda.id!, 0);
      }
    });
  }

  // Initialize some demo data
  private initDemoData(): void {
    // Demo venta items

  }

  // Remove item from cart
  async removeItem(item: VentaItem): Promise<void> {
    if (await this.bloqueadaPorDeuda(this.ventaIdDe(item))) return;
    //perform delete from database, if success then remove from ventaItems
    this.repositoryService.deleteVentaItem(item.id!).subscribe({
      next: (success) => {
        if (success) {
          this.ventaItemsDataSource.data = this.ventaItemsDataSource.data.filter(i => i.id !== item.id);
          this.calculateTotals();
        }
      },
      error: (error) => this.mostrarErrorItem(error, 'NO SE PUDO QUITAR EL ITEM'),
    });
  }

  // Edit item from cart
  async personalizarItem(item: VentaItem): Promise<void> {
    if (this.bloqueadoPorCobro(item, 'personalizar')) return;
    if (await this.bloqueadaPorDeuda(this.ventaIdDe(item))) return;
    const recetaId = (item.producto as any)?.receta?.id;
    if (!recetaId) {
      // Si no tiene receta, buscar el producto completo con relación receta
      const producto = await firstValueFrom(this.repositoryService.getProducto(item.producto?.id));
      if (!producto?.receta?.id) return; // No tiene receta, no se puede personalizar
      (item.producto as any).receta = producto.receta;
    }

    // Cargar personalizaciones existentes para pasarlas al diálogo
    const [existingAdicionales, existingModificaciones, existingObs] = await Promise.all([
      firstValueFrom(this.repositoryService.getVentaItemAdicionales(item.id)),
      firstValueFrom(this.repositoryService.getVentaItemIngredienteModificaciones(item.id)),
      firstValueFrom(this.repositoryService.getObservacionesByVentaItem(item.id)),
    ]);

    const ingredientesRemovidos = (existingModificaciones || [])
      .filter((m: any) => m.tipoModificacion === 'REMOVIDO')
      .map((m: any) => m.recetaIngrediente?.id);
    const ingredientesIntercambiados = (existingModificaciones || [])
      .filter((m: any) => m.tipoModificacion === 'INTERCAMBIADO')
      .map((m: any) => ({
        recetaIngredienteId: m.recetaIngrediente?.id,
        reemplazoProductoId: m.ingredienteReemplazo?.id,
      }));
    const adicionalesSeleccionados = (existingAdicionales || []).map((a: any) => a.adicional?.id);
    // La fila de la nota libre cuelga del sentinel NOTA DEL CLIENTE, así que se
    // excluye de los chips seleccionados: si no, el sentinel volvería marcado
    // como si fuera una observación del catálogo elegida por el cajero.
    const observacionIds = (existingObs || [])
      .filter((o: any) => o.observacion?.id && !o.observacionLibre)
      .map((o: any) => o.observacion.id);
    const observacionLibre = (existingObs || []).find((o: any) => o.observacionLibre)?.observacionLibre || '';

    const dialogRef = this.dialog.open(PersonalizarProductoDialogComponent, {
      width: '750px',
      maxHeight: '90vh',
      data: {
        producto: item.producto,
        presentacion: item.presentacion,
        precioVenta: item.precioVentaPresentacion,
        cantidad: item.cantidad,
        modoEdicion: true,
        ingredientesRemovidos,
        ingredientesIntercambiados,
        adicionalesSeleccionados,
        observacionIds,
        observacionLibre,
      },
      disableClose: true,
    });

    const result = await firstValueFrom(dialogRef.afterClosed());
    if (!result) return;

    try {
      // Limpiar personalizaciones anteriores
      const oldAdicionales = existingAdicionales;
      const oldModificaciones = existingModificaciones;
      const oldObs = existingObs;

      const deletePromises: Promise<any>[] = [];
      for (const a of (oldAdicionales || [])) {
        deletePromises.push(firstValueFrom(this.repositoryService.deleteVentaItemAdicional(a.id)));
      }
      for (const m of (oldModificaciones || [])) {
        deletePromises.push(firstValueFrom(this.repositoryService.deleteVentaItemIngredienteModificacion(m.id)));
      }
      for (const o of (oldObs || [])) {
        deletePromises.push(firstValueFrom(this.repositoryService.deleteVentaItemObservacion(o.id)));
      }
      await Promise.all(deletePromises);

      // Actualizar cantidad y precioAdicionales en el item
      item.cantidad = result.cantidad;
      item.precioAdicionales = result.precioAdicionalTotal;
      await firstValueFrom(this.repositoryService.updateVentaItem(item.id!, {
        cantidad: result.cantidad,
        precioAdicionales: result.precioAdicionalTotal,
      }));

      // Persistir nuevas personalizaciones
      await this.persistirPersonalizacion(item.id, result);
      // Si el ítem ya estaba en cocina, sale de nuevo marcado MODIFICADO.
      await this.reimprimirItemModificado(item);

      // Recargar datos para la vista
      await this.cargarPersonalizacionesItem(item);
      this.ventaItemsDataSource.data = [...this.ventaItemsDataSource.data];
      this.calculateTotals();
    } catch (error) {
      console.error('Error al personalizar item:', error);
      this.mostrarErrorItem(error, 'NO SE PUDO PERSONALIZAR EL ITEM');
    }
  }

  async editItem(item: VentaItem): Promise<void> {
    if (this.bloqueadoPorCobro(item, 'editar')) return;
    if (await this.bloqueadaPorDeuda(this.ventaIdDe(item))) return;
    const dialogRef = this.dialog.open(EditVentaItemDialogComponent, {
      width: '400px',
      data: { ventaItem: item },
    });

    dialogRef.afterClosed().subscribe(async (result) => {
      if (result) {
        try {
          const cantidadAntes = item.cantidad;
          // Construir entrada de historial con valores anteriores
          const historialEntry = {
            fecha: new Date().toISOString(),
            usuario: this.authService.currentUser?.persona?.nombre || 'N/A',
            cantidadAnterior: item.cantidad,
            descuentoAnterior: item.descuentoUnitario,
            cantidadNueva: result.cantidad,
            descuentoNuevo: result.descuentoUnitario,
          };

          // Parsear historial existente o crear array nuevo
          let historial: any[] = [];
          try {
            historial = item.historialCambios ? JSON.parse(item.historialCambios) : [];
          } catch { historial = []; }
          historial.push(historialEntry);

          // Actualizar item in-place
          await firstValueFrom(this.repositoryService.updateVentaItem(item.id, {
            cantidad: result.cantidad,
            descuentoUnitario: result.descuentoUnitario,
            modificado: true,
            modificadoPor: this.authService.currentUser,
            horaModificacion: new Date(),
            historialCambios: JSON.stringify(historial),
          }));

          // Actualizar objeto local
          item.cantidad = result.cantidad;
          item.descuentoUnitario = result.descuentoUnitario;
          item.modificado = true;
          item.historialCambios = JSON.stringify(historial);

          // Guardar observaciones. El diálogo precarga lo que el ítem ya tenía y
          // devuelve la selección COMPLETA, así que hay que reconciliar: borrar
          // las actuales y recrear. Sin esto, cada "Editar" (aunque sólo cambies
          // la cantidad) volvía a insertar todo y las observaciones se
          // multiplicaban en pantalla y en la comanda. Mismo criterio que
          // `personalizarItem()` y que el flujo de mobile.
          const obsActuales = await firstValueFrom(this.repositoryService.getObservacionesByVentaItem(item.id));
          // Para cocina importa la cantidad y las observaciones (no el descuento).
          const huboCambioCocina = huboCambioParaCocina(
            {
              cantidad: cantidadAntes,
              observacionIds: (obsActuales || []).filter((o: any) => o.observacion?.id).map((o: any) => o.observacion.id),
              observacionLibre: (obsActuales || []).find((o: any) => o.observacionLibre)?.observacionLibre,
            },
            { cantidad: result.cantidad, observacionIds: result.observacionIds || [], observacionLibre: result.observacionLibre },
          );
          for (const o of (obsActuales || [])) {
            await firstValueFrom(this.repositoryService.deleteVentaItemObservacion(o.id));
          }
          // Una fila por observación del catálogo (sin la nota adentro — antes se
          // repetía en todas) + una sola fila para la nota libre, que el handler
          // cuelga del sentinel NOTA DEL CLIENTE.
          for (const obsId of (result.observacionIds || [])) {
            await firstValueFrom(this.repositoryService.createVentaItemObservacion({
              ventaItem: { id: item.id },
              observacion: { id: obsId },
            }));
          }
          if (result.observacionLibre) {
            await firstValueFrom(this.repositoryService.createVentaItemObservacion({
              ventaItem: { id: item.id },
              observacionLibre: result.observacionLibre,
            }));
          }

          // Si el ítem ya estaba en cocina, sale de nuevo marcado MODIFICADO
          // (cantidad u observaciones nuevas que, si no, nunca llegaban).
          if (huboCambioCocina) await this.reimprimirItemModificado(item);

          // Recargar personalizaciones del item
          await this.cargarPersonalizacionesItem(item);

          // Refrescar tabla
          this.ventaItemsDataSource.data = [...this.ventaItemsDataSource.data];
          this.calculateTotals();
        } catch (error) {
          console.error('Error al editar item:', error);
          this.mostrarErrorItem(error, 'NO SE PUDO EDITAR EL ITEM');
        }
      }
    });
  }

  /**
   * #412: el servidor cancela igual un ítem que ya salió en una factura emitida,
   * pero lo marca (avisoFactura). Acá se le avisa al cajero, una sola vez aunque
   * sean varios ítems, con los números de factura.
   */
  private avisarItemFacturado(...respuestas: any[]): void {
    const avisos = respuestas.map(r => r?.avisoFactura).filter(Boolean);
    if (!avisos.length) return;
    const numeros = Array.from(new Set(avisos.flatMap((a: any) => a.facturas || [])));
    this.snackBar.open(
      `${avisos[0].mensaje}${numeros.length ? ` Factura: ${numeros.join(', ')}.` : ''}`,
      'OK',
      { duration: 12000, panelClass: ['error-snackbar'] }
    );
  }

  // Cancel item from cart
  async cancelItem(item: VentaItem): Promise<void> {
    if (this.bloqueadoPorCobro(item, 'cancelar')) return;
    if (await this.bloqueadaPorDeuda(this.ventaIdDe(item))) return;
    // update item with estado = CANCELADO, cancelado_por = current user, cancelado_fecha = current date,
    const antes = { estado: item.estado, canceladoPor: item.canceladoPor, horaCancelado: item.horaCancelado };
    item.estado = EstadoVentaItem.CANCELADO;
    item.canceladoPor = this.authService.currentUser;
    item.horaCancelado = new Date();
    this.repositoryService.updateVentaItem(item.id!, item).subscribe({
      next: (success) => {
        if (success) {
          // El servidor pudo anotar la cancelación en el historial: la copia en
          // pantalla se actualiza para que un guardado posterior no la pise.
          if ((success as any).historialCambios !== undefined) item.historialCambios = (success as any).historialCambios;
          this.calculateTotals();
          this.avisarItemFacturado(success);
        }
      },
      error: (error) => {
        // El servidor no lo canceló: la pantalla vuelve a mostrar el ítem como estaba.
        Object.assign(item, antes);
        this.calculateTotals();
        this.mostrarErrorItem(error, 'NO SE PUDO CANCELAR EL ITEM');
      },
    });
  }

  // Add product to cart
  async addProduct(producto: Producto, presentacion: Presentacion, cantidad: number, precioVenta?: PrecioVenta): Promise<void> {
    console.log('Adding new producto');

    // Forzar cantidad entera si unidadBase es UNIDAD
    if (producto.unidadBase === 'UNIDAD') {
      cantidad = Math.max(1, Math.round(cantidad));
    }

    // Si es BUFFET_POR_PESO, abrir diálogo de pesaje (cobro por kilo).
    if (producto.tipo === ProductoTipo.BUFFET_POR_PESO) {
      try {
        await this.addBuffetPorPesoItem(producto, presentacion, precioVenta);
      } catch (error) {
        console.error('Error en flujo de buffet por peso:', error);
      }
      return;
    }

    // Si es ELABORADO_CON_VARIACION, abrir diálogo de selección de variaciones
    if (producto.tipo === ProductoTipo.ELABORADO_CON_VARIACION) {
      try {
        const variacionResult = await this.openSeleccionarVariacionDialog(producto, cantidad);
        if (!variacionResult) return; // Cancelado
        await this.addVariacionItem(producto, variacionResult);
      } catch (error) {
        console.error('Error en flujo de variaciones:', error);
      }
      return;
    }

    try {
      // Si el producto tiene receta, abrir diálogo de personalización
      let personalizacion: PersonalizarProductoDialogResult | null = null;
      const recetaId = (producto as any).receta?.id;
      if (recetaId && precioVenta) {
        const dialogRef = this.dialog.open(PersonalizarProductoDialogComponent, {
          width: '750px',
          maxHeight: '90vh',
          data: { producto, presentacion, precioVenta, cantidad },
          disableClose: true,
        });
        personalizacion = await firstValueFrom(dialogRef.afterClosed());
        if (!personalizacion) return; // Usuario canceló
        cantidad = personalizacion.cantidad;
      }

      // Check if mesa, comanda, or venta rápida is selected
      // Con sólo venta rápida habilitada no hay mesa ni comanda que elegir.
      if (this.soloVentaRapida && !this.ventaRapidaActual) this.modoVentaRapida = true;
      if (!this.selectedMesa && !this.ventaRapidaActual && !this.modoVentaRapida && !this.selectedComanda) {
        await this.showMesaSelectionDialog();
        if (!this.selectedMesa && !this.selectedComanda) {
          console.log('No se seleccionó ninguna mesa ni comanda');
          return;
        }
      }

      // Get the venta first
      const venta = await this.getVentaONada();
      if (!venta) return;

      const precioVentaToUse = precioVenta;
      if (!precioVentaToUse) {
        throw new Error('No se encontró un precio de venta válido');
      }

      // Create a new VentaItem
      const newVentaItem = new VentaItem();
      newVentaItem.presentacion = presentacion;
      newVentaItem.cantidad = cantidad;
      newVentaItem.precioVentaUnitario = precioVentaToUse.valor;
      newVentaItem.precioCostoUnitario = await this.findPrecioCosto(producto);
      newVentaItem.venta = venta;
      newVentaItem.precioVentaPresentacion = precioVentaToUse;
      newVentaItem.producto = producto;
      newVentaItem.precioAdicionales = personalizacion?.precioAdicionalTotal || 0;

      // Save the new item
      // Con personalización, la comanda espera a que se guarden adicionales y
      // observaciones (si no, cocina podía recibir el ítem incompleto).
      if (personalizacion) (newVentaItem as any).comandaDiferida = true;
      try {
        const savedItem = await firstValueFrom(this.repositoryService.createVentaItem(newVentaItem));
        savedItem.producto = producto;
        savedItem.presentacion = presentacion;
        savedItem.precioVentaPresentacion = precioVentaToUse;
        savedItem.precioAdicionales = newVentaItem.precioAdicionales;

        // Persistir personalizaciones
        if (personalizacion) {
          try {
            await this.persistirPersonalizacion(savedItem.id, personalizacion);
          } finally {
            await this.avisarComandaItemListo(venta?.id, savedItem.id);
          }
          // Cargar personalizaciones guardadas para mostrar en la tabla expandible
          await this.cargarPersonalizacionesItem(savedItem);
        }

        const auxList = this.ventaItemsDataSource.data;
        auxList.push(savedItem);
        console.log('adding new item', savedItem, auxList);
        this.ventaItemsDataSource.data = auxList;
      } catch (error) {
        console.error('Error al guardar el item de venta:', error);
        this.mostrarErrorItem(error, 'NO SE PUDO AGREGAR EL ITEM');
      }

      // Recalculate totals after adding item
      this.calculateTotals();
    } catch (error) {
      console.error('Error al agregar producto:', error);
    }
  }

  private async addBuffetPorPesoItem(
    producto: Producto,
    presentacion: Presentacion,
    precioVenta?: PrecioVenta,
    pesoInicialGramos?: number,
  ): Promise<void> {
    // Resolver el precio vigente (precios programados por día/horario).
    let precioResuelto: PrecioVenta | undefined = precioVenta;
    if (presentacion?.id) {
      try {
        const precios = await firstValueFrom(
          this.repositoryService.getPreciosVentaByPresentacion(presentacion.id, true),
        );
        const vigente = resolverPrecioVigente(precios || []);
        if (vigente) {
          precioResuelto = vigente as PrecioVenta;
        }
      } catch (e) {
        console.warn('No se pudieron cargar precios para resolver vigencia:', e);
      }
    }
    if (!precioResuelto) {
      console.error('No hay precio de venta para el producto buffet');
      return;
    }

    const dialogRef = this.dialog.open(PesajeBuffetDialogComponent, {
      width: '460px',
      data: {
        producto,
        presentacion,
        precioVenta: precioResuelto,
        decimalesMoneda: (precioResuelto.moneda as any)?.decimales ?? 0,
        pesoInicialGramos,
      },
      disableClose: true,
    });
    const result: PesajeBuffetDialogResult | null = await firstValueFrom(dialogRef.afterClosed());
    if (!result) return; // Cancelado

    // Asegurar mesa/comanda/venta rápida.
    // Con sólo venta rápida habilitada no hay mesa ni comanda que elegir.
    if (this.soloVentaRapida && !this.ventaRapidaActual) this.modoVentaRapida = true;
    if (!this.selectedMesa && !this.ventaRapidaActual && !this.modoVentaRapida && !this.selectedComanda) {
      await this.showMesaSelectionDialog();
      if (!this.selectedMesa && !this.selectedComanda) return;
    }

    const venta = await this.getVentaONada();
    if (!venta) return;

    const newVentaItem = new VentaItem();
    newVentaItem.presentacion = presentacion;
    // cantidad = kg neto; precioVentaUnitario = precio/kg efectivo (incluye tope/mínimo)
    // para que el cálculo universal (unitario * cantidad) dé el total correcto.
    newVentaItem.cantidad = result.cantidadKg;
    newVentaItem.precioVentaUnitario = result.precioVentaUnitarioEfectivo;
    newVentaItem.precioCostoUnitario = await this.findPrecioCosto(producto);
    newVentaItem.venta = venta;
    newVentaItem.precioVentaPresentacion = precioResuelto;
    newVentaItem.producto = producto;
    newVentaItem.precioAdicionales = 0;
    // Datos de peso (el peso real se persiste siempre, aunque aplique el tope).
    newVentaItem.pesoBruto = result.pesoBrutoGramos;
    newVentaItem.pesoTara = result.pesoTaraGramos;
    newVentaItem.pesoNeto = result.pesoNetoGramos;
    newVentaItem.precioPorKg = result.precioPorKg;
    newVentaItem.aplicoLibre = result.aplicoLibre;

    try {
      const savedItem = await firstValueFrom(this.repositoryService.createVentaItem(newVentaItem));
      savedItem.producto = producto;
      savedItem.presentacion = presentacion;
      savedItem.precioVentaPresentacion = precioResuelto;
      savedItem.precioAdicionales = 0;
      const auxList = this.ventaItemsDataSource.data;
      auxList.push(savedItem);
      this.ventaItemsDataSource.data = auxList;
    } catch (error) {
      console.error('Error al guardar el item de buffet:', error);
      this.mostrarErrorItem(error, 'NO SE PUDO AGREGAR EL ITEM');
    }

    this.calculateTotals();
  }

  private async openSeleccionarVariacionDialog(producto: Producto, cantidad: number): Promise<SeleccionarVariacionDialogResult | null> {
    // El producto de la búsqueda/atajo/código puede venir como DTO sin la relación
    // `presentaciones` (el handler search-productos-by-nombre no la incluye), lo que
    // dejaba el paso 1 en "No hay presentaciones configuradas". Recargamos el producto
    // completo (presentaciones activas + sabores) antes de abrir el diálogo.
    let productoCompleto: Producto = producto;
    try {
      const full = await firstValueFrom(this.repositoryService.getProducto(producto.id));
      if (full) productoCompleto = full;
    } catch {
      // Si falla la recarga, seguimos con lo que hay (mejor que romper el flujo).
    }
    const dialogData: SeleccionarVariacionDialogData = {
      producto: productoCompleto,
      cantidad,
      pdvConfig: this.pdvConfig,
    };

    const dialogRef = this.dialog.open(SeleccionarVariacionDialogComponent, {
      width: '650px',
      maxHeight: '90vh',
      data: dialogData,
      disableClose: true,
    });

    return await firstValueFrom(dialogRef.afterClosed());
  }

  private async addVariacionItem(producto: Producto, result: SeleccionarVariacionDialogResult): Promise<void> {
    // Verificar que haya mesa/comanda/venta rápida seleccionada
    // Con sólo venta rápida habilitada no hay mesa ni comanda que elegir.
    if (this.soloVentaRapida && !this.ventaRapidaActual) this.modoVentaRapida = true;
    if (!this.selectedMesa && !this.ventaRapidaActual && !this.modoVentaRapida && !this.selectedComanda) {
      await this.showMesaSelectionDialog();
      if (!this.selectedMesa && !this.selectedComanda) return;
    }

    const venta = await this.getVentaONada();
    if (!venta) return;

    // Calcular precio de adicionales total (personalización por sabor)
    let totalAdicionales = 0;
    for (const sabor of result.sabores) {
      if (sabor.personalizacion) {
        totalAdicionales += precioAdicionalesEnSabor(sabor.personalizacion, sabor.proporcion);
      }
    }

    // Determinar la RecetaPresentacion principal (mayor precio o primera)
    const recetaPresentacionPrincipal = result.sabores.length === 1
      ? result.sabores[0].recetaPresentacion
      : result.sabores.reduce((max, s) => {
          const precioMax = max.recetaPresentacion.preciosVenta?.find((p: any) => p.principal)?.valor || 0;
          const precioS = s.recetaPresentacion.preciosVenta?.find((p: any) => p.principal)?.valor || 0;
          return Number(precioS) > Number(precioMax) ? s : max;
        }, result.sabores[0]).recetaPresentacion;

    const precioVentaPrincipal = recetaPresentacionPrincipal.preciosVenta?.find((p: any) => p.principal);

    // Crear VentaItem
    const newVentaItem = new VentaItem();
    newVentaItem.producto = producto;
    newVentaItem.presentacion = result.presentacion;
    newVentaItem.cantidad = result.cantidad;
    newVentaItem.precioVentaUnitario = result.precioCalculado - totalAdicionales; // precio base sin adicionales
    newVentaItem.precioCostoUnitario = result.costoCalculado;
    newVentaItem.precioAdicionales = totalAdicionales;
    newVentaItem.venta = venta;
    newVentaItem.precioVentaPresentacion = precioVentaPrincipal;
    newVentaItem.ensambladoDescripcion = result.ensambladoDescripcion;
    newVentaItem.cantidadSabores = result.sabores.length;
    newVentaItem.recetaPresentacion = recetaPresentacionPrincipal;

    // Los sabores y su personalización se guardan después del ítem: la comanda espera.
    (newVentaItem as any).comandaDiferida = true;
    try {
      const savedItem = await firstValueFrom(this.repositoryService.createVentaItem(newVentaItem));
      savedItem.producto = producto;
      savedItem.presentacion = result.presentacion;
      savedItem.ensambladoDescripcion = result.ensambladoDescripcion;
      savedItem.cantidadSabores = result.sabores.length;
      savedItem.precioAdicionales = totalAdicionales;

      // Crear VentaItemSabor por cada sabor
      try {
      for (const sabor of result.sabores) {
        const precio = sabor.recetaPresentacion.preciosVenta?.find((p: any) => p.principal);
        const savedSabor = await firstValueFrom(this.repositoryService.createVentaItemSabor({
          ventaItemId: savedItem.id,
          recetaPresentacionId: sabor.recetaPresentacion.id,
          proporcion: sabor.proporcion,
          precioReferencia: precio ? Number(precio.valor) : 0,
          costoReferencia: Number(sabor.recetaPresentacion.costo_calculado) || 0,
        }));

        // Persistir personalizaciones por sabor (con ventaItemSabor FK)
        if (sabor.personalizacion) {
          await this.persistirPersonalizacionConSabor(savedItem.id, sabor.personalizacion, savedSabor.id);
        }
      }
      } finally {
        await this.avisarComandaItemListo(venta?.id, savedItem.id);
      }

      // Cargar personalizaciones para mostrar en tabla expandible
      await this.cargarPersonalizacionesItem(savedItem);

      const auxList = this.ventaItemsDataSource.data;
      auxList.push(savedItem);
      this.ventaItemsDataSource.data = auxList;

      this.calculateTotals();
    } catch (error) {
      console.error('Error al guardar item de variación:', error);
      this.mostrarErrorItem(error, 'NO SE PUDO AGREGAR EL ITEM');
    }
  }

  /**
   * Muestra el motivo real por el que el backend rechazó el ítem. Antes estos
   * catch sólo hacían `console.error`, así que un rechazo de permisos (o el
   * 'DEBE CAMBIAR SU CONTRASEÑA ANTES DE CONTINUAR' de un usuario con
   * contraseña temporal) se veía como si no hubiera pasado nada.
   */
  private mostrarErrorItem(error: any, fallback: string): void {
    // `CAJA_CERRADA` tiene su propio tratamiento: además del mensaje hay que
    // soltar la caja en memoria y volver a elegir una.
    if (this.manejarErrorCajaCerrada(error)) return;
    const msg = mensajeDeError(error, fallback);
    this.snackBar.open(/VENTA_A_CUENTA_CON_COBROS/.test(msg) ? PdvComponent.MENSAJE_DEUDA_COBRADA : msg, 'CERRAR', {
      duration: 6000,
      panelClass: 'error-snackbar',
    });
  }

  /**
   * Avisa que el ítem ya tiene guardados sus modificadores y puede salir a
   * cocina. Nunca corta el alta: si el aviso falla, el servidor lo imprime igual
   * a los pocos segundos con lo que tenga guardado.
   */
  private async avisarComandaItemListo(ventaId: number | undefined, ventaItemId: number | undefined): Promise<void> {
    if (!ventaId || !ventaItemId) return;
    try {
      await firstValueFrom(this.repositoryService.comandaItemsListos({ ventaId, ventaItemIds: [ventaItemId] }));
    } catch (e) {
      console.warn('[pdv] aviso de comanda lista falló (sale por el respaldo):', e);
    }
  }

  /** Cocina recibe de nuevo un ítem ya lanzado que se editó, marcado MODIFICADO. */
  private async reimprimirItemModificado(item: any): Promise<void> {
    const ventaId = item?.venta?.id ?? this.ventaSeleccionadaId();
    if (!ventaId || !item?.id) return;
    try {
      await firstValueFrom(this.repositoryService.reimprimirComandaItemModificado({ ventaId, ventaItemIds: [item.id] }));
    } catch (e) {
      console.warn('[pdv] reimprimir comanda modificada falló:', e);
    }
  }

  private async persistirPersonalizacionConSabor(ventaItemId: number, result: PersonalizarProductoDialogResult, ventaItemSaborId: number): Promise<void> {
    const promises: Promise<any>[] = [];

    // Ingredientes removidos
    for (const ingId of result.ingredientesRemovidos) {
      promises.push(firstValueFrom(this.repositoryService.createVentaItemIngredienteModificacion({
        ventaItem: { id: ventaItemId },
        recetaIngrediente: { id: ingId },
        tipoModificacion: 'REMOVIDO',
        ventaItemSabor: { id: ventaItemSaborId },
      })));
    }

    // Ingredientes intercambiados
    for (const swap of result.ingredientesIntercambiados) {
      promises.push(firstValueFrom(this.repositoryService.createVentaItemIngredienteModificacion({
        ventaItem: { id: ventaItemId },
        recetaIngrediente: { id: swap.recetaIngredienteId },
        tipoModificacion: 'INTERCAMBIADO',
        ingredienteReemplazo: { id: swap.reemplazoProductoId },
        ventaItemSabor: { id: ventaItemSaborId },
      })));
    }

    // Adicionales
    for (const adic of result.adicionalesSeleccionados) {
      promises.push(firstValueFrom(this.repositoryService.createVentaItemAdicional({
        ventaItem: { id: ventaItemId },
        adicional: { id: adic.adicionalId },
        precioCobrado: adic.precio,
        cantidad: adic.cantidad,
        ventaItemSabor: { id: ventaItemSaborId },
      })));
    }

    // Observaciones
    for (const obsId of result.observacionIds) {
      promises.push(firstValueFrom(this.repositoryService.createVentaItemObservacion({
        ventaItem: { id: ventaItemId },
        observacion: { id: obsId },
        ventaItemSabor: { id: ventaItemSaborId },
      })));
    }

    // Nota libre: UNA sola fila, sin `observacion` — el handler la cuelga del
    // sentinel NOTA DEL CLIENTE. Antes se colgaba de `observacionIds[0]`, lo que
    // duplicaba esa observación en pantalla y en la comanda; y si no había
    // ninguna seleccionada, la nota se descartaba.
    if (result.observacionLibre) {
      promises.push(firstValueFrom(this.repositoryService.createVentaItemObservacion({
        ventaItem: { id: ventaItemId },
        observacionLibre: result.observacionLibre,
        ventaItemSabor: { id: ventaItemSaborId },
      })));
    }

    await Promise.all(promises);
  }

  private async persistirPersonalizacion(ventaItemId: number, result: PersonalizarProductoDialogResult): Promise<void> {
    const promises: Promise<any>[] = [];

    // Ingredientes removidos
    for (const ingId of result.ingredientesRemovidos) {
      promises.push(firstValueFrom(this.repositoryService.createVentaItemIngredienteModificacion({
        ventaItem: { id: ventaItemId },
        recetaIngrediente: { id: ingId },
        tipoModificacion: 'REMOVIDO',
      })));
    }

    // Ingredientes intercambiados
    for (const swap of result.ingredientesIntercambiados) {
      promises.push(firstValueFrom(this.repositoryService.createVentaItemIngredienteModificacion({
        ventaItem: { id: ventaItemId },
        recetaIngrediente: { id: swap.recetaIngredienteId },
        tipoModificacion: 'INTERCAMBIADO',
        ingredienteReemplazo: { id: swap.reemplazoProductoId },
      })));
    }

    // Adicionales
    for (const adic of result.adicionalesSeleccionados) {
      promises.push(firstValueFrom(this.repositoryService.createVentaItemAdicional({
        ventaItem: { id: ventaItemId },
        adicional: { id: adic.adicionalId },
        precioCobrado: adic.precio,
        cantidad: adic.cantidad,
      })));
    }

    // Observaciones
    for (const obsId of result.observacionIds) {
      promises.push(firstValueFrom(this.repositoryService.createVentaItemObservacion({
        ventaItem: { id: ventaItemId },
        observacion: { id: obsId },
      })));
    }
    // Nota libre: UNA sola fila, sin `observacion` (el handler resuelve el
    // sentinel NOTA DEL CLIENTE). Antes duplicaba `observacionIds[0]`, o mandaba
    // `observacion: null` y la fila moría contra el NOT NULL de la columna.
    if (result.observacionLibre) {
      promises.push(firstValueFrom(this.repositoryService.createVentaItemObservacion({
        ventaItem: { id: ventaItemId },
        observacionLibre: result.observacionLibre,
      })));
    }

    await Promise.all(promises);
  }

  private async cargarPersonalizacionesItem(item: VentaItem): Promise<void> {
    const [obs, adicionales, modificaciones] = await Promise.all([
      firstValueFrom(this.repositoryService.getObservacionesByVentaItem(item.id)),
      firstValueFrom(this.repositoryService.getVentaItemAdicionales(item.id)),
      firstValueFrom(this.repositoryService.getVentaItemIngredienteModificaciones(item.id)),
    ]);
    (item as any).observacionesVinculadas = obs || [];
    (item as any).adicionalesVinculados = adicionales || [];
    (item as any).ingredientesModificados = modificaciones || [];
  }


  // Add new method to show mesa selection dialog
  private async showMesaSelectionDialog(): Promise<void> {
    const dialogData = {
      mesas: this.mesasHabilitadas ? this.mesas.filter(mesa => mesa.activo && !mesa.reservado) : [],
      comandas: this.comandasHabilitadas ? this.comandas : [],
      title: 'Seleccionar Mesa o Comanda',
      message: 'Seleccione dónde agregar el producto'
    };

    const dialogRef = this.dialog.open(MesaSelectionDialogComponent, {
      width: '60%',
      height: '60%',
      data: dialogData,
      disableClose: true
    });

    const result = await firstValueFrom(dialogRef.afterClosed());
    if (result) {
      if (result.tipo === 'comanda') {
        this.selectedComanda = result.comanda;
      } else {
        this.selectedMesa = result;
      }
    }
  }

  /**
   * `getVenta()` tolerante: devuelve `null` en vez de propagar el sentinela de
   * "no hay caja utilizable". El aviso ya se mostró; el llamador sólo tiene
   * que abortar.
   */
  private async getVentaONada(): Promise<Venta | null> {
    try {
      const venta = await this.getVenta();
      // Solo la usan los caminos que agregan ítems: una venta a cuenta con cobros no suma nada.
      if (venta?.id && (await this.bloqueadaPorDeuda(venta.id))) return null;
      return venta;
    } catch (e: any) {
      if (String(e?.message || e).includes(PdvComponent.SIN_CAJA)) return null;
      throw e;
    }
  }

  // return a promise, if mesa is not null, get venta from mesa, if null create a new venta
  async getVenta(): Promise<Venta> {
    // Este es el único lugar por donde el PdV crea ventas (mesa, comanda y
    // venta rápida pasan por acá), así que el guard de caja va acá y no
    // repetido en cada acción. Cambió de firma a `async`: los cuatro
    // llamadores ya lo `await`eaban (B13).
    if (!(await this.asegurarCajaAbierta('cargar la cuenta'))) {
      throw new Error(PdvComponent.SIN_CAJA);
    }

    // Venta rápida (sin mesa)
    if (this.ventaRapidaActual) {
      return Promise.resolve(this.ventaRapidaActual);
    }
    // Primer ítem de una venta rápida: recién acá nace la venta.
    if (this.modoVentaRapida) {
      const venta = new Venta();
      venta.estado = VentaEstado.ABIERTA;
      venta.caja = this.caja!;
      this.ventaRapidaActual = await firstValueFrom(this.repositoryService.createVenta(venta));
      // Nace en la caja activa (ya revalidada): no hay nada que avisar.
      this.limpiarAvisoCuentaCajaCerrada();
      return this.ventaRapidaActual;
    }

    // Comanda (tarjeta de cuenta individual)
    if (this.selectedComanda) {
      if (this.selectedComanda.venta && this.selectedComanda.venta.estado === VentaEstado.ABIERTA) {
        return Promise.resolve(this.selectedComanda.venta);
      }
      const venta = new Venta();
      venta.estado = VentaEstado.ABIERTA;
      venta.caja = this.caja!;
      venta.comanda = this.selectedComanda;
      if (this.selectedComanda.pdv_mesa) {
        venta.mesa = this.selectedComanda.pdv_mesa;
      }
      return firstValueFrom(this.repositoryService.createVenta(venta).pipe(
        map(createdVenta => {
          createdVenta.estado = VentaEstado.ABIERTA;
          if (this.selectedComanda) {
            this.selectedComanda.venta = createdVenta;
          }
          return createdVenta;
        })
      ));
    }

    if (this.selectedMesa == null) {
      return Promise.reject('Mesa no seleccionada');
    } else {
      if (this.selectedMesa.venta == null || this.selectedMesa.venta.estado !== VentaEstado.ABIERTA) {
        const venta = new Venta();
        venta.estado = VentaEstado.ABIERTA;
        venta.caja = this.caja!;
        venta.mesa = this.selectedMesa;
        // save venta and return promise
        return firstValueFrom(this.repositoryService.createVenta(venta).pipe(
          map(createdVenta => {
            // Ensure estado is set (IPC serialization may lose it)
            createdVenta.estado = VentaEstado.ABIERTA;
            if (this.selectedMesa) {
              this.selectedMesa.venta = createdVenta;
            this.estamparMesa(this.selectedMesa as any);
              // La mesa la marca OCUPADO el backend, dentro de la misma
              // transaccion que crea la venta. Antes se hacia con una segunda
              // llamada desde aca, que fallaba para todo el que no fuera gerente.
              this.selectedMesa.estado = PdvMesaEstado.OCUPADO;
            }
            return createdVenta;
          }),
          catchError((error) => {
            // P0-1: Error cuando ya existe venta ABIERTA en la mesa
            if (error?.message?.includes('MESA_YA_TIENE_VENTA_ABIERTA')) {
              this.snackBar.open(
                'Esta mesa ya tiene una cuenta abierta. Verifique las ventas activas antes de abrir una nueva.',
                'Cerrar',
                { duration: 8000 }
              );
            } else if (error?.message?.includes('VENTA_MESA_DEBE_SER_RELACION')) {
              this.snackBar.open('Error: formato de mesa inválido', 'Cerrar', { duration: 5000 });
            } else {
              this.snackBar.open(mensajeDeError(error, 'Error al crear venta'), 'Cerrar', { duration: 5000 });
            }
            throw error;
          })
        ));
      } else {
        return Promise.resolve(this.selectedMesa.venta);
      }
    }
  }

  /**
   * Update the estado of a mesa
   */
  /**
   * Cambia el estado de una mesa.
   *
   * Usa `setPdvMesaEstado` (permiso VENTAS_PDV) y no `updatePdvMesa`, que es el
   * ABM y exige VENTAS_PDV_CONFIGURAR — permiso que sólo tiene gerente. Con el
   * handler viejo, a un mozo o cajero le fallaba siempre.
   *
   * Y si falla, se avisa: antes el error moría en un console.error y la mesa
   * quedaba con el estado equivocado sin que nadie se enterara.
   */
  private async updateMesaEstado(mesa: PdvMesa, estado: PdvMesaEstado): Promise<void> {
    const anterior = mesa.estado;
    mesa.estado = estado;
    this.estamparMesa(mesa as any);
    try {
      await firstValueFrom(this.repositoryService.setPdvMesaEstado(mesa.id!, estado));
    } catch (err: any) {
      mesa.estado = anterior;
      this.estamparMesa(mesa as any);
      console.error('Error updating mesa estado:', err);
      this.snackBar.open(
        err?.message || `No se pudo cambiar el estado de la mesa ${mesa.numero}`,
        'Cerrar',
        { duration: 5000 },
      );
    }
  }

  async findPrecioCosto(producto: Producto): Promise<number> {
    try {
      const tipo = producto.tipo;

      if (tipo === 'RETAIL' || tipo === 'RETAIL_INGREDIENTE') {
        // Costo directo del producto
        const precios = await firstValueFrom(this.repositoryService.getPreciosCostoByProducto(producto.id));
        const precioActivo = precios.find(p => p.activo);
        return precioActivo ? Number(precioActivo.valor) : 0;
      }

      if (tipo === 'ELABORADO_SIN_VARIACION') {
        // Costo desde receta.costoCalculado
        const recetaId = (producto as any).receta?.id;
        if (recetaId) {
          const receta = await firstValueFrom(this.repositoryService.getReceta(recetaId));
          if (receta?.costoCalculado) return Number(receta.costoCalculado);
        }
        // Fallback a PrecioCosto del producto
        const precios = await firstValueFrom(this.repositoryService.getPreciosCostoByProducto(producto.id));
        const precioActivo = precios.find(p => p.activo);
        return precioActivo ? Number(precioActivo.valor) : 0;
      }

      if (tipo === 'ELABORADO_CON_VARIACION') {
        // Costo desde la primera receta del producto
        const recetas = (producto as any).recetas;
        if (recetas?.length > 0 && recetas[0].costoCalculado) {
          return Number(recetas[0].costoCalculado);
        }
        return 0;
      }

      if (tipo === 'COMBO') {
        // Para combos, sumar costo de componentes (futuro)
        // Por ahora intentar PrecioCosto directo
        const precios = await firstValueFrom(this.repositoryService.getPreciosCostoByProducto(producto.id));
        const precioActivo = precios.find(p => p.activo);
        return precioActivo ? Number(precioActivo.valor) : 0;
      }

      return 0;
    } catch (error) {
      console.error('Error finding precio costo:', error);
      return 0;
    }
  }

  findPrecioPrincipal(presentacion: Presentacion): number {
    // return presentacion.preciosVenta.find(p => p.principal)?.valor || 0;
    return 0;
  }

  // --- Acciones del PdV ---

  get hasActiveVenta(): boolean {
    return this.selectedMesa?.venta != null || this.ventaRapidaActual != null || this.selectedComanda?.venta != null;
  }

  get hasActiveItems(): boolean {
    return this.ventaItemsDataSource.data.some(i => i.estado === EstadoVentaItem.ACTIVO);
  }

  async cobrarVenta(): Promise<void> {
    if (!this.hasActiveVenta || !this.hasActiveItems) return;

    // La caja puede haberse cerrado desde otra terminal mientras esta pestaña
    // estaba de fondo: es el caso del incidente del 24/09.
    if (!(await this.asegurarCajaAbierta('cobrar'))) return;

    // La config puede haber cambiado desde que se abrió la pestaña: el diálogo
    // de configuración del PdV no se abre desde acá.
    await this.refrescarGateTerminal();

    // Sin ninguno de los dos permisos el diálogo no tiene nada que ofrecer. Con
    // uno solo sí se abre: adentro se deshabilita lo que corresponda.
    if (!this.puedeCobrar && !this.puedeFinalizarVenta) {
      this.snackBar.open(
        `El cobro solo se realiza en ${this.dispositivoCajaNombre || 'el dispositivo donde se abrió la caja'}.`,
        'OK',
        { duration: 5000 }
      );
      return;
    }

    const venta = this.ventaRapidaActual || this.selectedComanda?.venta || this.selectedMesa?.venta;
    if (!venta) return;

    // M3: la cuenta puede ser de una caja ya cerrada aunque la caja activa esté
    // abierta (el PdV reeligió caja y esta cuenta quedó del turno anterior). Se
    // relee acá y no se confía en el flag: entre la selección y el click pudo
    // cerrarse. F1 llega por atajo, así que el botón deshabilitado no alcanza.
    await this.evaluarCuentaDeCajaCerrada(venta.id);
    if (this.cuentaDeCajaCerrada) {
      this.snackBar.open(this.avisoCuentaCajaCerrada, 'CERRAR', { duration: 8000 });
      return;
    }

    // La venta que viene del delivery (pedidos online) llega sin su cliente: se trae, así el cobro y
    // la factura lo precargan (cuentas web vinculadas a un cliente).
    if (!(venta as any).cliente?.id) {
      try {
        const completa: any = await firstValueFrom(this.repositoryService.getVenta(venta.id));
        if (completa?.cliente?.id) (venta as any).cliente = completa.cliente;
      } catch { /* sin cliente: se elige a mano, como antes */ }
    }

    const dialogData: CobrarVentaDialogData = {
      venta,
      items: this.ventaItemsDataSource.data,
      monedas: this.filteredMonedas.length > 0 ? this.filteredMonedas : this.monedas,
      exchangeRates: this.exchangeRates,
      principalMoneda: this.principalMoneda!,
      caja: this.caja!,
      // Cobrando un delivery desde el PdV, el envio es parte del total.
      costoDelivery: Number((venta as any)?.costoDelivery ?? 0) || 0,
      puedeAgregarPagos: this.puedeCobrar,
      puedeFinalizar: this.puedeFinalizarVenta,
      terminalDeLaCaja: this.esTerminalDeLaCaja ? undefined : this.dispositivoCajaNombre,
    };

    const dialogRef = this.dialog.open(CobrarVentaDialogComponent, {
      width: '80vw',
      height: '80vh',
      maxWidth: '95vw',
      disableClose: true,
      data: dialogData,
    });

    dialogRef.afterClosed().subscribe(async result => {
      if (result?.cajaCerrada) {
        // El diálogo ya mostró «Esta caja ya fue cerrada…» y se cerró solo (M2).
        // Acá se revalida la caja propia —puede ser justo la que se cerró, y
        // entonces `revalidarCaja` dispara el aviso y la reelección— y se marca
        // la cuenta, para que el botón de cobro quede deshabilitado con motivo
        // en vez de invitar a otro intento que el backend va a rechazar igual.
        await this.revalidarCaja();
        await this.evaluarCuentaDeCajaCerrada(venta.id);
        return;
      }
      if (result?.success) {
        // Cerrar comanda si estaba vinculada (solo si es la de esta venta)
        if (debeCerrarComanda(this.selectedComanda, venta.id)) {
          await this.cerrarComandaActual();
        }
        // Liberar mesa y limpiar estado completamente
        if (this.selectedMesa) {
          try {
            // Cerrar cualquier venta huérfana abierta en esta mesa
            await firstValueFrom(this.repositoryService.cerrarVentasAbiertasMesa(this.selectedMesa.id!, VentaEstado.CONCLUIDA, { validarDispositivoCaja: true }));
          } catch (error: any) {
            // P0-2: Error cuando hay múltiples ventas ABIERTAS en la mesa
            if (error?.message?.includes('MESA_TIENE_OTRAS_VENTAS_ABIERTAS')) {
              this.snackBar.open(
                'Esta mesa tiene múltiples cuentas abiertas. Cierre o transfiera las otras cuentas primero.',
                'Cerrar',
                { duration: 8000 }
              );
            } else if (!this.manejarErrorCajaCerrada(error)) {
              this.snackBar.open(mensajeDeError(error, 'Error al cerrar ventas de mesa'), 'Cerrar', { duration: 5000 });
            }
            throw error;
          }
          this.updateMesaEstado(this.selectedMesa, PdvMesaEstado.DISPONIBLE);
          this.selectedMesa.venta = null as any;
        this.estamparMesa(this.selectedMesa as any);
          this.selectedMesa = null;
          this.clienteNameForm.get('nombre')?.setValue('');
        }
        // Limpiar venta rápida
        if (this.ventaRapidaActual) {
          this.ventaRapidaActual = null;
          this.modoVentaRapida = this.soloVentaRapida;
        }
        // Salir del modo delivery: la venta ya está cobrada, dejar el cartel
        // colgado hacía creer que seguía habiendo un pedido en edición.
        this.deliveryActual = null;
        // Limpiar UI
        this.ventaItemsDataSource.data = [];
        this.calculateTotals();
        this.resetEstadoCobro();
        this.limpiarAvisoCuentaCajaCerrada();
      } else if (result?.partial) {
        // Cobro parcial: la venta sigue abierta. Recargar ítems + estado de cobro.
        const ventaId = this.ventaRapidaActual?.id || this.selectedComanda?.venta?.id || this.selectedMesa?.venta?.id;
        if (ventaId) {
          await this.loadVentaItemsForVenta(ventaId);
        }
      }
    });
  }

  cancelarVenta(): void {
    if (!this.hasActiveVenta) return;

    const venta = this.ventaRapidaActual || this.selectedComanda?.venta || this.selectedMesa?.venta;
    if (!venta) return;

    const dialogRef = this.dialog.open(CancelarVentaDialogComponent, {
      width: '400px',
      data: { venta },
    });

    dialogRef.afterClosed().subscribe(async (result) => {
      if (result?.confirmed) {
        // Pedido web pagado online: qué se hace con ese cobro. Antes de tocar los ítems.
        const pago = await this.decisionPago.preguntarParaVenta(venta.id);
        if (!pago.seguir) return;
        try {
          // Cancelar todos los items activos
          const activeItems = this.ventaItemsDataSource.data.filter(i => i.estado === EstadoVentaItem.ACTIVO);
          const respuestas: any[] = [];
          for (const item of activeItems) {
            respuestas.push(await firstValueFrom(this.repositoryService.updateVentaItem(item.id, {
              estado: EstadoVentaItem.CANCELADO,
              canceladoPor: this.authService.currentUser,
              horaCancelado: new Date(),
            })));
          }
          this.avisarItemFacturado(...respuestas);

          // Cancelar esta venta y cualquier otra abierta de la misma mesa
          await firstValueFrom(this.repositoryService.updateVenta(venta.id, {
            estado: VentaEstado.CANCELADA,
            ...(pago.decision ? { __decisionPagoOnline: pago.decision } : {}),
          } as any));

          // Cerrar comanda si estaba vinculada (solo si es la de esta venta)
          if (debeCerrarComanda(this.selectedComanda, venta.id)) {
            await this.cerrarComandaActual();
          }

          // Liberar mesa y limpiar estado completamente
          if (this.selectedMesa) {
            // Cerrar cualquier venta huérfana abierta en esta mesa
            await firstValueFrom(this.repositoryService.cerrarVentasAbiertasMesa(this.selectedMesa.id!, VentaEstado.CANCELADA));
            await this.updateMesaEstado(this.selectedMesa, PdvMesaEstado.DISPONIBLE);
            this.selectedMesa.venta = null as any;
            this.estamparMesa(this.selectedMesa as any);
            this.selectedMesa = null;
            this.clienteNameForm.get('nombre')?.setValue('');
          }

          // Limpiar venta rápida
          if (this.ventaRapidaActual) {
            this.ventaRapidaActual = null;
            this.modoVentaRapida = this.soloVentaRapida;
          }

          // Limpiar UI
          this.ventaItemsDataSource.data = [];
          this.calculateTotals();
        } catch (error) {
          console.error('Error al cancelar venta:', error);
        }
      }
    });
  }

  /**
   * Tipos de venta de `PdvConfig`. `!== false` porque en una base sin migrar
   * llegan undefined y tienen que quedar habilitados.
   */
  private aplicarTiposDeVenta(config: any): void {
    this.mesasHabilitadas = config?.pdvMesasHabilitadas !== false;
    this.comandasHabilitadas = config?.pdvComandasHabilitadas !== false;
    this.ventaRapidaHabilitada = config?.pdvVentaRapidaHabilitada !== false;
    this.soloVentaRapida = this.ventaRapidaHabilitada && !this.mesasHabilitadas && !this.comandasHabilitadas;
    // El tab por defecto puede apuntar a uno apagado.
    if (this.activeTab === 'MESAS' && !this.mesasHabilitadas && this.comandasHabilitadas) this.activeTab = 'COMANDAS';
    if (this.activeTab === 'COMANDAS' && !this.comandasHabilitadas && this.mesasHabilitadas) this.activeTab = 'MESAS';
    if (this.soloVentaRapida && !this.ventaRapidaActual && !this.selectedMesa && !this.selectedComanda && !this.deliveryActual) {
      this.modoVentaRapida = true;
    }
  }

  async ventaRapida(): Promise<void> {
    if (this.ventaRapidaActual || this.modoVentaRapida) return;
    if (!(await this.asegurarCajaAbierta('abrir una venta rápida'))) return;

    // Sólo se entra en modo: la venta nace con el primer ítem (`getOrCreateVenta`).
    this.modoVentaRapida = true;
    this.selectedMesa = null;
    this.selectedComanda = null;
    this.clienteNameForm.get('nombre')?.setValue('');
    this.ventaItemsDataSource.data = [];
    this.calculateTotals();
    this.focusBuscadorConDelay();
  }

  /**
   * Retoma la venta rápida que esta terminal dejó ABIERTA en la caja (una
   * recarga o una pestaña cerrada a mitad de la venta). Sin esto quedaba
   * invisible —no está en ninguna mesa— y trababa el cierre de caja, que
   * rechaza ventas abiertas. Se retoma aunque la venta rápida esté
   * deshabilitada: esconderla no la cobra ni la cancela.
   */
  private async retomarVentaRapidaAbierta(): Promise<void> {
    if (!this.caja?.id || this.ventaRapidaActual || this.selectedMesa || this.selectedComanda || this.deliveryActual) return;
    try {
      const venta = await firstValueFrom(this.repositoryService.getVentaRapidaAbierta(this.caja.id));
      if (!venta?.id || this.ventaRapidaActual) return;
      this.ventaRapidaActual = venta;
      this.modoVentaRapida = false;
      await this.loadVentaItemsForVenta(venta.id);
      this.snackBar.open(`Se retomó la venta rápida #${venta.id}, que había quedado abierta.`, 'OK', { duration: 6000 });
    } catch (e) {
      console.warn('No se pudo buscar una venta rápida abierta:', e);
    }
  }

  /** Sale de una venta rápida que todavía no tiene venta creada: no deja rastro. */
  private salirModoVentaRapidaVacio(): void {
    // Con sólo venta rápida habilitada no hay a dónde salir.
    if (!this.modoVentaRapida || this.ventaRapidaActual || this.soloVentaRapida) return;
    this.modoVentaRapida = false;
  }

  /** Cambiar a MESAS/COMANDAS abandona una venta rápida que no llegó a nacer. */
  seleccionarTab(tab: 'MESAS' | 'COMANDAS'): void {
    this.activeTab = tab;
    this.salirModoVentaRapidaVacio();
  }

  async cobroRapido(): Promise<void> {
    if (!this.hasActiveVenta || !this.hasActiveItems) return;
    if (!(await this.asegurarCajaAbierta('cobrar'))) return;

    // El cobro rápido registra el pago Y cierra la venta de un saque, así que
    // necesita los dos permisos. Este camino no tenía ningún gate: en una
    // terminal ajena F2 cobraba completo aunque el botón COBRAR estuviera
    // bloqueado.
    await this.refrescarGateTerminal();
    if (!this.puedeCobrar || !this.puedeFinalizarVenta) {
      this.snackBar.open(this.tooltipCobroRapido, 'OK', { duration: 5000 });
      return;
    }

    const venta = this.ventaRapidaActual || this.selectedComanda?.venta || this.selectedMesa?.venta;
    if (!venta) return;

    // M3: igual que en `cobrarVenta`. F2 llega por atajo, así que el botón
    // deshabilitado no alcanza, y el estado se relee por si la caja de la cuenta
    // se cerró entre la selección y el atajo.
    await this.evaluarCuentaDeCajaCerrada(venta.id);
    if (this.cuentaDeCajaCerrada) {
      this.snackBar.open(this.avisoCuentaCajaCerrada, 'CERRAR', { duration: 8000 });
      return;
    }

    const items = this.ventaItemsDataSource.data.filter(i => i.estado === EstadoVentaItem.ACTIVO);
    // `Number()` en los cuatro términos: son columnas `decimal` y en Postgres
    // llegan como string. Sin esto la suma concatena y da NaN — y el guard de
    // abajo NO lo atrapaba (`NaN <= 0` es false), así que seguía y persistía un
    // `PagoDetalle` con `valor: NaN`. Es el mismo arreglo que ya tiene
    // `calculateTotals()` del diálogo de cobro.
    const total = items.reduce((sum, i) => sum + (
      Number(i.precioVentaUnitario || 0)
      + Number(i.precioAdicionales || 0)
      - Number(i.descuentoUnitario || 0)
    ) * Number(i.cantidad || 0), 0)
      // El envío es un cargo de la venta, no un ítem. F2 es alcanzable sobre un
      // delivery (editar ítems desde el diálogo deja el delivery como venta
      // rápida), así que sin esto el cobro rápido regalaba el costo de envío.
      + (Number((venta as any)?.costoDelivery ?? 0) || 0);
    if (!Number.isFinite(total) || total <= 0) return;

    try {
      const formasPago = await firstValueFrom(this.repositoryService.getFormasPago());
      const fpPrincipal = formasPago.find(fp => fp.principal && fp.activo) || formasPago.find(fp => fp.activo);
      if (!fpPrincipal || !this.principalMoneda) return;

      const pago = await firstValueFrom(this.repositoryService.createPago({
        estado: PagoEstado.PAGADO,
        caja: this.caja!,
        activo: true,
        // `this.caja` es la caja del PdV; la del cobro la decide la venta.
        // Sin esto el cobro rápido puede imputar la plata a otro arqueo.
        ventaId: venta.id,
        validarDispositivoCaja: true,
      } as any));

      await firstValueFrom(this.repositoryService.createPagoDetalle({
        valor: total,
        descripcion: 'COBRO RAPIDO',
        tipo: TipoDetalle.PAGO,
        pago,
        moneda: this.principalMoneda,
        formaPago: fpPrincipal,
        activo: true,
        validarDispositivoCaja: true,
      } as any));

      await firstValueFrom(this.repositoryService.updateVenta(venta.id, {
        estado: VentaEstado.CONCLUIDA,
        formaPago: fpPrincipal,
        pago,
        fechaCierre: new Date(),
        __validarDispositivoCaja: true,
      } as any));

      // Procesar stock (fire-and-forget)
      this.repositoryService.procesarStockVenta(venta.id).subscribe({
        next: (r) => console.log('Stock procesado:', r),
        error: (e) => console.error('Error procesando stock (no-blocking):', e),
      });

      // Cerrar comanda si estaba vinculada (solo si es la de esta venta)
      if (debeCerrarComanda(this.selectedComanda, venta.id)) {
        await this.cerrarComandaActual();
      }
      if (this.selectedMesa) {
        try {
          // Cerrar cualquier venta huérfana abierta en esta mesa
          await firstValueFrom(this.repositoryService.cerrarVentasAbiertasMesa(this.selectedMesa.id!, VentaEstado.CONCLUIDA, { validarDispositivoCaja: true }));
        } catch (error: any) {
          // P0-2: Error cuando hay múltiples ventas ABIERTAS en la mesa
          if (error?.message?.includes('MESA_TIENE_OTRAS_VENTAS_ABIERTAS')) {
            this.snackBar.open(
              'Esta mesa tiene múltiples cuentas abiertas. Cierre o transfiera las otras cuentas primero.',
              'Cerrar',
              { duration: 8000 }
            );
          } else {
            this.snackBar.open(mensajeDeError(error, 'Error al cerrar ventas de mesa'), 'Cerrar', { duration: 5000 });
          }
          throw error;
        }
        await firstValueFrom(this.repositoryService.setPdvMesaEstado(this.selectedMesa.id!, PdvMesaEstado.DISPONIBLE));
        this.selectedMesa.venta = null as any;
        this.estamparMesa(this.selectedMesa as any);
        this.selectedMesa = null;
        this.clienteNameForm.get('nombre')?.setValue('');
      }
      if (this.ventaRapidaActual) {
        this.ventaRapidaActual = null;
        this.modoVentaRapida = this.soloVentaRapida;
      }

      this.ventaItemsDataSource.data = [];
      this.calculateTotals();
      await this.loadMesas();
    } catch (error) {
      console.error('Error al realizar cobro rápido:', error);
      if (this.manejarErrorCajaCerrada(error)) return;
      const msg = String((error as any)?.message || '');
      this.snackBar.open(
        msg.includes('_NO_PERMITID') || msg.includes('NO_PERMITIDA')
          ? this.tooltipCobroRapido
          : 'No se pudo completar el cobro rápido',
        'CERRAR',
        { duration: 5000 },
      );
    }
  }

  async cerrarCaja(): Promise<void> {
    if (!this.caja) return;
    // Si ya se cerró por afuera, el aviso y la reinicialización salen de acá:
    // sin esto el diálogo de conteo abría igual y creaba un `Conteo` huérfano.
    if (!(await this.asegurarCajaAbierta('cerrar la caja'))) return;

    // Verificar ventas abiertas
    const ventas = await firstValueFrom(this.repositoryService.getVentasByCaja(this.caja.id));
    const ventasAbiertas = ventas.filter(v => v.estado === VentaEstado.ABIERTA);

    if (ventasAbiertas.length > 0) {
      const listaVentas = ventasAbiertas.map(v => `• Venta #${v.id} - ${v.nombreCliente || 'Sin cliente'}`).join('\n');
      this.dialog.open(ConfirmationDialogComponent, {
        width: '400px',
        data: {
          title: 'NO SE PUEDE CERRAR LA CAJA',
          message: `Hay ${ventasAbiertas.length} venta(s) abierta(s). Debe cerrar o cancelar todas las ventas antes de cerrar la caja.\n\n${listaVentas}`,
          confirmText: 'ENTENDIDO',
          showCancel: false
        },
      });
      return;
    }

    // Abrir diálogo de cierre con conteo de billetes (mismo componente que apertura)
    this.cierrePropioCajaId = Number(this.caja.id) || null;
    const dialogRef = this.dialog.open(CreateCajaDialogComponent, {
      width: '60vw',
      height: '60vh',
      maxWidth: '100vw',
      maxHeight: '100vh',
      disableClose: true,
      data: { mode: 'conteo', cajaId: this.caja.id },
    });

    const cajaCierreId = this.cierrePropioCajaId;
    dialogRef.afterClosed().subscribe(async (result) => {
      // UX-1b: el resultado del diálogo no alcanza para saber si la caja se
      // cerró (un SALIR después de confirmar devolvía `undefined`). Sin error
      // del diálogo, se pregunta al backend; la marca sigue puesta mientras
      // tanto para que el `CAJA_CAMBIO` propio no dispare el aviso.
      const cerradaPorEstePdv = !!result?.success
        || (!result?.error && await this.cajaDejoDeEstarAbierta(cajaCierreId));
      this.cierrePropioCajaId = null;
      if (cerradaPorEstePdv) {
        this.caja = null;
        this.cerrarPestanaPdv();
        return;
      }
      // Salió sin cerrar, o el diálogo falló (p. ej. la cerraron desde otra
      // terminal mientras contaba): los eventos ignorados durante el diálogo
      // se recuperan con una revalidación.
      this.revalidarCajaEnFondo();
    });
  }

  /** ¿La caja ya no está ABIERTO? Ante un error de lectura, `false` (fail-open). */
  private async cajaDejoDeEstarAbierta(cajaId: number | null): Promise<boolean> {
    if (!cajaId) return false;
    try {
      const fresca: any = await firstValueFrom(this.repositoryService.getCaja(cajaId));
      return !!fresca && fresca.estado !== CajaEstado.ABIERTO;
    } catch {
      return false;
    }
  }

  async openDelivery(): Promise<void> {
    if (!this.caja) return;
    // El diálogo crea deliveries y cobra: la caja tiene que seguir abierta.
    if (!(await this.asegurarCajaAbierta('operar delivery'))) return;

    // El cobro de un delivery sale por el mismo diálogo, así que necesita el
    // gate al día.
    await this.refrescarGateTerminal();

    const dialogData: DeliveryDialogData = {
      caja: this.caja,
      monedas: this.monedas,
      principalMoneda: this.principalMoneda!,
      exchangeRates: this.exchangeRates,
      filteredMonedas: this.filteredMonedas,
      puedeAgregarPagos: this.puedeCobrar,
      puedeFinalizar: this.puedeFinalizarVenta,
      terminalDeLaCaja: this.esTerminalDeLaCaja ? undefined : this.dispositivoCajaNombre,
      // Mismo criterio que `total` de contar-pendientes: el badge sigue a la cola sin esperar el poll.
      alCambiarCola: (total: number) => { this.pedidosOnlinePendientesCount = total; },
    };

    const dialogRef = this.dialog.open(DeliveryDialogComponent, {
      width: '90vw',
      height: '85vh',
      maxWidth: '95vw',
      disableClose: false,
      data: dialogData,
    });

    dialogRef.afterClosed().subscribe(async (result) => {
      // Al cerrar, los dos badges (web y deliveries vivos) se ponen al día ya.
      this.refrescarContadoresDelivery();
      if (result?.action === 'editItems' && result.delivery && result.venta) {
        // Cargar delivery en PdV para editar items
        this.deliveryActual = result.delivery;
        this.selectedMesa = null;
        // La comanda que estaba elegida no puede quedar seleccionada por debajo:
        // cobrar o cancelar el delivery la liberaba con su venta ABIERTA (13291).
        this.selectedComanda = null;
        this.clienteNameForm.get('nombre')?.setValue('');
        this.ventaRapidaActual = result.venta;
        this.modoVentaRapida = false;

        // Cargar items de la venta
        try {
          const items = await firstValueFrom(this.repositoryService.getVentaItems(result.venta.id));
          for (const item of items) {
            await this.cargarPersonalizacionesItem(item);
          }
          this.ventaItemsDataSource.data = items;
          this.calculateTotals();
          // M3: el delivery puede venir de un turno anterior con la caja cerrada.
          await this.evaluarCuentaDeCajaCerrada(result.venta.id);
        } catch (e) {
          this.ventaItemsDataSource.data = [];
        }
      }
    });
  }

  cerrarModoDelivery(): void {
    this.deliveryActual = null;
    this.ventaRapidaActual = null;
    this.modoVentaRapida = this.soloVentaRapida;
    this.ventaItemsDataSource.data = [];
    this.calculateTotals();
    this.limpiarAvisoCuentaCajaCerrada();
  }

  /**
   * Utilitarios del cajón (gasto, retiro, vale, compra). Todos escriben contra
   * la caja, así que pasó a `async` para poder revalidarla antes (B13).
   *
   * ⚠️ Desde acá NUNCA se manda `ajuste`: el PdV opera la caja del turno, no
   * corrige cajas cerradas. El flag de ajuste lo decide el llamador del
   * diálogo, y ese camino es Financiero › Cajas (D6).
   */
  async openUtilitarios(): Promise<void> {
    if (!this.caja) {
      this.dialog.open(ConfirmationDialogComponent, {
        width: '400px',
        data: { title: 'UTILITARIOS', message: 'No hay una caja abierta.', confirmText: 'CERRAR', showCancel: false },
      });
      return;
    }
    if (!(await this.asegurarCajaAbierta('usar los utilitarios'))) return;
    this.dialog.open(UtilitariosDialogComponent, {
      width: '600px',
      data: { cajaId: this.caja.id, cajaNombre: `Caja #${this.caja.id}` },
    });
  }

  aplicarDescuentoVenta(): void {
    if (!this.hasActiveVenta) return;

    const venta = this.ventaRapidaActual || this.selectedComanda?.venta || this.selectedMesa?.venta;
    if (!venta) return;

    // Calcular subtotal de items activos
    const subtotal = this.ventaItemsDataSource.data
      .filter(i => i.estado === EstadoVentaItem.ACTIVO)
      .reduce((sum, i) => sum + ((i.precioVentaUnitario + (i.precioAdicionales || 0)) * i.cantidad), 0);

    const dialogRef = this.dialog.open(DescuentoDialogComponent, {
      width: '450px',
      data: {
        subtotal,
        descuentoPorcentaje: venta.descuentoPorcentaje,
        descuentoMonto: venta.descuentoMonto,
        descuentoMotivo: venta.descuentoMotivo,
      },
    });

    dialogRef.afterClosed().subscribe(async (result) => {
      if (result !== null && result !== undefined) {
        try {
          await firstValueFrom(this.repositoryService.updateVenta(venta.id, {
            descuentoPorcentaje: result.descuentoPorcentaje,
            descuentoMonto: result.descuentoMonto,
            descuentoMotivo: result.descuentoMotivo,
          }));
          venta.descuentoPorcentaje = result.descuentoPorcentaje;
          venta.descuentoMonto = result.descuentoMonto;
          venta.descuentoMotivo = result.descuentoMotivo;
          this.calculateTotals();
        } catch (error) {
          console.error('Error al aplicar descuento:', error);
        }
      }
    });
  }

  /**
   * Contenedor del que sale la cuenta activa. Null cuando no hay nada que
   * transferir (venta rápida y delivery quedan fuera: el mostrador no es un
   * contenedor del salón).
   */
  private resolverOrigenTransferencia(): { tipo: 'MESA' | 'COMANDA'; id: number; etiqueta: string } | null {
    if (this.selectedComanda?.id && this.selectedComanda?.venta) {
      return { tipo: 'COMANDA', id: this.selectedComanda.id, etiqueta: `COMANDA ${this.selectedComanda.numero}` };
    }
    if (this.selectedMesa?.id && this.selectedMesa?.venta) {
      return { tipo: 'MESA', id: this.selectedMesa.id, etiqueta: `MESA ${this.selectedMesa.numero}` };
    }
    return null;
  }

  /** Transfiere la cuenta entera a otra mesa o comanda. */
  transferirCuenta(): void {
    const origen = this.resolverOrigenTransferencia();
    if (!origen) return;

    const dialogRef = this.dialog.open(TransferirDestinoDialogComponent, {
      width: '520px',
      data: { origen, alcance: 'COMPLETA' } as TransferirDestinoDialogData,
    });

    dialogRef.afterClosed().subscribe(async (destino: TransferirDestinoResult | null) => {
      if (!destino) return;
      await this.ejecutarTransferencia(origen, destino, 'COMPLETA');
    });
  }

  /**
   * Una sola llamada al backend por transferencia. Antes esto eran 5 a 8 IPC
   * encadenados desde acá, y una falla a mitad dejaba los ítems movidos con la
   * mesa origen todavía ocupada.
   */
  private async ejecutarTransferencia(
    origen: { tipo: 'MESA' | 'COMANDA'; id: number; etiqueta: string },
    destino: TransferirDestinoResult,
    alcance: 'COMPLETA' | 'ITEMS',
    itemIds?: number[],
  ): Promise<void> {
    // La cuenta destino puede nacer en ESTA caja (Q2: `cajaActivaId`), así que
    // revalidarla antes no es cosmético: el backend la exige abierta.
    if (!(await this.asegurarCajaAbierta('transferir la cuenta'))) return;
    try {
      const resultado = await firstValueFrom(this.repositoryService.transferirVentaPdv({
        origen: { tipo: origen.tipo, id: origen.id },
        destino: { tipo: destino.tipo, id: destino.id },
        alcance,
        ...(itemIds ? { itemIds } : {}),
        // Si la caja de la cuenta de origen ya se cerró, la cuenta destino nace
        // en ESTA caja en vez de heredar una caja cerrada. El backend la valida
        // y, sin este dato, rechaza la transferencia.
        ...(this.caja?.id ? { cajaActivaId: this.caja.id } : {}),
        // P1: si la cuenta se reimputa a esta caja, el backend le aplica el
        // mismo gate de terminal que al cobro (mismo opt-in que createPago).
        validarDispositivoCaja: true,
      }));

      this.cancelarMoverItems();

      if (resultado.origenCerrado) {
        this.selectedMesa = null;
        this.selectedComanda = null;
        this.ventaItemsDataSource.data = [];
        this.clienteNameForm.get('nombre')?.setValue('');
      } else {
        await this.loadVentaItemsForVenta(resultado.ventaOrigenId);
      }

      this.calculateTotals();
      await this.loadMesas();
      await this.loadComandas();

      this.snackBar.open(
        `${resultado.itemsMovidos} item(s) transferidos a ${destino.etiqueta}`,
        'CERRAR',
        { duration: 3000 },
      );
    } catch (error: any) {
      console.error('Error al transferir la cuenta:', error);
      if (this.manejarErrorCajaCerrada(error)) return;
      this.snackBar.open(
        mensajeDeError(error, 'No se pudo transferir la cuenta'),
        'CERRAR',
        { duration: 6000, panelClass: ['error-snackbar'] },
      );
    }
  }

  imprimirPreCuenta(): void {
    if (!this.hasActiveVenta) return;
    const venta = this.ventaRapidaActual || this.selectedComanda?.venta || this.selectedMesa?.venta;
    if (!venta?.id) return;

    // Dispara impresion vía LPR/network/etc en la impresora con rol TICKET_VENTA.
    const api: any = (window as any).api;
    if (!api?.callIpc) return;
    api.callIpc('print-precuenta', { ventaId: venta.id })
      .then((res: any) => {
        if (res?.ok) {
          this.snackBar.open('Pre-cuenta enviada a impresión', 'CERRAR', { duration: 2500 });
        } else {
          const msg = res?.errors?.[0]?.message || 'No se pudo imprimir la pre-cuenta';
          this.snackBar.open(msg, 'CERRAR', { duration: 4000, panelClass: ['error-snackbar'] });
        }
      })
      .catch((err: any) => {
        console.error('Error imprimir pre-cuenta:', err);
        this.snackBar.open('Error al imprimir pre-cuenta', 'CERRAR', { duration: 4000, panelClass: ['error-snackbar'] });
      });
  }

  /**
   * Reimprime la comanda (ticket de cocina) de la venta activa. Usa
   * `forceReprint: true` para reenviar TODOS los items a sus sectores, incluso
   * los que ya fueron impresos antes (a diferencia del envío automático que solo
   * manda los pendientes). Útil cuando un ticket se traba/pierde en cocina.
   */
  reimprimirComanda(): void {
    if (!this.hasActiveVenta) return;
    const venta = this.ventaRapidaActual || this.selectedComanda?.venta || this.selectedMesa?.venta;
    if (!venta?.id) return;

    const api: any = (window as any).api;
    if (!api?.callIpc) return;
    api.callIpc('print-comanda', { ventaId: venta.id, forceReprint: true })
      .then((res: any) => {
        if (res?.ok) {
          this.snackBar.open('Comanda reenviada a cocina', 'CERRAR', { duration: 2500 });
        } else {
          const msg = res?.errors?.[0]?.message || 'No se pudo reimprimir la comanda';
          this.snackBar.open(msg, 'CERRAR', { duration: 4000, panelClass: ['error-snackbar'] });
        }
      })
      .catch((err: any) => {
        console.error('Error reimprimir comanda:', err);
        this.snackBar.open('Error al reimprimir la comanda', 'CERRAR', { duration: 4000, panelClass: ['error-snackbar'] });
      });
  }

  moverItems(): void {
    if (!this.hasActiveVenta || !this.hasActiveItems) return;

    if (!this.moverItemsMode) {
      // Entrar en modo selección
      this.moverItemsMode = true;
      this.selectedItemIds.clear();
      this.columnsToDisplayWithExpand = ['select', ...this.displayedColumns];
      return;
    }

    // Ya estamos en modo — confirmar mover
    if (this.selectedItemIds.size === 0) return;

    const activeItems = this.ventaItemsDataSource.data.filter(i => i.estado === EstadoVentaItem.ACTIVO);
    const allSelected = activeItems.every(i => this.selectedItemIds.has(i.id));

    if (allSelected) {
      // Todos seleccionados — preguntar si transferir la cuenta completa. No es lo
      // mismo: la completa arrastra cobros y datos del cliente, la de ítems no.
      const origen = this.resolverOrigenTransferencia();
      const etiqueta = origen ? origen.etiqueta : 'LA CUENTA';
      const dialogRef = this.dialog.open(ConfirmationDialogComponent, {
        width: '400px',
        data: {
          title: `TRANSFERIR ${etiqueta} COMPLETA`,
          message: `Todos los items están seleccionados. ¿Desea transferir ${etiqueta.toLowerCase()} completa (incluyendo cobros y datos del cliente)?`,
          confirmText: 'TRANSFERIR COMPLETA',
          cancelText: 'SOLO ITEMS',
        },
      });

      dialogRef.afterClosed().subscribe((transferirCompleta: boolean) => {
        if (transferirCompleta === true) {
          this.cancelarMoverItems();
          this.transferirCuenta();
        } else if (transferirCompleta === false) {
          this.ejecutarMoverItems();
        }
        // Si es undefined (cerró el diálogo), no hacer nada
      });
    } else {
      this.ejecutarMoverItems();
    }
  }

  toggleItemSelection(itemId: number): void {
    if (this.selectedItemIds.has(itemId)) {
      this.selectedItemIds.delete(itemId);
    } else {
      const item = this.ventaItemsDataSource.data.find(i => i.id === itemId);
      if (item && this.bloqueadoPorCobro(item, 'mover')) return;
      this.selectedItemIds.add(itemId);
    }
  }

  toggleSelectAll(): void {
    // Ítems movibles = ACTIVOS y sin cobertura de pago (los pagados no se mueven).
    const activeItems = this.ventaItemsDataSource.data.filter(
      i => i.estado === EstadoVentaItem.ACTIVO && Number((i as any)?._montoCubierto || 0) <= 0.5
    );
    const allSelected = activeItems.length > 0 && activeItems.every(i => this.selectedItemIds.has(i.id));
    if (allSelected) {
      this.selectedItemIds.clear();
    } else {
      activeItems.forEach(i => this.selectedItemIds.add(i.id));
    }
  }

  isAllSelected(): boolean {
    const activeItems = this.ventaItemsDataSource.data.filter(
      i => i.estado === EstadoVentaItem.ACTIVO && Number((i as any)?._montoCubierto || 0) <= 0.5
    );
    return activeItems.length > 0 && activeItems.every(i => this.selectedItemIds.has(i.id));
  }

  cancelarMoverItems(): void {
    this.moverItemsMode = false;
    this.selectedItemIds.clear();
    this.columnsToDisplayWithExpand = [...this.displayedColumns];
  }

  private ejecutarMoverItems(): void {
    const origen = this.resolverOrigenTransferencia();
    if (!origen) return;

    const itemIds = Array.from(this.selectedItemIds);
    if (itemIds.length === 0) return;

    const dialogRef = this.dialog.open(TransferirDestinoDialogComponent, {
      width: '520px',
      data: { origen, alcance: 'ITEMS', cantidadItems: itemIds.length } as TransferirDestinoDialogData,
    });

    dialogRef.afterClosed().subscribe(async (destino: TransferirDestinoResult | null) => {
      if (!destino) return;
      await this.ejecutarTransferencia(origen, destino, 'ITEMS', itemIds);
    });
  }

  dividirCuenta(): void {
    if (!this.hasActiveVenta || !this.hasActiveItems) return;

    const venta = this.ventaRapidaActual || this.selectedComanda?.venta || this.selectedMesa?.venta;
    if (!venta) return;

    const activeItems = this.ventaItemsDataSource.data.filter(i => i.estado === EstadoVentaItem.ACTIVO);
    const total = activeItems.reduce((sum, i) => sum + (i.precioVentaUnitario + (i.precioAdicionales || 0) - (i.descuentoUnitario || 0)) * i.cantidad, 0);

    const dialogRef = this.dialog.open(DividirCuentaDialogComponent, {
      width: '500px',
      data: { items: activeItems, total },
    });

    dialogRef.afterClosed().subscribe(async (result) => {
      if (result) {
        // La división crea ventas hijas — cada una se cobra por separado
        // Por ahora loguear el resultado, implementación completa con backend en siguiente iteración
        console.log('División de cuenta:', result);
      }
    });
  }

  asociarCliente(): void {
    if (!this.hasActiveVenta) return;

    const venta = this.ventaRapidaActual || this.selectedComanda?.venta || this.selectedMesa?.venta;
    if (!venta) return;

    const dialogRef = this.dialog.open(BuscarClienteDialogComponent, {
      width: '600px',
    });

    dialogRef.afterClosed().subscribe(async (cliente) => {
      if (cliente && venta) {
        try {
          await firstValueFrom(this.repositoryService.updateVenta(venta.id, {
            cliente: cliente,
            nombreCliente: `${cliente.persona?.nombre || ''} ${cliente.razon_social || ''}`.trim().toUpperCase(),
          }));
          venta.cliente = cliente;
          venta.nombreCliente = `${cliente.persona?.nombre || ''} ${cliente.razon_social || ''}`.trim().toUpperCase();
        } catch (error) {
          console.error('Error al asociar cliente:', error);
        }
      }
    });
  }

  // --- Atajos de teclado ---
  @HostListener('document:keydown', ['$event'])
  onKeyDown(event: KeyboardEvent): void {
    // No disparar si hay un diálogo abierto
    if (this.dialog.openDialogs.length > 0) return;
    // No disparar si la pestaña del PdV no está visible. El listener es a nivel
    // `document`, así que sin este guard los atajos F1-F5 se filtrarían a otras
    // pestañas (ej. al anular una compra). Las pestañas inactivas se ocultan con
    // `display:none`, por lo que un host oculto tiene `offsetParent === null`.
    if (!this.elementRef.nativeElement?.offsetParent) return;

    switch (event.key) {
      case 'F1':
        event.preventDefault();
        this.cobrarVenta();
        break;
      case 'F2':
        event.preventDefault();
        this.cobroRapido();
        break;
      case 'F3':
        event.preventDefault();
        this.openProductSearchDialog();
        break;
      case 'F4':
        event.preventDefault();
        this.cancelarVenta();
        break;
      case 'F5':
        event.preventDefault();
        this.imprimirPreCuenta();
        break;
      case 'Escape':
        event.preventDefault();
        if (this.deliveryActual) {
          this.cerrarModoDelivery();
        } else if (this.ventaRapidaActual) {
          // No deseleccionar — mantener venta rápida
        } else if (this.modoVentaRapida) {
          // Venta rápida vacía: no hay nada que perder.
          this.salirModoVentaRapidaVacio();
        } else if (this.selectedComanda) {
          this.selectedComanda = null;
          this.ventaItemsDataSource.data = [];
          this.calculateTotals();
        } else {
          this.selectedMesa = null;
          this.ventaItemsDataSource.data = [];
          this.calculateTotals();
        }
        break;
    }
  }

  /**
   * Detecta y procesa una etiqueta EAN-13 de balanza (buffet por peso).
   * @returns true si la consumió (no abrir el buscador normal).
   */
  private async tryHandleBalanzaScan(searchTerm: string): Promise<boolean> {
    const parsed = parseEtiquetaBalanza(searchTerm, {
      prefijo: this.pdvConfig?.balanzaPrefijo || '2',
      modo: (this.pdvConfig?.balanzaModo as 'PESO' | 'PRECIO') || 'PESO',
      factorPeso: Number(this.pdvConfig?.balanzaFactorPeso) || 1,
    });
    if (!parsed) return false;

    let res: any = null;
    try {
      res = await firstValueFrom(this.repositoryService.searchProductosByCodigo(parsed.codigoProducto));
    } catch (e) {
      console.warn('Error resolviendo etiqueta de balanza:', e);
    }
    if (!res?.producto || res.producto.tipo !== ProductoTipo.BUFFET_POR_PESO) {
      // No es un producto de buffet → dejar que el flujo normal lo maneje.
      return false;
    }
    this.searchForm.get('searchTerm')?.setValue('');
    await this.addBuffetPorPesoItem(res.producto, res.presentacion, undefined, parsed.pesoGramos);
    return true;
  }

  // Search products using dialog
  async openProductSearchDialog(): Promise<void> {
    console.log('opening product search dialog');
    const searchTerm = this.searchForm.get('searchTerm')?.value?.trim() || '';

    // Etiqueta de balanza (buffet por peso): resolver sin abrir el buscador.
    if (searchTerm && (await this.tryHandleBalanzaScan(searchTerm))) {
      return;
    }

    const dialogRef = this.dialog.open(ProductoSearchDialogComponent, {
      width: '70%',
      height: '80%',
      data: { searchTerm, cantidad: this.searchForm.get('cantidad')?.value }
    });

    dialogRef.afterClosed().subscribe(async (result: any) => {
      if (result?.isVariacionSelection && result?.producto) {
        // ELABORADO_CON_VARIACION: abrir diálogo de selección de variaciones
        const variacionResult = await this.openSeleccionarVariacionDialog(result.producto, result.cantidad || 1);
        if (variacionResult) {
          await this.addVariacionItem(result.producto, variacionResult);
        }
        this.resetBuscador();
      } else if (result) {
        this.addProduct(result.producto, result.presentacion, result.cantidad, result.precioVenta);
        this.resetBuscador();
      }
    });
  }

  /**
   * Limpia el buscador tras agregar un ítem: borra el término y **resetea la
   * cantidad a 1** (si el usuario había cargado "3*" para agregar 3, la próxima
   * búsqueda arranca de nuevo en 1).
   */
  private resetBuscador(): void {
    this.searchForm.patchValue({ searchTerm: '', cantidad: 1 });
  }

  // Handle search from input
  onSearchKeyDown(event: KeyboardEvent): void {
    console.log(event.key);
    if (event.key === '*') {
      const textBeforeAsterisk = (event.target as HTMLInputElement).value.split('*')[0];
      if (!isNaN(Number(textBeforeAsterisk))) {
        setTimeout(() => {
          this.searchForm.patchValue({
            cantidad: Number(textBeforeAsterisk),
            searchTerm: ''
          });
        }, 100);
      }
    } else if (event.key === 'Enter') {
      event.preventDefault(); // Prevent form submission
      this.openProductSearchDialog();
    }
  }

  // Search products (called from template)
  searchProducts(): void {
    this.openProductSearchDialog();
  }

  selectMesa(mesa: PdvMesa): void {
    if (this.bloqueaPorVentaRapida()) return;
    this.selectedMesa = mesa;
    this.selectedComanda = null;
    this.estamparDetalleMesa();

    // Reset cliente name form when selecting a new mesa
    this.isEditingClienteName = false;

    // Reset the nombre in the form if the mesa has a venta with a nombre_cliente
    if (mesa.venta && mesa.venta.nombreCliente) {
      this.clienteNameForm.get('nombre')?.setValue(mesa.venta.nombreCliente);
    } else {
      this.clienteNameForm.get('nombre')?.setValue('');
    }

    // Load venta items if mesa has a venta
    this.loadVentaItems(mesa);

    // Devolver el foco al buscador de productos tras un pequeño delay.
    this.focusBuscadorConDelay();
  }

  /**
   * Load venta items for a selected mesa
   */
  async loadVentaItems(mesa: PdvMesa): Promise<void> {
    // Reset ventaItems
    this.ventaItemsDataSource.data = [];

    if (mesa.venta && mesa.venta.id) {
      try {
        // Load venta items for this venta
        const items = await firstValueFrom(this.repositoryService.getVentaItems(mesa.venta.id));
        // Cargar personalizaciones de cada item
        for (const item of items) {
          await this.cargarPersonalizacionesItem(item);
        }
        this.ventaItemsDataSource.data = items;
        // Calculate totals based on loaded items
        this.calculateTotals();
        await this.loadEstadoCobroActual(mesa.venta.id);
        // M3: ¿esta cuenta quedó en una caja que ya se cerró?
        await this.evaluarCuentaDeCajaCerrada(mesa.venta.id);
      } catch (error) {
        console.error('Error loading venta items:', error);
        // Reset items and totals on error
        this.ventaItemsDataSource.data = [];
        this.calculateTotals();
        this.resetEstadoCobro();
      }
    } else {
      // If there is no venta, clear the table
      this.ventaItemsDataSource.data = [];
      this.calculateTotals();
      this.resetEstadoCobro();
      this.limpiarAvisoCuentaCajaCerrada();
    }
  }

  /**
   * Start editing cliente name
   */
  startEditingClienteName(): void {
    this.isEditingClienteName = true;

    // Set initial value if available
    const ventaActual = this.selectedComanda?.venta || this.selectedMesa?.venta;
    if (ventaActual?.nombreCliente) {
      this.clienteNameForm.get('nombre')?.setValue(ventaActual.nombreCliente);
    } else {
      this.clienteNameForm.get('nombre')?.setValue('');
    }

    // Focus on the input field
    setTimeout(() => {
      const inputElement = document.querySelector('input[formControlName="nombre"]');
      if (inputElement) {
        (inputElement as HTMLInputElement).focus();
      }
    }, 100);
  }

  /**
   * Save cliente name
   */
  async saveClienteName(): Promise<void> {
    if (!this.selectedMesa && !this.selectedComanda) return;

    const raw = this.clienteNameForm.get('nombre')?.value || '';
    const nombreCliente = raw.replace(/\b\w/g, (c: string) => c.toUpperCase());
    this.clienteNameForm.get('nombre')?.setValue(nombreCliente, { emitEvent: false });

    try {
      let venta = this.selectedComanda?.venta || this.selectedMesa?.venta;

      if (!venta) {
        // Create a new venta if none exists
        venta = await this.getVentaONada();
        if (!venta) return;
      }

      // Update the nombreCliente
      venta.nombreCliente = nombreCliente;

      // Update the venta in the database
      const updatedVenta = await firstValueFrom(this.repositoryService.updateVenta(venta.id!, venta));

      // Update the local reference
      if (this.selectedComanda) {
        this.selectedComanda.venta = updatedVenta;
      } else if (this.selectedMesa) {
        this.selectedMesa.venta = updatedVenta;

        // Update mesa estado to OCUPADO
        if (this.selectedMesa.estado !== PdvMesaEstado.OCUPADO) {
          this.updateMesaEstado(this.selectedMesa, PdvMesaEstado.OCUPADO);
        }
      }

      // Exit editing mode
      this.isEditingClienteName = false;
    } catch (error) {
      console.error('Error saving cliente name:', error);
    }
  }

  /**
   * Cancel editing cliente name
   */
  cancelEditingClienteName(): void {
    this.isEditingClienteName = false;
  }

  /**
   * Handle key press in cliente name input
   */
  onClienteNameKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      this.saveClienteName();
    } else if (event.key === 'Escape') {
      this.cancelEditingClienteName();
    }
  }

  /**
   * Calculates the time the caja has been open and returns a formatted string (hours and minutes)
   * @returns String with formatted time e.g. "2h 45m"
   */
  timeOpen(): string {
    if (!this.caja?.fechaApertura) {
      return '0h 0m';
    }

    const fechaApertura = new Date(this.caja.fechaApertura);
    const now = new Date();

    // Calculate the difference in milliseconds
    const diffMs = now.getTime() - fechaApertura.getTime();

    // Convert to hours and minutes
    const hours = Math.floor(diffMs / (1000 * 60 * 60));
    const minutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));

    return `${hours}h ${minutes}m`;
  }

  // ────────────────────────────────────────────────────────────────────────────
  // SSE: reemplazo del polling de 1s
  // ────────────────────────────────────────────────────────────────────────────

  /**
   * Conecta al stream SSE de mesas/comandas (`/api/pdv/mesas/stream`).
   * Al abrir, hace un snapshot inicial (`getPdvMesas`/`getComandas`).
   * Cada evento `MESA_CAMBIO` o `COMANDA_CAMBIO` agenda un refresh coalescido.
   * Fallback a polling 15s si el stream falla o se cierra.
   */
  private async conectarSSEMesas(): Promise<void> {
    // Cerrar la conexión anterior antes de abrir otra. Desde que el PdV
    // revalida y puede REELEGIR caja, `aplicarCajaSeleccionada` →
    // `loadInitialData` → acá puede correr más de una vez por pestaña: sin
    // esto quedaban dos EventSource vivos y cada evento disparaba dos
    // refrescos. Es idempotente, así que la reconexión por error sigue igual.
    //
    // `gen` (M11) cubre el solapamiento: entre el `desconectarSSEMesas()` de
    // arriba y la asignación de `this.mesasEventSource` hay tres `await`, así
    // que una segunda invocación podía "desconectar" cuando la primera todavía
    // no había asignado nada y dejar su EventSource vivo y huérfano. El intento
    // viejo se descarta —y cierra lo que haya abierto— en cuanto ve que otro
    // arrancó después.
    const gen = ++this.sseGen;
    this.desconectarSSEMesas();
    if (this.sseReconnectTimer) {
      clearTimeout(this.sseReconnectTimer);
      this.sseReconnectTimer = null;
    }
    try {
      // 1. Snapshot inicial (reemplaza el primer refreshMesas)
      await this.refreshMesasSilent();
      await this.refreshComandasSilent();

      if (gen !== this.sseGen) return;

      // 2. Solicitar stream-token con contexto 'pdv' (patrón KDS)
      const api = (window as any).api;
      let token: string | null = null;
      if (api?.callIpc) {
        const res = await api.callIpc('stream-token', 'pdv');
        token = res?.token || null;
      }
      if (gen !== this.sseGen) return;
      if (!token) {
        console.warn('[SSE] No se pudo obtener stream-token, fallback a polling');
        this.activarFallbackPolling();
        return;
      }

      // 3. EventSource a /api/pdv/mesas/stream?token=...
      const url = `/api/pdv/mesas/stream?token=${encodeURIComponent(token)}`;
      const es = new EventSource(url);
      // Última chance de quedar obsoleto: si otro intento arrancó mientras se
      // pedía el token, este stream se cierra acá mismo en vez de quedar vivo
      // sin referencia.
      if (gen !== this.sseGen) { es.close(); return; }
      this.mesasEventSource = es;

      es.onopen = () => {
        if (gen !== this.sseGen) return;
        console.log('[SSE Mesas] Conectado');
        this.sseConnected = true;
        // Detener fallback si estaba corriendo
        if (this.fallbackPollTimer) {
          clearInterval(this.fallbackPollTimer);
          this.fallbackPollTimer = null;
        }
      };

      es.onmessage = (event) => {
        if (gen !== this.sseGen) return;
        try {
          const payload = JSON.parse(event.data);
          if (payload.tipo === 'MESA_CAMBIO' && payload.mesaId) {
            this.pendingMesaRefreshes.add(payload.mesaId);
            this.coalescerRefrescos();
          } else if (payload.tipo === 'COMANDA_CAMBIO' && payload.comandaId) {
            this.pendingComandaRefreshes.add(payload.comandaId);
            this.coalescerRefrescos();
          } else if (payload.tipo === 'CAJA_CAMBIO') {
            // Éste es el camino que llega a `/admin` y a la PWA (mismo origen
            // que Fastify). En la ventana de Electron el SSE no conecta —URL
            // relativa contra `file://` / `:4201`—, y ahí el aviso entra por el
            // IPC `mesa-updates`.
            this.manejarEventoCajaCambio(payload);
          }
        } catch (e) {
          console.warn('[SSE Mesas] Error parseando evento:', e);
        }
      };

      es.onerror = () => {
        // Un error del stream viejo no tiene que desconectar ni reconectar al
        // que lo reemplazó.
        if (gen !== this.sseGen) { es.close(); return; }
        console.warn('[SSE Mesas] Error/cierre, reconectando en 5s...');
        this.sseConnected = false;
        this.desconectarSSEMesas();
        // Reconexión con snapshot
        this.sseReconnectTimer = setTimeout(() => this.conectarSSEMesas(), 5000);
        // Fallback mientras reconecta
        this.activarFallbackPolling();
      };
    } catch (error) {
      console.error('[SSE Mesas] Error al conectar:', error);
      this.activarFallbackPolling();
    }
  }

  private desconectarSSEMesas(): void {
    if (this.mesasEventSource) {
      this.mesasEventSource.close();
      this.mesasEventSource = null;
    }
    this.sseConnected = false;
  }

  /**
   * Coalescer: agrupa ráfagas de eventos en un único refresh tras 300ms de calma.
   * Evita N llamadas si llegan N eventos seguidos.
   */
  private coalescerRefrescos(): void {
    if (this.coalesceTimer) clearTimeout(this.coalesceTimer);
    this.coalesceTimer = setTimeout(() => {
      this.ejecutarRefrescosPendientes();
    }, 300);
  }

  /**
   * Ejecuta los refreshes coalescidos. Merge selectivo: NO pisa `.venta` de
   * `selectedPdvMesa` (línea ~775 del viejo código).
   */
  private async ejecutarRefrescosPendientes(): Promise<void> {
    const mesasIds = Array.from(this.pendingMesaRefreshes);
    const comandasIds = Array.from(this.pendingComandaRefreshes);
    this.pendingMesaRefreshes.clear();
    this.pendingComandaRefreshes.clear();

    try {
      // Refresh mesas cambiadas (fetch por ID individual, no getPdvMesas entero)
      if (mesasIds.length > 0) {
        for (const id of mesasIds) {
          const nueva: PdvMesa = await firstValueFrom(this.repositoryService.getPdvMesa(id));
          if (nueva) {
            const idx = this.mesas.findIndex((m: any) => m.id === id);
            if (idx >= 0) {
              // NO pisar .venta de selectedMesa (línea ~775)
              if (this.selectedMesa?.id === id) {
                // Merge parcial: actualizar estado, número, etc. pero NO .venta
                const { venta: _ventaIgnorada, ...sinVenta } = nueva as any;
                Object.assign(this.mesas[idx], sinVenta);
                this.selectedMesa = this.mesas[idx];
              } else {
                this.mesas[idx] = this.estamparEstadoVisual(nueva);
                if (this.selectedMesa?.id === id) {
                  this.selectedMesa = this.mesas[idx];
                }
              }
            } else {
              // Mesa nueva apareció
              this.mesas.push(this.estamparEstadoVisual(nueva));
            }
          }
        }
        this.actualizarContadorMesas();
      }

      // Refresh comandas cambiadas
      if (comandasIds.length > 0) {
        const api = (window as any).api;
        if (api?.callIpc) {
          const ocupadas: any[] = await api.callIpc('getComandasOcupadas');
          const disponibles: any[] = await api.callIpc('getComandasDisponibles');
          this.comandas = [...ocupadas, ...disponibles];
          this.comandasOcupadasCount = ocupadas.length;
        }
      }
    } catch (error) {
      console.warn('[SSE] Error en refresh pendientes:', error);
    }
  }

  /**
   * Fallback a polling de 15s cuando el SSE no está disponible o falla.
   * Al reconectar exitosamente, se detiene.
   */
  private activarFallbackPolling(): void {
    if (this.fallbackPollTimer) return; // ya está corriendo
    console.log('[SSE] Fallback: polling cada 15s');
    this.fallbackPollTimer = setInterval(() => {
      if (!this.sseConnected) {
        this.refreshMesasSilent();
        this.refreshComandasSilent();
        // Sin SSE ni IPC (el caso de `mode=client`), este poll es el único
        // aviso automático de que la caja se cerró.
        this.revalidarCajaEnFondo();
      }
    }, 15000);
  }

  /**
   * Helper: estampa el estado visual de una mesa (clase CSS + tooltip).
   * Reemplaza getters prohibidos en templates.
   */
  private estamparEstadoVisual(mesa: PdvMesa): MesaVm {
    const vm = mesa as MesaVm;
    const { clase, tooltip } = derivarEstadoVisualMesa(mesa);
    vm._claseEstado = clase;
    vm._tooltip = tooltip;
    return vm;
  }

  private actualizarContadorMesas(): void {
    this.mesasOcupadasCount = this.mesas.filter(
      (m: any) => m.estado === PdvMesaEstado.OCUPADO
    ).length;
  }

} 