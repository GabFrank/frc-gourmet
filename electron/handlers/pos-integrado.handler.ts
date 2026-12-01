/**
 * POS integrado: canales del cobro con POS por la red (ver services/pos-integrado/).
 *
 * Todos devuelven `{ ok: true, ... }` o `{ ok: false, codigo, mensaje }`: los errores de negocio
 * no se tiran, así el renderer los muestra igual en standalone y por /api/rpc.
 * `/api/rpc` es default-allow: cada canal pide su permiso como primera sentencia.
 */
import { ipcMain } from 'electron';
import { Between, DataSource, In, IsNull, LessThanOrEqual, MoreThanOrEqual } from 'typeorm';
import type { Usuario } from '../../src/app/database/entities/personas/usuario.entity';
import { MaquinaPos } from '../../src/app/database/entities/financiero/maquina-pos.entity';
import { PosIntentoCobro, PosIntentoEstado } from '../../src/app/database/entities/financiero/pos-integrado/pos-intento-cobro.entity';
import { PosIntentoCobroLog } from '../../src/app/database/entities/financiero/pos-integrado/pos-intento-cobro-log.entity';
import { ensurePermission } from '../utils/auth.utils';
import { resolveRequestDeviceId } from '../utils/current-device.utils';
import { assertTerminalPuedeOperar } from '../utils/terminal-caja.utils';
import { assertCajaAbiertaSiVino, cajaDeVenta } from '../utils/caja-abierta.utils';
import { listarDrivers } from '../services/pos-integrado/drivers';
import { normalizarMaquinaPosInput } from '../services/pos-integrado/maquina-pos-input';
import {
  anularCobro, cancelarCobro, consultarCobro, crearLineaDeIntento, descartarCobro, registrarConComprobante, ComprobanteInput, ErrorCobroPos,
  iniciarCobro, intentoPorToken, pendientesDe, probarConexion, repararVinculo, vistaPublica,
} from '../services/pos-integrado/cobro-pos.service';

type GetUser = () => Usuario | null;

const fallo = (e: any) => {
  if (e instanceof ErrorCobroPos) return { ok: false, codigo: e.codigo, mensaje: e.message };
  const codigo = e?.code === 'FORBIDDEN' || e?.code === 'UNAUTHORIZED' ? e.code : (e?.codigo ?? 'POS_ERROR');
  const mensaje = String(e?.message ?? e ?? 'Error').replace(/^[A-Z_]+:\s*/, '');
  return { ok: false, codigo, mensaje };
};

export function registerPosIntegradoHandlers(dataSource: DataSource, getCurrentUser: GetUser): void {
  const uid = () => getCurrentUser()?.id ?? null;

  ipcMain.handle('pos-drivers-list', async () => {
    try {
      await ensurePermission(dataSource, getCurrentUser, ['VENTAS_COBRAR', 'BANCOS_VER']);
      return { ok: true, drivers: listarDrivers() };
    } catch (e) { return fallo(e); }
  });

  ipcMain.handle('get-maquina-pos-por-codigo', async (_e, codigo: string) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, ['VENTAS_COBRAR', 'BANCOS_VER']);
      const c = String(codigo ?? '').trim().toUpperCase().replace(/\s+/g, '');
      if (!c) return { ok: false, codigo: 'POS_CODIGO_VACIO', mensaje: 'Código vacío' };
      const m = await dataSource.getRepository(MaquinaPos).findOne({ where: { codigoBarra: c, activo: true }, relations: ['cuentaBancaria', 'cuentaBancaria.moneda'] });
      if (!m) return { ok: false, codigo: 'POS_NO_ENCONTRADO', mensaje: `Ninguna máquina POS activa tiene el código ${c}` };
      // Lo que la caja necesita: sin la red del POS ni los datos del comercio.
      return { ok: true, maquina: { id: m.id, nombre: m.nombre, integracion: m.integracion ?? null, permitirManualSiFalla: m.permitirManualSiFalla, cuentaBancaria: m.cuentaBancaria } };
    } catch (e) { return fallo(e); }
  });

  /**
   * Eco. Con `maquinaPosId`: la máquina guardada (cobrar o gestionar). Con `borrador`: los datos
   * del ABM sin guardar — sólo BANCOS_GESTIONAR y con la misma validación de host.
   */
  ipcMain.handle('pos-probar-conexion', async (_e, args: { maquinaPosId?: number; borrador?: any }) => {
    try {
      let m: MaquinaPos | null;
      if (args?.borrador) {
        await ensurePermission(dataSource, getCurrentUser, 'BANCOS_GESTIONAR');
        const base = args.maquinaPosId ? await dataSource.getRepository(MaquinaPos).findOne({ where: { id: Number(args.maquinaPosId) } }) : null;
        const datos = await normalizarMaquinaPosInput(dataSource, { nombre: base?.nombre ?? 'PRUEBA', ...args.borrador }, base);
        m = Object.assign(new MaquinaPos(), base ?? {}, datos);
      } else {
        await ensurePermission(dataSource, getCurrentUser, ['VENTAS_COBRAR', 'BANCOS_GESTIONAR']);
        m = await dataSource.getRepository(MaquinaPos).findOne({ where: { id: Number(args?.maquinaPosId) } });
        if (!m) return { ok: false, codigo: 'POS_NO_ENCONTRADO', mensaje: 'Máquina POS inexistente' };
      }
      const r = await probarConexion(dataSource, m, !args?.borrador);
      const conectado = r.tipo === 'APROBADO';
      // Para un borrador sólo sí/no: el texto de un host cualquiera no se devuelve (no es un escáner de la LAN).
      const mensaje = args?.borrador && !conectado ? 'El POS no respondió en esa dirección y puerto' : r.mensaje;
      return { ok: true, conectado, estado: r.tipo, mensaje, ms: r.intercambios[0]?.ms ?? null };
    } catch (e) { return fallo(e); }
  });

  ipcMain.handle('pos-cobro-iniciar', async (event, input: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'VENTAS_COBRAR');
      const ventaId = Number(input?.ventaId) || null;
      // La caja sale de la venta, no del payload (mismo criterio que createPago).
      const cajaId = ventaId ? await cajaDeVenta(dataSource, ventaId) : (Number(input?.cajaId) || null);
      if (cajaId) {
        await assertTerminalPuedeOperar(dataSource, event, cajaId, 'PAGO');
        await assertCajaAbiertaSiVino(dataSource, cajaId, { contexto: 'pos-cobro-iniciar' });
      }
      const r = await iniciarCobro(dataSource, {
        maquinaPosId: Number(input?.maquinaPosId), operacion: String(input?.operacion ?? ''), monto: Number(input?.monto),
        parametros: input?.parametros ?? {}, ventaId, cajaId, pagoId: Number(input?.pagoId) || null,
        medioElegido: input?.medioElegido ?? null,
        montoOrigen: input?.montoOrigen != null ? Number(input.montoOrigen) : null,
        monedaOrigenId: Number(input?.monedaOrigenId) || null,
        cotizacion: input?.cotizacion != null ? Number(input.cotizacion) : null,
        usuarioId: uid(), dispositivoId: resolveRequestDeviceId(event),
      });
      return { ok: true, ...r };
    } catch (e) { return fallo(e); }
  });

  ipcMain.handle('pos-cobro-estado', async (_e, token: string) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'VENTAS_COBRAR');
      return { ok: true, intento: vistaPublica(await intentoPorToken(dataSource, token)) };
    } catch (e) { return fallo(e); }
  });

  ipcMain.handle('pos-cobro-cancelar', async (_e, token: string) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'VENTAS_COBRAR');
      return { ok: true, intento: vistaPublica(await cancelarCobro(dataSource, token)) };
    } catch (e) { return fallo(e); }
  });

  /** `confirmar` (supervisor): adjuntar un cobro que la consulta encontró sin certeza (p. ej. por monto). */
  ipcMain.handle('pos-cobro-consultar', async (_e, token: string, opts?: { confirmar?: boolean }) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, opts?.confirmar ? 'POS_RESOLVER_COBROS' : 'VENTAS_COBRAR');
      const r = await consultarCobro(dataSource, token, !!opts?.confirmar);
      return { ok: true, intento: vistaPublica(r.intento), candidato: r.candidato };
    } catch (e) { return fallo(e); }
  });

  ipcMain.handle('pos-cobro-descartar', async (_e, args: { token: string; observacion: string; forzar?: boolean; verificadoEnPos?: boolean }) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'POS_RESOLVER_COBROS');
      return { ok: true, intento: vistaPublica(await descartarCobro(dataSource, args?.token, uid(), args?.observacion, !!args?.forzar, !!args?.verificadoEnPos)) };
    } catch (e) { return fallo(e); }
  });

  /** El POS cobró pero no lo confirmó: un supervisor lo registra con los datos del ticket impreso. */
  ipcMain.handle('pos-cobro-registrar-comprobante', async (_e, args: { token: string } & ComprobanteInput) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'POS_RESOLVER_COBROS');
      const { token, ...datos } = args ?? ({} as any);
      return { ok: true, intento: vistaPublica(await registrarConComprobante(dataSource, token, uid(), datos)) };
    } catch (e) { return fallo(e); }
  });

  /** Pendientes de una venta (cobro en curso / sin respuesta / aprobado sin línea). */
  ipcMain.handle('pos-cobros-pendientes-venta', async (_e, ventaId: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'VENTAS_COBRAR');
      return { ok: true, intentos: (await pendientesDe(dataSource, { ventaId: Number(ventaId) })).map(vistaPublica) };
    } catch (e) { return fallo(e); }
  });

  ipcMain.handle('pos-cobros-pendientes-caja', async (_e, cajaId: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'VENTAS_COBRAR');
      // Para el aviso del cierre alcanza con el estado: sin tokens (no se reclaman cobros de otra caja por acá).
      const xs = (await pendientesDe(dataSource, { cajaId: Number(cajaId) })).map(vistaPublica)
        .map(({ token: _t, ...resto }) => resto);
      return { ok: true, intentos: xs };
    } catch (e) { return fallo(e); }
  });

  /** Huérfano → línea de pago en una venta (otra venta sólo con POS_RESOLVER_COBROS). */
  ipcMain.handle('pos-cobro-vincular', async (event, args: { token: string; pagoId: number; formaPagoId: number; otraVenta?: boolean }) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, args?.otraVenta ? 'POS_RESOLVER_COBROS' : 'VENTAS_COBRAR');
      const i = await intentoPorToken(dataSource, args?.token);
      const { cajaDePago } = await import('../utils/caja-abierta.utils');
      const cajaId = await cajaDePago(dataSource, Number(args?.pagoId));
      if (cajaId) {
        await assertTerminalPuedeOperar(dataSource, event, cajaId, 'PAGO');
        await assertCajaAbiertaSiVino(dataSource, cajaId, { contexto: 'pos-cobro-vincular' });
      }
      const linea = await crearLineaDeIntento(dataSource, {
        posIntentoId: i.id, pagoId: Number(args?.pagoId), formaPagoId: Number(args?.formaPagoId),
        permitirOtraVenta: !!args?.otraVenta, usuarioId: uid(),
      });
      return { ok: true, linea };
    } catch (e) { return fallo(e); }
  });

  ipcMain.handle('pos-cobro-anular', async (_e, args: { token: string; observacion: string; manual?: boolean }) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'POS_ANULAR_COBROS');
      return { ok: true, intento: vistaPublica(await anularCobro(dataSource, args?.token, uid(), args?.observacion, !!args?.manual)) };
    } catch (e) { return fallo(e); }
  });

  ipcMain.handle('pos-cobros-list', async (_e, filtros: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'BANCOS_VER');
      const f = filtros ?? {};
      const where: any = {};
      if (f.maquinaPosId) where.maquinaPosId = Number(f.maquinaPosId);
      if (f.estado) where.estado = In([].concat(f.estado));
      if (f.desde && f.hasta) where.createdAt = Between(new Date(f.desde), new Date(f.hasta));
      else if (f.desde) where.createdAt = MoreThanOrEqual(new Date(f.desde));
      else if (f.hasta) where.createdAt = LessThanOrEqual(new Date(f.hasta));
      if (f.soloRevisar) where.revisar = true;
      const condiciones = f.soloHuerfanos
        ? [{ ...where, estado: PosIntentoEstado.APROBADO, pagoDetalleId: IsNull() }, { ...where, estado: PosIntentoEstado.APROBADO, pagoDetalleId: 0 },
          { ...where, estado: PosIntentoEstado.SIN_RESPUESTA }]
        : where;
      const pagina = Math.max(0, Number(f.pagina) || 0);
      const tam = Math.min(200, Math.max(10, Number(f.tamano) || 50));
      const [filas, total] = await dataSource.getRepository(PosIntentoCobro).findAndCount({
        where: condiciones, order: { id: 'DESC' }, skip: pagina * tam, take: tam,
      });
      const maquinas = await dataSource.getRepository(MaquinaPos).find({ where: { id: In([...new Set(filas.map((x) => x.maquinaPosId))]) } });
      const nombre = new Map(maquinas.map((m) => [m.id, m.nombre]));
      return { ok: true, total, intentos: filas.map((x) => ({ ...vistaPublica(x), maquinaNombre: nombre.get(x.maquinaPosId) ?? `#${x.maquinaPosId}` })) };
    } catch (e) { return fallo(e); }
  });

  ipcMain.handle('pos-cobro-detalle', async (_e, token: string) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'BANCOS_VER');
      const i = await repararVinculo(dataSource, await intentoPorToken(dataSource, token));
      const log = await dataSource.getRepository(PosIntentoCobroLog).find({ where: { intentoId: i.id }, order: { id: 'ASC' } });
      const m = await dataSource.getRepository(MaquinaPos).findOne({ where: { id: i.maquinaPosId } });
      return {
        ok: true,
        intento: { ...vistaPublica(i), maquinaNombre: m?.nombre ?? null, facturaNro: i.facturaNro, integracion: i.integracion, issuerId: i.issuerId,
          terminalInformada: i.terminalInformada, comercioInformado: i.comercioInformado, usuarioId: i.usuarioId, iniciadoEn: i.iniciadoEn },
        log,
      };
    } catch (e) { return fallo(e); }
  });
}
