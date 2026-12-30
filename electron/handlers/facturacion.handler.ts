import { ipcMain } from 'electron';
import { DataSource } from 'typeorm';
import { Timbrado } from '../../src/app/database/entities/facturacion/timbrado.entity';
import { TimbradoDetalle } from '../../src/app/database/entities/facturacion/timbrado-detalle.entity';
import { FacturaPlantilla } from '../../src/app/database/entities/facturacion/factura-plantilla.entity';
import { Factura, EstadoFactura, TipoFacturacion } from '../../src/app/database/entities/facturacion/factura.entity';
import { FacturaItem } from '../../src/app/database/entities/facturacion/factura-item.entity';
import { FacturacionConfig } from '../../src/app/database/entities/facturacion/facturacion-config.entity';
import { VentaItem, EstadoVentaItem } from '../../src/app/database/entities/ventas/venta-item.entity';
import { Venta, VentaEstado } from '../../src/app/database/entities/ventas/venta.entity';
import { Moneda } from '../../src/app/database/entities/financiero/moneda.entity';
import { calcularTotalesFactura, excesoSobreVenta, precioUnitarioFacturable, totalLineaFactura } from '../../src/app/shared/utils/factura-totales.util';
import { setEntityUserTracking } from '../utils/entity.utils';
import { Usuario } from '../../src/app/database/entities/personas/usuario.entity';
import { ensurePermission } from '../utils/auth.utils';
import { buscarClientePorRuc, resolverOCrearClientePorRuc } from '../utils/cliente-ruc.utils';

/**
 * Handlers IPC del modulo de facturacion.
 *
 * Cubre CRUD de timbrados, detalles de timbrado (rangos por punto de
 * expedicion), plantillas de diseno y facturas. La numeracion de facturas se
 * asigna de forma atomica desde `TimbradoDetalle.numeroActual` dentro de una
 * transaccion para evitar numeros duplicados.
 */
export function registerFacturacionHandlers(
  dataSource: DataSource,
  getCurrentUser: () => Usuario | null,
) {
  const uid = () => getCurrentUser()?.id;

  // ----------------------------------------------------------------------
  // Timbrado
  // ----------------------------------------------------------------------
  ipcMain.handle('get-timbrados', async () => {
    try {
      return await dataSource.getRepository(Timbrado).find({
        relations: ['detalles'],
        order: { id: 'DESC' },
      });
    } catch (error) {
      console.error('Error getting timbrados:', error);
      throw error;
    }
  });

  ipcMain.handle('get-timbrado', async (_e: any, id: number) => {
    try {
      return await dataSource.getRepository(Timbrado).findOne({
        where: { id },
        relations: ['detalles', 'detalles.dispositivo'],
      });
    } catch (error) {
      console.error(`Error getting timbrado ${id}:`, error);
      throw error;
    }
  });

  ipcMain.handle('create-timbrado', async (_e: any, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'FACTURACION_TIMBRADO_GESTIONAR');
      const repo = dataSource.getRepository(Timbrado);
      const entity = repo.create(data);
      await setEntityUserTracking(dataSource, entity, uid(), false);
      return await repo.save(entity);
    } catch (error) {
      console.error('Error creating timbrado:', error);
      throw error;
    }
  });

  ipcMain.handle('update-timbrado', async (_e: any, id: number, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'FACTURACION_TIMBRADO_GESTIONAR');
      const repo = dataSource.getRepository(Timbrado);
      const entity = await repo.findOneBy({ id });
      if (!entity) throw new Error(`Timbrado ${id} not found`);
      repo.merge(entity, data);
      await setEntityUserTracking(dataSource, entity, uid(), true);
      return await repo.save(entity);
    } catch (error) {
      console.error(`Error updating timbrado ${id}:`, error);
      throw error;
    }
  });

  ipcMain.handle('delete-timbrado', async (_e: any, id: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'FACTURACION_TIMBRADO_GESTIONAR');
      const repo = dataSource.getRepository(Timbrado);
      const facturaRepo = dataSource.getRepository(Factura);
      const usados = await facturaRepo
        .createQueryBuilder('f')
        .innerJoin('f.timbradoDetalle', 'td')
        .where('td.timbrado_id = :id', { id })
        .getCount();
      if (usados > 0) {
        throw new Error('No se puede eliminar: el timbrado tiene facturas emitidas. Desactivelo en su lugar.');
      }
      await dataSource.getRepository(TimbradoDetalle).delete({ timbrado: { id } as any });
      const entity = await repo.findOneBy({ id });
      if (!entity) throw new Error(`Timbrado ${id} not found`);
      return await repo.remove(entity);
    } catch (error) {
      console.error(`Error deleting timbrado ${id}:`, error);
      throw error;
    }
  });

  // ----------------------------------------------------------------------
  // TimbradoDetalle
  // ----------------------------------------------------------------------
  ipcMain.handle('get-timbrado-detalles', async (_e: any, timbradoId?: number) => {
    try {
      const repo = dataSource.getRepository(TimbradoDetalle);
      const where = timbradoId ? { timbrado: { id: timbradoId } as any } : {};
      return await repo.find({ where, relations: ['timbrado', 'dispositivo'], order: { id: 'DESC' } });
    } catch (error) {
      console.error('Error getting timbrado detalles:', error);
      throw error;
    }
  });

  ipcMain.handle('create-timbrado-detalle', async (_e: any, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'FACTURACION_TIMBRADO_GESTIONAR');
      const repo = dataSource.getRepository(TimbradoDetalle);
      if (data.numeroActual == null) data.numeroActual = data.rangoDesde ?? 1;
      const entity = repo.create(data);
      await setEntityUserTracking(dataSource, entity, uid(), false);
      return await repo.save(entity);
    } catch (error) {
      console.error('Error creating timbrado detalle:', error);
      throw error;
    }
  });

  ipcMain.handle('update-timbrado-detalle', async (_e: any, id: number, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'FACTURACION_TIMBRADO_GESTIONAR');
      const repo = dataSource.getRepository(TimbradoDetalle);
      const entity = await repo.findOneBy({ id });
      if (!entity) throw new Error(`TimbradoDetalle ${id} not found`);
      repo.merge(entity, data);
      await setEntityUserTracking(dataSource, entity, uid(), true);
      return await repo.save(entity);
    } catch (error) {
      console.error(`Error updating timbrado detalle ${id}:`, error);
      throw error;
    }
  });

  ipcMain.handle('delete-timbrado-detalle', async (_e: any, id: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'FACTURACION_TIMBRADO_GESTIONAR');
      const repo = dataSource.getRepository(TimbradoDetalle);
      const entity = await repo.findOneBy({ id });
      if (!entity) throw new Error(`TimbradoDetalle ${id} not found`);
      return await repo.remove(entity);
    } catch (error) {
      console.error(`Error deleting timbrado detalle ${id}:`, error);
      throw error;
    }
  });

  // ----------------------------------------------------------------------
  // FacturaPlantilla (disenos)
  // ----------------------------------------------------------------------
  ipcMain.handle('get-factura-plantillas', async (_e: any, tipo?: string) => {
    try {
      const repo = dataSource.getRepository(FacturaPlantilla);
      const where = tipo ? { tipo: tipo as any } : {};
      return await repo.find({ where, order: { id: 'DESC' } });
    } catch (error) {
      console.error('Error getting factura plantillas:', error);
      throw error;
    }
  });

  ipcMain.handle('get-factura-plantilla', async (_e: any, id: number) => {
    try {
      return await dataSource.getRepository(FacturaPlantilla).findOneBy({ id });
    } catch (error) {
      console.error(`Error getting factura plantilla ${id}:`, error);
      throw error;
    }
  });

  ipcMain.handle('create-factura-plantilla', async (_e: any, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'FACTURACION_PLANTILLA_GESTIONAR');
      const repo = dataSource.getRepository(FacturaPlantilla);
      if (data.predeterminada) {
        await repo.update({ tipo: data.tipo, predeterminada: true }, { predeterminada: false });
      }
      const entity = repo.create(data);
      await setEntityUserTracking(dataSource, entity, uid(), false);
      return await repo.save(entity);
    } catch (error) {
      console.error('Error creating factura plantilla:', error);
      throw error;
    }
  });

  ipcMain.handle('update-factura-plantilla', async (_e: any, id: number, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'FACTURACION_PLANTILLA_GESTIONAR');
      const repo = dataSource.getRepository(FacturaPlantilla);
      const entity = await repo.findOneBy({ id });
      if (!entity) throw new Error(`FacturaPlantilla ${id} not found`);
      if (data.predeterminada) {
        await repo.update({ tipo: entity.tipo, predeterminada: true }, { predeterminada: false });
      }
      repo.merge(entity, data);
      await setEntityUserTracking(dataSource, entity, uid(), true);
      return await repo.save(entity);
    } catch (error) {
      console.error(`Error updating factura plantilla ${id}:`, error);
      throw error;
    }
  });

  ipcMain.handle('delete-factura-plantilla', async (_e: any, id: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'FACTURACION_PLANTILLA_GESTIONAR');
      const repo = dataSource.getRepository(FacturaPlantilla);
      const entity = await repo.findOneBy({ id });
      if (!entity) throw new Error(`FacturaPlantilla ${id} not found`);
      return await repo.remove(entity);
    } catch (error) {
      console.error(`Error deleting factura plantilla ${id}:`, error);
      throw error;
    }
  });

  // ----------------------------------------------------------------------
  // Factura
  // ----------------------------------------------------------------------
  ipcMain.handle('get-facturas', async (_e: any, filtros: any = {}) => {
    try {
      const repo = dataSource.getRepository(Factura);
      const qb = repo.createQueryBuilder('f')
        .leftJoinAndSelect('f.cliente', 'cliente')
        .leftJoinAndSelect('f.moneda', 'moneda')
        .leftJoinAndSelect('f.timbradoDetalle', 'td')
        .orderBy('f.id', 'DESC');
      if (filtros?.estado) qb.andWhere('f.estado = :estado', { estado: filtros.estado });
      if (filtros?.tipoFacturacion) qb.andWhere('f.tipo_facturacion = :tf', { tf: filtros.tipoFacturacion });
      if (filtros?.desde) qb.andWhere('f.fecha >= :desde', { desde: filtros.desde });
      if (filtros?.hasta) qb.andWhere('f.fecha <= :hasta', { hasta: filtros.hasta });
      if (filtros?.ruc) qb.andWhere('f.ruc LIKE :ruc', { ruc: `%${filtros.ruc}%` });
      if (filtros?.limit) qb.take(filtros.limit);
      return await qb.getMany();
    } catch (error) {
      console.error('Error getting facturas:', error);
      throw error;
    }
  });

  ipcMain.handle('get-factura', async (_e: any, id: number) => {
    try {
      return await dataSource.getRepository(Factura).findOne({
        where: { id },
        relations: ['items', 'items.producto', 'cliente', 'moneda', 'timbradoDetalle', 'timbradoDetalle.timbrado', 'plantilla', 'venta'],
      });
    } catch (error) {
      console.error(`Error getting factura ${id}:`, error);
      throw error;
    }
  });

  /**
   * Crea una factura asignando numeracion atomica desde el TimbradoDetalle.
   * `data` = { factura: Partial<Factura> & { timbradoDetalleId? }, items: Partial<FacturaItem>[] }
   */
  /**
   * Cliente cuyo RUC coincide exactamente. Lo usa el diálogo de facturar para
   * autocompletar el receptor con sólo tipear el RUC.
   *
   * Sin `ensurePermission`, igual que el resto de los `get-*` del repo (ver
   * `get-clientes`). Expone datos de contacto del cliente a cualquier llamador
   * autenticado de /api/rpc, como ya ocurre hoy con el listado.
   */
  ipcMain.handle('get-cliente-por-ruc', async (_e: any, ruc: string) => {
    try {
      return await buscarClientePorRuc(dataSource, ruc);
    } catch (error) {
      console.error('Error buscando cliente por RUC:', error);
      throw error;
    }
  });

  ipcMain.handle('create-factura', async (_e: any, data: any) => {
    const { factura, items } = data || {};
    try {
      await ensurePermission(dataSource, getCurrentUser, 'FACTURACION_EMITIR');

      // El cliente se resuelve ANTES de abrir la transacción, a propósito.
      //
      // Adentro va la numeración atómica del timbrado: si el upsert del cliente
      // fallara ahí dentro, el rollback se llevaría puesta la factura entera. Y en
      // Postgres una excepción aborta el bloque completo, así que ni siquiera
      // alcanzaría con un try/catch. Una factura es un documento legal con
      // numeración: no se pierde porque no se pudo guardar un cliente.
      if (!factura?.cliente && !factura?.cliente_id) {
        try {
          const cliente = await resolverOCrearClientePorRuc(dataSource, {
            ruc: factura?.ruc,
            nombre: factura?.nombreCliente,
            direccion: factura?.direccion,
            telefono: (data || {}).telefono ?? factura?.telefono,
            email: factura?.email,
          }, getCurrentUser()?.id);
          if (cliente) factura.cliente = { id: cliente.id } as any;
        } catch (e) {
          console.error('No se pudo guardar el cliente de la factura (la factura se emite igual):', e);
        }
      }

      const creada: any = await dataSource.transaction(async (manager) => {
        const facturaRepo = manager.getRepository(Factura);
        const itemRepo = manager.getRepository(FacturaItem);
        const detalleRepo = manager.getRepository(TimbradoDetalle);

        // #240: lo que se vincula a una venta tiene que ser de esa venta y estar
        // ACTIVO. Va antes de la numeración: un rechazo no consume número.
        // No hay tope del total contra la venta: en el local se emite a menudo
        // una «CONSUMISION» con monto a mano (ver PLAN-325-240-factura-items.md).
        const lineas = Array.isArray(items) ? items.map(lineaFacturaPermitida) : null;
        if (lineas) await validarItemsFactura(manager, factura, lineas);

        // Lo que asigna el servidor no viene del cliente: con un `id` el save
        // pisaría una factura ya emitida, y `items` (cascade) se guardaría sin
        // validar (auditoría #240).
        // #411: lista blanca. La fecha la pone el servidor y el tipo sale de la
        // configuración del sistema, no del payload.
        const cabecera: any = {};
        for (const k of CABECERA_FACTURA_PERMITIDA) {
          if (factura?.[k] !== undefined) cabecera[k] = factura[k];
        }
        const config = await manager.getRepository(FacturacionConfig).findOne({ where: {}, order: { id: 'ASC' } as any });
        cabecera.tipoFacturacion = (config as any)?.tipoFacturacion || TipoFacturacion.PRE_IMPRESO;
        const entity = facturaRepo.create(cabecera);
        const f: any = entity;

        // #240: los importes salen de las líneas, no del payload (sin líneas,
        // en cero). Solo una llamada vieja sin `items` conserva los del payload.
        if (lineas) {
          const decimales = await decimalesMoneda(manager, cabecera.moneda);
          Object.assign(f, calcularTotalesFactura(lineas, lineas.length ? factura?.descuento : 0, decimales));
          f.descuento = lineas.length ? Number(factura?.descuento) || 0 : 0;
        }

        // Asignacion de numeracion si hay timbrado detalle
        const detalleId = factura?.timbradoDetalleId ?? factura?.timbradoDetalle?.id;
        if (detalleId) {
          // En Postgres, bloqueo de la fila: dos emisiones a la vez en el mismo
          // punto no leen el mismo numeroActual. SQLite ya serializa escrituras.
          if (manager.connection.options.type === 'postgres') {
            await manager.query('SELECT id FROM timbrado_detalles WHERE id = $1 FOR UPDATE', [Number(detalleId)]);
          }
          const detalle = await detalleRepo.findOne({
            where: { id: detalleId },
            relations: ['timbrado'],
          });
          if (!detalle) throw new Error('TimbradoDetalle no encontrado para asignar numeracion');

          // numeroManual: en pre-impreso la hoja fisica ya trae su numero; se
          // registra ese valor y la numeracion avanza a partir de el.
          const manual = factura?.numeroManual != null ? Number(factura.numeroManual) : null;
          const numero = manual != null && !isNaN(manual) ? manual : detalle.numeroActual;

          if (numero > detalle.rangoHasta || numero < detalle.rangoDesde) {
            throw new Error(`El numero ${numero} esta fuera del rango del timbrado (${detalle.rangoDesde}-${detalle.rangoHasta})`);
          }
          const numeroCompleto = `${detalle.establecimiento}-${detalle.puntoExpedicion}-${String(numero).padStart(7, '0')}`;
          // #411: el número no se repite en el punto entre facturas no anuladas
          // (una anulada se puede volver a emitir con la misma hoja pre-impresa).
          // Va después del FOR UPDATE del timbrado: dos emisiones a la vez no pasan.
          // Solo en pre-impreso: en auto-impreso o electrónica el documento anulado ya salió con ese número.
          const qUsada = facturaRepo.createQueryBuilder('fx')
            .where('fx.timbrado_detalle_id = :d', { d: detalle.id })
            .andWhere('fx.numero_factura = :n', { n: numero });
          if (cabecera.tipoFacturacion === TipoFacturacion.PRE_IMPRESO) {
            qUsada.andWhere('fx.estado <> :anulada', { anulada: EstadoFactura.ANULADA });
          }
          const usada = await qUsada.getCount();
          if (usada) throw new Error(`El número ${numeroCompleto} ya está usado en otra factura`);
          f.timbradoDetalle = detalle;
          f.numeroFactura = numero;
          f.numeroCompleto = numeroCompleto;
          // Avanza el contador (sin retroceder si el manual es menor al actual).
          detalle.numeroActual = Math.max(detalle.numeroActual, numero + 1);
          await detalleRepo.save(detalle);
        }

        if (!f.fecha) f.fecha = new Date();
        await setEntityUserTracking(dataSource, entity, uid(), false);
        const saved: any = await facturaRepo.save(entity);

        // Items
        if (lineas) {
          for (const it of lineas) {
            const item = itemRepo.create({ ...it, factura: saved });
            await setEntityUserTracking(dataSource, item, uid(), false);
            await itemRepo.save(item);
          }
        }

        return await facturaRepo.findOne({
          where: { id: saved.id },
          relations: ['items', 'cliente', 'moneda', 'timbradoDetalle', 'timbradoDetalle.timbrado', 'plantilla'],
        });
      });
      // Fuera de la transacción: en Postgres, un error acá no aborta la factura.
      await registrarSiSuperaVenta(dataSource.manager, factura, creada, uid());
      return creada;
    } catch (error) {
      console.error('Error creating factura:', error);
      throw error;
    }
  });

  // ----------------------------------------------------------------------
  // FacturacionConfig (singleton)
  // ----------------------------------------------------------------------
  ipcMain.handle('get-facturacion-config', async () => {
    try {
      const repo = dataSource.getRepository(FacturacionConfig);
      let cfg = await repo.findOne({
        where: {},
        relations: ['plantillaPredeterminada', 'timbradoDetallePredeterminado', 'timbradoDetallePredeterminado.timbrado'],
        order: { id: 'ASC' },
      });
      if (!cfg) {
        cfg = repo.create({ permitirEditarNumeroPreimpreso: true });
        await setEntityUserTracking(dataSource, cfg, uid(), false);
        cfg = await repo.save(cfg);
      }
      return cfg;
    } catch (error) {
      console.error('Error getting facturacion config:', error);
      throw error;
    }
  });

  ipcMain.handle('save-facturacion-config', async (_e: any, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'FACTURACION_CONFIGURAR');
      const repo = dataSource.getRepository(FacturacionConfig);
      let cfg = await repo.findOne({ where: {}, order: { id: 'ASC' } });
      if (!cfg) cfg = repo.create({});
      repo.merge(cfg, {
        tipoFacturacion: data.tipoFacturacion,
        plantillaPredeterminada: data.plantillaPredeterminadaId ? ({ id: data.plantillaPredeterminadaId } as any) : null,
        timbradoDetallePredeterminado: data.timbradoDetallePredeterminadoId ? ({ id: data.timbradoDetallePredeterminadoId } as any) : null,
        permitirEditarNumeroPreimpreso: !!data.permitirEditarNumeroPreimpreso,
      });
      await setEntityUserTracking(dataSource, cfg, uid(), true);
      return await repo.save(cfg);
    } catch (error) {
      console.error('Error saving facturacion config:', error);
      throw error;
    }
  });

  ipcMain.handle('anular-factura', async (_e: any, id: number, motivo: string) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'FACTURACION_ANULAR');
      const repo = dataSource.getRepository(Factura);
      const entity = await repo.findOneBy({ id });
      if (!entity) throw new Error(`Factura ${id} not found`);
      if (entity.estado === EstadoFactura.ANULADA) throw new Error('La factura ya esta anulada');
      entity.estado = EstadoFactura.ANULADA;
      entity.motivoAnulacion = motivo;
      entity.fechaAnulacion = new Date();
      await setEntityUserTracking(dataSource, entity, uid(), true);
      return await repo.save(entity);
    } catch (error) {
      console.error(`Error anulando factura ${id}:`, error);
      throw error;
    }
  });
}

/**
 * #411: campos de cabecera que acepta `create-factura` del payload. El resto
 * (id, estado, número, fecha, tipo, cdc, anulación, auditoría) lo pone el
 * servidor. Los importes solo cuentan en una llamada vieja sin `items` (#240).
 */
const CABECERA_FACTURA_PERMITIDA = [
  'venta', 'cliente', 'plantilla', 'moneda', 'tipoCambio', 'condicionVenta',
  'nombreCliente', 'ruc', 'direccion', 'email',
  'gravada10', 'gravada5', 'exenta', 'iva10', 'iva5', 'descuento', 'total',
];

/**
 * #416: si la factura pasa el total de su venta, o la venta está cancelada,
 * queda en el log. Solo registra: no rechaza (decisión del propietario,
 * 27/12/2026; la «CONSUMISION» con monto a mano es práctica diaria).
 */
/**
 * Decimales de la moneda de la factura (#418), para redondear el IVA. Sin
 * moneda, o si no se encuentra, 0 (guaraníes): el redondeo de siempre.
 */
async function decimalesMoneda(manager: any, moneda: any): Promise<number> {
  const id = Number(typeof moneda === 'object' ? moneda?.id : moneda) || null;
  if (!id) return 0;
  const m: any = await manager.getRepository(Moneda).findOne({ where: { id } });
  return Number(m?.decimales) || 0;
}

async function registrarSiSuperaVenta(manager: any, factura: any, creada: any, usuarioId: any): Promise<void> {
  const ventaId = Number(factura?.venta?.id ?? factura?.ventaId ?? factura?.venta_id) || null;
  if (!ventaId || !creada) return;
  try {
    const venta: any = await manager.getRepository(Venta).findOne({ where: { id: ventaId } });
    if (!venta) return;
    // `ventas.total` no se llena al cobrar: lo cobrado se arma con los ítems
    // activos (precio + adicionales − descuento) más el envío. El ajuste global
    // F9 no queda guardado en la venta, así que no entra: con un recargo F9 el
    // log puede salir de más (es solo un registro).
    const items: any[] = await manager.getRepository(VentaItem).find({
      where: { venta: { id: ventaId }, estado: EstadoVentaItem.ACTIVO },
    });
    const cobrado = items.reduce((a, vi) => a + Number(vi.cantidad || 0) * precioUnitarioFacturable(vi), 0)
      + (Number(venta.costoDelivery) || 0);
    const exceso = excesoSobreVenta(creada.total, cobrado, creada.moneda?.decimales);
    const cancelada = venta.estado === VentaEstado.CANCELADA;
    if (!exceso && !cancelada) return;
    console.warn('[facturacion] Factura por encima de la venta (solo aviso)', JSON.stringify({
      factura: creada.numeroCompleto ?? creada.id,
      venta: ventaId,
      ventaEstado: venta.estado,
      totalVenta: cobrado,
      totalFactura: Number(creada.total) || 0,
      diferencia: exceso,
      usuario: usuarioId ?? null,
    }));
  } catch (e) {
    // Un aviso nunca frena la emisión.
    console.warn('[facturacion] No se pudo comparar la factura con la venta', e);
  }
}

/** Campos de una línea que acepta el servidor; el total se recalcula. */
function lineaFacturaPermitida(it: any): any {
  const linea: any = {
    descripcion: it?.descripcion,
    cantidad: Number(it?.cantidad),
    unidadMedida: it?.unidadMedida,
    precioUnitario: Number(it?.precioUnitario),
    ivaTipo: Number(it?.ivaTipo ?? 10),
    descuento: 0,
  };
  const productoId = Number(it?.producto?.id ?? it?.productoId) || null;
  if (productoId) linea.producto = { id: productoId };
  const ventaItemId = Number(it?.ventaItem?.id ?? it?.ventaItemId ?? it?.venta_item_id) || null;
  if (ventaItemId) linea.ventaItem = { id: ventaItemId };
  linea.total = totalLineaFactura(linea);
  return linea;
}

/**
 * #240: líneas con cantidad y precio válidos, descuento global dentro de la
 * suma, y cada línea que apunta a un ítem de venta tiene que ser de la venta
 * de la factura, estar ACTIVO, no repetirse y no pasar la cantidad vendida.
 * Las líneas libres (sin ventaItem: CONSUMISION, envío, recargo) pasan.
 * Tope por factura, no acumulado entre facturas (ver plan).
 */
async function validarItemsFactura(manager: any, factura: any, lineas: any[]): Promise<void> {
  for (const it of lineas) {
    if (!String(it.descripcion || '').trim()) throw new Error('Hay una línea de la factura sin descripción');
    if (!isFinite(it.cantidad) || !isFinite(it.precioUnitario)) throw new Error(`Importe inválido en «${it.descripcion}»`);
    if (!(it.cantidad > 0)) throw new Error(`La cantidad de «${it.descripcion}» tiene que ser mayor a 0`);
    if (!(it.precioUnitario >= 0)) throw new Error(`El precio de «${it.descripcion}» no puede ser negativo`);
    if (![0, 5, 10].includes(it.ivaTipo)) throw new Error(`IVA inválido en «${it.descripcion}»: ${it.ivaTipo}`);
  }
  const descuento = Number(factura?.descuento) || 0;
  const suma = lineas.reduce((a, it) => a + it.total, 0);
  if (descuento < 0 || (lineas.length && descuento > suma + 0.005)) {
    throw new Error('El descuento de la factura tiene que estar entre 0 y la suma de las líneas');
  }

  const ventaId = Number(factura?.venta?.id ?? factura?.ventaId ?? factura?.venta_id) || null;
  const vinculadas = lineas.filter((it) => it.ventaItem?.id);
  if (!vinculadas.length) return;
  if (!ventaId) throw new Error('La factura tiene ítems de una venta pero no indica la venta');

  const vistos = new Set<number>();
  for (const it of vinculadas) {
    if (vistos.has(it.ventaItem.id)) throw new Error(`El ítem de venta ${it.ventaItem.id} está repetido en la factura`);
    vistos.add(it.ventaItem.id);
  }

  // En Postgres se bloquean las filas: nadie las cancela mientras se factura.
  // Mismo orden que la cancelación de venta (venta → ítems): sin deadlock.
  if (manager.connection.options.type === 'postgres') {
    await manager.query('SELECT id FROM ventas WHERE id = $1 FOR UPDATE', [ventaId]);
    await manager.query('SELECT id FROM venta_items WHERE id = ANY($1) ORDER BY id FOR UPDATE', [[...vistos]]);
  }
  const ventaItems: any[] = await manager.getRepository(VentaItem).find({
    where: [...vistos].map((id) => ({ id })),
    relations: ['venta'],
  });
  const porId = new Map(ventaItems.map((vi) => [Number(vi.id), vi]));
  for (const it of vinculadas) {
    const id = it.ventaItem.id;
    const vi = porId.get(id);
    if (!vi || Number(vi.venta?.id) !== ventaId || vi.estado !== EstadoVentaItem.ACTIVO) {
      throw new Error(`El ítem ${id} no es un ítem activo de la venta ${ventaId}`);
    }
    if (it.cantidad > Number(vi.cantidad) + 0.001) {
      throw new Error(`La cantidad facturada del ítem ${id} (${it.cantidad}) supera la vendida (${Number(vi.cantidad)})`);
    }
  }
}
