import { Cliente } from '../../src/app/database/entities/personas/cliente.entity';
import { CreditoTiendaError, creditoHabilitadoEnTienda, estadoCreditoCliente, identidadVerificada, withClienteLock } from '../utils/credito-tienda.utils';
import { cobroOcupado, ERROR_COBRO_OCUPADO, iniciarPagoPedido, InicioPagoRespuesta, pagarConTarjetaGuardada, procesarAvisoPago, verificarPagoPedido, VERIFICAR_MIN_MS } from '../services/pagos-online/pagos-online.service';
import { cuentasListas } from '../services/pagos-online/cuentas-pago';
import { abrirCatastro, avisoCatastro, confirmarCatastro, esAvisoCatastro, listarTarjetas, quitarTarjeta } from '../services/pagos-online/tarjetas-guardadas.service';
import * as QRCode from 'qrcode';
import { metodosAlRecibir, monedasTienda, validarPagoPedido, ResultadoPago } from '../utils/pago-pedido.utils';
import { accionesPedido, ESTADOS_CANCELABLES_CLIENTE, limpiarMotivo } from '../utils/pedido-acciones.utils';
import { pagoOnlineOfrecido, proveedorPagoActivo, proveedoresPagoListos } from '../utils/tienda-ingreso.utils';
import { ipcMain } from 'electron';
import { createHash, randomBytes } from 'crypto';
import { DataSource, In, IsNull } from 'typeorm';
import { Producto } from '../../src/app/database/entities/productos/producto.entity';
import { PrecioVenta } from '../../src/app/database/entities/productos/precio-venta.entity';
import { Receta } from '../../src/app/database/entities/productos/receta.entity';
import { RecetaPresentacion } from '../../src/app/database/entities/productos/receta-presentacion.entity';
import { RecetaAdicionalVinculacion } from '../../src/app/database/entities/productos/receta-adicional-vinculacion.entity';
import { ZonaDelivery } from '../../src/app/database/entities/pedidos-online/zona-delivery.entity';
import { PedidoOnline } from '../../src/app/database/entities/pedidos-online/pedido-online.entity';
import { PedidoOnlineItem } from '../../src/app/database/entities/pedidos-online/pedido-online-item.entity';
import { CuentaCliente } from '../../src/app/database/entities/pedidos-online/cuenta-cliente.entity';
import { normalizarTelefonoContacto } from '../utils/telefono-contacto.utils';
import {
  TipoPedidoOnline,
  EstadoPedidoOnline,
  CanalPedidoOnline,
  MetodoPagoOnline,
  EstadoPagoOnline,
  esMetodoPagoOnline,
} from '../../src/app/database/entities/pedidos-online/pedido-online.enums';
import { PdvMesa } from '../../src/app/database/entities/ventas/pdv-mesa.entity';
import { registerPublicOperation } from '../server/public-routes';
import { getTiendaConfig, estaAbierta, getPizzaConfig } from './pedidos-online-config.handler';
import { resolverZonaPorPunto } from '../utils/geo.utils';
import { materializarPedidoOnlineEnVenta } from './ventas.handler';
import { accionClientePermitida, pedidoMesaPermitido } from '../utils/tienda-limites';
import { ipPermitidaMesa } from '../utils/ip-lan.util';
import { resolvePersonalizacionSabores, PersonalizacionInvalidaError } from '../utils/tienda-personalizacion-sabor.utils';
import { controlaAgotado, stockDisponiblePorProducto } from '../utils/stock-disponible.utils';
import { prepararPedidoTotem, siguienteTurno, imprimirTicketTotem, PedidoTotemPreparado, respuestaReintentoTotem } from './totem.handler';
import { verificarTotalesPedido } from '../utils/pedido-online-totales.utils';

/**
 * Pedidos online — Fase 3: creación de pedido + zonas de delivery (superficie pública).
 *
 * `crear-pedido-online` RECALCULA los precios en el server desde el catálogo
 * (no confía en el precio que manda el cliente) y valida disponibilidad online +
 * monto mínimo por zona. El pedido entra RECIBIDO y aparece en la bandeja del PdV.
 *
 * Ver .claude/skills/frc-gourmet-expert/domains/pedidos-online.md.
 */

const ONLINE_TIPO = 'ONLINE';

/** De una lista de PrecioVenta activos elige ONLINE > principal > primero. */
function pickPrecio(precios: any[]): any | null {
  const activos = (precios || []).filter((p: any) => p && p.activo);
  if (!activos.length) return null;
  const online = activos.find(
    (p: any) => String(p.tipoPrecio?.descripcion || '').toUpperCase() === ONLINE_TIPO,
  );
  return online || activos.find((p: any) => p.principal) || activos[0];
}

/**
 * Resuelve el precio de la OPCIÓN elegida server-side según el tipo de producto.
 * Devuelve { valor, moneda, label, recetaId? } o null si no hay precio.
 * Soporta el shape nuevo (`opcion`) y el viejo (`presentacionId`).
 */
async function resolveOpcion(
  dataSource: DataSource,
  producto: any,
  it: any,
): Promise<{
  valor: number;
  moneda: any;
  label: string;
  presentacionId?: number;
  recetaId?: number;
  recetaIds?: number[];
  sabores?: { saborId: number; nombre: string; proporcion: number; recetaPresentacionId: number; precioReferencia: number; recetaId?: number | null }[];
  error?: string;
} | null> {
  const pvRepo = dataSource.getRepository(PrecioVenta);
  const opcion = it.opcion || (it.presentacionId ? { tipo: 'PRESENTACION', presentacionId: it.presentacionId } : null);
  const tipoProd = producto.tipo;

  // RETAIL / presentaciones
  if (tipoProd === 'RETAIL' || tipoProd === 'RETAIL_INGREDIENTE' || tipoProd === 'BUFFET_POR_PESO') {
    const presentaciones = producto.presentaciones || [];
    const presId = opcion?.presentacionId;
    const pres = presId
      ? presentaciones.find((p: any) => p.id === presId)
      : presentaciones.find((p: any) => p.principal) || presentaciones[0];
    if (!pres) return null;
    const precio = pickPrecio(pres.preciosVenta);
    if (!precio) return null;
    return { valor: Number(precio.valor), moneda: precio.moneda, label: pres.nombre, presentacionId: pres.id };
  }

  // ELABORADO_SIN_VARIACION → precio de la receta del producto
  if (tipoProd === 'ELABORADO_SIN_VARIACION') {
    const recetaId = producto.receta?.id;
    if (!recetaId) return null;
    const precios = await pvRepo.find({ where: { receta: { id: recetaId }, activo: true }, relations: ['moneda', 'tipoPrecio'] });
    const precio = pickPrecio(precios);
    if (!precio) return null;
    return { valor: Number(precio.valor), moneda: precio.moneda, label: 'Estándar', recetaId };
  }

  // ELABORADO_CON_VARIACION (pizza) → tamaño + sabor(es), precio desde RecetaPresentacion.
  if (tipoProd === 'ELABORADO_CON_VARIACION') {
    // Shape nuevo (pizza): { tipo:'PIZZA', presentacionId, saborIds:[...] }
    const presentacionId = Number(opcion?.presentacionId) || null;
    const saborIds: number[] = Array.isArray(opcion?.saborIds)
      ? opcion.saborIds.map((n: any) => Number(n)).filter((n: number) => n > 0)
      : [];

    if (presentacionId && saborIds.length) {
      const { maxSabores, estrategia } = await getPizzaConfig(dataSource, producto);
      const uniqueSabores = Array.from(new Set(saborIds));
      if (uniqueSabores.length > maxSabores) return { valor: 0, moneda: null, label: '', error: 'demasiados_sabores' };

      // RecetaPresentacion de (sabor × tamaño) que pertenezcan a este producto.
      const rps = await dataSource.getRepository(RecetaPresentacion).find({
        where: {
          presentacion: { id: presentacionId },
          sabor: { id: In(uniqueSabores), producto: { id: producto.id } },
          activo: true,
        } as any,
        relations: ['presentacion', 'sabor', 'receta', 'preciosVenta', 'preciosVenta.moneda', 'preciosVenta.tipoPrecio'],
      });
      // Todos los sabores elegidos deben existir y tener precio para ese tamaño.
      const porSabor = new Map<number, any>();
      for (const rp of rps as any[]) {
        const precio = pickPrecio(rp.preciosVenta);
        if (precio) porSabor.set(rp.sabor.id, { rp, precio });
      }
      if (porSabor.size !== uniqueSabores.length) return { valor: 0, moneda: null, label: '', error: 'sabor_o_tamano_invalido' };

      const precios = uniqueSabores.map((sid) => Number(porSabor.get(sid).precio.valor));
      const valor = estrategia === 'PROMEDIO'
        ? precios.reduce((a, b) => a + b, 0) / precios.length
        : Math.max(...precios);

      const proporcion = 1 / uniqueSabores.length;
      const first = porSabor.get(uniqueSabores[0]);
      const tamanoNombre = first.rp.presentacion?.nombre || '';
      const saboresSnap = uniqueSabores.map((sid) => {
        const { rp, precio } = porSabor.get(sid);
        return {
          saborId: sid,
          nombre: rp.sabor?.nombre || '',
          proporcion,
          recetaPresentacionId: rp.id,
          precioReferencia: Number(precio.valor),
          // F6b: receta de este sabor × tamaño, sobre la que se personaliza (como el PdV).
          recetaId: rp.receta?.id ?? null,
        };
      });
      const label = uniqueSabores.length > 1
        ? `${tamanoNombre} · ${saboresSnap.map((s) => `1/${uniqueSabores.length} ${s.nombre}`).join(' + ')}`
        : `${tamanoNombre} · ${saboresSnap[0].nombre}`;
      const recetaIds = Array.from(new Set((rps as any[]).map((r) => r.receta?.id).filter(Boolean)));

      return {
        valor: Math.round(valor),
        moneda: first.precio.moneda,
        label,
        presentacionId,
        recetaIds,
        sabores: saboresSnap,
      };
    }

    // Backward-compat: shape viejo { recetaId } (variación con precio en la receta).
    const recetaId = opcion?.recetaId;
    if (!recetaId) return null;
    const variacion = await dataSource.getRepository(Receta).findOne({
      where: { id: recetaId, productoVariacion: { id: producto.id }, activo: true } as any,
    });
    if (!variacion) return null;
    const precios = await pvRepo.find({ where: { receta: { id: recetaId }, activo: true }, relations: ['moneda', 'tipoPrecio'] });
    const precio = pickPrecio(precios);
    if (!precio) return null;
    return { valor: Number(precio.valor), moneda: precio.moneda, label: (variacion as any).nombre, recetaId };
  }

  // COMBO → precio directo del producto
  if (tipoProd === 'COMBO') {
    const precios = await pvRepo.find({ where: { producto: { id: producto.id }, activo: true }, relations: ['moneda', 'tipoPrecio'] });
    const precio = pickPrecio(precios);
    if (!precio) return null;
    return { valor: Number(precio.valor), moneda: precio.moneda, label: 'Combo' };
  }

  return null;
}

/** Suma el precio de los adicionales elegidos, tomado del CATÁLOGO (no del cliente). */
async function resolveAdicionales(
  dataSource: DataSource,
  producto: any,
  opcionRecetaIds: number[],
  adicionalIds: number[],
): Promise<{ total: number; detalle: { id: number; nombre: string; precio: number }[] }> {
  if (!Array.isArray(adicionalIds) || !adicionalIds.length) return { total: 0, detalle: [] };
  const recetaIds: number[] = [];
  if (producto.receta?.id) recetaIds.push(producto.receta.id);
  for (const rid of opcionRecetaIds || []) if (rid) recetaIds.push(rid);
  if (!recetaIds.length) return { total: 0, detalle: [] };

  const vincs = await dataSource.getRepository(RecetaAdicionalVinculacion).find({
    where: recetaIds.map((rid) => ({ receta: { id: rid }, activo: true })) as any,
    relations: ['adicional'],
  });
  const detalle: { id: number; nombre: string; precio: number }[] = [];
  let total = 0;
  const wanted = new Set(adicionalIds.map((n) => Number(n)));
  const vistos = new Set<number>();
  for (const v of vincs as any[]) {
    const ad = v.adicional;
    if (!ad || !ad.activo || !wanted.has(ad.id) || vistos.has(ad.id)) continue;
    vistos.add(ad.id);
    const precio = Math.max(0, Number(v.precioAdicional ?? ad.precio ?? 0));
    total += precio;
    detalle.push({ id: ad.id, nombre: ad.nombre, precio });
  }
  // F5 (auditoría A-F2-2): un adicional pedido que no corresponde (a los sabores elegidos o
  // inactivo) ya no se descarta en silencio: el cliente lo vio en el carrito y lo pagaría.
  for (const id of wanted) if (!vistos.has(id)) throw new AdicionalInvalidoError(id);
  return { total, detalle };
}

export class AdicionalInvalidoError extends Error {
  constructor(public readonly adicionalId: number) { super('adicional_invalido'); }
}

/** #343: id de la base que viene de la tienda (número o texto con dígitos), entero positivo. */
export function esIdValido(v: any): boolean {
  if (typeof v !== 'number' && typeof v !== 'string') return false;
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 && String(v).trim() !== '';
}

/** #343: punto del mapa con números de verdad (NaN e Infinity también son `number`). */
export function esCoordenadaValida(lat: any, lng: any): boolean {
  return typeof lat === 'number' && typeof lng === 'number'
    && Number.isFinite(lat) && Number.isFinite(lng)
    && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

async function siguienteNumero(repo: any): Promise<string> {
  const count = await repo.count();
  return `PO-${String(count + 1).padStart(6, '0')}`;
}

export function registerPedidosOnlinePedidosHandlers(
  dataSource: DataSource,
  _getCurrentUser: () => any,
): void {
  const pedidoRepo = () => dataSource.getRepository(PedidoOnline);

  // ============== ZONAS DE DELIVERY (público, lectura) ==============
  // F8: monedas de la tienda (visual + efectivo). Sólo lo público: símbolo, decimales,
  // cotización resuelta en el servidor y billetes para sugerir el vuelto.
  ipcMain.handle('get-monedas-tienda', async () => {
    const lista = await monedasTienda(dataSource);
    return lista.map((m) => ({ id: m.id, denominacion: m.denominacion, simbolo: m.simbolo, decimales: m.decimales, principal: m.principal, cotizacion: m.cotizacion, billetes: m.billetes }));
  });

  ipcMain.handle('get-zonas-delivery-online', async () => {
    const zonas = await dataSource.getRepository(ZonaDelivery).find({
      where: { activa: true },
      order: { orden: 'ASC', nombre: 'ASC' },
      relations: ['precioDelivery'],
    });
    // El precio que se cobra (el mismo cálculo que crear-pedido-online): la tarifa
    // del PdV vinculada, y sólo sin vínculo el precio propio de la zona.
    return zonas.map((z) => ({
      id: z.id,
      nombre: z.nombre,
      tarifa: z.precioDelivery ? Number((z.precioDelivery as any).valor) : Number(z.tarifa),
      montoMinimo: Number(z.montoMinimo),
    }));
  });

  // ============== CREAR PEDIDO (público, requiere cliente) ==============
  const MAX_ITEMS_PEDIDO = 40;
  const MAX_CANTIDAD_ITEM = 50;
  // Texto libre del cliente: sin caracteres de control. Postgres rechaza el NUL (el pedido
  // fallaba con un error 500) y la térmica interpreta ESC/GS como comandos.
  const recortar = (v: any, max: number): string | undefined => {
    const t = v == null ? '' : String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    return t ? t.slice(0, max) : undefined;
  };

  // Idempotencia (PLAN-tienda-online A2.4): el storefront manda un uuid por intento.
  // La clave es única POR DUEÑO (cuenta o, si es invitado, mesa): una clave igual de
  // otro dueño nunca devuelve datos ajenos, se trata como clave nueva.
  const normalizarIdemKey = (v: any): string | null => {
    const t = v == null ? '' : String(v).trim();
    return /^[A-Za-z0-9-]{8,64}$/.test(t) ? t : null;
  };
  const buscarPorIdemKey = async (
    key: string, cuenta: CuentaCliente | null, mesa: PdvMesa | null,
  ): Promise<PedidoOnline | null> => {
    if (cuenta) {
      return pedidoRepo().findOne({ where: { idempotencyKey: key, cuentaCliente: { id: cuenta.id } } });
    }
    if (mesa) {
      return pedidoRepo().findOne({ where: { idempotencyKey: key, mesaId: mesa.id, cuentaCliente: IsNull() } });
    }
    return null;
  };
  // Seguimiento del invitado de mesa (PLAN-tienda-online F2/M6): token aleatorio de un
  // solo uso de entrega; en la base queda solo su SHA-256.
  const hashSeguimiento = (t: string) => createHash('sha256').update(t).digest('hex');
  const nuevoSeguimiento = () => {
    const token = randomBytes(32).toString('base64url');
    return { token, hash: hashSeguimiento(token) };
  };
  // Reintento del mismo invitado (misma mesa y clave): el token anterior no se puede
  // recuperar (solo está el hash), así que se rota y se le entrega uno nuevo.
  const respuestaExistenteInvitado = async (p: PedidoOnline, cuenta: CuentaCliente | null) => {
    // #343: el pedido de esa clave ya no sigue (cancelado o rechazado): no es un éxito. La
    // tienda descarta la clave al recibir la respuesta y el próximo intento va con otra.
    if (p.estado === EstadoPedidoOnline.CANCELADO || p.estado === EstadoPedidoOnline.RECHAZADO) {
      return { success: false, error: 'pedido_cancelado', numero: p.numero, estado: p.estado };
    }
    const base: any = respuestaExistente(p);
    if (p.estado === EstadoPedidoOnline.PENDIENTE_PAGO) {
      const ini = await iniciarPagoPedido(dataSource, p.id);
      if (ini.success) base.checkoutUrl = ini.checkoutUrl;
    }
    if (cuenta || !p.mesaId) return base;
    const seg = nuevoSeguimiento();
    await pedidoRepo().update({ id: p.id }, { seguimientoTokenHash: seg.hash } as any);
    return { ...base, seguimientoToken: seg.token };
  };
  const respuestaExistente = (p: PedidoOnline) => ({
    success: true,
    numero: p.numero,
    pedidoId: p.id,
    estado: p.estado,
    subtotal: Number(p.subtotal),
    costoEnvio: Number(p.costoEnvio),
    total: Number(p.total),
    ventaId: p.ventaId ?? null,
    repetido: true,
  });

  ipcMain.handle('crear-pedido-online', async (event: any, data: any) => {
    const customerId = event?._customerId;
    const idemKey = normalizarIdemKey(data?.idempotencyKey);
    const tipoPedido: TipoPedidoOnline = data?.tipoPedido || TipoPedidoOnline.PICKUP;
    if (!Object.values(TipoPedidoOnline).includes(tipoPedido)) return { success: false, error: 'tipo_pedido_invalido' };
    const itemsIn: any[] = Array.isArray(data?.items) ? data.items : [];
    if (!itemsIn.length) return { success: false, error: 'pedido_sin_items' };
    // Topes de entrada (PLAN-tienda-online A2).
    if (itemsIn.length > MAX_ITEMS_PEDIDO) return { success: false, error: 'demasiados_items' };
    if (itemsIn.some((it) => Number(it?.cantidad) > MAX_CANTIDAD_ITEM)) return { success: false, error: 'cantidad_excedida' };
    // #343: tipos antes de consultar la base (un objeto o un texto en productoId llegaba al WHERE).
    if (itemsIn.some((it) => !esIdValido(it?.productoId))) return { success: false, error: 'producto_invalido' };
    if (itemsIn.some((it) => it?.cantidad != null && !(Number.isFinite(Number(it.cantidad)) && Number(it.cantidad) >= 1))) {
      return { success: false, error: 'cantidad_invalida' };
    }
    const metodoPagoPedido = String(data?.metodoPago || MetodoPagoOnline.EFECTIVO).toUpperCase();

    // Config de tienda: apertura.
    const cfg = await getTiendaConfig(dataSource);
    if (!estaAbierta(cfg)) return { success: false, error: 'tienda_cerrada' };
    // Tarjeta online (F4) si el local la ofrece, o un método al recibir de los que habilitó la
    // tienda (F8; sin configurar = sólo efectivo). MESA_QR paga siempre en caja.
    // El cliente pide «online» y el servidor decide con qué proveedor: el activo (un storefront
    // viejo que manda 'UPAY' con Bancard activo cobra igual con Bancard).
    // Con varios proveedores prendidos el cliente elige uno; si manda uno que no está listo
    // (storefront viejo, o se apagó en el medio) se cobra con el primero de los listos.
    // Cada opción online es una CUENTA (`formas_pago_online`); el cliente manda la suya en
    // `formaPagoOnlineId`. Si no la manda (storefront viejo), la primera de ese proveedor; si esa
    // tampoco está, la primera de las que admiten este tipo de pedido.
    const pagaOnline = esMetodoPagoOnline(metodoPagoPedido);
    const cuentasTipo = proveedoresPagoListos().filter((x) => (tipoPedido === TipoPedidoOnline.DELIVERY ? x.delivery : x.pickup));
    const formaPedida = Number(data?.formaPagoOnlineId) || null;
    const elegido = pagaOnline
      ? (formaPedida ? cuentasTipo.find((x) => x.formaId === formaPedida) : null)
        || (!formaPedida ? cuentasTipo.find((x) => x.id === metodoPagoPedido) || cuentasTipo[0] : null)
      : null;
    const metodoPagoIn = (pagaOnline ? (elegido || proveedorPagoActivo()).id : metodoPagoPedido) as MetodoPagoOnline;
    if (pagaOnline && (tipoPedido === TipoPedidoOnline.MESA_QR || !pagoOnlineOfrecido(cfg) || !elegido)) {
      return { success: false, error: 'metodo_pago_no_disponible' };
    }
    // Cuenta de un cobro por vez (USDT de IC) con otro abierto: se avisa antes de crear el pedido,
    // así el cliente elige otro medio sin perder el carrito ni dejar un pedido cancelado.
    if (pagaOnline && elegido) {
      const cuentaElegida = (await cuentasListas(dataSource, cfg, tipoPedido))
        .find((c) => (c.forma?.id ?? null) === (elegido.formaId ?? null) && c.prov.id === elegido.id);
      if (cuentaElegida && (await cobroOcupado(dataSource, cuentaElegida, null))) return { success: false, error: ERROR_COBRO_OCUPADO };
    }
    // F8b: «A cuenta» no es un método al recibir: lo habilita su propio interruptor, nunca en mesa.
    const pagaACuenta = metodoPagoIn === MetodoPagoOnline.CREDITO;
    if (pagaACuenta && (tipoPedido === TipoPedidoOnline.MESA_QR || !creditoHabilitadoEnTienda(cfg))) {
      return { success: false, error: 'metodo_pago_no_disponible' };
    }
    // TOTEM (fase 1 y 2): se paga siempre en la caja. Ni online ni a cuenta desde el tótem.
    if (tipoPedido === TipoPedidoOnline.TOTEM && (pagaOnline || pagaACuenta)) {
      return { success: false, error: 'metodo_pago_no_disponible' };
    }
    if (!pagaOnline && !pagaACuenta && tipoPedido !== TipoPedidoOnline.MESA_QR && !metodosAlRecibir(cfg).includes(metodoPagoIn)) {
      return { success: false, error: 'metodo_pago_no_disponible' };
    }

    // ── Resolución del solicitante según el canal ──
    // MESA_QR: autoservicio en mesa, invitado permitido (solo nombre obligatorio,
    // teléfono/cuenta opcional). PICKUP/DELIVERY: exige cliente autenticado.
    let cuenta: CuentaCliente | null = null;
    let mesa: PdvMesa | null = null;
    let nombreClienteInvitado: string | null = null;
    let totemCtx: PedidoTotemPreparado | null = null;

    if (tipoPedido === TipoPedidoOnline.TOTEM) {
      // TOTEM: aparato fijo del local, invitado con nombre; paga en caja con turno.
      const prep: any = await prepararPedidoTotem(dataSource, event, data, cfg);
      if (prep.error) return { success: false, error: prep.error };
      if (prep.existente) {
        return respuestaReintentoTotem(prep.existente as PedidoOnline);
      }
      totemCtx = prep as PedidoTotemPreparado;
      nombreClienteInvitado = totemCtx.nombre;
    } else if (tipoPedido === TipoPedidoOnline.MESA_QR) {
      if (!cfg.permiteMesa) return { success: false, error: 'mesa_no_disponible' };
      const token = String(data?.mesaToken || '').trim();
      if (!token) return { success: false, error: 'falta_mesa_token' };
      mesa = await dataSource.getRepository(PdvMesa).findOne({ where: { qrToken: token } });
      if (!mesa || !mesa.activo) return { success: false, error: 'mesa_invalida' };
      // Gate del cajero: la mesa debe estar habilitada para autoservicio.
      if (!mesa.autoservicioActivo) return { success: false, error: 'mesa_no_habilitada' };
      // Anti-fraude de red: el pedido debe venir de una IP permitida (la red del
      // local). Requiere trustProxy si el server está detrás de reverse proxy.
      if (cfg.requiereLanMesa) {
        const clientIp = String(event?._clientIp || '');
        if (!ipPermitidaMesa(clientIp, !!event?._viaTunel, cfg.rangoLanMesa)) {
          return { success: false, error: 'fuera_de_red_local' };
        }
      }
      nombreClienteInvitado = String(data?.nombreCliente || '').trim().slice(0, 150);
      if (!nombreClienteInvitado) return { success: false, error: 'falta_nombre' };
      // F5 (auditoría M-auth7): el invitado de mesa no tiene cuenta; tope de pedidos por mesa
      // y por IP para que un script no llene la cocina de comandas.
      if (!pedidoMesaPermitido(mesa.id, String(event?._clientIp || ''))) {
        return { success: false, error: 'demasiadas_solicitudes' };
      }
      // Si además viene autenticado, se asocia la cuenta (opcional).
      if (customerId) {
        cuenta = await dataSource.getRepository(CuentaCliente).findOne({ where: { id: customerId } });
        if (cuenta && !cuenta.activo) cuenta = null;
      }
    } else {
      if (!customerId) return { success: false, error: 'no_autenticado' };
      cuenta = await dataSource.getRepository(CuentaCliente).findOne({ where: { id: customerId }, relations: ['cliente'] });
      if (!cuenta || !cuenta.activo) return { success: false, error: 'cuenta_invalida' };
      if (tipoPedido === TipoPedidoOnline.PICKUP && !cfg.permitePickup) {
        return { success: false, error: 'pickup_no_disponible' };
      }
      if (tipoPedido === TipoPedidoOnline.DELIVERY && !cfg.permiteDelivery) {
        return { success: false, error: 'delivery_no_disponible' };
      }
      // M5: una cuenta sin nombre (entró por código y nunca completó sus datos) dejaba
      // el pedido sin nombre en la bandeja. El checkout lo pide y acá queda en la cuenta.
      if (!String(cuenta.nombre || '').trim()) {
        const nombre = String(data?.nombreCliente || '').trim().slice(0, 150);
        if (!nombre) return { success: false, error: 'falta_nombre' };
        cuenta.nombre = nombre.toUpperCase();
        await dataSource.getRepository(CuentaCliente).update({ id: cuenta.id }, { nombre: cuenta.nombre });
      }
      // Sin teléfono de ingreso (entró con Google o email) el pedido llegaba sin cómo llamarlo.
      // El checkout pide uno de contacto: queda en el pedido y en la cuenta para la próxima vez.
      // No va en `telefono` (el del ingreso por código): sin verificar, no puede abrir cuentas.
      if (!cuenta.telefono) {
        if (String(data?.telefonoContacto ?? '').trim()) {
          const t = normalizarTelefonoContacto(data.telefonoContacto);
          if (t.ok === false) return { success: false, error: t.error };
          if (t.telefono !== cuenta.telefonoContacto) {
            cuenta.telefonoContacto = t.telefono;
            await dataSource.getRepository(CuentaCliente).update({ id: cuenta.id }, { telefonoContacto: t.telefono } as any);
          }
        }
        if (!cuenta.telefonoContacto) return { success: false, error: 'falta_telefono' };
      }
    }

    if (idemKey) {
      const previo = await buscarPorIdemKey(idemKey, cuenta, mesa);
      if (previo) return respuestaExistenteInvitado(previo, cuenta);
    }

    const productoRepo = dataSource.getRepository(Producto);
    let subtotal = 0;
    let monedaId: number | null = null;
    const itemsToSave: PedidoOnlineItem[] = [];
    const stockCache = new Map<number, number>();
    const demanda = new Map<number, number>();

    for (const it of itemsIn) {
      const producto = await productoRepo.findOne({
        where: { id: Number(it.productoId) },
        relations: [
          'receta',
          'presentaciones',
          'presentaciones.preciosVenta',
          'presentaciones.preciosVenta.moneda',
          'presentaciones.preciosVenta.tipoPrecio',
        ],
      });
      if (!producto) return { success: false, error: `producto_inexistente:${it.productoId}` };
      if (!producto.activo || !producto.esVendible || !producto.disponibleOnline || producto.pausadoOnline) {
        return { success: false, error: `producto_no_disponible:${producto.nombre}` };
      }
      // Fase 2 del tótem: reventa sin stock suficiente para lo pedido (suma por
      // producto, en unidad base). El stock no se reserva al pedir: dos tótems
      // con la última unidad entran igual y la caja lo ve al cobrar.
      if (cfg.ocultarSinStock && controlaAgotado(producto)) {
        if (!stockCache.has(producto.id)) {
          const m = await stockDisponiblePorProducto(dataSource, [producto.id]);
          stockCache.set(producto.id, m.get(producto.id) ?? 0);
        }
        // La tienda nueva manda la presentación en `opcion`; la vieja, en `presentacionId`.
        const presId = Number(it.opcion?.presentacionId ?? it.presentacionId);
        const pres = (producto.presentaciones || []).find((x: any) => x.id === presId);
        const unidades = Math.max(1, Number(it.cantidad) || 1) * (Number((pres as any)?.cantidad) || 1);
        const pedido = (demanda.get(producto.id) ?? 0) + unidades;
        demanda.set(producto.id, pedido);
        if (pedido > (stockCache.get(producto.id) as number)) {
          return { success: false, error: `producto_no_disponible:${producto.nombre}` };
        }
      }

      // Precio de la opción elegida (todos los tipos), recalculado server-side.
      const opcion = await resolveOpcion(dataSource, producto, it);
      if (!opcion) return { success: false, error: `opcion_invalida:${producto.nombre}` };
      if (opcion.error) return { success: false, error: `${opcion.error}:${producto.nombre}` };
      if (monedaId == null && opcion.moneda) monedaId = opcion.moneda.id;
      // #343: un pedido tiene una sola moneda; el total no puede sumar ₲ con otra.
      else if (opcion.moneda && opcion.moneda.id !== monedaId) return { success: false, error: 'monedas_mezcladas' };

      // Adicionales validados contra el catálogo (precio del server, no del cliente).
      const adicionalIds: number[] = Array.isArray(it.adicionalIds) ? it.adicionalIds : [];
      const opcionRecetaIds = opcion.recetaIds ?? (opcion.recetaId ? [opcion.recetaId] : []);
      let adic: Awaited<ReturnType<typeof resolveAdicionales>>;
      try {
        adic = await resolveAdicionales(dataSource, producto, opcionRecetaIds, adicionalIds);
      } catch (e) {
        if (e instanceof AdicionalInvalidoError) return { success: false, error: `adicional_invalido:${producto.nombre}` };
        throw e;
      }

      // F6b: personalización de cada sabor (sacar / cambiar / adicionales por sabor), validada
      // contra la receta de ese sabor × tamaño. Con el interruptor apagado se rechaza.
      let persSabores: Awaited<ReturnType<typeof resolvePersonalizacionSabores>> = null;
      try {
        persSabores = await resolvePersonalizacionSabores(
          dataSource,
          opcion.sabores ?? [],
          it.opcion?.personalizacionSabores,
          !!cfg.personalizarSabores,
        );
      } catch (e) {
        if (e instanceof PersonalizacionInvalidaError) return { success: false, error: `${e.message}:${producto.nombre}` };
        throw e;
      }

      // Observaciones predefinidas elegidas (solo se guardan como snapshot).
      const observaciones: string[] = Array.isArray(it.observaciones)
        ? it.observaciones.map((o: any) => String(o)).slice(0, 20)
        : [];
      const notaLibre = it.notaLibre ? String(it.notaLibre).slice(0, 300) : undefined;

      // Cantidad entera ≥ 1 (no se venden fracciones online).
      const cantidad = Math.max(1, Math.floor(Number(it.cantidad) || 1));
      const precioUnitario = opcion.valor + adic.total + (persSabores?.total ?? 0);
      const itemSubtotal = precioUnitario * cantidad;
      subtotal += itemSubtotal;

      const personalizacion = {
        // F9: `recetaId` para «Repetir pedido» (identifica la variación/receta elegida).
        opcion: { label: opcion.label, tipo: it.opcion?.tipo ?? 'PRESENTACION', recetaId: it.opcion?.tipo === 'PIZZA' ? null : (opcion.recetaId ?? null) },
        // Desglose de sabores (pizza mitad y mitad) para la bandeja del PdV.
        sabores: opcion.sabores
          ? opcion.sabores.map((s) => (persSabores?.porSabor.get(s.saborId)
            ? { ...s, personalizacion: persSabores.porSabor.get(s.saborId) }
            : s))
          : null,
        adicionales: adic.detalle,
        observaciones,
        notaLibre,
      };

      const item = new PedidoOnlineItem();
      item.productoId = producto.id;
      item.presentacionId = opcion.presentacionId;
      item.nombreProducto = producto.nombre;
      item.nombrePresentacion = opcion.label;
      item.cantidad = cantidad;
      item.precioUnitario = precioUnitario;
      item.subtotal = itemSubtotal;
      item.personalizacion = JSON.stringify(personalizacion);
      itemsToSave.push(item);
    }

    // Mínimo global de pedido (config de tienda), independiente de la zona.
    if (Number(cfg.montoMinimoPedido) > 0 && subtotal < Number(cfg.montoMinimoPedido)) {
      return {
        success: false,
        error: 'monto_minimo_global',
        montoMinimo: Number(cfg.montoMinimoPedido),
        subtotal,
      };
    }

    // DELIVERY: el costo del envío lo resuelve el SERVIDOR a partir del punto que
    // el cliente marcó en el mapa. El cliente no elige zona ni manda tarifa —
    // ambas cosas son datos internos del negocio, y que las mandara el cliente
    // abría la puerta a pedir la zona barata.
    let costoEnvio = 0;
    let zona: ZonaDelivery | null = null;
    if (tipoPedido === TipoPedidoOnline.DELIVERY) {
      // El pin es obligatorio: sin coordenadas no hay polígono que resolver, y
      // una dirección escrita no se puede cotizar. El texto sigue viajando como
      // complemento (referencia, piso, portón) porque le sirve al repartidor.
      // #343: NaN/Infinity o fuera de rango no son un punto (typeof NaN === 'number').
      const tieneCoords = esCoordenadaValida(data?.latitud, data?.longitud);
      if (!tieneCoords) return { success: false, error: 'falta_ubicacion_mapa' };

      const zonas = await dataSource.getRepository(ZonaDelivery).find({ where: { activa: true } });
      const conPoligono = zonas.filter((z) => !!z.poligono);

      if (conPoligono.length) {
        zona = resolverZonaPorPunto(data.latitud, data.longitud, conPoligono as any) as ZonaDelivery | null;
        // Fuera de todo polígono es un resultado legítimo, no un error interno:
        // el local no llega ahí. Se rechaza explícito en vez de dejar pasar un
        // envío gratis en silencio, que es lo que pasaba antes.
        if (!zona) return { success: false, error: 'fuera_de_cobertura' };
      } else if (data?.zonaDeliveryId) {
        // Compat: instalaciones que todavía no dibujaron sus zonas.
        zona = zonas.find((z) => z.id === Number(data.zonaDeliveryId)) || null;
        if (!zona) return { success: false, error: 'zona_delivery_invalida' };
      } else {
        // Sin zonas cargadas no hay forma de cobrar el envío: antes salía gratis
        // a cualquier dirección (PLAN-tienda-online A3).
        return { success: false, error: 'delivery_no_disponible' };
      }

      if (zona) {
        if (subtotal < Number(zona.montoMinimo)) {
          return {
            success: false,
            error: 'monto_minimo_no_alcanzado',
            montoMinimo: Number(zona.montoMinimo),
            subtotal,
            zona: zona.nombre,
          };
        }
        // La tarifa sale del precio compartido con el PdV; `tarifa` es el
        // fallback de las zonas anteriores a la unificación.
        const zonaConPrecio = await dataSource.getRepository(ZonaDelivery).findOne({
          where: { id: zona.id }, relations: ['precioDelivery'],
        });
        const valorCompartido = Number(zonaConPrecio?.precioDelivery?.valor);
        costoEnvio = Number.isFinite(valorCompartido) && zonaConPrecio?.precioDelivery
          ? valorCompartido
          : Number(zona.tarifa) || 0;
      }
    }

    const total = subtotal + costoEnvio;
    // #343 (tanda 2): lo que se guarda tiene que cuadrar con sus líneas; si no, no se guarda.
    const descuadre = verificarTotalesPedido(itemsToSave as any, subtotal, costoEnvio, total);
    if (descuadre) {
      console.error('[pedidos-online] total que no cuadra con las líneas:', descuadre, { subtotal, costoEnvio, total });
      return { success: false, error: 'total_no_cuadra' };
    }

    // F8: cómo va a pagar (moneda, «paga con», observación), validado contra el total del
    // servidor. MESA_QR no: paga en la caja, como siempre.
    let pago: Extract<ResultadoPago, { ok: true }>['campos'] | null = null;
    if (tipoPedido !== TipoPedidoOnline.MESA_QR) {
      const r = validarPagoPedido({
        data, total, metodoPago: metodoPagoIn as MetodoPagoOnline,
        habilitados: metodosAlRecibir(cfg), monedas: await monedasTienda(dataSource),
      });
      if (r.ok === false) return { success: false, error: (r as { error: string }).error };
      pago = (r as Extract<ResultadoPago, { ok: true }>).campos;
    }

    // Persistencia (con reintento de número por colisión de índice único).
    const pedido = new PedidoOnline();
    pedido.numero = await siguienteNumero(pedidoRepo());
    pedido.cuentaCliente = (cuenta || null) as any;
    pedido.nombreCliente = (cuenta?.nombre || nombreClienteInvitado || null) as any;
    pedido.telefonoCliente = (cuenta?.telefono || cuenta?.telefonoContacto || null) as any;
    // Avisos por WhatsApp: solo con la casilla marcada (consentimiento explícito, con fecha).
    if (data?.avisosWhatsapp === true && (cfg as any).avisosWhatsapp && tipoPedido !== TipoPedidoOnline.MESA_QR) pedido.avisosConsentimientoEn = new Date();
    // La casilla queda como preferencia de la cuenta (la precarga el próximo checkout y «Mi cuenta»).
    // Solo si el checkout la mostró: avisos prendidos, teléfono verificado y fuera de la mesa.
    if (cuenta && typeof data?.avisosWhatsapp === 'boolean' && (cfg as any).avisosWhatsapp && tipoPedido !== TipoPedidoOnline.MESA_QR
      && cuenta.telefono && cuenta.telefonoVerificado && cuenta.avisosWhatsapp !== data.avisosWhatsapp) {
      cuenta.avisosWhatsapp = data.avisosWhatsapp;
      await dataSource.getRepository(CuentaCliente).update({ id: cuenta.id }, { avisosWhatsapp: data.avisosWhatsapp } as any);
    }
    // F8b: el cliente interno de la cuenta vinculada, fijado ahora (si sigue activo). La mesa comparte
    // una venta entre comensales: no se le asigna el cliente de uno solo.
    const clienteVinculado: any = cuenta?.cliente;
    pedido.clienteId = (!mesa && clienteVinculado?.activo && clienteVinculado.id) || null;
    // F8b: a cuenta solo con cuenta vinculada, identidad verificada y crédito del cliente (lo que
    // diga el storefront no cuenta). El disponible se revisa al guardar, bajo el candado del cliente.
    if (pagaACuenta) {
      if (!pedido.clienteId || !identidadVerificada(cuenta)) return { success: false, error: 'credito_no_habilitado' };
      const est = await estadoCreditoCliente(dataSource.manager, clienteVinculado);
      if (!est.habilitado) return { success: false, error: 'credito_no_habilitado' };
    }
    pedido.tipoPedido = tipoPedido;
    if (mesa) pedido.mesaId = mesa.id;
    // Sin dueño (no debería pasar) no se guarda la clave: no habría índice que la cubra.
    if (idemKey && (cuenta || mesa)) pedido.idempotencyKey = idemKey;
    const seguimiento = !cuenta && mesa ? nuevoSeguimiento() : null;
    if (seguimiento) pedido.seguimientoTokenHash = seguimiento.hash;
    if (totemCtx) {
      pedido.totemId = totemCtx.totem.id;
      pedido.fechaTurno = totemCtx.fechaTurno;
      pedido.turno = await siguienteTurno(dataSource, totemCtx.totem.id, totemCtx.fechaTurno);
      // El turno va adelante del nombre: así se ve en la bandeja, en la lista
      // de retiros y en la venta, y la caja lo encuentra por número.
      pedido.nombreCliente = `T${pedido.turno} · ${totemCtx.nombre}`;
      pedido.consumo = totemCtx.consumo;
      pedido.ruc = totemCtx.ruc;
      pedido.razonSocial = totemCtx.razonSocial;
      pedido.claveIdempotencia = totemCtx.clave;
    }
    // Pago con tarjeta: espera la confirmación de uPay; no se acepta ni va a cocina antes (F4).
    // Aceptación automática: entra ACEPTADO directo; si no, RECIBIDO (revisión en PdV).
    // TOTEM entra siempre RECIBIDO: la caja lo acepta al cobrarlo.
    if (pagaOnline) {
      pedido.estado = EstadoPedidoOnline.PENDIENTE_PAGO;
    } else if (cfg.aceptacionAutomatica && !totemCtx) {
      pedido.estado = EstadoPedidoOnline.ACEPTADO;
      pedido.fechaAceptado = new Date();
    } else {
      pedido.estado = EstadoPedidoOnline.RECIBIDO;
    }
    // El canal lo decide el servidor, no el cliente.
    pedido.canalOrigen = tipoPedido === TipoPedidoOnline.MESA_QR
      ? CanalPedidoOnline.QR_MESA
      : tipoPedido === TipoPedidoOnline.TOTEM
        ? CanalPedidoOnline.TOTEM
        : CanalPedidoOnline.WEB;
    // MESA_QR y TOTEM: el pago es SIEMPRE en la caja física; el método queda EFECTIVO.
    pedido.metodoPago = tipoPedido === TipoPedidoOnline.MESA_QR || tipoPedido === TipoPedidoOnline.TOTEM
      ? MetodoPagoOnline.EFECTIVO
      : metodoPagoIn;
    // Con qué cuenta se cobra (null = la config de antes, sin cuentas cargadas).
    if (pagaOnline && tipoPedido !== TipoPedidoOnline.MESA_QR) pedido.formaPagoOnlineId = elegido?.formaId ?? null;
    // fechaProgramada no tiene UI ni flujo: se ignora (antes se guardaba sin validar).
    pedido.subtotal = subtotal;
    pedido.costoEnvio = costoEnvio;
    pedido.total = total;
    if (monedaId != null) pedido.moneda = { id: monedaId } as any;
    if (zona) pedido.zonaDelivery = zona;
    pedido.direccionEntrega = recortar(data?.direccionEntrega, 500);
    pedido.referenciaDireccion = recortar(data?.referenciaDireccion, 255);
    if (tipoPedido === TipoPedidoOnline.DELIVERY) {
      if (typeof data?.latitud === 'number') pedido.latitud = data.latitud;
      if (typeof data?.longitud === 'number') pedido.longitud = data.longitud;
    }
    pedido.notas = recortar(data?.notas, 500);
    if (pago) {
      pedido.pagoModalidad = pago.pagoModalidad;
      pedido.pagoMonedaId = pago.pagoMonedaId;
      pedido.vueltoPara = pago.vueltoPara;
      pedido.pagoCotizacion = pago.pagoCotizacion;
      pedido.pagoObservacion = pago.pagoObservacion;
    }
    pedido.items = itemsToSave;

    // El número (`count()+1`) puede colisionar con pedidos concurrentes (ej. un
    // grupo grande en una mesa mandando varios pedidos en segundos). Se reintenta
    // regenerando el número; tras N intentos se propaga el error real.
    let saved!: PedidoOnline;
    const guardar = async (): Promise<any> => {
      // F8b: con el candado del cliente tomado, el disponible que se mira es el definitivo: dos
      // pedidos simultáneos no pueden gastar el mismo crédito.
      if (pagaACuenta) {
        const cli = await dataSource.getRepository(Cliente).findOne({ where: { id: pedido.clienteId as number } });
        const est = await estadoCreditoCliente(dataSource.manager, cli);
        if (!est.habilitado) return { success: false, error: 'credito_no_habilitado' };
        if (est.disponible !== null && total > est.disponible + 1e-9) {
          return { success: false, error: 'credito_insuficiente', disponible: est.disponible };
        }
      }
      for (let intento = 1; ; intento++) {
        try {
          saved = await pedidoRepo().save(pedido);
          return null;
        } catch (e) {
          // Reintento concurrente con la misma clave: el índice único lo frena; se
          // devuelve el pedido que ganó la carrera en vez de duplicarlo.
          if (pedido.idempotencyKey) {
            const previo = await buscarPorIdemKey(pedido.idempotencyKey, cuenta, mesa);
            if (previo) return respuestaExistenteInvitado(previo, cuenta);
          }
          if (intento >= 6) throw e;
          pedido.numero = await siguienteNumero(pedidoRepo());
          if (totemCtx) {
            pedido.turno = await siguienteTurno(dataSource, totemCtx.totem.id, totemCtx.fechaTurno);
            pedido.nombreCliente = `T${pedido.turno} · ${totemCtx.nombre}`;
          }
        }
      }
    };
    const corte = pagaACuenta ? await withClienteLock(pedido.clienteId as number, guardar) : await guardar();
    if (corte) return corte;

    // Materialización automática (auto a cocina). Dos casos:
    // - MESA_QR: siempre. El cliente ya está sentado y el gate del cajero se
    //   aplicó al habilitar la mesa; pedirle otra aceptación no aporta nada.
    // - PICKUP/DELIVERY: sólo si el local activó `aceptacionAutomatica`. Por
    //   defecto está apagado y el pedido espera a que una persona lo mire, que
    //   es lo que evita cocinar algo que después hay que cancelar.
    // Best-effort en los dos casos: si no hay caja abierta o es ambiguo, el
    // pedido queda para la bandeja. Nunca falla el pedido por esto.
    if (pagaOnline) {
      const ini = await iniciarPagoPedido(dataSource, saved.id);
      if (!ini.success) {
        // Sin sesión de pago no hay nada cobrable: el pedido se cancela y el cliente puede
        // volver a pedir en efectivo.
        await pedidoRepo().update({ id: saved.id }, {
          estado: EstadoPedidoOnline.CANCELADO, motivoRechazo: 'No se pudo iniciar el pago con tarjeta.',
        } as any);
        return { success: false, error: 'pago_no_iniciado', detalle: (ini as any).error, numero: saved.numero };
      }
      return {
        success: true, numero: saved.numero, pedidoId: saved.id, estado: EstadoPedidoOnline.PENDIENTE_PAGO,
        subtotal, costoEnvio, total, ventaId: null, checkoutUrl: ini.checkoutUrl, pagoHosts: ini.hosts,
      };
    }

    let ventaId: number | null = null;
    // - TOTEM: por defecto NO (va a cocina cuando la caja lo cobra); solo si el
    //   tótem tiene `cocinaSinCobrar`, y siempre en la caja del tótem.
    const autoMaterializar = totemCtx
      ? totemCtx.totem.cocinaSinCobrar
      : (tipoPedido === TipoPedidoOnline.MESA_QR || cfg.aceptacionAutomatica);
    if (autoMaterializar) {
      try {
        const mat = await materializarPedidoOnlineEnVenta(
          dataSource, saved.id, totemCtx ? { cajaId: totemCtx.cajaId } : undefined,
        );
        ventaId = mat?.ventaId ?? null;
      } catch (e) {
        console.warn('[crear-pedido-online] auto-materialización falló:', (e as any)?.message || e);
        // F8b: un pedido a cuenta que no pudo generar su deuda no queda ACEPTADO colgado (reservando
        // crédito y con el cliente avisado): se rechaza con el motivo y el cliente elige otro pago.
        if (e instanceof CreditoTiendaError && saved.estado === EstadoPedidoOnline.ACEPTADO) {
          await pedidoRepo().createQueryBuilder().update(PedidoOnline)
            .set({ estado: EstadoPedidoOnline.RECHAZADO, motivoRechazo: 'NO SE PUDO CARGAR A TU CUENTA (CRÉDITO)' } as any)
            .where('id = :id AND venta_id IS NULL AND estado = :e', { id: saved.id, e: EstadoPedidoOnline.ACEPTADO })
            .execute();
          return { success: false, error: e.codigo };
        }
      }
    }

    // Ticket del cliente (best-effort: si la impresora falla, el turno igual se ve en pantalla).
    if (totemCtx) await imprimirTicketTotem(dataSource, saved.id);

    return {
      success: true,
      numero: saved.numero,
      pedidoId: saved.id,
      turno: saved.turno ?? null,
      // Si se materializó, el pedido ya está EN_PREPARACION (en cocina).
      estado: ventaId ? EstadoPedidoOnline.EN_PREPARACION : saved.estado,
      subtotal,
      costoEnvio,
      total,
      ventaId,
      // Solo invitado de mesa: se entrega una vez; con esto sigue su pedido sin cuenta.
      ...(seguimiento ? { seguimientoToken: seguimiento.token } : {}),
    };
  });

  // ============== MIS PEDIDOS (público, requiere cliente) ==============
  // Cuenta dada de baja: no sigue viendo pedidos con un token vigente (PLAN-tienda-online A1).
  const cuentaActiva = async (id: number): Promise<boolean> =>
    !!(await dataSource.getRepository(CuentaCliente).findOne({ where: { id, activo: true }, select: ['id'] }));

  ipcMain.handle('get-mis-pedidos-online', async (event: any) => {
    const customerId = event?._customerId;
    if (!customerId) return { success: false, error: 'no_autenticado' };
    if (!(await cuentaActiva(customerId))) return { success: false, error: 'cuenta_invalida' };
    const pedidos = await pedidoRepo().find({
      where: { cuentaCliente: { id: customerId } },
      relations: ['items'],
      order: { createdAt: 'DESC' },
      take: 30,
    });
    return { success: true, pedidos: pedidos.map(mapPedido) };
  });

  // ============== ESTADO DE UN PEDIDO (público, requiere cliente) ==============
  ipcMain.handle('get-pedido-online-estado', async (event: any, numero: string) => {
    const customerId = event?._customerId;
    if (!customerId) return { success: false, error: 'no_autenticado' };
    if (!(await cuentaActiva(customerId))) return { success: false, error: 'cuenta_invalida' };
    const pedido = await pedidoRepo().findOne({
      where: { numero, cuentaCliente: { id: customerId } },
      relations: ['items'],
    });
    if (!pedido) return { success: false, error: 'pedido_no_encontrado' };
    return { success: true, pedido: mapPedido(pedido) };
  });

  // ====== SEGUIMIENTO DEL INVITADO DE MESA (público, sin auth) ======
  // Solo con el token entregado al crear. Devuelve ese pedido y nada más (sin teléfono
  // ni dirección). Vence 24 h después de que el pedido llega a un estado final.
  ipcMain.handle('get-pedido-online-seguimiento', async (_event: any, token: string) => {
    const t = String(token || '').trim();
    if (!/^[A-Za-z0-9_-]{20,100}$/.test(t)) return { success: false, error: 'pedido_no_encontrado' };
    const pedido = await pedidoRepo().findOne({
      where: { seguimientoTokenHash: hashSeguimiento(t), cuentaCliente: IsNull() },
      relations: ['items'],
    });
    if (!pedido) return { success: false, error: 'pedido_no_encontrado' };
    if (ESTADOS_FINALES.includes(pedido.estado)) {
      const fin = new Date(pedido.fechaEntregado || pedido.updatedAt || pedido.createdAt).getTime();
      if (Date.now() - fin > SEGUIMIENTO_VIGENCIA_MS) return { success: false, error: 'seguimiento_vencido' };
    }
    const p = mapPedido(pedido);
    // El invitado de mesa no tiene cuenta: no puede pedir cancelaciones ni rearmar (lo hace el mozo).
    return { success: true, pedido: { ...p, direccionEntrega: null, acciones: { solicitarCancelacion: false, modificar: false, repetir: false, compartir: false } } };
  });

  // ====== CONTEXTO DE MESA POR TOKEN (público, sin auth) — canal MESA_QR ======
  // El storefront, al abrir /tienda?mesa=<token>, resuelve el nº de mesa y si el
  // autoservicio está habilitado. NO devuelve el token (el cliente ya lo tiene).
  ipcMain.handle('get-mesa-online-por-token', async (_event: any, token: string) => {
    const t = String(token || '').trim();
    if (!t) return { success: false, error: 'falta_mesa_token' };
    const mesa = await dataSource.getRepository(PdvMesa).findOne({ where: { qrToken: t } });
    if (!mesa || !mesa.activo) return { success: false, error: 'mesa_invalida' };
    const cfg = await getTiendaConfig(dataSource);
    return {
      success: true,
      mesaId: mesa.id,
      numero: mesa.numero,
      habilitada: !!mesa.autoservicioActivo && !!cfg.permiteMesa,
      permiteMesa: !!cfg.permiteMesa,
      nombreComercio: cfg.nombreComercio || null,
    };
  });

  // ====== COTIZAR ENVÍO POR UBICACIÓN (público, sin auth) ======
  // El checkout llama a esto mientras el cliente mueve el pin, para mostrarle el
  // costo ANTES de confirmar. Es sólo una previsualización: el precio que vale
  // es el que recalcula `crear-pedido-online` con la misma función.
  ipcMain.handle('cotizar-envio-online', async (_event: any, lat: number, lng: number) => {
    if (!esCoordenadaValida(lat, lng)) {
      return { success: false, error: 'coordenadas_invalidas' };
    }
    const zonas = await dataSource.getRepository(ZonaDelivery).find({
      where: { activa: true }, relations: ['precioDelivery'],
    });
    const conPoligono = zonas.filter((z) => !!z.poligono);
    if (!conPoligono.length) {
      // Todavía nadie dibujó las zonas: no se puede cotizar ni cobrar el envío,
      // así que no hay delivery por la tienda (PLAN-tienda-online A3).
      return { success: true, cubierto: false, sinZonasDefinidas: true, costoEnvio: 0, zona: null };
    }
    const zona = resolverZonaPorPunto(lat, lng, conPoligono as any) as ZonaDelivery | null;
    if (!zona) return { success: true, cubierto: false, costoEnvio: 0, zona: null };

    const valorCompartido = Number((zona as any).precioDelivery?.valor);
    const costoEnvio = Number.isFinite(valorCompartido) && (zona as any).precioDelivery
      ? valorCompartido
      : Number(zona.tarifa) || 0;
    return {
      success: true,
      cubierto: true,
      costoEnvio,
      montoMinimo: Number(zona.montoMinimo) || 0,
      zona: { id: zona.id, nombre: zona.nombre },
    };
  });

  // ====== PAGO ONLINE (F4): iniciar / reintentar y verificar (requiere el cliente dueño) ======
  const pedidoDelCliente = async (customerId: any, numero: any): Promise<PedidoOnline | null> => {
    if (!customerId || !(await cuentaActiva(customerId))) return null;
    const n = String(numero || '').trim();
    if (!/^[A-Za-z0-9-]{1,20}$/.test(n)) return null;
    return pedidoRepo().findOne({ where: { numero: n, cuentaCliente: { id: customerId } } });
  };
  // ====== F9: SOLICITAR CANCELACIÓN (el local la aprueba o rechaza desde la bandeja) ======
  ipcMain.handle('solicitar-cancelacion-pedido-online', async (event: any, numero: string, motivo?: string) => {
    const customerId = event?._customerId;
    const p = await pedidoDelCliente(customerId, numero);
    if (!p) return { success: false, error: 'pedido_no_encontrado' };
    if (!accionClientePermitida(customerId, String(event?._clientIp || ''))) return { success: false, error: 'demasiadas_solicitudes' };
    if (!accionesPedido(p as any).solicitarCancelacion) return { success: false, error: 'cancelacion_no_disponible', estado: p.estado };
    // Condicionado: dos toques seguidos (o una carrera con la bandeja) dejan una sola solicitud.
    const r = await pedidoRepo().createQueryBuilder().update(PedidoOnline)
      .set({ cancelacionSolicitadaEn: new Date(), cancelacionMotivo: limpiarMotivo(motivo) } as any)
      .where('id = :id AND cancelacion_solicitada_en IS NULL AND cancelacion_respuesta IS NULL AND estado IN (:...ok)',
        { id: p.id, ok: ESTADOS_CANCELABLES_CLIENTE })
      .execute();
    if (!r.affected) return { success: false, error: 'cancelacion_no_disponible' };
    const fresco = await pedidoRepo().findOne({ where: { id: p.id }, relations: ['items'] });
    return { success: true, pedido: mapPedido(fresco!) };
  });

  // ====== F9: MODIFICAR (cancela al instante y la tienda devuelve los productos al carrito) ======
  // Sólo mientras espera confirmación y sin nada armado detrás: sin venta, sin cobro online, sin
  // solicitud en manos del local. La condición va en el UPDATE: si en el medio el local lo
  // aceptó, la materialización (también condicionada) y esto no pueden ganar los dos.
  ipcMain.handle('modificar-pedido-online', async (event: any, numero: string) => {
    const customerId = event?._customerId;
    const p = await pedidoDelCliente(customerId, numero);
    if (!p) return { success: false, error: 'pedido_no_encontrado' };
    if (!accionClientePermitida(customerId, String(event?._clientIp || ''))) return { success: false, error: 'demasiadas_solicitudes' };
    if (!accionesPedido(p as any).modificar) return { success: false, error: 'modificar_no_disponible', estado: p.estado };
    const r = await pedidoRepo().createQueryBuilder().update(PedidoOnline)
      .set({ estado: EstadoPedidoOnline.CANCELADO, motivoRechazo: 'MODIFICADO POR EL CLIENTE' } as any)
      .where(`id = :id AND estado = :recibido AND venta_id IS NULL AND cancelacion_solicitada_en IS NULL
              AND cancelacion_respuesta IS NULL AND tipo_pedido <> :mesa
              AND (estado_pago IS NULL OR estado_pago NOT IN (:...pagos))`, {
        mesa: TipoPedidoOnline.MESA_QR,
        id: p.id, recibido: EstadoPedidoOnline.RECIBIDO,
        pagos: [EstadoPagoOnline.PAGADO, EstadoPagoOnline.PENDIENTE],
      })
      .execute();
    if (!r.affected) return { success: false, error: 'modificar_no_disponible' };
    const fresco = await pedidoRepo().findOne({ where: { id: p.id }, relations: ['items'] });
    return { success: true, pedido: mapPedido(fresco!) };
  });

  // Pago con QR (Pix): la imagen se arma acá desde el payload, así la tienda no carga nada de
  // terceros ni suma una librería. El payload va igual (botón «Copiar código Pix»).
  const conImagenQr = async (r: InicioPagoRespuesta): Promise<any> => {
    if (!r.success || r.tipo !== 'QR') return r;
    try {
      const imagen = await QRCode.toDataURL(r.qr.payload, { margin: 1, width: 320, errorCorrectionLevel: 'M' });
      return { ...r, qr: { ...r.qr, imagen } };
    } catch {
      return r;
    }
  };

  ipcMain.handle('iniciar-pago-pedido-online', async (event: any, numero: string, opciones?: any) => {
    const p = await pedidoDelCliente(event?._customerId, numero);
    if (!p) return { success: false, error: 'pedido_no_encontrado' };
    const r = await iniciarPagoPedido(dataSource, p.id, {
      nuevoIntento: !!opciones?.nuevoIntento,
      proveedor: typeof opciones?.proveedor === 'string' ? opciones.proveedor.slice(0, 20) : null,
      formaPagoOnlineId: Number(opciones?.formaPagoOnlineId) || null,
    });
    return conImagenQr(r);
  });
  ipcMain.handle('verificar-pago-pedido-online', async (event: any, numero: string) => {
    const p = await pedidoDelCliente(event?._customerId, numero);
    if (!p) return { success: false, error: 'pedido_no_encontrado' };
    const r = await verificarPagoPedido(dataSource, p.id, { minIntervaloMs: VERIFICAR_MIN_MS });
    if (r.recienPagado && r.aceptadoAutomatico) await materializarTrasPago(dataSource, p.id);
    const q = await pedidoRepo().findOne({ where: { id: p.id }, relations: ['items'] });
    return { success: true, pedido: q ? mapPedido(q) : null };
  });

  // ====== «Guardar mi tarjeta» y pago con un toque (PLAN-tienda-tarjeta-guardada) ======
  ipcMain.handle('get-tarjetas-guardadas-online', async (event: any) => {
    const customerId = event?._customerId;
    if (!customerId || !(await cuentaActiva(customerId))) return { success: false, error: 'no_autenticado' };
    return { success: true, ...(await listarTarjetas(dataSource, customerId)) };
  });
  ipcMain.handle('abrir-registro-tarjeta-online', async (event: any, opciones?: any) => {
    const customerId = event?._customerId;
    if (!customerId || !(await cuentaActiva(customerId))) return { success: false, error: 'no_autenticado' };
    return abrirCatastro(dataSource, customerId, { consentimiento: opciones?.consentimiento === true });
  });
  ipcMain.handle('confirmar-registro-tarjeta-online', async (event: any, ref: string) => {
    const customerId = event?._customerId;
    if (!customerId || !(await cuentaActiva(customerId))) return { success: false, error: 'no_autenticado' };
    return confirmarCatastro(dataSource, customerId, String(ref || '').slice(0, 60));
  });
  ipcMain.handle('quitar-tarjeta-guardada-online', async (event: any, id: number) => {
    const customerId = event?._customerId;
    if (!customerId || !(await cuentaActiva(customerId))) return { success: false, error: 'no_autenticado' };
    return quitarTarjeta(dataSource, customerId, Number(id));
  });
  ipcMain.handle('pagar-pedido-tarjeta-guardada-online', async (event: any, numero: string, tarjetaId: number) => {
    const p = await pedidoDelCliente(event?._customerId, numero);
    if (!p) return { success: false, error: 'pedido_no_encontrado' };
    const r = await pagarConTarjetaGuardada(dataSource, p.id, Number(event._customerId), Number(tarjetaId) || 0);
    if (r.recienPagado && r.aceptadoAutomatico) await materializarTrasPago(dataSource, p.id);
    if (!r.success) return { success: false, error: r.error };
    const q = await pedidoRepo().findOne({ where: { id: p.id }, relations: ['items'] });
    return { success: true, pendiente: !!r.pendiente, pedido: q ? mapPedido(q) : null };
  });

  // Aviso firmado del proveedor de pago (webhook). Lo llama la ruta `/pub/pagos/:proveedor/aviso`
  // (no va por /pub/rpc: el proveedor manda su propio formato a una URL fija). Si el pago quedó
  // confirmado y la tienda acepta sola, se manda a cocina igual que con la consulta.
  ipcMain.handle('pub-pago-aviso', async (_event: any, proveedorId: string, body: any) => {
    // Callback del catastro de dinelco (referencia `FRCR-…`): no es de un pedido.
    if (esAvisoCatastro(body)) return avisoCatastro(dataSource, String(proveedorId || ''), body, new Date(), String(_event?._clientIp || ''));
    const r = await procesarAvisoPago(dataSource, String(proveedorId || ''), body);
    if (r.pedidoId && r.resultado?.recienPagado && r.resultado.aceptadoAutomatico) await materializarTrasPago(dataSource, r.pedidoId);
    return { http: r.http, respuesta: r.respuesta };
  });

  // ---- Operaciones públicas ----
  registerPublicOperation('zonas.get', { channel: 'get-zonas-delivery-online', requiresAuth: false, description: 'Zonas de delivery activas.' });
  registerPublicOperation('monedas.get', { channel: 'get-monedas-tienda', requiresAuth: false, description: 'Monedas para ver la carta y pagar en efectivo (F8).' });
  registerPublicOperation('envio.cotizar', { channel: 'cotizar-envio-online', requiresAuth: false, description: 'Costo de envío para una ubicación del mapa.' });
  registerPublicOperation('mesa.get', { channel: 'get-mesa-online-por-token', requiresAuth: false, description: 'Contexto de una mesa por su token QR.' });
  // pedido.crear usa optionalAuth: MESA_QR admite invitado; PICKUP/DELIVERY exige
  // cliente (validado dentro del handler). Si viene token de cliente, se resuelve.
  registerPublicOperation('pedido.crear', { channel: 'crear-pedido-online', requiresAuth: false, optionalAuth: true, description: 'Crear un pedido online.' });
  registerPublicOperation('pedido.mis', { channel: 'get-mis-pedidos-online', requiresAuth: true, description: 'Mis pedidos.' });
  registerPublicOperation('pedido.seguimiento', { channel: 'get-pedido-online-seguimiento', requiresAuth: false, description: 'Estado del pedido del invitado de mesa por su token de seguimiento.' });
  registerPublicOperation('pedido.pago.iniciar', { channel: 'iniciar-pago-pedido-online', requiresAuth: true, description: 'Iniciar o reintentar el pago con tarjeta de un pedido propio.' });
  registerPublicOperation('pedido.pago.verificar', { channel: 'verificar-pago-pedido-online', requiresAuth: true, description: 'Consultar al proveedor el pago de un pedido propio.' });
  registerPublicOperation('tarjetas.listar', { channel: 'get-tarjetas-guardadas-online', requiresAuth: true, description: 'Mis tarjetas guardadas (sin datos de la tarjeta, solo marca y últimos dígitos).' });
  registerPublicOperation('tarjetas.registro.abrir', { channel: 'abrir-registro-tarjeta-online', requiresAuth: true, description: 'Abrir el catastro de dinelco para guardar una tarjeta.' });
  registerPublicOperation('tarjetas.registro.confirmar', { channel: 'confirmar-registro-tarjeta-online', requiresAuth: true, description: 'Confirmar con dinelco un catastro propio.' });
  registerPublicOperation('tarjetas.quitar', { channel: 'quitar-tarjeta-guardada-online', requiresAuth: true, description: 'Quitar una tarjeta guardada propia.' });
  registerPublicOperation('pedido.pago.tarjeta', { channel: 'pagar-pedido-tarjeta-guardada-online', requiresAuth: true, description: 'Pagar un pedido propio con una tarjeta guardada (un toque).' });
  registerPublicOperation('pedido.estado', { channel: 'get-pedido-online-estado', requiresAuth: true, description: 'Estado de un pedido por número.' });
  registerPublicOperation('pedido.cancelacion.solicitar', { channel: 'solicitar-cancelacion-pedido-online', requiresAuth: true, description: 'Pedir al local que cancele un pedido propio (F9).' });
  registerPublicOperation('pedido.modificar', { channel: 'modificar-pedido-online', requiresAuth: true, description: 'Cancelar un pedido propio sin confirmar para volver a armarlo (F9).' });
}

/**
 * Pedido recién pagado con aceptación automática: se materializa como cualquier pedido
 * aceptado. Si falla (sin caja), el pago queda PAGADO, el pedido ACEPTADO con el error
 * visible en la bandeja y se avisa al personal (PLAN-tienda-online F4 §9).
 */
export async function materializarTrasPago(dataSource: DataSource, pedidoId: number): Promise<void> {
  try {
    const mat = await materializarPedidoOnlineEnVenta(dataSource, pedidoId);
    if (mat?.ventaId) return;
    throw new Error((mat as any)?.error || 'sin venta');
  } catch (e: any) {
    console.warn('[pagos-online] pedido pagado sin materializar:', e?.message || e);
    const p = await dataSource.getRepository(PedidoOnline).findOne({ where: { id: pedidoId } });
    try {
      const { dispatchEvento } = await import('../services/notificacion.service');
      await dispatchEvento('TIENDA_PAGO_ONLINE', {
        asunto: 'Tienda online: pedido pagado sin venta',
        texto: `Pedido ${p?.numero ?? pedidoId} pagado con tarjeta y aceptado, pero no se pudo cargar la venta (${e?.message || e}). Abrí caja y usá «Enviar a cocina» en Pedidos online.`,
        dedupeKey: `sin-venta-${pedidoId}`,
      });
    } catch { /* el aviso es best-effort */ }
  }
}

const ESTADOS_FINALES: string[] = [
  EstadoPedidoOnline.ENTREGADO, EstadoPedidoOnline.RECHAZADO, EstadoPedidoOnline.CANCELADO,
];
const SEGUIMIENTO_VIGENCIA_MS = 24 * 60 * 60 * 1000;

function mapPedido(p: PedidoOnline): any {
  return {
    id: p.id,
    numero: p.numero,
    estado: p.estado,
    tipoPedido: p.tipoPedido,
    formaPagoOnlineId: p.formaPagoOnlineId ?? null,
    subtotal: Number(p.subtotal),
    costoEnvio: Number(p.costoEnvio),
    total: Number(p.total),
    direccionEntrega: p.direccionEntrega ?? null,
    notas: p.notas ?? null,
    // El cliente ve por qué el local no tomó su pedido (PLAN-tienda-online M6).
    motivoRechazo: p.motivoRechazo ?? null,
    metodoPago: p.metodoPago,
    // F9: solicitud de cancelación y lo que puede hacer el cliente (lo decide el servidor).
    cancelacionSolicitadaEn: p.cancelacionSolicitadaEn ?? null,
    cancelacionMotivo: p.cancelacionMotivo ?? null,
    cancelacionRespuesta: p.cancelacionRespuesta ?? null,
    acciones: accionesPedido(p as any),
    // F8: lo que el cliente eligió (para «Mis pedidos»); sin datos internos.
    pagoModalidad: p.pagoModalidad ?? null,
    pagoMonedaId: p.pagoMonedaId ?? null,
    vueltoPara: p.vueltoPara != null ? Number(p.vueltoPara) : null,
    pagoObservacion: p.pagoObservacion ?? null,
    // F4: estado del pago con tarjeta (null en efectivo). El detalle interno no se expone.
    estadoPago: p.estadoPago ?? null,
    pagoMonto: p.pagoMonto != null ? Number(p.pagoMonto) : null,
    createdAt: p.createdAt,
    fechaAceptado: p.fechaAceptado ?? null,
    fechaListo: p.fechaListo ?? null,
    fechaEntregado: p.fechaEntregado ?? null,
    items: (p.items || []).map((it) => ({
      // F9: para «Repetir pedido» (la tienda rearma la línea contra la carta vigente).
      productoId: it.productoId,
      presentacionId: it.presentacionId ?? null,
      nombreProducto: it.nombreProducto,
      nombrePresentacion: it.nombrePresentacion ?? null,
      cantidad: Number(it.cantidad),
      precioUnitario: Number(it.precioUnitario),
      subtotal: Number(it.subtotal),
      personalizacion: it.personalizacion ? safeParse(it.personalizacion) : null,
    })),
  };
}

function safeParse(s: string): any {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
