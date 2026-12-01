/**
 * Driver genérico para POS que exponen una API REST JSON en la LAN con el flujo de dos pasos
 * (paso 1: el POS lee la tarjeta y devuelve `{bin, nsu}`; paso 2: se confirma el monto y el POS
 * autoriza) y operaciones de un solo paso (QR, billeteras…).
 *
 * Todo lo que cambia entre empresas vive en un `DialectoRestDosPasos`: rutas, cuerpos, nombres de
 * campo, cómo se ve un rechazo, cómo se consulta. Un POS nuevo con este esquema es un dialecto
 * nuevo; este archivo no se toca.
 */
import {
  CampoDriver, CapacidadPos, CtxDriver, DatosAprobacion, DestinoPos, DriverPos, IntentoVista,
  IntercambioPos, MedioPosDetectado, OperacionPos, ResultadoPos, RespuestaHttp, SolicitudPos,
} from '../tipos';

export interface RutaOperacionDialecto {
  metodo: 'POST' | 'GET';
  ruta: string;
  /** true = paso 1 devuelve `{bin, nsu}` y hace falta el paso 2 para autorizar. */
  dosPasos: boolean;
  /**
   * true = el aparato puede autorizar ya en el paso 1 (el F20 de Dinelco aprueba en el mismo segundo en
   * que contesta el paso 1; el paso 2 sólo entrega el resultado, lab 2026-12-01). Entonces nada después de
   * mandar el paso 1 se da por «no cobró» sin que el POS lo diga explícitamente.
   */
  paso1PuedeCobrar?: boolean;
  cuerpo: (s: SolicitudPos) => Record<string, any>;
  /** Clave de `config` con el timeout de respuesta (ms) y su valor por defecto. */
  timeoutClave: string;
  timeoutPorDefectoMs: number;
  /** Mayor monto (cantidad de dígitos del campo `monto`). */
  digitosMonto: number;
}

export interface DialectoRestDosPasos {
  id: string;
  nombre: string;
  empresa: string;
  puertoPorDefecto: number;
  facturaNroDigitos: number;
  advertencias?: string[];
  camposExtra?: CampoDriver[];
  rutas: Record<OperacionPos, RutaOperacionDialecto>;
  eco: { ruta: string; cuerpo: () => Record<string, any> };
  paso2: { ruta: string; cuerpo: (i: IntentoVista) => Record<string, any> };
  /** Nombres posibles de cada dato en la respuesta (se buscan sin distinguir mayúsculas). */
  nombres: Partial<Record<keyof DatosAprobacion | 'mensajeDisplay' | 'mensajeError' | 'bin' | 'nsu' | 'tipoPago', string[]>>;
  /** El mensaje de error dice que el aparato está ocupado con otra transacción. */
  esOcupado: (mensaje: string) => boolean;
  /** Medio según el emisor/tipo informado (null = no se sabe). */
  medioDe?: (issuerId?: string, tipoPago?: string) => MedioPosDetectado | undefined;
  /** Marca legible según el emisor o el nombre de la tarjeta. */
  marcaDe?: (issuerId?: string, nombreTarjeta?: string) => string | undefined;
  /** Recuperación tras SIN_RESPUESTA. Si no está, no se ofrece "Consultar". */
  consultar?: (d: DestinoPos, i: IntentoVista, ctx: CtxDriver, h: HerramientasDialecto) => Promise<ResultadoPos>;
  /** Anulación por API. Si no está, sólo existe la anulación manual. */
  anular?: (d: DestinoPos, i: IntentoVista, ctx: CtxDriver, h: HerramientasDialecto) => Promise<ResultadoPos>;
}

/** Lo que un dialecto puede reusar para armar `consultar`/`anular`. */
export interface HerramientasDialecto {
  pedir: (d: DestinoPos, ctx: CtxDriver, etapa: IntercambioPos['etapa'], metodo: 'GET' | 'POST', ruta: string,
    cuerpo: Record<string, any> | null, timeoutMs: number) => Promise<{ http: RespuestaHttp; intercambio: IntercambioPos; cuerpoEnviado: string | null }>;
  parsear: (texto: string | null) => any;
  leer: (json: any, nombres: string[] | undefined) => any;
  mensajeError: (json: any) => string | undefined;
  aprobacionDe: (json: any, montoPedido: number) => { aprobacion: DatosAprobacion; revisar: string[] };
  interpretarCobro: (http: RespuestaHttp, intercambio: IntercambioPos, montoPedido: number, cuerpoEnviado: string | null) => ResultadoPos;
}

const T_CONEXION_MS = 5000;
const T_ECO_MS = 10000;

/** JSON tolerante: null si no parsea. */
function parsear(texto: string | null): any {
  if (texto == null || texto === '') return null;
  try { return JSON.parse(texto); } catch { return null; }
}

/** Busca un campo por varios nombres, sin distinguir mayúsculas. */
function leer(json: any, nombres: string[] | undefined): any {
  if (!json || typeof json !== 'object' || !nombres) return undefined;
  const claves = Object.keys(json);
  for (const n of nombres) {
    const k = claves.find((c) => c.toLowerCase() === n.toLowerCase());
    if (k !== undefined && json[k] !== null && json[k] !== undefined && json[k] !== '') return json[k];
  }
  return undefined;
}

const aTexto = (v: any): string | undefined => (v === undefined || v === null ? undefined : String(v).trim() || undefined);
/**
 * Entero tolerante: 150000, "150000", "150.000" (miles), "150000.00" o "150000,00" (decimales).
 * Un punto o coma seguido de exactamente 3 dígitos es separador de miles; si no, decimal.
 */
export const aEntero = (v: any): number | undefined => {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : undefined;
  let t = String(v).trim();
  if (/^-?\d{1,3}([.,]\d{3})+$/.test(t)) t = t.replace(/[.,]/g, '');
  else t = t.replace(',', '.');
  const n = Number(t);
  return Number.isFinite(n) ? Math.round(n) : undefined;
};

/** Mensaje del POS que dice explícitamente que NO se aprobó. */
const NEGATIVO = /\bNO\s+APROBAD|DESAPROBAD|RECHAZAD|DENEGAD|INVALID|INSUFICIENT|DECLINAD|CANCELAD|ERROR|VENCID|BLOQUEAD|EXCEDID/i;
/** Mensaje del POS que dice que se aprobó (y no lo niega). */
const POSITIVO = /\bAPROBAD/i;

export function crearDriverRestDosPasos(dia: DialectoRestDosPasos): DriverPos {
  const nombres = dia.nombres;

  const mensajeError = (json: any): string | undefined => {
    const m = leer(json, nombres.mensajeError ?? ['message', 'mensaje', 'error']);
    if (Array.isArray(m)) return m.map(String).join(' · ');
    return aTexto(m);
  };

  const pedir: HerramientasDialecto['pedir'] = async (d, ctx, etapa, metodo, ruta, cuerpo, timeoutMs) => {
    const cuerpoEnviado = cuerpo == null ? null : JSON.stringify(cuerpo);
    const http = await ctx.http({
      host: d.host, puerto: d.puerto, metodo, ruta, cuerpo: cuerpoEnviado,
      timeoutConexionMs: Number(d.config?.['timeoutConexionMs']) || T_CONEXION_MS,
      timeoutRespuestaMs: timeoutMs,
    });
    const intercambio: IntercambioPos = {
      etapa, metodo, url: `http://${d.host}:${d.puerto}${ruta}`, request: cuerpoEnviado,
      status: http.status, respuesta: http.cuerpo, fase: http.fase, ms: http.ms, error: http.error,
    };
    return { http, intercambio, cuerpoEnviado };
  };

  const aprobacionDe = (json: any, montoPedido: number) => {
    const revisar: string[] = [];
    const nombreTarjeta = aTexto(leer(json, nombres.nombreTarjeta));
    const issuerId = aTexto(leer(json, nombres.issuerId))?.toUpperCase();
    const tipoPago = aTexto(leer(json, nombres.tipoPago));
    const nombreCliente = aTexto(leer(json, nombres.nombreCliente));
    const a: DatosAprobacion = {
      codigoAutorizacion: aTexto(leer(json, nombres.codigoAutorizacion)),
      numeroReferencia: aTexto(leer(json, nombres.numeroReferencia)),
      panEnmascarado: aTexto(leer(json, nombres.panEnmascarado)),
      nombreTarjeta: nombreTarjeta?.toUpperCase(),
      issuerId,
      cuotas: aEntero(leer(json, nombres.cuotas)),
      monto: aEntero(leer(json, nombres.monto)),
      terminal: aTexto(leer(json, nombres.terminal)),
      codigoComercio: aTexto(leer(json, nombres.codigoComercio)),
      nombreCliente: nombreCliente ? nombreCliente.charAt(0).toUpperCase() + '.' : undefined,
      saldo: aEntero(leer(json, nombres.saldo)),
    };
    a.medio = dia.medioDe?.(issuerId, tipoPago);
    a.marca = dia.marcaDe?.(issuerId, nombreTarjeta)?.toUpperCase();
    if (!a.codigoAutorizacion) revisar.push('EL POS NO INFORMÓ CÓDIGO DE AUTORIZACIÓN');
    if (a.monto !== undefined && a.monto !== montoPedido) revisar.push(`MONTO APROBADO ${a.monto} DISTINTO DEL PEDIDO ${montoPedido}`);
    return { aprobacion: a, revisar };
  };

  /** Interpreta la respuesta de un paso que autoriza (paso 2 o paso único). */
  const interpretarCobro = (http: RespuestaHttp, intercambio: IntercambioPos, montoPedido: number, cuerpoEnviado: string | null): ResultadoPos => {
    const base = { intercambios: [intercambio], cuerpoEnviado: cuerpoEnviado ?? undefined };
    if (http.fase === 'conexion') return { ...base, tipo: 'ERROR_ANTES_DE_ENVIAR', mensaje: 'No se pudo conectar con el POS' };
    if (http.fase === 'enviado') return { ...base, tipo: 'SIN_RESPUESTA', mensaje: 'El POS no respondió: puede haber cobrado' };
    const json = parsear(http.cuerpo);
    const status = http.status ?? 0;
    if (status >= 500) return { ...base, tipo: 'SIN_RESPUESTA', mensaje: mensajeError(json) || `El POS respondió ${status}` };
    if (status >= 400) {
      const m = mensajeError(json) || `El POS respondió ${status}`;
      if (dia.esOcupado(m)) return { ...base, tipo: 'OCUPADO', mensaje: 'El POS está ocupado con otra transacción' };
      return { ...base, tipo: 'RECHAZADO', mensaje: m };
    }
    if (!json || typeof json !== 'object') return { ...base, tipo: 'SIN_RESPUESTA', mensaje: 'Respuesta del POS ilegible: puede haber cobrado' };
    const display = aTexto(leer(json, nombres.mensajeDisplay));
    const { aprobacion, revisar } = aprobacionDe(json, montoPedido);
    const conCodigo = !!aprobacion.codigoAutorizacion;
    const negativo = !!display && NEGATIVO.test(display);
    const positivo = !!display && !negativo && POSITIVO.test(display);
    // Ante la duda, NUNCA "rechazado" (liberaría el POS para cobrar de nuevo) ni "aprobado" sin
    // evidencia: SIN_RESPUESTA, y lo resuelve una persona mirando el aparato.
    if (negativo && conCodigo) {
      return { ...base, tipo: 'SIN_RESPUESTA', mensaje: `El POS dijo «${display}» pero mandó código de autorización: verificá en el aparato` };
    }
    if (negativo) return { ...base, tipo: 'RECHAZADO', mensaje: display!.toUpperCase() };
    if (positivo) return { ...base, tipo: 'APROBADO', mensaje: display!.toUpperCase(), aprobacion, revisar };
    if (conCodigo) {
      const r = display ? [...revisar, `MENSAJE DEL POS NO CONFIRMA: ${display.toUpperCase()}`] : revisar;
      return { ...base, tipo: 'APROBADO', mensaje: 'APROBADA', aprobacion, revisar: r };
    }
    return { ...base, tipo: 'SIN_RESPUESTA', mensaje: display
      ? `El POS respondió «${display}» sin autorización: verificá en el aparato`
      : 'El POS respondió sin autorización ni mensaje: verificá en el aparato' };
  };

  const herramientas: HerramientasDialecto = { pedir, parsear, leer, mensajeError, aprobacionDe, interpretarCobro };

  const timeout = (d: DestinoPos, r: RutaOperacionDialecto) => Number(d.config?.[r.timeoutClave]) || r.timeoutPorDefectoMs;

  const capacidades = new Set<CapacidadPos>(['ECO', ...Object.keys(dia.rutas)]);
  if (dia.consultar) capacidades.add('CONSULTA');
  if (dia.anular) capacidades.add('ANULACION');

  const driver: DriverPos = {
    id: dia.id,
    nombre: dia.nombre,
    empresa: dia.empresa,
    puertoPorDefecto: dia.puertoPorDefecto,
    facturaNroDigitos: dia.facturaNroDigitos,
    advertencias: dia.advertencias ?? [],
    capacidades,
    campos: [
      ...CAMPOS_TIMEOUT(dia),
      ...(dia.camposExtra ?? []),
    ],

    esDosPasos(op) {
      return !!dia.rutas[op]?.dosPasos;
    },

    paso1PuedeCobrar(op) {
      return !!dia.rutas[op]?.paso1PuedeCobrar;
    },

    topeMonto(op) {
      const r = dia.rutas[op];
      return r ? Math.pow(10, r.digitosMonto) - 1 : 0;
    },

    async eco(d, ctx) {
      const { http, intercambio } = await pedir(d, ctx, 'ECO', 'POST', dia.eco.ruta, dia.eco.cuerpo(), T_ECO_MS);
      const base = { intercambios: [intercambio] };
      if (http.fase !== 'respuesta') return { ...base, tipo: 'ERROR_ANTES_DE_ENVIAR', mensaje: 'El POS no responde' };
      const json = parsear(http.cuerpo);
      // El F20 (Dinelco, app 1.3.2893) contesta el eco con HTTP 400 y {"status":"OK","mensaje":"POS conectado
      // correctamente"} (lab 2026-12-01). Manda el cuerpo, no el código.
      const estado = (aTexto(leer(json, ['status'])) ?? '').toUpperCase();
      if (estado === 'OK') return { ...base, tipo: 'APROBADO', mensaje: aTexto(leer(json, ['mensaje'])) || 'OK' };
      if ((http.status ?? 0) >= 400) {
        const m = mensajeError(json) || `El POS respondió ${http.status}`;
        return { ...base, tipo: dia.esOcupado(m) ? 'OCUPADO' : 'RECHAZADO', mensaje: m };
      }
      return { ...base, tipo: 'APROBADO', mensaje: aTexto(leer(json, ['mensaje', 'status'])) || 'OK' };
    },

    async iniciar(d, s, ctx) {
      const r = dia.rutas[s.operacion];
      if (!r) return { tipo: 'RECHAZADO', mensaje: `El POS no soporta la operación ${s.operacion}`, intercambios: [] };
      const { http, intercambio, cuerpoEnviado } = await pedir(d, ctx, 'PASO1', r.metodo, r.ruta, r.cuerpo(s), timeout(d, r));
      if (!r.dosPasos) return interpretarCobro(http, intercambio, s.monto, cuerpoEnviado);

      // Paso 1 de un dos-pasos. Si el POS sólo LEE la tarjeta (autoriza en el paso 2), un paso 1 perdido
      // no es un cobro posible (SIN_COBRO). Si puede autorizar ya acá (`paso1PuedeCobrar`), todo lo que no
      // sea un rechazo explícito queda SIN_RESPUESTA: lo resuelve alguien mirando el aparato.
      const base = { intercambios: [intercambio], cuerpoEnviado: cuerpoEnviado ?? undefined };
      const dudoso = (mensaje: string): ResultadoPos => ({ ...base, tipo: 'SIN_RESPUESTA', mensaje });
      if (http.fase === 'conexion') return { ...base, tipo: 'ERROR_ANTES_DE_ENVIAR', mensaje: 'No se pudo conectar con el POS' };
      if (http.fase === 'enviado') {
        if (r.paso1PuedeCobrar) return dudoso('El POS no devolvió el resultado: puede haber cobrado. Mirá el POS');
        return { ...base, tipo: 'SIN_COBRO', mensaje: 'El POS no devolvió la lectura de la tarjeta. No se cobró: si quedó esperando, cancelá en el POS' };
      }
      const json = parsear(http.cuerpo);
      const status = http.status ?? 0;
      // ≥ 500: el F20 contesta «RECHAZADA, VUELVA A INTENTAR» con 500 también después de aprobar.
      if (r.paso1PuedeCobrar && status >= 500) {
        return dudoso(`${mensajeError(json) || `El POS respondió ${status}`}: puede haber cobrado. Mirá el POS`);
      }
      if (status >= 400) {
        const m = mensajeError(json) || `El POS respondió ${status}`;
        if (dia.esOcupado(m)) return { ...base, tipo: 'OCUPADO', mensaje: 'El POS está ocupado con otra transacción' };
        return { ...base, tipo: 'RECHAZADO', mensaje: m };
      }
      const bin = aTexto(leer(json, nombres.bin ?? ['bin']));
      const nsu = aTexto(leer(json, nombres.nsu ?? ['nsu']));
      if (bin && nsu) return { ...base, tipo: 'REQUIERE_PASO2', bin, nsu };
      const display = aTexto(leer(json, nombres.mensajeDisplay));
      if (r.paso1PuedeCobrar) return dudoso(`El POS respondió sin la lectura de la tarjeta${display ? ` («${display.toUpperCase()}»)` : ''}: puede haber cobrado. Mirá el POS`);
      return { ...base, tipo: 'SIN_COBRO', mensaje: display?.toUpperCase() || 'El POS no devolvió la lectura de la tarjeta. No se cobró' };
    },

    async continuar(d, i, ctx) {
      const espera = Number(d.config?.['reintentoOcupadoMs']) || 30000;
      const t0 = ctx.ahora();
      const intercambios: IntercambioPos[] = [];
      const ruta = dia.rutas[i.operacion];
      const tResp = ruta ? timeout(d, ruta) : 75000;
      // Mismo body en cada reintento (se guarda para poder reenviarlo idéntico).
      const cuerpo = dia.paso2.cuerpo(i);
      for (;;) {
        const { http, intercambio, cuerpoEnviado } = await pedir(d, ctx, 'PASO2', 'POST', dia.paso2.ruta, cuerpo, tResp);
        intercambios.push(intercambio);
        const r = interpretarCobro(http, intercambio, i.monto, cuerpoEnviado);
        // «Ya existe una transacción en proceso» en el paso 2 es un estado transitorio del aparato
        // (laboratorio Bancard #4): no llegó al autorizador, se reintenta.
        if (r.tipo === 'OCUPADO' && ctx.ahora() - t0 < espera) { await ctx.dormir(1000); continue; }
        if (r.tipo === 'OCUPADO') {
          // Agotado el reintento, no sabemos si quedó procesando el nuestro: conservador.
          return { ...r, tipo: 'SIN_RESPUESTA', mensaje: 'El POS siguió ocupado: verificá en el aparato si cobró', intercambios };
        }
        // Si el paso 1 ya pudo cobrar, ni un «rechazo» ni no poder conectar en el paso 2 prueban que no
        // haya cobro (p. ej. la WiFi se cortó un segundo entre los dos pasos).
        if (r.tipo === 'ERROR_ANTES_DE_ENVIAR' && ruta?.paso1PuedeCobrar) {
          return { ...r, tipo: 'SIN_RESPUESTA', mensaje: 'No se pudo hablar con el POS después de leer la tarjeta: puede haber cobrado. Mirá el POS', intercambios };
        }
        if (r.tipo === 'RECHAZADO' && ruta?.paso1PuedeCobrar) {
          return { ...r, tipo: 'SIN_RESPUESTA', mensaje: `El POS dijo «${r.mensaje}» después de leer la tarjeta: puede haber cobrado. Mirá el POS`, intercambios };
        }
        return { ...r, intercambios };
      }
    },
  };

  if (dia.consultar) driver.consultar = (d, i, ctx) => dia.consultar!(d, i, ctx, herramientas);
  if (dia.anular) driver.anular = (d, i, ctx) => dia.anular!(d, i, ctx, herramientas);
  return driver;
}

function CAMPOS_TIMEOUT(dia: DialectoRestDosPasos): CampoDriver[] {
  const vistos = new Set<string>();
  const campos: CampoDriver[] = [];
  for (const r of Object.values(dia.rutas)) {
    if (vistos.has(r.timeoutClave)) continue;
    vistos.add(r.timeoutClave);
    campos.push({
      clave: r.timeoutClave, etiqueta: ETIQUETA_TIMEOUT[r.timeoutClave] ?? r.timeoutClave, tipo: 'numero',
      porDefecto: r.timeoutPorDefectoMs, avanzado: true, ayuda: 'Milisegundos',
    });
  }
  campos.push({ clave: 'timeoutConexionMs', etiqueta: 'Tiempo para conectar', tipo: 'numero', porDefecto: T_CONEXION_MS, avanzado: true, ayuda: 'Milisegundos' });
  campos.push({ clave: 'reintentoOcupadoMs', etiqueta: 'Reintentar si el POS está ocupado', tipo: 'numero', porDefecto: 30000, avanzado: true, ayuda: 'Milisegundos' });
  return campos;
}

const ETIQUETA_TIMEOUT: Record<string, string> = {
  timeoutTarjetaMs: 'Espera de tarjeta',
  timeoutQrMs: 'Espera de QR',
  timeoutQrSipMs: 'Espera de QR SIP',
  timeoutOtrosMs: 'Espera de otras operaciones',
};
