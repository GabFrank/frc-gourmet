import { ipcMain } from 'electron';
import { DataSource, In, LessThan } from 'typeorm';
import { randomBytes } from 'crypto';
import * as QRCode from 'qrcode';
import { Totem } from '../../src/app/database/entities/pedidos-online/totem.entity';
import { PedidoOnline } from '../../src/app/database/entities/pedidos-online/pedido-online.entity';
import { TiendaOnlineConfig } from '../../src/app/database/entities/pedidos-online/tienda-online-config.entity';
import {
  TipoPedidoOnline,
  EstadoPedidoOnline,
  ConsumoTotem,
} from '../../src/app/database/entities/pedidos-online/pedido-online.enums';
import { Caja, CajaEstado } from '../../src/app/database/entities/financiero/caja.entity';
import { Dispositivo } from '../../src/app/database/entities/financiero/dispositivo.entity';
import { Printer } from '../../src/app/database/entities/printer.entity';
import { Usuario } from '../../src/app/database/entities/personas/usuario.entity';
import { ensurePermission } from '../utils/auth.utils';
import { setEntityUserTracking } from '../utils/entity.utils';
import { registerPublicOperation } from '../server/public-routes';
import { getTiendaConfig, estaAbierta } from './pedidos-online-config.handler';
import { ipEnRangosLan, normalizeIp } from '../utils/ip-lan.util';
import { printTicketSpec, printerWidthToChars, TicketLine } from '../utils/ticket.utils';
import { MarcasSecciones } from '../utils/ticket-disenos/secciones';
import { aplicarDiseno } from '../utils/ticket-disenos/aplicar';
import { contextoBase } from '../utils/ticket-disenos/contexto';
import type { ContextoTicket, SeccionesTicket } from '../utils/ticket-disenos/render-escpos';
import { registrarGeneradorMuestra } from './ticket-disenos.handler';
import { controlaAgotado, stockDisponiblePorProducto } from '../utils/stock-disponible.utils';
import { Producto } from '../../src/app/database/entities/productos/producto.entity';

/**
 * Tótem de autoatención (canal TOTEM). Ver docs/planes/PLAN-totem-autoatencion.md.
 *
 * - Admin (PEDIDOS_ONLINE_CONFIGURAR): alta/edición de tótems, rotar tokens.
 * - Público: `totem.get` (contexto + disponibilidad) y `totem.llamador`
 *   (turnos en preparación / listos, sin nombres ni montos).
 * - `pedido.crear` con tipo TOTEM usa `prepararPedidoTotem` + `asignarTurno`.
 */

const PERM = 'PEDIDOS_ONLINE_CONFIGURAR';
/** Anti-abuso: un pedido cada N segundos por tótem. */
export const TOTEM_SEGUNDOS_ENTRE_PEDIDOS = 20;
/** Anti-abuso por IP: máximo de pedidos por minuto. */
export const TOTEM_MAX_PEDIDOS_IP_MIN = 6;
const IDEMPOTENCIA_MIN = 5;

const generarToken = () => randomBytes(24).toString('base64url');

/** AAAA-MM-DD en hora local del servidor (America/Asuncion en el local). */
export function fechaLocal(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * IP del tótem. El tótem tiene que hablar con el servidor por la red del local:
 * lo que entra por el túnel (cloudflared en el mismo servidor) llega desde
 * loopback, así que loopback NO cuenta como red local para el tótem.
 */
export function ipValidaParaTotem(rawIp: string, rangosCsv?: string | null): boolean {
  const ip = normalizeIp(String(rawIp || ''));
  if (!ip) return false;
  if (ip === '::1' || ip.startsWith('127.')) return false;
  return ipEnRangosLan(ip, rangosCsv);
}

/** Valida un RUC paraguayo: «12345678-9» (con DV) o solo dígitos (CI). */
export function rucValido(ruc: string): boolean {
  return /^\d{3,10}(-\d)?$/.test(String(ruc || '').trim());
}

/** Estado del tótem para el storefront: si puede tomar pedidos y por qué no. */
export async function disponibilidadTotem(
  dataSource: DataSource,
  totem: Totem | null,
  cfg?: TiendaOnlineConfig,
): Promise<{ disponible: boolean; motivo: string | null; caja: Caja | null }> {
  const c = cfg || await getTiendaConfig(dataSource);
  if (!totem || !totem.activo) return { disponible: false, motivo: 'totem_inactivo', caja: null };
  if (!c.permiteTotem) return { disponible: false, motivo: 'totem_no_disponible', caja: null };
  if (!estaAbierta(c)) return { disponible: false, motivo: 'tienda_cerrada', caja: null };
  const caja = await cajaAbiertaDelTotem(dataSource, totem);
  if (!caja) return { disponible: false, motivo: 'totem_sin_caja', caja: null };
  return { disponible: true, motivo: null, caja };
}

/** La caja ABIERTA del puesto del tótem (la más reciente), o null. */
export async function cajaAbiertaDelTotem(dataSource: DataSource, totem: Totem): Promise<Caja | null> {
  return dataSource.getRepository(Caja).findOne({
    where: { dispositivo: { id: totem.dispositivoId }, estado: CajaEstado.ABIERTO } as any,
    select: { id: true, estado: true, fechaApertura: true } as any,
    order: { fechaApertura: 'DESC' },
  });
}

/** Rate-limit por IP en memoria (se reinicia con el servidor: alcanza para el local). */
const pedidosPorIp = new Map<string, number[]>();
function excedeLimiteIp(ip: string, ahora = Date.now()): boolean {
  const ventana = (pedidosPorIp.get(ip) || []).filter((t) => ahora - t < 60_000);
  if (ventana.length >= TOTEM_MAX_PEDIDOS_IP_MIN) {
    pedidosPorIp.set(ip, ventana);
    return true;
  }
  ventana.push(ahora);
  pedidosPorIp.set(ip, ventana);
  return false;
}
/** Solo para pruebas. */
export function _resetLimiteIpTotem(): void { pedidosPorIp.clear(); }

export interface PedidoTotemPreparado {
  totem: Totem;
  nombre: string;
  consumo: ConsumoTotem;
  ruc: string | null;
  razonSocial: string | null;
  clave: string | null;
  fechaTurno: string;
  cajaId: number;
  existente?: PedidoOnline;
}

/**
 * #343 (tanda 2): respuesta al reintento del tótem con la clave de un pedido ya creado. Si
 * ese pedido se canceló o se rechazó (por ejemplo, venció sin pagarse), no es un éxito: el
 * tótem tiene que mostrar el error y empezar de nuevo con otra clave, igual que la tienda.
 */
export function respuestaReintentoTotem(ex: PedidoOnline): Record<string, any> {
  if (ex.estado === EstadoPedidoOnline.CANCELADO || ex.estado === EstadoPedidoOnline.RECHAZADO) {
    return { success: false, error: 'pedido_cancelado', numero: ex.numero, estado: ex.estado };
  }
  return { success: true, numero: ex.numero, pedidoId: ex.id, turno: ex.turno, estado: ex.estado, total: Number(ex.total), repetido: true };
}

/**
 * Validaciones del canal TOTEM antes de armar el pedido. Devuelve el contexto o
 * `{ error }` con el código que el storefront traduce a un mensaje claro.
 */
export async function prepararPedidoTotem(
  dataSource: DataSource,
  event: any,
  data: any,
  cfg: TiendaOnlineConfig,
): Promise<PedidoTotemPreparado | { error: string; [k: string]: any }> {
  const token = String(data?.totemToken || '').trim();
  if (!token) return { error: 'falta_totem_token' };
  const totem = await dataSource.getRepository(Totem).findOne({ where: { token } });
  if (!totem) return { error: 'totem_invalido' };

  const clientIp = String(event?._clientIp || '');
  if (!ipValidaParaTotem(clientIp, cfg.rangoLanMesa)) return { error: 'fuera_de_red_local' };

  // Idempotencia: el mismo envío repetido (doble toque, reintento por red)
  // devuelve el pedido ya creado en vez de crear otro.
  const clave = data?.claveIdempotencia ? String(data.claveIdempotencia).trim().slice(0, 64) : null;
  if (clave) {
    const existente = await dataSource.getRepository(PedidoOnline).findOne({ where: { claveIdempotencia: clave } });
    if (existente) {
      if (existente.totemId === totem.id
        && Date.now() - new Date(existente.createdAt).getTime() < IDEMPOTENCIA_MIN * 60_000) {
        return { totem, existente } as any;
      }
      return { error: 'clave_repetida' };
    }
  }

  const disp = await disponibilidadTotem(dataSource, totem, cfg);
  if (!disp.disponible) return { error: disp.motivo || 'totem_no_disponible' };

  const nombre = String(data?.nombreCliente || '').trim().slice(0, 60);
  if (!nombre) return { error: 'falta_nombre' };

  const consumo = String(data?.consumo || '').toUpperCase() as ConsumoTotem;
  if (consumo !== ConsumoTotem.LOCAL && consumo !== ConsumoTotem.LLEVAR) return { error: 'falta_consumo' };
  if (consumo === ConsumoTotem.LOCAL && !totem.consumoLocal) return { error: 'consumo_no_permitido' };
  if (consumo === ConsumoTotem.LLEVAR && !totem.paraLlevar) return { error: 'consumo_no_permitido' };

  let ruc: string | null = data?.ruc ? String(data.ruc).trim() : null;
  let razonSocial: string | null = data?.razonSocial ? String(data.razonSocial).trim().toUpperCase().slice(0, 150) : null;
  if (ruc) {
    if (!rucValido(ruc)) return { error: 'ruc_invalido' };
    if (!razonSocial) return { error: 'falta_razon_social' };
  } else {
    ruc = null;
    razonSocial = null;
  }

  // Anti-abuso por tótem y por IP.
  const ultimo = await dataSource.getRepository(PedidoOnline).findOne({
    where: { totemId: totem.id },
    order: { createdAt: 'DESC' },
    select: { id: true, createdAt: true } as any,
  });
  if (ultimo && Date.now() - new Date(ultimo.createdAt).getTime() < TOTEM_SEGUNDOS_ENTRE_PEDIDOS * 1000) {
    return { error: 'totem_ocupado' };
  }
  if (excedeLimiteIp(normalizeIp(clientIp))) return { error: 'totem_ocupado' };

  return {
    totem,
    nombre: nombre.toUpperCase(),
    consumo,
    ruc,
    razonSocial,
    clave,
    fechaTurno: fechaLocal(new Date(disp.caja!.fechaApertura)),
    cajaId: disp.caja!.id,
  };
}

/**
 * Próximo turno del tótem en su día de negocio (1..999, vuelve a 1 saltando los
 * que siguen abiertos). El índice único (totem_id, fecha_turno, turno) frena la
 * carrera: el llamador reintenta con el siguiente.
 */
export async function siguienteTurno(dataSource: DataSource, totemId: number, fechaTurno: string): Promise<number> {
  const repo = dataSource.getRepository(PedidoOnline);
  const usados = await repo.find({
    where: { totemId, fechaTurno },
    select: { turno: true, estado: true } as any,
    order: { createdAt: 'DESC' },
  });
  if (!usados.length) return 1;
  const ocupados = new Set(usados.map((p) => Number(p.turno)));
  let t = (Number(usados[0].turno) || 0) + 1;
  for (let i = 0; i < 999; i++) {
    if (t > 999) t = 1;
    if (!ocupados.has(t)) return t;
    t++;
  }
  throw new Error('totem_sin_turnos');
}

/**
 * Líneas de fábrica del ticket del tótem, con sus secciones y el contexto del
 * diseñador (`PEDIDO_TOTEM`). Sin diseño activo se imprime exactamente esto.
 */
export async function armarTicketTotem(
  dataSource: DataSource,
  pedido: PedidoOnline,
  totem: Totem,
  width: number,
): Promise<{ lines: TicketLine[]; secciones: SeccionesTicket; ctx: ContextoTicket }> {
  const fmt = (n: number) => Math.round(Number(n) || 0).toLocaleString('es-PY');
  const nombre = (pedido.nombreCliente || '').replace(/^T\d+ · /, '');
  const consumoTxt = pedido.consumo === ConsumoTotem.LLEVAR ? 'PARA LLEVAR' : 'COMER ACA';
  const minutos = Number(totem.minutosExpira) || 30;
  const marcas = new MarcasSecciones();
  const lines: TicketLine[] = [];
  marcas.marcar('turno', lines);
  lines.push(
    { type: 'text', text: 'TU TURNO', align: 'C', bold: true },
    { type: 'text', text: String(pedido.turno ?? ''), align: 'C', bold: true, size: 'big' },
    { type: 'text', text: nombre, align: 'C' },
    { type: 'text', text: consumoTxt, align: 'C', bold: true },
    { type: 'separator' },
  );
  marcas.marcar('items', lines);
  for (const it of pedido.items || []) {
    lines.push({ type: 'kv', key: `${Number(it.cantidad)} x ${it.nombreProducto}`, value: fmt(Number(it.subtotal)) });
  }
  marcas.marcar('total', lines);
  lines.push({ type: 'separator' });
  lines.push({ type: 'kv', key: 'TOTAL', value: fmt(Number(pedido.total)), bold: true });
  if (pedido.ruc) lines.push({ type: 'text', text: `FACTURA: ${pedido.ruc} ${pedido.razonSocial || ''}` });
  marcas.marcar('pie', lines);
  lines.push({ type: 'blank' });
  lines.push({ type: 'text', text: 'PAGA EN CAJA CON ESTE NUMERO', align: 'C', bold: true });
  lines.push({ type: 'text', text: `VALIDO POR ${minutos} MINUTOS`, align: 'C' });
  lines.push({ type: 'text', text: new Date(pedido.createdAt).toLocaleString('es-PY'), align: 'C' });
  void width;
  const ctx = await contextoBase(dataSource, {
    totem: {
      turno: pedido.turno ?? '',
      nombre,
      consumo: consumoTxt,
      total: Number(pedido.total) || 0,
      ruc: pedido.ruc || '',
      razonSocial: pedido.razonSocial || '',
      validezMinutos: minutos,
      fecha: new Date(pedido.createdAt),
      puesto: totem.nombre,
    },
  }, {
    items: (pedido.items || []).map((it: any) => ({
      cantidad: Number(it.cantidad), nombre: it.nombreProducto, total: Number(it.subtotal),
    })),
  });
  return { lines, secciones: marcas.cortar(lines), ctx };
}

/**
 * Ticket del cliente: turno grande + qué hacer. Pasa por el diseñador de
 * tickets (`PEDIDO_TOTEM`). Best-effort: nunca rompe el pedido.
 */
export async function imprimirTicketTotem(dataSource: DataSource, pedidoId: number): Promise<{ ok: boolean; error?: string }> {
  try {
    const pedido = await dataSource.getRepository(PedidoOnline).findOne({ where: { id: pedidoId }, relations: ['items'] });
    if (!pedido?.totemId) return { ok: false, error: 'no_es_totem' };
    const totem = await dataSource.getRepository(Totem).findOne({ where: { id: pedido.totemId } });
    if (!totem?.printerId) return { ok: false, error: 'totem_sin_impresora' };
    const printer = await dataSource.getRepository(Printer).findOne({ where: { id: totem.printerId } });
    if (!printer) return { ok: false, error: 'impresora_no_encontrada' };
    const width = printerWidthToChars((printer as any).width);
    const t = await armarTicketTotem(dataSource, pedido, totem, width);
    const finales = await aplicarDiseno(dataSource, 'PEDIDO_TOTEM', printer, width, t.ctx, t.secciones, t.lines);
    return await printTicketSpec(printer, { printerWidth: width, lines: finales, cutAtEnd: true });
  } catch (e) {
    console.warn('[totem] imprimir ticket falló:', (e as any)?.message || e);
    return { ok: false, error: (e as any)?.message || 'error' };
  }
}

/** Vista previa del diseñador: el último pedido de tótem (sin imprimir nada). */
export function registrarMuestraTotem(): void {
  registrarGeneradorMuestra('PEDIDO_TOTEM', async (ds, width) => {
  const pedido = await ds.getRepository(PedidoOnline).findOne({
    where: { tipoPedido: TipoPedidoOnline.TOTEM }, relations: ['items'], order: { id: 'DESC' },
  });
  if (!pedido?.totemId) return null;
  const totem = await ds.getRepository(Totem).findOne({ where: { id: pedido.totemId } });
  if (!totem) return null;
  const t = await armarTicketTotem(ds, pedido, totem, width);
  return { ctx: t.ctx, secciones: t.secciones, lines: t.lines };
  });
}

/** Cancela los pedidos TOTEM sin cobrar (sin venta) que pasaron `minutosExpira`. */
export async function expirarPedidosTotem(dataSource: DataSource, ahora = new Date()): Promise<number> {
  const totems = await dataSource.getRepository(Totem).find();
  let cancelados = 0;
  for (const t of totems) {
    const limite = new Date(ahora.getTime() - (Number(t.minutosExpira) || 30) * 60_000);
    const vencidos = await dataSource.getRepository(PedidoOnline).find({
      where: {
        totemId: t.id,
        estado: In([EstadoPedidoOnline.RECIBIDO, EstadoPedidoOnline.ACEPTADO]),
        createdAt: LessThan(limite),
      },
    });
    for (const p of vencidos) {
      if (p.ventaId) continue; // ya está en una venta: lo resuelve la caja
      p.estado = EstadoPedidoOnline.CANCELADO;
      p.motivoRechazo = 'TÓTEM: NO SE COBRÓ A TIEMPO';
      await dataSource.getRepository(PedidoOnline).save(p);
      cancelados++;
    }
  }
  return cancelados;
}

let expiryTimer: NodeJS.Timeout | null = null;
export function startTotemExpiryWorker(dataSource: DataSource): void {
  if (expiryTimer) return;
  expiryTimer = setInterval(() => {
    expirarPedidosTotem(dataSource).catch((e) => console.warn('[totem] expirar falló:', e?.message || e));
  }, 60_000);
}
export function stopTotemExpiryWorker(): void {
  if (expiryTimer) clearInterval(expiryTimer);
  expiryTimer = null;
}

function mapTotemAdmin(t: Totem, baseUrl?: string) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  return {
    id: t.id,
    nombre: t.nombre,
    activo: t.activo,
    dispositivoId: t.dispositivoId,
    printerId: t.printerId ?? null,
    consumoLocal: t.consumoLocal,
    paraLlevar: t.paraLlevar,
    cocinaSinCobrar: t.cocinaSinCobrar,
    minutosExpira: t.minutosExpira,
    idiomas: idiomasDe(t),
    urlTotem: `${base}/tienda?totem=${encodeURIComponent(t.token)}`,
    urlLlamador: `${base}/tienda/llamador?llamador=${encodeURIComponent(t.tokenLlamador)}`,
  };
}

export const IDIOMAS_TOTEM = ['es', 'pt', 'en'];
/** Idiomas del tótem, siempre con español primero. */
export function idiomasDe(t: Totem): string[] {
  const l = String(t.idiomas || 'es').split(',').map((x) => x.trim()).filter((x) => IDIOMAS_TOTEM.includes(x));
  return Array.from(new Set(['es', ...l]));
}

/**
 * Sugeridos del tótem: los productos de la config que hoy estén disponibles
 * (mismo filtro del catálogo: activo, vendible, online, no pausado y, con
 * `ocultarSinStock`, con stock). Máximo 6, en el orden configurado.
 */
export async function sugeridosTotem(dataSource: DataSource, cfg: TiendaOnlineConfig): Promise<number[]> {
  let ids: number[] = [];
  try { ids = JSON.parse(cfg.totemSugeridos || '[]'); } catch { ids = []; }
  ids = (Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 6);
  if (!ids.length) return [];
  const prods = await dataSource.getRepository(Producto).find({
    where: { id: In(ids), activo: true, esVendible: true, disponibleOnline: true, pausadoOnline: false } as any,
    select: { id: true, tipo: true, controlaStock: true } as any,
  });
  let validos = prods;
  if (cfg.ocultarSinStock) {
    const stock = await stockDisponiblePorProducto(dataSource, prods.filter(controlaAgotado).map((p) => p.id));
    validos = prods.filter((p) => !stock.has(p.id) || (stock.get(p.id) as number) > 0);
  }
  const ok = new Set(validos.map((p) => p.id));
  return ids.filter((id) => ok.has(id));
}

/** Pedidos TOTEM sin cobrar (RECIBIDO) del día, por turno, con minutos de espera. */
export async function pedidosTotemPorCobrar(dataSource: DataSource, ahora = new Date()): Promise<any[]> {
  const desde = new Date(ahora.getTime() - 12 * 3600_000);
  const rows = await dataSource.getRepository(PedidoOnline).find({
    where: { tipoPedido: TipoPedidoOnline.TOTEM, estado: EstadoPedidoOnline.RECIBIDO } as any,
    order: { turno: 'ASC' },
  });
  return rows
    .filter((p) => new Date(p.createdAt) >= desde)
    .map((p) => {
      const minutos = Math.floor((ahora.getTime() - new Date(p.createdAt).getTime()) / 60_000);
      return {
        id: p.id, numero: p.numero, turno: p.turno, totemId: p.totemId, nombreCliente: p.nombreCliente,
        consumo: p.consumo, total: Number(p.total), ruc: p.ruc ?? null, createdAt: p.createdAt,
        minutos, demorado: minutos >= 10,
      };
    });
}

export function registerTotemHandlers(dataSource: DataSource, getCurrentUser: () => Usuario | null): void {
  const repo = () => dataSource.getRepository(Totem);
  registrarMuestraTotem();

  ipcMain.handle('get-totem-por-cobrar', async () => {
    await ensurePermission(dataSource, getCurrentUser, 'PEDIDOS_ONLINE_GESTIONAR');
    return pedidosTotemPorCobrar(dataSource);
  });

  // ── Admin ──
  ipcMain.handle('get-totems', async (_e: any, opts?: any) => {
    await ensurePermission(dataSource, getCurrentUser, PERM);
    const totems = await repo().find({ order: { id: 'ASC' } });
    const out: any[] = [];
    for (const t of totems) {
      const m: any = mapTotemAdmin(t, opts?.baseUrl);
      if (/^https?:\/\//i.test(String(opts?.baseUrl || ''))) {
        try { m.qrTotem = await QRCode.toDataURL(m.urlTotem, { margin: 1, width: 240 }); } catch { /* noop */ }
      }
      out.push(m);
    }
    return out;
  });

  ipcMain.handle('guardar-totem', async (_e: any, data: any) => {
    await ensurePermission(dataSource, getCurrentUser, PERM);
    const nombre = String(data?.nombre || '').trim().toUpperCase().slice(0, 80);
    if (!nombre) return { success: false, error: 'falta_nombre' };
    const dispositivoId = Number(data?.dispositivoId) || 0;
    if (!dispositivoId) return { success: false, error: 'falta_caja' };
    const dispositivo = await dataSource.getRepository(Dispositivo).findOne({ where: { id: dispositivoId }, select: { id: true } as any });
    if (!dispositivo) return { success: false, error: 'caja_no_encontrada' };
    let t: Totem | null = data?.id ? await repo().findOne({ where: { id: Number(data.id) } }) : null;
    const nuevo = !t;
    if (!t) {
      t = repo().create({ token: generarToken(), tokenLlamador: generarToken() });
    }
    t.nombre = nombre;
    t.dispositivoId = dispositivoId;
    t.printerId = data?.printerId ? Number(data.printerId) : null;
    t.activo = data?.activo !== undefined ? !!data.activo : (t.activo ?? true);
    t.consumoLocal = data?.consumoLocal !== undefined ? !!data.consumoLocal : (t.consumoLocal ?? true);
    t.paraLlevar = data?.paraLlevar !== undefined ? !!data.paraLlevar : (t.paraLlevar ?? true);
    if (!t.consumoLocal && !t.paraLlevar) return { success: false, error: 'falta_consumo' };
    t.cocinaSinCobrar = data?.cocinaSinCobrar !== undefined ? !!data.cocinaSinCobrar : (t.cocinaSinCobrar ?? false);
    if (data?.idiomas !== undefined) {
      const lista = (Array.isArray(data.idiomas) ? data.idiomas : String(data.idiomas).split(','))
        .map((x: any) => String(x).trim().toLowerCase()).filter((x: string) => IDIOMAS_TOTEM.includes(x));
      t.idiomas = Array.from(new Set(['es', ...lista])).join(',');
    }
    const min = Number(data?.minutosExpira);
    t.minutosExpira = Number.isFinite(min) && min >= 5 && min <= 240 ? Math.round(min) : (t.minutosExpira || 30);
    await setEntityUserTracking(dataSource, t, getCurrentUser()?.id, !nuevo);
    const saved = await repo().save(t);
    return { success: true, totem: mapTotemAdmin(saved, data?.baseUrl) };
  });

  ipcMain.handle('rotar-token-totem', async (_e: any, id: number, opts?: any) => {
    await ensurePermission(dataSource, getCurrentUser, PERM);
    const t = await repo().findOne({ where: { id: Number(id) } });
    if (!t) return { success: false, error: 'totem_no_encontrado' };
    if (opts?.cual === 'LLAMADOR') t.tokenLlamador = generarToken();
    else t.token = generarToken();
    await setEntityUserTracking(dataSource, t, getCurrentUser()?.id, true);
    const saved = await repo().save(t);
    return { success: true, totem: mapTotemAdmin(saved, opts?.baseUrl) };
  });

  ipcMain.handle('reimprimir-ticket-totem', async (_e: any, pedidoId: number) => {
    await ensurePermission(dataSource, getCurrentUser, 'PEDIDOS_ONLINE_GESTIONAR');
    return imprimirTicketTotem(dataSource, Number(pedidoId));
  });

  // ── Público ──
  ipcMain.handle('get-totem-online-por-token', async (_e: any, token: string) => {
    const t = String(token || '').trim();
    if (!t) return { success: false, error: 'falta_totem_token' };
    const totem = await repo().findOne({ where: { token: t } });
    if (!totem) return { success: false, error: 'totem_invalido' };
    const cfg = await getTiendaConfig(dataSource);
    const disp = await disponibilidadTotem(dataSource, totem, cfg);
    return {
      success: true,
      nombre: totem.nombre,
      consumoLocal: totem.consumoLocal,
      paraLlevar: totem.paraLlevar,
      disponible: disp.disponible,
      motivo: disp.motivo,
      nombreComercio: cfg.nombreComercio || null,
      minutosExpira: Number(totem.minutosExpira) || 30,
      idiomas: idiomasDe(totem),
      // Ids de producto para «¿Le sumás algo?»; el storefront los toma del catálogo.
      sugeridos: disp.disponible ? await sugeridosTotem(dataSource, cfg) : [],
    };
  });

  ipcMain.handle('get-totem-llamador', async (_e: any, token: string) => {
    const t = String(token || '').trim();
    if (!t) return { success: false, error: 'falta_token' };
    const totem = await repo().findOne({ where: { tokenLlamador: t } });
    if (!totem || !totem.activo) return { success: false, error: 'llamador_invalido' };
    const desde = new Date(Date.now() - 12 * 3600_000);
    const pedidos = await dataSource.getRepository(PedidoOnline).find({
      where: {
        totemId: totem.id,
        tipoPedido: TipoPedidoOnline.TOTEM,
        estado: In([EstadoPedidoOnline.ACEPTADO, EstadoPedidoOnline.EN_PREPARACION, EstadoPedidoOnline.LISTO]),
        createdAt: LessThan(new Date(Date.now() + 60_000)),
      },
      select: { turno: true, estado: true, createdAt: true, ventaId: true } as any,
      order: { createdAt: 'ASC' },
    });
    const vigentes = pedidos.filter((p) => new Date(p.createdAt) >= desde && p.ventaId);
    return {
      success: true,
      enPreparacion: vigentes.filter((p) => p.estado !== EstadoPedidoOnline.LISTO).map((p) => p.turno),
      listos: vigentes.filter((p) => p.estado === EstadoPedidoOnline.LISTO).map((p) => p.turno),
    };
  });

  registerPublicOperation('totem.get', { channel: 'get-totem-online-por-token', requiresAuth: false, description: 'Contexto de un tótem por su token.' });
  registerPublicOperation('totem.llamador', { channel: 'get-totem-llamador', requiresAuth: false, description: 'Turnos en preparación y listos de un tótem.' });
}
