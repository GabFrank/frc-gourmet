import { Component, OnInit, inject } from '@angular/core';
import { CommonModule, Location } from '@angular/common';
import { ActivatedRoute } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { MatToolbarModule } from '@angular/material/toolbar';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatRippleModule } from '@angular/material/core';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { firstValueFrom, forkJoin, of } from 'rxjs';
import { catchError } from 'rxjs/operators';
import {
  AuthService,
  RepositoryService,
  mensajeDeError,
  esCajaCerrada,
  mensajeDeErrorCaja,
} from '@frc/shared-core';
import { AgregarItemDialogComponent, AgregarItemResult } from './agregar-item-dialog.component';
import {
  SeleccionarVariacionDialogComponent,
  SeleccionarVariacionResult,
} from './seleccionar-variacion-dialog.component';
import {
  BuffetPesoDialogComponent,
  BuffetPesoDialogResult,
} from './buffet-peso-dialog.component';
import { AppImagePipe } from '../../../core/pipes/app-image.pipe';
import { flagFor } from './moneda-flag.util';
import { BarcodeScannerDialogComponent } from './barcode-scanner-dialog.component';
import { SeleccionarCajaDialogComponent } from '../../../core/components/seleccionar-caja-dialog.component';

interface ConversionVM {
  simbolo: string;
  valor: number;
  digits: string;
  flag?: string;
}

interface ProductoVM {
  id: number;
  nombre: string;
  imageUrl?: string | null;
  tipo: string;
  soportado: boolean; // M2 slice: solo productos simples
  presentacionId?: number;
  precioId?: number;
  precio: number;
  costo: number;
  recetaId?: number | null;
  esVariacion: boolean;
  // Buffet por peso (BUFFET_POR_PESO): precio = precio por kg.
  esBuffet?: boolean;
  taraGramos?: number | null;
  pesoMinimoGramos?: number | null;
  precioMinimo?: number | null;
  precioMaximo?: number | null;
  // ELABORADO_CON_VARIACION: no hay un precio único sino un rango (sabor × tamaño).
  // `precio` queda con el más barato; la lista muestra "desde – hasta".
  esRangoVariacion?: boolean;
  // Config de multi-sabor resuelta por el backend (override del producto o global).
  variacionConfig?: { maxSabores?: number; estrategia?: string } | null;
  precioDesde?: number;
  precioHasta?: number;
  variacionesDetalle?: string;
  decimalesMoneda?: number;
  simboloMoneda?: string;
  // Conversión del precio a las otras monedas configuradas (para mostrar en la lista).
  conversiones: ConversionVM[];
}

interface PedidoLinea {
  nombre: string;
  cantidad: number;
  precio: number;
}

interface AtajoItemVM {
  id: number;
  nombre: string;
  colorFondo?: string;
  colorTexto?: string;
}

interface AtajoGrupoVM {
  id: number;
  nombre: string;
  items: AtajoItemVM[];
}

/**
 * M2 — Tomar pedido: abrir/usar la venta ABIERTA de la mesa y agregar productos
 * SIMPLES (RETAIL / ELABORADO_SIN_VARIACION) eligiendo cantidad, adicionales (de
 * la receta) y observaciones (del producto + nota libre). Al crear el venta-item
 * el backend dispara la impresión de comanda automáticamente (fire-and-forget).
 *
 * Productos ELABORADO_CON_VARIACION (pizza) abren un diálogo aparte para elegir
 * tamaño + sabores. Combos y personalización por-sabor llegan más adelante.
 */
@Component({
  selector: 'app-tomar-pedido',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    MatToolbarModule,
    MatIconModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    MatRippleModule,
    MatDialogModule,
    MatSnackBarModule,
    AppImagePipe,
  ],
  templateUrl: './tomar-pedido.page.html',
  styleUrls: ['./mesas.scss'],
})
export class TomarPedidoPage implements OnInit {
  private readonly repo = inject(RepositoryService);
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly location = inject(Location);
  private readonly snack = inject(MatSnackBar);
  private readonly dialog = inject(MatDialog);

  mesaId = 0; // id de la entidad (mesa o comanda según contexto)
  esComanda = false;
  private comandaMesaId: number | null = null;
  titulo = 'Tomar pedido';
  ventaId: number | null = null;
  cajaId: number | null = null;

  termino = '';
  resultados: ProductoVM[] = [];
  buscando = false;
  private searchTimer: any = null;
  cargando = true;
  error: string | null = null;

  pedido: PedidoLinea[] = [];
  totalPedido = 0;
  guardando = false;

  // Accesos directos (como el PdV)
  grupos: AtajoGrupoVM[] = [];
  grupoSel: AtajoGrupoVM | null = null;
  atajoProductos: ProductoVM[] = []; // drill-in: productos de un atajo con varios

  // Monedas configuradas para mostrar conversiones de precio (como el PdV).
  private monedas: any[] = [];
  private cambios: any[] = [];
  private principalMonedaId: number | null = null;

  // Config de balanza (etiquetas EAN-13 de productos pesables), igual que el PdV.
  private balanzaPrefijo = '2';
  private balanzaModo = 'PESO';
  private balanzaFactorPeso = 1;

  ngOnInit(): void {
    this.esComanda = this.route.snapshot.data['contexto'] === 'comanda';
    this.mesaId = Number(this.route.snapshot.paramMap.get('id'));
    this.cargarContexto();
    this.cargarAtajos();
    this.cargarMonedas();
    this.cargarBalanzaConfig();
    // Si se entró con ?scan=1 (desde el botón de código de barras), abrir el
    // escáner apenas cargue la pantalla.
    if (this.route.snapshot.queryParamMap.get('scan') === '1') {
      setTimeout(() => this.escanear(), 350);
    }
  }

  private cargarBalanzaConfig(): void {
    this.repo.getPdvConfig().subscribe({
      next: (cfg: any) => {
        if (!cfg) return;
        this.balanzaPrefijo = cfg.balanzaPrefijo || '2';
        this.balanzaModo = cfg.balanzaModo || 'PESO';
        this.balanzaFactorPeso = Number(cfg.balanzaFactorPeso) || 1;
      },
      error: () => {
        /* defaults */
      },
    });
  }

  private cargarMonedas(): void {
    forkJoin({
      mon: this.repo.getMonedas().pipe(catchError(() => of([] as any[]))),
      cam: this.repo.getMonedasCambio().pipe(catchError(() => of([] as any[]))),
    }).subscribe(({ mon, cam }) => {
      this.monedas = (mon as any[]) || [];
      this.cambios = (cam as any[]) || [];
      this.principalMonedaId = this.monedas.find((m: any) => m.principal)?.id ?? null;
      // Recalcular conversiones de lo ya cargado (búsqueda/atajo previo a monedas).
      this.resultados.forEach((p) => (p.conversiones = this.convertir(p.precio)));
      this.atajoProductos.forEach((p) => (p.conversiones = this.convertir(p.precio)));
    });
  }

  /** Convierte un monto en moneda principal a las demás monedas activas. */
  private convertir(monto: number): ConversionVM[] {
    if (!this.principalMonedaId || this.monedas.length === 0 || !(monto > 0)) return [];
    return this.monedas
      .filter((m: any) => m.id !== this.principalMonedaId && m.activo !== false)
      .map((m: any) => {
        const rate = this.cambios.find(
          (c: any) =>
            (c.monedaOrigen?.id === this.principalMonedaId && c.monedaDestino?.id === m.id) ||
            (c.monedaOrigen?.id === m.id && c.monedaDestino?.id === this.principalMonedaId),
        );
        const comp = Number(rate?.compraLocal) || 0;
        if (comp <= 0) return null;
        return {
          simbolo: m.simbolo || m.denominacion || '',
          valor: monto / comp,
          digits: `1.0-${m.decimales ?? 2}`,
          flag: flagFor(m),
        } as ConversionVM;
      })
      .filter((x): x is ConversionVM => !!x);
  }

  onTermino(valor: string): void {
    // Input siempre en MAYÚSCULA (las cadenas se guardan/buscan en upper).
    this.termino = (valor || '').toUpperCase();
    if (this.searchTimer) clearTimeout(this.searchTimer);
    if (!this.termino) {
      this.resultados = [];
      return;
    }
    // Búsqueda proactiva (debounce) — sin necesidad de enter ni el botón.
    if (this.termino.trim().length < 2) return;
    this.searchTimer = setTimeout(() => this.buscar(), 300);
  }

  private cargarAtajos(): void {
    this.repo.getPdvAtajoGrupos().subscribe({
      next: (data: any[]) => {
        this.grupos = (data || [])
          .filter((g) => g.activo !== false)
          .map((g) => ({
            id: g.id,
            nombre: g.nombre,
            items: (g.atajoGrupoItems || [])
              .map((gi: any) => gi.atajoItem)
              .filter((it: any) => it && it.activo !== false)
              .map((it: any) => ({
                id: it.id,
                nombre: it.nombre,
                colorFondo: it.colorFondo || undefined,
                colorTexto: it.colorTexto || undefined,
              })),
          }))
          .filter((g) => g.items.length > 0);
        this.grupoSel = this.grupos[0] || null;
      },
      error: () => {
        // Sin atajos: queda solo la búsqueda.
      },
    });
  }

  seleccionarGrupo(g: AtajoGrupoVM): void {
    this.grupoSel = g;
    this.atajoProductos = [];
  }

  volverAtajos(): void {
    this.atajoProductos = [];
  }

  tocarAtajo(it: AtajoItemVM): void {
    if (this.guardando) return;
    this.repo.getPdvAtajoItemProductos(it.id).subscribe({
      next: (data: any[]) => {
        const vms = (data || [])
          .filter((ap) => ap.activo !== false && ap.producto)
          .map((ap) => this.toVMFromAtajo(ap));
        if (vms.length === 1) {
          this.agregar(vms[0]);
        } else if (vms.length > 1) {
          this.atajoProductos = vms;
        } else {
          this.snack.open('El atajo no tiene productos', undefined, { duration: 2000 });
        }
      },
      error: () => {
        this.snack.open('No se pudieron cargar los productos del atajo', 'CERRAR', { duration: 3000 });
      },
    });
  }

  private toVMFromAtajo(ap: any): ProductoVM {
    const prod = ap.producto;
    const tipo = prod.tipo;
    const esVariacion = tipo === 'ELABORADO_CON_VARIACION';
    const esBuffet = tipo === 'BUFFET_POR_PESO';
    const esSimple =
      tipo === 'RETAIL' ||
      tipo === 'RETAIL_INGREDIENTE' ||
      tipo === 'ELABORADO_SIN_VARIACION' ||
      tipo === 'COMBO';
    let presObj: any = null;
    let precioObj: any = null;
    // RETAIL y BUFFET_POR_PESO resuelven precio desde la presentación principal.
    if (tipo === 'RETAIL' || tipo === 'RETAIL_INGREDIENTE' || esBuffet) {
      const pres = (prod.presentaciones || []).find((p: any) => p.principal) || (prod.presentaciones || [])[0];
      presObj = pres;
      precioObj = (pres?.preciosVenta || []).find((pv: any) => pv.principal) || (pres?.preciosVenta || [])[0];
    } else {
      precioObj = prod.precioDirecto || null;
      presObj = (prod.presentaciones || [])[0] || null;
    }
    const precio = Number(precioObj?.valor) || 0;
    const rango = this.resumenVariacion(esVariacion ? prod.variacionResumen : null);
    return {
      id: prod.id,
      nombre: ap.nombre_alternativo || prod.nombre,
      imageUrl: prod.imageUrl ?? null,
      tipo,
      soportado: esSimple || esVariacion || esBuffet,
      esVariacion,
      esBuffet,
      presentacionId: presObj?.id,
      precioId: precioObj?.id,
      precio,
      costo: Number(prod.receta?.costoCalculado) || 0,
      recetaId: prod.receta?.id ?? null,
      taraGramos: prod.taraGramos ?? null,
      pesoMinimoGramos: prod.pesoMinimoGramos ?? null,
      precioMinimo: precioObj?.precioMinimo ?? null,
      precioMaximo: precioObj?.precioMaximo ?? null,
      esRangoVariacion: rango.esRango,
      variacionConfig: esVariacion ? (prod.variacionConfig ?? null) : null,
      precioDesde: rango.precioDesde,
      precioHasta: rango.precioHasta,
      variacionesDetalle: rango.detalle,
      decimalesMoneda: precioObj?.moneda?.decimales ?? 0,
      simboloMoneda: precioObj?.moneda?.simbolo || '',
      conversiones: this.convertir(precio),
    };
  }

  private cargarContexto(): void {
    this.cargando = true;
    const src = this.esComanda
      ? this.repo.getComandaWithVenta(this.mesaId)
      : this.repo.getPdvMesa(this.mesaId);
    src.subscribe({
      next: (m: any) => {
        if (this.esComanda) {
          this.titulo = m?.numero != null ? `Comanda #${m.numero} — pedido` : 'Tomar pedido';
          this.comandaMesaId = m?.pdv_mesa?.id ?? null;
        } else {
          this.titulo = m?.numero != null ? `Mesa ${m.numero} — pedido` : 'Tomar pedido';
        }
        this.ventaId = m?.venta?.id ?? null;
        this.resolverCaja();
      },
      error: () => {
        this.error = 'No se pudo cargar la mesa';
        this.cargando = false;
      },
    });
  }

  /**
   * Resuelve a qué caja abierta se une este pedido: cualquier usuario puede
   * unirse a una caja ABIERTA para lanzar items (el cobro vive en el desktop
   * donde se abrió la caja). 1 caja → automática; varias → diálogo de
   * selección; ninguna → sin caja.
   */
  private resolverCaja(): void {
    this.repo.getCajasAbiertas().subscribe({
      next: (cajas: any[]) => {
        const abiertas = cajas || [];
        if (abiertas.length === 1) {
          this.cajaId = abiertas[0]?.id ?? null;
          this.cargando = false;
        } else if (abiertas.length > 1) {
          this.cargando = false;
          this.dialog
            .open(SeleccionarCajaDialogComponent, {
              width: '92vw',
              maxWidth: '420px',
              data: { cajas: abiertas, currentDeviceId: null },
            })
            .afterClosed()
            .subscribe((caja: any) => {
              if (caja?.id) {
                this.cajaId = caja.id;
              } else {
                this.snack.open('No se seleccionó ninguna caja', 'CERRAR', { duration: 3000 });
              }
            });
        } else {
          this.cajaId = null;
          this.cargando = false;
          this.snack.open('No hay ninguna caja abierta', 'CERRAR', { duration: 3000 });
        }
      },
      error: () => {
        this.cajaId = null;
        this.cargando = false;
      },
    });
  }

  buscar(): void {
    const t = (this.termino || '').trim();
    if (!t) {
      this.resultados = [];
      return;
    }
    this.buscando = true;
    this.repo.searchProductosByNombre(t, 'venta').subscribe({
      next: (data: any[]) => {
        this.resultados = (data || []).map((p) => this.toProductoVM(p));
        this.buscando = false;
      },
      error: () => {
        this.snack.open('Error al buscar productos', 'CERRAR', { duration: 3000 });
        this.buscando = false;
      },
    });
  }

  /**
   * Resumen de precios de un ELABORADO_CON_VARIACION para la lista: el precio
   * depende del tamaño y del sabor elegidos, así que se muestra el rango
   * "desde – hasta" en vez de un valor único (antes mostraba 0).
   */
  private resumenVariacion(resumen: any): {
    esRango: boolean;
    precioDesde: number;
    precioHasta: number;
    detalle: string;
  } {
    const desde = Number(resumen?.precioDesde) || 0;
    const hasta = Number(resumen?.precioHasta) || 0;
    if (!resumen || desde <= 0) {
      return { esRango: false, precioDesde: 0, precioHasta: 0, detalle: '' };
    }
    const partes: string[] = [];
    const presentaciones = Number(resumen.presentacionesCount) || 0;
    const sabores = Number(resumen.saboresCount) || 0;
    if (presentaciones > 0) partes.push(`${presentaciones} ${presentaciones === 1 ? 'tamaño' : 'tamaños'}`);
    if (sabores > 0) partes.push(`${sabores} ${sabores === 1 ? 'sabor' : 'sabores'}`);
    return { esRango: hasta > desde, precioDesde: desde, precioHasta: hasta, detalle: partes.join(' · ') };
  }

  private toProductoVM(p: any): ProductoVM {
    const tipo = p.tipo;
    const esVariacion = tipo === 'ELABORADO_CON_VARIACION';
    const esBuffet = tipo === 'BUFFET_POR_PESO';
    const esSimple =
      tipo === 'RETAIL' ||
      tipo === 'RETAIL_INGREDIENTE' ||
      tipo === 'ELABORADO_SIN_VARIACION' ||
      tipo === 'COMBO';
    const precioObj = p.principalPrecio;
    const precio = Number(precioObj?.valor) || 0;
    const rango = this.resumenVariacion(esVariacion ? p.variacionResumen : null);
    return {
      id: p.id,
      nombre: p.nombre,
      imageUrl: p.imageUrl ?? null,
      tipo,
      soportado: esSimple || esVariacion || esBuffet,
      esVariacion,
      esBuffet,
      presentacionId: p.principalPresentacion?.id,
      precioId: precioObj?.id,
      precio,
      costo: Number(p.receta?.costoCalculado) || 0,
      recetaId: p.receta?.id ?? null,
      taraGramos: p.taraGramos ?? null,
      pesoMinimoGramos: p.pesoMinimoGramos ?? null,
      precioMinimo: precioObj?.precioMinimo ?? null,
      precioMaximo: precioObj?.precioMaximo ?? null,
      esRangoVariacion: rango.esRango,
      variacionConfig: esVariacion ? (p.variacionConfig ?? null) : null,
      precioDesde: rango.precioDesde,
      precioHasta: rango.precioHasta,
      variacionesDetalle: rango.detalle,
      decimalesMoneda: precioObj?.moneda?.decimales ?? 0,
      simboloMoneda: precioObj?.moneda?.simbolo || '',
      conversiones: this.convertir(precio),
    };
  }

  private async ensureVenta(): Promise<number | null> {
    if (this.ventaId) return this.ventaId;
    if (!this.cajaId) {
      this.snack.open('No hay una caja abierta para registrar la venta', 'CERRAR', { duration: 4000 });
      return null;
    }

    // El mozo puede tener la pantalla abierta desde antes del cierre de caja.
    // La caja se resuelve una sola vez (`resolverCaja`), así que se revalida
    // contra el backend antes de crear la venta: sin esto la PWA insistía
    // contra una caja cerrada y sólo se enteraba por el rechazo.
    try {
      const fresca: any = await firstValueFrom(this.repo.getCaja(this.cajaId));
      if (String(fresca?.estado || '') !== 'ABIERTO') {
        this.cajaId = null;
        this.snack.open(
          'La caja ya fue cerrada. Elegí una caja abierta y volvé a intentar.',
          'CERRAR',
          { duration: 6000 },
        );
        this.resolverCaja();
        return null;
      }
    } catch {
      // Fail-open: sin red no se bloquea el pedido. El backend rechaza igual si
      // la caja está cerrada, y ese rechazo se maneja abajo.
    }

    try {
      // Comanda: la venta se vincula a la comanda (y a su mesa si tiene). Mesa:
      // se vincula a la mesa. La venta se crea a demanda (al primer item).
      const ventaData: any = { estado: 'ABIERTA', caja: { id: this.cajaId } };
      if (this.esComanda) {
        ventaData.comanda = { id: this.mesaId };
        if (this.comandaMesaId) ventaData.mesa = { id: this.comandaMesaId };
      } else {
        ventaData.mesa = { id: this.mesaId };
      }
      const venta: any = await firstValueFrom(this.repo.createVenta(ventaData));
      this.ventaId = venta?.id ?? null;
      // La mesa la marca OCUPADO el backend, dentro de la misma transacción que
      // crea la venta. Antes se hacía con una segunda llamada desde acá que
      // fallaba por permiso para todo el que no fuera gerente, y el catch la
      // daba por perdida confiando en una reconciliación que no existía.
      // La comanda ya quedó OCUPADA al abrirla, no se toca acá.
      return this.ventaId;
    } catch (e) {
      if (esCajaCerrada(e)) {
        // El guard del backend ganó la carrera: la caja se cerró entre la
        // revalidación y el INSERT. Se suelta la caja y se vuelve a elegir.
        this.cajaId = null;
        this.snack.open(
          mensajeDeErrorCaja(e, 'No se pudo abrir la cuenta'),
          'CERRAR',
          { duration: 7000 },
        );
        this.resolverCaja();
        return null;
      }
      this.snack.open(mensajeDeError(e, 'No se pudo abrir la cuenta'), 'CERRAR', { duration: 5000 });
      return null;
    }
  }

  async agregar(p: ProductoVM): Promise<void> {
    if (!p.soportado || this.guardando) return;
    if (p.esVariacion) {
      await this.agregarVariacion(p);
      return;
    }
    if (p.esBuffet) {
      await this.agregarBuffet(p);
      return;
    }
    // El precio es obligatorio; la presentación es opcional (los elaborados sin
    // variación suelen no tener Presentacion — su precio cuelga de la receta).
    if (!p.precioId) {
      this.snack.open('El producto no tiene un precio configurado', 'CERRAR', { duration: 4000 });
      return;
    }

    // Elegir cantidad + adicionales + observaciones antes de agregar.
    const sel = await firstValueFrom(
      this.dialog
        .open(AgregarItemDialogComponent, {
          data: {
            productoId: p.id,
            nombre: p.nombre,
            precioUnitario: p.precio,
            recetaId: p.recetaId,
          },
          width: '340px',
          maxHeight: '85vh',
          // Sin autofocus: enfocar un campo de texto abre el teclado del sistema
          // y tapa los ítems del diálogo apenas se abre.
          autoFocus: false,
        })
        .afterClosed(),
    ) as AgregarItemResult | undefined;
    if (!sel || sel.cantidad < 1) return;

    this.guardando = true;
    const ventaId = await this.ensureVenta();
    if (!ventaId) {
      this.guardando = false;
      return;
    }
    try {
      const item: any = await firstValueFrom(
        this.repo.createVentaItem({
          producto: { id: p.id },
          ...(p.presentacionId ? { presentacion: { id: p.presentacionId } } : {}),
          cantidad: sel.cantidad,
          precioVentaUnitario: p.precio,
          precioCostoUnitario: p.costo,
          venta: { id: ventaId },
          precioVentaPresentacion: { id: p.precioId },
          precioAdicionales: sel.precioAdicionalTotal,
          estado: 'ACTIVO',
          // La comanda espera a que se guarde la personalización (ver abajo).
          comandaDiferida: true,
        } as any),
      );

      // La personalización se crea tras el item (necesita su id).
      if (item?.id) {
        try {
          await this.persistirPersonalizacion(item.id, sel);
        } finally {
          await this.avisarComandaItemListo(ventaId, item.id);
        }
      }

      const precioLinea = p.precio + sel.precioAdicionalTotal;
      this.pedido.unshift({ nombre: p.nombre, cantidad: sel.cantidad, precio: precioLinea });
      this.totalPedido += precioLinea * sel.cantidad;
      this.snack.open(`Agregado: ${sel.cantidad} × ${p.nombre}`, undefined, { duration: 1200 });
    } catch (e) {
      this.snack.open(mensajeDeError(e, 'No se pudo agregar el producto'), 'CERRAR', { duration: 6000 });
    } finally {
      this.guardando = false;
    }
  }

  /**
   * Persiste la personalización de un ítem: ingredientes quitados/cambiados,
   * adicionales, observaciones y nota libre. Réplica de `persistirPersonalizacion`
   * del PdV desktop.
   *
   * `ventaItemSaborId` sólo viaja en productos con variación (pizza): la
   * personalización pertenece a una mitad concreta, aunque todas las filas
   * cuelguen igual del `VentaItem`.
   *
   * La nota libre va en su propia fila y **sin** `observacion`: el backend la
   * cuelga del sentinel NOTA DEL CLIENTE.
   */
  private async persistirPersonalizacion(
    ventaItemId: number,
    sel: {
      adicionales: { id: number; precio: number }[];
      observaciones: number[];
      observacionLibre?: string;
      ingredientesRemovidos?: number[];
      ingredientesIntercambiados?: { recetaIngredienteId: number; reemplazoProductoId: number }[];
    },
    ventaItemSaborId?: number,
  ): Promise<void> {
    const conSabor = ventaItemSaborId ? { ventaItemSabor: { id: ventaItemSaborId } } : {};

    for (const recetaIngredienteId of sel.ingredientesRemovidos || []) {
      await firstValueFrom(
        this.repo.createVentaItemIngredienteModificacion({
          ventaItem: { id: ventaItemId },
          recetaIngrediente: { id: recetaIngredienteId },
          tipoModificacion: 'REMOVIDO',
          ...conSabor,
        }),
      );
    }
    for (const swap of sel.ingredientesIntercambiados || []) {
      await firstValueFrom(
        this.repo.createVentaItemIngredienteModificacion({
          ventaItem: { id: ventaItemId },
          recetaIngrediente: { id: swap.recetaIngredienteId },
          tipoModificacion: 'INTERCAMBIADO',
          ingredienteReemplazo: { id: swap.reemplazoProductoId },
          ...conSabor,
        }),
      );
    }
    for (const ad of sel.adicionales) {
      await firstValueFrom(
        this.repo.createVentaItemAdicional({
          ventaItem: { id: ventaItemId },
          adicional: { id: ad.id },
          precioCobrado: ad.precio,
          cantidad: 1,
          ...conSabor,
        }),
      );
    }
    for (const obsId of sel.observaciones) {
      await firstValueFrom(
        this.repo.createVentaItemObservacion({
          ventaItem: { id: ventaItemId },
          observacion: { id: obsId },
          ...conSabor,
        }),
      );
    }
    if (sel.observacionLibre) {
      await firstValueFrom(
        this.repo.createVentaItemObservacion({
          ventaItem: { id: ventaItemId },
          observacionLibre: sel.observacionLibre,
          ...conSabor,
        }),
      );
    }
  }

  private async agregarBuffet(p: ProductoVM, pesoInicialGramos?: number): Promise<void> {
    if (!p.precioId) {
      this.snack.open('El producto no tiene un precio por kg configurado', 'CERRAR', { duration: 4000 });
      return;
    }
    const res = (await firstValueFrom(
      this.dialog
        .open(BuffetPesoDialogComponent, {
          data: {
            nombre: p.nombre,
            precioPorKg: p.precio,
            taraGramos: p.taraGramos,
            pesoMinimoGramos: p.pesoMinimoGramos,
            precioMinimo: p.precioMinimo,
            precioMaximo: p.precioMaximo,
            decimalesMoneda: p.decimalesMoneda,
            simbolo: p.simboloMoneda,
            pesoInicialGramos,
          },
          width: '340px',
          maxHeight: '85vh',
        })
        .afterClosed(),
    )) as BuffetPesoDialogResult | undefined;
    if (!res) return;

    this.guardando = true;
    const ventaId = await this.ensureVenta();
    if (!ventaId) {
      this.guardando = false;
      return;
    }
    try {
      // cantidad = kg neto; precioVentaUnitario = precio/kg efectivo (incluye
      // tope/mínimo) para que (unitario * cantidad) dé el total correcto.
      await firstValueFrom(
        this.repo.createVentaItem({
          producto: { id: p.id },
          ...(p.presentacionId ? { presentacion: { id: p.presentacionId } } : {}),
          cantidad: res.cantidadKg,
          precioVentaUnitario: res.precioVentaUnitarioEfectivo,
          precioCostoUnitario: p.costo,
          venta: { id: ventaId },
          precioVentaPresentacion: { id: p.precioId },
          precioAdicionales: 0,
          pesoBruto: res.pesoBrutoGramos,
          pesoTara: res.pesoTaraGramos,
          pesoNeto: res.pesoNetoGramos,
          precioPorKg: res.precioPorKg,
          aplicoLibre: res.aplicoLibre,
          estado: 'ACTIVO',
        } as any),
      );
      this.pedido.unshift({ nombre: p.nombre, cantidad: 1, precio: res.total });
      this.totalPedido += res.total;
      this.snack.open(`Agregado: ${p.nombre}`, undefined, { duration: 1200 });
    } catch (e) {
      this.snack.open(mensajeDeError(e, 'No se pudo agregar el producto de buffet'), 'CERRAR', { duration: 6000 });
    } finally {
      this.guardando = false;
    }
  }

  private async agregarVariacion(p: ProductoVM): Promise<void> {
    const sel = (await firstValueFrom(
      this.dialog
        .open(SeleccionarVariacionDialogComponent, {
          data: { productoId: p.id, nombre: p.nombre, variacionConfig: p.variacionConfig ?? null },
          width: '360px',
          maxHeight: '85vh',
        })
        .afterClosed(),
    )) as SeleccionarVariacionResult | undefined;
    if (!sel || sel.sabores.length === 0) return;

    this.guardando = true;
    const ventaId = await this.ensureVenta();
    if (!ventaId) {
      this.guardando = false;
      return;
    }
    try {
      const itemData: any = {
        producto: { id: p.id },
        presentacion: { id: sel.presentacionId },
        cantidad: sel.cantidad,
        precioVentaUnitario: sel.precioCalculado,
        precioCostoUnitario: sel.costoCalculado,
        venta: { id: ventaId },
        recetaPresentacion: { id: sel.recetaPresentacionPrincipalId },
        ensambladoDescripcion: sel.ensambladoDescripcion,
        cantidadSabores: sel.sabores.length,
        precioAdicionales: sel.precioAdicionalTotal,
        estado: 'ACTIVO',
        // Los sabores y su personalización se guardan después: la comanda espera.
        comandaDiferida: true,
      };
      if (sel.precioVentaPresentacionId) {
        itemData.precioVentaPresentacion = { id: sel.precioVentaPresentacionId };
      }
      const item: any = await firstValueFrom(this.repo.createVentaItem(itemData));

      const itemId = item?.id;
      if (itemId) try {
        for (const s of sel.sabores) {
          const savedSabor: any = await firstValueFrom(
            this.repo.createVentaItemSabor({
              ventaItemId: itemId,
              recetaPresentacionId: s.recetaPresentacionId,
              proporcion: s.proporcion,
              precioReferencia: s.precioReferencia,
              costoReferencia: s.costoReferencia,
            }),
          );
          // Personalización por-sabor: todo cuelga del ítem, con FK al sabor para
          // saber a qué mitad corresponde (igual que el PdV desktop).
          await this.persistirPersonalizacion(itemId, s, savedSabor?.id);
        }
      } finally {
        await this.avisarComandaItemListo(ventaId, itemId);
      }

      const precioLineaVar = sel.precioCalculado + sel.precioAdicionalTotal;
      this.pedido.unshift({ nombre: sel.ensambladoDescripcion, cantidad: sel.cantidad, precio: precioLineaVar });
      this.totalPedido += precioLineaVar * sel.cantidad;
      this.snack.open(`Agregado: ${sel.cantidad} × ${p.nombre}`, undefined, { duration: 1200 });
    } catch (e) {
      this.snack.open(mensajeDeError(e, 'No se pudo agregar la variación'), 'CERRAR', { duration: 6000 });
    } finally {
      this.guardando = false;
    }
  }

  /**
   * Avisa que el ítem ya tiene guardados sus modificadores y puede salir a
   * cocina. Si el aviso falla, el servidor lo imprime igual a los pocos
   * segundos con lo guardado: nunca corta el alta.
   */
  private async avisarComandaItemListo(ventaId: number, ventaItemId: number): Promise<void> {
    try {
      await firstValueFrom(this.repo.comandaItemsListos({ ventaId, ventaItemIds: [ventaItemId] }));
    } catch (e) {
      console.warn('[tomar-pedido] aviso de comanda lista falló (sale por el respaldo):', e);
    }
  }

  /** Abre la cámara para escanear un código y lo procesa. */
  async escanear(): Promise<void> {
    if (this.guardando) return;
    const codigo = (await firstValueFrom(
      this.dialog
        .open(BarcodeScannerDialogComponent, {
          width: '100vw',
          maxWidth: '100vw',
          height: '100vh',
          panelClass: 'scanner-dialog-panel',
        })
        .afterClosed(),
    )) as string | undefined;
    if (codigo) await this.procesarCodigo(codigo.trim());
  }

  /**
   * Replica el comportamiento del buscador del PdV ante un código:
   *  1) Etiqueta de balanza (EAN-13 de pesable) → resuelve el producto buffet y
   *     abre el diálogo de pesaje con el peso ya cargado.
   *  2) Código de producto normal → abre el diálogo de personalización.
   *  3) No encontrado → carga el código en el buscador.
   */
  private async procesarCodigo(codigo: string): Promise<void> {
    if (!codigo) return;
    const api = (window as any).api;

    // 1) Balanza (pesable)
    const bal = this.parseBalanza(codigo);
    if (bal && api?.callIpc) {
      try {
        const res: any = await api.callIpc('buscar-producto-codigo-mesa', bal.codigoProducto);
        if (res?.producto && res.producto.tipo === 'BUFFET_POR_PESO') {
          const vm = this.toVMFromAtajo({ producto: res.producto });
          await this.agregarBuffet(vm, bal.pesoGramos);
          return;
        }
      } catch {
        /* sigue al flujo normal */
      }
    }

    // 2) Producto normal por código
    if (api?.callIpc) {
      try {
        const res: any = await api.callIpc('buscar-producto-codigo-mesa', codigo);
        if (res?.producto) {
          const vm = this.toVMFromAtajo({ producto: res.producto });
          if (vm.soportado) {
            await this.agregar(vm);
            return;
          }
        }
      } catch {
        /* sigue al flujo de búsqueda */
      }
    }

    // 3) No encontrado → cargar el código en el buscador
    this.snack.open('Producto no encontrado por código; buscá por nombre', undefined, { duration: 2500 });
    this.termino = codigo.toUpperCase();
    this.buscar();
  }

  /** Parsea una etiqueta EAN-13 de balanza (modo PESO). null si no aplica. */
  private parseBalanza(code: string): { codigoProducto: string; pesoGramos: number } | null {
    const s = (code || '').trim();
    if (!/^\d{13}$/.test(s) || !s.startsWith(this.balanzaPrefijo) || this.balanzaModo !== 'PESO') {
      return null;
    }
    const codigoProducto = s.substring(1, 7);
    const valor = parseInt(s.substring(7, 12), 10);
    return { codigoProducto, pesoGramos: valor * (this.balanzaFactorPeso || 1) };
  }

  terminar(): void {
    this.location.back();
  }
}
