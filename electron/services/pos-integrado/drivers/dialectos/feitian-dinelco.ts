/**
 * Dinelco (Bepsa) — API REST «Feitian», manual de integración 1.0.6 (06/11/2026) + respuesta de
 * Bepsa del 13/11/2026. Puerto 9000, HTTP plano, JSON, sin autenticación, sólo guaraníes.
 *
 * ⚠️ SIN CAPTURAS REALES TODAVÍA: el POS de prueba (F20) está sólo en LTE. Este dialecto sale del
 * manual, que trae ejemplos con JSON inválido; la lectura es tolerante a propósito.
 */
import { crearDriverRestDosPasos, DialectoRestDosPasos, RutaOperacionDialecto } from '../rest-dos-pasos.driver';
import { esMensajeOcupado, marcaPorEmisor, medioPorEmisor } from './comun';

const fn = (f: string) => Number(f); // facturaNro: int(15) en el manual; 13 dígitos entran en un number.

const tarjeta = (ruta: string, cuerpo: RutaOperacionDialecto['cuerpo']): RutaOperacionDialecto =>
  // paso1PuedeCobrar: el F20 aprueba al contestar el paso 1 (lab 2026-12-01, intentos #10, #13 y #14).
  ({ metodo: 'POST', ruta, dosPasos: true, paso1PuedeCobrar: true, cuerpo, timeoutClave: 'timeoutTarjetaMs', timeoutPorDefectoMs: 75000, digitosMonto: 12 });
const qr = (ruta: string, clave = 'timeoutQrMs', ms = 210000, extra?: (p: any) => any): RutaOperacionDialecto =>
  ({ metodo: 'POST', ruta, dosPasos: false, timeoutClave: clave, timeoutPorDefectoMs: ms, digitosMonto: 12,
    cuerpo: (s) => ({ facturaNro: fn(s.facturaNro), monto: s.monto, ...(extra ? extra(s.parametros || {}) : {}) }) });
const unPaso = (ruta: string, digitos: number, extra: (p: any) => any): RutaOperacionDialecto =>
  ({ metodo: 'POST', ruta, dosPasos: false, timeoutClave: 'timeoutOtrosMs', timeoutPorDefectoMs: 75000, digitosMonto: digitos,
    cuerpo: (s) => ({ facturaNro: fn(s.facturaNro), ...extra(s.parametros || {}), monto: s.monto }) });

export const DIALECTO_FEITIAN_DINELCO: DialectoRestDosPasos = {
  id: 'FEITIAN_DINELCO_V1',
  nombre: 'Dinelco · API Feitian',
  empresa: 'Bepsa / Red Dinelco',
  puertoPorDefecto: 9000,
  facturaNroDigitos: 13,
  // Tarjeta al contado probada contra un F20 real (app 1.3.2893) el 2026-12-01; lo demás sale del manual.
  advertencias: ['Tarjeta al contado probada contra un POS Dinelco real; las demás operaciones siguen el manual 1.0.6.'],
  rutas: {
    TARJETA_CONTADO: tarjeta('/pos/venta/contado', (s) => ({ facturaNro: fn(s.facturaNro), monto: s.monto })),
    TARJETA_CUOTAS: tarjeta('/pos/venta/cuotas', (s) => ({ facturaNro: fn(s.facturaNro), monto: s.monto, cuotas: Number(s.parametros?.['cuotas']) })),
    QR: qr('/pos/venta/qr'),
    QR_CREDITO: qr('/pos/venta/qr-din'),
    QR_DEBITO_SIP: qr('/pos/venta/qr-sip', 'timeoutQrSipMs', 330000),
    QR_PIX: qr('/pos/venta/qr-pix', 'timeoutQrMs', 210000, (p) => ({ pixCpf: p.pixCpf ? String(p.pixCpf) : '' })),
    QR_ARGENTINA: qr('/pos/venta/qr-arg'),
    BILLETERA_PERSONAL: unPaso('/pos/billetera/personal', 9, (p) => ({ celular: String(p.celular || '') })),
    BILLETERA_CLARO: unPaso('/pos/billetera/claro', 9, (p) => ({ celular: String(p.celular || '') })),
    SPI: unPaso('/pos/spi/compra', 12, (p) => ({ alias: String(p.alias || '') })),
    PUNTOS_CANJE: unPaso('/pos/puntos/canje', 12, () => ({})),
    ADELANTO: unPaso('/pos/adelanto', 12, () => ({ cuotas: 0, opcion: 2 })),
  },
  eco: { ruta: '/pos/eco', cuerpo: () => ({ eco: 1 }) },
  // bin y nsu SIEMPRE como string, tal cual llegaron (con ceros a la izquierda). Confirmado por Bepsa.
  paso2: { ruta: '/pos/descuento', cuerpo: (i) => ({ bin: String(i.bin), nsu: String(i.nsu), monto: i.monto }) },
  nombres: {
    bin: ['bin'], nsu: ['nsu'],
    codigoAutorizacion: ['codigoAutorizacion'],
    numeroReferencia: ['nroReferencia', 'numeroReferencia'],
    panEnmascarado: ['pan', 'card'],
    nombreTarjeta: ['nombreTarjeta'],
    issuerId: ['issuerId'],
    // El manual dice `cuotas`; en Adelanto sigue con `Cuota`.
    cuotas: ['cuotas', 'cuota'],
    monto: ['monto'],
    terminal: ['terminal'],
    codigoComercio: ['codigoComercio'],
    nombreCliente: ['nombreCliente'],
    saldo: ['saldo'],
    mensajeDisplay: ['mensajeDisplay'],
    tipoPago: ['paymentTypeId'],
  },
  esOcupado: esMensajeOcupado,
  medioDe: medioPorEmisor,
  marcaDe: marcaPorEmisor,

  /**
   * Bepsa: «se reenvía el mismo body; si la transacción ya existe, el POS devuelve el resultado
   * final». Se reenvía el último paso enviado (duda 1 abierta: cuál de los dos).
   */
  async consultar(d, i, ctx, h) {
    // Sólo se reenvía el paso 2 (la confirmación de un pedido que el POS ya leyó: si no existe, el
    // POS lo rechaza). Reenviar una operación de un paso (QR, billetera…) que el POS no registró
    // sería INICIAR UN COBRO NUEVO: eso no se hace hasta que Bepsa confirme cómo responde (duda 1).
    const rutaOp = DIALECTO_FEITIAN_DINELCO.rutas[i.operacion];
    // Un intento interrumpido entre el paso 1 y el 2 tiene bin/nsu pero no el cuerpo guardado: se arma igual.
    const cuerpo = i.cuerpoPaso2
      ? h.parsear(i.cuerpoPaso2)
      : (rutaOp?.dosPasos && i.bin && i.nsu ? DIALECTO_FEITIAN_DINELCO.paso2.cuerpo(i) : null);
    if (!cuerpo) {
      return { tipo: 'NO_ENCONTRADO', mensaje: 'Esta operación no se puede consultar sin riesgo de cobrar de nuevo: verificá en la pantalla o el reporte del POS', intercambios: [] };
    }
    const { http, intercambio, cuerpoEnviado } = await h.pedir(d, ctx, 'CONSULTA', 'POST', '/pos/descuento', cuerpo, 75000);
    const r = h.interpretarCobro(http, intercambio, i.monto, cuerpoEnviado);
    if (r.tipo === 'OCUPADO') return { ...r, tipo: 'SIN_RESPUESTA', mensaje: 'El POS sigue ocupado' };
    // El F20 ya aprobó en el paso 1: un «rechazo» al reenviar el paso 2 (p. ej. «ya procesada») no
    // prueba que no haya cobro. No cierra el intento.
    if (r.tipo === 'RECHAZADO' && rutaOp?.paso1PuedeCobrar) {
      return { ...r, tipo: 'SIN_RESPUESTA', mensaje: `El POS respondió «${r.mensaje}»: no confirma ni descarta el cobro. Mirá el reporte del POS` };
    }
    return r;
  },
};

export const driverFeitianDinelco = crearDriverRestDosPasos(DIALECTO_FEITIAN_DINELCO);
