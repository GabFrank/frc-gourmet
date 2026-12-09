/**
 * Golden snapshot de los 13 tickets térmicos (diseñador de tickets).
 *
 * Antes de refactorizar los builders de `documentos-tickets.handler.ts` hacia
 * plantillas, este test congela la salida ACTUAL de cada documento, a 48 y a
 * 32 columnas, en tres formas:
 *   - las `TicketLine[]` del spec (JSON),
 *   - el buffer ESC/POS que saldría por la térmica (`armarBufferEscPos`, base64),
 *   - el texto plano del fallback CUPS/LPR (`renderTicketToPlainText`),
 * más los flags `cutAtEnd` / `beepAtEnd` y el resultado del handler.
 *
 * El refactor tiene que dejar todo byte a byte igual. Si un cambio de diseño es
 * intencional, se regraba el fixture con `--grabar` y el diff entra al PR.
 *
 * Cómo captura sin hardware: se reemplazan `printTicketSpec` / `printTicketSpecs`
 * en los exports de `ticket.utils` (el CommonJS compilado los lee en cada
 * llamada) y `ensurePermission` en `auth.utils`. Las fichas guardan su propia
 * referencia a `printTicketSpecs` al cargar el módulo, así que van por
 * `__setFichasPrintImplsForTests`. La cantidad de capturas por documento se
 * verifica: si un monkeypatch dejara de tomar efecto, el test falla.
 *
 * Determinismo: `Date` queda congelado en 2026-11-15T15:30:00-03:00 y la zona
 * horaria fija en America/Asuncion ANTES de cargar cualquier módulo de la app.
 * Los formatos de fecha/número salen del ICU de Node (`es-PY`): un Node con
 * otro ICU podría formatear distinto la hora («p. m.»).
 *
 * Uso:
 *   npm run test:ticket-disenos-dorado            # compara contra el fixture
 *   npm run test:ticket-disenos-dorado -- --grabar  # regraba el fixture
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';

// ── Reloj y zona congelados (antes de requerir la app) ─────────────────────
process.env.TZ = 'America/Asuncion';
const AHORA_ISO = '2026-11-15T15:30:00-03:00';
const AHORA_MS = new Date(AHORA_ISO).getTime();
const RealDate = Date;
class FrozenDate extends RealDate {
  constructor(...args: any[]) {
    if (args.length === 0) super(AHORA_MS);
    else super(...(args as [any]));
  }
  static now(): number { return AHORA_MS; }
  static [Symbol.hasInstance](x: any): boolean { return x instanceof RealDate; }
}
(global as any).Date = FrozenDate;

/* eslint-disable @typescript-eslint/no-require-imports */
const { DataSource } = require('typeorm');
const { getDataSourceOptions } = require('../src/app/database/database.config');
const { invokeHandler } = require('../electron/utils/handler-registry');
const ticketUtils = require('../electron/utils/ticket.utils');
const authUtils = require('../electron/utils/auth.utils');
const docs = require('../electron/handlers/documentos-tickets.handler');
/* eslint-enable @typescript-eslint/no-require-imports */

const FIXTURE = path.resolve(__dirname, 'fixtures/ticket-disenos-dorado.json');
const GRABAR = process.argv.includes('--grabar');
const GRABAR_MUESTRAS = process.argv.includes('--grabar-muestras');
/**
 * `--diseno-base`: antes de imprimir activa, para los 13 tipos, el diseño base
 * del diseñador (las secciones de fábrica en orden). Tiene que dar EXACTAMENTE
 * el mismo fixture: es la prueba de que arrancar del diseño base no cambia nada
 * (PLAN-disenador-tickets §5).
 */
const DISENO_BASE = process.argv.includes('--diseno-base');

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? (typeof extra === 'string' ? `\n${extra}` : JSON.stringify(extra)) : ''); }
}

// ── Captura de trabajos de impresión ───────────────────────────────────────
interface Trabajo { via: 'printTicketSpec' | 'printTicketSpecs' | 'fichas'; printer: any; specs: any[] }
let trabajos: Trabajo[] = [];
const clonar = (x: any) => JSON.parse(JSON.stringify(x));

ticketUtils.printTicketSpec = async (printer: any, spec: any) => {
  trabajos.push({ via: 'printTicketSpec', printer: clonar(printer), specs: [clonar(spec)] });
  return { ok: true };
};
ticketUtils.printTicketSpecs = async (printer: any, specs: any[]) => {
  trabajos.push({ via: 'printTicketSpecs', printer: clonar(printer), specs: clonar(specs) });
  return { ok: true };
};
docs.__setFichasPrintImplsForTests({
  printSpecs: async (printer: any, specs: any[]) => {
    trabajos.push({ via: 'fichas', printer: clonar(printer), specs: clonar(specs) });
    return { ok: true };
  },
});
let usuarioActual: any = null;
let llamadasPermiso = 0;
authUtils.ensurePermission = async () => { llamadasPermiso++; return usuarioActual; };

interface Captura {
  doc: string;
  ancho: number;
  impresora: string;
  via: string;
  resultado: any;
  specs: { printerWidth: number; cutAtEnd: boolean | null; beepAtEnd: boolean | null; lines: any[] }[];
  texto: string;
  escposBase64: string;
  escposSha256: string;
}

async function capturar(
  doc: string,
  esperadas: number,
  fn: () => Promise<any>,
): Promise<Captura[]> {
  trabajos = [];
  const resultado = await fn();
  const propios = trabajos;
  trabajos = [];
  ok(propios.length === esperadas,
    `${doc}: ${esperadas} trabajo(s) de impresión capturado(s)`,
    { capturados: propios.length, resultado });
  const out: Captura[] = [];
  for (const t of propios) {
    // `lpr` usa la interfaz dummy de `buildThermalPrinter`: arma el buffer
    // ESC/POS en memoria sin tocar la red.
    const buf: Buffer | undefined = await ticketUtils.armarBufferEscPos({ ...t.printer, connectionType: 'lpr' }, t.specs);
    const b64 = (buf || Buffer.alloc(0)).toString('base64');
    out.push({
      doc,
      ancho: ticketUtils.printerWidthToChars(t.printer.width),
      impresora: t.printer.name,
      via: t.via,
      resultado: resultado === undefined ? null : clonar(resultado),
      specs: t.specs.map((s: any) => ({
        printerWidth: s.printerWidth,
        cutAtEnd: s.cutAtEnd ?? null,
        beepAtEnd: s.beepAtEnd ?? null,
        lines: s.lines,
      })),
      texto: t.specs.map((s: any) => ticketUtils.renderTicketToPlainText(s)).join('\n'),
      escposBase64: b64,
      escposSha256: crypto.createHash('sha256').update(b64).digest('hex'),
    });
  }
  return out;
}

/** Diff por LCS de dos textos, en formato `-`/`+`/` `, sólo alrededor de los cambios. */
function diffTexto(a: string, b: string, contexto = 2): string {
  const A = a.split('\n'), B = b.split('\n');
  const n = A.length, m = B.length;
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  }
  const ops: { t: ' ' | '-' | '+'; s: string }[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { ops.push({ t: ' ', s: A[i] }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) ops.push({ t: '-', s: A[i++] });
    else ops.push({ t: '+', s: B[j++] });
  }
  while (i < n) ops.push({ t: '-', s: A[i++] });
  while (j < m) ops.push({ t: '+', s: B[j++] });
  const mostrar = ops.map((o, k) => o.t !== ' ' || ops.slice(Math.max(0, k - contexto), k + contexto + 1).some(x => x.t !== ' '));
  const out: string[] = [];
  let salto = false;
  ops.forEach((o, k) => {
    if (mostrar[k]) { out.push(`      ${o.t} |${o.s}|`); salto = false; }
    else if (!salto) { out.push('      ...'); salto = true; }
  });
  return out.join('\n');
}

async function main() {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, DISENO_BASE ? 'test-ticket-disenos-base.db' : 'test-ticket-disenos-dorado.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);

  const base = getDataSourceOptions(tmpDir);
  const ds = new DataSource({ ...(base as any), database: dbFile, synchronize: false, migrationsRun: false, logging: false });
  await ds.initialize();
  await ds.runMigrations({ transaction: 'each' });
  console.log(`[ticket-disenos-dorado] Migraciones OK. Reloj congelado en ${new Date().toISOString()} (${process.env.TZ}).`);

  const E = (p: string) => require(`../src/app/database/entities/${p}`);
  const { Empresa } = E('sistema/empresa.entity');
  const { Usuario } = E('personas/usuario.entity');
  const { Persona } = E('personas/persona.entity');
  const { Cliente } = E('personas/cliente.entity');
  const { Printer } = E('printer.entity');
  const { Sector } = E('ventas/sector.entity');
  const { SectorImpresora } = E('ventas/sector-impresora.entity');
  const { ProductoSector } = E('productos/producto-sector.entity');
  const { Producto } = E('productos/producto.entity');
  const { Adicional } = E('productos/adicional.entity');
  const { Observacion } = E('productos/observacion.entity');
  const { Moneda } = E('financiero/moneda.entity');
  const { MonedaCambio } = E('financiero/moneda-cambio.entity');
  const { MonedaBillete } = E('financiero/moneda-billete.entity');
  const { FormasPago } = E('compras/forma-pago.entity');
  const { Pago } = E('compras/pago.entity');
  const { PagoDetalle } = E('compras/pago-detalle.entity');
  const { Dispositivo } = E('financiero/dispositivo.entity');
  const { Caja } = E('financiero/caja.entity');
  const { Conteo } = E('financiero/conteo.entity');
  const { ConteoDetalle } = E('financiero/conteo-detalle.entity');
  const { GastoCaja } = E('financiero/gasto-caja.entity');
  const { GastoCategoria } = E('financiero/gasto-categoria.entity');
  const { RetiroCaja } = E('financiero/retiro-caja.entity');
  const { RetiroCajaDetalle } = E('financiero/retiro-caja-detalle.entity');
  const { CuentaPorCobrar } = E('financiero/cuenta-por-cobrar.entity');
  const { CuentaPorCobrarCuota } = E('financiero/cuenta-por-cobrar-cuota.entity');
  const { PdvConfig } = E('ventas/pdv-config.entity');
  const { PdvMesa } = E('ventas/pdv-mesa.entity');
  const { Comanda } = E('ventas/comanda.entity');
  const { Venta } = E('ventas/venta.entity');
  const { VentaItem } = E('ventas/venta-item.entity');
  const { VentaItemAdicional } = E('ventas/venta-item-adicional.entity');
  const { VentaItemObservacion } = E('ventas/venta-item-observacion.entity');
  const { Delivery } = E('ventas/delivery.entity');
  const { PrecioDelivery } = E('ventas/precio-delivery.entity');

  const save = (ent: any, data: any) => ds.getRepository(ent).save(ds.getRepository(ent).create(data as any) as any);
  const at = (hhmm: string) => new Date(`2026-11-15T${hhmm}:00-03:00`);

  // ── Seed ─────────────────────────────────────────────────────────────────
  await save(Empresa, {
    id: 1, nombre: 'FRC GOURMET', razonSocial: 'FRC Gourmet S.A.', ruc: '80012345-6',
    direccion: 'Av. Mcal. López 1234, Asunción', telefono: '021 555 123',
    timbradoNumero: '12345678', puntoExpedicion: '001-001',
  });
  ticketUtils.invalidateTicketEmpresaCache();

  const personaCajero: any = await save(Persona, { nombre: 'MARÍA', apellido: 'GÓMEZ', activo: true });
  const cajero: any = await save(Usuario, { nickname: 'maria', password: 'x', activo: true, persona: { id: personaCajero.id } });
  usuarioActual = cajero;

  const p80: any = await save(Printer, {
    name: 'TERMICA 80MM', type: 'EPSON', connectionType: 'network', address: '127.0.0.1', port: 9100,
    width: 48, isDefault: true, rol: 'TICKET_VENTA',
  });
  const p58: any = await save(Printer, {
    name: 'TERMICA 58MM', type: 'EPSON', connectionType: 'network', address: '127.0.0.2', port: 9100,
    width: 32, isDefault: false,
  });
  const impresoras = [p80, p58];

  const gs: any = await save(Moneda, { denominacion: 'GUARANI', simbolo: '₲', principal: true, activo: true, decimales: 0, countryCode: 'PY' });
  const usd: any = await save(Moneda, { denominacion: 'DOLAR', simbolo: 'US$', principal: false, activo: true, decimales: 2, countryCode: 'US' });
  await save(MonedaCambio, {
    monedaOrigen: { id: gs.id }, monedaDestino: { id: usd.id },
    compraOficial: 7400, ventaOficial: 7700, compraLocal: 7500, ventaLocal: 7600, activo: true,
  });
  const bGs100k: any = await save(MonedaBillete, { moneda: { id: gs.id }, valor: 100000, activo: true });
  const bGs50k: any = await save(MonedaBillete, { moneda: { id: gs.id }, valor: 50000, activo: true });
  const bUsd20: any = await save(MonedaBillete, { moneda: { id: usd.id }, valor: 20, activo: true });

  const efectivo: any = await save(FormasPago, { nombre: 'EFECTIVO', activo: true, principal: true, movimentaCaja: true, orden: 1 });
  const tarjeta: any = await save(FormasPago, { nombre: 'TARJETA DEBITO', activo: true, movimentaCaja: false, orden: 2 });

  await save(PdvConfig, {
    cantidad_mesas: 10, activo: true, autoImprimirTicketVenta: false,
    fichasHabilitadas: true, fichasModo: 'POR_UNIDAD', fichasMostrarPrecio: true,
    fichasNombreEvento: 'Fiesta de la Primavera 2026',
  });

  const cocina: any = await save(Sector, { nombre: 'Cocina', activo: true, tipo: 'IMPRESION' });
  // La comanda va a las dos impresoras del sector: un solo disparo, dos anchos.
  await save(SectorImpresora, { sector: { id: cocina.id }, printer: { id: p80.id }, rol: 'COMANDA', activo: true });
  await save(SectorImpresora, { sector: { id: cocina.id }, printer: { id: p58.id }, rol: 'COMANDA', activo: true });

  const mkProd = async (nombre: string, extra: any = {}) => {
    const p: any = await save(Producto, { nombre, tipo: 'RETAIL', activo: true, ...extra });
    await save(ProductoSector, { producto: { id: p.id }, sector: { id: cocina.id }, prioridad: 0, activo: true });
    return p;
  };
  const hamburguesa = await mkProd('HAMBURGUESA COMPLETA DE LA CASA');
  const gaseosa = await mkProd('GASEOSA 500ML');
  const tarta = await mkProd('TARTA DE MANZANA');
  const papas = await mkProd('PAPAS FRITAS GRANDES');
  const cerveza = await mkProd('CERVEZA PILSEN');
  const balde = await mkProd('BALDE 6 CERVEZAS', { fichaModo: 'POR_ITEM' });

  const aQueso: any = await save(Adicional, { nombre: 'EXTRA QUESO', precioBase: 5000, activo: true });
  const aTocino: any = await save(Adicional, { nombre: 'TOCINO', precioBase: 4000, activo: true });
  const oSinCebolla: any = await save(Observacion, { descripcion: 'SIN CEBOLLA', activo: true });
  const oNota: any = await save(Observacion, { descripcion: 'NOTA DEL CLIENTE', activo: true });

  const dispositivo: any = await save(Dispositivo, { nombre: 'Caja Principal', activo: true });
  const conteoAp: any = await save(Conteo, { activo: true, tipo: 'APERTURA', fecha: at('08:00') });
  await save(ConteoDetalle, { conteo: { id: conteoAp.id }, monedaBillete: { id: bGs100k.id }, cantidad: 5, activo: true });
  await save(ConteoDetalle, { conteo: { id: conteoAp.id }, monedaBillete: { id: bUsd20.id }, cantidad: 2, activo: true });
  const conteoCi: any = await save(Conteo, { activo: true, tipo: 'CIERRE', fecha: at('15:00') });
  await save(ConteoDetalle, { conteo: { id: conteoCi.id }, monedaBillete: { id: bGs100k.id }, cantidad: 6, activo: true });
  await save(ConteoDetalle, { conteo: { id: conteoCi.id }, monedaBillete: { id: bGs50k.id }, cantidad: 1, activo: true });
  await save(ConteoDetalle, { conteo: { id: conteoCi.id }, monedaBillete: { id: bUsd20.id }, cantidad: 3, activo: true });
  const caja: any = await save(Caja, {
    estado: 'CERRADO', activo: true, fechaApertura: at('08:00'), fechaCierre: at('15:00'),
    dispositivo: { id: dispositivo.id }, conteoApertura: { id: conteoAp.id }, conteoCierre: { id: conteoCi.id },
    createdBy: { id: cajero.id },
  });

  const personaCli: any = await save(Persona, { nombre: 'JUAN CARLOS PÉREZ', documento: '4567890', activo: true });
  const cliente: any = await save(Cliente, { persona: { id: personaCli.id }, ruc: '4567890-1', saldoActual: 0, activo: true });

  const mkItem = (venta: any, producto: any, o: { pvu: number; cantidad?: number; adic?: number; desc?: number; estado?: string }) =>
    save(VentaItem, {
      venta: { id: venta.id }, producto: { id: producto.id }, cantidad: o.cantidad ?? 1,
      precioCostoUnitario: 0, precioVentaUnitario: o.pvu, precioAdicionales: o.adic ?? 0,
      descuentoUnitario: o.desc ?? 0, estado: o.estado ?? 'ACTIVO',
    });
  const mkAdic = (item: any, adicional: any, cantidad = 1) => save(VentaItemAdicional, {
    ventaItem: { id: item.id }, adicional: { id: adicional.id }, precioCobrado: adicional.precioBase, cantidad, activo: true,
  });
  const mkObs = (item: any, obs: any, libre?: string) => save(VentaItemObservacion, {
    ventaItem: { id: item.id }, observacion: { id: obs.id }, observacionLibre: libre ?? null, activo: true,
  });
  /** Ítems típicos: con extras y observaciones, con descuento, y uno cancelado. */
  const cargarItems = async (venta: any) => {
    const h: any = await mkItem(venta, hamburguesa, { pvu: 45000, adic: 13000 });
    await mkAdic(h, aQueso);
    await mkAdic(h, aTocino, 2);
    await mkObs(h, oSinCebolla);
    await mkObs(h, oNota, 'bien cocida, por favor; cortar al medio');
    await mkItem(venta, gaseosa, { pvu: 12000, cantidad: 2, desc: 2000 });
    await mkItem(venta, tarta, { pvu: 25000, adic: 3000, desc: 5000, estado: 'CANCELADO' });
    await mkItem(venta, papas, { pvu: 18000 });
  };
  const mkPago = async (lineas: { fp: any; moneda: any; valor: number; tipo?: string }[]) => {
    const pago: any = await save(Pago, { estado: 'PAGADO', activo: true, caja: { id: caja.id } });
    for (const l of lineas) {
      await save(PagoDetalle, {
        valor: l.valor, descripcion: 'COBRO DE VENTA', tipo: l.tipo || 'PAGO',
        pago: { id: pago.id }, moneda: { id: l.moneda.id }, formaPago: { id: l.fp.id }, activo: true,
      });
    }
    return pago;
  };

  // Venta en mesa+comanda, abierta, con un cobro parcial en dos monedas:
  // comanda de cocina y pre-cuenta (PAGADO / SALDO / SALDO DOLAR).
  const mesa: any = await save(PdvMesa, { numero: 7, activo: true, reservado: false, estado: 'OCUPADO' });
  const comanda: any = await save(Comanda, { codigo: 'C-12', numero: 12, estado: 'OCUPADO', activo: true });
  const pagoParcial: any = await mkPago([
    { fp: efectivo, moneda: gs, valor: 50000 },
    { fp: efectivo, moneda: usd, valor: 5 },
  ]);
  await ds.getRepository(Pago).update(pagoParcial.id, { estado: 'ABIERTO' });
  const ventaMesa: any = await save(Venta, {
    estado: 'ABIERTA', caja: { id: caja.id }, mesa: { id: mesa.id }, comanda: { id: comanda.id },
    pago: { id: pagoParcial.id },
  });
  await cargarItems(ventaMesa);

  // Venta cobrada (comprobante): cliente, forma de pago, pago en Gs + USD con
  // vuelto y un descuento global.
  const pagoCobrado: any = await mkPago([
    { fp: efectivo, moneda: gs, valor: 70000 },
    { fp: efectivo, moneda: usd, valor: 10 },
    { fp: efectivo, moneda: gs, valor: 9000, tipo: 'VUELTO' },
    { fp: efectivo, moneda: gs, valor: 5000, tipo: 'DESCUENTO' },
  ]);
  const ventaCobrada: any = await save(Venta, {
    estado: 'CONCLUIDA', caja: { id: caja.id }, cliente: { id: cliente.id }, formaPago: { id: efectivo.id },
    pago: { id: pagoCobrado.id }, fechaCierre: at('12:45'), dispositivo: { id: dispositivo.id },
  });
  await cargarItems(ventaCobrada);

  // Otra venta cobrada con tarjeta, para que el cierre tenga dos formas de pago.
  const pagoTarjeta: any = await mkPago([{ fp: tarjeta, moneda: gs, valor: 36000 }]);
  const ventaTarjeta: any = await save(Venta, {
    estado: 'CONCLUIDA', caja: { id: caja.id }, formaPago: { id: tarjeta.id },
    pago: { id: pagoTarjeta.id }, fechaCierre: at('13:10'),
  });
  await mkItem(ventaTarjeta, papas, { pvu: 18000, cantidad: 2 });

  // Delivery con cliente, dirección, zona, envío y un adelanto en dólares.
  const zona: any = await save(PrecioDelivery, { descripcion: 'Zona Centro', valor: 10000, activo: true });
  const delivery: any = await save(Delivery, {
    nombre: 'Ana Benítez', telefono: '0981 123 456', direccion: 'Calle Palma 456 c/ Alberdi, edificio azul, piso 3',
    observacion: 'Tocar timbre 3B', precioDelivery: { id: zona.id }, cliente: { id: cliente.id },
    estado: 'ABIERTO', modo: 'DELIVERY', fechaAbierto: at('13:20'), cobroAnticipado: false,
  });
  const pagoDelivery: any = await mkPago([{ fp: efectivo, moneda: usd, valor: 4 }]);
  await ds.getRepository(Pago).update(pagoDelivery.id, { estado: 'ABIERTO' });
  const ventaDelivery: any = await save(Venta, {
    estado: 'ABIERTA', caja: { id: caja.id }, delivery: { id: delivery.id }, costoDelivery: 10000,
    pago: { id: pagoDelivery.id },
  });
  await cargarItems(ventaDelivery);

  // Venta directa de cantina con fichas ya emitidas (el canal sólo reimprime).
  const pagoFichas: any = await mkPago([{ fp: efectivo, moneda: gs, valor: 105000 }]);
  const ventaFichas: any = await save(Venta, {
    estado: 'CONCLUIDA', caja: { id: caja.id }, pago: { id: pagoFichas.id }, fechaCierre: at('14:05'),
    fichasEmitidasAt: at('14:05'), fichasCantidad: 3, fichasReimpresiones: 0,
  });
  const cerv: any = await mkItem(ventaFichas, cerveza, { pvu: 15000, cantidad: 2 });
  await mkObs(cerv, oNota, 'bien fría');
  await mkItem(ventaFichas, balde, { pvu: 75000 });

  // Gasto y retiro manual del turno (para el cierre).
  const categoria: any = await save(GastoCategoria, { nombre: 'SERVICIOS', activo: true });
  await save(GastoCaja, {
    caja: { id: caja.id }, gastoCategoria: { id: categoria.id }, descripcion: 'Hielo para la barra',
    monto: 15000, moneda: { id: gs.id }, formaPago: { id: efectivo.id }, fecha: at('10:30'), estado: 'ACTIVO',
  });
  const retiro: any = await save(RetiroCaja, {
    caja: { id: caja.id }, estado: 'FLOTANTE', origen: 'MANUAL', fechaRetiro: at('11:00'),
    responsableRetiro: { id: cajero.id }, observacion: 'Retiro parcial',
  });
  await save(RetiroCajaDetalle, { retiroCaja: { id: retiro.id }, moneda: { id: gs.id }, formaPago: { id: efectivo.id }, monto: 200000 });

  // Cuenta por cobrar (pagaré + recibo de cobro de cuota).
  const cpc: any = await save(CuentaPorCobrar, {
    cliente: { id: cliente.id }, tipo: 'CREDITO_VENTA', descripcion: 'CONSUMO', montoTotal: 300000,
    montoCobrado: 0, cantidadCuotas: 3, fechaInicio: '2026-11-15', moneda: { id: gs.id }, estado: 'ACTIVO',
  });
  const cuotas: any[] = [];
  const vencimientos = ['2026-12-15', '2027-01-15', '2027-02-15'];
  for (let i = 0; i < 3; i++) {
    cuotas.push(await save(CuentaPorCobrarCuota, {
      cuentaPorCobrar: { id: cpc.id }, numero: i + 1, fechaVencimiento: vencimientos[i],
      monto: 100000, montoCobrado: i === 0 ? 100000 : 0, estado: i === 0 ? 'COBRADO' : 'PENDIENTE',
    }));
  }

  // Pedido de tótem (PEDIDO_TOTEM, fase 2): turno 12 con factura.
  {
    const { Totem } = E('pedidos-online/totem.entity');
    const { PedidoOnline } = E('pedidos-online/pedido-online.entity');
    const { PedidoOnlineItem } = E('pedidos-online/pedido-online-item.entity');
    const totem: any = await save(Totem, { nombre: 'TÓTEM ENTRADA', token: 'tk-dorado', tokenLlamador: 'tl-dorado', dispositivoId: 1, minutosExpira: 30 });
    const ped: any = await save(PedidoOnline, {
      numero: 'W-000012', tipoPedido: 'TOTEM', estado: 'RECIBIDO', canalOrigen: 'TOTEM', subtotal: 57000, total: 57000,
      totemId: totem.id, turno: 12, fechaTurno: '2026-11-15', consumo: 'LOCAL', nombreCliente: 'T12 · ANA',
      ruc: '80012345-6', razonSocial: 'EMPRESA SA',
    });
    await ds.getRepository(PedidoOnline).update(ped.id, { createdAt: new Date() } as any); // reloj congelado
    await save(PedidoOnlineItem, { pedido: { id: ped.id }, productoId: hamburguesa.id, nombreProducto: 'HAMBURGUESA COMPLETA DE LA CASA', cantidad: 1, precioUnitario: 45000, subtotal: 45000 });
    await save(PedidoOnlineItem, { pedido: { id: ped.id }, productoId: gaseosa.id, nombreProducto: 'GASEOSA 500ML', cantidad: 1, precioUnitario: 12000, subtotal: 12000 });
    require('../electron/handlers/totem.handler').registrarMuestraTotem();
  }

  docs.registerDocumentosTicketsHandlers(ds, () => usuarioActual);

  if (DISENO_BASE) {
    if (GRABAR) throw new Error('--diseno-base no graba: compara contra el fixture de fábrica');
    const { CATALOGO } = require('../electron/utils/ticket-disenos/catalogo');
    const { disenoBase } = require('../src/app/database/entities/sistema/ticket-diseno.model');
    const { TicketDiseno } = require('../src/app/database/entities/sistema/ticket-diseno.entity');
    for (const cat of Object.values(CATALOGO) as any[]) {
      await save(TicketDiseno, {
        tipoDocumento: cat.tipo, nombre: `BASE ${cat.tipo}`, activo: true, modo: 'ESCPOS', layout: 'FLUJO',
        definicion: JSON.stringify(disenoBase(cat)), version: 1,
      });
    }
    require('../electron/utils/ticket-disenos/aplicar').invalidarCacheDisenos();
    console.log('[diseno-base] 13 diseños base activos');
  }

  // ── Disparos ─────────────────────────────────────────────────────────────
  console.log('\n[captura] 13 documentos × 2 anchos');
  const capturas: Captura[] = [];
  const por = async (doc: string, fn: (printerId: number) => Promise<any>) => {
    for (const p of impresoras) capturas.push(...await capturar(doc, 1, () => fn(p.id)));
  };

  // 1. Comanda: un disparo, sale por las dos impresoras del sector.
  capturas.push(...await capturar('01-comanda', 2,
    () => invokeHandler('print-comanda', { ventaId: ventaMesa.id, forceReprint: true })));
  // 2. Ticket de venta (comprobante).
  await por('02-ticket-venta', (printerId) => invokeHandler('print-venta-ticket', { ventaId: ventaCobrada.id, printerId }));
  // 3. Pre-cuenta.
  await por('03-precuenta', (printerId) => invokeHandler('print-precuenta', { ventaId: ventaMesa.id, printerId }));
  // 4. Delivery (el canal IPC vive en delivery.handler; acá, la función que llama).
  await por('04-delivery', (printerId) => docs.printDeliveryTicketInternal(ds, delivery.id, { printerId }));
  // 5. Fichas (reimpresión). El canal no acepta printerId: va a la impresora
  //    del rol TICKET_VENTA, que se mueve de una a otra entre disparos.
  for (const p of impresoras) {
    await ds.getRepository(Printer).update({}, { rol: null });
    await ds.getRepository(Printer).update(p.id, { rol: 'TICKET_VENTA' });
    capturas.push(...await capturar('05-fichas', 1, () => invokeHandler('print-fichas-venta', { ventaId: ventaFichas.id })));
  }
  await ds.getRepository(Printer).update({}, { rol: null });
  await ds.getRepository(Printer).update(p80.id, { rol: 'TICKET_VENTA' });
  // 6. Cierre de caja.
  await por('06-cierre-caja', (printerId) => invokeHandler('print-cierre-caja', { cajaId: caja.id, printerId }));
  // 7. Conteo de caja.
  await por('07-conteo-caja', (printerId) => invokeHandler('print-conteo-caja-ticket', {
    conteoId: conteoCi.id, total: 1250000, diferencia: -15000, cajaNombre: 'Caja Principal', responsable: 'María Gómez', printerId,
  }));
  // 8. Retiro de caja.
  await por('08-retiro-caja', (printerId) => invokeHandler('print-retiro-caja-ticket', {
    retiroId: retiro.id, monto: 200000, responsable: 'María Gómez', printerId,
  }));
  // 9. Vale de funcionario.
  await por('09-vale', (printerId) => invokeHandler('print-vale-ticket', {
    valeId: 31, monto: 150000, funcionario: 'Pedro Ramírez', printerId,
  }));
  // 10. Pagaré CPC.
  await por('10-pagare-cpc', (printerId) => invokeHandler('print-pagare-cpc-ticket', { cpcId: cpc.id, printerId }));
  // 11. Recibo de cobro de cuota.
  await por('11-recibo-cobro-cuota', (printerId) => invokeHandler('print-recibo-cobro-cuota-ticket', {
    cuotaId: cuotas[0].id, montoCobrado: 100000, formaPago: 'EFECTIVO', printerId,
  }));
  // 12. Recibo de pago de cuota (CPP).
  await por('12-recibo-pago-cuota', (printerId) => invokeHandler('print-recibo-pago-cuota-ticket', {
    cuotaId: 77, montoPagado: 450000, formaPago: 'TRANSFERENCIA', printerId,
  }));
  // 13. Acreditación POS.
  await por('13-acreditacion-pos', (printerId) => invokeHandler('print-acreditacion-pos-ticket', {
    acreditacionId: 9, monto: 980000, maquina: 'Bancard POS 01', printerId,
  }));

  ok(llamadasPermiso > 0, 'el bypass de ensurePermission tomó efecto', llamadasPermiso);
  for (const c of capturas) {
    if (c.resultado && c.resultado.ok === false) ok(false, `${c.doc}@${c.ancho}: el handler devolvió ok=false`, c.resultado);
  }

  // Clave estable por documento y ancho.
  const clave = (c: Captura) => `${c.doc}@${c.ancho}`;
  const actual: Record<string, Captura> = {};
  for (const c of capturas) {
    if (actual[clave(c)]) ok(false, `clave duplicada ${clave(c)}`);
    actual[clave(c)] = c;
  }
  const docsCubiertos = new Set(capturas.map(c => c.doc));
  ok(docsCubiertos.size === 13, '13 documentos distintos capturados', [...docsCubiertos]);
  for (const d of docsCubiertos) {
    ok(!!actual[`${d}@48`] && !!actual[`${d}@32`], `${d}: capturado a 48 y a 32 columnas`);
  }
  for (const c of capturas) {
    const desborda = c.texto.split('\n').filter(l => l.length > c.ancho);
    if (desborda.length) console.log(`    (info) ${clave(c)}: ${desborda.length} línea(s) de texto plano pasan de ${c.ancho} col.`);
  }

  // ── Ticket de ejemplo de la vista previa (muestras-ejemplo.json) ─────────
  // Las muestras se arman con estos mismos datos semilla. Si cambia una sección
  // de fábrica o la semilla, esta comparación avisa que hay que regenerarlas.
  if (!DISENO_BASE) {
    const { muestraPara } = require('../electron/handlers/ticket-disenos.handler');
    const { TIPOS_DOCUMENTO_TICKET } = require('../src/app/database/entities/sistema/ticket-diseno.model');
    const { serializarMuestras, RUTA_MUESTRAS } = require('../electron/utils/ticket-disenos/muestras');
    const muestras: Record<string, any> = {};
    for (const tipo of TIPOS_DOCUMENTO_TICKET) {
      for (const w of [32, 48]) {
        let { muestra, ejemplo } = await muestraPara(ds, tipo, w, { soloReal: true });
        if (ejemplo !== 'REAL' && tipo === 'CONTEO_CAJA') {
          // El acta de conteo no sale de la base (la arma la pantalla de conteo): se captura el disparo de arriba.
          const { capturarMuestra } = require('../electron/utils/ticket-disenos/aplicar');
          const imp = impresoras.find((p: any) => ticketUtils.printerWidthToChars(p.width) === w);
          const m = await capturarMuestra(tipo, () => invokeHandler('print-conteo-caja-ticket', {
            conteoId: conteoCi.id, total: 1250000, diferencia: -15000, cajaNombre: 'Caja Principal', responsable: 'María Gómez', printerId: imp.id,
          }));
          if (m) { muestra = m; ejemplo = 'REAL'; }
        }
        ok(ejemplo === 'REAL', `muestra ${tipo}@${w}: armada con el documento semilla`);
        if (ejemplo === 'REAL') muestras[`${tipo}@${w}`] = { ctx: muestra.ctx, secciones: muestra.secciones };
      }
    }
    const json = serializarMuestras(muestras);
    if (GRABAR_MUESTRAS) {
      fs.writeFileSync(RUTA_MUESTRAS, json, 'utf8');
      console.log(`[grabar-muestras] ${Object.keys(muestras).length} muestras → ${path.relative(process.cwd(), RUTA_MUESTRAS)}`);
    } else {
      const guardado = fs.existsSync(RUTA_MUESTRAS) ? fs.readFileSync(RUTA_MUESTRAS, 'utf8') : '';
      ok(guardado === json, 'muestras-ejemplo.ts al día con las secciones de fábrica (si no: --grabar-muestras)');
    }
  }

  await ds.destroy();

  // ── Grabar o comparar ────────────────────────────────────────────────────
  if (GRABAR) {
    fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
    const fixture = {
      descripcion: 'Golden snapshot de los 13 tickets térmicos. Regenerar con: npm run test:ticket-disenos-dorado -- --grabar',
      reloj: AHORA_ISO,
      zona: process.env.TZ,
      capturas: actual,
    };
    fs.writeFileSync(FIXTURE, JSON.stringify(fixture, null, 2) + '\n', 'utf8');
    console.log(`\n[grabar] ${Object.keys(actual).length} capturas → ${path.relative(process.cwd(), FIXTURE)}`);
  } else {
    console.log('\n[comparar] contra el fixture dorado');
    if (!fs.existsSync(FIXTURE)) {
      ok(false, `no existe el fixture ${FIXTURE}: correr con --grabar`);
    } else {
      const dorado = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')).capturas as Record<string, Captura>;
      const claves = [...new Set([...Object.keys(dorado), ...Object.keys(actual)])].sort();
      const distintos: string[] = [];
      for (const k of claves) {
        const a = dorado[k], b = actual[k];
        if (!a) { ok(false, `${k}: captura nueva, no está en el fixture`); distintos.push(k); continue; }
        if (!b) { ok(false, `${k}: falta (estaba en el fixture)`); distintos.push(k); continue; }
        const igualLineas = JSON.stringify(a.specs) === JSON.stringify(b.specs);
        const igualBytes = a.escposBase64 === b.escposBase64;
        const igualTexto = a.texto === b.texto;
        const igualMeta = a.impresora === b.impresora && a.via === b.via
          && JSON.stringify(a.resultado) === JSON.stringify(b.resultado);
        if (igualLineas && igualBytes && igualTexto && igualMeta) {
          ok(true, `${k}: idéntico (${Buffer.from(b.escposBase64, 'base64').length} bytes ESC/POS)`);
          continue;
        }
        distintos.push(k);
        const que = [
          !igualLineas && 'lines/flags', !igualBytes && 'ESC/POS', !igualTexto && 'texto plano', !igualMeta && 'impresora/vía/resultado',
        ].filter(Boolean).join(', ');
        const detalle = igualTexto
          ? `      (texto plano igual; difiere: ${que})`
          : diffTexto(a.texto, b.texto);
        ok(false, `${k}: DIFIERE en ${que}`, detalle);
      }
      if (distintos.length) console.error(`\n  Documentos que difieren: ${distintos.join(', ')}`);
    }
  }

  if (DISENO_BASE) {
    const est = require('../electron/utils/ticket-disenos/aplicar').estadisticasAplicar;
    // Cada captura salió del diseño (no de fábrica por error): si el motor cayera
    // a fábrica en silencio, la comparación pasaría igual y no probaría nada.
    ok(est.fallbacks === 0, 'diseño base: ningún diseño cayó a fábrica', est);
    ok(est.disenosAplicados >= capturas.length, `diseño base: se aplicó en las ${capturas.length} capturas`, est);
  }

  console.log(`\n[ticket-disenos-dorado] ${capturas.length} capturas · ${passed} OK, ${failed} FALLARON`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
