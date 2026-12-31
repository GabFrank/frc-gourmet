import { ipcMain } from 'electron';
import { DataSource, In } from 'typeorm';
import { CajaMayor } from '../../src/app/database/entities/financiero/caja-mayor.entity';
import { CajaMayorSaldo } from '../../src/app/database/entities/financiero/caja-mayor-saldo.entity';
import { CajaMayorMovimiento } from '../../src/app/database/entities/financiero/caja-mayor-movimiento.entity';
import { CajaMayorConfiguracion } from '../../src/app/database/entities/financiero/caja-mayor-configuracion.entity';
import { AcreditacionPos } from '../../src/app/database/entities/financiero/acreditacion-pos.entity';
import { AcreditacionPosEstado } from '../../src/app/database/entities/financiero/banking-enums';
import { GastoCategoria } from '../../src/app/database/entities/financiero/gasto-categoria.entity';
import { Gasto } from '../../src/app/database/entities/financiero/gasto.entity';
import { GastoDetalle } from '../../src/app/database/entities/financiero/gasto-detalle.entity';
import { RetiroCaja } from '../../src/app/database/entities/financiero/retiro-caja.entity';
import { RetiroCajaDetalle } from '../../src/app/database/entities/financiero/retiro-caja-detalle.entity';
import { EntradaVariaCategoria } from '../../src/app/database/entities/financiero/entrada-varia-categoria.entity';
import { EntradaVaria } from '../../src/app/database/entities/financiero/entrada-varia.entity';
import { OperacionFinancieraCategoria } from '../../src/app/database/entities/financiero/operacion-financiera-categoria.entity';
import { OperacionFinanciera } from '../../src/app/database/entities/financiero/operacion-financiera.entity';
import { CuentaBancaria } from '../../src/app/database/entities/financiero/cuenta-bancaria.entity';
import { MovimientoBancarioTipo } from '../../src/app/database/entities/financiero/movimiento-bancario.entity';
import { registrarMovimientoBancario } from '../utils/movimiento-bancario.utils';
import { CuentaPorPagarCuota } from '../../src/app/database/entities/financiero/cuenta-por-pagar-cuota.entity';
import { Compra } from '../../src/app/database/entities/compras/compra.entity';
import { CuentaPorCobrarCuota } from '../../src/app/database/entities/financiero/cuenta-por-cobrar-cuota.entity';
import { CajaMayorEstado, TipoMovimiento, GastoEstado, GastoDestinoTipo, RetiroCajaEstado, RetiroCajaOrigen } from '../../src/app/database/entities/financiero/caja-mayor-enums';
import { Caja, CajaEstado } from '../../src/app/database/entities/financiero/caja.entity';
import { Conteo } from '../../src/app/database/entities/financiero/conteo.entity';
import { ConteoDetalle } from '../../src/app/database/entities/financiero/conteo-detalle.entity';
import { MonedaBillete } from '../../src/app/database/entities/financiero/moneda-billete.entity';
import { FormasPago } from '../../src/app/database/entities/compras/forma-pago.entity';
import { TipoOperacionFinanciera, DiferenciaDestinoTipo } from '../../src/app/database/entities/financiero/operaciones-financieras-enums';
import { setEntityUserTracking } from '../utils/entity.utils';
import { Usuario } from '../../src/app/database/entities/personas/usuario.entity';
import { Permission } from '../../src/app/database/entities/personas/permission.entity';
import { esIngreso, actualizarSaldoCajaMayor } from './caja-mayor-utils';
import { ensurePermission, getEffectiveUser } from '../utils/auth.utils';
import {
  assertCajaOperableConAjuste,
  cajaAbiertaDeDispositivo,
  emitirCambioDeCajaAjustada,
  errorCajaAbiertaDuplicada,
  estamparTrazaAjuste,
  guardarAperturaTraduciendoDuplicado,
  withAperturaCajaLock,
} from '../utils/caja-abierta.utils';
import { enTransaccionSiPostgres } from '../utils/tx.utils';
import { emitCajaCambio } from '../utils/mesa-emit.utils';
import { bloquearSiPagoConsolidado } from './pago-consolidado-guard';
import { PagoOrigenTipo } from '../../src/app/database/entities/financiero/pago-consolidado-enums';
import { Vale } from '../../src/app/database/entities/rrhh/vale.entity';
import { ValeEstado } from '../../src/app/database/entities/rrhh/vale-estado.enum';
import { generarRetiroDelCierre } from './retiro-cierre.util';
import { getMovimientosBancariosUnificados } from '../utils/movimientos-bancarios';
import { dispatchEvento } from '../services/notificacion.service';
import { selectUsuarioPublico } from '../utils/select-usuario-publico.util';
import { dispararEventoFt } from '../services/funciones-tareas/eventos';
import { FtEvento, FtEventoCaja } from '../../src/app/database/entities/rrhh/funciones-tareas/ft.enums';
import { ajustarSaldoCuentaBancaria } from '../utils/saldo-atomico.utils';

// Alias local para mantener firma legacy de actualizarSaldo
const actualizarSaldo = actualizarSaldoCajaMayor;

/**
 * Arma y despacha el resumen de cierre de caja por las notificaciones
 * configuradas (WhatsApp/email). No debe romper el cierre si falla el envio.
 */
async function notificarCierreCajaMayor(dataSource: DataSource, cajaId: number): Promise<void> {
  try {
    const repo = dataSource.getRepository(CajaMayor);
    const caja = await repo.findOne({
      where: { id: cajaId },
      relations: ['responsable', 'responsable.persona', 'saldos', 'saldos.moneda', 'saldos.formaPago'],
    });
    if (!caja) return;

    const responsable = caja.responsable?.persona?.nombre || caja.responsable?.nickname || '-';
    const fmtFecha = (d?: Date) => (d ? new Date(d).toLocaleString('es-PY') : '-');
    const fmtNum = (n: any) => Number(n || 0).toLocaleString('es-PY', { maximumFractionDigits: 2 });

    const saldos = (caja.saldos || []).filter((s: any) => Number(s.saldo) !== 0);
    const lineasSaldos = saldos.length
      ? saldos
          .map((s: any) => `• ${s.moneda?.simbolo || ''} ${s.formaPago?.nombre || '-'}: ${fmtNum(s.saldo)}`)
          .join('\n')
      : '• (sin saldos)';

    const texto =
      `🧾 *CIERRE DE CAJA MAYOR*\n` +
      `Caja: ${caja.nombre}\n` +
      `Responsable: ${responsable}\n` +
      `Apertura: ${fmtFecha(caja.fechaApertura)}\n` +
      `Cierre: ${fmtFecha(caja.fechaCierre)}\n\n` +
      `*Saldos:*\n${lineasSaldos}`;

    const html =
      `<h3>🧾 Cierre de Caja Mayor</h3>` +
      `<p><b>Caja:</b> ${caja.nombre}<br>` +
      `<b>Responsable:</b> ${responsable}<br>` +
      `<b>Apertura:</b> ${fmtFecha(caja.fechaApertura)}<br>` +
      `<b>Cierre:</b> ${fmtFecha(caja.fechaCierre)}</p>` +
      `<p><b>Saldos:</b></p><ul>` +
      (saldos.length
        ? saldos.map((s: any) => `<li>${s.moneda?.simbolo || ''} ${s.formaPago?.nombre || '-'}: ${fmtNum(s.saldo)}</li>`).join('')
        : '<li>(sin saldos)</li>') +
      `</ul>`;

    await dispatchEvento('CAJA_CIERRE', {
      asunto: `CIERRE DE CAJA: ${caja.nombre}`,
      texto,
      html,
      dedupeKey: `caja-${caja.id}`,
    });
  } catch (e) {
    console.warn('[caja-mayor] no se pudo notificar el cierre:', (e as Error).message);
  }
}

// #350: campos que update-caja-mayor no acepta (tienen su propio flujo o los pone el sistema).
const CAJA_MAYOR_CAMPOS_NO_EDITABLES = [
  'estado', 'fechaApertura', 'fechaCierre', 'responsable', 'activo', 'saldos', 'movimientos',
];

export function registerCajaMayorHandlers(dataSource: DataSource, getCurrentUser: () => Usuario | null) {

  // Anula una operacion financiera completa DENTRO de una transaccion ya abierta:
  // marca la OperacionFinanciera como anulada, revierte TODOS sus movimientos de
  // caja (ej. los dos lados de un cambio de divisa) y revierte el saldo bancario
  // cuando aplica (deposito/retiro). Reusado por anular-operacion-financiera y por
  // anular-caja-mayor-movimiento (cuando el movimiento pertenece a una operacion).
  const anularOperacionFinancieraTx = async (
    queryRunner: any,
    opId: number,
    motivo: string,
    currentUser: Usuario | null,
  ): Promise<void> => {
    const opRepo = queryRunner.manager.getRepository(OperacionFinanciera);
    const op = await opRepo.findOne({
      where: { id: opId },
      relations: ['cuentaBancariaOrigen', 'cuentaBancariaDestino'],
    });
    if (!op) throw new Error(`OperacionFinanciera ${opId} no encontrada`);
    if (op.anulado) throw new Error('La operacion ya esta anulada');

    op.anulado = true;
    await setEntityUserTracking(dataSource, op, currentUser?.id, true);
    await queryRunner.manager.save(OperacionFinanciera, op);

    const movRepo = queryRunner.manager.getRepository(CajaMayorMovimiento);
    const movs = await movRepo.find({
      where: { operacionFinancieraId: opId },
      relations: ['cajaMayor', 'moneda', 'formaPago'],
    });

    for (const mov of movs) {
      if (mov.tipoMovimiento === TipoMovimiento.ANULACION) continue;
      // No re-anular un movimiento que ya tiene su contra-movimiento.
      const yaAnulado = await movRepo.findOne({ where: { referenciaAnulacion: { id: mov.id } as any } });
      if (yaAnulado) continue;

      const contra = queryRunner.manager.create(CajaMayorMovimiento, {
        cajaMayor: mov.cajaMayor,
        tipoMovimiento: TipoMovimiento.ANULACION,
        moneda: mov.moneda,
        formaPago: mov.formaPago,
        monto: mov.monto,
        fecha: new Date(),
        observacion: `ANULACION OP. FIN. #${opId}: ${motivo}`.toUpperCase(),
        operacionFinancieraId: opId,
        referenciaAnulacion: mov,
      });
      if (currentUser) contra.responsable = currentUser;
      await setEntityUserTracking(dataSource, contra, currentUser?.id, false);
      await queryRunner.manager.save(CajaMayorMovimiento, contra);

      const tipoContrario = esIngreso(mov.tipoMovimiento)
        ? TipoMovimiento.AJUSTE_NEGATIVO
        : TipoMovimiento.AJUSTE_POSITIVO;
      await actualizarSaldo(queryRunner, mov.cajaMayor.id, mov.moneda.id, mov.formaPago.id, Number(mov.monto), tipoContrario);
    }

    const cbRepo = queryRunner.manager.getRepository(CuentaBancaria);
    if (op.tipoOperacion === TipoOperacionFinanciera.DEPOSITO_BANCARIO && op.cuentaBancariaDestino) {
      const cb = await cbRepo.findOne({ where: { id: op.cuentaBancariaDestino.id } });
      if (cb) {
        cb.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cb.id, -(Number(op.montoDestino || 0)));
        await registrarMovimientoBancario(queryRunner.manager, dataSource, {
          cuentaBancariaId: cb.id,
          tipo: MovimientoBancarioTipo.AJUSTE_NEGATIVO,
          monto: Number(op.montoDestino || 0),
          observacion: `ANULACION DEPOSITO OP.FIN #${op.id}`,
          responsable: getEffectiveUser(getCurrentUser),
        });
      }
    } else if (op.tipoOperacion === TipoOperacionFinanciera.RETIRO_BANCARIO && op.cuentaBancariaOrigen) {
      const cb = await cbRepo.findOne({ where: { id: op.cuentaBancariaOrigen.id } });
      if (cb) {
        cb.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cb.id, Number(op.montoOrigen || 0));
        await registrarMovimientoBancario(queryRunner.manager, dataSource, {
          cuentaBancariaId: cb.id,
          tipo: MovimientoBancarioTipo.AJUSTE_POSITIVO,
          monto: Number(op.montoOrigen || 0),
          observacion: `ANULACION RETIRO OP.FIN #${op.id}`,
          responsable: getEffectiveUser(getCurrentUser),
        });
      }
    } else if (op.tipoOperacion === TipoOperacionFinanciera.TRANSFERENCIA_BANCARIA) {
      // Revertir AMBAS cuentas: devolver a origen, quitar de destino.
      if (op.cuentaBancariaOrigen) {
        const cbO = await cbRepo.findOne({ where: { id: op.cuentaBancariaOrigen.id } });
        if (cbO) {
          cbO.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cbO.id, Number(op.montoOrigen || 0));
          await registrarMovimientoBancario(queryRunner.manager, dataSource, {
            cuentaBancariaId: cbO.id,
            tipo: MovimientoBancarioTipo.AJUSTE_POSITIVO,
            monto: Number(op.montoOrigen || 0),
            observacion: `ANULACION TRANSFERENCIA BANCARIA (ORIGEN) OP.FIN #${op.id}`,
            responsable: getEffectiveUser(getCurrentUser),
          });
        }
      }
      if (op.cuentaBancariaDestino) {
        const cbD = await cbRepo.findOne({ where: { id: op.cuentaBancariaDestino.id } });
        if (cbD) {
          cbD.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cbD.id, -(Number(op.montoDestino || 0)));
          await registrarMovimientoBancario(queryRunner.manager, dataSource, {
            cuentaBancariaId: cbD.id,
            tipo: MovimientoBancarioTipo.AJUSTE_NEGATIVO,
            monto: Number(op.montoDestino || 0),
            observacion: `ANULACION TRANSFERENCIA BANCARIA (DESTINO) OP.FIN #${op.id}`,
            responsable: getEffectiveUser(getCurrentUser),
          });
        }
      }
    }
  };

  // ===================== CAJA MAYOR CRUD =====================

  ipcMain.handle('get-cajas-mayor', async () => {
    try {
      const repo = dataSource.getRepository(CajaMayor);
      return await repo.find({
        relations: ['responsable', 'responsable.persona', 'saldos', 'saldos.moneda', 'saldos.formaPago'],
        order: { fechaApertura: 'DESC' },
      });
    } catch (error) {
      console.error('Error getting cajas mayor:', error);
      throw error;
    }
  });

  ipcMain.handle('get-caja-mayor', async (_event: any, id: number) => {
    try {
      const repo = dataSource.getRepository(CajaMayor);
      return await repo.findOne({
        where: { id },
        relations: ['responsable', 'responsable.persona', 'saldos', 'saldos.moneda', 'saldos.formaPago'],
      });
    } catch (error) {
      console.error(`Error getting caja mayor ID ${id}:`, error);
      throw error;
    }
  });

  ipcMain.handle('create-caja-mayor', async (_event: any, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'FINANCIERO_CAJA_GESTIONAR');
      const repo = dataSource.getRepository(CajaMayor);
      // #350: solo los campos de alta; id, estado, fechas, activo y saldos los pone el sistema.
      const nombre = String(data?.nombre ?? '').trim().toUpperCase();
      if (!nombre) throw new Error('El nombre de la caja mayor es obligatorio');
      if (nombre.length > 100) throw new Error('El nombre de la caja mayor admite hasta 100 caracteres');
      let responsable: Usuario | null = null;
      if (data?.responsable?.id != null) {
        responsable = await dataSource.getRepository(Usuario).findOneBy({ id: Number(data.responsable.id) });
        if (!responsable) throw new Error(`Usuario responsable ID ${data.responsable.id} no existe`);
      }
      const entity = repo.create({
        nombre,
        descripcion: data?.descripcion ? String(data.descripcion).trim().toUpperCase() : null,
        ...(responsable ? { responsable } : {}),
        fechaApertura: new Date(),
        estado: CajaMayorEstado.ABIERTA,
      } as any);
      await setEntityUserTracking(dataSource, entity, getCurrentUser()?.id, false);
      const saved: any = await repo.save(entity);
      // Funciones y Tareas: post-commit, nunca lanza ni demora la apertura.
      dispararEventoFt(dataSource, FtEvento.CAJA_ABIERTA, saved?.id, FtEventoCaja.MAYOR, getCurrentUser()?.id);
      return saved;
    } catch (error) {
      console.error('Error creating caja mayor:', error);
      throw error;
    }
  });

  ipcMain.handle('update-caja-mayor', async (_event: any, id: number, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'FINANCIERO_CAJA_GESTIONAR');
      const repo = dataSource.getRepository(CajaMayor);
      const entity = await repo.findOneBy({ id });
      if (!entity) throw new Error(`Caja Mayor ID ${id} not found`);
      // #350: solo nombre y descripcion. Estado, fechas, responsable y saldos tienen su propio flujo
      // (el cierre va por cerrar-caja-mayor, con validacion).
      // Clientes de versiones anteriores cerraban con update({estado:'CERRADA', fechaCierre}):
      // ese caso exacto pasa por el cierre validado (con la hora del servidor).
      const claves = Object.keys(data || {}).filter((k) => data[k] !== undefined);
      if (data?.estado === CajaMayorEstado.CERRADA && claves.every((k) => k === 'estado' || k === 'fechaCierre')) {
        console.warn(`[caja-mayor] cierre por update-caja-mayor (cliente viejo) → cierre validado, caja ${id}`);
        return await cerrarCajaMayorValidado(id);
      }
      const prohibidos = CAJA_MAYOR_CAMPOS_NO_EDITABLES.filter((k) => data && data[k] !== undefined);
      if (data && data.id !== undefined && Number(data.id) !== Number(id)) prohibidos.push('id');
      if (prohibidos.length) {
        throw new Error(`CAMPO_NO_EDITABLE: ${prohibidos.join(', ')}. Para cerrar la caja mayor use «Cerrar caja mayor».`);
      }
      const cambios: any = {};
      if (data && data.nombre !== undefined) {
        const nombre = String(data.nombre ?? '').trim().toUpperCase();
        if (!nombre) throw new Error('El nombre de la caja mayor es obligatorio');
        if (nombre.length > 100) throw new Error('El nombre de la caja mayor admite hasta 100 caracteres');
        cambios.nombre = nombre;
      }
      if (data && data.descripcion !== undefined) {
        const descripcion = data.descripcion == null ? '' : String(data.descripcion).trim().toUpperCase();
        if (descripcion.length > 255) throw new Error('La descripcion de la caja mayor admite hasta 255 caracteres');
        cambios.descripcion = descripcion || null;
      }
      if (!Object.keys(cambios).length) return entity;
      const usuarioId = getEffectiveUser(getCurrentUser)?.id;
      if (usuarioId) cambios.updatedBy = { id: usuarioId };
      await repo.update(id, cambios);
      return await repo.findOneBy({ id });
    } catch (error) {
      console.error(`Error updating caja mayor ID ${id}:`, error);
      throw error;
    }
  });

  // #350: el cierre se valida y es atomico (solo una ABIERTA y activa pasa a CERRADA, una sola vez).
  const cerrarCajaMayorValidado = async (id: number) => {
    const repo = dataSource.getRepository(CajaMayor);
    const entity = await repo.findOneBy({ id });
    if (!entity) throw new Error(`Caja Mayor ID ${id} not found`);
    const motivo = (c: CajaMayor) => c.activo === false
      ? 'CAJA_MAYOR_INACTIVA: la caja mayor esta desactivada'
      : 'CAJA_MAYOR_YA_CERRADA: la caja mayor ya esta cerrada';
    if (entity.activo === false || entity.estado !== CajaMayorEstado.ABIERTA) throw new Error(motivo(entity));
    const usuarioId = getEffectiveUser(getCurrentUser)?.id;
    const res = await dataSource.createQueryBuilder()
      .update(CajaMayor)
      .set({
        estado: CajaMayorEstado.CERRADA,
        fechaCierre: new Date(),
        ...(usuarioId ? { updatedBy: { id: usuarioId } } : {}),
      } as any)
      .where({ id, estado: CajaMayorEstado.ABIERTA, activo: true })
      .execute();
    if (!res.affected) {
      const ahora = await repo.findOneBy({ id });
      throw new Error(motivo(ahora || entity));
    }
    const saved = await repo.findOneBy({ id });
    // Notificar el cierre (no bloquea ni rompe el cierre si falla el envio).
    notificarCierreCajaMayor(dataSource, id).catch(() => undefined);
    // Funciones y Tareas: post-commit, nunca lanza ni demora el cierre.
    dispararEventoFt(dataSource, FtEvento.CAJA_CERRADA, id, FtEventoCaja.MAYOR, usuarioId);
    return saved;
  };

  ipcMain.handle('cerrar-caja-mayor', async (_event: any, id: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'FINANCIERO_CAJA_GESTIONAR');
      return await cerrarCajaMayorValidado(id);
    } catch (error) {
      console.error(`Error cerrando caja mayor ID ${id}:`, error);
      throw error;
    }
  });

  // ===================== CAJA MAYOR SALDOS =====================

  ipcMain.handle('get-caja-mayor-saldos', async (_event: any, cajaMayorId: number) => {
    try {
      const repo = dataSource.getRepository(CajaMayorSaldo);
      return await repo.find({
        where: { cajaMayor: { id: cajaMayorId } },
        relations: ['moneda', 'formaPago'],
        order: { moneda: { denominacion: 'ASC' } },
      });
    } catch (error) {
      console.error(`Error getting saldos for caja mayor ${cajaMayorId}:`, error);
      throw error;
    }
  });

  ipcMain.handle('recalcular-saldos', async (_event: any, cajaMayorId: number) => {
    await ensurePermission(dataSource, getCurrentUser, 'FINANCIERO_CAJA_GESTIONAR');
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      // Eliminar saldos actuales
      await queryRunner.manager.delete(CajaMayorSaldo, { cajaMayor: { id: cajaMayorId } });

      // Recalcular desde movimientos (excluyendo anulados)
      const movimientos = await queryRunner.manager.find(CajaMayorMovimiento, {
        where: { cajaMayor: { id: cajaMayorId } },
        relations: ['moneda', 'formaPago'],
      });

      // Agrupar por moneda+formaPago
      const saldosMap = new Map<string, { monedaId: number; formaPagoId: number; saldo: number }>();
      for (const mov of movimientos) {
        // Saltar movimientos que fueron anulados (tienen un contra-movimiento apuntando a ellos)
        const key = `${mov.moneda.id}-${mov.formaPago.id}`;
        if (!saldosMap.has(key)) {
          saldosMap.set(key, { monedaId: mov.moneda.id, formaPagoId: mov.formaPago.id, saldo: 0 });
        }
        const entry = saldosMap.get(key)!;
        const delta = esIngreso(mov.tipoMovimiento) ? Number(mov.monto) : -Number(mov.monto);
        entry.saldo += delta;
      }

      // Crear saldos recalculados
      for (const entry of saldosMap.values()) {
        const saldo = queryRunner.manager.create(CajaMayorSaldo, {
          cajaMayor: { id: cajaMayorId },
          moneda: { id: entry.monedaId },
          formaPago: { id: entry.formaPagoId },
          saldo: entry.saldo,
        });
        await queryRunner.manager.save(CajaMayorSaldo, saldo);
      }

      await queryRunner.commitTransaction();
      return { success: true };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      console.error(`Error recalculando saldos caja mayor ${cajaMayorId}:`, error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  });

  // ===================== CAJA MAYOR MOVIMIENTOS =====================

  ipcMain.handle('get-caja-mayor-movimientos', async (_event: any, cajaMayorId: number, filtros?: any) => {
    try {
      const repo = dataSource.getRepository(CajaMayorMovimiento);
      const qb = repo.createQueryBuilder('mov')
        .leftJoinAndSelect('mov.moneda', 'moneda')
        .leftJoinAndSelect('mov.formaPago', 'formaPago')
        .leftJoinAndSelect('mov.responsable', 'responsable')
        .leftJoinAndSelect('responsable.persona', 'persona')
        .leftJoinAndSelect('mov.gasto', 'gasto')
        .leftJoinAndSelect('gasto.proveedor', 'proveedor')
        .leftJoinAndSelect('mov.retiroCaja', 'retiroCaja')
        .leftJoinAndSelect('mov.referenciaAnulacion', 'referenciaAnulacion')
        .where('mov.caja_mayor_id = :cajaMayorId', { cajaMayorId })
        .orderBy('mov.fecha', 'DESC')
        .addOrderBy('mov.id', 'DESC');

      if (filtros?.fechaDesde) {
        qb.andWhere('mov.fecha >= :fechaDesde', { fechaDesde: filtros.fechaDesde });
      }
      if (filtros?.fechaHasta) {
        qb.andWhere('mov.fecha <= :fechaHasta', { fechaHasta: filtros.fechaHasta });
      }
      if (filtros?.tipoMovimiento) {
        qb.andWhere('mov.tipo_movimiento = :tipo', { tipo: filtros.tipoMovimiento });
      }
      if (filtros?.responsableId) {
        qb.andWhere('mov.responsable_id = :responsableId', { responsableId: filtros.responsableId });
      }
      if (filtros?.proveedorId) {
        qb.andWhere('gasto.proveedor_id = :proveedorId', { proveedorId: filtros.proveedorId });
      }
      // Por defecto se ocultan las contra-anulaciones; el original se decora con info de su anulacion.
      if (!filtros?.incluirAnulaciones) {
        qb.andWhere('mov.referencia_anulacion_id IS NULL');
      }

      // Decora cada item con info de su anulacion (si fue anulado).
      const decorar = async (items: any[]) => {
        if (!items.length) return items;
        const ids = items.map((m: any) => m.id);
        const anulaciones = await repo.createQueryBuilder('a')
          .leftJoinAndSelect('a.responsable', 'r')
          .leftJoinAndSelect('r.persona', 'p')
          .loadRelationIdAndMap('a.referenciaAnulacionId', 'a.referenciaAnulacion')
          .where('a.referencia_anulacion_id IN (:...ids)', { ids })
          .getMany();
        const byOrigId = new Map<number, any>();
        for (const a of anulaciones) {
          const origId = (a as any).referenciaAnulacionId;
          if (!origId) continue;
          byOrigId.set(origId, {
            id: a.id,
            fecha: a.fecha,
            motivo: ((a as any).observacion || '').replace(/^ANULACION:\s*/i, '').trim(),
            responsableNombre:
              (a as any).responsable?.persona?.nombre ||
              (a as any).responsable?.nickname ||
              null,
          });
        }
        for (const m of items) {
          (m as any).anulacion = byOrigId.get(m.id) || null;
        }
        return items;
      };

      // Paginacion (devuelve { items, total } cuando se pasa pageSize)
      if (filtros?.pageSize != null) {
        const pageSize = Number(filtros.pageSize) || 15;
        const page = Math.max(0, Number(filtros.page) || 0);
        qb.skip(page * pageSize).take(pageSize);
        const [items, total] = await qb.getManyAndCount();
        await decorar(items);
        return { items, total };
      }

      const items = await qb.getMany();
      await decorar(items);
      return items;
    } catch (error) {
      console.error(`Error getting movimientos for caja mayor ${cajaMayorId}:`, error);
      throw error;
    }
  });

  // ===================== MOVIMIENTOS CONSOLIDADOS (CAJA + BANCOS) =====================

  // Etiquetas humanizadas para el panel financiero consolidado.
  const tipoLabelCaja: Record<string, string> = {
    INGRESO_RETIRO_CAJA: 'Retiro de Caja (entrada)',
    INGRESO_CIERRE_CAJA: 'Cierre de Caja',
    INGRESO_ENTRADA_VARIA: 'Entrada Varia',
    INGRESO_OPERACION_FINANCIERA: 'Operacion Financiera (entrada)',
    INGRESO_RETIRO_BANCO: 'Retiro de Banco',
    INGRESO_COBRO_CUOTA_PRESTAMO_FUNCIONARIO: 'Cobro cuota prestamo func.',
    INGRESO_COBRO_CUENTA_POR_COBRAR: 'Cobro cuenta por cobrar',
    TRANSFERENCIA_ENTRADA: 'Transferencia (entrada)',
    AJUSTE_POSITIVO: 'Ajuste (+)',
    EGRESO_GASTO: 'Gasto',
    EGRESO_COMPRA: 'Compra',
    EGRESO_CUOTA_COMPRA: 'Cuota compra',
    EGRESO_CUOTA_PRESTAMO: 'Cuota prestamo',
    EGRESO_VALE: 'Vale',
    EGRESO_SALARIO: 'Salario',
    EGRESO_CHEQUE: 'Cheque',
    EGRESO_OPERACION_FINANCIERA: 'Operacion Financiera (salida)',
    EGRESO_DEPOSITO_BANCO: 'Deposito a Banco',
    EGRESO_CAJA_INICIAL: 'Caja Inicial (salida)',
    EGRESO_DESEMBOLSO_PRESTAMO_FUNCIONARIO: 'Desembolso prestamo func.',
    TRANSFERENCIA_SALIDA: 'Transferencia (salida)',
    AJUSTE_NEGATIVO: 'Ajuste (-)',
    ANULACION: 'Anulacion',
  };
  const tipoLabelBanco: Record<string, string> = {
    MANUAL: 'Ajuste manual',
    ENTRADA_MANUAL: 'Entrada manual',
    SALIDA_MANUAL: 'Salida manual',
    AJUSTE_POSITIVO: 'Ajuste (+)',
    AJUSTE_NEGATIVO: 'Ajuste (-)',
    CHEQUE_COBRADO: 'Cheque cobrado',
    ACREDITACION_POS: 'Acreditacion POS',
    DEPOSITO: 'Deposito bancario',
    RETIRO: 'Retiro bancario',
    ENTRADA_VARIA: 'Entrada Varia',
    GASTO: 'Gasto',
    VALE: 'Vale',
    COBRO_CLIENTE: 'Cobro cliente',
  };

  // Agrupa los CajaMayorMovimiento crudos en filas unificadas (un gasto/retiro con
  // varias monedas/formas de pago colapsa a una fila con N detalles). Portado de
  // consolidarMovimientos() del componente.
  const consolidarCaja = (movimientos: any[]): any[] => {
    const grupos = new Map<string, any>();
    const ordenados = [...movimientos].sort(
      (a, b) => new Date(a.fecha).getTime() - new Date(b.fecha).getTime(),
    );
    for (const mov of ordenados) {
      const gastoId = mov.gasto?.id;
      const retiroCajaId = mov.retiroCaja?.id;
      const conteoId = mov.conteo?.id;
      const isAnulacion = mov.tipoMovimiento === 'ANULACION';
      const contraDeId = mov.referenciaAnulacion?.id;
      // El egreso de caja inicial genera un movimiento por moneda con el mismo
      // conteo; se agrupan en una sola fila para poder "abrir caja con este conteo".
      // Un pago consolidado con lineas en dos monedas genera dos movimientos:
      // son UN evento y van en una sola fila, igual que un gasto multi-detalle.
      // Va primero que `gastoId` porque el evento de un solo gasto tambien setea
      // la referencia clasica.
      const pagoConsolidadoId = mov.pagoConsolidadoId ?? null;
      const key = pagoConsolidadoId ? `pagocons-${pagoConsolidadoId}` :
                  gastoId ? `gasto-${gastoId}` :
                  retiroCajaId ? `retiro-${retiroCajaId}` :
                  conteoId ? `conteo-${conteoId}` :
                  `mov-${mov.id}`;

      if (isAnulacion && (gastoId || retiroCajaId) && grupos.has(key)) {
        const grupo = grupos.get(key);
        grupo.esAnulacion = true;
        grupo.movimientoIds.push(mov.id);
        continue;
      }

      const detalle = {
        monedaSimbolo: mov.moneda?.simbolo || '-',
        formaPagoNombre: mov.formaPago?.nombre || '-',
        monto: Number(mov.monto),
      };

      if (grupos.has(key)) {
        const grupo = grupos.get(key);
        grupo.detalles.push(detalle);
        grupo.movimientoIds.push(mov.id);
      } else {
        const tipo: string = mov.tipoMovimiento || '';
        const ingreso = tipo.startsWith('INGRESO') || tipo.startsWith('AJUSTE_POS') || tipo === 'TRANSFERENCIA_ENTRADA';
        grupos.set(key, {
          fuente: 'CAJA',
          fuenteLabel: 'CAJA MAYOR',
          fuenteCuentaId: undefined,
          fecha: mov.fecha,
          tipoMovimiento: tipo,
          tipoLabel: tipoLabelCaja[tipo] || tipo,
          tipoIsIngreso: ingreso,
          detalles: [detalle],
          responsableNombre: mov.responsable?.persona?.nombre || mov.responsable?.nickname || '-',
          observacion: mov.observacion || '-',
          observacionRaw: mov.observacionRaw ?? mov.observacion ?? '',
          anulado: !!mov.anulacion,
          origen: '',
          gastoId,
          retiroCajaId,
          conteoId,
          // Se propaga al grupo para que la fila ofrezca "ver detalle" del evento.
          pagoConsolidadoId,
          movimientoIds: [mov.id],
          esAnulacion: isAnulacion || !!contraDeId,
          anulacion: mov.anulacion || null,
          contraDeId: contraDeId || undefined,
        });
      }
    }
    return Array.from(grupos.values());
  };

  ipcMain.handle('get-movimientos-caja-mayor-consolidados', async (_event: any, cajaMayorId: number, filtros?: any) => {
    try {
      const fuente: string = filtros?.fuente || 'TODO'; // 'TODO' | 'CAJA' | 'BANCO' | '<accountId>'
      const cuentasVisibles: number[] = (filtros?.cuentasBancariasIds || []).map((n: any) => Number(n));
      const incluirCaja = fuente === 'TODO' || fuente === 'CAJA';
      const fuenteEsCuenta = fuente !== 'TODO' && fuente !== 'CAJA' && fuente !== 'BANCO';
      const incluirBanco = fuente === 'TODO' || fuente === 'BANCO' || fuenteEsCuenta;

      let unificados: any[] = [];

      // ---- Rama caja ----
      if (incluirCaja) {
        const repo = dataSource.getRepository(CajaMayorMovimiento);
        const qb = repo.createQueryBuilder('mov')
          .leftJoinAndSelect('mov.moneda', 'moneda')
          .leftJoinAndSelect('mov.formaPago', 'formaPago')
          .leftJoinAndSelect('mov.responsable', 'responsable')
          .leftJoinAndSelect('responsable.persona', 'persona')
          .leftJoinAndSelect('mov.gasto', 'gasto')
          .leftJoinAndSelect('gasto.proveedor', 'proveedor')
          .leftJoinAndSelect('gasto.gastoCategoria', 'gastoCategoria')
          .leftJoinAndSelect('mov.retiroCaja', 'retiroCaja')
          .leftJoinAndSelect('retiroCaja.caja', 'retiroCajaCaja')
          .leftJoinAndSelect('mov.conteo', 'conteo')
          .leftJoinAndSelect('mov.referenciaAnulacion', 'referenciaAnulacion')
          .where('mov.caja_mayor_id = :cajaMayorId', { cajaMayorId })
          .orderBy('mov.fecha', 'DESC')
          .addOrderBy('mov.id', 'DESC');
        if (filtros?.fechaDesde) qb.andWhere('mov.fecha >= :fechaDesde', { fechaDesde: filtros.fechaDesde });
        if (filtros?.fechaHasta) qb.andWhere('mov.fecha <= :fechaHasta', { fechaHasta: filtros.fechaHasta });
        if (filtros?.responsableId) qb.andWhere('mov.responsable_id = :responsableId', { responsableId: filtros.responsableId });
        if (filtros?.proveedorId) qb.andWhere('gasto.proveedor_id = :proveedorId', { proveedorId: filtros.proveedorId });
        if (!filtros?.incluirAnulaciones) qb.andWhere('mov.referencia_anulacion_id IS NULL');

        const cajaItems = await qb.getMany();

        // Decorar con info de anulacion
        if (cajaItems.length) {
          const ids = cajaItems.map((m: any) => m.id);
          const anulaciones = await repo.createQueryBuilder('a')
            .leftJoinAndSelect('a.responsable', 'r')
            .leftJoinAndSelect('r.persona', 'p')
            .loadRelationIdAndMap('a.referenciaAnulacionId', 'a.referenciaAnulacion')
            .where('a.referencia_anulacion_id IN (:...ids)', { ids })
            .getMany();
          const byOrigId = new Map<number, any>();
          for (const a of anulaciones) {
            const origId = (a as any).referenciaAnulacionId;
            if (!origId) continue;
            byOrigId.set(origId, {
              id: a.id,
              fecha: a.fecha,
              motivo: ((a as any).observacion || '').replace(/^ANULACION:\s*/i, '').trim(),
              responsableNombre: (a as any).responsable?.persona?.nombre || (a as any).responsable?.nickname || null,
            });
          }
          for (const m of cajaItems) (m as any).anulacion = byOrigId.get(m.id) || null;
        }

        // ---- Observación legible: se COMPONE al leer (no al crear) para que
        // los movimientos viejos y nuevos se vean igual. Batch-load por id de
        // las entidades origen que no son relaciones declaradas del movimiento.
        const evIds = [...new Set(cajaItems.map((m: any) => m.entradaVariaId).filter(Boolean))] as number[];
        const opIds = [...new Set(cajaItems.map((m: any) => m.operacionFinancieraId).filter(Boolean))] as number[];
        const compraIds = [...new Set(cajaItems.map((m: any) => m.compraId).filter(Boolean))] as number[];
        const evMap = new Map<number, any>();
        if (evIds.length) {
          (await dataSource.getRepository(EntradaVaria).find({ where: { id: In(evIds) }, relations: ['entradaVariaCategoria'] }))
            .forEach((e: any) => evMap.set(e.id, e));
        }
        const opMap = new Map<number, any>();
        if (opIds.length) {
          (await dataSource.getRepository(OperacionFinanciera).find({ where: { id: In(opIds) }, relations: ['operacionFinancieraCategoria'] }))
            .forEach((o: any) => opMap.set(o.id, o));
        }
        const compraMap = new Map<number, any>();
        if (compraIds.length) {
          (await dataSource.getRepository(Compra).find({ where: { id: In(compraIds) }, relations: ['proveedor'] }))
            .forEach((c: any) => compraMap.set(c.id, c));
        }

        const opTipoLabel: Record<string, string> = {
          CAMBIO_DIVISA: 'Cambio de divisa',
          DEPOSITO_BANCARIO: 'Deposito bancario',
          RETIRO_BANCARIO: 'Retiro bancario',
          TRANSFERENCIA_ENTRE_CAJAS: 'Transferencia entre cajas',
        };
        const fmtFecha = (d: any): string => {
          if (!d) return '';
          const x = new Date(d);
          if (isNaN(x.getTime())) return '';
          const p = (n: number) => String(n).padStart(2, '0');
          return `${p(x.getDate())}/${p(x.getMonth() + 1)}/${x.getFullYear()} ${p(x.getHours())}:${p(x.getMinutes())}`;
        };
        // `Base: (CATEGORIA) DESCRIPCION. OBSERVACION` con formateo defensivo
        // (sin paréntesis vacíos, ni ": "/". " colgando cuando falta el dato).
        const conDesc = (base: string, cat: any, desc: any, obs?: any): string => {
          const c = (cat || '').toString().trim();
          const d = (desc || '').toString().trim();
          const o = (obs || '').toString().trim();
          const body = `${c ? `(${c}) ` : ''}${d}`.trim();
          return `${base}${body ? `: ${body}` : ''}${o ? `. ${o}` : ''}`;
        };
        const composeObs = (m: any): string => {
          const tipo = m.tipoMovimiento || '';
          if (tipo === 'ANULACION') return m.observacion || '-';
          if (m.gasto) return conDesc(`Gasto #${m.gasto.id}`, m.gasto.gastoCategoria?.nombre, m.gasto.descripcion);
          if (m.retiroCaja) {
            const esCierre = tipo === TipoMovimiento.INGRESO_CIERRE_CAJA;
            const apertura = fmtFecha(m.retiroCaja.caja?.fechaApertura);
            return `${esCierre ? 'CIERRE CAJA' : 'RETIRO CAJA'} #${m.retiroCaja.id}${apertura ? ` ${apertura}` : ''}`;
          }
          if (m.entradaVariaId && evMap.has(m.entradaVariaId)) {
            const ev = evMap.get(m.entradaVariaId);
            return conDesc(`Entrada #${ev.id}`, ev.entradaVariaCategoria?.nombre, ev.descripcion, ev.observacion);
          }
          if (m.operacionFinancieraId && opMap.has(m.operacionFinancieraId)) {
            const op = opMap.get(m.operacionFinancieraId);
            const label = opTipoLabel[op.tipoOperacion] || 'Operacion financiera';
            return conDesc(`${label} #${op.id}`, op.operacionFinancieraCategoria?.nombre, op.descripcion, op.observacion);
          }
          if (m.compraId && compraMap.has(m.compraId)) {
            const c = compraMap.get(m.compraId);
            const prov = (c.proveedor?.nombre || c.proveedor?.razon_social || '').toString().trim();
            return `Pago compra #${c.id}${prov ? ` ${prov}` : ''}`;
          }
          return m.observacion || '-';
        };

        // Mapear a la forma esperada por consolidarCaja (gasto/retiro/referenciaAnulacion como objetos)
        const mapped = cajaItems.map((m: any) => ({
          id: m.id,
          fecha: m.fecha,
          tipoMovimiento: m.tipoMovimiento,
          monto: m.monto,
          moneda: m.moneda,
          formaPago: m.formaPago,
          responsable: m.responsable,
          observacion: composeObs(m),
          observacionRaw: m.observacion,
          // Habilita la accion "ver detalle": el movimiento consolidado no puede
          // nombrar en su observacion a las N obligaciones que salda.
          pagoConsolidadoId: (m as any).pagoConsolidadoId ?? null,
          gasto: m.gasto,
          retiroCaja: m.retiroCaja,
          conteo: m.conteo,
          referenciaAnulacion: m.referenciaAnulacion,
          anulacion: (m as any).anulacion,
        }));
        unificados = unificados.concat(consolidarCaja(mapped));
      }

      // ---- Rama banco ----
      if (incluirBanco) {
        const accountIds = fuenteEsCuenta ? [Number(fuente)] : cuentasVisibles;
        if (accountIds.length > 0) {
          const bancoItems = await getMovimientosBancariosUnificados(dataSource, accountIds, {
            // Ocultar tipos ruidosos (POS, etc.) salvo que el toggle pida verlos.
            excluirRuidosos: !filtros?.incluirRuidosos,
            stampFuente: true,
            fechaDesde: filtros?.fechaDesde,
            fechaHasta: filtros?.fechaHasta,
          });
          for (const b of bancoItems) {
            unificados.push({
              fuente: 'BANCO',
              fuenteLabel: b.fuenteLabel || 'BANCO',
              fuenteCuentaId: b.fuenteCuentaId,
              fecha: b.fecha,
              tipoMovimiento: b.tipo,
              tipoLabel: tipoLabelBanco[b.tipo] || b.tipo,
              tipoIsIngreso: b.esIngreso,
              detalles: [{ monedaSimbolo: b.monedaSimbolo || '', formaPagoNombre: undefined, monto: Number(b.monto) }],
              responsableNombre: b.responsable || '-',
              observacion: b.descripcion || '-',
              anulado: !!b.anulado,
              origen: b.origen,
              movimientoIds: [b.id],
              esAnulacion: false,
              anulacion: null,
              contraDeId: undefined,
            });
          }
        }
      }

      // ---- Filtros transversales ----
      if (filtros?.esIngreso !== undefined && filtros?.esIngreso !== null) {
        unificados = unificados.filter((i) => i.tipoIsIngreso === filtros.esIngreso);
      }
      if (filtros?.origen) {
        unificados = unificados.filter((i) => i.origen === filtros.origen);
      }

      // Orden por fecha desc
      unificados.sort((a, b) => new Date(b.fecha).getTime() - new Date(a.fecha).getTime());

      // Paginacion
      const total = unificados.length;
      if (filtros?.pageSize != null) {
        const pageSize = Number(filtros.pageSize) || 15;
        const page = Math.max(0, Number(filtros.page) || 0);
        return { items: unificados.slice(page * pageSize, (page + 1) * pageSize), total };
      }
      return { items: unificados, total };
    } catch (error) {
      console.error(`Error getting movimientos consolidados for caja mayor ${cajaMayorId}:`, error);
      throw error;
    }
  });

  ipcMain.handle('create-caja-mayor-movimiento', async (_event: any, data: any) => {
    await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
    if (!(Number(data?.monto) > 0)) {
      throw new Error('El monto del movimiento debe ser mayor a 0');
    }
    if (!data?.tipoMovimiento) {
      throw new Error('Falta el tipo de movimiento');
    }
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const movimiento = queryRunner.manager.create(CajaMayorMovimiento, {
        ...data,
        fecha: data.fecha || new Date(),
      });

      const currentUser = getEffectiveUser(getCurrentUser);
      if (currentUser) {
        movimiento.responsable = currentUser;
      }
      await setEntityUserTracking(dataSource, movimiento, currentUser?.id, false);

      const savedMov = await queryRunner.manager.save(CajaMayorMovimiento, movimiento);

      // Actualizar saldo
      await actualizarSaldo(
        queryRunner,
        data.cajaMayor.id || data.cajaMayor,
        data.moneda.id || data.moneda,
        data.formaPago.id || data.formaPago,
        Number(data.monto),
        data.tipoMovimiento
      );

      await queryRunner.commitTransaction();
      return savedMov;
    } catch (error) {
      await queryRunner.rollbackTransaction();
      console.error('Error creating caja mayor movimiento:', error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  });

  ipcMain.handle('anular-caja-mayor-movimiento', async (_event: any, id: number, motivo: string) => {
    await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const repo = queryRunner.manager.getRepository(CajaMayorMovimiento);
      const original = await repo.findOne({
        where: { id },
        relations: ['cajaMayor', 'moneda', 'formaPago', 'retiroCaja'],
      });
      if (!original) throw new Error(`Movimiento ID ${id} not found`);

      if (original.tipoMovimiento === TipoMovimiento.ANULACION) {
        throw new Error('No se puede anular un movimiento de tipo ANULACION');
      }

      // ANTES que cualquier rama por columna de referencia: un movimiento de un
      // pago consolidado puede cubrir varias obligaciones y ademas lleva la
      // referencia clasica cuando cubre una sola. Si no se chequea primero, la
      // rama del vale revertiria solo su parte y dejaria el resto del evento en
      // el aire.
      if ((original as any).pagoConsolidadoId) {
        throw new Error(
          `Este movimiento es parte del pago consolidado #${(original as any).pagoConsolidadoId}. ` +
          `Anulá el pago completo desde su detalle: la reversa tiene que deshacer todas las obligaciones que cubre.`,
        );
      }

      // Bloquear anulacion directa de movimientos vinculados a otros modulos.
      // Estos deben anularse desde el modulo origen (que reverte estados cruzados).
      if (original.liquidacionSueldoId) {
        throw new Error(
          `Este movimiento corresponde a la liquidacion de sueldo #${original.liquidacionSueldoId}. ` +
          `Anular desde el modulo de Liquidaciones de Sueldo (revierte vales, cuotas CPP, aguinaldos y comisiones).`
        );
      }
      if (original.aguinaldoId) {
        throw new Error(
          `Este movimiento corresponde al aguinaldo #${original.aguinaldoId}. ` +
          `Anular el pago desde RRHH → Aguinaldos (lo vuelve a APROBADO).`
        );
      }
      if (original.cuentaPorPagarCuotaId) {
        throw new Error(
          `Este movimiento corresponde al pago/cobro de la cuota CPP #${original.cuentaPorPagarCuotaId}. ` +
          `Anular desde el modulo de Cuentas por Pagar (revierte el estado de la cuota y el saldo del CPP).`
        );
      }
      // Vale: anular desde Caja Mayor revierte el movimiento Y deja el vale en
      // ANULADO (para que entre en la liquidacion del mes). Misma logica que el
      // handler 'anular-vale' del modulo Vales, unificada en un solo click.
      if (original.valeId) {
        if (!original.cajaMayor || !original.moneda || !original.formaPago) {
          throw new Error(`El movimiento del vale #${original.valeId} no tiene caja/moneda/forma de pago para revertir.`);
        }
        const valeRepo = queryRunner.manager.getRepository(Vale);
        const vale = await valeRepo.findOne({ where: { id: original.valeId } });
        if (!vale) throw new Error(`Vale #${original.valeId} no encontrado`);
        if (vale.estado === ValeEstado.ANULADO) {
          throw new Error(`El vale #${original.valeId} ya fue anulado previamente.`);
        }
        // Idempotencia: no anular dos veces el mismo movimiento
        const yaAnuladoVale = await repo.findOne({
          where: { referenciaAnulacion: { id: original.id } as any },
        });
        if (yaAnuladoVale) {
          throw new Error(`El movimiento ID ${id} ya fue anulado previamente (anulacion ID ${yaAnuladoVale.id})`);
        }

        const currentUserVale = getEffectiveUser(getCurrentUser);
        const contraVale = queryRunner.manager.create(CajaMayorMovimiento, {
          cajaMayor: original.cajaMayor,
          tipoMovimiento: TipoMovimiento.AJUSTE_POSITIVO,
          moneda: original.moneda,
          formaPago: original.formaPago,
          monto: original.monto,
          fecha: new Date(),
          observacion: `ANULACION VALE #${vale.id}` + (motivo ? ` - ${motivo}` : ''),
          referenciaAnulacion: original,
          valeId: vale.id,
        });
        if (currentUserVale) contraVale.responsable = currentUserVale;
        await setEntityUserTracking(dataSource, contraVale, currentUserVale?.id, false);
        await queryRunner.manager.save(CajaMayorMovimiento, contraVale);

        await actualizarSaldo(
          queryRunner,
          original.cajaMayor.id,
          original.moneda.id,
          original.formaPago.id,
          Number(original.monto),
          TipoMovimiento.AJUSTE_POSITIVO,
        );

        vale.estado = ValeEstado.ANULADO;
        await setEntityUserTracking(dataSource, vale, currentUserVale?.id, true);
        await valeRepo.save(vale);

        await queryRunner.commitTransaction();
        return { success: true };
      }
      if (original.liquidacionComisionId) {
        throw new Error(
          `Este movimiento corresponde a la liquidacion de comision #${original.liquidacionComisionId}. ` +
          `Anular desde el modulo de Comisiones.`
        );
      }
      if (original.cuentaPorCobrarCuotaId) {
        throw new Error(
          `Este movimiento corresponde al cobro de la cuota CPC #${original.cuentaPorCobrarCuotaId}. ` +
          `Anular desde el modulo de Cuentas por Cobrar.`
        );
      }
      if (original.cuentaPorPagarId) {
        throw new Error(
          `Este movimiento corresponde al desembolso del CPP #${original.cuentaPorPagarId}. ` +
          `Anular desde el modulo de Cuentas por Pagar (anula el CPP completo).`
        );
      }
      if (original.compraId) {
        throw new Error(
          `Este movimiento corresponde a la compra #${original.compraId}. ` +
          `Anular desde el modulo de Compras (revierte stock, costo y caja).`
        );
      }

      // Operacion financiera (ej. cambio de divisa): crea 2 movimientos vinculados
      // por el mismo operacionFinancieraId. Anular UNO debe anular la operacion
      // completa (ambos lados + saldo bancario si aplica), no solo este movimiento.
      if (original.operacionFinancieraId) {
        await anularOperacionFinancieraTx(queryRunner, original.operacionFinancieraId, motivo, getCurrentUser());
        await queryRunner.commitTransaction();
        return { success: true };
      }

      // Retiro/cierre de caja: el ingreso a caja mayor pudo crear N movimientos
      // (uno por detalle/moneda). Anular cualquiera de ellos revierte TODO el
      // ingreso del retiro (todos sus movimientos + saldo) y deja el retiro
      // re-ingresable (FLOTANTE); antes el saldo se revertía pero el RetiroCaja
      // quedaba INGRESADO (huérfano, no re-ingresable).
      if (original.retiroCaja) {
        const retiroRepo = queryRunner.manager.getRepository(RetiroCaja);
        const retiro = await retiroRepo.findOne({ where: { id: original.retiroCaja.id } });
        if (!retiro) throw new Error(`RetiroCaja #${original.retiroCaja.id} no encontrado`);

        const movsRetiro = await repo.find({
          where: {
            retiroCaja: { id: original.retiroCaja.id } as any,
            tipoMovimiento: In([TipoMovimiento.INGRESO_RETIRO_CAJA, TipoMovimiento.INGRESO_CIERRE_CAJA]),
          },
          relations: ['cajaMayor', 'moneda', 'formaPago'],
        });
        const currentUserRet = getEffectiveUser(getCurrentUser);
        for (const mov of movsRetiro) {
          // Saltar los ya anulados (idempotencia)
          const yaAnul = await repo.findOne({ where: { referenciaAnulacion: { id: mov.id } as any } });
          if (yaAnul) continue;
          const contra = queryRunner.manager.create(CajaMayorMovimiento, {
            cajaMayor: mov.cajaMayor,
            tipoMovimiento: TipoMovimiento.ANULACION,
            moneda: mov.moneda,
            formaPago: mov.formaPago,
            monto: mov.monto,
            fecha: new Date(),
            observacion: `ANULACION RETIRO #${retiro.id}` + (motivo ? ` - ${motivo}` : ''),
            referenciaAnulacion: mov,
            retiroCaja: retiro,
          });
          if (currentUserRet) contra.responsable = currentUserRet;
          await setEntityUserTracking(dataSource, contra, currentUserRet?.id, false);
          await queryRunner.manager.save(CajaMayorMovimiento, contra);
          // INGRESO_* → revertir restando (AJUSTE_NEGATIVO)
          await actualizarSaldo(queryRunner, mov.cajaMayor.id, mov.moneda.id, mov.formaPago.id, Number(mov.monto), TipoMovimiento.AJUSTE_NEGATIVO);
        }
        // Dejar el retiro re-ingresable (nulear con `as any = null`, no undefined).
        (retiro as any).cajaMayor = null;
        (retiro as any).responsableIngreso = null;
        (retiro as any).fechaIngreso = null;
        retiro.estado = RetiroCajaEstado.FLOTANTE;
        await setEntityUserTracking(dataSource, retiro, currentUserRet?.id, true);
        await retiroRepo.save(retiro);

        await queryRunner.commitTransaction();
        return { success: true };
      }

      // Verificar si ya fue anulado previamente
      const yaAnulado = await repo.findOne({
        where: { referenciaAnulacion: { id: original.id } as any },
      });
      if (yaAnulado) {
        throw new Error(`El movimiento ID ${id} ya fue anulado previamente (anulacion ID ${yaAnulado.id})`);
      }

      // Crear contra-movimiento
      const contraMovimiento = queryRunner.manager.create(CajaMayorMovimiento, {
        cajaMayor: original.cajaMayor,
        tipoMovimiento: TipoMovimiento.ANULACION,
        moneda: original.moneda,
        formaPago: original.formaPago,
        monto: original.monto,
        fecha: new Date(),
        observacion: `ANULACION: ${motivo}`,
        referenciaAnulacion: original,
      });

      const currentUser = getEffectiveUser(getCurrentUser);
      if (currentUser) {
        contraMovimiento.responsable = currentUser;
      }
      await setEntityUserTracking(dataSource, contraMovimiento, currentUser?.id, false);

      await queryRunner.manager.save(CajaMayorMovimiento, contraMovimiento);

      // Revertir saldo: si el original era ingreso, el contra es egreso y viceversa
      const tipoContrario = esIngreso(original.tipoMovimiento)
        ? TipoMovimiento.AJUSTE_NEGATIVO  // para restar
        : TipoMovimiento.AJUSTE_POSITIVO; // para sumar

      await actualizarSaldo(
        queryRunner,
        original.cajaMayor.id,
        original.moneda.id,
        original.formaPago.id,
        Number(original.monto),
        tipoContrario
      );

      await queryRunner.commitTransaction();
      return { success: true };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      console.error(`Error anulando movimiento ID ${id}:`, error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  });

  // ===================== GASTO CATEGORIAS =====================

  ipcMain.handle('get-gasto-categorias', async () => {
    try {
      const repo = dataSource.getRepository(GastoCategoria);
      return await repo.find({
        relations: ['padre', 'hijos'],
        order: { nombre: 'ASC' },
      });
    } catch (error) {
      console.error('Error getting gasto categorias:', error);
      throw error;
    }
  });

  ipcMain.handle('get-gasto-categoria', async (_event: any, id: number) => {
    try {
      const repo = dataSource.getRepository(GastoCategoria);
      return await repo.findOne({
        where: { id },
        relations: ['padre', 'hijos'],
      });
    } catch (error) {
      console.error(`Error getting gasto categoria ID ${id}:`, error);
      throw error;
    }
  });

  ipcMain.handle('create-gasto-categoria', async (_event: any, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
      const repo = dataSource.getRepository(GastoCategoria);
      const entity = repo.create(data);
      await setEntityUserTracking(dataSource, entity, getCurrentUser()?.id, false);
      return await repo.save(entity);
    } catch (error) {
      console.error('Error creating gasto categoria:', error);
      throw error;
    }
  });

  ipcMain.handle('update-gasto-categoria', async (_event: any, id: number, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
      const repo = dataSource.getRepository(GastoCategoria);
      const entity = await repo.findOneBy({ id });
      if (!entity) throw new Error(`GastoCategoria ID ${id} not found`);
      repo.merge(entity, data);
      await setEntityUserTracking(dataSource, entity, getCurrentUser()?.id, true);
      return await repo.save(entity);
    } catch (error) {
      console.error(`Error updating gasto categoria ID ${id}:`, error);
      throw error;
    }
  });

  ipcMain.handle('delete-gasto-categoria', async (_event: any, id: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
      const repo = dataSource.getRepository(GastoCategoria);
      const entity = await repo.findOneBy({ id });
      if (!entity) throw new Error(`GastoCategoria ID ${id} not found`);
      // Soft delete
      entity.activo = false;
      await setEntityUserTracking(dataSource, entity, getCurrentUser()?.id, true);
      return await repo.save(entity);
    } catch (error) {
      console.error(`Error deleting gasto categoria ID ${id}:`, error);
      throw error;
    }
  });

  // ===================== GASTOS =====================

  ipcMain.handle('get-gastos', async (_event: any, filtros?: any) => {
    try {
      const repo = dataSource.getRepository(Gasto);
      const qb = repo.createQueryBuilder('gasto')
        .leftJoinAndSelect('gasto.gastoCategoria', 'gastoCategoria')
        .leftJoinAndSelect('gastoCategoria.padre', 'categoriaPadre')
        .leftJoinAndSelect('gasto.moneda', 'moneda')
        .leftJoinAndSelect('gasto.formaPago', 'formaPago')
        .leftJoinAndSelect('gasto.cajaMayor', 'cajaMayor')
        .leftJoinAndSelect('gasto.proveedor', 'proveedor')
        .leftJoinAndSelect('gasto.createdBy', 'createdBy')
        .leftJoinAndSelect('createdBy.persona', 'createdByPersona')
        .orderBy('gasto.fecha', 'DESC');

      if (filtros?.fechaDesde) {
        qb.andWhere('gasto.fecha >= :fechaDesde', { fechaDesde: filtros.fechaDesde });
      }
      if (filtros?.fechaHasta) {
        qb.andWhere('gasto.fecha <= :fechaHasta', { fechaHasta: filtros.fechaHasta });
      }
      if (filtros?.gastoCategoriaId) {
        qb.andWhere('gasto.gasto_categoria_id = :catId', { catId: filtros.gastoCategoriaId });
      }
      if (filtros?.estado) {
        qb.andWhere('gasto.estado = :estado', { estado: filtros.estado });
      }
      if (filtros?.cajaMayorId) {
        qb.andWhere('gasto.caja_mayor_id = :cmId', { cmId: filtros.cajaMayorId });
      }

      return await qb.getMany();
    } catch (error) {
      console.error('Error getting gastos:', error);
      throw error;
    }
  });

  ipcMain.handle('get-gasto', async (_event: any, id: number) => {
    // Permiso dual: CAJA_MAYOR_OPERAR (legacy, puede crear/editar gastos) o FINANCIERO_GASTO_VER (nuevo, solo lectura)
    const user = getCurrentUser();
    if (!user?.id) throw new Error('NO_PERMISSION: Usuario no autenticado');
    
    const permisos = await dataSource.getRepository(Permission)
      .createQueryBuilder('p')
      .innerJoin('role_permissions', 'rp', 'rp.permission_id = p.id')
      .innerJoin('usuario_roles', 'ur', 'ur.role_id = rp.role_id')
      .where('ur.usuario_id = :uid', { uid: user.id })
      .andWhere('p.codigo IN (:...codigos)', { codigos: ['CAJA_MAYOR_OPERAR', 'FINANCIERO_GASTO_VER'] })
      .select('p.codigo')
      .distinct(true)
      .getRawMany();
    
    if (!permisos || permisos.length === 0) {
      throw new Error('NO_PERMISSION: Se requiere CAJA_MAYOR_OPERAR o FINANCIERO_GASTO_VER');
    }

    try {
      const repo = dataSource.getRepository(Gasto);
      return await repo.findOne({
        where: { id },
        relations: ['gastoCategoria', 'gastoCategoria.padre', 'moneda', 'formaPago', 'cajaMayor', 'proveedor', 'createdBy', 'createdBy.persona', 'detalles', 'detalles.moneda', 'detalles.formaPago'],
      });
    } catch (error) {
      console.error(`Error getting gasto ID ${id}:`, error);
      throw error;
    }
  });

  // Crear gasto: transaccional (Gasto + GastoDetalles + CajaMayorMovimientos + actualizar saldos)
  // data.detalles = [{ monedaId, formaPagoId, monto, observacion? }]
  ipcMain.handle('create-gasto', async (_event: any, data: any) => {
    await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const { detalles, fuente, cuentaBancariaId, montoCuentaBancaria, cotizacion, diferido, ...gastoData } = data;
      const cajaMayorId = gastoData.cajaMayor?.id || gastoData.cajaMayor;
      const destinoTipo = (gastoData.destinoTipo as GastoDestinoTipo) || GastoDestinoTipo.CAJA_MAYOR;
      const esBanco = fuente === 'CUENTA_BANCARIA';

      // ===== Rama DIFERIDA: el gasto nace PENDIENTE y no asienta nada =====
      // El pago se hace despues desde Caja Mayor (pago consolidado), que permite
      // saldar varios gastos con un solo egreso.
      //
      // El contrato del handler NO cambia para quien manda datos de pago: la app
      // mobile llama a este mismo canal con `detalles[]` y forma de pago
      // esperando que el egreso se asiente al toque, y no tiene pantalla de pago
      // diferido. Por eso la rama nueva es opt-in con `diferido: true`, no el
      // default.
      if (diferido === true) {
        // Un gasto pendiente no tiene "detalles de pago": si vienen, el payload
        // se contradice y no está claro cuál gana. Mejor fallar que adivinar.
        if (Array.isArray(detalles) && detalles.length > 0) {
          throw new Error('Un gasto diferido no lleva detalles de pago: se paga después desde Caja Mayor.');
        }
        const monedaId = gastoData.moneda?.id || gastoData.monedaId;
        const monto = Number(gastoData.monto);
        if (!monedaId) throw new Error('monedaId requerido');
        if (!(monto > 0)) throw new Error('monto debe ser mayor a 0');
        const gastoPendiente = queryRunner.manager.create(Gasto, {
          ...gastoData,
          monto,
          moneda: { id: monedaId },
          formaPago: null,
          estado: GastoEstado.PENDIENTE,
        });
        await setEntityUserTracking(dataSource, gastoPendiente, getCurrentUser()?.id, false);
        const savedPendiente = await queryRunner.manager.save(Gasto, gastoPendiente);
        await queryRunner.commitTransaction();
        return savedPendiente;
      }

      // ===== Rama CUENTA_BANCARIA: debita cuenta_bancaria.saldo, sin caja mayor =====
      if (destinoTipo === GastoDestinoTipo.CUENTA_BANCARIA) {
        const cuentaBancariaId = gastoData.cuentaBancaria?.id || gastoData.cuentaBancariaId;
        if (!cuentaBancariaId) throw new Error('cuentaBancariaId requerido para destino CUENTA_BANCARIA');
        const monto = Number(gastoData.monto);
        const monedaId = gastoData.moneda?.id || gastoData.monedaId;
        if (!monedaId) throw new Error('monedaId requerido');
        if (!(monto > 0)) throw new Error('monto debe ser mayor a 0');

        const gastoBanco = queryRunner.manager.create(Gasto, {
          ...gastoData,
          monto,
          moneda: { id: monedaId },
          formaPago: null,
          cuentaBancaria: { id: cuentaBancariaId },
          destinoTipo: GastoDestinoTipo.CUENTA_BANCARIA,
          estado: GastoEstado.PAGADO,
        });
        await setEntityUserTracking(dataSource, gastoBanco, getCurrentUser()?.id, false);
        const savedBanco = await queryRunner.manager.save(Gasto, gastoBanco);

        const cbRepo = queryRunner.manager.getRepository(CuentaBancaria);
        const cb = await cbRepo.findOne({ where: { id: cuentaBancariaId } });
        if (!cb) throw new Error(`CuentaBancaria ${cuentaBancariaId} no encontrada`);
        cb.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cb.id, -monto);
        await registrarMovimientoBancario(queryRunner.manager, dataSource, {
          cuentaBancariaId,
          tipo: MovimientoBancarioTipo.SALIDA_MANUAL,
          monto,
          observacion: `GASTO #${savedBanco.id}: ${gastoData.descripcion || ''}`,
          responsable: getEffectiveUser(getCurrentUser),
        });

        await queryRunner.commitTransaction();
        return savedBanco;
      }

      // ===== Rama CAJA_MAYOR (default): comportamiento histórico =====
      // Calcular monto total desde detalles
      const montoTotal = (detalles || []).reduce((sum: number, d: any) => sum + Number(d.monto), 0);
      // Monto debitado en la moneda de la cuenta (si difiere, viene convertido).
      const montoBanco = Number(montoCuentaBancaria) > 0 ? Number(montoCuentaBancaria) : montoTotal;

      // 1. Crear gasto (moneda y formaPago del primer detalle como referencia)
      const primerDetalle = detalles?.[0];
      const gasto = queryRunner.manager.create(Gasto, {
        ...gastoData,
        monto: montoTotal,
        moneda: primerDetalle ? { id: primerDetalle.monedaId } : null,
        formaPago: primerDetalle ? { id: primerDetalle.formaPagoId } : null,
        destinoTipo: GastoDestinoTipo.CAJA_MAYOR,
        cuentaBancariaId: esBanco ? Number(cuentaBancariaId) : null,
        montoCuentaBancaria: esBanco ? montoBanco : null,
        cotizacion: esBanco && cotizacion ? Number(cotizacion) : null,
        estado: GastoEstado.PAGADO,
      });
      await setEntityUserTracking(dataSource, gasto, getCurrentUser()?.id, false);
      const savedGasto = await queryRunner.manager.save(Gasto, gasto);

      // 2. Crear detalles. Si es egreso por banco, debita la cuenta y NO genera
      // movimientos de Caja Mayor; si es caja mayor, crea un movimiento por detalle.
      const currentUser = getEffectiveUser(getCurrentUser);
      for (const det of detalles || []) {
        const monedaId = det.monedaId;
        const formaPagoId = det.formaPagoId;

        // Crear GastoDetalle
        const detalle = queryRunner.manager.create(GastoDetalle, {
          gasto: savedGasto,
          moneda: { id: monedaId },
          formaPago: { id: formaPagoId },
          monto: det.monto,
          observacion: det.observacion || null,
        });
        await queryRunner.manager.save(GastoDetalle, detalle);

        if (esBanco) continue;

        // Crear CajaMayorMovimiento por cada detalle
        const movimiento = queryRunner.manager.create(CajaMayorMovimiento, {
          cajaMayor: { id: cajaMayorId },
          tipoMovimiento: TipoMovimiento.EGRESO_GASTO,
          moneda: { id: monedaId },
          formaPago: { id: formaPagoId },
          monto: det.monto,
          fecha: gastoData.fecha || new Date(),
          observacion: `GASTO: ${gastoData.descripcion || ''}`.toUpperCase(),
          gasto: savedGasto,
        });

        if (currentUser) {
          movimiento.responsable = currentUser;
        }
        await setEntityUserTracking(dataSource, movimiento, currentUser?.id, false);
        await queryRunner.manager.save(CajaMayorMovimiento, movimiento);

        // Actualizar saldo
        await actualizarSaldo(queryRunner, cajaMayorId, monedaId, formaPagoId, Number(det.monto), TipoMovimiento.EGRESO_GASTO);
      }

      // Debitar la cuenta bancaria por el total (egreso por banco)
      if (esBanco) {
        const cb = await queryRunner.manager.findOne(CuentaBancaria, { where: { id: Number(cuentaBancariaId) } });
        if (!cb) throw new Error(`Cuenta bancaria ${cuentaBancariaId} no encontrada`);
        cb.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cb.id, -montoBanco);
        await registrarMovimientoBancario(queryRunner.manager, dataSource, {
          cuentaBancariaId: Number(cuentaBancariaId),
          tipo: MovimientoBancarioTipo.SALIDA_MANUAL,
          monto: montoBanco,
          observacion: `GASTO #${savedGasto.id}`,
          responsable: getEffectiveUser(getCurrentUser),
        });
      }

      await queryRunner.commitTransaction();
      return savedGasto;
    } catch (error) {
      await queryRunner.rollbackTransaction();
      console.error('Error creating gasto:', error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  });

  ipcMain.handle('anular-gasto', async (_event: any, id: number, motivo: string) => {
    await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
    await bloquearSiPagoConsolidado(dataSource, PagoOrigenTipo.GASTO, id, `El gasto #${id}`);
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const gastoRepo = queryRunner.manager.getRepository(Gasto);
      const gasto = await gastoRepo.findOne({
        where: { id },
        relations: ['cajaMayor', 'moneda', 'formaPago', 'cuentaBancaria'],
      });
      if (!gasto) throw new Error(`Gasto ID ${id} not found`);

      // Cancelar gasto
      gasto.estado = GastoEstado.CANCELADO;
      await setEntityUserTracking(dataSource, gasto, getCurrentUser()?.id, true);
      await queryRunner.manager.save(Gasto, gasto);

      // Si el gasto se pagó desde cuenta bancaria (vía destinoTipo de #46 o vía
      // cuentaBancariaId de develop): revertir el débito y salir.
      const gastoEsBanco =
        gasto.destinoTipo === GastoDestinoTipo.CUENTA_BANCARIA || !!gasto.cuentaBancariaId;
      if (gastoEsBanco) {
        const cbId = gasto.cuentaBancaria?.id || gasto.cuentaBancariaId;
        if (cbId) {
          const cb = await queryRunner.manager.findOne(CuentaBancaria, { where: { id: cbId } });
          if (cb) {
            const montoBanco = Number(gasto.montoCuentaBancaria) > 0 ? Number(gasto.montoCuentaBancaria) : Number(gasto.monto);
            cb.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cb.id, montoBanco);
            await registrarMovimientoBancario(queryRunner.manager, dataSource, {
              cuentaBancariaId: cb.id,
              tipo: MovimientoBancarioTipo.AJUSTE_POSITIVO,
              monto: montoBanco,
              observacion: `ANULACION GASTO #${gasto.id}` + (motivo ? ` - ${motivo}` : ''),
              responsable: getEffectiveUser(getCurrentUser),
            });
          }
        }
        await queryRunner.commitTransaction();
        return { success: true };
      }

      // Buscar TODOS los movimientos del gasto. Un gasto multi-detalle crea un
      // EGRESO_GASTO por línea (moneda/forma de pago), así que hay que revertir
      // todos (antes se usaba findOne y quedaba el saldo descuadrado). Mismo
      // criterio que edit-gasto, que usa find().
      const movRepo = queryRunner.manager.getRepository(CajaMayorMovimiento);
      const movimientos = await movRepo.find({
        where: { gasto: { id }, tipoMovimiento: TipoMovimiento.EGRESO_GASTO },
        relations: ['cajaMayor', 'moneda', 'formaPago'],
      });

      for (const movOriginal of movimientos) {
        // Crear contra-movimiento por cada egreso
        const contraMovimiento = queryRunner.manager.create(CajaMayorMovimiento, {
          cajaMayor: movOriginal.cajaMayor,
          tipoMovimiento: TipoMovimiento.ANULACION,
          moneda: movOriginal.moneda,
          formaPago: movOriginal.formaPago,
          monto: movOriginal.monto,
          fecha: new Date(),
          observacion: `ANULACION GASTO: ${motivo}`.toUpperCase(),
          gasto: gasto,
          referenciaAnulacion: movOriginal,
        });

        const currentUser = getEffectiveUser(getCurrentUser);
        if (currentUser) {
          contraMovimiento.responsable = currentUser;
        }
        await setEntityUserTracking(dataSource, contraMovimiento, currentUser?.id, false);
        await queryRunner.manager.save(CajaMayorMovimiento, contraMovimiento);

        // Revertir saldo (el gasto era egreso, asi que sumamos)
        await actualizarSaldo(
          queryRunner,
          movOriginal.cajaMayor.id,
          movOriginal.moneda.id,
          movOriginal.formaPago.id,
          Number(movOriginal.monto),
          TipoMovimiento.AJUSTE_POSITIVO
        );
      }

      await queryRunner.commitTransaction();
      return { success: true };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      console.error(`Error anulando gasto ID ${id}:`, error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  });

  // Editar gasto: revertir movimientos viejos, actualizar gasto+detalles, crear movimientos nuevos
  ipcMain.handle('edit-gasto', async (_event: any, gastoId: number, data: any) => {
    await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      // 1. Buscar gasto y sus movimientos actuales
      const gastoRepo = queryRunner.manager.getRepository(Gasto);
      const gasto = await gastoRepo.findOne({
        where: { id: gastoId },
        relations: ['cajaMayor'],
      });
      if (!gasto) throw new Error(`Gasto ID ${gastoId} not found`);

      // La edicion en modo CUENTA_BANCARIA es delicada (cambia montos en
      // saldo bancario, no en caja mayor). Por ahora exigimos anular + recrear.
      if (gasto.destinoTipo === GastoDestinoTipo.CUENTA_BANCARIA) {
        throw new Error(
          'Los gastos pagados desde cuenta bancaria no se editan: anulá el gasto y creá uno nuevo.',
        );
      }

      const cajaMayorId = gasto.cajaMayor?.id;
      const movRepo = queryRunner.manager.getRepository(CajaMayorMovimiento);

      // 2. Revertir el egreso viejo: si fue por banco, acreditar la cuenta;
      // si fue por caja mayor, revertir cada movimiento.
      if (gasto.cuentaBancariaId) {
        const cbOld = await queryRunner.manager.findOne(CuentaBancaria, { where: { id: gasto.cuentaBancariaId } });
        if (cbOld) {
          const montoBancoOld = Number(gasto.montoCuentaBancaria) > 0 ? Number(gasto.montoCuentaBancaria) : Number(gasto.monto);
          cbOld.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cbOld.id, montoBancoOld);
          await registrarMovimientoBancario(queryRunner.manager, dataSource, {
            cuentaBancariaId: gasto.cuentaBancariaId,
            tipo: MovimientoBancarioTipo.AJUSTE_POSITIVO,
            monto: montoBancoOld,
            observacion: `EDICION GASTO #${gasto.id} (REVERSO)`,
            responsable: getEffectiveUser(getCurrentUser),
          });
        }
      } else {
        const movsViejos = await movRepo.find({
          where: { gasto: { id: gastoId }, tipoMovimiento: TipoMovimiento.EGRESO_GASTO },
          relations: ['moneda', 'formaPago'],
        });
        for (const mov of movsViejos) {
          await actualizarSaldo(queryRunner, cajaMayorId, mov.moneda.id, mov.formaPago.id, Number(mov.monto), TipoMovimiento.AJUSTE_POSITIVO);
        }
      }

      // 3. Eliminar movimientos y detalles viejos
      await queryRunner.manager.delete(CajaMayorMovimiento, { gasto: { id: gastoId } });
      await queryRunner.manager.delete(GastoDetalle, { gasto: { id: gastoId } });

      // 4. Actualizar gasto
      const { detalles, fuente, cuentaBancariaId, montoCuentaBancaria, cotizacion, ...gastoData } = data;
      const esBanco = fuente === 'CUENTA_BANCARIA';
      const montoTotal = (detalles || []).reduce((sum: number, d: any) => sum + Number(d.monto), 0);
      const montoBancoNew = Number(montoCuentaBancaria) > 0 ? Number(montoCuentaBancaria) : montoTotal;
      const primerDetalle = detalles?.[0];

      queryRunner.manager.merge(Gasto, gasto, {
        ...gastoData,
        monto: montoTotal,
        moneda: primerDetalle ? { id: primerDetalle.monedaId } : null,
        formaPago: primerDetalle ? { id: primerDetalle.formaPagoId } : null,
        cuentaBancariaId: esBanco ? Number(cuentaBancariaId) : (null as any),
        montoCuentaBancaria: esBanco ? montoBancoNew : (null as any),
        cotizacion: esBanco && cotizacion ? Number(cotizacion) : (null as any),
      });
      await setEntityUserTracking(dataSource, gasto, getCurrentUser()?.id, true);
      await queryRunner.manager.save(Gasto, gasto);

      // 5. Crear nuevos detalles y movimientos (o débito bancario)
      const currentUser = getEffectiveUser(getCurrentUser);
      for (const det of detalles || []) {
        const detalle = queryRunner.manager.create(GastoDetalle, {
          gasto: gasto,
          moneda: { id: det.monedaId },
          formaPago: { id: det.formaPagoId },
          monto: det.monto,
          observacion: det.observacion || null,
        });
        await queryRunner.manager.save(GastoDetalle, detalle);

        if (esBanco) continue;

        const movimiento = queryRunner.manager.create(CajaMayorMovimiento, {
          cajaMayor: { id: cajaMayorId },
          tipoMovimiento: TipoMovimiento.EGRESO_GASTO,
          moneda: { id: det.monedaId },
          formaPago: { id: det.formaPagoId },
          monto: det.monto,
          fecha: gastoData.fecha || gasto.fecha,
          observacion: `GASTO: ${gastoData.descripcion || gasto.descripcion}`.toUpperCase(),
          gasto: gasto,
        });
        if (currentUser) movimiento.responsable = currentUser;
        await setEntityUserTracking(dataSource, movimiento, currentUser?.id, false);
        await queryRunner.manager.save(CajaMayorMovimiento, movimiento);

        await actualizarSaldo(queryRunner, cajaMayorId, det.monedaId, det.formaPagoId, Number(det.monto), TipoMovimiento.EGRESO_GASTO);
      }

      if (esBanco) {
        const cbNew = await queryRunner.manager.findOne(CuentaBancaria, { where: { id: Number(cuentaBancariaId) } });
        if (!cbNew) throw new Error(`Cuenta bancaria ${cuentaBancariaId} no encontrada`);
        cbNew.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cbNew.id, -montoBancoNew);
        await registrarMovimientoBancario(queryRunner.manager, dataSource, {
          cuentaBancariaId: Number(cuentaBancariaId),
          tipo: MovimientoBancarioTipo.SALIDA_MANUAL,
          monto: montoBancoNew,
          observacion: `EDICION GASTO #${gasto.id}`,
          responsable: getEffectiveUser(getCurrentUser),
        });
      }

      await queryRunner.commitTransaction();
      return gasto;
    } catch (error) {
      await queryRunner.rollbackTransaction();
      console.error(`Error editing gasto ID ${gastoId}:`, error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  });

  // Editar movimiento suelto (ajustes): revertir viejo + crear nuevo
  ipcMain.handle('edit-caja-mayor-movimiento', async (_event: any, movId: number, data: any) => {
    await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const movRepo = queryRunner.manager.getRepository(CajaMayorMovimiento);
      const original = await movRepo.findOne({
        where: { id: movId },
        relations: ['cajaMayor', 'moneda', 'formaPago'],
      });
      if (!original) throw new Error(`Movimiento ID ${movId} not found`);

      const cajaMayorId = original.cajaMayor.id;

      // 1. Revertir saldo del movimiento original
      const tipoContrario = esIngreso(original.tipoMovimiento)
        ? TipoMovimiento.AJUSTE_NEGATIVO
        : TipoMovimiento.AJUSTE_POSITIVO;
      await actualizarSaldo(queryRunner, cajaMayorId, original.moneda.id, original.formaPago.id, Number(original.monto), tipoContrario);

      // 2. Actualizar el movimiento
      const monedaId = data.moneda?.id || data.monedaId || original.moneda.id;
      const formaPagoId = data.formaPago?.id || data.formaPagoId || original.formaPago.id;
      const monto = data.monto !== undefined ? data.monto : original.monto;

      original.moneda = { id: monedaId } as any;
      original.formaPago = { id: formaPagoId } as any;
      original.monto = monto;
      if (data.observacion !== undefined) original.observacion = data.observacion;
      await setEntityUserTracking(dataSource, original, getCurrentUser()?.id, true);
      await queryRunner.manager.save(CajaMayorMovimiento, original);

      // 3. Aplicar nuevo saldo
      await actualizarSaldo(queryRunner, cajaMayorId, monedaId, formaPagoId, Number(monto), original.tipoMovimiento);

      await queryRunner.commitTransaction();
      return original;
    } catch (error) {
      await queryRunner.rollbackTransaction();
      console.error(`Error editing movimiento ID ${movId}:`, error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  });

  ipcMain.handle('get-gastos-programados', async () => {
    try {
      const repo = dataSource.getRepository(Gasto);
      return await repo.find({
        where: { esRecurrente: true, estado: GastoEstado.PROGRAMADO },
        relations: ['gastoCategoria', 'moneda', 'formaPago', 'cajaMayor'],
        order: { proximoVencimiento: 'ASC' },
      });
    } catch (error) {
      console.error('Error getting gastos programados:', error);
      throw error;
    }
  });

  // ===================== RETIROS DE CAJA =====================

  ipcMain.handle('get-retiros-caja', async (_event: any, filtros?: any) => {
    try {
      const repo = dataSource.getRepository(RetiroCaja);
      const qb = repo.createQueryBuilder('retiro')
        .leftJoinAndSelect('retiro.caja', 'caja')
        .leftJoinAndSelect('caja.dispositivo', 'dispositivo')
        .leftJoinAndSelect('retiro.cajaMayor', 'cajaMayor')
        .leftJoinAndSelect('retiro.detalles', 'detalles')
        .leftJoinAndSelect('detalles.moneda', 'moneda')
        .leftJoinAndSelect('detalles.formaPago', 'formaPago')
        .orderBy('retiro.fechaRetiro', 'DESC');

      // Los dos responsables van recortados: la UI muestra nickname o nombre y
      // apellido, y con `leftJoinAndSelect` viajaba la `Persona` entera.
      selectUsuarioPublico(qb, 'retiro.responsableRetiro', 'responsableRetiro', 'retiroPersona');
      selectUsuarioPublico(qb, 'retiro.responsableIngreso', 'responsableIngreso', 'ingresoPersona');

      if (filtros?.estado) {
        qb.andWhere('retiro.estado = :estado', { estado: filtros.estado });
      }
      if (filtros?.cajaMayorId) {
        qb.andWhere('retiro.caja_mayor_id = :cmId', { cmId: filtros.cajaMayorId });
      }

      return await qb.getMany();
    } catch (error) {
      console.error('Error getting retiros caja:', error);
      throw error;
    }
  });

  ipcMain.handle('get-retiro-caja', async (_event: any, id: number) => {
    try {
      const repo = dataSource.getRepository(RetiroCaja);
      const qb = repo.createQueryBuilder('retiro')
        .leftJoinAndSelect('retiro.caja', 'caja')
        .leftJoinAndSelect('caja.dispositivo', 'dispositivo')
        .leftJoinAndSelect('retiro.cajaMayor', 'cajaMayor')
        .leftJoinAndSelect('retiro.detalles', 'detalles')
        .leftJoinAndSelect('detalles.moneda', 'moneda')
        .leftJoinAndSelect('detalles.formaPago', 'formaPago')
        .where('retiro.id = :id', { id });
      // Ídem `get-retiros-caja`: responsables recortados.
      selectUsuarioPublico(qb, 'retiro.responsableRetiro', 'responsableRetiro', 'retiroPersona');
      selectUsuarioPublico(qb, 'retiro.responsableIngreso', 'responsableIngreso', 'ingresoPersona');
      return await qb.getOne();
    } catch (error) {
      console.error(`Error getting retiro caja ID ${id}:`, error);
      throw error;
    }
  });

  // Crear retiro: si tiene cajaMayor destino queda como VINCULADO_PENDIENTE (no impacta saldos
  // hasta que sea verificado en caja mayor); sin destino queda como FLOTANTE.
  ipcMain.handle('create-retiro-caja', async (_event: any, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
      const repo = dataSource.getRepository(RetiroCaja);
      // `ajuste` se extrae antes del create: no es columna de la entidad, es la
      // llave explícita para operar sobre una caja ya cerrada (D6).
      const { detalles, ajuste: ajustePayload, ...retiroData } = data;

      const cajaId = retiroData?.caja?.id ?? retiroData?.caja ?? null;

      const entity = repo.create({
        ...retiroData,
        fechaRetiro: new Date(),
        estado: retiroData.cajaMayor ? RetiroCajaEstado.VINCULADO_PENDIENTE : RetiroCajaEstado.FLOTANTE,
        detalles: detalles?.map((d: any) => {
          const detalle = new RetiroCajaDetalle();
          detalle.moneda = d.moneda;
          detalle.formaPago = d.formaPago;
          detalle.monto = d.monto;
          return detalle;
        }),
      });
      await setEntityUserTracking(dataSource, entity, getCurrentUser()?.id, false);

      // Invariante de caja. El retiro automático del cierre NO pasa por acá
      // (`retiro-cierre.util.ts` usa el repositorio directo), así que gatear este
      // canal no autobloquea el cierre.
      //
      // Guard + `save` + traza en UNA transacción (M7/P7), sólo en Postgres: ahí
      // el guard toma el `FOR SHARE` que cierra el TOCTOU con un cierre
      // concurrente, y la traza del ajuste no puede quedarse atrás de un retiro
      // ya commiteado. En SQLite `enTransaccionSiPostgres` corre sin transacción
      // a propósito — ver su encabezado.
      const { savedRetiro, ajuste } = await enTransaccionSiPostgres(dataSource, async (manager) => {
        const esAjuste = await assertCajaOperableConAjuste(manager, cajaId, ajustePayload, {
          dataSource,
          getCurrentUser,
          contexto: 'create-retiro-caja',
          lock: 'read',
        });
        const result = await manager.getRepository(RetiroCaja).save(entity as any);
        const fila = Array.isArray(result) ? result[0] : result;
        if (esAjuste.esAjuste && cajaId) {
          await estamparTrazaAjuste(manager, Number(cajaId), esAjuste.motivo!, getCurrentUser);
        }
        return { savedRetiro: fila, ajuste: esAjuste };
      });

      // Aviso post-commit a las terminales (P8): el ajuste movió el arqueo y
      // `revisado` de una caja que el PdV y los resúmenes están mirando.
      if (ajuste.esAjuste && cajaId) await emitirCambioDeCajaAjustada(dataSource, cajaId);

      return savedRetiro;
    } catch (error) {
      console.error('Error creating retiro caja:', error);
      throw error;
    }
  });

  // Ingresar retiro flotante a una caja mayor
  ipcMain.handle('ingresar-retiro-caja', async (_event: any, retiroId: number, cajaMayorId: number) => {
    await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const retiroRepo = queryRunner.manager.getRepository(RetiroCaja);
      const retiro = await retiroRepo.findOne({
        where: { id: retiroId },
        relations: ['detalles', 'detalles.moneda', 'detalles.formaPago'],
      });
      if (!retiro) throw new Error(`RetiroCaja ID ${retiroId} not found`);
      if (retiro.estado === RetiroCajaEstado.INGRESADO) throw new Error('El retiro ya fue ingresado');

      // Actualizar retiro
      retiro.cajaMayor = { id: cajaMayorId } as any;
      retiro.estado = RetiroCajaEstado.INGRESADO;
      retiro.fechaIngreso = new Date();
      const currentUser = getEffectiveUser(getCurrentUser);
      if (currentUser) {
        retiro.responsableIngreso = currentUser;
      }
      await setEntityUserTracking(dataSource, retiro, currentUser?.id, true);
      await queryRunner.manager.save(RetiroCaja, retiro);

      // Tipo de movimiento según el origen del retiro: un retiro generado desde
      // el cierre de una caja entra como INGRESO_CIERRE_CAJA (distinguible en
      // reportes); un retiro manual entra como INGRESO_RETIRO_CAJA.
      const esCierre = retiro.origen === RetiroCajaOrigen.CIERRE;
      const tipoMov = esCierre ? TipoMovimiento.INGRESO_CIERRE_CAJA : TipoMovimiento.INGRESO_RETIRO_CAJA;
      const etiqueta = esCierre ? `CIERRE CAJA #${retiroId}` : `RETIRO CAJA #${retiroId}`;

      // Crear movimiento por cada detalle
      for (const detalle of retiro.detalles) {
        const movimiento = queryRunner.manager.create(CajaMayorMovimiento, {
          cajaMayor: { id: cajaMayorId },
          tipoMovimiento: tipoMov,
          moneda: detalle.moneda,
          formaPago: detalle.formaPago,
          monto: detalle.monto,
          fecha: new Date(),
          observacion: etiqueta,
          retiroCaja: retiro,
        });

        if (currentUser) {
          movimiento.responsable = currentUser;
        }
        await setEntityUserTracking(dataSource, movimiento, currentUser?.id, false);
        await queryRunner.manager.save(CajaMayorMovimiento, movimiento);

        await actualizarSaldo(queryRunner, cajaMayorId, detalle.moneda.id, detalle.formaPago.id, Number(detalle.monto), tipoMov);
      }

      await queryRunner.commitTransaction();
      return { success: true };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      console.error(`Error ingresando retiro ${retiroId} a caja mayor ${cajaMayorId}:`, error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  });

  /**
   * Genera (manual, desde el cierre) un RetiroCaja por el EFECTIVO contado en el
   * cierre de una caja. Queda FLOTANTE (pendiente): el efectivo recién "se toca"
   * cuando se ingresa a una caja mayor (genera INGRESO_CIERRE_CAJA). Idempotente:
   * si ya existe un retiro para ese conteo de cierre, lo devuelve.
   */
  ipcMain.handle('generar-retiro-cierre-caja', async (_event: any, cajaId: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
      const uid = getEffectiveUser(getCurrentUser)?.id;
      const retiro = await generarRetiroDelCierre(dataSource, cajaId, uid);
      if (!retiro) {
        throw new Error('No se pudo generar el retiro: la caja no tiene conteo de cierre con efectivo, o falta la forma de pago de efectivo.');
      }
      return retiro;
    } catch (error) {
      console.error(`Error generando retiro de cierre para caja ${cajaId}:`, error);
      throw error;
    }
  });

  /**
   * EGRESO DE CAJA INICIAL (Fase 2). Retira efectivo de la caja mayor para sembrar
   * la apertura de una caja: se cuenta billete por billete (un Conteo tipo APERTURA),
   * se genera un movimiento `EGRESO_CAJA_INICIAL` por moneda (efectivo) y se descuenta
   * el saldo. El Conteo creado se reutiliza luego como conteo de apertura mediante
   * `abrir-caja-desde-conteo`.
   *
   * data = { cajaMayorId, observacion?, detalles: [{ monedaBilleteId, cantidad }] }
   */
  ipcMain.handle('egreso-caja-inicial', async (_event: any, data: any) => {
    await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const cajaMayorId = data?.cajaMayorId;
      if (!cajaMayorId) throw new Error('cajaMayorId requerido');
      const detallesIn = (data?.detalles || []).filter((d: any) => Number(d.cantidad) > 0);
      if (detallesIn.length === 0) throw new Error('Debe contar al menos un billete');

      // Forma de pago de EFECTIVO (la que mueve caja; preferir la principal).
      const formaEfectivo = await queryRunner.manager.findOne(FormasPago, {
        where: { movimentaCaja: true, activo: true } as any,
        order: { principal: 'DESC', orden: 'ASC' },
      });
      if (!formaEfectivo) throw new Error('No hay forma de pago de efectivo configurada (movimenta caja)');

      const etiqueta = (data?.observacion || 'EGRESO DE CAJA INICIAL').toUpperCase();
      const currentUser = getEffectiveUser(getCurrentUser);

      // 1. Crear el conteo (tipo APERTURA: reutilizable como apertura de caja).
      const conteo = queryRunner.manager.create(Conteo, {
        activo: true,
        tipo: 'APERTURA',
        fecha: new Date(),
        observaciones: etiqueta,
      });
      const savedConteo = await queryRunner.manager.save(Conteo, conteo);

      // 2. Crear los detalles del conteo y acumular el efectivo por moneda.
      const porMoneda = new Map<number, { moneda: any; monto: number }>();
      for (const d of detallesIn) {
        const billete = await queryRunner.manager.findOne(MonedaBillete, {
          where: { id: d.monedaBilleteId },
          relations: ['moneda'],
        });
        if (!billete || !billete.moneda) continue;
        const cantidad = Number(d.cantidad);
        const detalle = queryRunner.manager.create(ConteoDetalle, {
          conteo: { id: savedConteo.id },
          monedaBillete: { id: billete.id },
          cantidad,
          activo: true,
        });
        await queryRunner.manager.save(ConteoDetalle, detalle);
        const sub = Number(billete.valor) * cantidad;
        const cur = porMoneda.get(billete.moneda.id) || { moneda: billete.moneda, monto: 0 };
        cur.monto += sub;
        porMoneda.set(billete.moneda.id, cur);
      }

      const monedasConMonto = [...porMoneda.values()].filter((x) => x.monto > 0);
      if (monedasConMonto.length === 0) throw new Error('El conteo no tiene efectivo');

      // 3. Un movimiento EGRESO_CAJA_INICIAL por moneda (efectivo), vinculado al conteo.
      for (const x of monedasConMonto) {
        const mov = queryRunner.manager.create(CajaMayorMovimiento, {
          cajaMayor: { id: cajaMayorId },
          tipoMovimiento: TipoMovimiento.EGRESO_CAJA_INICIAL,
          moneda: { id: x.moneda.id },
          formaPago: { id: formaEfectivo.id },
          monto: x.monto,
          fecha: new Date(),
          observacion: etiqueta,
          conteo: { id: savedConteo.id },
        });
        if (currentUser) mov.responsable = currentUser;
        await setEntityUserTracking(dataSource, mov, currentUser?.id, false);
        await queryRunner.manager.save(CajaMayorMovimiento, mov);

        await actualizarSaldo(
          queryRunner, cajaMayorId, x.moneda.id, formaEfectivo.id,
          Number(x.monto), TipoMovimiento.EGRESO_CAJA_INICIAL,
        );
      }

      await queryRunner.commitTransaction();
      return { success: true, conteoId: savedConteo.id };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      console.error('Error creando egreso de caja inicial:', error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  });

  /**
   * Abre una caja reutilizando un Conteo ya existente (el generado por un
   * `EGRESO_CAJA_INICIAL`) como su conteo de apertura. Valida que el conteo no haya
   * sido usado ya para abrir otra caja y que el dispositivo no tenga una caja abierta.
   */
  ipcMain.handle('abrir-caja-desde-conteo', async (_event: any, conteoId: number, dispositivoId: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'FINANCIERO_CAJA_GESTIONAR');
      // El permiso NO se unifica con `create-caja`, que exige
      // FINANCIERO_CAJA_OPERAR (decisión B16 del plan): abrir la caja del turno
      // es rutina del cajero, abrirla desde un conteo de Caja Mayor es una
      // operación de gestión sobre el efectivo consolidado. Lo que sí queda
      // igual que en `create-caja` es la conducta: guard + save en una sola
      // transacción y traducción de la violación del índice único.
      if (!conteoId) throw new Error('conteoId requerido');
      if (!dispositivoId) throw new Error('Debe seleccionar un dispositivo');

      // Mismo candado que `create-caja`: serializa las aperturas de esta
      // terminal dentro del proceso (en SQLite dos transacciones intercaladas
      // comparten la física y un rollback se lleva puesto el otro INSERT).
      const abierta: any = await withAperturaCajaLock(dispositivoId, () => dataSource.transaction(async (manager) => {
        const conteoRepo = manager.getRepository(Conteo);
        const conteo = await conteoRepo.findOne({ where: { id: conteoId } });
        if (!conteo) throw new Error(`Conteo ${conteoId} no encontrado`);

        const cajaRepo = manager.getRepository(Caja);
        // El conteo no debe estar ya usado como apertura de otra caja.
        const yaUsado = await cajaRepo.findOne({ where: { conteoApertura: { id: conteoId } } as any });
        if (yaUsado) throw new Error(`Este conteo ya fue usado para abrir la caja #${yaUsado.id}`);

        // El dispositivo no debe tener una caja abierta. Cubre la carrera lenta;
        // la real la cierra el índice único parcial (ver el helper).
        const abierta = await cajaAbiertaDeDispositivo(manager, dispositivoId, {
          lock: 'write', contexto: 'abrir-caja-desde-conteo',
        });
        if (abierta != null) throw errorCajaAbiertaDuplicada(abierta);

        const currentUser = getEffectiveUser(getCurrentUser);
        const caja = cajaRepo.create({
          dispositivo: { id: dispositivoId } as any,
          estado: CajaEstado.ABIERTO,
          fechaApertura: new Date(),
          conteoApertura: { id: conteoId } as any,
          activo: true,
        });
        await setEntityUserTracking(dataSource, caja, currentUser?.id, false);
        const saved = await guardarAperturaTraduciendoDuplicado(
          () => cajaRepo.save(caja),
          dispositivoId,
        );
        return Array.isArray(saved) ? saved[0] : saved;
      }));

      // Aviso DESPUÉS del commit: el PdV de esa terminal se entera de la caja
      // nueva sin recargar. Best-effort — nunca rompe la apertura.
      if (abierta?.id) {
        await emitCajaCambio(dataSource, abierta.id, abierta.estado ?? CajaEstado.ABIERTO, dispositivoId);
        // Funciones y Tareas: post-commit, nunca lanza ni demora la apertura.
        dispararEventoFt(dataSource, FtEvento.CAJA_ABIERTA, abierta.id, FtEventoCaja.PDV, getCurrentUser()?.id);
      }
      return abierta;
    } catch (error) {
      console.error(`Error abriendo caja desde conteo ${conteoId}:`, error);
      throw error;
    }
  });

  // ===================== ENTRADA VARIA CATEGORIAS =====================

  ipcMain.handle('get-entrada-varia-categorias', async () => {
    try {
      const repo = dataSource.getRepository(EntradaVariaCategoria);
      return await repo.find({ relations: ['padre', 'hijos'], order: { nombre: 'ASC' } });
    } catch (error) {
      console.error('Error getting entrada varia categorias:', error);
      throw error;
    }
  });

  ipcMain.handle('get-entrada-varia-categoria', async (_event, id: number) => {
    try {
      const repo = dataSource.getRepository(EntradaVariaCategoria);
      return await repo.findOne({ where: { id }, relations: ['padre', 'hijos'] });
    } catch (error) {
      console.error(`Error getting entrada varia categoria ${id}:`, error);
      throw error;
    }
  });

  ipcMain.handle('create-entrada-varia-categoria', async (_event, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
      const repo = dataSource.getRepository(EntradaVariaCategoria);
      const entity = repo.create({ ...data, nombre: data.nombre?.toUpperCase() });
      await setEntityUserTracking(dataSource, entity, getCurrentUser()?.id, false);
      return await repo.save(entity);
    } catch (error) {
      console.error('Error creating entrada varia categoria:', error);
      throw error;
    }
  });

  ipcMain.handle('update-entrada-varia-categoria', async (_event, id: number, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
      const repo = dataSource.getRepository(EntradaVariaCategoria);
      const entity = await repo.findOneBy({ id });
      if (!entity) throw new Error(`EntradaVariaCategoria ${id} no encontrada`);
      const merge: any = { ...data };
      if (data.nombre) merge.nombre = data.nombre.toUpperCase();
      repo.merge(entity, merge);
      await setEntityUserTracking(dataSource, entity, getCurrentUser()?.id, true);
      return await repo.save(entity);
    } catch (error) {
      console.error(`Error updating entrada varia categoria ${id}:`, error);
      throw error;
    }
  });

  ipcMain.handle('delete-entrada-varia-categoria', async (_event, id: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
      const repo = dataSource.getRepository(EntradaVariaCategoria);
      const entity = await repo.findOneBy({ id });
      if (!entity) throw new Error(`EntradaVariaCategoria ${id} no encontrada`);
      entity.activo = false;
      await setEntityUserTracking(dataSource, entity, getCurrentUser()?.id, true);
      return await repo.save(entity);
    } catch (error) {
      console.error(`Error deleting entrada varia categoria ${id}:`, error);
      throw error;
    }
  });

  // ===================== ENTRADAS VARIAS =====================

  ipcMain.handle('get-entradas-varias', async (_event, filtros?: any) => {
    try {
      const repo = dataSource.getRepository(EntradaVaria);
      const qb = repo.createQueryBuilder('ev')
        .leftJoinAndSelect('ev.entradaVariaCategoria', 'cat')
        .leftJoinAndSelect('cat.padre', 'catPadre')
        .leftJoinAndSelect('ev.moneda', 'moneda')
        .leftJoinAndSelect('ev.formaPago', 'formaPago')
        .leftJoinAndSelect('ev.cajaMayor', 'cajaMayor')
        .leftJoinAndSelect('ev.cuentaBancaria', 'cuentaBancaria')
        .leftJoinAndSelect('ev.createdBy', 'createdBy')
        .leftJoinAndSelect('createdBy.persona', 'createdByPersona')
        .orderBy('ev.fecha', 'DESC');

      if (filtros?.fechaDesde) qb.andWhere('ev.fecha >= :fd', { fd: filtros.fechaDesde });
      if (filtros?.fechaHasta) qb.andWhere('ev.fecha <= :fh', { fh: filtros.fechaHasta });
      if (filtros?.entradaVariaCategoriaId) qb.andWhere('ev.entrada_varia_categoria_id = :catId', { catId: filtros.entradaVariaCategoriaId });
      if (filtros?.cajaMayorId) qb.andWhere('ev.caja_mayor_id = :cmId', { cmId: filtros.cajaMayorId });
      if (filtros?.anulado !== undefined) qb.andWhere('ev.anulado = :anulado', { anulado: filtros.anulado });

      if (filtros?.pageSize != null) {
        const pageSize = Number(filtros.pageSize) || 15;
        const page = Math.max(0, Number(filtros.page) || 0);
        qb.skip(page * pageSize).take(pageSize);
        const [items, total] = await qb.getManyAndCount();
        return { items, total };
      }

      return await qb.getMany();
    } catch (error) {
      console.error('Error getting entradas varias:', error);
      throw error;
    }
  });

  ipcMain.handle('get-entrada-varia', async (_event, id: number) => {
    try {
      const repo = dataSource.getRepository(EntradaVaria);
      return await repo.findOne({
        where: { id },
        relations: ['entradaVariaCategoria', 'entradaVariaCategoria.padre', 'moneda', 'formaPago', 'cajaMayor', 'createdBy', 'createdBy.persona'],
      });
    } catch (error) {
      console.error(`Error getting entrada varia ${id}:`, error);
      throw error;
    }
  });

  // Crear entrada varia: transaccional. Soporta dos destinos:
  // 1. Caja Mayor: crea EntradaVaria + CajaMayorMovimiento INGRESO_ENTRADA_VARIA + actualiza saldo CM
  // 2. Cuenta Bancaria: crea EntradaVaria + suma a saldo de cuenta bancaria
  ipcMain.handle('create-entrada-varia', async (_event, data: any) => {
    await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const destinoTipo = data.destinoTipo || 'CAJA_MAYOR';
      const cajaMayorId = data.cajaMayor?.id || data.cajaMayor || data.cajaMayorId || null;
      const cuentaBancariaId = data.cuentaBancaria?.id || data.cuentaBancariaId || null;
      const monedaId = data.moneda?.id || data.moneda || data.monedaId;
      const formaPagoId = data.formaPago?.id || data.formaPago || data.formaPagoId;
      const monto = Number(data.monto);

      const entrada = queryRunner.manager.create(EntradaVaria, {
        entradaVariaCategoria: data.entradaVariaCategoria || (data.entradaVariaCategoriaId ? { id: data.entradaVariaCategoriaId } : null),
        descripcion: data.descripcion?.toUpperCase(),
        monto,
        numeroComprobante: data.numeroComprobante?.toUpperCase() || null,
        observacion: data.observacion?.toUpperCase() || null,
        fecha: data.fecha || new Date(),
        moneda: { id: monedaId },
        formaPago: { id: formaPagoId },
        cajaMayor: destinoTipo === 'CAJA_MAYOR' && cajaMayorId ? { id: cajaMayorId } : null,
        cuentaBancaria: destinoTipo === 'CUENTA_BANCARIA' && cuentaBancariaId ? { id: cuentaBancariaId } : null,
      });
      await setEntityUserTracking(dataSource, entrada, getCurrentUser()?.id, false);
      const saved = await queryRunner.manager.save(EntradaVaria, entrada);

      if (destinoTipo === 'CAJA_MAYOR') {
        if (!cajaMayorId) throw new Error('cajaMayorId requerido para destino CAJA_MAYOR');
        const currentUser = getEffectiveUser(getCurrentUser);
        const movimiento = queryRunner.manager.create(CajaMayorMovimiento, {
          cajaMayor: { id: cajaMayorId },
          tipoMovimiento: TipoMovimiento.INGRESO_ENTRADA_VARIA,
          moneda: { id: monedaId },
          formaPago: { id: formaPagoId },
          monto,
          fecha: data.fecha || new Date(),
          observacion: `ENTRADA VARIA: ${data.descripcion || ''}`.toUpperCase(),
          entradaVariaId: saved.id,
        });
        if (currentUser) movimiento.responsable = currentUser;
        await setEntityUserTracking(dataSource, movimiento, currentUser?.id, false);
        await queryRunner.manager.save(CajaMayorMovimiento, movimiento);
        await actualizarSaldo(queryRunner, cajaMayorId, monedaId, formaPagoId, monto, TipoMovimiento.INGRESO_ENTRADA_VARIA);
      } else if (destinoTipo === 'CUENTA_BANCARIA') {
        if (!cuentaBancariaId) throw new Error('cuentaBancariaId requerido para destino CUENTA_BANCARIA');
        const cbRepo = queryRunner.manager.getRepository(CuentaBancaria);
        const cb = await cbRepo.findOne({ where: { id: cuentaBancariaId } });
        if (!cb) throw new Error(`CuentaBancaria ${cuentaBancariaId} no encontrada`);
        cb.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cb.id, monto);
        await registrarMovimientoBancario(queryRunner.manager, dataSource, {
          cuentaBancariaId,
          tipo: MovimientoBancarioTipo.ENTRADA_MANUAL,
          monto,
          observacion: `ENTRADA VARIA #${saved.id}: ${data.descripcion || ''}`,
          numeroComprobante: data.numeroComprobante,
          responsable: getEffectiveUser(getCurrentUser),
        });
      }

      await queryRunner.commitTransaction();
      return saved;
    } catch (error) {
      await queryRunner.rollbackTransaction();
      console.error('Error creating entrada varia:', error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  });

  ipcMain.handle('anular-entrada-varia', async (_event, id: number, motivo: string) => {
    await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const repo = queryRunner.manager.getRepository(EntradaVaria);
      const entrada = await repo.findOne({
        where: { id },
        relations: ['cajaMayor', 'cuentaBancaria', 'moneda', 'formaPago'],
      });
      if (!entrada) throw new Error(`EntradaVaria ${id} no encontrada`);
      if (entrada.anulado) throw new Error('La entrada varia ya esta anulada');

      entrada.anulado = true;
      await setEntityUserTracking(dataSource, entrada, getCurrentUser()?.id, true);
      await queryRunner.manager.save(EntradaVaria, entrada);

      if (entrada.cajaMayor) {
        const movRepo = queryRunner.manager.getRepository(CajaMayorMovimiento);
        const movOriginal = await movRepo.findOne({
          where: { entradaVariaId: id, tipoMovimiento: TipoMovimiento.INGRESO_ENTRADA_VARIA },
          relations: ['cajaMayor', 'moneda', 'formaPago'],
        });
        if (movOriginal) {
          const contra = queryRunner.manager.create(CajaMayorMovimiento, {
            cajaMayor: movOriginal.cajaMayor,
            tipoMovimiento: TipoMovimiento.ANULACION,
            moneda: movOriginal.moneda,
            formaPago: movOriginal.formaPago,
            monto: movOriginal.monto,
            fecha: new Date(),
            observacion: `ANULACION ENTRADA VARIA: ${motivo}`.toUpperCase(),
            entradaVariaId: id,
            referenciaAnulacion: movOriginal,
          });
          const currentUser = getEffectiveUser(getCurrentUser);
          if (currentUser) contra.responsable = currentUser;
          await setEntityUserTracking(dataSource, contra, currentUser?.id, false);
          await queryRunner.manager.save(CajaMayorMovimiento, contra);

          await actualizarSaldo(
            queryRunner,
            movOriginal.cajaMayor.id,
            movOriginal.moneda.id,
            movOriginal.formaPago.id,
            Number(movOriginal.monto),
            TipoMovimiento.AJUSTE_NEGATIVO,
          );
        }
      }

      if (entrada.cuentaBancaria) {
        const cbRepo = queryRunner.manager.getRepository(CuentaBancaria);
        const cb = await cbRepo.findOne({ where: { id: entrada.cuentaBancaria.id } });
        if (cb) {
          cb.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cb.id, -(Number(entrada.monto)));
          await registrarMovimientoBancario(queryRunner.manager, dataSource, {
            cuentaBancariaId: entrada.cuentaBancaria.id,
            tipo: MovimientoBancarioTipo.AJUSTE_NEGATIVO,
            monto: Number(entrada.monto),
            observacion: `ANULACION ENTRADA VARIA #${id}` + (motivo ? ` - ${motivo}` : ''),
            responsable: getEffectiveUser(getCurrentUser),
          });
        }
      }

      await queryRunner.commitTransaction();
      return { success: true };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      console.error(`Error anulando entrada varia ${id}:`, error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  });

  // ===================== OPERACION FINANCIERA CATEGORIAS =====================

  ipcMain.handle('get-operacion-financiera-categorias', async () => {
    try {
      const repo = dataSource.getRepository(OperacionFinancieraCategoria);
      return await repo.find({ relations: ['padre', 'hijos'], order: { nombre: 'ASC' } });
    } catch (error) {
      console.error('Error getting operacion financiera categorias:', error);
      throw error;
    }
  });

  ipcMain.handle('get-operacion-financiera-categoria', async (_event, id: number) => {
    try {
      const repo = dataSource.getRepository(OperacionFinancieraCategoria);
      return await repo.findOne({ where: { id }, relations: ['padre', 'hijos'] });
    } catch (error) {
      console.error(`Error getting operacion financiera categoria ${id}:`, error);
      throw error;
    }
  });

  ipcMain.handle('create-operacion-financiera-categoria', async (_event, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
      const repo = dataSource.getRepository(OperacionFinancieraCategoria);
      const entity = repo.create({ ...data, nombre: data.nombre?.toUpperCase() });
      await setEntityUserTracking(dataSource, entity, getCurrentUser()?.id, false);
      return await repo.save(entity);
    } catch (error) {
      console.error('Error creating operacion financiera categoria:', error);
      throw error;
    }
  });

  ipcMain.handle('update-operacion-financiera-categoria', async (_event, id: number, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
      const repo = dataSource.getRepository(OperacionFinancieraCategoria);
      const entity = await repo.findOneBy({ id });
      if (!entity) throw new Error(`OperacionFinancieraCategoria ${id} no encontrada`);
      const merge: any = { ...data };
      if (data.nombre) merge.nombre = data.nombre.toUpperCase();
      repo.merge(entity, merge);
      await setEntityUserTracking(dataSource, entity, getCurrentUser()?.id, true);
      return await repo.save(entity);
    } catch (error) {
      console.error(`Error updating operacion financiera categoria ${id}:`, error);
      throw error;
    }
  });

  ipcMain.handle('delete-operacion-financiera-categoria', async (_event, id: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
      const repo = dataSource.getRepository(OperacionFinancieraCategoria);
      const entity = await repo.findOneBy({ id });
      if (!entity) throw new Error(`OperacionFinancieraCategoria ${id} no encontrada`);
      entity.activo = false;
      await setEntityUserTracking(dataSource, entity, getCurrentUser()?.id, true);
      return await repo.save(entity);
    } catch (error) {
      console.error(`Error deleting operacion financiera categoria ${id}:`, error);
      throw error;
    }
  });

  // ===================== OPERACIONES FINANCIERAS =====================

  ipcMain.handle('get-operaciones-financieras', async (_event, filtros?: any) => {
    try {
      const repo = dataSource.getRepository(OperacionFinanciera);
      const qb = repo.createQueryBuilder('op')
        .leftJoinAndSelect('op.operacionFinancieraCategoria', 'cat')
        .leftJoinAndSelect('op.cajaMayorOrigen', 'cmO')
        .leftJoinAndSelect('op.cajaMayorDestino', 'cmD')
        .leftJoinAndSelect('op.monedaOrigen', 'monO')
        .leftJoinAndSelect('op.monedaDestino', 'monD')
        .leftJoinAndSelect('op.formaPagoOrigen', 'fpO')
        .leftJoinAndSelect('op.formaPagoDestino', 'fpD')
        .leftJoinAndSelect('op.cuentaBancariaOrigen', 'cbO')
        .leftJoinAndSelect('op.cuentaBancariaDestino', 'cbD')
        .leftJoinAndSelect('op.createdBy', 'createdBy')
        .leftJoinAndSelect('createdBy.persona', 'createdByPersona')
        .orderBy('op.fecha', 'DESC');

      if (filtros?.tipoOperacion) qb.andWhere('op.tipo_operacion = :t', { t: filtros.tipoOperacion });
      if (filtros?.fechaDesde) qb.andWhere('op.fecha >= :fd', { fd: filtros.fechaDesde });
      if (filtros?.fechaHasta) qb.andWhere('op.fecha <= :fh', { fh: filtros.fechaHasta });
      if (filtros?.cajaMayorId) {
        qb.andWhere('(op.caja_mayor_origen_id = :cmId OR op.caja_mayor_destino_id = :cmId)', { cmId: filtros.cajaMayorId });
      }
      if (filtros?.anulado !== undefined) qb.andWhere('op.anulado = :anulado', { anulado: filtros.anulado });

      if (filtros?.pageSize != null) {
        const pageSize = Number(filtros.pageSize) || 15;
        const page = Math.max(0, Number(filtros.page) || 0);
        qb.skip(page * pageSize).take(pageSize);
        const [items, total] = await qb.getManyAndCount();
        return { items, total };
      }

      return await qb.getMany();
    } catch (error) {
      console.error('Error getting operaciones financieras:', error);
      throw error;
    }
  });

  ipcMain.handle('get-operacion-financiera', async (_event, id: number) => {
    try {
      const repo = dataSource.getRepository(OperacionFinanciera);
      return await repo.findOne({
        where: { id },
        relations: [
          'operacionFinancieraCategoria',
          'cajaMayorOrigen', 'cajaMayorDestino',
          'monedaOrigen', 'monedaDestino',
          'formaPagoOrigen', 'formaPagoDestino',
          'cuentaBancariaOrigen', 'cuentaBancariaDestino',
          'createdBy', 'createdBy.persona',
        ],
      });
    } catch (error) {
      console.error(`Error getting operacion financiera ${id}:`, error);
      throw error;
    }
  });

  // Crear operacion financiera transaccional con form dinamico segun tipo:
  // CAMBIO_DIVISA, DEPOSITO_BANCARIO, RETIRO_BANCARIO, TRANSFERENCIA_ENTRE_CAJAS
  ipcMain.handle('create-operacion-financiera', async (_event, data: any) => {
    await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const tipoOp = data.tipoOperacion as TipoOperacionFinanciera;
      const currentUser = getEffectiveUser(getCurrentUser);

      const op = queryRunner.manager.create(OperacionFinanciera, {
        tipoOperacion: tipoOp,
        operacionFinancieraCategoria: data.operacionFinancieraCategoriaId
          ? { id: data.operacionFinancieraCategoriaId }
          : null,
        descripcion: (data.descripcion || '').toUpperCase(),
        fecha: data.fecha || new Date(),
        cotizacion: data.cotizacion || null,
        numeroComprobante: data.numeroComprobante?.toUpperCase() || null,
        comprobanteUrl: data.comprobanteUrl || null,
        diferencia: data.diferencia || 0,
        diferenciaDestinoTipo: data.diferenciaDestinoTipo || null,
        diferenciaObservacion: data.diferenciaObservacion?.toUpperCase() || null,
        observacion: data.observacion?.toUpperCase() || null,
        cajaMayorOrigen: data.cajaMayorOrigenId ? { id: data.cajaMayorOrigenId } : null,
        monedaOrigen: data.monedaOrigenId ? { id: data.monedaOrigenId } : null,
        formaPagoOrigen: data.formaPagoOrigenId ? { id: data.formaPagoOrigenId } : null,
        montoOrigen: data.montoOrigen || null,
        cuentaBancariaOrigen: data.cuentaBancariaOrigenId ? { id: data.cuentaBancariaOrigenId } : null,
        cajaMayorDestino: data.cajaMayorDestinoId ? { id: data.cajaMayorDestinoId } : null,
        monedaDestino: data.monedaDestinoId ? { id: data.monedaDestinoId } : null,
        formaPagoDestino: data.formaPagoDestinoId ? { id: data.formaPagoDestinoId } : null,
        montoDestino: data.montoDestino || null,
        cuentaBancariaDestino: data.cuentaBancariaDestinoId ? { id: data.cuentaBancariaDestinoId } : null,
      });
      await setEntityUserTracking(dataSource, op, currentUser?.id, false);
      const savedOp = await queryRunner.manager.save(OperacionFinanciera, op);
      const opId = savedOp.id;

      switch (tipoOp) {
        case TipoOperacionFinanciera.CAMBIO_DIVISA: {
          const cmId = data.cajaMayorOrigenId;
          const movOut = queryRunner.manager.create(CajaMayorMovimiento, {
            cajaMayor: { id: cmId },
            tipoMovimiento: TipoMovimiento.EGRESO_OPERACION_FINANCIERA,
            moneda: { id: data.monedaOrigenId },
            formaPago: { id: data.formaPagoOrigenId },
            monto: data.montoOrigen,
            fecha: data.fecha || new Date(),
            observacion: `CAMBIO DIVISA (SALIDA): ${data.descripcion || ''}`.toUpperCase(),
            operacionFinancieraId: opId,
          });
          if (currentUser) movOut.responsable = currentUser;
          await setEntityUserTracking(dataSource, movOut, currentUser?.id, false);
          await queryRunner.manager.save(CajaMayorMovimiento, movOut);
          await actualizarSaldo(queryRunner, cmId, data.monedaOrigenId, data.formaPagoOrigenId, Number(data.montoOrigen), TipoMovimiento.EGRESO_OPERACION_FINANCIERA);

          const movIn = queryRunner.manager.create(CajaMayorMovimiento, {
            cajaMayor: { id: cmId },
            tipoMovimiento: TipoMovimiento.INGRESO_OPERACION_FINANCIERA,
            moneda: { id: data.monedaDestinoId },
            formaPago: { id: data.formaPagoDestinoId },
            monto: data.montoDestino,
            fecha: data.fecha || new Date(),
            observacion: `CAMBIO DIVISA (ENTRADA): ${data.descripcion || ''}`.toUpperCase(),
            operacionFinancieraId: opId,
          });
          if (currentUser) movIn.responsable = currentUser;
          await setEntityUserTracking(dataSource, movIn, currentUser?.id, false);
          await queryRunner.manager.save(CajaMayorMovimiento, movIn);
          await actualizarSaldo(queryRunner, cmId, data.monedaDestinoId, data.formaPagoDestinoId, Number(data.montoDestino), TipoMovimiento.INGRESO_OPERACION_FINANCIERA);
          break;
        }

        case TipoOperacionFinanciera.DEPOSITO_BANCARIO: {
          const cmId = data.cajaMayorOrigenId;
          const movOut = queryRunner.manager.create(CajaMayorMovimiento, {
            cajaMayor: { id: cmId },
            tipoMovimiento: TipoMovimiento.EGRESO_DEPOSITO_BANCO,
            moneda: { id: data.monedaOrigenId },
            formaPago: { id: data.formaPagoOrigenId },
            monto: data.montoOrigen,
            fecha: data.fecha || new Date(),
            observacion: `DEPOSITO BANCO: ${data.descripcion || ''}`.toUpperCase(),
            operacionFinancieraId: opId,
          });
          if (currentUser) movOut.responsable = currentUser;
          await setEntityUserTracking(dataSource, movOut, currentUser?.id, false);
          await queryRunner.manager.save(CajaMayorMovimiento, movOut);
          await actualizarSaldo(queryRunner, cmId, data.monedaOrigenId, data.formaPagoOrigenId, Number(data.montoOrigen), TipoMovimiento.EGRESO_DEPOSITO_BANCO);

          const cbRepo = queryRunner.manager.getRepository(CuentaBancaria);
          const cb = await cbRepo.findOne({ where: { id: data.cuentaBancariaDestinoId } });
          if (!cb) throw new Error(`Cuenta bancaria destino ${data.cuentaBancariaDestinoId} no encontrada`);
          cb.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cb.id, Number(data.montoDestino));
          await registrarMovimientoBancario(queryRunner.manager, dataSource, {
            cuentaBancariaId: data.cuentaBancariaDestinoId,
            tipo: MovimientoBancarioTipo.ENTRADA_MANUAL,
            monto: Number(data.montoDestino),
            observacion: `DEPOSITO BANCARIO OP.FIN #${opId}`,
            responsable: getEffectiveUser(getCurrentUser),
          });
          break;
        }

        case TipoOperacionFinanciera.RETIRO_BANCARIO: {
          const cmId = data.cajaMayorDestinoId;
          const cbRepo = queryRunner.manager.getRepository(CuentaBancaria);
          const cb = await cbRepo.findOne({ where: { id: data.cuentaBancariaOrigenId } });
          if (!cb) throw new Error(`Cuenta bancaria origen ${data.cuentaBancariaOrigenId} no encontrada`);
          cb.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cb.id, -(Number(data.montoOrigen)));
          await registrarMovimientoBancario(queryRunner.manager, dataSource, {
            cuentaBancariaId: data.cuentaBancariaOrigenId,
            tipo: MovimientoBancarioTipo.SALIDA_MANUAL,
            monto: Number(data.montoOrigen),
            observacion: `RETIRO BANCARIO OP.FIN #${opId}`,
            responsable: getEffectiveUser(getCurrentUser),
          });

          const movIn = queryRunner.manager.create(CajaMayorMovimiento, {
            cajaMayor: { id: cmId },
            tipoMovimiento: TipoMovimiento.INGRESO_RETIRO_BANCO,
            moneda: { id: data.monedaDestinoId },
            formaPago: { id: data.formaPagoDestinoId },
            monto: data.montoDestino,
            fecha: data.fecha || new Date(),
            observacion: `RETIRO BANCO: ${data.descripcion || ''}`.toUpperCase(),
            operacionFinancieraId: opId,
          });
          if (currentUser) movIn.responsable = currentUser;
          await setEntityUserTracking(dataSource, movIn, currentUser?.id, false);
          await queryRunner.manager.save(CajaMayorMovimiento, movIn);
          await actualizarSaldo(queryRunner, cmId, data.monedaDestinoId, data.formaPagoDestinoId, Number(data.montoDestino), TipoMovimiento.INGRESO_RETIRO_BANCO);
          break;
        }

        case TipoOperacionFinanciera.TRANSFERENCIA_ENTRE_CAJAS: {
          const movOut = queryRunner.manager.create(CajaMayorMovimiento, {
            cajaMayor: { id: data.cajaMayorOrigenId },
            tipoMovimiento: TipoMovimiento.TRANSFERENCIA_SALIDA,
            moneda: { id: data.monedaOrigenId },
            formaPago: { id: data.formaPagoOrigenId },
            monto: data.montoOrigen,
            fecha: data.fecha || new Date(),
            observacion: `TRANSFERENCIA → CM #${data.cajaMayorDestinoId}: ${data.descripcion || ''}`.toUpperCase(),
            operacionFinancieraId: opId,
          });
          if (currentUser) movOut.responsable = currentUser;
          await setEntityUserTracking(dataSource, movOut, currentUser?.id, false);
          await queryRunner.manager.save(CajaMayorMovimiento, movOut);
          await actualizarSaldo(queryRunner, data.cajaMayorOrigenId, data.monedaOrigenId, data.formaPagoOrigenId, Number(data.montoOrigen), TipoMovimiento.TRANSFERENCIA_SALIDA);

          const movIn = queryRunner.manager.create(CajaMayorMovimiento, {
            cajaMayor: { id: data.cajaMayorDestinoId },
            tipoMovimiento: TipoMovimiento.TRANSFERENCIA_ENTRADA,
            moneda: { id: data.monedaDestinoId },
            formaPago: { id: data.formaPagoDestinoId },
            monto: data.montoDestino,
            fecha: data.fecha || new Date(),
            observacion: `TRANSFERENCIA ← CM #${data.cajaMayorOrigenId}: ${data.descripcion || ''}`.toUpperCase(),
            operacionFinancieraId: opId,
          });
          if (currentUser) movIn.responsable = currentUser;
          await setEntityUserTracking(dataSource, movIn, currentUser?.id, false);
          await queryRunner.manager.save(CajaMayorMovimiento, movIn);
          await actualizarSaldo(queryRunner, data.cajaMayorDestinoId, data.monedaDestinoId, data.formaPagoDestinoId, Number(data.montoDestino), TipoMovimiento.TRANSFERENCIA_ENTRADA);
          break;
        }

        case TipoOperacionFinanciera.TRANSFERENCIA_BANCARIA: {
          // Transferencia interna banco → banco. NO toca la caja mayor: solo mueve
          // saldo entre dos cuentas bancarias. Puede ser entre monedas distintas
          // (montoDestino ya viene convertido por cotización desde la UI).
          if (!data.cuentaBancariaOrigenId || !data.cuentaBancariaDestinoId) {
            throw new Error('Transferencia bancaria requiere cuenta de origen y destino');
          }
          if (Number(data.cuentaBancariaOrigenId) === Number(data.cuentaBancariaDestinoId)) {
            throw new Error('La cuenta de origen y destino no pueden ser la misma');
          }
          const cbRepo = queryRunner.manager.getRepository(CuentaBancaria);
          const cbOrigen = await cbRepo.findOne({ where: { id: data.cuentaBancariaOrigenId } });
          if (!cbOrigen) throw new Error(`Cuenta bancaria origen ${data.cuentaBancariaOrigenId} no encontrada`);
          const cbDestino = await cbRepo.findOne({ where: { id: data.cuentaBancariaDestinoId } });
          if (!cbDestino) throw new Error(`Cuenta bancaria destino ${data.cuentaBancariaDestinoId} no encontrada`);

          // Débito en origen
          cbOrigen.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cbOrigen.id, -(Number(data.montoOrigen)));
          await registrarMovimientoBancario(queryRunner.manager, dataSource, {
            cuentaBancariaId: data.cuentaBancariaOrigenId,
            tipo: MovimientoBancarioTipo.SALIDA_MANUAL,
            monto: Number(data.montoOrigen),
            observacion: `TRANSFERENCIA BANCARIA → ${cbDestino.nombre} OP.FIN #${opId}`,
            responsable: getEffectiveUser(getCurrentUser),
          });

          // Crédito en destino
          cbDestino.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cbDestino.id, Number(data.montoDestino));
          await registrarMovimientoBancario(queryRunner.manager, dataSource, {
            cuentaBancariaId: data.cuentaBancariaDestinoId,
            tipo: MovimientoBancarioTipo.ENTRADA_MANUAL,
            monto: Number(data.montoDestino),
            observacion: `TRANSFERENCIA BANCARIA ← ${cbOrigen.nombre} OP.FIN #${opId}`,
            responsable: getEffectiveUser(getCurrentUser),
          });
          break;
        }
      }

      // Diferencia opcional → AJUSTE_POSITIVO/NEGATIVO en moneda destino.
      // Solo aplica a operaciones con caja mayor; una transferencia banco→banco
      // no tiene caja donde imputar la diferencia, así que se omite.
      const cajaMayorDiferenciaId = data.cajaMayorDestinoId || data.cajaMayorOrigenId;
      if (cajaMayorDiferenciaId && data.diferencia && Number(data.diferencia) !== 0 && data.diferenciaDestinoTipo && data.diferenciaDestinoTipo !== DiferenciaDestinoTipo.IGNORAR) {
        const diferencia = Number(data.diferencia);
        const cmId = cajaMayorDiferenciaId;
        const monId = data.monedaDestinoId || data.monedaOrigenId;
        const fpId = data.formaPagoDestinoId || data.formaPagoOrigenId;
        const tipoMov = diferencia > 0 ? TipoMovimiento.AJUSTE_POSITIVO : TipoMovimiento.AJUSTE_NEGATIVO;
        const tipoMovDescriptor = data.diferenciaDestinoTipo === DiferenciaDestinoTipo.GASTO ? 'GASTO POR DIFERENCIA' : 'VALE POR DIFERENCIA';

        const movDif = queryRunner.manager.create(CajaMayorMovimiento, {
          cajaMayor: { id: cmId },
          tipoMovimiento: tipoMov,
          moneda: { id: monId },
          formaPago: { id: fpId },
          monto: Math.abs(diferencia),
          fecha: data.fecha || new Date(),
          observacion: `${tipoMovDescriptor}: ${data.diferenciaObservacion || ''}`.toUpperCase(),
          operacionFinancieraId: opId,
        });
        if (currentUser) movDif.responsable = currentUser;
        await setEntityUserTracking(dataSource, movDif, currentUser?.id, false);
        await queryRunner.manager.save(CajaMayorMovimiento, movDif);
        await actualizarSaldo(queryRunner, cmId, monId, fpId, Math.abs(diferencia), tipoMov);
      }

      await queryRunner.commitTransaction();
      return savedOp;
    } catch (error) {
      await queryRunner.rollbackTransaction();
      console.error('Error creating operacion financiera:', error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  });

  ipcMain.handle('anular-operacion-financiera', async (_event, id: number, motivo: string) => {
    await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      await anularOperacionFinancieraTx(queryRunner, id, motivo, getEffectiveUser(getCurrentUser));

      await queryRunner.commitTransaction();
      return { success: true };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      console.error(`Error anulando operacion financiera ${id}:`, error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  });

  // ===================== CONFIGURACION CAJA MAYOR =====================

  ipcMain.handle('get-caja-mayor-configuracion', async (_event: any, cajaMayorId: number) => {
    try {
      const repo = dataSource.getRepository(CajaMayorConfiguracion);
      const config = await repo
        .createQueryBuilder('cfg')
        .leftJoinAndSelect('cfg.formasPagoVisibles', 'fp')
        .leftJoinAndSelect('cfg.cuentasBancariasVisibles', 'cb')
        .leftJoinAndSelect('cb.moneda', 'cbMoneda')
        .where('cfg.caja_mayor_id = :cajaMayorId', { cajaMayorId })
        .getOne();
      return config || null;
    } catch (error) {
      console.error(`Error getting configuracion caja mayor ${cajaMayorId}:`, error);
      throw error;
    }
  });

  ipcMain.handle(
    'save-caja-mayor-configuracion',
    async (
      _event: any,
      cajaMayorId: number,
      data: {
        formaPagoIds?: number[];
        cuentaBancariaIds: number[];
        mostrarCuentasPorPagar?: boolean;
        mostrarCuentasPorCobrar?: boolean;
        /** Tope de descuento al cobrar CPC, en % del cobro. null = sin tope. */
        descuentoCpcMaxPorcentaje?: number | null;
      }
    ) => {
      await ensurePermission(dataSource, getCurrentUser, 'CAJA_MAYOR_OPERAR');
      const queryRunner = dataSource.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();
      try {
        const cajaMayor = await queryRunner.manager.findOne(CajaMayor, { where: { id: cajaMayorId } });
        if (!cajaMayor) throw new Error(`Caja Mayor ID ${cajaMayorId} not found`);

        const repo = queryRunner.manager.getRepository(CajaMayorConfiguracion);
        let config = await repo
          .createQueryBuilder('cfg')
          .leftJoinAndSelect('cfg.formasPagoVisibles', 'fp')
          .leftJoinAndSelect('cfg.cuentasBancariasVisibles', 'cb')
          .where('cfg.caja_mayor_id = :cajaMayorId', { cajaMayorId })
          .getOne();

        if (!config) {
          config = repo.create({ cajaMayor });
          await setEntityUserTracking(dataSource, config, getCurrentUser()?.id, false);
        } else {
          await setEntityUserTracking(dataSource, config, getCurrentUser()?.id, true);
        }

        // formaPagoIds es opcional: el diálogo ya no muestra la sección de formas
        // de pago (en caja mayor solo hay EFECTIVO). Si NO viene, se preservan las
        // FPs ya cargadas (no vaciar la M:M). Si viene, se reemplaza.
        if (data?.formaPagoIds !== undefined) {
          const fpIds = Array.isArray(data.formaPagoIds) ? data.formaPagoIds : [];
          config.formasPagoVisibles = fpIds.map((id) => ({ id })) as any;
        }
        // cuentaBancariaIds llega EN EL ORDEN elegido por drag & drop. La M:M
        // define visibilidad (sin orden confiable); la columna `cuentasBancariasOrden`
        // preserva el orden para el sidebar.
        const cbIds = Array.isArray(data?.cuentaBancariaIds) ? data.cuentaBancariaIds : [];
        config.cuentasBancariasVisibles = cbIds.map((id) => ({ id })) as any;
        config.cuentasBancariasOrden = JSON.stringify(cbIds);
        config.mostrarCuentasPorPagar = data?.mostrarCuentasPorPagar === true;
        config.mostrarCuentasPorCobrar = data?.mostrarCuentasPorCobrar === true;
        // Vacío = sin tope. Se acota a [0, 100]: un tope de 150% no significa nada
        // y uno negativo bloquearía cualquier descuento sin decirlo.
        const topeRaw = data?.descuentoCpcMaxPorcentaje;
        config.descuentoCpcMaxPorcentaje = topeRaw == null || topeRaw === ('' as any)
          ? null
          : Math.min(100, Math.max(0, Number(topeRaw)));

        const saved = await queryRunner.manager.save(CajaMayorConfiguracion, config);
        await queryRunner.commitTransaction();
        return saved;
      } catch (error) {
        await queryRunner.rollbackTransaction();
        console.error(`Error saving configuracion caja mayor ${cajaMayorId}:`, error);
        throw error;
      } finally {
        await queryRunner.release();
      }
    }
  );

  // Resumen CPP por moneda con buckets {esteMes, mesQueViene, total, vencidas}.
  // Lista cuotas pendientes/parciales agrupadas por moneda.
  ipcMain.handle('get-caja-mayor-cpp-resumen', async () => {
    try {
      const ahora = new Date();
      const anio = ahora.getFullYear();
      const mes = ahora.getMonth();
      const finEsteMes = new Date(anio, mes + 1, 0, 23, 59, 59, 999);
      const finProxMes = new Date(anio, mes + 2, 0, 23, 59, 59, 999);
      const inicioHoy = new Date(anio, mes, ahora.getDate(), 0, 0, 0, 0);

      const rows: any[] = await dataSource
        .getRepository(CuentaPorPagarCuota)
        .createQueryBuilder('cuota')
        .leftJoin('cuota.cuentaPorPagar', 'cpp')
        .leftJoin('cpp.moneda', 'moneda')
        .select('moneda.id', 'monedaId')
        .addSelect('moneda.simbolo', 'monedaSimbolo')
        .addSelect('moneda.denominacion', 'monedaDenominacion')
        .addSelect('cuota.fechaVencimiento', 'fechaVencimiento')
        .addSelect('cuota.monto', 'monto')
        .addSelect('cuota.montoPagado', 'montoPagado')
        .where("cuota.estado IN ('PENDIENTE', 'PARCIAL')")
        // CPP = deudas a proveedores; los prestamos a funcionarios son "a cobrar".
        .andWhere("cpp.tipo <> 'PRESTAMO_FUNCIONARIO'")
        .getRawMany();

      const grupos = new Map<number, {
        monedaId: number;
        monedaSimbolo: string;
        monedaDenominacion: string;
        esteMes: number;
        mesQueViene: number;
        total: number;
        vencidas: number;
      }>();

      for (const r of rows) {
        const monedaId = Number(r.monedaId) || 0;
        if (!monedaId) continue;
        const venc = r.fechaVencimiento ? new Date(r.fechaVencimiento) : null;
        const saldo = +(Number(r.monto) - Number(r.montoPagado)).toFixed(2);
        if (saldo <= 0 || !venc) continue;

        let g = grupos.get(monedaId);
        if (!g) {
          g = {
            monedaId,
            monedaSimbolo: r.monedaSimbolo || '',
            monedaDenominacion: r.monedaDenominacion || '',
            esteMes: 0,
            mesQueViene: 0,
            total: 0,
            vencidas: 0,
          };
          grupos.set(monedaId, g);
        }
        g.total += saldo;
        if (venc < inicioHoy) g.vencidas += saldo;
        if (venc <= finEsteMes) g.esteMes += saldo;
        else if (venc <= finProxMes) g.mesQueViene += saldo;
      }

      return Array.from(grupos.values()).map((g) => ({
        monedaId: g.monedaId,
        monedaSimbolo: g.monedaSimbolo,
        monedaDenominacion: g.monedaDenominacion,
        esteMes: +g.esteMes.toFixed(2),
        mesQueViene: +g.mesQueViene.toFixed(2),
        total: +g.total.toFixed(2),
        vencidas: +g.vencidas.toFixed(2),
      }));
    } catch (error) {
      console.error('Error getting CPP resumen:', error);
      throw error;
    }
  });

  // Resumen CPC por moneda con buckets {esteMes, mesQueViene, total, vencidas}.
  ipcMain.handle('get-caja-mayor-cpc-resumen', async () => {
    try {
      const ahora = new Date();
      const anio = ahora.getFullYear();
      const mes = ahora.getMonth();
      const finEsteMes = new Date(anio, mes + 1, 0, 23, 59, 59, 999);
      const finProxMes = new Date(anio, mes + 2, 0, 23, 59, 59, 999);
      const inicioHoy = new Date(anio, mes, ahora.getDate(), 0, 0, 0, 0);

      const rows: any[] = await dataSource
        .getRepository(CuentaPorCobrarCuota)
        .createQueryBuilder('cuota')
        .leftJoin('cuota.cuentaPorCobrar', 'cpc')
        .leftJoin('cpc.moneda', 'moneda')
        .select('moneda.id', 'monedaId')
        .addSelect('moneda.simbolo', 'monedaSimbolo')
        .addSelect('moneda.denominacion', 'monedaDenominacion')
        .addSelect('cuota.fechaVencimiento', 'fechaVencimiento')
        .addSelect('cuota.monto', 'monto')
        .addSelect('cuota.montoCobrado', 'montoCobrado')
        .where("cuota.estado IN ('PENDIENTE', 'PARCIAL')")
        // #322: CPC canceladas antes del arreglo conservan cuotas PENDIENTE.
        .andWhere("cpc.estado = 'ACTIVO'")
        .getRawMany();

      const grupos = new Map<number, {
        monedaId: number;
        monedaSimbolo: string;
        monedaDenominacion: string;
        esteMes: number;
        mesQueViene: number;
        total: number;
        vencidas: number;
      }>();

      for (const r of rows) {
        const monedaId = Number(r.monedaId) || 0;
        if (!monedaId) continue;
        const venc = r.fechaVencimiento ? new Date(r.fechaVencimiento) : null;
        const saldo = +(Number(r.monto) - Number(r.montoCobrado)).toFixed(2);
        if (saldo <= 0 || !venc) continue;

        let g = grupos.get(monedaId);
        if (!g) {
          g = {
            monedaId,
            monedaSimbolo: r.monedaSimbolo || '',
            monedaDenominacion: r.monedaDenominacion || '',
            esteMes: 0,
            mesQueViene: 0,
            total: 0,
            vencidas: 0,
          };
          grupos.set(monedaId, g);
        }
        g.total += saldo;
        if (venc < inicioHoy) g.vencidas += saldo;
        if (venc <= finEsteMes) g.esteMes += saldo;
        else if (venc <= finProxMes) g.mesQueViene += saldo;
      }

      return Array.from(grupos.values()).map((g) => ({
        monedaId: g.monedaId,
        monedaSimbolo: g.monedaSimbolo,
        monedaDenominacion: g.monedaDenominacion,
        esteMes: +g.esteMes.toFixed(2),
        mesQueViene: +g.mesQueViene.toFixed(2),
        total: +g.total.toFixed(2),
        vencidas: +g.vencidas.toFixed(2),
      }));
    } catch (error) {
      console.error('Error getting CPC resumen:', error);
      throw error;
    }
  });

  ipcMain.handle('get-cuenta-bancaria-resumen', async (_event: any, cuentaBancariaId: number) => {
    try {
      const cbRepo = dataSource.getRepository(CuentaBancaria);
      const cb = await cbRepo.findOne({
        where: { id: cuentaBancariaId },
        relations: ['moneda'],
      });
      if (!cb) throw new Error(`CuentaBancaria ID ${cuentaBancariaId} not found`);

      const futuroRow = await dataSource
        .getRepository(AcreditacionPos)
        .createQueryBuilder('a')
        .select('COALESCE(SUM(a.montoEsperado), 0)', 'futuro')
        .where('a.cuenta_bancaria_id = :id', { id: cuentaBancariaId })
        .andWhere('a.estado = :estado', { estado: AcreditacionPosEstado.PENDIENTE })
        .getRawOne();

      return {
        id: cb.id,
        nombre: cb.nombre,
        banco: (cb as any).banco,
        numeroCuenta: (cb as any).numeroCuenta,
        moneda: cb.moneda,
        saldo: Number(cb.saldo) || 0,
        saldoReservado: Number((cb as any).saldoReservado) || 0,
        saldoFuturo: Number(futuroRow?.futuro) || 0,
      };
    } catch (error) {
      console.error(`Error getting resumen cuenta bancaria ${cuentaBancariaId}:`, error);
      throw error;
    }
  });

  ipcMain.handle('get-cuentas-bancarias-resumenes', async (_event: any, ids: number[]) => {
    try {
      if (!Array.isArray(ids) || ids.length === 0) return [];
      const cbRepo = dataSource.getRepository(CuentaBancaria);
      const cuentas = await cbRepo
        .createQueryBuilder('cb')
        .leftJoinAndSelect('cb.moneda', 'moneda')
        .where('cb.id IN (:...ids)', { ids })
        .getMany();

      const futuros = await dataSource
        .getRepository(AcreditacionPos)
        .createQueryBuilder('a')
        .select('a.cuenta_bancaria_id', 'cuentaBancariaId')
        .addSelect('COALESCE(SUM(a.montoEsperado), 0)', 'futuro')
        .where('a.cuenta_bancaria_id IN (:...ids)', { ids })
        .andWhere('a.estado = :estado', { estado: AcreditacionPosEstado.PENDIENTE })
        .groupBy('a.cuenta_bancaria_id')
        .getRawMany();

      const futuroByCb = new Map<number, number>();
      for (const r of futuros) {
        futuroByCb.set(Number(r.cuentaBancariaId), Number(r.futuro) || 0);
      }

      return cuentas.map((cb: any) => ({
        id: cb.id,
        nombre: cb.nombre,
        banco: cb.banco,
        numeroCuenta: cb.numeroCuenta,
        moneda: cb.moneda,
        saldo: Number(cb.saldo) || 0,
        saldoReservado: Number(cb.saldoReservado) || 0,
        saldoFuturo: futuroByCb.get(cb.id) || 0,
      }));
    } catch (error) {
      console.error('Error getting resumenes cuentas bancarias:', error);
      throw error;
    }
  });
}
