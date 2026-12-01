/**
 * Simulador de POS integrado (dialectos Feitian/Dinelco y Bancard Caja POS A2).
 *
 * Dos usos:
 *  1. Tests: `crearSimuladorPos({ dialecto })` levanta un servidor en un puerto libre y permite
 *     encolar el comportamiento de cada pedido (`sim.proximos.paso1.push('rechazar')`).
 *  2. Probar la UI sin el aparato:
 *       npm run pos:simulador -- --dialecto feitian --puerto 9000 [--modo aprobar|rechazar|ocupado|colgar|cortar]
 *     y en la máquina POS poner host 127.0.0.1 (permitido con la app sin empaquetar).
 *
 * Las respuestas de Bancard copian las capturas reales del laboratorio (2026-11-14). Las de
 * Dinelco salen del manual 1.0.6 (corregido: el manual trae JSON inválido).
 */
import * as http from 'http';
import { AddressInfo } from 'net';

export type Dialecto = 'feitian' | 'bancard';
export type Comportamiento =
  | 'aprobar' | 'rechazar' | 'rechazar200' | 'ocupado' | 'colgar' | 'cortar' | 'jsonRoto'
  | 'sinCampos' | 'sinNada' | 'montoDistinto' | 'cuotaMayuscula' | 'error500' | 'noEncontrado'
  | 'noAprobada' | 'noAprobadaConCodigo' | 'procesandoConCodigo' | 'procesandoSinCodigo' | 'sinRed' | 'rechazar400';

export interface LlamadaSim { metodo: string; ruta: string; cuerpo: any; t: number }

export interface SimuladorPos {
  puerto: number;
  dialecto: Dialecto;
  llamadas: LlamadaSim[];
  /** Comportamiento de los próximos pedidos (se consume uno por pedido); vacío = `modo`. */
  proximos: { paso1: Comportamiento[]; paso2: Comportamiento[]; unPaso: Comportamiento[]; consulta: Comportamiento[]; anulacion: Comportamiento[]; eco: Comportamiento[] };
  modo: Comportamiento;
  demoraMs: number;
  /** Transacciones aprobadas (para la consulta / recuperación). */
  aprobadas: Array<{ facturaNro: string; monto: number; boleta: string; autorizacion: string; cuerpoPaso2?: string }>;
  cerrar: () => Promise<void>;
}

let seq = 100;

// Forma de la aprobación real del F20 (lab 2026-12-01): HTTP 202, comercio con ceros a la izquierda,
// «TRANSACCION APROBADA», titular recortado por el propio POS.
function aprobacionFeitian(monto: number, extra: Record<string, any> = {}) {
  seq++;
  return {
    codigoAutorizacion: String(575800 + seq).slice(-6),
    nroReferencia: String(574600394500 + seq),
    codigoComercio: '000000000100471',
    nombreTarjeta: 'VISA - PREPAGA - BANCO CONTINENTAL',
    pan: '445653*******1005',
    mensajeDisplay: 'TRANSACCION APROBADA',
    monto,
    nombreCliente: 'Prueba/Tarjeta',
    terminal: '60309772',
    issuerId: 'VS',
    cuotas: 0,
    ...extra,
  };
}

function aprobacionBancard(monto: number, extra: Record<string, any> = {}) {
  seq++;
  return { codigoAutorizacion: String(123400 + seq).slice(-6), nroBoleta: String(9000 + seq), pan: '1005', issuerId: 'VC', nombreTarjeta: 'VISA', monto, mensajeDisplay: 'APROBADA', cuotas: 0, ...extra };
}

export function crearSimuladorPos(opts: { dialecto: Dialecto; puerto?: number; modo?: Comportamiento; demoraMs?: number }): Promise<SimuladorPos> {
  const sim: SimuladorPos = {
    puerto: 0, dialecto: opts.dialecto, llamadas: [], modo: opts.modo ?? 'aprobar', demoraMs: opts.demoraMs ?? 0,
    proximos: { paso1: [], paso2: [], unPaso: [], consulta: [], anulacion: [], eco: [] },
    aprobadas: [], cerrar: async () => undefined,
  };
  const pendientes = new Map<string, { facturaNro: string; monto: number; bin: string; extra: any }>(); // nsu → paso 1

  const server = http.createServer((req, res) => {
    const partes: Buffer[] = [];
    req.on('data', (c) => partes.push(c));
    req.on('end', async () => {
      const texto = Buffer.concat(partes).toString('utf8');
      let cuerpo: any = null;
      try { cuerpo = texto ? JSON.parse(texto) : null; } catch { cuerpo = texto; }
      const ruta = (req.url || '').split('?')[0];
      sim.llamadas.push({ metodo: req.method || '', ruta, cuerpo, t: Date.now() });

      const enviar = (status: number, body: any) => {
        const s = typeof body === 'string' ? body : JSON.stringify(body);
        res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s) });
        res.end(s);
      };
      const error400 = (message: string) => enviar(400, { error: 'Bad Request', message, statusCode: 400 });
      const tomar = (cola: Comportamiento[]) => cola.shift() ?? sim.modo;
      if (sim.demoraMs) await new Promise((r) => setTimeout(r, sim.demoraMs));

      const comun = (c: Comportamiento): boolean => {
        if (c === 'colgar') { /* no responde nunca */ return true; }
        if (c === 'cortar') { req.socket.destroy(); return true; }
        if (c === 'jsonRoto') { enviar(200, '{"codigoAutorizacion": "1234'); return true; }
        if (c === 'error500') { enviar(500, { statusCode: 500, error: 'Internal Server Error', message: 'Error interno' }); return true; }
        if (c === 'ocupado') { error400(sim.dialecto === 'bancard' ? 'Ya existe una transaccion en proceso' : 'Ya existe una transacción en proceso'); return true; }
        return false;
      };

      // ── eco
      if (ruta === '/pos/eco') {
        const c = tomar(sim.proximos.eco);
        if (c === 'ocupado') return error400('Ya existe una transaccion en proceso');
        if (comun(c)) return;
        // El F20 real contesta el eco con HTTP 400 y status OK en el cuerpo (lab 2026-12-01).
        return sim.dialecto === 'feitian'
          ? enviar(400, { eco: cuerpo?.eco ?? 1, status: 'OK', mensaje: 'POS conectado correctamente' })
          : enviar(200, { eco: 1 });
      }

      // ── paso 1 de tarjeta
      const esPaso1 = sim.dialecto === 'feitian' ? (ruta === '/pos/venta/contado' || ruta === '/pos/venta/cuotas') : ruta === '/pos/venta-ux';
      if (esPaso1) {
        const c = tomar(sim.proximos.paso1);
        if (comun(c)) return;
        // El F20 real: tarjeta no pasada a tiempo, sin papel o sin red → 500 con este mensaje (lab 2026-12-01).
        if (c === 'rechazar400') return error400('TARJETA NO LEIDA');
        if (c === 'rechazar') return sim.dialecto === 'feitian'
          ? enviar(500, { statusCode: 500, error: 'error', message: 'RECHAZADA, VUELVA A INTENTAR' })
          : error400('TARJETA NO LEIDA');
        if (c === 'sinNada') return enviar(200, {});
        if (ruta.endsWith('cuotas') && Number(cuerpo?.cuotas) === 1) return error400('CANTIDAD DE CUOTAS INVALIDA');
        seq++;
        const nsu = String(seq).padStart(6, '0');
        const bin = sim.dialecto === 'bancard' ? '4456530000' : '00445653';
        pendientes.set(nsu, { facturaNro: String(cuerpo?.facturaNro), monto: Number(cuerpo?.monto), bin, extra: { cuotas: Number(cuerpo?.cuotas || 0) } });
        return enviar(sim.dialecto === 'feitian' ? 202 : 200, { bin, nsu });
      }

      // ── paso 2
      if (ruta === '/pos/descuento') {
        const c = tomar(sim.proximos.paso2);
        // Reenvío de un paso 2 ya aprobado (recuperación Dinelco): devuelve el resultado final.
        const previa = sim.aprobadas.find((a) => a.cuerpoPaso2 === texto);
        if (previa && sim.dialecto === 'feitian' && c !== 'colgar' && c !== 'cortar') {
          return enviar(200, aprobacionFeitian(previa.monto, { codigoAutorizacion: previa.autorizacion, nroReferencia: previa.boleta }));
        }
        if (comun(c)) {
          if (c === 'colgar' || c === 'cortar') {
            // El POS igual completa contra el autorizador (lab Bancard #9).
            const p = pendientes.get(String(cuerpo?.nsu));
            if (p) sim.aprobadas.push({ facturaNro: p.facturaNro, monto: p.monto, boleta: String(9000 + ++seq), autorizacion: String(123400 + seq).slice(-6), cuerpoPaso2: texto });
          }
          return;
        }
        const p = pendientes.get(String(cuerpo?.nsu));
        if (!p) return error400('Peticion no corresponde al proceso');
        // Estricto a propósito (el POS real acepta menor por promociones; Gourmet manda siempre el mismo):
        // un driver que mande otro bin, un número en vez de string u otro monto no pasa.
        if (typeof cuerpo?.bin !== 'string' || cuerpo.bin !== p.bin || typeof cuerpo?.nsu !== 'string') return error400('BIN/NSU INVALIDO');
        if (Number(cuerpo?.monto) !== p.monto) return error400('MONTO INVALIDO');
        pendientes.delete(String(cuerpo?.nsu));
        if (c === 'rechazar') return error400('TRANSACCION INVALIDA');
        // El F20 sin datos móviles: el paso 2 contesta 500 «RECHAZADA, VUELVA A INTENTAR» (lab 2026-12-01).
        if (c === 'sinRed') return enviar(500, { statusCode: 500, error: 'error', message: 'RECHAZADA, VUELVA A INTENTAR' });
        if (c === 'rechazar200') return enviar(200, { mensajeDisplay: 'FONDOS INSUFICIENTES', monto: p.monto });
        if (c === 'noAprobada') return enviar(200, { mensajeDisplay: 'TRANSACCION NO APROBADA', monto: p.monto });
        if (c === 'noAprobadaConCodigo') return enviar(200, { mensajeDisplay: 'NO APROBADA', codigoAutorizacion: '111111', monto: p.monto });
        if (c === 'procesandoConCodigo') return enviar(200, { mensajeDisplay: 'RETIRE LA TARJETA', codigoAutorizacion: '222222', nroReferencia: '1', monto: p.monto });
        if (c === 'procesandoSinCodigo') return enviar(200, { mensajeDisplay: 'PROCESANDO', monto: p.monto });
        if (c === 'sinNada') return enviar(200, {});
        const extra: any = { cuotas: p.extra.cuotas };
        if (c === 'sinCampos') return enviar(200, { mensajeDisplay: 'APROBADA' });
        if (c === 'montoDistinto') extra.monto = p.monto - 1;
        if (c === 'cuotaMayuscula') { extra.cuotas = undefined; extra.Cuota = p.extra.cuotas || 3; }
        const r = sim.dialecto === 'feitian' ? aprobacionFeitian(Number(cuerpo.monto), extra) : aprobacionBancard(Number(cuerpo.monto), extra);
        sim.aprobadas.push({ facturaNro: p.facturaNro, monto: Number(cuerpo.monto), boleta: String((r as any).nroReferencia ?? (r as any).nroBoleta), autorizacion: (r as any).codigoAutorizacion, cuerpoPaso2: texto });
        return enviar(sim.dialecto === 'feitian' ? 202 : 200, r);
      }

      // ── consulta Bancard
      if (ruta === '/pos/consulta-anulacion') {
        const c = tomar(sim.proximos.consulta);
        if (comun(c)) return;
        if (c === 'noEncontrado' || sim.aprobadas.length === 0) return error400('J011 NO SE ENCONTRO TRANSACCION A ANULAR');
        return enviar(200, { transacciones: sim.aprobadas.map((a) => ({ nroBoleta: a.boleta, monto: a.monto, codigoAutorizacion: a.autorizacion, pan: '1005', issuerId: 'VC' })) });
      }

      // ── anulación Bancard
      if (ruta === '/pos/anulacion') {
        const c = tomar(sim.proximos.anulacion);
        if (comun(c)) return;
        const i = sim.aprobadas.findIndex((a) => a.boleta === String(cuerpo?.nroBoleta));
        if (i < 0 || c === 'rechazar') return error400('J011 NO SE ENCONTRO TRANSACCION A ANULAR');
        sim.aprobadas.splice(i, 1);
        return enviar(200, { mensaje: 'ANULACION APROBADA', nroBoleta: cuerpo.nroBoleta });
      }

      // ── operaciones de un paso (QR, billeteras, SPI, puntos, adelanto)
      if (ruta.startsWith('/pos/')) {
        const c = tomar(sim.proximos.unPaso);
        if (comun(c)) {
          if (c === 'colgar' || c === 'cortar') sim.aprobadas.push({ facturaNro: String(cuerpo?.facturaNro), monto: Number(cuerpo?.monto), boleta: String(9000 + ++seq), autorizacion: '999999', cuerpoPaso2: texto });
          return;
        }
        // Reenvío del mismo body (recuperación Dinelco).
        const previa = sim.aprobadas.find((a) => a.cuerpoPaso2 === texto);
        if (previa) return enviar(200, aprobacionFeitian(previa.monto, { codigoAutorizacion: previa.autorizacion, nroReferencia: previa.boleta }));
        if (c === 'rechazar') return error400('PAGO NO REALIZADO');
        const monto = Number(cuerpo?.monto);
        const qr = ruta.includes('qr');
        const r = sim.dialecto === 'feitian'
          ? aprobacionFeitian(monto, qr ? { issuerId: 'QD', paymentTypeId: '02', nombreTarjeta: ' QR DEBITO CONTINENTAL', pan: undefined, card: '202000******0000' } : { issuerId: ruta.includes('billetera') ? 'BP' : 'SP', nombreTarjeta: undefined })
          : aprobacionBancard(monto, { issuerId: 'QD' });
        sim.aprobadas.push({ facturaNro: String(cuerpo?.facturaNro), monto, boleta: String((r as any).nroReferencia ?? (r as any).nroBoleta), autorizacion: (r as any).codigoAutorizacion, cuerpoPaso2: texto });
        return enviar(200, r);
      }

      enviar(404, { statusCode: 404, message: 'OPERACIÓN NO SOPORTADA' });
    });
  });

  return new Promise((resolve) => {
    server.listen(opts.puerto ?? 0, '127.0.0.1', () => {
      sim.puerto = (server.address() as AddressInfo).port;
      sim.cerrar = () => new Promise<void>((r) => { (server as any).closeAllConnections?.(); server.close(() => r()); });
      resolve(sim);
    });
  });
}

// ── CLI
if (require.main === module) {
  const args = process.argv.slice(2);
  const val = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
  const dialecto = (val('dialecto') as Dialecto) || 'feitian';
  const puerto = Number(val('puerto')) || (dialecto === 'feitian' ? 9000 : 3000);
  const modo = (val('modo') as Comportamiento) || 'aprobar';
  const demoraMs = Number(val('demora')) || 3000;
  crearSimuladorPos({ dialecto, puerto, modo, demoraMs }).then((s) => {
    console.log(`[pos-simulador] ${dialecto} en http://127.0.0.1:${s.puerto} · modo=${modo} · demora=${demoraMs} ms`);
    console.log('  Cambiá el modo escribiendo uno de: aprobar rechazar rechazar200 ocupado colgar cortar jsonRoto + Enter');
    console.log('  Sólo para el próximo pedido de un paso: <paso>:<modo>, ej. paso2:colgar (pasos: eco paso1 paso2 unPaso consulta anulacion)');
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => {
      for (const linea of String(d).split('\n').map((x) => x.trim()).filter(Boolean)) {
        const [a, b] = linea.split(':');
        if (b) {
          const cola = (s.proximos as Record<string, Comportamiento[]>)[a];
          if (!cola) { console.log(`  paso desconocido: ${a}`); continue; }
          cola.push(b as Comportamiento);
          console.log(`  próximo ${a}=${b}`);
        } else { s.modo = a as Comportamiento; console.log(`  modo=${a}`); }
      }
    });
    setInterval(() => {
      const l = s.llamadas.splice(0);
      for (const x of l) console.log(`  ${new Date(x.t).toLocaleTimeString()} ${x.metodo} ${x.ruta} ${JSON.stringify(x.cuerpo)}`);
    }, 500);
  });
}
