/**
 * Bancard — Caja POS Android 2.0, doc «ICP-Integración CAJA POS - Android 2.0» v1.9 (10/06/2025),
 * API 1.5.0. Puerto 3000 (sólo con la app de integración en primer plano), HTTP plano, JSON.
 *
 * Verificado en el laboratorio del 2026-11-14 (`frc-cicd/integracion-pos-api/02-resultados-laboratorio.md`):
 * eco, paso 1 → `{bin(10, relleno 0000), nsu(6)}`, rechazo = 400 con `message`, «Ya existe una
 * transaccion en proceso» transitorio, consulta con guion. NO verificado: una respuesta APROBADA
 * (las tarjetas de prueba no aprobaban), la consulta con resultados, la anulación y el QR.
 */
import { DatosAprobacion } from '../../tipos';
import { crearDriverRestDosPasos, DialectoRestDosPasos, RutaOperacionDialecto } from '../rest-dos-pasos.driver';
import { esMensajeOcupado, marcaPorEmisor, medioPorEmisor } from './comun';

const tarjeta = (cuerpo: RutaOperacionDialecto['cuerpo']): RutaOperacionDialecto =>
  ({ metodo: 'POST', ruta: '/pos/venta-ux', dosPasos: true, cuerpo, timeoutClave: 'timeoutTarjetaMs', timeoutPorDefectoMs: 90000, digitosMonto: 9 });

export const DIALECTO_BANCARD_CAJAPOS_A2: DialectoRestDosPasos = {
  id: 'BANCARD_CAJAPOS_A2_V1',
  nombre: 'Bancard · Caja POS Android 2.0',
  empresa: 'Bancard',
  puertoPorDefecto: 3000,
  facturaNroDigitos: 10,
  advertencias: [
    'La API responde sólo con la app de integración en primer plano en el POS.',
    'Aprobación, consulta, anulación y QR todavía no se vieron funcionar contra el POS de prueba.',
  ],
  rutas: {
    TARJETA_CONTADO: tarjeta((s) => ({ facturaNro: Number(s.facturaNro), monto: s.monto })),
    TARJETA_CUOTAS: tarjeta((s) => ({ facturaNro: Number(s.facturaNro), monto: s.monto, cuotas: Number(s.parametros?.['cuotas']), plan: 0 })),
    QR: { metodo: 'POST', ruta: '/pos/venta-qr', dosPasos: false, timeoutClave: 'timeoutQrMs', timeoutPorDefectoMs: 210000, digitosMonto: 9,
      cuerpo: (s) => ({ facturaNro: Number(s.facturaNro), monto: s.monto }) },
  },
  eco: { ruta: '/pos/eco', cuerpo: () => ({ eco: 1 }) },
  paso2: { ruta: '/pos/descuento', cuerpo: (i) => ({ bin: String(i.bin), nsu: String(i.nsu), monto: i.monto }) },
  nombres: {
    bin: ['bin'], nsu: ['nsu'],
    codigoAutorizacion: ['codigoAutorizacion', 'codAutorizacion'],
    numeroReferencia: ['nroBoleta', 'boleta', 'nroReferencia'],
    // Bancard devuelve sólo los últimos 4.
    panEnmascarado: ['pan'],
    nombreTarjeta: ['nombreTarjeta', 'tarjeta'],
    issuerId: ['issuerId', 'emisor'],
    cuotas: ['cuotas'],
    monto: ['monto'],
    // Bancard no informa la terminal (no se coteja).
    terminal: ['terminal'],
    codigoComercio: ['codigoComercio', 'comercio'],
    nombreCliente: ['nombreCliente'],
    mensajeDisplay: ['mensajeDisplay'],
  },
  esOcupado: esMensajeOcupado,
  medioDe: medioPorEmisor,
  marcaDe: marcaPorEmisor,

  /**
   * Reenviar el paso 2 en Bancard NO recupera («Peticion no corresponde al proceso», lab #8).
   * Se consulta la lista de aprobadas y se busca por monto. Como la lista no trae `facturaNro`,
   * una coincidencia necesita confirmación de un humano.
   */
  async consultar(d, i, ctx, h) {
    const { http, intercambio } = await h.pedir(d, ctx, 'CONSULTA', 'POST', '/pos/consulta-anulacion', { nroBoleta: '', cantRegistro: 10 }, 30000);
    const base = { intercambios: [intercambio] };
    if (http.fase !== 'respuesta') return { ...base, tipo: 'SIN_RESPUESTA', mensaje: 'El POS no respondió la consulta' };
    const json = h.parsear(http.cuerpo);
    if ((http.status ?? 0) >= 400) {
      const m = h.mensajeError(json) || `El POS respondió ${http.status}`;
      if (/NO SE ENCONTR/i.test(m)) return { ...base, tipo: 'NO_ENCONTRADO', mensaje: m.toUpperCase() };
      return { ...base, tipo: 'SIN_RESPUESTA', mensaje: m };
    }
    const lista: any[] = Array.isArray(json) ? json
      : (Object.values(json || {}).find((v) => Array.isArray(v)) as any[] | undefined) ?? [];
    // Una boleta que ya es de otro cobro registrado NO puede ser la de éste (dos clientes con el mismo monto).
    const usadas = new Set((i.referenciasExcluidas ?? []).map(String));
    const coinciden = lista.filter((x) => Number(h.leer(x, ['monto'])) === i.monto
      && !usadas.has(String(h.leer(x, ['nroBoleta', 'boleta', 'nroReferencia']) ?? '')));
    if (coinciden.length === 0) return { ...base, tipo: 'NO_ENCONTRADO', mensaje: 'EL POS NO TIENE UNA VENTA APROBADA POR ESE MONTO' };
    if (coinciden.length > 1) return { ...base, tipo: 'SIN_RESPUESTA', mensaje: `Hay ${coinciden.length} ventas aprobadas por ese monto: verificá en el POS` };
    const { aprobacion, revisar } = h.aprobacionDe(coinciden[0], i.monto);
    return { ...base, tipo: 'APROBADO', mensaje: 'ENCONTRADA EN LA CONSULTA DEL POS', aprobacion: aprobacion as DatosAprobacion,
      revisar: [...revisar, 'RECUPERADA POR CONSULTA (SIN NÚMERO DE FACTURA): CONFIRMAR'], requiereConfirmacion: true };
  },

  async anular(d, i, ctx, h) {
    if (!i.numeroReferencia) return { tipo: 'RECHAZADO', mensaje: 'El cobro no tiene número de boleta para anular', intercambios: [] };
    const { http, intercambio } = await h.pedir(d, ctx, 'ANULACION', 'POST', '/pos/anulacion', { nroBoleta: i.numeroReferencia }, 90000);
    const base = { intercambios: [intercambio] };
    if (http.fase === 'conexion') return { ...base, tipo: 'ERROR_ANTES_DE_ENVIAR', mensaje: 'No se pudo conectar con el POS' };
    if (http.fase === 'enviado') return { ...base, tipo: 'SIN_RESPUESTA', mensaje: 'El POS no respondió: verificá en el aparato si anuló' };
    const json = h.parsear(http.cuerpo);
    if ((http.status ?? 0) >= 400) {
      const m = h.mensajeError(json) || `El POS respondió ${http.status}`;
      return { ...base, tipo: esMensajeOcupado(m) ? 'OCUPADO' : 'RECHAZADO', mensaje: m };
    }
    return { ...base, tipo: 'APROBADO', mensaje: 'ANULADA' };
  },
};

export const driverBancardCajaPosA2 = crearDriverRestDosPasos(DIALECTO_BANCARD_CAJAPOS_A2);
