import { Component, ElementRef, NgZone, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { CdkDragDrop, DragDropModule, moveItemInArray } from '@angular/cdk/drag-drop';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatRadioModule } from '@angular/material/radio';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatMenuModule } from '@angular/material/menu';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { Subject, Subscription, debounceTime, firstValueFrom } from 'rxjs';
import { TabsService } from '../../../../services/tabs.service';
import { ConfirmationDialogComponent } from '../../../../shared/components/confirmation-dialog/confirmation-dialog.component';
import {
  BYTES_MAX_IMAGEN,
  BloqueTicket,
  CatalogoTipo,
  ColumnaLista,
  DefinicionDiseno,
  FormatoValor,
  LayoutDiseno,
  ListaCatalogo,
  ModoDiseno,
  PosicionLibre,
  TipoBloque,
  TipoDocumentoTicket,
  VariableCatalogo,
  disenoBase,
  pxPapel,
  validarDiseno,
  FUENTES_IMAGEN,
  TAMANO_PX_MIN,
  TAMANO_PX_MAX,
} from '../../../../database/entities/sistema/ticket-diseno.model';
import { ImpresoraOpcion, TicketDisenosService } from '../ticket-disenos.service';

/** Datos con los que se abre el tab del editor. */
export interface DisenadorTicketData {
  tabId: string;
  tipoDocumento: TipoDocumentoTicket;
  /** Diseño existente a editar. */
  disenoId?: number;
  /** Diseño nuevo: nombre y definición inicial (por defecto, el diseño base). */
  nombre?: string;
  definicion?: DefinicionDiseno;
}

interface ItemPaleta { tipo: TipoBloque; etiqueta: string; icono: string }

const PALETA: ItemPaleta[] = [
  { tipo: 'texto', etiqueta: 'Texto', icono: 'title' },
  { tipo: 'variable', etiqueta: 'Variable', icono: 'data_object' },
  { tipo: 'lista', etiqueta: 'Lista', icono: 'list' },
  { tipo: 'totales', etiqueta: 'Totales', icono: 'functions' },
  { tipo: 'seccion', etiqueta: 'Sección de fábrica', icono: 'view_agenda' },
  { tipo: 'separador', etiqueta: 'Separador', icono: 'horizontal_rule' },
  { tipo: 'espacio', etiqueta: 'Espacio', icono: 'space_bar' },
  { tipo: 'qr', etiqueta: 'Código QR', icono: 'qr_code_2' },
  { tipo: 'imagen', etiqueta: 'Imagen / logo', icono: 'image' },
  { tipo: 'corte', etiqueta: 'Corte', icono: 'content_cut' },
  { tipo: 'beep', etiqueta: 'Pitido', icono: 'notifications_active' },
];

const ICONOS: { [k: string]: string } = Object.fromEntries(PALETA.map((p) => [p.tipo, p.icono]));

/** Snap del lienzo libre (px de papel). */
const SNAP = 4;
const snap = (v: number) => Math.round(v / SNAP) * SNAP;
const SIN_POSICION: TipoBloque[] = ['corte', 'beep'];

@Component({
  selector: 'app-disenador-ticket',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    DragDropModule,
    MatButtonModule,
    MatButtonToggleModule,
    MatIconModule,
    MatInputModule,
    MatFormFieldModule,
    MatSelectModule,
    MatCheckboxModule,
    MatSlideToggleModule,
    MatRadioModule,
    MatTooltipModule,
    MatMenuModule,
    MatProgressSpinnerModule,
    MatSnackBarModule,
    MatDialogModule,
  ],
  templateUrl: './disenador-ticket.component.html',
  styleUrls: ['./disenador-ticket.component.scss'],
})
export class DisenadorTicketComponent implements OnDestroy {
  /** Recibido por el host de tabs vía setData. */
  data?: DisenadorTicketData;

  readonly paleta = PALETA;
  readonly ejemploVariable = '{{variable}}';
  readonly formatos: { v: FormatoValor; l: string }[] = [
    { v: 'texto', l: 'Texto' }, { v: 'monto', l: 'Monto' }, { v: 'cantidad', l: 'Cantidad' },
    { v: 'fecha', l: 'Fecha' }, { v: 'fechahora', l: 'Fecha y hora' },
  ];
  readonly tamanos = [
    { v: 'normal', l: 'Normal' }, { v: 'tall', l: 'Doble alto' }, { v: 'wide', l: 'Doble ancho' }, { v: 'big', l: 'Grande' },
  ];
  readonly fuentes = Object.entries(FUENTES_IMAGEN).map(([v, f]) => ({ v, l: f.etiqueta, css: f.css }));
  readonly tamanoMin = TAMANO_PX_MIN;
  readonly tamanoMax = TAMANO_PX_MAX;
  readonly operadores = [
    { v: 'novacio', l: 'tiene valor' }, { v: 'vacio', l: 'está vacío' }, { v: '=', l: 'es igual a' }, { v: '!=', l: 'es distinto de' },
  ];

  cargando = true;
  errorCarga = '';
  cat?: CatalogoTipo;
  impresoras: ImpresoraOpcion[] = [];

  id?: number;
  nombre = '';
  impresoraId: number | null = null;
  modo: ModoDiseno = 'ESCPOS';
  layout: LayoutDiseno = 'FLUJO';
  def: DefinicionDiseno = { version: 1, bloques: [] };
  width: 32 | 48 = 48;

  /**
   * Bloque seleccionado. `any` a propósito: el formulario de propiedades
   * muestra campos distintos según `sel.tipo` y el template no estrecha la unión.
   */
  sel: any = null;

  errores: string[] = [];
  dirty = false;
  guardando = false;
  imprimiendo = false;

  previewHtml: SafeHtml | null = null;
  previewEjemplo: 'REAL' | 'EJEMPLO' | 'ROTULOS' | null = null;
  advertencias: string[] = [];
  previewCargando = false;
  previewError = '';
  private previewSeq = 0;

  escalaLienzo = 1;
  escalaPreview = 1;
  altoPreview = 600;

  private cambios$ = new Subject<void>();
  private subs = new Subscription();
  private ro?: ResizeObserver;
  private arrastre?: { b: BloqueTicket; modo: 'mover' | 'ancho'; x0: number; y0: number; pos0: PosicionLibre; movio: boolean };

  constructor(
    private svc: TicketDisenosService,
    private tabsService: TabsService,
    private snackBar: MatSnackBar,
    private dialog: MatDialog,
    private sanitizer: DomSanitizer,
    private host: ElementRef<HTMLElement>,
    private zone: NgZone,
  ) {
    this.subs.add(this.cambios$.pipe(debounceTime(400)).subscribe(() => this.actualizarPreview()));
  }

  /** Invocado por TabContentComponent al crear el tab. */
  setData(data: DisenadorTicketData): void {
    this.data = data;
    this.init();
  }

  ngOnDestroy(): void {
    this.subs.unsubscribe();
    this.ro?.disconnect();
    this.terminarArrastre();
  }

  // ─── carga ───────────────────────────────────────────────────────────────

  private async init(): Promise<void> {
    const data = this.data;
    if (!data) return;
    this.cargando = true;
    this.errorCarga = '';
    try {
      const catalogo = await this.svc.catalogo();
      this.cat = catalogo.find((c) => c.tipo === data.tipoDocumento);
      if (!this.cat) throw new Error(`No hay catálogo para ${data.tipoDocumento}.`);
      this.impresoras = await this.svc.impresoras().catch(() => []);

      if (data.disenoId) {
        const row = await this.svc.get(data.disenoId);
        this.id = row.id;
        this.nombre = row.nombre;
        this.impresoraId = row.impresoraId ?? null;
        this.modo = row.modo === 'IMAGEN' ? 'IMAGEN' : 'ESCPOS';
        this.layout = row.layout === 'LIBRE' && this.modo === 'IMAGEN' ? 'LIBRE' : 'FLUJO';
        try {
          this.def = typeof row.definicion === 'string' ? JSON.parse(row.definicion) : (row.definicion as any);
        } catch {
          this.def = disenoBase(this.cat);
          this.snackBar.open('La definición guardada estaba dañada: se cargó el diseño de fábrica.', 'Cerrar', { duration: 5000 });
        }
      } else {
        this.nombre = data.nombre || `${this.cat.etiqueta} personalizado`;
        this.def = data.definicion ? JSON.parse(JSON.stringify(data.definicion)) : disenoBase(this.cat);
      }
      this.normalizar();
      this.ajustarAnchoSegunImpresora();
      if (this.layout === 'LIBRE') this.asignarPosiciones();
      this.validar();
      this.dirty = false;
      this.cambios$.next();
    } catch (e: any) {
      console.error('Error cargando diseño de ticket:', e);
      this.errorCarga = e?.message || 'No se pudo cargar el diseño.';
    } finally {
      this.cargando = false;
      setTimeout(() => this.observarTamanos());
    }
  }

  /** Asegura version, lista de bloques e ids únicos. */
  private normalizar(): void {
    if (!this.def || typeof this.def !== 'object') this.def = { version: 1, bloques: [] };
    this.def.version = 1;
    if (!Array.isArray(this.def.bloques)) this.def.bloques = [];
    const vistos = new Set<string>();
    for (const b of this.def.bloques) {
      if (!b.id || vistos.has(b.id)) b.id = this.nuevoId();
      vistos.add(b.id);
    }
  }

  private nuevoId(): string {
    const usados = new Set(this.def.bloques.map((b) => b.id));
    let id = '';
    do { id = 'b' + Math.random().toString(36).slice(2, 8); } while (usados.has(id));
    return id;
  }

  // ─── tamaños (lienzo y vista previa escalados) ───────────────────────────

  get paperPx(): number { return pxPapel(this.width); }

  private observarTamanos(): void {
    if (this.ro || typeof ResizeObserver === 'undefined') { this.recalcularEscalas(); return; }
    this.ro = new ResizeObserver(() => this.zone.run(() => this.recalcularEscalas()));
    this.ro.observe(this.host.nativeElement);
    this.recalcularEscalas();
  }

  recalcularEscalas(): void {
    const el = this.host.nativeElement;
    const lienzo = el.querySelector('.centro') as HTMLElement | null;
    if (lienzo) this.escalaLienzo = Math.min(1, Math.max(0.3, (lienzo.clientWidth - 48) / this.paperPx));
    const prev = el.querySelector('.preview-scroll') as HTMLElement | null;
    if (prev) {
      this.escalaPreview = Math.min(1, Math.max(0.3, (prev.clientWidth - 24) / this.paperPx));
      this.altoPreview = Math.max(300, Math.round((prev.clientHeight - 24) / this.escalaPreview));
    }
  }

  // ─── cambios / validación / vista previa ─────────────────────────────────

  /** Tamaño en px: vacío lo quita (vuelve al normal); si no, se guarda como entero. */
  cambiarTamanoPx(b: any, v: any): void {
    if (v === null || v === undefined || v === '') delete b.tamanoPx;
    else b.tamanoPx = Math.round(Number(v));
    this.changed();
  }

  changed(): void {
    this.dirty = true;
    this.validar();
    this.cambios$.next();
  }

  private validar(): void {
    this.errores = this.cat ? validarDiseno(this.def, this.cat, this.modo, this.layout) : [];
  }

  get puedeGuardar(): boolean {
    return !!this.cat && !this.errores.length && !!this.nombre.trim() && !this.guardando;
  }

  private async actualizarPreview(): Promise<void> {
    if (!this.cat) return;
    const seq = ++this.previewSeq;
    this.previewCargando = true;
    try {
      const r = await this.svc.preview({
        tipoDocumento: this.cat.tipo, modo: this.modo, layout: this.layout, definicion: this.def, width: this.width,
      });
      if (seq !== this.previewSeq) return;
      this.previewHtml = this.sanitizer.bypassSecurityTrustHtml(r?.html || '');
      this.previewEjemplo = r?.ejemplo || null;
      this.advertencias = r?.advertencias || [];
      this.previewError = '';
    } catch (e: any) {
      if (seq !== this.previewSeq) return;
      this.previewError = e?.message || 'No se pudo generar la vista previa.';
    } finally {
      if (seq === this.previewSeq) this.previewCargando = false;
    }
  }

  // ─── barra superior ──────────────────────────────────────────────────────

  setModo(m: ModoDiseno): void {
    this.modo = m;
    if (m !== 'IMAGEN' && this.layout === 'LIBRE') {
      this.layout = 'FLUJO';
      this.snackBar.open('El lienzo libre solo funciona en modo imagen: el armado pasó a Lista.', 'Cerrar', { duration: 4000 });
    }
    this.changed();
  }

  setLayout(l: LayoutDiseno): void {
    if (l === 'LIBRE' && this.modo !== 'IMAGEN') return;
    this.layout = l;
    if (l === 'LIBRE') this.asignarPosiciones();
    setTimeout(() => this.recalcularEscalas());
    this.changed();
  }

  setWidth(w: 32 | 48): void {
    this.width = w;
    setTimeout(() => this.recalcularEscalas());
    this.cambios$.next();
  }

  setImpresora(id: number | null): void {
    this.impresoraId = id;
    this.ajustarAnchoSegunImpresora();
    this.changed();
  }

  /** Si la impresora elegida tiene ancho configurado, la vista previa usa ese papel. */
  private ajustarAnchoSegunImpresora(): void {
    const p = this.impresoras.find((x) => x.id === this.impresoraId);
    if (!p?.width) return;
    const cols = p.width < 50 ? p.width : (p.width <= 60 ? 32 : 48);
    this.width = cols <= 40 ? 32 : 48;
    setTimeout(() => this.recalcularEscalas());
  }

  async guardar(): Promise<void> {
    this.validar();
    if (!this.cat || !this.puedeGuardar) return;
    this.guardando = true;
    try {
      const r = await this.svc.save({
        id: this.id,
        tipoDocumento: this.cat.tipo,
        nombre: this.nombre.trim(),
        impresoraId: this.impresoraId,
        modo: this.modo,
        layout: this.layout,
        definicion: this.def,
      });
      this.id = r?.id ?? this.id;
      this.dirty = false;
      this.tabsService.changeCurrentTabName(`Ticket: ${this.nombre.trim()}`);
      this.snackBar.open(
        r?.activo ? 'Diseño guardado' : 'Diseño guardado. Queda inactivo hasta activarlo en la lista.',
        'Cerrar', { duration: 3500 },
      );
    } catch (e: any) {
      this.snackBar.open(e?.message || 'No se pudo guardar el diseño', 'Cerrar', { duration: 6000 });
    } finally {
      this.guardando = false;
    }
  }

  async imprimirPrueba(p: ImpresoraOpcion): Promise<void> {
    if (!this.cat) return;
    this.imprimiendo = true;
    try {
      const r = await this.svc.imprimirPrueba({
        tipoDocumento: this.cat.tipo, modo: this.modo, layout: this.layout, definicion: this.def, printerId: p.id,
      });
      if (r?.ok) this.snackBar.open(`Prueba enviada a ${p.name}`, 'Cerrar', { duration: 3000 });
      else this.snackBar.open(r?.error || 'No se pudo imprimir la prueba', 'Cerrar', { duration: 6000 });
    } catch (e: any) {
      this.snackBar.open(e?.message || 'No se pudo imprimir la prueba', 'Cerrar', { duration: 6000 });
    } finally {
      this.imprimiendo = false;
    }
  }

  async cancelar(): Promise<void> {
    if (this.dirty) {
      const ref = this.dialog.open(ConfirmationDialogComponent, {
        width: '400px',
        data: { title: 'Descartar cambios', message: 'Hay cambios sin guardar. ¿Cerrar el diseñador igual?' },
      });
      if (!(await firstValueFrom(ref.afterClosed()))) return;
    }
    if (this.data?.tabId) this.tabsService.removeTabById(this.data.tabId);
  }

  // ─── catálogo ────────────────────────────────────────────────────────────

  get variables(): VariableCatalogo[] { return this.cat?.variables || []; }
  get listas(): ListaCatalogo[] { return this.cat?.listas || []; }

  camposLista(clave: string): VariableCatalogo[] {
    return this.listas.find((l) => l.clave === clave)?.campos || [];
  }

  etiquetaVariable(clave: string): string {
    return this.variables.find((v) => v.clave === clave)?.etiqueta || clave;
  }

  etiquetaSeccion(clave: string): string {
    return this.cat?.secciones.find((s) => s.clave === clave)?.etiqueta || clave;
  }

  seccionObligatoria(clave: string): boolean {
    return !!this.cat?.secciones.find((s) => s.clave === clave)?.obligatoria;
  }

  /** Una sección obligatoria no se puede borrar si es la única sin condición. */
  bloqueado(b: BloqueTicket): boolean {
    if (b.tipo !== 'seccion' || !this.seccionObligatoria(b.seccion)) return false;
    const usos = this.def.bloques.filter((x) => x.tipo === 'seccion' && x.seccion === b.seccion && !x.condicion).length;
    return usos <= 1 && !b.condicion;
  }

  paletaDeshabilitada(t: TipoBloque): string {
    if (t === 'lista' && !this.listas.length) return 'Este documento no tiene listas';
    if ((t === 'variable' || t === 'totales') && !this.variables.length) return 'Este documento no tiene variables';
    if (t === 'seccion' && !this.cat?.secciones.length) return 'Este documento no tiene secciones de fábrica';
    return '';
  }

  // ─── bloques ─────────────────────────────────────────────────────────────

  icono(b: BloqueTicket): string { return ICONOS[b.tipo] || 'widgets'; }

  resumen(b: BloqueTicket): string {
    const corto = (s: string, n = 48) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
    let r = '';
    switch (b.tipo) {
      case 'texto': r = corto((b.texto || '').replace(/\n/g, ' ⏎ ') || '(vacío)'); break;
      case 'variable': r = `${b.etiqueta ? b.etiqueta + ': ' : ''}{{${b.variable}}}`; break;
      case 'lista': r = `Lista ${this.listas.find((l) => l.clave === b.lista)?.etiqueta || b.lista} · ${b.columnas?.length || 0} columnas`; break;
      case 'totales': r = 'Totales: ' + corto((b.filas || []).map((f) => f.etiqueta).join(', ') || '(sin filas)'); break;
      case 'seccion': r = `Fábrica: ${this.etiquetaSeccion(b.seccion)}`; break;
      case 'separador': r = (b.caracter || '-').repeat(24); break;
      case 'espacio': r = `Espacio de ${b.lineas || 1} línea${(b.lineas || 1) === 1 ? '' : 's'}`; break;
      case 'qr': r = 'QR: ' + corto(b.dato || '(vacío)'); break;
      case 'imagen': r = b.origen === 'logo' ? 'Logo de la empresa' : (b.base64 ? 'Imagen subida' : 'Imagen (sin archivo)'); break;
      case 'corte': r = 'Corte de papel'; break;
      case 'beep': r = 'Pitido'; break;
    }
    if (b.condicion) {
      const op = this.operadores.find((o) => o.v === b.condicion!.op)?.l || b.condicion.op;
      const valor = b.condicion.op === '=' || b.condicion.op === '!=' ? ` «${b.condicion.valor ?? ''}»` : '';
      r += ` · solo si ${this.etiquetaVariable(b.condicion.variable)} ${op}${valor}`;
    }
    return r;
  }

  seleccionar(b: BloqueTicket | null, ev?: Event): void {
    ev?.stopPropagation();
    this.sel = b;
  }

  private crearBloque(tipo: TipoBloque, seccion?: string): BloqueTicket {
    const id = this.nuevoId();
    const v0 = this.variables[0];
    switch (tipo) {
      case 'texto': return { id, tipo, texto: 'Texto', align: 'L' };
      case 'variable': return { id, tipo, variable: v0?.clave || '', etiqueta: v0?.etiqueta || '', formato: v0?.formato, estilo: 'kv' };
      case 'lista': {
        const l = this.listas[0];
        return { id, tipo, lista: l?.clave || '', columnas: this.columnasPorDefecto(l?.clave || ''), encabezado: true };
      }
      case 'totales': {
        const tot = this.variables.find((v) => /total/i.test(v.clave)) || v0;
        return { id, tipo, filas: [{ etiqueta: 'TOTAL', variable: tot?.clave || '', formato: tot?.formato || 'monto', bold: true }] };
      }
      case 'seccion': return { id, tipo, seccion: seccion || this.cat?.secciones[0]?.clave || '' };
      case 'separador': return { id, tipo, caracter: '-' };
      case 'espacio': return { id, tipo, lineas: 1 };
      case 'qr': return { id, tipo, dato: '', tamano: 6 };
      case 'imagen': return { id, tipo, origen: 'logo', ancho: 60 };
      case 'corte': return { id, tipo };
      case 'beep': return { id, tipo };
    }
  }

  agregar(tipo: TipoBloque, seccion?: string): void {
    if (this.paletaDeshabilitada(tipo)) return;
    const b = this.crearBloque(tipo, seccion);
    this.insertarDespuesDeSel(b);
  }

  private insertarDespuesDeSel(b: BloqueTicket): void {
    const idx = this.sel ? this.def.bloques.indexOf(this.sel) : -1;
    const at = idx >= 0 ? idx + 1 : this.def.bloques.length;
    if (this.layout === 'LIBRE' && !SIN_POSICION.includes(b.tipo)) {
      const ref: BloqueTicket | null = idx >= 0 ? this.def.bloques[idx] : null;
      const y = ref?.pos ? ref.pos.y + this.alto(ref) : this.fondoOcupado();
      b.pos = { x: 0, y: snap(y), w: this.paperPx };
      this.crecerLienzo(b);
    }
    this.def.bloques.splice(at, 0, b);
    this.sel = b;
    this.changed();
  }

  duplicar(b: BloqueTicket, ev?: Event): void {
    ev?.stopPropagation();
    const copia: BloqueTicket = JSON.parse(JSON.stringify(b));
    copia.id = this.nuevoId();
    if (copia.pos) { copia.pos.y = snap(copia.pos.y + this.alto(b)); this.crecerLienzo(copia); }
    const idx = this.def.bloques.indexOf(b);
    this.def.bloques.splice(idx + 1, 0, copia);
    this.sel = copia;
    this.changed();
  }

  eliminar(b: BloqueTicket, ev?: Event): void {
    ev?.stopPropagation();
    if (this.bloqueado(b)) return;
    this.def.bloques = this.def.bloques.filter((x) => x !== b);
    if (this.sel === b) this.sel = null;
    this.changed();
  }

  mover(b: BloqueTicket, delta: number): void {
    const i = this.def.bloques.indexOf(b);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= this.def.bloques.length) return;
    moveItemInArray(this.def.bloques, i, j);
    this.changed();
  }

  soltar(ev: CdkDragDrop<BloqueTicket[]>): void {
    if (ev.previousIndex === ev.currentIndex) return;
    moveItemInArray(this.def.bloques, ev.previousIndex, ev.currentIndex);
    this.changed();
  }

  trackBloque(_: number, b: BloqueTicket): string { return b.id; }

  // ─── lienzo libre ────────────────────────────────────────────────────────

  get bloquesLienzo(): BloqueTicket[] { return this.def.bloques.filter((b) => !SIN_POSICION.includes(b.tipo)); }
  get bloquesSinPos(): BloqueTicket[] { return this.def.bloques.filter((b) => SIN_POSICION.includes(b.tipo)); }

  get altoLienzo(): number { return Math.max(200, this.def.altoLibre || 0); }

  pos(b: BloqueTicket): PosicionLibre { return b.pos || { x: 0, y: 0, w: this.paperPx }; }

  /** Alto del bloque en el lienzo: el guardado o una estimación por tipo. */
  alto(b: BloqueTicket): number {
    if (b.pos?.h) return b.pos.h;
    switch (b.tipo) {
      case 'texto': {
        const lineas = Math.max(1, (b.texto || '').split('\n').length);
        return lineas * (b.size === 'tall' || b.size === 'big' ? 48 : 24);
      }
      case 'lista': return 24 * ((b.encabezado ? 1 : 0) + 3);
      case 'totales': return 24 * Math.max(1, b.filas?.length || 0);
      case 'seccion': return 96;
      case 'separador': return 16;
      case 'espacio': return 24 * (b.lineas || 1);
      case 'qr': return 160;
      case 'imagen': return 120;
      default: return 24;
    }
  }

  private fondoOcupado(): number {
    return this.bloquesLienzo.reduce((m, b) => (b.pos ? Math.max(m, b.pos.y + this.alto(b)) : m), 0);
  }

  /** Al pasar a LIBRE: a cada bloque sin posición lo apila debajo del anterior, a lo ancho. */
  private asignarPosiciones(): void {
    let y = 0;
    for (const b of this.def.bloques) {
      if (SIN_POSICION.includes(b.tipo)) continue;
      if (!b.pos) b.pos = { x: 0, y: snap(y), w: this.paperPx };
      y = Math.max(y, b.pos.y + this.alto(b));
    }
    this.def.altoLibre = Math.max(this.def.altoLibre || 0, snap(y + 40), 400);
  }

  private crecerLienzo(b: BloqueTicket): void {
    if (!b.pos) return;
    const fondo = b.pos.y + this.alto(b) + 40;
    if (fondo > (this.def.altoLibre || 0)) this.def.altoLibre = snap(fondo);
  }

  setAltoLienzo(v: number): void {
    this.def.altoLibre = Math.max(200, snap(Number(v) || 0));
    this.changed();
  }

  iniciarArrastre(ev: PointerEvent, b: BloqueTicket, modo: 'mover' | 'ancho'): void {
    if (ev.button !== 0 || !b.pos) return;
    ev.preventDefault();
    ev.stopPropagation();
    this.sel = b;
    this.arrastre = { b, modo, x0: ev.clientX, y0: ev.clientY, pos0: { ...b.pos }, movio: false };
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
  }

  private onPointerMove = (ev: PointerEvent): void => {
    const a = this.arrastre;
    if (!a || !a.b.pos) return;
    const dx = (ev.clientX - a.x0) / this.escalaLienzo;
    const dy = (ev.clientY - a.y0) / this.escalaLienzo;
    const p = a.b.pos;
    if (a.modo === 'mover') {
      p.x = Math.min(Math.max(0, snap(a.pos0.x + dx)), Math.max(0, this.paperPx - p.w));
      p.y = Math.max(0, snap(a.pos0.y + dy));
      this.crecerLienzo(a.b);
    } else {
      p.w = Math.min(Math.max(16, snap(a.pos0.w + dx)), this.paperPx - p.x);
    }
    a.movio = a.movio || p.x !== a.pos0.x || p.y !== a.pos0.y || p.w !== a.pos0.w;
  };

  private onPointerUp = (): void => {
    const movio = !!this.arrastre?.movio;
    this.terminarArrastre();
    if (movio) this.changed();
  };

  private terminarArrastre(): void {
    this.arrastre = undefined;
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
  }

  // ─── propiedades ─────────────────────────────────────────────────────────

  insertarVariable(campo: 'texto' | 'dato', clave: string, input: HTMLTextAreaElement | HTMLInputElement): void {
    const b = this.sel;
    if (!b) return;
    const actual: string = b[campo] || '';
    const ini = input.selectionStart ?? actual.length;
    const fin = input.selectionEnd ?? ini;
    const token = `{{${clave}}}`;
    b[campo] = actual.slice(0, ini) + token + actual.slice(fin);
    this.changed();
    setTimeout(() => {
      input.focus();
      const p = ini + token.length;
      input.setSelectionRange(p, p);
    });
  }

  /** Cambia la variable de un bloque; si la etiqueta era la del catálogo, la sigue. */
  cambiarVariable(obj: { variable: string; etiqueta?: string; formato?: FormatoValor }, clave: string, lista?: VariableCatalogo[]): void {
    const fuente = lista || this.variables;
    const anterior = fuente.find((v) => v.clave === obj.variable);
    const nueva = fuente.find((v) => v.clave === clave);
    if (nueva && (!obj.etiqueta || obj.etiqueta === anterior?.etiqueta)) obj.etiqueta = nueva.etiqueta;
    if (nueva?.formato) obj.formato = nueva.formato;
    obj.variable = clave;
    this.changed();
  }

  cambiarCampoColumna(col: ColumnaLista, clave: string): void {
    const campos = this.camposLista(this.sel?.lista);
    const anterior = campos.find((c) => c.clave === col.campo);
    const nuevo = campos.find((c) => c.clave === clave);
    if (nuevo && (!col.titulo || col.titulo === anterior?.etiqueta)) col.titulo = nuevo.etiqueta;
    if (nuevo?.formato) col.formato = nuevo.formato;
    col.campo = clave;
    this.changed();
  }

  columnasPorDefecto(lista: string): ColumnaLista[] {
    const campos = this.camposLista(lista).slice(0, 3);
    if (!campos.length) return [];
    const resto = 22;
    return campos.map((c, i) => ({
      campo: c.clave,
      titulo: c.etiqueta,
      ancho: i === 0 ? 100 - resto * (campos.length - 1) : resto,
      align: i === 0 ? 'L' : 'R',
      formato: c.formato,
    }));
  }

  cambiarLista(clave: string): void {
    this.sel.lista = clave;
    this.sel.columnas = this.columnasPorDefecto(clave);
    this.sel.sublineas = [];
    this.changed();
  }

  agregarColumna(): void {
    const c = this.camposLista(this.sel.lista)[0];
    this.sel.columnas = [...(this.sel.columnas || []), { campo: c?.clave || '', titulo: c?.etiqueta || '', ancho: 20, align: 'L', formato: c?.formato }];
    this.changed();
  }

  quitarDe(arr: any[], i: number): void {
    arr.splice(i, 1);
    this.changed();
  }

  moverEn(arr: any[], i: number, delta: number): void {
    const j = i + delta;
    if (j < 0 || j >= arr.length) return;
    moveItemInArray(arr, i, j);
    this.changed();
  }

  sumaAnchos(): number {
    return (this.sel?.columnas || []).reduce((s: number, c: ColumnaLista) => s + (Number(c.ancho) || 0), 0);
  }

  agregarSublinea(): void {
    const c = this.camposLista(this.sel.lista)[0];
    this.sel.sublineas = [...(this.sel.sublineas || []), { campo: c?.clave || '', prefijo: '  ' }];
    this.changed();
  }

  agregarFilaTotal(): void {
    const v = this.variables.find((x) => /total/i.test(x.clave)) || this.variables[0];
    this.sel.filas = [...(this.sel.filas || []), { etiqueta: v?.etiqueta || '', variable: v?.clave || '', formato: v?.formato || 'monto', bold: false }];
    this.changed();
  }

  toggleCondicion(on: boolean): void {
    if (!this.sel) return;
    if (on) this.sel.condicion = { variable: this.variables[0]?.clave || '', op: 'novacio' };
    else delete this.sel.condicion;
    this.changed();
  }

  cambiarOp(op: string): void {
    this.sel.condicion.op = op;
    if (op === 'vacio' || op === 'novacio') delete this.sel.condicion.valor;
    this.changed();
  }

  cambiarOrigenImagen(origen: 'logo' | 'base64'): void {
    this.sel.origen = origen;
    if (origen === 'logo') delete this.sel.base64;
    this.changed();
  }

  subirImagen(ev: Event): void {
    const input = ev.target as HTMLInputElement;
    const f = input.files?.[0];
    input.value = '';
    const b = this.sel;
    if (!f || !b) return;
    if (!/^image\/(png|jpeg)$/.test(f.type)) {
      this.snackBar.open('La imagen tiene que ser PNG o JPG.', 'Cerrar', { duration: 4000 });
      return;
    }
    if (f.size > BYTES_MAX_IMAGEN) {
      this.snackBar.open('La imagen pesa más de 300 KB.', 'Cerrar', { duration: 5000 });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      b.origen = 'base64';
      b.base64 = String(reader.result || '');
      this.changed();
    };
    reader.onerror = () => this.snackBar.open('No se pudo leer la imagen.', 'Cerrar', { duration: 4000 });
    reader.readAsDataURL(f);
  }

  setPos(campo: 'x' | 'y' | 'w' | 'h', v: any): void {
    if (!this.sel?.pos) return;
    const n = Number(v);
    if (campo === 'h' && (!v || !n)) delete this.sel.pos.h;
    else this.sel.pos[campo] = Math.max(campo === 'w' ? 16 : 0, snap(n || 0));
    this.crecerLienzo(this.sel);
    this.changed();
  }
}
