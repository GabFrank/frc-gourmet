import { ipcMain } from 'electron';
import { DataSource } from 'typeorm';
import { CuentaBancaria } from '../../src/app/database/entities/financiero/cuenta-bancaria.entity';
import { MaquinaPos } from '../../src/app/database/entities/financiero/maquina-pos.entity';
import { AcreditacionPos } from '../../src/app/database/entities/financiero/acreditacion-pos.entity';
import { MovimientoBancario, MovimientoBancarioTipo } from '../../src/app/database/entities/financiero/movimiento-bancario.entity';
import { registrarMovimientoBancario } from '../utils/movimiento-bancario.utils';
import { Chequera } from '../../src/app/database/entities/financiero/chequera.entity';
import { Cheque } from '../../src/app/database/entities/financiero/cheque.entity';
import { CajaMayorMovimiento } from '../../src/app/database/entities/financiero/caja-mayor-movimiento.entity';
import { AcreditacionPosEstado } from '../../src/app/database/entities/financiero/banking-enums';
import { ChequeEstado, ChequeraEstado } from '../../src/app/database/entities/financiero/cheques-enums';
import { TipoMovimiento } from '../../src/app/database/entities/financiero/caja-mayor-enums';
import { actualizarSaldoCajaMayor } from './caja-mayor-utils';
import { setEntityUserTracking } from '../utils/entity.utils';
import { Usuario } from '../../src/app/database/entities/personas/usuario.entity';
import { dbQuery } from '../utils/db-query';
import { getMovimientosBancariosUnificados } from '../utils/movimientos-bancarios';
import { ensurePermission } from '../utils/auth.utils';
import { calcularParaMaquina } from './acreditaciones-pos-reglas.handler';
import { normalizarMaquinaPosInput } from '../services/pos-integrado/maquina-pos-input';
import { ajustarSaldoCuentaBancaria, ajustarSaldoReservadoCuentaBancaria } from '../utils/saldo-atomico.utils';

// Incrementa el numero de cheque (soporta sufijos no numericos: extrae digitos finales)
function siguienteNumeroCheque(actual: string): string {
  const match = actual.match(/^(\D*)(\d+)$/);
  if (!match) return actual;
  const [, prefijo, numero] = match;
  const len = numero.length;
  const next = (Number(numero) + 1).toString().padStart(len, '0');
  return prefijo + next;
}

// Extrae la parte numerica para comparar dos numeros de cheque
function numeroChequeAsInt(n: string): number {
  const m = n?.match(/(\d+)$/);
  return m ? Number(m[1]) : 0;
}

// Procesa acreditaciones pendientes vencidas (sin pasar por IPC).
// Usado por: scheduler en main process, lazy-on-access desde el handler IPC.
export async function procesarAcreditacionesPendientes(dataSource: DataSource): Promise<{ procesadas: number }> {
  const queryRunner = dataSource.createQueryRunner();
  await queryRunner.connect();
  await queryRunner.startTransaction();
  try {
    const repo = queryRunner.manager.getRepository(AcreditacionPos);
    const cbRepo = queryRunner.manager.getRepository(CuentaBancaria);
    const ahora = new Date();

    const pendientes = await repo
      .createQueryBuilder('a')
      .leftJoinAndSelect('a.cuentaBancaria', 'cb')
      .leftJoin('a.maquinaPos', 'mp')
      .where('a.estado = :estado', { estado: AcreditacionPosEstado.PENDIENTE })
      .andWhere('a.fechaEsperadaAcreditacion <= :ahora', { ahora })
      // Máquinas con auto_acreditar = false: quedan «vencidas sin conciliar» hasta conciliar el crédito real (#320).
      .andWhere('(mp.id IS NULL OR mp.autoAcreditar = :auto)', { auto: true })
      .andWhere('a.conciliacion_id IS NULL')
      .getMany();

    let procesadas = 0;
    for (const acred of pendientes) {
      const cb = await cbRepo.findOne({ where: { id: acred.cuentaBancaria.id } });
      if (!cb) continue;
      cb.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cb.id, Number(acred.montoEsperado));
      await registrarMovimientoBancario(queryRunner.manager, dataSource, {
        cuentaBancariaId: cb.id,
        tipo: MovimientoBancarioTipo.ACREDITACION_POS,
        monto: Number(acred.montoEsperado),
        observacion: `ACREDITACION POS AUTO #${acred.id}`,
      });

      acred.estado = AcreditacionPosEstado.ACREDITADO_AUTO;
      acred.fechaAcreditacionReal = new Date();
      acred.montoAcreditado = Number(acred.montoEsperado);
      await queryRunner.manager.save(AcreditacionPos, acred);
      procesadas++;
    }

    await queryRunner.commitTransaction();
    return { procesadas };
  } catch (error) {
    await queryRunner.rollbackTransaction();
    throw error;
  } finally {
    await queryRunner.release();
  }
}

// Inicia un scheduler que procesa acreditaciones cada N minutos.
// Devuelve el handle para poder cancelarlo si hace falta.
export function startAcreditacionesScheduler(dataSource: DataSource, intervalMinutos = 5): NodeJS.Timeout {
  const ms = Math.max(1, intervalMinutos) * 60_000;
  // Disparo inicial al arrancar (no bloqueante)
  procesarAcreditacionesPendientes(dataSource)
    .then(r => {
      if (r.procesadas > 0) {
        console.log(`[Acreditaciones scheduler] inicial: ${r.procesadas} procesadas`);
      }
    })
    .catch(e => console.error('[Acreditaciones scheduler] error inicial:', e));

  return setInterval(() => {
    procesarAcreditacionesPendientes(dataSource)
      .then(r => {
        if (r.procesadas > 0) {
          console.log(`[Acreditaciones scheduler] tick: ${r.procesadas} procesadas`);
        }
      })
      .catch(e => console.error('[Acreditaciones scheduler] error tick:', e));
  }, ms);
}

export function registerBankingHandlers(
  dataSource: DataSource,
  getCurrentUser: () => Usuario | null,
) {
  // ===================== CUENTAS BANCARIAS =====================

  ipcMain.handle('get-cuentas-bancarias', async () => {
    try {
      const repo = dataSource.getRepository(CuentaBancaria);
      return await repo.find({
        relations: ['moneda'],
        order: { nombre: 'ASC' },
      });
    } catch (error) {
      console.error('Error getting cuentas bancarias:', error);
      throw error;
    }
  });

  ipcMain.handle('get-cuenta-bancaria', async (_event, id: number) => {
    try {
      const repo = dataSource.getRepository(CuentaBancaria);
      return await repo.findOne({ where: { id }, relations: ['moneda'] });
    } catch (error) {
      console.error(`Error getting cuenta bancaria ${id}:`, error);
      throw error;
    }
  });

  ipcMain.handle('create-cuenta-bancaria', async (_event, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'BANCOS_GESTIONAR');
      const repo = dataSource.getRepository(CuentaBancaria);
      // #350.1: el alta nunca pisa una cuenta existente (id) ni trae reservado.
      const { id: _id, saldoReservado: _reservado, ...altaData } = data || {};
      const entity = repo.create({
        ...altaData,
        nombre: data.nombre?.toUpperCase(),
        banco: data.banco?.toUpperCase(),
        numeroCuenta: data.numeroCuenta?.toUpperCase(),
        titular: data.titular?.toUpperCase(),
        alias: data.alias?.toUpperCase(),
      });
      await setEntityUserTracking(dataSource, entity, getCurrentUser()?.id, false);
      const result = await repo.save(entity);
      return Array.isArray(result) ? result[0] : result;
    } catch (error) {
      console.error('Error creating cuenta bancaria:', error);
      throw error;
    }
  });

  ipcMain.handle('update-cuenta-bancaria', async (_event, id: number, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'BANCOS_GESTIONAR');
      const repo = dataSource.getRepository(CuentaBancaria);
      const existing = await repo.findOne({ where: { id } });
      if (!existing) throw new Error(`CuentaBancaria ${id} no encontrada`);

      // #350.1: el saldo no se edita a mano. Los ajustes van como movimiento con
      // motivo (create-movimiento-bancario). Se ignora lo que venga del cliente.
      const updateData = { ...data };
      delete updateData.saldo;
      delete updateData.saldoReservado;
      delete updateData.id;
      if (data.nombre) updateData.nombre = data.nombre.toUpperCase();
      if (data.banco) updateData.banco = data.banco.toUpperCase();
      if (data.numeroCuenta) updateData.numeroCuenta = data.numeroCuenta.toUpperCase();
      if (data.titular) updateData.titular = data.titular.toUpperCase();
      if (data.alias) updateData.alias = data.alias.toUpperCase();

      Object.assign(existing, updateData);
      // El save() no toca las columnas de saldo: así no pisa un ajuste que entró
      // con el diálogo abierto (#190/#350).
      (existing as any).saldo = undefined;
      (existing as any).saldoReservado = undefined;
      await setEntityUserTracking(dataSource, existing, getCurrentUser()?.id, true);
      await repo.save(existing);
      return await repo.findOne({ where: { id }, relations: ['moneda'] });
    } catch (error) {
      console.error(`Error updating cuenta bancaria ${id}:`, error);
      throw error;
    }
  });

  ipcMain.handle('delete-cuenta-bancaria', async (_event, id: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'BANCOS_GESTIONAR');
      const repo = dataSource.getRepository(CuentaBancaria);
      const existing = await repo.findOne({ where: { id } });
      if (!existing) throw new Error(`CuentaBancaria ${id} no encontrada`);
      existing.activo = false;
      (existing as any).saldo = undefined;
      (existing as any).saldoReservado = undefined;
      await setEntityUserTracking(dataSource, existing, getCurrentUser()?.id, true);
      await repo.save(existing);
      return { success: true };
    } catch (error) {
      console.error(`Error deleting cuenta bancaria ${id}:`, error);
      throw error;
    }
  });

  // ===================== MAQUINAS POS =====================

  ipcMain.handle('get-maquinas-pos', async () => {
    try {
      const repo = dataSource.getRepository(MaquinaPos);
      return await repo.find({
        relations: ['cuentaBancaria', 'cuentaBancaria.moneda', 'dispositivo'],
        order: { nombre: 'ASC' },
      });
    } catch (error) {
      console.error('Error getting maquinas pos:', error);
      throw error;
    }
  });

  ipcMain.handle('get-maquina-pos', async (_event, id: number) => {
    try {
      const repo = dataSource.getRepository(MaquinaPos);
      return await repo.findOne({
        where: { id },
        relations: ['cuentaBancaria', 'cuentaBancaria.moneda', 'dispositivo'],
      });
    } catch (error) {
      console.error(`Error getting maquina pos ${id}:`, error);
      throw error;
    }
  });

  ipcMain.handle('create-maquina-pos', async (_event, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'BANCOS_GESTIONAR');
      const repo = dataSource.getRepository(MaquinaPos);
      // Lista blanca + validación de la integración (host contra SSRF, driver, código de barras).
      const entity = repo.create(await normalizarMaquinaPosInput(dataSource, data, null) as any);
      await setEntityUserTracking(dataSource, entity, getCurrentUser()?.id, false);
      const result = await repo.save(entity);
      return Array.isArray(result) ? result[0] : result;
    } catch (error) {
      console.error('Error creating maquina pos:', error);
      throw error;
    }
  });

  ipcMain.handle('update-maquina-pos', async (_event, id: number, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'BANCOS_GESTIONAR');
      const repo = dataSource.getRepository(MaquinaPos);
      const existing = await repo.findOne({ where: { id } });
      if (!existing) throw new Error(`MaquinaPos ${id} no encontrada`);

      // Lista blanca: un campo ausente no se toca (un cliente viejo no borra la integración).
      Object.assign(existing, await normalizarMaquinaPosInput(dataSource, data, existing));
      await setEntityUserTracking(dataSource, existing, getCurrentUser()?.id, true);
      return await repo.save(existing);
    } catch (error) {
      console.error(`Error updating maquina pos ${id}:`, error);
      throw error;
    }
  });

  ipcMain.handle('delete-maquina-pos', async (_event, id: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'BANCOS_GESTIONAR');
      const repo = dataSource.getRepository(MaquinaPos);
      const existing = await repo.findOne({ where: { id } });
      if (!existing) throw new Error(`MaquinaPos ${id} no encontrada`);
      existing.activo = false;
      await setEntityUserTracking(dataSource, existing, getCurrentUser()?.id, true);
      await repo.save(existing);
      return { success: true };
    } catch (error) {
      console.error(`Error deleting maquina pos ${id}:`, error);
      throw error;
    }
  });

  // ===================== ACREDITACIONES POS =====================

  ipcMain.handle('get-acreditaciones-pos', async (_event, filtros?: any) => {
    try {
      const repo = dataSource.getRepository(AcreditacionPos);
      const qb = repo.createQueryBuilder('a')
        .leftJoinAndSelect('a.maquinaPos', 'maquinaPos')
        .leftJoinAndSelect('a.cuentaBancaria', 'cuentaBancaria')
        .leftJoinAndSelect('cuentaBancaria.moneda', 'moneda')
        .leftJoinAndSelect('a.verificadoPor', 'verificadoPor')
        .orderBy('a.fechaTransaccion', 'DESC');

      if (filtros?.estado) {
        qb.andWhere('a.estado = :estado', { estado: filtros.estado });
      }
      if (filtros?.maquinaPosId) {
        qb.andWhere('a.maquina_pos_id = :mp', { mp: filtros.maquinaPosId });
      }
      if (filtros?.cuentaBancariaId) {
        qb.andWhere('a.cuenta_bancaria_id = :cb', { cb: filtros.cuentaBancariaId });
      }
      if (filtros?.fechaDesde) {
        qb.andWhere('a.fechaTransaccion >= :fd', { fd: filtros.fechaDesde });
      }
      if (filtros?.fechaHasta) {
        qb.andWhere('a.fechaTransaccion <= :fh', { fh: filtros.fechaHasta });
      }

      if (filtros?.pageSize != null) {
        const pageSize = Number(filtros.pageSize) || 15;
        const page = Math.max(0, Number(filtros.page) || 0);
        qb.skip(page * pageSize).take(pageSize);
        const [items, total] = await qb.getManyAndCount();
        return { items, total };
      }

      return await qb.getMany();
    } catch (error) {
      console.error('Error getting acreditaciones pos:', error);
      throw error;
    }
  });

  ipcMain.handle('get-acreditacion-pos', async (_event, id: number) => {
    try {
      const repo = dataSource.getRepository(AcreditacionPos);
      return await repo.findOne({
        where: { id },
        relations: ['maquinaPos', 'cuentaBancaria', 'cuentaBancaria.moneda', 'verificadoPor'],
      });
    } catch (error) {
      console.error(`Error getting acreditacion pos ${id}:`, error);
      throw error;
    }
  });

  // Crea acreditacion (uso interno o desde flujo de cobro)
  // No actualiza saldo bancario hasta que sea acreditada (auto o verificada)
  ipcMain.handle('create-acreditacion-pos', async (_event, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, ['VENTAS_COBRAR', 'BANCOS_GESTIONAR']);
      const repo = dataSource.getRepository(AcreditacionPos);
      const maquinaRepo = dataSource.getRepository(MaquinaPos);

      const maquinaPosId = data.maquinaPos?.id || data.maquinaPosId;
      const maquina = await maquinaRepo.findOne({
        where: { id: maquinaPosId },
        relations: ['cuentaBancaria', 'cuentaBancaria.moneda'],
      });
      if (!maquina) throw new Error(`MaquinaPos ${maquinaPosId} no encontrada`);

      // Mismo control que en la acreditación de transferencias: la máquina POS
      // no tiene moneda propia, la hereda de su cuenta bancaria. Si la línea de
      // cobro está en otra, acreditar el número pelado descuadra el banco.
      // Sólo se rechaza cuando ambas monedas se conocen (la de la cuenta es
      // nullable) y difieren.
      const monedaCuentaId = (maquina.cuentaBancaria as any)?.moneda?.id ?? null;
      const monedaPagoId = data.monedaId != null ? Number(data.monedaId) : null;
      if (monedaCuentaId != null && monedaPagoId != null && monedaCuentaId !== monedaPagoId) {
        throw new Error('MONEDA_NO_COINCIDE_CON_CUENTA');
      }

      const montoOriginal = Number(data.montoOriginal);
      const fechaTransaccion = data.fechaTransaccion ? new Date(data.fechaTransaccion) : new Date();
      // Con regla activa para el medio (issue #320) calcula comisión, IVA, retenciones y días hábiles;
      // sin regla, el cálculo de siempre (% y minutos de la máquina).
      const decimales = Number((maquina.cuentaBancaria as any)?.moneda?.decimales ?? 0);
      const calc = await calcularParaMaquina(dataSource.manager, maquina, montoOriginal, fechaTransaccion, data.medio, decimales);
      const cuotas = data.cuotas != null && Number(data.cuotas) > 0 ? Math.floor(Number(data.cuotas)) : null;

      const entity = repo.create({
        maquinaPos: { id: maquinaPosId } as any,
        cuentaBancaria: { id: maquina.cuentaBancaria?.id } as any,
        montoOriginal,
        montoComision: calc.montoComision,
        montoEsperado: calc.montoEsperado,
        fechaTransaccion,
        fechaEsperadaAcreditacion: calc.fechaEsperadaAcreditacion,
        estado: AcreditacionPosEstado.PENDIENTE,
        ventaId: data.ventaId || null,
        medio: calc.medio || undefined,
        marca: data.marca ? String(data.marca).toUpperCase().slice(0, 30) : undefined,
        cuotas: cuotas ?? undefined,
        montoIvaComision: calc.montoIvaComision ?? undefined,
        montoRetRenta: calc.montoRetRenta ?? undefined,
        montoRetIva: calc.montoRetIva ?? undefined,
        reglaId: calc.reglaId ?? undefined,
      } as any);
      await setEntityUserTracking(dataSource, entity, getCurrentUser()?.id, false);
      const result = await repo.save(entity);
      return Array.isArray(result) ? result[0] : result;
    } catch (error) {
      console.error('Error creating acreditacion pos:', error);
      throw error;
    }
  });

  // Procesa acreditaciones pendientes vencidas (manual / lazy on access)
  ipcMain.handle('procesar-acreditaciones-auto', async () => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'BANCOS_GESTIONAR');
      return await procesarAcreditacionesPendientes(dataSource);
    } catch (error) {
      console.error('Error procesando acreditaciones auto:', error);
      throw error;
    }
  });

  // Verificar manualmente: usuario ingresa montoAcreditado real.
  // Si difiere del esperado → CON_DIFERENCIA y se ajusta saldo bancario.
  // Si coincide → VERIFICADO y se suma saldo (si aun no estaba acreditado).
  ipcMain.handle('verificar-acreditacion-pos', async (_event, id: number, montoAcreditado: number) => {
    await ensurePermission(dataSource, getCurrentUser, 'BANCOS_GESTIONAR');
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const repo = queryRunner.manager.getRepository(AcreditacionPos);
      const cbRepo = queryRunner.manager.getRepository(CuentaBancaria);

      const acred = await repo.findOne({
        where: { id },
        relations: ['cuentaBancaria'],
      });
      if (!acred) throw new Error(`AcreditacionPos ${id} no encontrada`);
      // Evitar doble acreditación: si ya fue verificada, no se puede re-verificar
      // (volvería a sumar el monto al saldo bancario).
      if (
        acred.estado === AcreditacionPosEstado.VERIFICADO ||
        acred.estado === AcreditacionPosEstado.CON_DIFERENCIA
      ) {
        throw new Error(`La acreditación POS #${acred.id} ya fue verificada.`);
      }

      const cb = await cbRepo.findOne({ where: { id: acred.cuentaBancaria.id } });
      if (!cb) throw new Error('Cuenta bancaria no encontrada');

      const montoEsperado = Number(acred.montoEsperado);
      const montoReal = Number(montoAcreditado);
      const diferencia = +(montoReal - montoEsperado).toFixed(2);

      // Estado previo
      const yaAcreditadoAuto = acred.estado === AcreditacionPosEstado.ACREDITADO_AUTO;

      if (yaAcreditadoAuto) {
        // Ya se sumo montoEsperado al saldo. Ajustar por la diferencia (puede ser + o -)
        if (diferencia !== 0) {
          cb.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cb.id, diferencia);
          await registrarMovimientoBancario(queryRunner.manager, dataSource, {
            cuentaBancariaId: cb.id,
            tipo: diferencia > 0 ? MovimientoBancarioTipo.AJUSTE_POSITIVO : MovimientoBancarioTipo.AJUSTE_NEGATIVO,
            monto: Math.abs(diferencia),
            observacion: `AJUSTE VERIFICACION POS #${acred.id}`,
            responsable: getCurrentUser(),
          });
        }
      } else {
        // Aun no acreditada: sumar el monto real al saldo
        cb.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cb.id, montoReal);
        await registrarMovimientoBancario(queryRunner.manager, dataSource, {
          cuentaBancariaId: cb.id,
          tipo: MovimientoBancarioTipo.ACREDITACION_POS,
          monto: montoReal,
          observacion: `ACREDITACION POS VERIFICADA #${acred.id}`,
          responsable: getCurrentUser(),
        });
      }

      acred.montoAcreditado = montoReal;
      acred.diferencia = diferencia;
      acred.estado = diferencia === 0
        ? AcreditacionPosEstado.VERIFICADO
        : AcreditacionPosEstado.CON_DIFERENCIA;
      acred.fechaAcreditacionReal = acred.fechaAcreditacionReal || new Date();
      acred.fechaVerificacion = new Date();
      const currentUser = getCurrentUser();
      if (currentUser) {
        acred.verificadoPor = currentUser;
      }
      await setEntityUserTracking(dataSource, acred, currentUser?.id, true);
      await queryRunner.manager.save(AcreditacionPos, acred);

      await queryRunner.commitTransaction();
      return acred;
    } catch (error) {
      await queryRunner.rollbackTransaction();
      console.error(`Error verificando acreditacion ${id}:`, error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  });

  // Acreditar transferencia bancaria: suma instantanea al saldo de la cuenta.
  // Usado en el flujo de cobro cuando la formaPago es transferencia/PIX.
  // No tiene comision, no genera AcreditacionPos.
  ipcMain.handle('acreditar-transferencia-bancaria', async (_event, payload: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, ['VENTAS_COBRAR', 'BANCOS_GESTIONAR']);
      const cuentaBancariaId = payload.cuentaBancariaId;
      const monto = Number(payload.monto);
      if (!cuentaBancariaId || monto <= 0) {
        throw new Error('Datos invalidos');
      }
      const repo = dataSource.getRepository(CuentaBancaria);
      const cb = await repo.findOne({ where: { id: cuentaBancariaId }, relations: ['moneda'] });
      if (!cb) throw new Error(`CuentaBancaria ${cuentaBancariaId} no encontrada`);
      // El monto viene en la moneda de la LÍNEA de cobro, y el saldo de la
      // cuenta está en la suya: sumarlos sin comparar acreditaba 40 dólares
      // como 40 guaraníes (y 150.000 guaraníes como R$ 150.000). Pasa de
      // verdad, porque los atajos de moneda del diálogo de cobro cambian la
      // línea sin tocar la cuenta elegida.
      //
      // Se rechaza sólo cuando las DOS monedas se conocen y difieren: la
      // columna `moneda_id` de la cuenta es nullable, y bloquear ahí dejaría
      // sin acreditar a cualquier instalación que no la haya cargado.
      const monedaCuentaId = (cb.moneda as any)?.id ?? null;
      const monedaPagoId = payload.monedaId != null ? Number(payload.monedaId) : null;
      if (monedaCuentaId != null && monedaPagoId != null && monedaCuentaId !== monedaPagoId) {
        throw new Error('MONEDA_NO_COINCIDE_CON_CUENTA');
      }
      // Saldo y movimiento en la misma transacción (#350): si falla el
      // movimiento, el saldo no queda sumado sin su respaldo. Sin `save(cb)`
      // después: el UPDATE atómico ya guardó el saldo y un save releería la fila
      // y podría pisar un ajuste concurrente con este valor (#190).
      await dataSource.transaction(async (manager) => {
        cb.saldo = await ajustarSaldoCuentaBancaria(manager, cb.id, monto);
        await registrarMovimientoBancario(manager, dataSource, {
          cuentaBancariaId,
          tipo: MovimientoBancarioTipo.ENTRADA_MANUAL,
          monto,
          observacion: 'TRANSFERENCIA/PIX RECIBIDA',
          numeroComprobante: payload.numeroComprobante,
          responsable: getCurrentUser(),
        });
      });
      return { success: true, saldoActual: Number(cb.saldo) };
    } catch (error) {
      console.error('Error acreditando transferencia bancaria:', error);
      throw error;
    }
  });

  // ===================== MOVIMIENTOS BANCARIOS (HISTORICO + AJUSTES MANUALES) =====================

  // Devuelve el historial completo de movimientos de una cuenta bancaria,
  // unificando MovimientosBancarios manuales + Cheques + AcreditacionesPos + OperacionesFinancieras + EntradasVarias
  ipcMain.handle('get-movimientos-cuenta-bancaria', async (_event, cuentaBancariaId: number, filtros?: any) => {
    try {
      // Junta las 8 fuentes para esta cuenta (sin exclusiones, comportamiento original)
      const items = await getMovimientosBancariosUnificados(dataSource, [cuentaBancariaId], {
        fechaDesde: filtros?.fechaDesde,
        fechaHasta: filtros?.fechaHasta,
      });

      // Filtros locales: fechas (sobre items unificados)
      let filtered: any[] = items;
      if (filtros?.fechaDesde) {
        const desde = new Date(filtros.fechaDesde);
        filtered = filtered.filter(i => new Date(i.fecha) >= desde);
      }
      if (filtros?.fechaHasta) {
        const hasta = new Date(filtros.fechaHasta);
        filtered = filtered.filter(i => new Date(i.fecha) <= hasta);
      }
      if (filtros?.tipo) {
        filtered = filtered.filter(i => i.tipo === filtros.tipo);
      }
      if (filtros?.esIngreso !== undefined && filtros?.esIngreso !== null) {
        filtered = filtered.filter(i => i.esIngreso === filtros.esIngreso);
      }

      // Ordenar por fecha desc
      filtered.sort((a, b) => new Date(b.fecha).getTime() - new Date(a.fecha).getTime());

      // Paginacion
      const total = filtered.length;
      if (filtros?.pageSize != null) {
        const pageSize = Number(filtros.pageSize) || 15;
        const page = Math.max(0, Number(filtros.page) || 0);
        return { items: filtered.slice(page * pageSize, (page + 1) * pageSize), total };
      }

      return { items: filtered, total };
    } catch (error) {
      console.error(`Error getting movimientos cuenta bancaria ${cuentaBancariaId}:`, error);
      throw error;
    }
  });

  // Crear movimiento manual de cuenta bancaria (entrada/salida con motivo)
  ipcMain.handle('create-movimiento-bancario', async (_event, data: any) => {
    await ensurePermission(dataSource, getCurrentUser, 'BANCOS_GESTIONAR');
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const cbRepo = queryRunner.manager.getRepository(CuentaBancaria);
      const mbRepo = queryRunner.manager.getRepository(MovimientoBancario);

      const cuentaBancariaId = data.cuentaBancariaId;
      const tipo = data.tipoMovimiento as MovimientoBancarioTipo;
      const monto = Number(data.monto);
      if (!cuentaBancariaId || monto <= 0) throw new Error('Datos invalidos');
      // #350.1: un ajuste de saldo siempre lleva motivo.
      const esAjuste = tipo === MovimientoBancarioTipo.AJUSTE_POSITIVO || tipo === MovimientoBancarioTipo.AJUSTE_NEGATIVO;
      if (esAjuste && !String(data.observacion ?? '').trim()) throw new Error('El ajuste de saldo requiere un motivo');

      const cb = await cbRepo.findOne({ where: { id: cuentaBancariaId } });
      if (!cb) throw new Error(`CuentaBancaria ${cuentaBancariaId} no encontrada`);

      const esIngreso = tipo === MovimientoBancarioTipo.ENTRADA_MANUAL || tipo === MovimientoBancarioTipo.AJUSTE_POSITIVO;
      cb.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cb.id, (esIngreso ? monto : -monto));

      const currentUser = getCurrentUser();
      const mov = mbRepo.create({
        cuentaBancaria: { id: cuentaBancariaId } as any,
        tipoMovimiento: tipo,
        monto,
        fecha: data.fecha || new Date(),
        observacion: data.observacion?.toUpperCase() || null,
        numeroComprobante: data.numeroComprobante?.toUpperCase() || null,
        responsable: currentUser || undefined,
      });
      await setEntityUserTracking(dataSource, mov, currentUser?.id, false);
      const saved = await queryRunner.manager.save(MovimientoBancario, mov);

      await queryRunner.commitTransaction();
      return saved;
    } catch (error) {
      await queryRunner.rollbackTransaction();
      console.error('Error creating movimiento bancario:', error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  });

  // Obtener pendientes (atajo)
  ipcMain.handle('get-acreditaciones-pendientes', async () => {
    try {
      const repo = dataSource.getRepository(AcreditacionPos);
      return await repo.find({
        where: [
          { estado: AcreditacionPosEstado.PENDIENTE },
          { estado: AcreditacionPosEstado.ACREDITADO_AUTO },
        ],
        relations: ['maquinaPos', 'cuentaBancaria', 'cuentaBancaria.moneda'],
        order: { fechaTransaccion: 'DESC' },
      });
    } catch (error) {
      console.error('Error getting acreditaciones pendientes:', error);
      throw error;
    }
  });

  // ===================== CHEQUERAS =====================

  ipcMain.handle('get-chequeras', async () => {
    try {
      const repo = dataSource.getRepository(Chequera);
      return await repo.find({
        relations: ['cuentaBancaria', 'cuentaBancaria.moneda'],
        order: { nombre: 'ASC' },
      });
    } catch (error) {
      console.error('Error getting chequeras:', error);
      throw error;
    }
  });

  ipcMain.handle('get-chequera', async (_event, id: number) => {
    try {
      const repo = dataSource.getRepository(Chequera);
      return await repo.findOne({
        where: { id },
        relations: ['cuentaBancaria', 'cuentaBancaria.moneda'],
      });
    } catch (error) {
      console.error(`Error getting chequera ${id}:`, error);
      throw error;
    }
  });

  ipcMain.handle('create-chequera', async (_event, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'BANCOS_GESTIONAR');
      const repo = dataSource.getRepository(Chequera);
      const entity = repo.create({
        ...data,
        nombre: data.nombre?.toUpperCase(),
        numeroInicial: data.numeroInicial?.toUpperCase(),
        numeroFinal: data.numeroFinal?.toUpperCase(),
        siguienteNumero: data.siguienteNumero?.toUpperCase() || data.numeroInicial?.toUpperCase(),
        observacion: data.observacion?.toUpperCase() || null,
        cuentaBancaria: data.cuentaBancariaId ? { id: data.cuentaBancariaId } : data.cuentaBancaria,
      });
      await setEntityUserTracking(dataSource, entity, getCurrentUser()?.id, false);
      return await repo.save(entity);
    } catch (error) {
      console.error('Error creating chequera:', error);
      throw error;
    }
  });

  ipcMain.handle('update-chequera', async (_event, id: number, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'BANCOS_GESTIONAR');
      const repo = dataSource.getRepository(Chequera);
      const entity = await repo.findOneBy({ id });
      if (!entity) throw new Error(`Chequera ${id} no encontrada`);
      const merge: any = { ...data };
      if (data.nombre) merge.nombre = data.nombre.toUpperCase();
      if (data.numeroInicial) merge.numeroInicial = data.numeroInicial.toUpperCase();
      if (data.numeroFinal) merge.numeroFinal = data.numeroFinal.toUpperCase();
      if (data.siguienteNumero) merge.siguienteNumero = data.siguienteNumero.toUpperCase();
      if (data.observacion) merge.observacion = data.observacion.toUpperCase();
      repo.merge(entity, merge);
      await setEntityUserTracking(dataSource, entity, getCurrentUser()?.id, true);
      return await repo.save(entity);
    } catch (error) {
      console.error(`Error updating chequera ${id}:`, error);
      throw error;
    }
  });

  ipcMain.handle('delete-chequera', async (_event, id: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'BANCOS_GESTIONAR');
      const repo = dataSource.getRepository(Chequera);
      const entity = await repo.findOneBy({ id });
      if (!entity) throw new Error(`Chequera ${id} no encontrada`);
      entity.estado = ChequeraEstado.ANULADA;
      await setEntityUserTracking(dataSource, entity, getCurrentUser()?.id, true);
      return await repo.save(entity);
    } catch (error) {
      console.error(`Error deleting chequera ${id}:`, error);
      throw error;
    }
  });

  // ===================== CHEQUES =====================

  ipcMain.handle('get-cheques', async (_event, filtros?: any) => {
    try {
      const repo = dataSource.getRepository(Cheque);
      const qb = repo.createQueryBuilder('ch')
        .leftJoinAndSelect('ch.chequera', 'chequera')
        .leftJoinAndSelect('ch.cuentaBancaria', 'cuentaBancaria')
        .leftJoinAndSelect('ch.moneda', 'moneda')
        .leftJoinAndSelect('ch.cajaMayor', 'cajaMayor')
        .leftJoinAndSelect('ch.formaPago', 'formaPago')
        .leftJoinAndSelect('ch.proveedor', 'proveedor')
        .leftJoinAndSelect('proveedor.persona', 'proveedorPersona')
        .leftJoinAndSelect('ch.createdBy', 'createdBy')
        .leftJoinAndSelect('createdBy.persona', 'createdByPersona')
        .orderBy('ch.fechaEmision', 'DESC');

      if (filtros?.estado) qb.andWhere('ch.estado = :estado', { estado: filtros.estado });
      if (filtros?.chequeraId) qb.andWhere('ch.chequera_id = :chId', { chId: filtros.chequeraId });
      if (filtros?.cuentaBancariaId) qb.andWhere('ch.cuenta_bancaria_id = :cbId', { cbId: filtros.cuentaBancariaId });
      if (filtros?.fechaDesde) qb.andWhere('ch.fechaEmision >= :fd', { fd: filtros.fechaDesde });
      if (filtros?.fechaHasta) qb.andWhere('ch.fechaEmision <= :fh', { fh: filtros.fechaHasta });

      if (filtros?.pageSize != null) {
        const pageSize = Number(filtros.pageSize) || 15;
        const page = Math.max(0, Number(filtros.page) || 0);
        qb.skip(page * pageSize).take(pageSize);
        const [items, total] = await qb.getManyAndCount();
        return { items, total };
      }

      return await qb.getMany();
    } catch (error) {
      console.error('Error getting cheques:', error);
      throw error;
    }
  });

  ipcMain.handle('get-cheque', async (_event, id: number) => {
    try {
      const repo = dataSource.getRepository(Cheque);
      return await repo.findOne({
        where: { id },
        relations: ['chequera', 'cuentaBancaria', 'cuentaBancaria.moneda', 'moneda', 'cajaMayor', 'formaPago', 'createdBy', 'createdBy.persona'],
      });
    } catch (error) {
      console.error(`Error getting cheque ${id}:`, error);
      throw error;
    }
  });

  // Emitir cheque transaccional:
  // - Diferido: suma a saldoReservado de la cuenta. NO genera EGRESO_CHEQUE en caja mayor todavia.
  // - No diferido (a la vista): descuenta saldo cuenta bancaria + genera EGRESO_CHEQUE en caja mayor.
  // - Avanza el siguienteNumero de la chequera.
  ipcMain.handle('emitir-cheque', async (_event, data: any) => {
    await ensurePermission(dataSource, getCurrentUser, 'BANCOS_GESTIONAR');
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const chequeraRepo = queryRunner.manager.getRepository(Chequera);
      const cbRepo = queryRunner.manager.getRepository(CuentaBancaria);
      const chequeraId = data.chequeraId || data.chequera?.id;
      const chequera = await chequeraRepo.findOne({
        where: { id: chequeraId },
        relations: ['cuentaBancaria'],
      });
      if (!chequera) throw new Error(`Chequera ${chequeraId} no encontrada`);
      if (chequera.estado !== ChequeraEstado.ACTIVA) throw new Error('La chequera no esta activa');

      const cuentaBancariaId = chequera.cuentaBancaria.id;
      const cb = await cbRepo.findOne({ where: { id: cuentaBancariaId } });
      if (!cb) throw new Error(`CuentaBancaria ${cuentaBancariaId} no encontrada`);

      const monto = Number(data.monto);
      const esDiferido = !!data.esDiferido;

      const cheque = queryRunner.manager.create(Cheque, {
        chequera: { id: chequeraId },
        cuentaBancaria: { id: cuentaBancariaId },
        numeroCheque: (data.numeroCheque || chequera.siguienteNumero).toUpperCase(),
        monto,
        moneda: { id: data.monedaId },
        beneficiario: data.beneficiario?.toUpperCase() || null,
        proveedor: data.proveedorId ? { id: data.proveedorId } : null,
        fechaEmision: data.fechaEmision || new Date(),
        fechaPago: data.fechaPago || null,
        estado: esDiferido ? ChequeEstado.DIFERIDO : ChequeEstado.EMITIDO,
        esDiferido,
        cajaMayor: data.cajaMayorId ? { id: data.cajaMayorId } : null,
        formaPago: data.formaPagoId ? { id: data.formaPagoId } : null,
        observacion: data.observacion?.toUpperCase() || null,
      });
      await setEntityUserTracking(dataSource, cheque, getCurrentUser()?.id, false);
      const saved = await queryRunner.manager.save(Cheque, cheque);

      // Avanzar siguienteNumero (comparacion numerica para detectar AGOTADA)
      chequera.siguienteNumero = siguienteNumeroCheque(chequera.siguienteNumero);
      if (numeroChequeAsInt(chequera.siguienteNumero) > numeroChequeAsInt(chequera.numeroFinal)) {
        chequera.estado = ChequeraEstado.AGOTADA;
      }
      await queryRunner.manager.save(Chequera, chequera);

      if (esDiferido) {
        cb.saldoReservado = await ajustarSaldoReservadoCuentaBancaria(queryRunner.manager, cb.id, monto);
      } else {
        cb.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cb.id, -monto);
        await registrarMovimientoBancario(queryRunner.manager, dataSource, {
          cuentaBancariaId: cb.id,
          tipo: MovimientoBancarioTipo.SALIDA_MANUAL,
          monto,
          observacion: `CHEQUE #${saved.numeroCheque} - ${data.beneficiario || ''}`,
          numeroComprobante: saved.numeroCheque,
          responsable: getCurrentUser(),
        });

        if (data.cajaMayorId && data.monedaId && data.formaPagoId) {
          const currentUser = getCurrentUser();
          const movimiento = queryRunner.manager.create(CajaMayorMovimiento, {
            cajaMayor: { id: data.cajaMayorId },
            tipoMovimiento: TipoMovimiento.EGRESO_CHEQUE,
            moneda: { id: data.monedaId },
            formaPago: { id: data.formaPagoId },
            monto,
            fecha: data.fechaEmision || new Date(),
            observacion: `CHEQUE #${saved.numeroCheque} - ${data.beneficiario || ''}`.toUpperCase(),
            chequeId: saved.id,
          });
          if (currentUser) movimiento.responsable = currentUser;
          await setEntityUserTracking(dataSource, movimiento, currentUser?.id, false);
          await queryRunner.manager.save(CajaMayorMovimiento, movimiento);
          await actualizarSaldoCajaMayor(queryRunner, data.cajaMayorId, data.monedaId, data.formaPagoId, monto, TipoMovimiento.EGRESO_CHEQUE);
        }

        saved.estado = ChequeEstado.COBRADO;
        saved.fechaCobro = new Date();
        await queryRunner.manager.save(Cheque, saved);
      }

      await queryRunner.commitTransaction();
      return saved;
    } catch (error) {
      await queryRunner.rollbackTransaction();
      console.error('Error emitiendo cheque:', error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  });

  // Cobrar cheque diferido: descuenta saldo real de cuenta + libera saldoReservado
  ipcMain.handle('cobrar-cheque', async (_event, id: number, data?: any) => {
    await ensurePermission(dataSource, getCurrentUser, 'BANCOS_GESTIONAR');
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const chequeRepo = queryRunner.manager.getRepository(Cheque);
      const cbRepo = queryRunner.manager.getRepository(CuentaBancaria);

      const cheque = await chequeRepo.findOne({
        where: { id },
        relations: ['cuentaBancaria', 'moneda', 'cajaMayor', 'formaPago'],
      });
      if (!cheque) throw new Error(`Cheque ${id} no encontrado`);
      if (cheque.estado === ChequeEstado.COBRADO) throw new Error('El cheque ya fue cobrado');
      if (cheque.estado === ChequeEstado.ANULADO) throw new Error('El cheque esta anulado');

      const cb = await cbRepo.findOne({ where: { id: cheque.cuentaBancaria.id } });
      if (!cb) throw new Error('Cuenta bancaria no encontrada');

      const monto = Number(cheque.monto);

      if (cheque.esDiferido) {
        cb.saldoReservado = await ajustarSaldoReservadoCuentaBancaria(queryRunner.manager, cb.id, -monto, { minCero: true });
      }
      cb.saldo = await ajustarSaldoCuentaBancaria(queryRunner.manager, cb.id, -monto);
      await registrarMovimientoBancario(queryRunner.manager, dataSource, {
        cuentaBancariaId: cb.id,
        tipo: MovimientoBancarioTipo.SALIDA_MANUAL,
        monto,
        observacion: `COBRO CHEQUE #${cheque.numeroCheque}`,
        numeroComprobante: cheque.numeroCheque,
        responsable: getCurrentUser(),
      });

      if (cheque.cajaMayor && cheque.moneda && cheque.formaPago) {
        const currentUser = getCurrentUser();
        const movimiento = queryRunner.manager.create(CajaMayorMovimiento, {
          cajaMayor: { id: cheque.cajaMayor.id },
          tipoMovimiento: TipoMovimiento.EGRESO_CHEQUE,
          moneda: { id: cheque.moneda.id },
          formaPago: { id: cheque.formaPago.id },
          monto,
          fecha: new Date(),
          observacion: `COBRO CHEQUE #${cheque.numeroCheque}`.toUpperCase(),
          chequeId: cheque.id,
        });
        if (currentUser) movimiento.responsable = currentUser;
        await setEntityUserTracking(dataSource, movimiento, currentUser?.id, false);
        await queryRunner.manager.save(CajaMayorMovimiento, movimiento);
        await actualizarSaldoCajaMayor(queryRunner, cheque.cajaMayor.id, cheque.moneda.id, cheque.formaPago.id, monto, TipoMovimiento.EGRESO_CHEQUE);
      }

      cheque.estado = ChequeEstado.COBRADO;
      cheque.fechaCobro = data?.fechaCobro || new Date();
      await setEntityUserTracking(dataSource, cheque, getCurrentUser()?.id, true);
      await queryRunner.manager.save(Cheque, cheque);

      await queryRunner.commitTransaction();
      return cheque;
    } catch (error) {
      await queryRunner.rollbackTransaction();
      console.error(`Error cobrando cheque ${id}:`, error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  });

  // Anular cheque: libera saldo reservado si era diferido. Si ya estaba cobrado, no se permite.
  ipcMain.handle('anular-cheque', async (_event, id: number, motivo: string) => {
    await ensurePermission(dataSource, getCurrentUser, 'BANCOS_GESTIONAR');
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const chequeRepo = queryRunner.manager.getRepository(Cheque);
      const cbRepo = queryRunner.manager.getRepository(CuentaBancaria);

      const cheque = await chequeRepo.findOne({
        where: { id },
        relations: ['cuentaBancaria'],
      });
      if (!cheque) throw new Error(`Cheque ${id} no encontrado`);
      if (cheque.estado === ChequeEstado.COBRADO) throw new Error('No se puede anular un cheque cobrado');
      if (cheque.estado === ChequeEstado.ANULADO) throw new Error('El cheque ya esta anulado');

      if (cheque.esDiferido) {
        const cb = await cbRepo.findOne({ where: { id: cheque.cuentaBancaria.id } });
        if (cb) {
          cb.saldoReservado = await ajustarSaldoReservadoCuentaBancaria(queryRunner.manager, cb.id, -(Number(cheque.monto)), { minCero: true });
        }
      }

      cheque.estado = ChequeEstado.ANULADO;
      cheque.motivoAnulacion = motivo?.toUpperCase() || null;
      await setEntityUserTracking(dataSource, cheque, getCurrentUser()?.id, true);
      await queryRunner.manager.save(Cheque, cheque);

      await queryRunner.commitTransaction();
      return { success: true };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      console.error(`Error anulando cheque ${id}:`, error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  });
}
