/**
 * Cliente HTTP para hablar con un POS en la LAN. Sin dependencias (`node:http`).
 *
 * Lo único que importa además del status y el cuerpo es EN QUÉ FASE falló, porque decide si se
 * puede cobrar de nuevo:
 *  - `conexion`: no hubo conexión. El POS no recibió nada → se puede reintentar.
 *  - `enviado`: hubo conexión (el cuerpo pudo salir) y no volvió respuesta completa. El POS
 *    PUDO haber cobrado → nunca se trata como "no pasó nada".
 * Ante la duda se elige `enviado` (lo conservador es bloquear, no cobrar dos veces).
 */
import * as http from 'http';
import { ClienteHttpPos, PedidoHttp, RespuestaHttp } from './tipos';

export const clienteHttpPos: ClienteHttpPos = (p: PedidoHttp): Promise<RespuestaHttp> =>
  new Promise((resolve) => {
    const t0 = Date.now();
    let conectado = false;
    let terminado = false;
    let timerConexion: NodeJS.Timeout | null = null;
    let timerRespuesta: NodeJS.Timeout | null = null;

    const fin = (r: Omit<RespuestaHttp, 'ms'>) => {
      if (terminado) return;
      terminado = true;
      if (timerConexion) clearTimeout(timerConexion);
      if (timerRespuesta) clearTimeout(timerRespuesta);
      resolve({ ...r, ms: Date.now() - t0 });
    };

    const cuerpo = p.cuerpo ?? null;
    const req = http.request({
      host: p.host,
      port: p.puerto,
      path: p.ruta,
      method: p.metodo,
      agent: false,
      headers: cuerpo != null
        ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(cuerpo) }
        : {},
    });

    timerConexion = setTimeout(() => {
      if (!conectado) {
        fin({ fase: 'conexion', status: null, cuerpo: null, error: 'TIMEOUT_CONEXION' });
        req.destroy();
      }
    }, p.timeoutConexionMs);

    req.on('socket', (s) => {
      const marcar = () => {
        conectado = true;
        if (timerConexion) { clearTimeout(timerConexion); timerConexion = null; }
        timerRespuesta = setTimeout(() => {
          fin({ fase: 'enviado', status: null, cuerpo: null, error: 'TIMEOUT_RESPUESTA' });
          req.destroy();
        }, p.timeoutRespuestaMs);
      };
      if ((s as any).connecting === false && !(s as any).pending) marcar();
      else s.once('connect', marcar);
    });

    req.on('response', (res) => {
      const partes: Buffer[] = [];
      res.on('data', (c: Buffer) => partes.push(c));
      res.on('end', () => fin({ fase: 'respuesta', status: res.statusCode ?? null, cuerpo: Buffer.concat(partes).toString('utf8') }));
      res.on('error', (e) => fin({ fase: 'enviado', status: res.statusCode ?? null, cuerpo: null, error: String(e?.message || e) }));
      res.on('aborted', () => fin({ fase: 'enviado', status: res.statusCode ?? null, cuerpo: null, error: 'RESPUESTA_CORTADA' }));
    });

    req.on('error', (e: any) => {
      fin({ fase: conectado ? 'enviado' : 'conexion', status: null, cuerpo: null, error: String(e?.code || e?.message || e) });
    });

    if (cuerpo != null) req.write(cuerpo);
    req.end();
  });

export const ctxDriverReal = {
  http: clienteHttpPos,
  dormir: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  ahora: () => Date.now(),
};
