/**
 * Cobro con POS integrado: el intento se persiste ANTES de llamar al aparato, se ejecuta en
 * segundo plano y el renderer consulta su estado por token.
 *
 * Reglas que esto sostiene (docs de dominio: financiero-bancos-pos.md § POS integrado):
 *  - Un solo cobro en curso por POS: índice único `lock_maquina_pos_id`.
 *  - Toda transición es compare-and-set con `update()` + `affected` (nada de `save()` ni SQL crudo
 *    para mover estados): el ejecutor, la recuperación y un supervisor pueden pisarse.
 *  - SIN_RESPUESTA retiene el lock y bloquea finalizar la venta: el POS pudo haber cobrado.
 *  - Una línea de pago por cobro aprobado: índice único `pagos_detalles.pos_intento_id`; el
 *    vínculo se reclama primero en el intento (`pago_detalle_id = 0`) y se repara si un corte lo
 *    deja a medias. Sin transacciones en SQLite a propósito (ver `tx.utils.ts`, M5).
 *  - El ejecutor no depende del usuario del request: recibe ids por parámetro.
 */
import { randomUUID } from 'crypto';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import { MaquinaPos } from '../../../src/app/database/entities/financiero/maquina-pos.entity';
import {
  PosIntentoCobro, PosIntentoEstado, POS_ESTADOS_ACTIVOS,
} from '../../../src/app/database/entities/financiero/pos-integrado/pos-intento-cobro.entity';
import { PosIntentoCobroLog } from '../../../src/app/database/entities/financiero/pos-integrado/pos-intento-cobro-log.entity';
import { PagoDetalle, TipoDetalle } from '../../../src/app/database/entities/compras/pago-detalle.entity';
import { Venta } from '../../../src/app/database/entities/ventas/venta.entity';
import { FormasPago } from '../../../src/app/database/entities/compras/forma-pago.entity';
import { normalizarParametros, operacionPos } from '../../../src/app/shared/utils/pos-operaciones.util';
import { driverPorId } from './drivers';
import { ctxDriverReal } from './http';
import { resolverHostPos } from './validar-host';
import { CtxDriver, DestinoPos, DriverPos, IntentoVista, IntercambioPos, ResultadoPos } from './tipos';

// ------------------------------------------------------------------ dependencias inyectables

export interface DepsCobroPos {
  ctx: CtxDriver;
  resolverHost: (host: string) => Promise<{ ip: string } | { error: string }>;
}
let deps: DepsCobroPos = { ctx: ctxDriverReal, resolverHost: (h) => resolverHostPos(h) };
export function setCobroPosDeps(d: Partial<DepsCobroPos>): void { deps = { ...deps, ...d }; }

/** Ejecuciones en curso en este proceso (tests: esperar a que terminen). */
const enCurso = new Map<number, Promise<void>>();
export function esperarEjecucion(intentoId: number): Promise<void> { return enCurso.get(intentoId) ?? Promise.resolve(); }

// ------------------------------------------------------------------ errores

export class ErrorCobroPos extends Error {
  constructor(public codigo: string, mensaje: string) { super(mensaje); this.name = 'ErrorCobroPos'; }
}

/** Violación de un índice único concreto. Postgres nombra el índice; SQLite, la columna. */
export function violaUnico(e: any, indice: string, columnaSqlite: string): boolean {
  const mensaje = String(e?.message ?? e?.driverError?.message ?? '');
  const codigo = String(e?.code ?? e?.driverError?.code ?? '');
  if (codigo === '23505' || /duplicate key/i.test(mensaje)) return mensaje.toLowerCase().includes(indice.toLowerCase());
  if (/SQLITE_CONSTRAINT|UNIQUE constraint failed/i.test(codigo + ' ' + mensaje)) return mensaje.includes(columnaSqlite);
  return false;
}

// ------------------------------------------------------------------ helpers

const ESTADOS_TERMINALES = new Set<string>([
  PosIntentoEstado.APROBADO, PosIntentoEstado.RECHAZADO, PosIntentoEstado.ERROR, PosIntentoEstado.SIN_COBRO,
  PosIntentoEstado.CANCELADO, PosIntentoEstado.DESCARTADO, PosIntentoEstado.ANULADO, PosIntentoEstado.ANULACION_SOLICITADA,
]);
export const esTerminal = (e: string) => ESTADOS_TERMINALES.has(e);

const repoI = (m: DataSource | EntityManager) => m.getRepository(PosIntentoCobro);

/** CAS: mueve el intento sólo si está en uno de `desde`. true si lo movió. */
async function transicion(ds: DataSource | EntityManager, id: number, desde: string[], cambios: Partial<PosIntentoCobro>): Promise<boolean> {
  const r = await repoI(ds).update({ id, estado: In(desde) as any }, cambios as any);
  return (r.affected ?? 0) > 0;
}

function parsearConfig(m: MaquinaPos): Record<string, any> {
  if (!m.configJson) return {};
  try { const o = JSON.parse(m.configJson); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}

async function destinoDe(m: MaquinaPos, driver: DriverPos): Promise<DestinoPos> {
  const r = await deps.resolverHost(m.host || '');
  if ('error' in r) throw new ErrorCobroPos('POS_HOST_INVALIDO', r.error);
  return { host: r.ip, puerto: m.puerto || driver.puertoPorDefecto, config: parsearConfig(m) };
}

function vista(i: PosIntentoCobro): IntentoVista {
  let parametros: Record<string, any> | undefined;
  try { parametros = i.parametrosJson ? JSON.parse(i.parametrosJson) : undefined; } catch { parametros = undefined; }
  return {
    operacion: i.operacion, facturaNro: i.facturaNro, monto: i.monto, parametros,
    bin: i.bin, nsu: i.nsu, cuerpoPaso1: i.cuerpoPaso1, cuerpoPaso2: i.cuerpoPaso2,
    numeroReferencia: i.numeroReferencia, iniciadoEn: i.iniciadoEn ?? null,
  };
}

async function registrarLog(ds: DataSource, intentoId: number | null, maquinaPosId: number | null, xs: IntercambioPos[]): Promise<void> {
  if (!xs?.length) return;
  try {
    await ds.getRepository(PosIntentoCobroLog).insert(xs.map((x) => ({
      intentoId, maquinaPosId, etapa: x.etapa, metodo: x.metodo, url: x.url.slice(0, 200),
      request: x.request, status: x.status, respuesta: recortarTitular(x.respuesta), fase: x.fase, ms: x.ms,
      error: x.error ? String(x.error).slice(0, 100) : null,
    })));
  } catch (e) {
    console.warn('[pos] no se pudo guardar el log del intento', intentoId, (e as any)?.message);
  }
}

/** Claves que pueden traer el nombre del titular, en cualquier proveedor. */
const CLAVE_TITULAR = /nombre.?cliente|titular|card.?holder|holder.?name|nombre.?tarjetahabiente|customer.?name/i;

/**
 * El nombre completo del titular no se guarda: sólo la inicial. Recorre el JSON entero (cualquier
 * proveedor, cualquier profundidad); si no es JSON, recorta los pares `"clave": "valor"` sensibles.
 */
export function recortarTitular(t: string | null): string | null {
  if (!t) return t;
  const inicial = (v: any) => (typeof v === 'string' && v ? v.trim().charAt(0) + '.' : v);
  try {
    const recorrer = (o: any): any => {
      if (Array.isArray(o)) return o.map(recorrer);
      if (o && typeof o === 'object') {
        const r: any = {};
        for (const [k, v] of Object.entries(o)) r[k] = CLAVE_TITULAR.test(k) ? inicial(v) : recorrer(v);
        return r;
      }
      return o;
    };
    return JSON.stringify(recorrer(JSON.parse(t)));
  } catch {
    return t.replace(/("([^"]*)"\s*:\s*")([^"]*)(")/g, (m, a, k: string, v: string, c) => (CLAVE_TITULAR.test(k) ? `${a}${v ? v.charAt(0) + '.' : ''}${c}` : m));
  }
}

const norm = (s?: string | null) => (s ?? '').trim().toUpperCase().replace(/^0+/, '');

// ------------------------------------------------------------------ facturaNro

/**
 * Número único para el POS, por reloj (un restore no lo hace retroceder; una secuencia sí).
 * `max(reloj, último + 1)` dentro de los dígitos del driver. Si dos intentos chocan, el
 * INSERT falla por el índice único y se reintenta con +1.
 */
async function proximoFacturaNro(ds: DataSource, digitos: number): Promise<string> {
  const reloj = digitos >= 13 ? Date.now() : Math.floor(Date.now() / Math.pow(10, 13 - digitos));
  const fila = await repoI(ds).createQueryBuilder('i')
    .select('i.factura_nro', 'f')
    .where('LENGTH(i.factura_nro) = :d', { d: String(reloj).length })
    .orderBy('i.factura_nro', 'DESC')
    .limit(1)
    .getRawOne();
  const ultimo = fila?.f ? Number(fila.f) : 0;
  return String(Math.max(reloj, ultimo + 1));
}

// ------------------------------------------------------------------ iniciar

export interface IniciarCobroInput {
  maquinaPosId: number;
  operacion: string;
  monto: number;
  parametros?: Record<string, any>;
  ventaId?: number | null;
  cajaId?: number | null;
  pagoId?: number | null;
  medioElegido?: string | null;
  montoOrigen?: number | null;
  monedaOrigenId?: number | null;
  cotizacion?: number | null;
  usuarioId?: number | null;
  dispositivoId?: number | null;
}

/** Venta con un cobro POS en curso o sin respuesta: no se finaliza ni se le agregan pagos. */
export async function cobroPosPendienteDeVenta(ds: DataSource | EntityManager, ventaId: number | null | undefined): Promise<PosIntentoCobro | null> {
  if (!ventaId) return null;
  return repoI(ds).findOne({ where: { ventaId: Number(ventaId), estado: In(POS_ESTADOS_ACTIVOS as PosIntentoEstado[]) } });
}

/** Lanza `POS_COBRO_SIN_RESOLVER` si la venta tiene un cobro con POS en curso o sin respuesta. */
export async function assertSinCobrosPosPendientes(ds: DataSource | EntityManager, ventaId: number | null | undefined): Promise<void> {
  const p = await cobroPosPendienteDeVenta(ds, ventaId);
  if (p) {
    throw new ErrorCobroPos('POS_COBRO_SIN_RESOLVER', p.estado === PosIntentoEstado.SIN_RESPUESTA
      ? 'Hay un cobro con POS sin respuesta en esta venta: consultalo o declaralo sin cobro antes de seguir'
      : 'Hay un cobro con POS en curso en esta venta');
  }
}

export async function iniciarCobro(ds: DataSource, input: IniciarCobroInput): Promise<{ token: string; intentoId: number }> {
  const m = await ds.getRepository(MaquinaPos).findOne({ where: { id: Number(input.maquinaPosId) }, relations: ['cuentaBancaria', 'cuentaBancaria.moneda'] });
  if (!m || !m.activo) throw new ErrorCobroPos('POS_NO_ENCONTRADO', 'Máquina POS inexistente o inactiva');
  const driver = driverPorId(m.integracion);
  if (!driver) throw new ErrorCobroPos('POS_SIN_INTEGRACION', 'La máquina POS no tiene integración configurada');
  const def = operacionPos(input.operacion);
  if (!def || !def.esCobro || !driver.capacidades.has(input.operacion)) {
    throw new ErrorCobroPos('POS_OPERACION_NO_SOPORTADA', `El POS no ofrece «${def?.etiqueta ?? input.operacion}» como cobro`);
  }
  const monto = Number(input.monto);
  if (!Number.isInteger(monto) || monto <= 0) throw new ErrorCobroPos('POS_MONTO_INVALIDO', 'El monto tiene que ser un entero mayor a cero (guaraníes)');
  if (monto > driver.topeMonto(input.operacion)) throw new ErrorCobroPos('POS_MONTO_INVALIDO', 'El monto supera el máximo que acepta el POS');
  const { parametros, error } = normalizarParametros(input.operacion, input.parametros);
  if (error) throw new ErrorCobroPos('POS_PARAMETRO_INVALIDO', error);
  // Todo cobro es de una venta: un intento sin venta sería un comodín vinculable a cualquiera.
  if (!input.ventaId) throw new ErrorCobroPos('POS_SIN_VENTA', 'El cobro con POS tiene que ser de una venta');
  // Los POS cobran en la moneda de su cuenta (guaraníes): la línea se registra en esa moneda.
  const monedaCuenta: any = (m.cuentaBancaria as any)?.moneda;
  if (!monedaCuenta?.id) throw new ErrorCobroPos('POS_MONEDA', 'La máquina POS no tiene cuenta bancaria con moneda');
  if (monedaCuenta.principal === false) {
    throw new ErrorCobroPos('POS_MONEDA', `La cuenta de la máquina está en ${monedaCuenta.denominacion ?? 'otra moneda'}: el POS sólo cobra en la moneda principal`);
  }
  await assertSinCobrosPosPendientes(ds, input.ventaId);
  // El host se valida acá también (no sólo al guardar la máquina).
  await destinoDe(m, driver);

  for (let intento = 0; intento < 5; intento++) {
    const facturaNro = await proximoFacturaNro(ds, driver.facturaNroDigitos);
    const token = randomUUID();
    try {
      const r = await repoI(ds).insert({
        token, facturaNro, maquinaPosId: m.id, lockMaquinaPosId: m.id, integracion: driver.id,
        operacion: input.operacion, estado: PosIntentoEstado.CREADO, monto,
        monedaId: (m.cuentaBancaria as any)?.moneda?.id ?? null,
        montoOrigen: input.montoOrigen ?? null, monedaOrigenId: input.monedaOrigenId ?? null, cotizacion: input.cotizacion ?? null,
        parametrosJson: Object.keys(parametros).length ? JSON.stringify(parametros) : null,
        medioElegido: input.medioElegido ?? null,
        ventaId: input.ventaId ?? null, cajaId: input.cajaId ?? null, pagoId: input.pagoId ?? null,
        dispositivoId: input.dispositivoId ?? null, usuarioId: input.usuarioId ?? null,
        revisar: false, createdBy: input.usuarioId ? ({ id: input.usuarioId } as any) : undefined,
      } as any);
      const id = Number(r.identifiers?.[0]?.id);
      lanzarEjecucion(ds, id);
      return { token, intentoId: id };
    } catch (e) {
      if (violaUnico(e, 'UQ_pos_intentos_cobro_lock', 'pos_intentos_cobro.lock_maquina_pos_id')) {
        throw new ErrorCobroPos('POS_OCUPADO', 'El POS está ocupado con otro cobro');
      }
      if (violaUnico(e, 'UQ_pos_intentos_cobro_factura_nro', 'pos_intentos_cobro.factura_nro')) continue;
      throw e;
    }
  }
  throw new ErrorCobroPos('POS_ERROR', 'No se pudo generar un número de operación para el POS');
}

function lanzarEjecucion(ds: DataSource, id: number): void {
  const p = ejecutar(ds, id)
    .catch(async (e) => {
      console.error('[pos] ejecución del intento', id, 'falló:', e?.message ?? e);
      // Último recurso: si algo salió hacia el POS, conservador.
      await transicion(ds, id, [PosIntentoEstado.ENVIADO_PASO1, PosIntentoEstado.ENVIADO_PASO2, PosIntentoEstado.ESPERANDO_PASO2],
        { estado: PosIntentoEstado.SIN_RESPUESTA, mensaje: 'Error interno durante el cobro: verificá en el POS' }).catch(() => undefined);
      await transicion(ds, id, [PosIntentoEstado.CREADO],
        { estado: PosIntentoEstado.ERROR, lockMaquinaPosId: null, mensaje: 'Error interno antes de llamar al POS', finalizadoEn: new Date() }).catch(() => undefined);
    })
    .finally(() => enCurso.delete(id));
  enCurso.set(id, p);
}

// ------------------------------------------------------------------ ejecutar

async function ejecutar(ds: DataSource, id: number): Promise<void> {
  const i = await repoI(ds).findOne({ where: { id } });
  if (!i || i.estado !== PosIntentoEstado.CREADO) return;
  const m = await ds.getRepository(MaquinaPos).findOne({ where: { id: i.maquinaPosId } });
  const driver = driverPorId(i.integracion);
  if (!m || !driver) {
    await transicion(ds, id, [PosIntentoEstado.CREADO], { estado: PosIntentoEstado.ERROR, lockMaquinaPosId: null, mensaje: 'Máquina o driver inexistente', finalizadoEn: new Date() });
    return;
  }
  let destino: DestinoPos;
  try {
    destino = await destinoDe(m, driver);
  } catch (e: any) {
    await transicion(ds, id, [PosIntentoEstado.CREADO], { estado: PosIntentoEstado.ERROR, lockMaquinaPosId: null, mensaje: e?.message ?? 'Host inválido', finalizadoEn: new Date() });
    return;
  }
  if (!(await transicion(ds, id, [PosIntentoEstado.CREADO], { estado: PosIntentoEstado.ENVIADO_PASO1, iniciadoEn: new Date() }))) return; // cancelado

  const r1 = await driver.iniciar(destino, { operacion: i.operacion, facturaNro: i.facturaNro, monto: i.monto, parametros: vista(i).parametros }, deps.ctx);
  await registrarLog(ds, id, i.maquinaPosId, r1.intercambios);
  if (r1.tipo !== 'REQUIERE_PASO2') {
    await finalizar(ds, id, [PosIntentoEstado.ENVIADO_PASO1], r1, { cuerpoPaso1: r1.cuerpoEnviado ?? null });
    return;
  }
  if (!driver.continuar) {
    await finalizar(ds, id, [PosIntentoEstado.ENVIADO_PASO1], { tipo: 'SIN_COBRO', mensaje: 'El driver no implementa el paso 2', intercambios: [] });
    return;
  }
  if (!(await transicion(ds, id, [PosIntentoEstado.ENVIADO_PASO1], {
    estado: PosIntentoEstado.ESPERANDO_PASO2, bin: r1.bin ?? null, nsu: r1.nsu ?? null, cuerpoPaso1: r1.cuerpoEnviado ?? null,
  }))) return;
  const i2 = await repoI(ds).findOneOrFail({ where: { id } });
  const cuerpoPaso2 = JSON.stringify(driverPaso2Cuerpo(i2));
  if (!(await transicion(ds, id, [PosIntentoEstado.ESPERANDO_PASO2], { estado: PosIntentoEstado.ENVIADO_PASO2, cuerpoPaso2 }))) return;
  const r2 = await driver.continuar(destino, vista(i2), deps.ctx);
  await registrarLog(ds, id, i.maquinaPosId, r2.intercambios);
  await finalizar(ds, id, [PosIntentoEstado.ENVIADO_PASO2], r2, r2.cuerpoEnviado ? { cuerpoPaso2: r2.cuerpoEnviado } : {});
}

/** Para persistir el cuerpo del paso 2 antes de enviarlo (se sobreescribe con el real). */
function driverPaso2Cuerpo(i: PosIntentoCobro): Record<string, any> {
  return { bin: i.bin, nsu: i.nsu, monto: i.monto };
}

const ESTADO_DE: Record<string, PosIntentoEstado> = {
  APROBADO: PosIntentoEstado.APROBADO,
  RECHAZADO: PosIntentoEstado.RECHAZADO,
  ERROR_ANTES_DE_ENVIAR: PosIntentoEstado.ERROR,
  SIN_COBRO: PosIntentoEstado.SIN_COBRO,
  OCUPADO: PosIntentoEstado.ERROR,
  SIN_RESPUESTA: PosIntentoEstado.SIN_RESPUESTA,
  PENDIENTE: PosIntentoEstado.SIN_RESPUESTA,
  REQUIERE_PASO2: PosIntentoEstado.SIN_COBRO,
  NO_ENCONTRADO: PosIntentoEstado.SIN_RESPUESTA,
};

/** Datos a guardar a partir de un resultado (aprobación normalizada + cotejo tolerante). */
async function cambiosDeResultado(ds: DataSource, id: number, r: ResultadoPos): Promise<Partial<PosIntentoCobro>> {
  const estado = ESTADO_DE[r.tipo] ?? PosIntentoEstado.SIN_RESPUESTA;
  const terminal = esTerminal(estado);
  const c: Partial<PosIntentoCobro> = {
    estado,
    mensaje: (r.mensaje ?? '').toUpperCase().slice(0, 255) || null,
    respuestaCruda: recortarTitular(r.intercambios?.length ? r.intercambios[r.intercambios.length - 1].respuesta : null),
  };
  if (terminal) { c.lockMaquinaPosId = null; c.finalizadoEn = new Date(); }
  if (r.tipo === 'OCUPADO') c.mensaje = 'El POS está ocupado con otra transacción';
  if (estado === PosIntentoEstado.APROBADO) {
    const i = await repoI(ds).findOneOrFail({ where: { id } });
    const m = await ds.getRepository(MaquinaPos).findOne({ where: { id: i.maquinaPosId } });
    const a = r.aprobacion ?? {};
    const revisar = [...(r.revisar ?? [])];
    // Cotejo tolerante: vacío en la máquina = no se coteja; distinto = se registra igual, a revisar.
    if (m?.codigoTerminal && a.terminal && norm(m.codigoTerminal) !== norm(a.terminal)) revisar.push(`TERMINAL INFORMADA ${a.terminal} ≠ CONFIGURADA ${m.codigoTerminal}`);
    if (m?.codigoComercio && a.codigoComercio && norm(m.codigoComercio) !== norm(a.codigoComercio)) revisar.push(`COMERCIO INFORMADO ${a.codigoComercio} ≠ CONFIGURADO ${m.codigoComercio}`);
    const def = operacionPos(i.operacion);
    const medioPos = a.medio === 'CREDITO' || a.medio === 'DEBITO' || a.medio === 'QR' ? a.medio : null;
    Object.assign(c, {
      codigoAutorizacion: a.codigoAutorizacion?.slice(0, 20) ?? null,
      numeroReferencia: a.numeroReferencia?.slice(0, 30) ?? null,
      panEnmascarado: a.panEnmascarado?.slice(0, 30) ?? null,
      nombreTarjeta: a.nombreTarjeta?.slice(0, 60) ?? null,
      issuerId: a.issuerId?.slice(0, 5) ?? null,
      marca: a.marca?.slice(0, 40) ?? null,
      cuotasInformadas: a.cuotas ?? null,
      montoAprobado: a.monto ?? null,
      terminalInformada: a.terminal?.slice(0, 30) ?? null,
      comercioInformado: a.codigoComercio?.slice(0, 30) ?? null,
      // Medio de acreditación: el catálogo manda (QR, billeteras…); en tarjetas, el POS; si no, el cajero.
      medio: def?.medioAcreditacion ?? medioPos ?? i.medioElegido ?? 'CREDITO',
      revisar: revisar.length > 0,
      motivoRevision: revisar.length ? revisar.join(' · ').slice(0, 500) : null,
    });
  }
  return c;
}

async function finalizar(ds: DataSource, id: number, desde: string[], r: ResultadoPos, extra: Partial<PosIntentoCobro> = {}): Promise<void> {
  const cambios = { ...(await cambiosDeResultado(ds, id, r)), ...extra };
  if (await transicion(ds, id, desde, cambios)) return;
  // Un APROBADO que llega tarde (alguien ya declaró el intento sin cobro) NO se pierde:
  // queda aprobado sin línea (huérfano) y a revisar.
  if (cambios.estado === PosIntentoEstado.APROBADO) {
    const motivo = 'APROBADO DESPUÉS DE DECLARARLO SIN COBRO';
    const prev = await repoI(ds).findOne({ where: { id } });
    await transicion(ds, id, [PosIntentoEstado.DESCARTADO, PosIntentoEstado.SIN_RESPUESTA, PosIntentoEstado.ERROR, PosIntentoEstado.CANCELADO, PosIntentoEstado.SIN_COBRO], {
      ...cambios, lockMaquinaPosId: null, revisar: true,
      motivoRevision: [prev?.motivoRevision, cambios.motivoRevision, motivo].filter(Boolean).join(' · ').slice(0, 500),
    });
  }
}

// ------------------------------------------------------------------ consultar / descartar / cancelar

export async function intentoPorToken(ds: DataSource, token: string): Promise<PosIntentoCobro> {
  const i = await repoI(ds).findOne({ where: { token: String(token || '') } });
  if (!i) throw new ErrorCobroPos('POS_INTENTO_NO_ENCONTRADO', 'Cobro con POS inexistente');
  return i;
}

/**
 * Consulta al POS un cobro sin respuesta. Si la consulta no identifica el cobro con certeza (p. ej.
 * Bancard: busca por monto entre las últimas aprobadas), NO lo da por aprobado: lo deja sin
 * respuesta con el candidato a la vista, y sólo `confirmar` (supervisor) lo adjunta.
 */
export async function consultarCobro(ds: DataSource, token: string, confirmar = false): Promise<{ intento: PosIntentoCobro; candidato: string | null }> {
  const i = await intentoPorToken(ds, token);
  if (i.estado !== PosIntentoEstado.SIN_RESPUESTA) throw new ErrorCobroPos('POS_ESTADO_INVALIDO', 'Sólo se consulta un cobro sin respuesta');
  const m = await ds.getRepository(MaquinaPos).findOne({ where: { id: i.maquinaPosId } });
  const driver = driverPorId(i.integracion);
  if (!m || !driver?.consultar) throw new ErrorCobroPos('POS_SIN_CONSULTA', 'Este POS no permite consultar el resultado: verificá en el aparato');
  // Referencias de esta máquina que ya son de otro cobro: no pueden ser la de éste.
  const usadas = await repoI(ds).find({
    select: ['numeroReferencia'] as any,
    where: { maquinaPosId: i.maquinaPosId, estado: In([PosIntentoEstado.APROBADO, PosIntentoEstado.ANULADO, PosIntentoEstado.ANULACION_SOLICITADA]) },
  });
  const v = { ...vista(i), referenciasExcluidas: usadas.map((x) => x.numeroReferencia).filter((x): x is string => !!x) };
  const r = await driver.consultar(await destinoDe(m, driver), v, deps.ctx);
  await registrarLog(ds, i.id, i.maquinaPosId, r.intercambios);
  let candidato: string | null = null;
  if (r.tipo === 'APROBADO' && r.requiereConfirmacion && !confirmar) {
    const a = r.aprobacion ?? {};
    candidato = [a.marca, a.panEnmascarado ? `****${String(a.panEnmascarado).slice(-4)}` : null,
      a.codigoAutorizacion ? `AUT ${a.codigoAutorizacion}` : null, a.numeroReferencia ? `REF ${a.numeroReferencia}` : null,
      a.monto != null ? `₲ ${a.monto}` : null].filter(Boolean).join(' · ');
    await repoI(ds).update({ id: i.id, estado: PosIntentoEstado.SIN_RESPUESTA }, {
      mensaje: `EL POS TIENE UN COBRO QUE PODRÍA SER ÉSTE (${candidato}). UN SUPERVISOR TIENE QUE CONFIRMARLO`.slice(0, 255),
    });
  } else if (r.tipo === 'APROBADO' || r.tipo === 'RECHAZADO') {
    const extra: Partial<PosIntentoCobro> = r.requiereConfirmacion ? { mensaje: 'RECUPERADO POR CONSULTA, CONFIRMADO POR SUPERVISOR' } : {};
    await finalizar(ds, i.id, [PosIntentoEstado.SIN_RESPUESTA], r, extra);
  } else {
    const msj = r.tipo === 'NO_ENCONTRADO'
      ? `${r.mensaje ?? 'El POS no registra el cobro'}. Si confirmás en el aparato que no cobró, declaralo sin cobro`
      : r.mensaje ?? 'El POS sigue sin responder';
    await repoI(ds).update({ id: i.id, estado: PosIntentoEstado.SIN_RESPUESTA }, { mensaje: msj.toUpperCase().slice(0, 255) });
  }
  return { intento: await repoI(ds).findOneOrFail({ where: { id: i.id } }), candidato };
}

export async function descartarCobro(ds: DataSource, token: string, usuarioId: number | null, observacion: string, forzar: boolean, verificadoEnPos = false): Promise<PosIntentoCobro> {
  const obs = String(observacion ?? '').trim();
  if (obs.length < 5) throw new ErrorCobroPos('POS_OBSERVACION_REQUERIDA', 'Explicá por qué no hubo cobro');
  const i = await intentoPorToken(ds, token);
  if (i.estado !== PosIntentoEstado.SIN_RESPUESTA) throw new ErrorCobroPos('POS_ESTADO_INVALIDO', 'Sólo se declara sin cobro un cobro sin respuesta');
  // Si el aparato puede haber cobrado ya en el paso 1, que conteste el eco no prueba nada: la venta
  // pudo quedar aprobada en el POS. Hace falta haberla buscado en su reporte.
  const drv = driverPorId(i.integracion);
  if ((drv ? !!drv.paso1PuedeCobrar?.(i.operacion) : true) && !verificadoEnPos) {
    throw new ErrorCobroPos('POS_VERIFICAR_EN_POS', 'Buscá la venta en el reporte del POS (Consultar transacción) antes de declararla sin cobro');
  }
  if (!forzar) {
    // Liberar el lock con el aparato todavía procesando dejaría colar un segundo cobro.
    const m = await ds.getRepository(MaquinaPos).findOne({ where: { id: i.maquinaPosId } });
    const driver = driverPorId(i.integracion);
    let libre = false;
    if (m && driver) {
      try {
        const eco = await driver.eco(await destinoDe(m, driver), deps.ctx);
        await registrarLog(ds, i.id, i.maquinaPosId, eco.intercambios);
        libre = eco.tipo === 'APROBADO';
      } catch { libre = false; }
    }
    if (!libre) throw new ErrorCobroPos('POS_NO_CONFIRMA_LIBRE', 'El POS no responde o sigue ocupado. Verificá en el aparato y, si no cobró, forzá la declaración');
  }
  const ok = await transicion(ds, i.id, [PosIntentoEstado.SIN_RESPUESTA], {
    estado: PosIntentoEstado.DESCARTADO, lockMaquinaPosId: null, finalizadoEn: new Date(),
    resueltoPorId: usuarioId, resolucion: 'DESCARTADO', observacionResolucion: obs.toUpperCase().slice(0, 255),
  });
  if (!ok) throw new ErrorCobroPos('POS_ESTADO_INVALIDO', 'El cobro cambió de estado mientras tanto');
  return repoI(ds).findOneOrFail({ where: { id: i.id } });
}

export async function cancelarCobro(ds: DataSource, token: string): Promise<PosIntentoCobro> {
  const i = await intentoPorToken(ds, token);
  await transicion(ds, i.id, [PosIntentoEstado.CREADO], {
    estado: PosIntentoEstado.CANCELADO, lockMaquinaPosId: null, finalizadoEn: new Date(), mensaje: 'CANCELADO ANTES DE ENVIAR',
  });
  return repoI(ds).findOneOrFail({ where: { id: i.id } });
}

// ------------------------------------------------------------------ recuperación al arranque

/**
 * El que esperaba la respuesta murió con el proceso. Lo que salió hacia el POS y pudo cobrar
 * queda SIN_RESPUESTA; lo que el protocolo garantiza que no cobró, SIN_COBRO / ERROR.
 */
/**
 * Puede haber más de un nodo con la misma base (varias PC standalone sobre un Postgres): un
 * intento reciente puede estar vivo en OTRO proceso. Por eso sólo se recupera lo que lleva más de
 * `edadMinimaMs` sin moverse (más que el cobro más largo: QR SIP 330 s), y esto corre al arrancar
 * y cada minuto (`startRecuperacionPos`).
 */
export const EDAD_MINIMA_RECUPERACION_MS = 8 * 60 * 1000;

export async function recuperarAlArranque(ds: DataSource, edadMinimaMs = EDAD_MINIMA_RECUPERACION_MS): Promise<number> {
  const vivos = await repoI(ds).find({ where: { estado: In([
    PosIntentoEstado.CREADO, PosIntentoEstado.ENVIADO_PASO1, PosIntentoEstado.ESPERANDO_PASO2, PosIntentoEstado.ENVIADO_PASO2,
  ]) } });
  let n = 0;
  const ahora = new Date();
  for (const i of vivos) {
    if (enCurso.has(i.id)) continue;
    const movido = new Date((i as any).updatedAt ?? i.iniciadoEn ?? i.createdAt).getTime();
    if (Number.isFinite(movido) && ahora.getTime() - movido < edadMinimaMs) continue;
    const driver = driverPorId(i.integracion);
    const dosPasos = driver?.esDosPasos?.(i.operacion) ?? true;
    // Sin driver no se sabe: conservador (puede haber cobrado en el paso 1).
    const paso1Cobra = driver ? !!driver.paso1PuedeCobrar?.(i.operacion) : true;
    let cambios: Partial<PosIntentoCobro>;
    if (i.estado === PosIntentoEstado.CREADO) {
      cambios = { estado: PosIntentoEstado.ERROR, lockMaquinaPosId: null, finalizadoEn: ahora, mensaje: 'INTERRUMPIDO ANTES DE LLAMAR AL POS' };
    } else if (i.estado === PosIntentoEstado.ENVIADO_PASO2 || !dosPasos || paso1Cobra) {
      cambios = { estado: PosIntentoEstado.SIN_RESPUESTA, mensaje: 'LA APLICACIÓN SE CERRÓ ESPERANDO AL POS: CONSULTÁ EL RESULTADO' };
    } else {
      // Paso 1 de un dos-pasos o esperando el paso 2: el POS no autorizó (eso pasa en el paso 2).
      cambios = { estado: PosIntentoEstado.SIN_COBRO, lockMaquinaPosId: null, finalizadoEn: ahora, mensaje: 'INTERRUMPIDO ANTES DE AUTORIZAR: NO SE COBRÓ' };
    }
    if (await transicion(ds, i.id, [i.estado], cambios)) n++;
  }
  return n;
}

// ------------------------------------------------------------------ línea de pago

/** `pago_detalle_id` reservado: un `createPagoDetalle` en curso (0) o una anulación en curso (-1). */
const RECLAMO_LINEA = 0;
const RECLAMO_ANULACION = -1;
const RECLAMO_VENCE_MS: Record<number, number> = { [RECLAMO_LINEA]: 30_000, [RECLAMO_ANULACION]: 5 * 60_000 };

/**
 * Repara un vínculo a medias: un reclamo que quedó colgado por un corte, o un intento que apunta a
 * una línea que ya no existe / no está activa, o una línea activa que el intento no conoce.
 * Un reclamo RECIENTE se respeta: puede ser otra petición trabajando ahora mismo.
 */
export async function repararVinculo(ds: DataSource, i: PosIntentoCobro): Promise<PosIntentoCobro> {
  const linea = await ds.getRepository(PagoDetalle).findOne({ where: { posIntentoId: i.id } as any, relations: ['pago'] });
  const actual = i.pagoDetalleId ?? null;
  if (linea && linea.activo) {
    if (actual !== linea.id) {
      await repoI(ds).update({ id: i.id }, { pagoDetalleId: linea.id, pagoId: (linea.pago as any)?.id ?? i.pagoId });
    }
  } else if (actual != null) {
    const vence = RECLAMO_VENCE_MS[actual];
    if (vence !== undefined) {
      const movido = new Date((i as any).updatedAt ?? i.createdAt).getTime();
      if (Number.isFinite(movido) && Date.now() - movido < vence) return i;
    }
    if (linea) await ds.getRepository(PagoDetalle).update({ id: linea.id }, { posIntentoId: null } as any);
    await repoI(ds).update({ id: i.id, pagoDetalleId: actual as any }, { pagoDetalleId: null });
  } else {
    return i;
  }
  return repoI(ds).findOneOrFail({ where: { id: i.id } });
}

export interface LineaDeIntentoInput {
  posIntentoId: number;
  pagoId: number;
  formaPagoId: number;
  /** Vincular un huérfano a otra venta (supervisor). */
  permitirOtraVenta?: boolean;
  usuarioId?: number | null;
}

/** Resumen legible para `observacion` de la línea (mayúsculas). */
export function resumenIntento(i: PosIntentoCobro): string {
  const partes = [
    'POS',
    i.marca || i.nombreTarjeta || operacionPos(i.operacion)?.etiqueta?.toUpperCase(),
    i.panEnmascarado ? `****${i.panEnmascarado.replace(/\D/g, '').slice(-4)}` : null,
    i.cuotasInformadas && i.cuotasInformadas > 1 ? `${i.cuotasInformadas} CUOTAS` : null,
    i.codigoAutorizacion ? `AUT ${i.codigoAutorizacion}` : null,
    i.numeroReferencia ? `REF ${i.numeroReferencia}` : null,
    i.revisar ? 'A REVISAR' : null,
  ].filter(Boolean);
  return partes.join(' · ').toUpperCase().slice(0, 500);
}

/**
 * Crea la línea de pago de un cobro aprobado. Valor, moneda y máquina salen del intento, nunca
 * del cliente. Idempotente: el mismo intento sobre el mismo pago devuelve la línea existente.
 */
export async function crearLineaDeIntento(ds: DataSource, input: LineaDeIntentoInput): Promise<PagoDetalle> {
  const repoPD = ds.getRepository(PagoDetalle);
  let i = await repoI(ds).findOne({ where: { id: Number(input.posIntentoId) } });
  if (!i) throw new ErrorCobroPos('POS_INTENTO_NO_ENCONTRADO', 'Cobro con POS inexistente');
  i = await repararVinculo(ds, i);
  const pagoId = Number(input.pagoId);

  const existente = async (): Promise<PagoDetalle | null> => {
    const l = await repoPD.findOne({ where: { posIntentoId: i!.id } as any, relations: ['pago', 'moneda', 'formaPago'] });
    if (!l) return null;
    if ((l.pago as any)?.id === pagoId && l.activo) return l;
    throw new ErrorCobroPos('POS_INTENTO_YA_USADO', 'Ese cobro con POS ya está registrado en otra línea');
  };
  if (i.pagoDetalleId) { const l = await existente(); if (l) return l; }
  if (i.estado !== PosIntentoEstado.APROBADO) throw new ErrorCobroPos('POS_INTENTO_NO_APROBADO', 'El cobro con POS no está aprobado');

  const venta = await ds.getRepository(Venta).findOne({ where: { pago: { id: pagoId } } as any });
  if (!venta) throw new ErrorCobroPos('POS_PAGO_INVALIDO', 'El pago no pertenece a una venta');
  // Un intento sin venta tampoco se adjunta libremente: sólo un supervisor elige la venta.
  if ((i.ventaId ?? null) !== venta.id && !input.permitirOtraVenta) {
    throw new ErrorCobroPos('POS_INTENTO_DE_OTRA_VENTA', 'Ese cobro con POS es de otra venta');
  }
  const forma = await ds.getRepository(FormasPago).findOne({ where: { id: Number(input.formaPagoId) }, relations: ['maquinasPos'] });
  if (!forma || !(forma.maquinasPos ?? []).some((mq: any) => mq.id === i!.maquinaPosId)) {
    throw new ErrorCobroPos('POS_FORMA_PAGO_INVALIDA', 'La forma de pago no usa esa máquina POS');
  }

  // Reclamo: sólo uno gana. `0` = "en curso".
  const reclamo = await repoI(ds).update({ id: i.id, estado: PosIntentoEstado.APROBADO, pagoDetalleId: IsNull() as any }, { pagoDetalleId: 0 });
  if (!reclamo.affected) {
    const l = await existente();
    if (l) return l;
    const f = await repoI(ds).findOne({ where: { id: i.id } });
    if (f?.pagoDetalleId === RECLAMO_ANULACION) throw new ErrorCobroPos('POS_INTENTO_ANULANDO', 'Ese cobro con POS se está anulando');
    throw new ErrorCobroPos('POS_INTENTO_YA_USADO', 'Ese cobro con POS se está registrando en otra línea');
  }
  try {
    const linea = repoPD.create({
      valor: i.monto,
      descripcion: 'COBRO DE VENTA',
      tipo: TipoDetalle.PAGO,
      activo: true,
      pago: { id: pagoId } as any,
      moneda: i.monedaId ? ({ id: i.monedaId } as any) : undefined,
      formaPago: { id: forma.id } as any,
      observacion: resumenIntento(i),
      maquinaPosId: i.maquinaPosId,
      medioPos: i.medio ?? null,
      posIntentoId: i.id,
      createdBy: input.usuarioId ? ({ id: input.usuarioId } as any) : undefined,
    } as any);
    const guardada = await repoPD.save(linea as any) as PagoDetalle;
    const cierre = {
      pagoDetalleId: guardada.id, pagoId,
      ...(input.permitirOtraVenta && i.ventaId !== venta.id ? { ventaId: venta.id, resolucion: i.resolucion === RESOLUCION_COMPROBANTE ? RESOLUCION_COMPROBANTE : 'VINCULADO', resueltoPorId: input.usuarioId ?? null } : {}),
    };
    const fin = await repoI(ds).update({ id: i.id, pagoDetalleId: RECLAMO_LINEA as any }, cierre);
    // Si alguien soltó el reclamo entre medio, la línea existe y manda (el índice único la protege).
    if (!fin.affected) await repoI(ds).update({ id: i.id }, cierre);
    return (await repoPD.findOne({ where: { id: guardada.id }, relations: ['pago', 'moneda', 'formaPago'] }))!;
  } catch (e) {
    if (violaUnico(e, 'UQ_pagos_detalles_pos_intento', 'pagos_detalles.pos_intento_id')) {
      const fresco = await repararVinculo(ds, (await repoI(ds).findOneOrFail({ where: { id: i.id } })));
      if (fresco.pagoDetalleId) { const l = await existente(); if (l) return l; }
    }
    await repoI(ds).update({ id: i.id, pagoDetalleId: 0 as any }, { pagoDetalleId: null });
    throw e;
  }
}

/** Las líneas dejan de representar el cobro (borradas o desactivadas): sus intentos vuelven a huérfanos. */
export async function liberarIntentosDeLineas(m: DataSource | EntityManager, lineaIds: number[]): Promise<void> {
  const ids = lineaIds.filter((x) => Number.isFinite(x) && x > 0);
  if (!ids.length) return;
  await m.getRepository(PagoDetalle).update({ id: In(ids) } as any, { posIntentoId: null } as any);
  await m.getRepository(PosIntentoCobro).update({ pagoDetalleId: In(ids) as any }, { pagoDetalleId: null });
}

/** Huérfanos (aprobados sin línea) y pendientes (en curso / sin respuesta) de una venta o caja. */
export async function pendientesDe(ds: DataSource, filtro: { ventaId?: number; cajaId?: number }): Promise<PosIntentoCobro[]> {
  const where: any = {};
  if (filtro.ventaId) where.ventaId = Number(filtro.ventaId);
  else if (filtro.cajaId) where.cajaId = Number(filtro.cajaId);
  else return [];
  const xs = await repoI(ds).find({ where: [
    { ...where, estado: In(POS_ESTADOS_ACTIVOS as PosIntentoEstado[]) },
    { ...where, estado: PosIntentoEstado.APROBADO, pagoDetalleId: IsNull() },
    { ...where, estado: PosIntentoEstado.APROBADO, pagoDetalleId: RECLAMO_LINEA },
  ], order: { id: 'ASC' } });
  const out: PosIntentoCobro[] = [];
  for (const x of xs) out.push(x.estado === PosIntentoEstado.APROBADO ? await repararVinculo(ds, x) : x);
  return out.filter((x) => x.estado !== PosIntentoEstado.APROBADO || !x.pagoDetalleId);
}

// ------------------------------------------------------------------ registrar con el comprobante

export const RESOLUCION_COMPROBANTE = 'COMPROBANTE';

export interface ComprobanteInput {
  codigoAutorizacion: string;
  numeroReferencia: string;
  /** Últimos 4 dígitos de la tarjeta impresos en el ticket. */
  ultimos4: string;
  /** Monto impreso en el ticket: tiene que ser el del cobro. */
  montoTicket: number;
  observacion: string;
  /** Registrar igual aunque la referencia ya esté en otro cobro o la venta ya tenga otro aprobado. */
  forzar?: boolean;
}

/** Estados desde los que un supervisor puede decir «el POS cobró, acá está el ticket». */
const ORIGEN_COMPROBANTE = [PosIntentoEstado.SIN_RESPUESTA, PosIntentoEstado.DESCARTADO, PosIntentoEstado.SIN_COBRO, PosIntentoEstado.RECHAZADO, PosIntentoEstado.ERROR];

async function referenciaEnOtroCobro(ds: DataSource, i: PosIntentoCobro, ref: string, aut: string): Promise<PosIntentoCobro | null> {
  const otros = await repoI(ds).find({
    where: { maquinaPosId: i.maquinaPosId, estado: In([PosIntentoEstado.APROBADO, PosIntentoEstado.ANULADO, PosIntentoEstado.ANULACION_SOLICITADA]) },
  });
  return otros.find((o) => o.id !== i.id && (norm(o.numeroReferencia) === norm(ref) || (!!aut && norm(o.codigoAutorizacion) === norm(aut)))) ?? null;
}

/**
 * El POS cobró pero no lo confirmó al sistema (p. ej. el F20 contestó 500 al paso 2): un supervisor lo
 * registra con los datos del ticket impreso. Queda APROBADO sin línea y A REVISAR; la venta lo registra
 * como cualquier aprobado.
 */
export async function registrarConComprobante(ds: DataSource, token: string, usuarioId: number | null, input: ComprobanteInput): Promise<PosIntentoCobro> {
  const aut = String(input?.codigoAutorizacion ?? '').trim().toUpperCase();
  const ref = String(input?.numeroReferencia ?? '').trim().toUpperCase();
  const u4 = String(input?.ultimos4 ?? '').trim();
  const obs = String(input?.observacion ?? '').trim();
  if (!/^[A-Z0-9]{4,12}$/.test(aut)) throw new ErrorCobroPos('POS_COMPROBANTE_INVALIDO', 'El código de autorización tiene que tener entre 4 y 12 letras o números');
  if (!/^[A-Z0-9]{1,30}$/.test(ref)) throw new ErrorCobroPos('POS_COMPROBANTE_INVALIDO', 'Cargá la boleta o referencia del ticket (sólo letras y números)');
  if (!/^\d{4}$/.test(u4)) throw new ErrorCobroPos('POS_COMPROBANTE_INVALIDO', 'Cargá los últimos 4 dígitos de la tarjeta del ticket');
  if (obs.length < 5) throw new ErrorCobroPos('POS_OBSERVACION_REQUERIDA', 'Explicá por qué se registra desde el comprobante');
  const i = await intentoPorToken(ds, token);
  if (!ORIGEN_COMPROBANTE.includes(i.estado as PosIntentoEstado)) {
    throw new ErrorCobroPos('POS_ESTADO_INVALIDO', 'Sólo se registra con el comprobante un cobro que no quedó aprobado');
  }
  if (i.pagoDetalleId) throw new ErrorCobroPos('POS_ESTADO_INVALIDO', 'Este cobro ya está registrado en una venta');
  if (Math.round(Number(input?.montoTicket)) !== i.monto) {
    throw new ErrorCobroPos('POS_COMPROBANTE_MONTO', `El monto del ticket no coincide con el del cobro (₲ ${i.monto})`);
  }
  const avisos: string[] = [];
  const otro = await referenciaEnOtroCobro(ds, i, ref, aut);
  if (otro) {
    const msj = `LA BOLETA ${ref} O LA AUTORIZACIÓN ${aut} YA ESTÁN EN OTRO COBRO${otro.ventaId ? ` (VENTA ${otro.ventaId})` : ''}`;
    if (!input?.forzar) throw new ErrorCobroPos('POS_REFERENCIA_USADA', `${msj}. Si el POS muestra dos ventas, registralo forzando`);
    avisos.push(msj);
  }
  if (i.ventaId) {
    const aprobadosVenta = await repoI(ds).count({ where: { ventaId: i.ventaId, estado: PosIntentoEstado.APROBADO } });
    if (aprobadosVenta > 0) {
      const msj = `LA VENTA ${i.ventaId} YA TIENE OTRO COBRO CON POS APROBADO`;
      if (!input?.forzar) throw new ErrorCobroPos('POS_VENTA_YA_COBRADA', `${msj}. Si el cliente pagó dos veces, registralo forzando`);
      avisos.push(msj);
    }
  }
  const motivo = ['APROBACIÓN CARGADA A MANO DESDE EL COMPROBANTE', ...avisos, i.motivoRevision].filter(Boolean).join(' · ').slice(0, 500);
  const ok = await repoI(ds).update({ id: i.id, estado: i.estado as PosIntentoEstado, pagoDetalleId: IsNull() as any }, {
    estado: PosIntentoEstado.APROBADO, lockMaquinaPosId: null, finalizadoEn: i.finalizadoEn ?? new Date(),
    codigoAutorizacion: aut, numeroReferencia: ref, panEnmascarado: `****${u4}`, montoAprobado: i.monto,
    medio: operacionPos(i.operacion)?.medioAcreditacion ?? i.medioElegido ?? 'CREDITO',
    mensaje: 'REGISTRADO CON EL COMPROBANTE',
    revisar: true, motivoRevision: motivo,
    resueltoPorId: usuarioId, resolucion: RESOLUCION_COMPROBANTE, observacionResolucion: obs.toUpperCase().slice(0, 255),
  });
  if (!ok.affected) throw new ErrorCobroPos('POS_ESTADO_INVALIDO', 'El cobro cambió de estado mientras tanto');
  // Dos registros simultáneos (misma boleta, o la misma venta): los chequeos de arriba no son atómicos.
  // Se repiten y el que llegó segundo se revierte (salvo que se haya forzado).
  const choque = !input?.forzar && (
    !!(await referenciaEnOtroCobro(ds, i, ref, aut))
    || (!!i.ventaId && (await repoI(ds).count({ where: { ventaId: i.ventaId, estado: PosIntentoEstado.APROBADO } })) > 1)
  );
  if (choque) {
    const revertido = await repoI(ds).update({ id: i.id, estado: PosIntentoEstado.APROBADO, resolucion: RESOLUCION_COMPROBANTE, pagoDetalleId: IsNull() as any }, {
      // Sin el lock: lo liberamos al aprobar y otro cobro pudo tomar el POS mientras tanto.
      estado: i.estado as PosIntentoEstado, lockMaquinaPosId: null, finalizadoEn: i.finalizadoEn ?? new Date(),
      codigoAutorizacion: i.codigoAutorizacion ?? null, numeroReferencia: i.numeroReferencia ?? null, panEnmascarado: i.panEnmascarado ?? null,
      montoAprobado: i.montoAprobado ?? null, medio: i.medio ?? null, mensaje: i.mensaje ?? null, revisar: i.revisar, motivoRevision: i.motivoRevision ?? null,
      resueltoPorId: i.resueltoPorId ?? null, resolucion: i.resolucion ?? null, observacionResolucion: i.observacionResolucion ?? null,
    }).catch(() => ({ affected: 0 }));
    if (!revertido.affected) {
      // No se pudo deshacer (alguien ya lo tomó): queda aprobado, pero a la vista para revisarlo.
      await repoI(ds).update({ id: i.id }, { revisar: true, motivoRevision: `${motivo} · REFERENCIA DUPLICADA: REVISAR`.slice(0, 500) }).catch(() => undefined);
    }
    throw new ErrorCobroPos('POS_REFERENCIA_USADA', 'Otro cobro se registró al mismo tiempo con la misma boleta o en la misma venta');
  }
  return repoI(ds).findOneOrFail({ where: { id: i.id } });
}

// ------------------------------------------------------------------ anulación

export async function anularCobro(ds: DataSource, token: string, usuarioId: number | null, observacion: string, manual: boolean): Promise<PosIntentoCobro> {
  const obs = String(observacion ?? '').trim();
  if (obs.length < 5) throw new ErrorCobroPos('POS_OBSERVACION_REQUERIDA', 'Indicá el motivo de la anulación');
  let i = await intentoPorToken(ds, token);
  i = await repararVinculo(ds, i);
  if (i.estado !== PosIntentoEstado.APROBADO) throw new ErrorCobroPos('POS_ESTADO_INVALIDO', 'Sólo se anula un cobro aprobado');
  if (i.pagoDetalleId) throw new ErrorCobroPos('POS_INTENTO_CON_LINEA', 'El cobro está registrado en una venta (o se está registrando): quitá la línea o cancelá la venta primero');
  const resolucion = (estado: PosIntentoEstado, motivo: string) => ({
    estado, resolucion: motivo, resueltoPorId: usuarioId, observacionResolucion: obs.toUpperCase().slice(0, 255),
  });
  if (manual) {
    const ok = await repoI(ds).update({ id: i.id, estado: PosIntentoEstado.APROBADO, pagoDetalleId: IsNull() as any },
      resolucion(PosIntentoEstado.ANULACION_SOLICITADA, 'ANULACION_SOLICITADA'));
    if (!ok.affected) throw new ErrorCobroPos('POS_ESTADO_INVALIDO', 'El cobro cambió mientras tanto (¿se registró en una venta?)');
    return repoI(ds).findOneOrFail({ where: { id: i.id } });
  }
  // Doble marca (la resolución y el motivo de revisión): ninguna operación posterior borra las dos.
  if (i.resolucion === RESOLUCION_COMPROBANTE || /DESDE EL COMPROBANTE/.test(i.motivoRevision ?? '')) {
    // Cargado a mano desde el ticket: el sistema no tiene los datos de la transacción para anularla por API.
    throw new ErrorCobroPos('POS_SIN_ANULACION', 'Este cobro se cargó desde el comprobante: anulalo en el POS y registrá la anulación solicitada');
  }
  const m = await ds.getRepository(MaquinaPos).findOne({ where: { id: i.maquinaPosId } });
  const driver = driverPorId(i.integracion);
  if (!m || !driver?.anular) throw new ErrorCobroPos('POS_SIN_ANULACION', 'Este POS no anula por sistema: registrá la anulación solicitada al proveedor');
  const destino = await destinoDe(m, driver);
  // Reclamo ANTES de llamar al POS: mientras anula, nadie lo registra en una venta.
  const reclamo = await repoI(ds).update({ id: i.id, estado: PosIntentoEstado.APROBADO, pagoDetalleId: IsNull() as any }, { pagoDetalleId: RECLAMO_ANULACION });
  if (!reclamo.affected) throw new ErrorCobroPos('POS_ESTADO_INVALIDO', 'El cobro cambió mientras tanto (¿se registró en una venta?)');
  let r: ResultadoPos;
  try {
    r = await driver.anular(destino, vista(i), deps.ctx);
  } catch (e) {
    await repoI(ds).update({ id: i.id, pagoDetalleId: RECLAMO_ANULACION as any }, { pagoDetalleId: null });
    throw e;
  }
  await registrarLog(ds, i.id, i.maquinaPosId, r.intercambios);
  if (r.tipo !== 'APROBADO') {
    const dudoso = r.tipo === 'SIN_RESPUESTA';
    await repoI(ds).update({ id: i.id, pagoDetalleId: RECLAMO_ANULACION as any }, {
      pagoDetalleId: null,
      ...(dudoso ? { revisar: true, motivoRevision: [i.motivoRevision, 'ANULACIÓN SIN RESPUESTA: VERIFICAR EN EL POS'].filter(Boolean).join(' · ').slice(0, 500) } : {}),
    });
    throw new ErrorCobroPos('POS_ANULACION_RECHAZADA', r.mensaje || 'El POS no anuló');
  }
  const fin = await repoI(ds).update({ id: i.id, estado: PosIntentoEstado.APROBADO },
    { ...resolucion(PosIntentoEstado.ANULADO, 'ANULADO'), pagoDetalleId: null });
  if (!fin.affected) {
    // El POS anuló pero el intento cambió entre medio: queda marcado para que alguien lo mire.
    await repoI(ds).update({ id: i.id }, { revisar: true, motivoRevision: 'ANULADO EN EL POS CON EL COBRO CAMBIADO EN EL SISTEMA' });
  }
  return repoI(ds).findOneOrFail({ where: { id: i.id } });
}

// ------------------------------------------------------------------ eco

export async function probarConexion(ds: DataSource, m: MaquinaPos, intentoLog = true): Promise<ResultadoPos> {
  const driver = driverPorId(m.integracion);
  if (!driver) throw new ErrorCobroPos('POS_SIN_INTEGRACION', 'Elegí una integración');
  const r = await driver.eco(await destinoDe(m, driver), deps.ctx);
  if (intentoLog && m.id) await registrarLog(ds, null, m.id, r.intercambios);
  return r;
}

/** Vista para el renderer: sin respuesta cruda ni cuerpos. */
export function vistaPublica(i: PosIntentoCobro) {
  return {
    token: i.token, id: i.id, estado: i.estado, operacion: i.operacion, monto: i.monto, mensaje: i.mensaje, integracion: i.integracion,
    maquinaPosId: i.maquinaPosId, ventaId: i.ventaId, cajaId: i.cajaId, pagoDetalleId: i.pagoDetalleId,
    codigoAutorizacion: i.codigoAutorizacion, numeroReferencia: i.numeroReferencia, panEnmascarado: i.panEnmascarado,
    marca: i.marca, nombreTarjeta: i.nombreTarjeta, medio: i.medio, cuotasInformadas: i.cuotasInformadas,
    montoAprobado: i.montoAprobado, revisar: i.revisar, motivoRevision: i.motivoRevision,
    montoOrigen: i.montoOrigen != null ? Number(i.montoOrigen) : null, monedaOrigenId: i.monedaOrigenId,
    cotizacion: i.cotizacion != null ? Number(i.cotizacion) : null,
    resolucion: i.resolucion, observacionResolucion: i.observacionResolucion,
    createdAt: i.createdAt, finalizadoEn: i.finalizadoEn,
    terminal: esTerminal(i.estado),
    // Para la UI: declarar sin cobro exige haberlo buscado en el reporte del POS.
    verificarEnPos: (() => { const d = driverPorId(i.integracion); return d ? !!d.paso1PuedeCobrar?.(i.operacion) : true; })(),
  };
}

let timerRecuperacion: NodeJS.Timeout | null = null;
/** Recuperación al arrancar y cada minuto. Sólo en el nodo dueño de la base (no en client). */
export function startRecuperacionPos(ds: DataSource): void {
  const correr = () => recuperarAlArranque(ds).then((n) => { if (n) console.log(`[pos] ${n} cobro(s) con POS recuperado(s)`); })
    .catch((e) => console.warn('[pos] recuperación falló:', e?.message ?? e));
  void correr();
  if (timerRecuperacion) clearInterval(timerRecuperacion);
  timerRecuperacion = setInterval(correr, 60_000);
}
export function stopRecuperacionPos(): void { if (timerRecuperacion) clearInterval(timerRecuperacion); timerRecuperacion = null; }

/**
 * La carga a mano en una máquina integrada sólo vale si el POS falló de verdad hace poco: un eco o
 * un cobro de esa máquina que no llegó al aparato en los últimos minutos (queda en el log).
 * Sin esto, `cargaManualPos` sería un interruptor para anotar cobros con tarjeta sin cobrarlos.
 */
export async function huboFalloRecienteDelPos(ds: DataSource | EntityManager, maquinaPosId: number, ventanaMs = 15 * 60_000): Promise<boolean> {
  const desde = Date.now() - ventanaMs;
  const logs = await ds.getRepository(PosIntentoCobroLog).find({
    where: { maquinaPosId, fase: In(['conexion', 'enviado']) as any },
    order: { id: 'DESC' }, take: 20,
  });
  return logs.some((l) => new Date(l.createdAt).getTime() >= desde);
}
