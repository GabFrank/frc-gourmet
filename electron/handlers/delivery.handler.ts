/**
 * Handlers del módulo de Delivery del PdV.
 *
 * POR QUÉ ESTE ARCHIVO EXISTE
 *
 * Hasta ahora el delivery se operaba con los CRUD genéricos de
 * `ventas.handler.ts` (`createDelivery` / `updateDelivery`), que son un
 * `repo.merge(entity, data)` sin validación. Toda la lógica de negocio —qué
 * transición de estado es legal, qué fechas limpiar, qué pasa con la venta al
 * cancelar— vivía en `delivery-dialog.component.ts`, es decir en el renderer.
 *
 * Eso es un problema real y no estético: `/api/rpc` es **default-allow**, así
 * que cualquier cliente con un JWT de `VENTAS_PDV` podía saltar de ABIERTO a
 * ENTREGADO, escribir un estado inexistente o falsear los timestamps. Y la
 * cancelación eran tres llamadas sueltas que podían fallar por la mitad y dejar
 * el delivery CANCELADO con la venta viva y cobrable.
 *
 * Acá la máquina de estados es del backend y las operaciones que tocan dinero
 * son transaccionales.
 *
 * Ver docs/DIAGNOSTICO-DELIVERY.md.
 */

import { ipcMain } from 'electron';
import { Brackets, DataSource, EntityManager, In } from 'typeorm';

import { Delivery, DeliveryEstado, DeliveryModo } from '../../src/app/database/entities/ventas/delivery.entity';
import { PrecioDelivery } from '../../src/app/database/entities/ventas/precio-delivery.entity';
import { Venta, VentaEstado } from '../../src/app/database/entities/ventas/venta.entity';
import { EstadoVentaItem, VentaItem } from '../../src/app/database/entities/ventas/venta-item.entity';
import { PagoDetalle, TipoDetalle } from '../../src/app/database/entities/compras/pago-detalle.entity';
import { CajaEstado } from '../../src/app/database/entities/financiero/caja.entity';
import { PdvConfig } from '../../src/app/database/entities/ventas/pdv-config.entity';
import { assertCajaAbierta } from '../utils/caja-abierta.utils';
import { Funcionario } from '../../src/app/database/entities/rrhh/funcionario.entity';
import { Usuario } from '../../src/app/database/entities/personas/usuario.entity';
import { ensurePermission } from '../utils/auth.utils';
import { setEntityUserTracking } from '../utils/entity.utils';
import { crearDeliveryEnTx } from '../utils/delivery-alta.utils';
import { resolveRequestDeviceId } from '../utils/current-device.utils';
import {
  cancelarVentaCompletaEnTx,
  verificarVentaCancelable,
} from '../utils/venta-reversa.utils';
import { printDeliveryTicketInternal } from './documentos-tickets.handler';
import { getEstadoCobroVentaInternal } from './ventas.handler';
import { PedidoOnline } from '../../src/app/database/entities/pedidos-online/pedido-online.entity';
import { PEDIDO_POR_ESTADO_DELIVERY, sincronizarPedidosOnline } from '../utils/pedido-online-sync.utils';
import { decisionNoDevuelve, normalizarDecisionPagoOError, PagoDecidido, PERM_PAGO_NO_DEVOLVER } from '../utils/decision-pago-online.utils';
import { registrarDecisionesPago } from '../services/pagos-online/pagos-online.service';
import { monedasParaResumen, resumenPago } from '../utils/pago-pedido.utils';
import { TipoPedidoOnline } from '../../src/app/database/entities/pedidos-online/pedido-online.enums';
import { resumenPedidoWeb } from '../utils/pedido-acciones.utils';
import { trasEditarVenta, ventaIdDeDelivery, verificarEdicionVentaConDeuda } from '../utils/deuda-venta.utils';
/**
 * Columnas de la `Persona` del **`Funcionario`** repartidor que este canal publica.
 *
 * Deliberadamente NO es `COLUMNAS_PERSONA_PUBLICA` de
 * `select-usuario-publico.util.ts`: esa lista describe la `Persona` de un
 * `Usuario` y el día que necesite un campo más (el plan ya discute conservar
 * `documento` para facturación), este canal empezaría a publicar ese campo **del
 * repartidor** sin que nadie toque este archivo — y el documento del repartidor
 * es justo uno de los que este canal dejó de exponer.
 */
const COLUMNAS_PERSONA_REPARTIDOR = ['id', 'nombre', 'apellido'] as const;

/**
 * Transiciones legales del delivery.
 *
 * CANCELADO no figura como destino a propósito: cancelar mueve plata (revierte
 * el cobro, el stock y la cuenta por cobrar) y tiene su propio handler con su
 * propio permiso. Tampoco figura como origen: **cancelar es terminal**.
 *
 * Reabrir un delivery cancelado era posible antes y estaba roto de raíz: la
 * reapertura ponía la venta en ABIERTA con el comentario "el stock se
 * re-procesará cuando la venta se finalice nuevamente", que no es cierto —
 * `revertirStockVenta` desactiva los `StockMovimiento` y nada los reactiva. Si
 * el cliente vuelve a pedir, se crea un delivery nuevo.
 */
const TRANSICIONES: Record<DeliveryEstado, DeliveryEstado[]> = {
  [DeliveryEstado.ABIERTO]: [DeliveryEstado.PARA_ENTREGA, DeliveryEstado.EN_CAMINO],
  [DeliveryEstado.PARA_ENTREGA]: [DeliveryEstado.EN_CAMINO, DeliveryEstado.ABIERTO],
  [DeliveryEstado.EN_CAMINO]: [DeliveryEstado.ENTREGADO, DeliveryEstado.PARA_ENTREGA],
  // Corrección de un click errado: la venta sigue CONCLUIDA, no se mueve plata.
  [DeliveryEstado.ENTREGADO]: [DeliveryEstado.EN_CAMINO],
  [DeliveryEstado.CANCELADO]: [],
};

/**
 * Un retiro no sale a ningún lado, así que `EN_CAMINO` no existe para él:
 * ABIERTO → PARA_ENTREGA (pronto en el mostrador) → ENTREGADO (se lo llevó).
 * Dejarlo pasar por EN_CAMINO sería ofrecer un estado que no significa nada y
 * que además dispara el candado del repartidor.
 */
const TRANSICIONES_RETIRO: Record<DeliveryEstado, DeliveryEstado[]> = {
  [DeliveryEstado.ABIERTO]: [DeliveryEstado.PARA_ENTREGA, DeliveryEstado.ENTREGADO],
  [DeliveryEstado.PARA_ENTREGA]: [DeliveryEstado.ENTREGADO, DeliveryEstado.ABIERTO],
  // Un retiro sólo llega a EN_CAMINO por conversión: es un reparto que ya
  // había salido y que el cliente terminó pasando a buscar. Ofrecerle
  // PARA_ENTREGA —igual que a un delivery— es lo que permite reflejar que el
  // repartidor dio la vuelta y el pedido volvió al mostrador. Sin esto, la
  // conversión le sacaba la única salida hacia atrás que tenía.
  [DeliveryEstado.EN_CAMINO]: [DeliveryEstado.ENTREGADO, DeliveryEstado.PARA_ENTREGA],
  [DeliveryEstado.ENTREGADO]: [DeliveryEstado.PARA_ENTREGA],
  [DeliveryEstado.CANCELADO]: [],
};

/** La tabla que rige según el modo. */
export function transicionesDe(modo?: string): Record<DeliveryEstado, DeliveryEstado[]> {
  return modo === 'RETIRO' ? TRANSICIONES_RETIRO : TRANSICIONES;
}

/** Estados en los que el delivery sigue vivo (no terminal). */
export const ESTADOS_DELIVERY_PENDIENTES = [
  DeliveryEstado.ABIERTO,
  DeliveryEstado.PARA_ENTREGA,
  DeliveryEstado.EN_CAMINO,
];

/** Campo de fecha que corresponde a cada estado. */
const FECHA_POR_ESTADO: Partial<Record<DeliveryEstado, keyof Delivery>> = {
  [DeliveryEstado.ABIERTO]: 'fechaAbierto',
  [DeliveryEstado.PARA_ENTREGA]: 'fechaParaEntrega',
  [DeliveryEstado.EN_CAMINO]: 'fechaEnCamino',
  [DeliveryEstado.ENTREGADO]: 'fechaEntregado',
};

/** Orden del avance, para saber qué timestamps quedan "por delante". */
const ORDEN_ESTADOS: DeliveryEstado[] = [
  DeliveryEstado.ABIERTO,
  DeliveryEstado.PARA_ENTREGA,
  DeliveryEstado.EN_CAMINO,
  DeliveryEstado.ENTREGADO,
];

async function getConfig(dataSource: DataSource): Promise<PdvConfig | null> {
  return await dataSource.getRepository(PdvConfig).findOne({ where: {} });
}

/**
 * Toma el lock de escritura sobre la fila del delivery, dentro de la
 * transacción del llamador.
 *
 * POR QUÉ ES UN `SELECT ... FOR UPDATE` A MANO Y NO `findOne({ lock })`
 *
 * El lock pesimista de TypeORM y las `relations` no conviven: la búsqueda con
 * relaciones arma LEFT JOINs y Postgres rechaza `FOR UPDATE` sobre el lado
 * anulable de un outer join. `delivery-cambiar-estado` puede usar
 * `findOne({ lock })` porque no carga ninguna relación; los handlers que sí
 * las necesitan usan esto y después leen normal — la fila ya está tomada.
 *
 * En SQLite no hace nada: la escritura serializa la base entera.
 */
async function lockDelivery(
  manager: EntityManager,
  dataSource: DataSource,
  id: number,
): Promise<void> {
  if (dataSource.options.type !== 'postgres') return;
  await manager.query('SELECT id FROM deliveries WHERE id = $1 FOR UPDATE', [id]);
}

/**
 * Monto del envío para una zona. Devuelve `null` para "sin cargo".
 *
 * `PrecioDelivery.valor` es `decimal`: en Postgres llega como **string** (no hay
 * `pg.types.setTypeParser(1700)` en el repo), así que el `Number()` no es
 * decorativo — sin él el monto se concatena en vez de sumarse.
 */
async function resolverCostoDelivery(
  dataSource: DataSource,
  precioDeliveryId: number | null | undefined,
): Promise<number | null> {
  if (!precioDeliveryId) return null;
  const precio = await dataSource.getRepository(PrecioDelivery).findOneBy({ id: precioDeliveryId });
  if (!precio) throw new Error(`Zona de delivery ${precioDeliveryId} no encontrada`);
  const valor = Number(precio.valor);
  return Number.isFinite(valor) ? valor : null;
}

/** Normaliza a UPPERCASE, devolviendo null para el string vacío. */
function upper(v: unknown): string | null {
  const s = String(v ?? '').trim();
  return s ? s.toUpperCase() : null;
}

export function registerDeliveryHandlers(
  dataSource: DataSource,
  getCurrentUser: () => Usuario | null,
): void {
  // ─── Lectura ────────────────────────────────────────────────────────────

  /**
   * Lista para el diálogo del PdV.
   *
   * Trae los deliveries de la caja indicada MÁS los que siguen vivos en
   * cualquier otra caja (configurable). Antes se filtraba sólo por
   * `venta.caja_id`, así que un delivery EN_CAMINO sin cobrar desaparecía de la
   * pantalla al cerrar la caja: no había forma de verlo, cobrarlo ni cerrarlo.
   */
  /** Lo mínimo del cliente que necesita el diálogo de cobro (crédito, saldo, límite, nombre). */
  const clienteParaCobro = (c: any) => c?.id ? {
    id: c.id,
    razon_social: c.razon_social ?? null,
    ruc: c.ruc ?? null,
    credito: !!c.credito,
    limite_credito: c.limite_credito ?? 0,
    saldoActual: c.saldoActual ?? 0,
    persona: c.persona ? { id: c.persona.id, nombre: c.persona.nombre, apellido: c.persona.apellido } : null,
  } : null;

  /**
   * ¿La venta ya tiene algo cobrado? Un ítem con cobertura (cobro parcial por
   * ítems) o una línea de pago activa en su pago.
   */
  const ventaTieneCobros = async (manager: EntityManager, ventaId: number): Promise<boolean> => {
    const cubierto = await manager.getRepository(VentaItem).createQueryBuilder('vi')
      .where('vi.venta_id = :ventaId', { ventaId })
      .andWhere('vi.estado = :activo', { activo: EstadoVentaItem.ACTIVO })
      .andWhere('vi.monto_cubierto > 0.5')
      .getCount();
    if (cubierto > 0) return true;
    const pagado = await manager.getRepository(PagoDetalle).createQueryBuilder('pd')
      .innerJoin(Venta, 'v', 'v.pago_id = pd.pago_id')
      .where('v.id = :ventaId', { ventaId })
      .andWhere('pd.activo = :activo', { activo: true })
      .andWhere('pd.tipo = :tipo', { tipo: TipoDetalle.PAGO })
      .getCount();
    return pagado > 0;
  };

  ipcMain.handle('delivery-listar-pdv', async (_event: any, cajaId: number, filtros?: any) => {
    const config = await getConfig(dataSource);
    const pageSize = Number(filtros?.pageSize) || config?.deliveryPageSize || 20;
    const page = Number(filtros?.page) || 1;
    const incluirOtrasCajas = filtros?.incluirOtrasCajas ?? config?.deliveryMostrarPendientesOtrasCajas ?? true;

    const qb = dataSource.getRepository(Venta).createQueryBuilder('venta')
      .innerJoinAndSelect('venta.delivery', 'delivery')
      .leftJoinAndSelect('delivery.precioDelivery', 'precioDelivery')
      .leftJoinAndSelect('delivery.cliente', 'cliente')
      // ⚠️ Ni el cliente ni el repartidor van con `leftJoinAndSelect`.
      //
      // `Funcionario` arrastra `salarioBase`, `valorJornal`, `numeroIps` y
      // `cuentaBancariaPropia`: hidratarlo publicaba el **sueldo y la cuenta
      // bancaria** de cada repartidor cada vez que el PdV abre el diálogo de
      // delivery, sobre un canal que `/api/rpc` sirve default-allow. Es la
      // misma lección que `getVentasByDateRange` ya había aprendido
      // (`ventas.handler.ts`, sesión 2026-08-28).
      //
      // De la `Persona` del cliente se conservan nombre, apellido, documento y
      // **dirección**: la dirección la usa `convertir-modo-delivery-dialog`
      // como fallback cuando el reparto no trae la suya. Teléfono, email y
      // fecha de nacimiento no los usa nadie.
      .leftJoin('cliente.persona', 'persona')
      .addSelect(['persona.id', 'persona.nombre', 'persona.apellido', 'persona.documento', 'persona.direccion'])
      .leftJoin('delivery.entregadoPorFuncionario', 'repartidor')
      .leftJoin('repartidor.persona', 'repartidorPersona')
      .addSelect(['repartidor.id', ...COLUMNAS_PERSONA_REPARTIDOR.map((c) => `repartidorPersona.${c}`)])
      .leftJoinAndSelect('venta.items', 'items')
      .leftJoinAndSelect('venta.pago', 'pago')
      // Sólo el id y el estado: alcanza para marcar los deliveries de otro
      // turno y los de una caja ya cerrada (que sólo se pueden cancelar, Q1),
      // y evita arrastrar la caja entera —con su `createdBy`— por cada fila.
      .leftJoin('venta.caja', 'caja')
      .addSelect(['caja.id', 'caja.estado']);

    if (incluirOtrasCajas) {
      qb.where('(venta.caja_id = :cajaId OR delivery.estado IN (:...pendientes))', {
        cajaId,
        pendientes: ESTADOS_DELIVERY_PENDIENTES,
      });
    } else {
      qb.where('venta.caja_id = :cajaId', { cajaId });
    }

    // Estado: `estados` (varios) tiene prioridad; `estado` (uno solo) sigue aceptándose.
    const estadosFiltro: string[] = Array.isArray(filtros?.estados)
      ? filtros.estados.map((e: any) => String(e).trim().toUpperCase()).filter(Boolean)
      : [];
    if (estadosFiltro.length) {
      qb.andWhere('delivery.estado IN (:...estadosFiltro)', { estadosFiltro });
    } else if (filtros?.estado) {
      qb.andWhere('delivery.estado = :estado', { estado: filtros.estado });
    }

    // Texto libre: número del delivery (N° 8 / 8), número del pedido web (PO-000040),
    // nombre o teléfono del reparto, o nombre/apellido de la persona del cliente.
    const texto = String(filtros?.texto ?? '').trim().toUpperCase();
    if (texto) {
      const like = `%${texto.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
      const soloDigitos = texto.replace(/^N?°?\s*/, '');
      const idNumerico = /^\d+$/.test(soloDigitos) ? Number(soloDigitos) : null;
      qb.andWhere(
        new Brackets((w) => {
          w.where("UPPER(COALESCE(delivery.nombre, '')) LIKE :txt ESCAPE '\\'", { txt: like })
            .orWhere("UPPER(COALESCE(delivery.telefono, '')) LIKE :txt ESCAPE '\\'")
            .orWhere("UPPER(COALESCE(persona.nombre, '')) LIKE :txt ESCAPE '\\'")
            .orWhere("UPPER(COALESCE(persona.apellido, '')) LIKE :txt ESCAPE '\\'")
            .orWhere(
              `EXISTS (SELECT 1 FROM pedidos_online po WHERE po.delivery_id = delivery.id AND UPPER(po.numero) LIKE :txt ESCAPE '\\')`,
            );
          if (idNumerico != null) w.orWhere('delivery.id = :txtId', { txtId: idNumerico });
        }),
      );
    }

    const entregadorId = Number(filtros?.entregadorId);
    if (Number.isFinite(entregadorId) && entregadorId > 0) {
      qb.andWhere('repartidor.id = :entregadorId', { entregadorId });
    }

    // Rango de hora de apertura del delivery (fechas completas ISO; el diálogo las ancla a la caja).
    const desde = filtros?.desde ? new Date(filtros.desde) : null;
    if (desde && !isNaN(desde.getTime())) qb.andWhere('delivery.fechaAbierto >= :desde', { desde });
    const hasta = filtros?.hasta ? new Date(filtros.hasta) : null;
    if (hasta && !isNaN(hasta.getTime())) qb.andWhere('delivery.fechaAbierto <= :hasta', { hasta });

    // Propiedad de la entidad, no nombre de columna: con `skip`/`take` TypeORM
    // reescribe el ORDER BY contra el mapa de columnas y con el nombre crudo
    // revienta ("Cannot read properties of undefined (reading 'databaseName')").
    qb.orderBy('delivery.fechaAbierto', 'DESC')
      .skip((page - 1) * pageSize)
      .take(pageSize);

    const [ventas, total] = await qb.getManyAndCount();

    // F8: cómo dijo el cliente de la tienda que va a pagar, para mostrarlo y precargar el
    // cobro (sin cobrar nada). Una consulta para toda la página; un delivery del PdV no tiene.
    const ids = ventas.map((v) => (v.delivery as any)?.id).filter((x) => x != null);
    const pedidosWeb = ids.length
      ? await dataSource.getRepository(PedidoOnline).find({ where: { deliveryId: In(ids) } as any })
      : [];
    const monedasPago = pedidosWeb.length ? await monedasParaResumen(dataSource) : [];
    const pagoPorDelivery = new Map(pedidosWeb.map((p: any) => [p.deliveryId, {
      metodoPago: p.metodoPago,
      pagoMonedaId: p.pagoMonedaId ?? null,
      vueltoPara: p.vueltoPara != null ? Number(p.vueltoPara) : null,
      resumen: resumenPago(p, monedasPago),
      observacion: p.pagoObservacion ?? null,
    }]));
    // F10: el pedido web detrás de cada fila, para que el diálogo use el MISMO número que ve el
    // cliente (PO-…) y pueda atender lo que la bandeja atendía (cancelación pedida, devolución).
    // Sólo lo que la pantalla usa: nada del cliente que no esté ya en el delivery.
    const webPorDelivery = new Map(pedidosWeb.map((p: any) => [p.deliveryId, resumenPedidoWeb(p)]));

    const data = ventas.map((venta) => ({
      ...(venta.delivery as any),
      // Marca para la UI: este delivery viene de un turno anterior.
      otraCaja: Number((venta.caja as any)?.id ?? cajaId) !== Number(cajaId),
      // Q1: la caja de esta venta ya se cerró, así que el backend rechaza
      // cobrarla (`CAJA_CERRADA`). La fila se sigue viendo —y se puede
      // cancelar—, pero el diálogo esconde el cobro en vez de dejar que el
      // cajero lo descubra recién al confirmar el pago.
      // M8: cualquier estado distinto de ABIERTO (CERRADO o CANCELADO) es no
      // operable: el guard del backend compara `!== ABIERTO`.
      cajaCerrada: !!(venta.caja as any)?.estado && String((venta.caja as any).estado) !== CajaEstado.ABIERTO,
      venta: {
        id: venta.id,
        estado: venta.estado,
        items: venta.items,
        pago: venta.pago,
        costoDelivery: venta.costoDelivery == null ? null : Number(venta.costoDelivery),
        // Para el chip de canal de la lista: distingue el reparto que cargó el
        // cajero del que entró por la tienda online.
        canalOrigen: (venta as any).canalOrigen ?? 'LOCAL',
        // El diálogo de cobro lee `venta.cliente` para habilitar el crédito: sin
        // esto, un delivery de un cliente con crédito no se podía cobrar a
        // crédito desde la lista. Solo lo que ese diálogo usa.
        cliente: clienteParaCobro((venta.delivery as any)?.cliente),
      },
      pagoPrevisto: pagoPorDelivery.get((venta.delivery as any)?.id) || null,
      pedidoWeb: webPorDelivery.get((venta.delivery as any)?.id) || null,
    }));

    return { data, total };
  });

  /** Funcionarios elegibles como repartidor (activos, sin fecha de egreso). */
  ipcMain.handle('delivery-listar-repartidores', async () => {
    const funcionarios = await dataSource.getRepository(Funcionario).find({
      where: { activo: true },
      relations: ['persona', 'cargo'],
    });
    return funcionarios
      .filter((f) => !f.fechaEgreso)
      .map((f) => ({
        id: f.id,
        nombre: (f.persona as any)?.nombre || `FUNCIONARIO #${f.id}`,
        cargo: (f.cargo as any)?.nombre || null,
      }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre));
  });

  // ─── Alta ───────────────────────────────────────────────────────────────

  /**
   * Crea el delivery y su venta en UNA transacción.
   *
   * Antes eran dos llamadas desde el renderer (`createDelivery` y luego
   * `createVenta`). Si la segunda fallaba quedaba un `Delivery` sin venta, y
   * como la lista se arma partiendo de `Venta`, era un registro invisible e
   * inalcanzable para siempre.
   */
  ipcMain.handle('delivery-crear', async (_event: any, payload: any) => {
    await ensurePermission(dataSource, getCurrentUser, 'VENTAS_PDV');
    const config = await getConfig(dataSource);
    const usuarioId = getCurrentUser()?.id;

    const telefono = String(payload?.telefono ?? '').trim();
    const minDigitos = config?.deliveryTelefonoMinDigitos ?? 4;
    if (telefono.length < minDigitos) {
      throw new Error(`El teléfono debe tener al menos ${minDigitos} dígitos.`);
    }
    // El cajero no sabe de antemano si el cliente va a pedir envío o pasar a
    // buscarlo, así que el alta es la misma y el modo se elige en el form.
    const esRetiro = String(payload?.modo ?? '').toUpperCase() === 'RETIRO';

    // En un retiro el nombre reemplaza a la dirección como dato imprescindible:
    // es lo que permite encontrar la bolsa entre otras cinco en el mostrador.
    if (esRetiro && !String(payload?.nombre ?? '').trim()) {
      throw new Error('El nombre del cliente es obligatorio para un retiro.');
    }

    // Dirección y costo de envío no existen en un retiro: exigir la primera
    // sería pedir un dato que nadie va a usar.
    const direccion = esRetiro ? undefined : upper(payload?.direccion);
    if (!esRetiro && config?.deliveryRequiereDireccion && !direccion) {
      throw new Error('La dirección de entrega es obligatoria.');
    }
    if (!payload?.cajaId) throw new Error('No hay una caja abierta para registrar el delivery.');

    const precioDeliveryId = esRetiro ? null : payload?.precioDeliveryId;
    const costoDelivery = esRetiro ? 0 : await resolverCostoDelivery(dataSource, precioDeliveryId);

    const resultado = await dataSource.transaction(async (manager) => {
      // Invariante de caja: el delivery abre una venta, y una venta nueva no
      // entra a una caja cerrada. Dentro de la transacción para que no se cuele
      // uno que empezó milisegundos antes del cierre.
      await assertCajaAbierta(manager, payload.cajaId, { lock: 'read', contexto: 'delivery-crear' });

      const deliveryGuardado = await crearDeliveryEnTx(manager, dataSource, {
        precioDeliveryId,
        clienteId: payload?.clienteId,
        nombre: payload?.nombre,
        telefono,
        direccion,
        observacion: payload?.observacion,
        modo: esRetiro ? DeliveryModo.RETIRO : DeliveryModo.DELIVERY,
        cobroAnticipado: payload?.cobroAnticipado ?? config?.deliveryCobroAnticipadoDefault,
      }, usuarioId);

      const venta = manager.getRepository(Venta).create({
        estado: VentaEstado.ABIERTA,
        caja: { id: payload.cajaId } as any,
        delivery: deliveryGuardado,
        cliente: payload?.clienteId ? ({ id: payload.clienteId } as any) : undefined,
        nombreCliente: upper(payload?.nombre) ?? undefined,
        costoDelivery,
      });
      await setEntityUserTracking(dataSource, venta, usuarioId, false);
      const ventaGuardada = await manager.save(Venta, venta);

      return { delivery: deliveryGuardado, venta: ventaGuardada };
    });

    if (config?.deliveryAutoImprimirAlCrear) {
      dispararImpresion(
        dataSource,
        resultado.delivery.id,
        'delivery-crear',
        resolveRequestDeviceId(_event) ?? undefined,
      );
    }

    return resultado;
  });

  // ─── Datos del pedido ───────────────────────────────────────────────────

  /**
   * Actualiza los datos del delivery (cliente, dirección, zona, observación).
   *
   * Si cambia la zona de entrega, **sincroniza `venta.costoDelivery`**. Antes el
   * diálogo mostraba un aviso ("el cambio de precio puede afectar el valor de
   * cobro final") que describía un comportamiento que no existía: cambiar la
   * zona no impactaba en ningún total.
   */
  ipcMain.handle('delivery-actualizar-datos', async (_event: any, id: number, payload: any) => {
    await ensurePermission(dataSource, getCurrentUser, 'VENTAS_PDV');
    const config = await getConfig(dataSource);
    const usuarioId = getCurrentUser()?.id;

    // Todo dentro de la transacción y detrás del lock. Antes la lectura del
    // delivery vivía afuera y el `manager.save(Delivery, delivery)` de abajo
    // persistía la entidad ENTERA tal como se había leído — incluido `modo`.
    // Mientras el modo era inmutable eso no se notaba; desde que
    // `delivery-convertir-modo` existe, editar los datos en paralelo a una
    // conversión revertía la conversión en silencio y dejaba
    // `venta.costoDelivery` (que la conversión sí había cambiado) apuntando al
    // modo equivocado.
    // Venta a cuenta (pedido web): con cobros no se edita; si no, la deuda sigue al envío nuevo.
    const ventaIdDeuda = await ventaIdDeDelivery(dataSource, id);
    await verificarEdicionVentaConDeuda(dataSource, ventaIdDeuda);
    const actualizado = await dataSource.transaction(async (manager) => {
      await lockDelivery(manager, dataSource, id);

      const delivery = await manager.getRepository(Delivery).findOne({
        where: { id },
        relations: ['precioDelivery'],
      });
      if (!delivery) throw new Error(`Delivery ${id} no encontrado`);
      if (delivery.estado === DeliveryEstado.CANCELADO || delivery.estado === DeliveryEstado.ENTREGADO) {
        throw new Error(`No se pueden editar los datos de un delivery ${delivery.estado}.`);
      }

      const esRetiro = (delivery as any).modo === DeliveryModo.RETIRO;
      const direccion = upper(payload?.direccion);
      // El candado de la dirección es sobre el reparto: en un retiro no hay a
      // dónde llevar nada, y el nombre ya cumple el papel de identificar el
      // pedido. Sin este guard, una instalación con
      // `deliveryRequiereDireccion = true` no podía editar NINGÚN retiro.
      if (!esRetiro && config?.deliveryRequiereDireccion && !direccion) {
        throw new Error('La dirección de entrega es obligatoria.');
      }

      const venta = await manager.getRepository(Venta).findOne({
        where: { delivery: { id } },
      });

      const zonaCambia = Object.prototype.hasOwnProperty.call(payload ?? {}, 'precioDeliveryId')
        && Number(payload.precioDeliveryId ?? 0) !== Number(delivery.precioDelivery?.id ?? 0);

      if (zonaCambia && esRetiro) {
        throw new Error('Un pedido para retirar no tiene zona de entrega. Convertilo a delivery primero.');
      }
      if (zonaCambia && venta && venta.estado !== VentaEstado.ABIERTA) {
        throw new Error(
          `La venta de este delivery ya está ${venta.estado}: no se puede cambiar la zona de entrega sin anular el cobro.`,
        );
      }

      const costoDelivery = zonaCambia
        ? await resolverCostoDelivery(dataSource, payload.precioDeliveryId)
        : undefined;

      // El nombre CAE AL QUE YA TENÍA si el payload no trae uno, y en un retiro
      // además es obligatorio. Es lo único que identifica la bolsa en el
      // mostrador (la dirección no existe ahí), así que un payload con el
      // nombre vacío dejaría un pedido que nadie puede reclamar. Mismo criterio
      // que el alta y que la conversión; acá faltaba, y con el `null` de abajo
      // pasó de ser un no-op silencioso a borrar de verdad.
      const nombreNuevo = upper(payload?.nombre) ?? upper(delivery.nombre);
      if (esRetiro && !nombreNuevo) {
        throw new Error('El nombre del cliente es obligatorio en un pedido para retirar.');
      }

      // `null` y no `undefined`: TypeORM no emite UPDATE para una propiedad
      // `undefined`, así que con el `?? undefined` de antes vaciar la dirección
      // o la observación desde el diálogo no hacía absolutamente nada y el dato
      // viejo quedaba pegado.
      (delivery as any).nombre = nombreNuevo;
      delivery.telefono = String(payload?.telefono ?? delivery.telefono ?? '').trim();
      (delivery as any).direccion = esRetiro ? null : direccion;
      (delivery as any).observacion = upper(payload?.observacion);
      if (Object.prototype.hasOwnProperty.call(payload ?? {}, 'cobroAnticipado')) {
        delivery.cobroAnticipado = !!payload.cobroAnticipado;
      }
      if (payload?.clienteId) delivery.cliente = { id: payload.clienteId } as any;
      if (zonaCambia) {
        // Nulear una relación en TypeORM exige `null`, no `undefined`: con
        // `undefined` no se genera el UPDATE y la zona vieja queda pegada.
        (delivery as any).precioDelivery = payload.precioDeliveryId
          ? ({ id: payload.precioDeliveryId } as any)
          : null;
      }
      await setEntityUserTracking(dataSource, delivery, usuarioId, true);
      const guardado = await manager.save(Delivery, delivery);

      // El nombre y el costo se sincronizan por separado: antes el update del
      // `nombreCliente` estaba anidado dentro de la rama del costo, así que
      // corregir sólo el nombre dejaba la venta con el valor viejo.
      if (venta) {
        let ventaCambia = false;
        if (costoDelivery !== undefined) {
          (venta as any).costoDelivery = costoDelivery;
          ventaCambia = true;
        }
        if (nombreNuevo && nombreNuevo !== venta.nombreCliente) {
          venta.nombreCliente = nombreNuevo;
          ventaCambia = true;
        }
        // El cliente del delivery es el de la venta: el cobro (y el crédito)
        // leen `venta.cliente`. Solo mientras la venta sigue abierta y sin
        // cobros: una venta con un cobro parcial (o ya cobrada o concluida) no
        // cambia de cliente por acá, para no mover lo cobrado a otro cliente.
        if (payload?.clienteId && venta.estado === VentaEstado.ABIERTA
          && !(await ventaTieneCobros(manager, venta.id))) {
          const clienteVentaId = (await manager.getRepository(Venta).createQueryBuilder('v')
            .select('v.cliente_id', 'cid').where('v.id = :id', { id: venta.id }).getRawOne())?.cid;
          if (Number(clienteVentaId ?? 0) !== Number(payload.clienteId)) {
            (venta as any).cliente = { id: Number(payload.clienteId) };
            ventaCambia = true;
          }
        }
        if (ventaCambia) {
          await setEntityUserTracking(dataSource, venta, usuarioId, true);
          await manager.save(Venta, venta);
        }
      }

      return guardado;
    });
    await trasEditarVenta(dataSource, ventaIdDeuda, usuarioId);
    return actualizado;
  });

  // ─── Máquina de estados ─────────────────────────────────────────────────

  ipcMain.handle(
    'delivery-cambiar-estado',
    async (_event: any, id: number, nuevoEstado: DeliveryEstado, opts?: { funcionarioId?: number }) => {
      await ensurePermission(dataSource, getCurrentUser, 'VENTAS_PDV');
      const config = await getConfig(dataSource);
      const usuarioId = getCurrentUser()?.id;

      if (!Object.values(DeliveryEstado).includes(nuevoEstado)) {
        throw new Error(`Estado de delivery inválido: ${nuevoEstado}`);
      }
      if (nuevoEstado === DeliveryEstado.CANCELADO) {
        throw new Error('Para cancelar un delivery usá la acción CANCELAR (revierte el cobro y el stock).');
      }

      // Todo el cambio de estado va en UNA transacción con lock pesimista en
      // Postgres: sin él, dos transiciones simultáneas sobre el mismo delivery
      // (dos cajeros, un doble tap) leen las dos el estado viejo, las dos pasan
      // la validación y gana la última — saltándose un estado intermedio sin
      // que la API devuelva nunca "Transición no permitida".
      const esPostgres = dataSource.options.type === 'postgres';
      return await dataSource.transaction(async (manager) => {
      const delivery = await manager.getRepository(Delivery).findOne({
        where: { id },
        ...(esPostgres ? { lock: { mode: 'pessimistic_write' as const } } : {}),
      });
      if (!delivery) throw new Error(`Delivery ${id} no encontrado`);

      if (delivery.estado === nuevoEstado) return delivery; // idempotente

      const permitidas = transicionesDe((delivery as any).modo)[delivery.estado] ?? [];
      if (!permitidas.includes(nuevoEstado)) {
        throw new Error(
          `Transición no permitida: ${delivery.estado} → ${nuevoEstado}.`
          + (delivery.estado === DeliveryEstado.CANCELADO
            ? ' Un delivery cancelado es definitivo; cargá uno nuevo.'
            : ` Desde ${delivery.estado} sólo se puede pasar a ${permitidas.join(', ') || '(ningún estado)'}.`),
        );
      }

      const venta = await manager.getRepository(Venta).findOne({ where: { delivery: { id } } });

      // Sobre una venta cancelada no hay pedido que avanzar: sólo queda cancelar el delivery
      // (acción CANCELAR). Sin esto se podía pasar a listo o en camino (auditoría F10).
      if (venta && venta.estado === VentaEstado.CANCELADA) {
        throw new Error('VENTA_CANCELADA: la venta de este pedido fue cancelada; sólo se puede cancelar el delivery.');
      }

      // Entregar exige que la venta esté cobrada: marcar ENTREGADO con la venta
      // ABIERTA deja un pedido en la calle que nadie va a cobrar nunca.
      if (nuevoEstado === DeliveryEstado.ENTREGADO && venta && venta.estado !== VentaEstado.CONCLUIDA) {
        throw new Error('No se puede marcar como ENTREGADO un delivery cuya venta todavía no fue cobrada.');
      }

      // El repartidor se puede registrar en cualquiera de las dos transiciones:
      // al enviar o al entregar. Si viene en el payload, se guarda siempre.
      const funcionarioId = opts?.funcionarioId;
      if (
        funcionarioId
        && (nuevoEstado === DeliveryEstado.EN_CAMINO || nuevoEstado === DeliveryEstado.ENTREGADO)
      ) {
        const funcionario = await manager.getRepository(Funcionario).findOneBy({ id: funcionarioId });
        if (!funcionario) throw new Error(`Funcionario ${funcionarioId} no encontrado`);
        delivery.entregadoPorFuncionario = funcionario;
      }

      // Candado configurable: si el repartidor es bloqueante, la etapa en la que
      // bloquea la decide el local. Hay operaciones donde el pedido sale y recién
      // al volver se registra quién lo llevó — ahí el candado va en ENTREGADO.
      // El candado del repartidor es sobre quién LLEVA el pedido. En un retiro
      // nadie lo lleva: exigirlo sería pedir el nombre de una persona que no
      // participa.
      const esRetiro = (delivery as any).modo === 'RETIRO';
      if (!esRetiro && config?.deliveryRequiereRepartidor && !delivery.entregadoPorFuncionario) {
        const etapa = config.deliveryRepartidorEtapa || 'EN_CAMINO';
        if (etapa === 'EN_CAMINO' && nuevoEstado === DeliveryEstado.EN_CAMINO) {
          throw new Error('Seleccioná el repartidor antes de enviar el pedido.');
        }
        if (etapa === 'ENTREGADO' && nuevoEstado === DeliveryEstado.ENTREGADO) {
          throw new Error('Registrá quién entregó el pedido antes de finalizarlo.');
        }
      }

      aplicarTimestamps(delivery, nuevoEstado);
      delivery.estado = nuevoEstado;
      await setEntityUserTracking(dataSource, delivery, usuarioId, true);
      const guardado = await manager.save(Delivery, delivery);

      // El pedido online de la tienda sigue al delivery en la misma transacción:
      // el cajero opera desde este panel, no desde la bandeja.
      const destinoPedido = PEDIDO_POR_ESTADO_DELIVERY[nuevoEstado];
      if (destinoPedido) await sincronizarPedidosOnline(manager, { deliveryId: id }, destinoPedido);

      if (nuevoEstado === DeliveryEstado.EN_CAMINO && config?.deliveryAutoImprimirAlEnviar) {
        // Fuera de la transacción en la práctica: `setImmediate` corre después
        // del commit, y si la impresora falla no revierte el cambio de estado.
        dispararImpresion(
          dataSource,
          id,
          'delivery-cambiar-estado',
          resolveRequestDeviceId(_event) ?? undefined,
        );
      }

      return guardado;
      });
    },
  );

  /**
   * Reasigna el repartidor sin tocar el estado.
   *
   * Va en transacción con lock aunque toque un solo campo: el `save()` persiste
   * la entidad entera, así que corriendo en paralelo a `delivery-convertir-modo`
   * escribía de vuelta el `modo` que había leído antes y deshacía la conversión.
   */
  ipcMain.handle('delivery-asignar-repartidor', async (_event: any, id: number, funcionarioId: number | null) => {
    await ensurePermission(dataSource, getCurrentUser, 'VENTAS_PDV');
    return await dataSource.transaction(async (manager) => {
      await lockDelivery(manager, dataSource, id);

      const delivery = await manager.getRepository(Delivery).findOne({ where: { id } });
      if (!delivery) throw new Error(`Delivery ${id} no encontrado`);
      if (delivery.estado === DeliveryEstado.CANCELADO) {
        throw new Error('No se puede asignar repartidor a un delivery cancelado.');
      }
      // El repartidor es quien LLEVA el pedido. En un retiro no lo lleva nadie:
      // asignarlo sería registrar a una persona que no participa, y el ticket y
      // el footer lo esconden igual. El front ya lo bloquea; acá se valida
      // porque `/api/rpc` es default-allow.
      if ((delivery as any).modo === DeliveryModo.RETIRO && funcionarioId) {
        throw new Error('Un pedido para retirar no tiene repartidor: lo pasa a buscar el cliente.');
      }

      if (funcionarioId) {
        const funcionario = await manager.getRepository(Funcionario).findOneBy({ id: funcionarioId });
        if (!funcionario) throw new Error(`Funcionario ${funcionarioId} no encontrado`);
        delivery.entregadoPorFuncionario = funcionario;
      } else {
        (delivery as any).entregadoPorFuncionario = null;
      }
      await setEntityUserTracking(dataSource, delivery, getCurrentUser()?.id, true);
      return await manager.save(Delivery, delivery);
    });
  });

  // ─── Conversión de modo ─────────────────────────────────────────────────

  /**
   * Convierte un pedido de reparto en uno para retirar, y al revés.
   *
   * POR QUÉ ES UN CANAL PROPIO Y NO UN CAMPO MÁS DE `delivery-actualizar-datos`
   *
   * El modo no es un dato del cliente: es lo que decide **si existen** la
   * dirección, el costo de envío y el repartidor. Cambiarlo mueve el total de
   * la venta (el envío entra o sale del cobro), desasigna a una persona y
   * cambia la tabla de transiciones que rige el pedido. Un `merge` genérico no
   * puede hacer nada de eso, y por eso `updateDelivery` sigue teniendo `modo`
   * entre sus campos reservados.
   *
   * QUÉ SE PERMITE
   *
   * - Cualquier estado **no terminal**: ABIERTO, PARA_ENTREGA y EN_CAMINO. Un
   *   pedido ENTREGADO o CANCELADO ya no se convierte; el estado no se
   *   retrocede al convertir.
   * - Con la venta **ABIERTA**, aunque tenga cobros parciales registrados. Si
   *   lo ya cobrado supera el total nuevo, se devuelve una advertencia con el
   *   excedente: la plata no se mueve sola.
   * - Con la venta CONCLUIDA o CANCELADA se rechaza: cambiar el total de una
   *   venta cerrada es anular el cobro, y eso tiene su propio camino.
   */
  ipcMain.handle('delivery-convertir-modo', async (_event: any, id: number, payload: any) => {
    await ensurePermission(dataSource, getCurrentUser, 'VENTAS_PDV');
    const config = await getConfig(dataSource);
    const usuarioId = getCurrentUser()?.id;

    const modoDestino = String(payload?.modo ?? '').toUpperCase();
    if (modoDestino !== DeliveryModo.DELIVERY && modoDestino !== DeliveryModo.RETIRO) {
      throw new Error(`Modo de pedido inválido: ${payload?.modo}. Usá DELIVERY o RETIRO.`);
    }
    const esRetiroDestino = modoDestino === DeliveryModo.RETIRO;
    const ventaIdDeuda = await ventaIdDeDelivery(dataSource, id);
    await verificarEdicionVentaConDeuda(dataSource, ventaIdDeuda);

    const resultado = await dataSource.transaction(async (manager) => {
      await lockDelivery(manager, dataSource, id);

      const delivery = await manager.getRepository(Delivery).findOne({
        where: { id },
        relations: ['precioDelivery', 'entregadoPorFuncionario', 'entregadoPorFuncionario.persona'],
      });
      if (!delivery) throw new Error(`Delivery ${id} no encontrado`);

      const modoAnterior = ((delivery as any).modo ?? DeliveryModo.DELIVERY) as DeliveryModo;

      // El estado terminal se chequea ANTES que la idempotencia: convertir "al
      // mismo modo" un pedido CANCELADO tiene que fallar como cualquier otra
      // conversión sobre un cancelado, no devolver un éxito silencioso.
      if (delivery.estado === DeliveryEstado.ENTREGADO || delivery.estado === DeliveryEstado.CANCELADO) {
        throw new Error(
          `Un pedido ${delivery.estado} ya no se puede convertir.`
          + (delivery.estado === DeliveryEstado.ENTREGADO
            ? ' Si el pedido no se entregó, retrocedé el estado primero.'
            : ' Cargá uno nuevo.'),
        );
      }

      const venta = await manager.getRepository(Venta).findOne({ where: { delivery: { id } } });

      if (modoAnterior === modoDestino) {
        return { delivery, venta, modoAnterior, repartidorDesasignado: null, sinCambios: true };
      }

      if (venta && venta.estado !== VentaEstado.ABIERTA) {
        throw new Error(
          `La venta de este pedido ya está ${venta.estado}: convertirlo cambiaría el total cobrado.`
          + ' Anulá el cobro antes de convertir.',
        );
      }

      const repartidorPrevio = (delivery.entregadoPorFuncionario as any)?.persona?.nombre ?? null;
      let repartidorDesasignado: string | null = null;
      let costoDelivery = 0;

      if (esRetiroDestino) {
        // En un retiro el nombre reemplaza a la dirección como dato
        // imprescindible: es lo que permite encontrar la bolsa entre otras
        // cinco en el mostrador. Misma regla que el alta, validada acá porque
        // `/api/rpc` es default-allow.
        const nombre = upper(payload?.nombre) ?? upper(delivery.nombre);
        if (!nombre) {
          throw new Error('El nombre del cliente es obligatorio para un retiro.');
        }
        delivery.nombre = nombre;
        // `null` y no `undefined`: TypeORM no emite UPDATE para `undefined`, y
        // la dirección y la zona quedarían pegadas en un pedido que nadie
        // lleva a ningún lado.
        (delivery as any).direccion = null;
        (delivery as any).precioDelivery = null;
        if (delivery.entregadoPorFuncionario) {
          repartidorDesasignado = repartidorPrevio;
          (delivery as any).entregadoPorFuncionario = null;
        }
        costoDelivery = 0;
      } else {
        const direccion = upper(payload?.direccion) ?? upper(delivery.direccion);
        if (config?.deliveryRequiereDireccion && !direccion) {
          throw new Error('La dirección de entrega es obligatoria para convertir el pedido en delivery.');
        }
        (delivery as any).direccion = direccion;

        const precioDeliveryId = payload?.precioDeliveryId ?? null;
        (delivery as any).precioDelivery = precioDeliveryId ? ({ id: precioDeliveryId } as any) : null;
        costoDelivery = (await resolverCostoDelivery(dataSource, precioDeliveryId)) ?? 0;

        // El candado del repartidor sólo dispara EN la transición hacia
        // EN_CAMINO (o hacia ENTREGADO, según la etapa configurada). Un pedido
        // que YA está EN_CAMINO no vuelve a atravesar esa transición, así que
        // convertirlo en delivery —lo que lo deja sin repartidor— lo dejaría
        // llegar a ENTREGADO sin ninguno, con la config exigiéndolo. Es el
        // único hueco: desde ABIERTO o PARA_ENTREGA el pedido todavía tiene que
        // pasar por EN_CAMINO, y con la etapa en ENTREGADO el candado dispara
        // ahí, que la conversión no alcanza porque es terminal.
        const etapa = config?.deliveryRepartidorEtapa || 'EN_CAMINO';
        const funcionarioId = payload?.funcionarioId ?? null;
        if (
          config?.deliveryRequiereRepartidor
          && etapa === 'EN_CAMINO'
          && delivery.estado === DeliveryEstado.EN_CAMINO
          && !funcionarioId
        ) {
          throw new Error(
            'Este pedido ya está EN CAMINO: elegí el repartidor que lo lleva antes de convertirlo en delivery.',
          );
        }
        if (funcionarioId) {
          const funcionario = await manager.getRepository(Funcionario).findOneBy({ id: funcionarioId });
          if (!funcionario) throw new Error(`Funcionario ${funcionarioId} no encontrado`);
          delivery.entregadoPorFuncionario = funcionario;
        }
      }

      (delivery as any).modo = modoDestino;
      await setEntityUserTracking(dataSource, delivery, usuarioId, true);
      const guardado = await manager.save(Delivery, delivery);

      let ventaGuardada = venta;
      if (venta) {
        (venta as any).costoDelivery = costoDelivery;
        if (delivery.nombre && delivery.nombre !== venta.nombreCliente) {
          venta.nombreCliente = delivery.nombre;
        }
        await setEntityUserTracking(dataSource, venta, usuarioId, true);
        ventaGuardada = await manager.save(Venta, venta);
      }

      // El pedido de la tienda tiene su propia copia de todo esto, y es la que
      // ve el cliente en el seguimiento. Sin sincronizarla, la pantalla del
      // cliente seguiría diciendo "retiro en local" con el pedido ya en la
      // calle.
      //
      // ⚠️ `zonaDelivery` es la zona de la TIENDA (polígonos) y `precioDelivery`
      // la del PdV: son entidades distintas y no hay mapa entre ellas, así que
      // al pasar a DELIVERY la zona online queda como está (normalmente nula) y
      // al pasar a RETIRO se limpia. La zona real queda igual en el delivery.
      const pedido = await manager.getRepository(PedidoOnline).findOne({ where: { deliveryId: id } });
      if (pedido) {
        pedido.tipoPedido = esRetiroDestino ? TipoPedidoOnline.PICKUP : TipoPedidoOnline.DELIVERY;
        (pedido as any).direccionEntrega = esRetiroDestino ? null : (delivery.direccion ?? null);
        if (esRetiroDestino) {
          (pedido as any).referenciaDireccion = null;
          (pedido as any).zonaDelivery = null;
        }
        // `subtotal` es `decimal`: en Postgres llega como string y sin
        // `Number()` el total se concatenaría en vez de sumarse.
        pedido.costoEnvio = costoDelivery;
        pedido.total = (Number(pedido.subtotal) || 0) + costoDelivery;
        await setEntityUserTracking(dataSource, pedido, usuarioId, true);
        await manager.save(PedidoOnline, pedido);
      }

      return {
        delivery: guardado,
        venta: ventaGuardada,
        modoAnterior,
        repartidorDesasignado,
        sinCambios: false,
      };
    });

    if (resultado.sinCambios) {
      return { ...resultado, advertencia: null };
    }
    await trasEditarVenta(dataSource, ventaIdDeuda, usuarioId);

    // La advertencia se calcula DESPUÉS del commit y con la función que ya usa
    // el diálogo de cobro (`getEstadoCobroVentaInternal`): dentro de la
    // transacción leería los valores viejos, y reimplementar la cuenta acá
    // sería una segunda copia de la matemática de la plata.
    let advertencia: {
      excedente: number;
      totalCubierto: number;
      deudaBruta: number;
      tienePagoRegistrado: boolean;
    } | null = null;
    const ventaId = (resultado.venta as any)?.id;
    if (ventaId) {
      try {
        const estadoCobro = await getEstadoCobroVentaInternal(dataSource, ventaId);
        const ventaConPago = await dataSource.getRepository(Venta).findOne({
          where: { id: ventaId },
          relations: ['pago'],
        });
        const excedente = estadoCobro.totalCubierto - estadoCobro.deudaBruta;
        const tienePagoRegistrado = !!(ventaConPago as any)?.pago?.id;
        if (excedente > 0.5 || tienePagoRegistrado) {
          advertencia = {
            excedente: Math.max(0, excedente),
            totalCubierto: estadoCobro.totalCubierto,
            deudaBruta: estadoCobro.deudaBruta,
            tienePagoRegistrado,
          };
        }
      } catch (e) {
        // La conversión ya está confirmada: no poder calcular el aviso no la
        // deshace ni justifica un error al cajero.
        console.warn(`[delivery-convertir-modo] no se pudo calcular el aviso de cobro del delivery ${id}:`, e);
      }
    }

    return { ...resultado, advertencia };
  });

  // ─── Cancelación ────────────────────────────────────────────────────────

  /**
   * Cancela el delivery y revierte todo lo que su venta generó, en UNA
   * transacción: ítems, cobro (`PagoDetalle` + rondas de `CobroParcial`),
   * cuenta por cobrar y stock.
   *
   * Si la venta ya estaba CONCLUIDA se exige un permiso adicional: revertir un
   * cobro no es lo mismo que descartar un pedido que nunca se cobró.
   */
  ipcMain.handle('delivery-cancelar', async (_event: any, id: number, motivo?: string, decisionPago?: any) => {
    await ensurePermission(dataSource, getCurrentUser, 'VENTAS_PDV');
    const usuarioId = getCurrentUser()?.id;
    // Qué se hace con lo cobrado online si es un pedido web pagado (auditoría post-F10).
    const decision = normalizarDecisionPagoOError(decisionPago);
    if (decisionNoDevuelve(decision)) await ensurePermission(dataSource, getCurrentUser, PERM_PAGO_NO_DEVOLVER);
    const pagos: PagoDecidido[] = [];

    const motivoNormalizado = upper(motivo);
    if (!motivoNormalizado) throw new Error('Indicá el motivo de la cancelación.');

    // Pre-chequeos fuera de la transacción, para poder rechazar con un mensaje
    // claro (y pedir el permiso extra) antes de tocar nada. La lectura que se
    // GUARDA es la de adentro: con `modo` mutable, persistir la entidad leída
    // acá revertiría una conversión concurrente.
    const previo = await dataSource.getRepository(Delivery).findOne({ where: { id } });
    if (!previo) throw new Error(`Delivery ${id} no encontrado`);
    // Idempotente, y con la MISMA forma que el camino normal: reintentar tras
    // un error de red no puede devolver a veces un `Delivery` pelado y a veces
    // el sobre con la reversa.
    if (previo.estado === DeliveryEstado.CANCELADO) return { delivery: previo, reversa: null };

    const ventaPrevia = await dataSource.getRepository(Venta).findOne({ where: { delivery: { id } } });

    if (ventaPrevia?.estado === VentaEstado.CONCLUIDA) {
      await ensurePermission(dataSource, getCurrentUser, 'VENTAS_DELIVERY_CANCELAR_COBRADO');
    }
    if (ventaPrevia) {
      await verificarVentaCancelable(dataSource.manager, ventaPrevia.id);
    }

    const resultado = await dataSource.transaction(async (manager) => {
      await lockDelivery(manager, dataSource, id);

      const delivery = await manager.getRepository(Delivery).findOne({ where: { id } });
      if (!delivery) throw new Error(`Delivery ${id} no encontrado`);
      if (delivery.estado === DeliveryEstado.CANCELADO) return { delivery, reversa: null };

      // Se relee ya con el lock tomado: entre el pre-chequeo y acá la venta
      // pudo concluirse en otra terminal.
      const venta = await manager.getRepository(Venta).findOne({ where: { delivery: { id } } });

      // Y el permiso extra se vuelve a pedir SOBRE ESTA LECTURA. El pre-chequeo
      // de arriba sirve para rechazar temprano con un mensaje claro, pero
      // decidir con él es un TOCTOU: si la venta se cobra en otra terminal
      // entre aquella lectura y este lock, un usuario sin
      // VENTAS_DELIVERY_CANCELAR_COBRADO revertía igual un cobro real.
      if (venta?.estado === VentaEstado.CONCLUIDA) {
        await ensurePermission(dataSource, getCurrentUser, 'VENTAS_DELIVERY_CANCELAR_COBRADO');
      }

      let reversa = null;
      if (venta) {
        reversa = await cancelarVentaCompletaEnTx(manager, dataSource, venta.id, {
          usuarioId,
          motivo: `CANCELACION DELIVERY #${id}: ${motivoNormalizado}`,
        });
      }

      delivery.estado = DeliveryEstado.CANCELADO;
      delivery.fechaCancelacion = new Date();
      delivery.motivoCancelacion = motivoNormalizado;
      await setEntityUserTracking(dataSource, delivery, usuarioId, true);
      const guardado = await manager.save(Delivery, delivery);

      // El pedido online de la tienda (si lo hay) queda cancelado con el mismo motivo.
      await sincronizarPedidosOnline(manager, { deliveryId: id }, PEDIDO_POR_ESTADO_DELIVERY.CANCELADO!, {
        motivo: motivoNormalizado, decisionPago: decision, pagos,
      });

      // ─── SSE: emitir evento si tiene mesa ─────────────────────────────────────
      const ventaMesaId = (venta as any)?.mesa?.id ?? null;
      if (ventaMesaId) {
        try {
          const { emitMesaCambio } = await import('../utils/mesa-emit.utils');
          await emitMesaCambio(manager, ventaMesaId);
        } catch (e) {
          console.warn('[delivery-cancelar] emit SSE falló:', e);
        }
      }

      return { delivery: guardado, reversa };
    });

    // Después del commit: historial del pago y aviso al personal (antes solo lo hacía la bandeja).
    const decididos = await registrarDecisionesPago(dataSource, pagos, 'CANCELADO_PDV', usuarioId);
    const auto = decididos.find((d) => d.devolucionAutomatica)?.devolucionAutomatica ?? null;
    return auto ? { ...resultado, devolucionAutomatica: auto } : resultado;
  });

  // ─── Impresión ──────────────────────────────────────────────────────────

  ipcMain.handle('delivery-imprimir-ticket', async (_event: any, id: number, printerId?: number) => {
    await ensurePermission(dataSource, getCurrentUser, ['VENTAS_PDV', 'DOCUMENTOS_IMPRIMIR_TICKET']);
    // Sin el dispositivo, `getPrinterByRol` no puede llegar a
    // `Dispositivo.printerTicket` y el ticket sale siempre por la impresora
    // marcada isDefault — el pedido de una caja se imprimía en la otra.
    const dispositivoId = resolveRequestDeviceId(_event) ?? undefined;
    return await printDeliveryTicketInternal(dataSource, id, { printerId, dispositivoId });
  });
}

/**
 * Ajusta los timestamps al entrar en un estado.
 *
 * Al avanzar se estampa la fecha del estado nuevo si no la tenía. Al retroceder
 * se limpian las fechas de los estados que quedan por delante, para que el
 * historial no afirme algo que no pasó. Esto vivía en el componente Angular.
 */
function aplicarTimestamps(delivery: Delivery, nuevoEstado: DeliveryEstado): void {
  const indiceNuevo = ORDEN_ESTADOS.indexOf(nuevoEstado);
  if (indiceNuevo < 0) return;

  const campo = FECHA_POR_ESTADO[nuevoEstado];
  if (campo && !(delivery as any)[campo]) {
    (delivery as any)[campo] = new Date();
  }

  // Limpiar lo que queda "por delante" del estado nuevo.
  for (let i = indiceNuevo + 1; i < ORDEN_ESTADOS.length; i++) {
    const posterior = FECHA_POR_ESTADO[ORDEN_ESTADOS[i]];
    if (posterior) (delivery as any)[posterior] = null;
  }
  (delivery as any).fechaCancelacion = null;
  (delivery as any).motivoCancelacion = null;
}

/**
 * Impresión best-effort: nunca bloquea ni revierte la operación que la disparó.
 *
 * `dispositivoId` viene resuelto por el caller: acá ya estamos dentro de un
 * `setImmediate` y no hay `_event` del que sacarlo.
 */
function dispararImpresion(
  dataSource: DataSource,
  deliveryId: number,
  origen: string,
  dispositivoId?: number,
): void {
  setImmediate(() => {
    printDeliveryTicketInternal(dataSource, deliveryId, { dispositivoId })
      .catch((e) => console.warn(`[${origen}] auto-impresión del delivery ${deliveryId} falló:`, e));
  });
}

// Expuesto para los tests E2E, que verifican la tabla de transiciones sin
// tener que levantar el IPC.
export { TRANSICIONES as TRANSICIONES_DELIVERY };
