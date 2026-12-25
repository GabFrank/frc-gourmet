/**
 * Nube fase 0 (docs/planes/PLAN-nube-fase0.md, 3.3): la puerta del nodo de la nube.
 * Solo se registra con FRC_MODO=cloud-readonly.
 *
 * 1. Cloudflare Access: cada pedido trae `Cf-Access-Jwt-Assertion`, firmado por Access
 *    (RS256, llaves en https://<equipo>.cloudflareaccess.com/cdn-cgi/access/certs). Se
 *    verifica firma, `aud` (la etiqueta AUD de la aplicación), `iss` y vencimiento. Sin
 *    JWT válido: 403, aunque el pedido haya entrado por el túnel. Así el origen no confía
 *    solo en el túnel (si alguien llega al contenedor por otro camino, no pasa).
 *    - JWT de persona (trae `email`): todo menos las rutas del worker.
 *    - JWT de service token (trae `common_name`, sin email): SOLO /api/nube/pedidos/*.
 *    La única excepción es /api/health pedido desde el propio contenedor (healthcheck).
 * 2. Lista blanca de rutas: la app web (GET de archivos estáticos), login, renovación y
 *    cierre de sesión, /api/rpc (que a su vez filtra por nube-lectura.ts), adjuntos por id
 *    y las rutas del worker. El resto (tienda pública, QR, device grant, recuperación de
 *    contraseña, red de convenios, SSE, subidas) da 404: todas escriben o no hacen falta.
 * 3. Cabeceras de seguridad en todas las respuestas.
 *
 * Variables: NUBE_CF_ACCESS_EQUIPO (p. ej. «frc» de frc.cloudflareaccess.com) y
 * NUBE_CF_ACCESS_AUD. Si falta alguna, la puerta rechaza todo (falla cerrada).
 */
import { createPublicKey, createVerify, KeyObject } from 'crypto';
import { isIP } from 'net';
import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

export interface ClaimsAccess {
  aud: string | string[];
  iss: string;
  exp: number;
  nbf?: number;
  iat?: number;
  email?: string;
  common_name?: string;
  sub?: string;
  type?: string;
}

export type BuscarLlave = (kid: string) => Promise<KeyObject | null>;

const MARGEN_RELOJ_S = 60;

function b64urlJson(parte: string): any {
  return JSON.parse(Buffer.from(parte, 'base64url').toString('utf8'));
}

/** Verifica un JWT de Access. Devuelve los claims o un motivo de rechazo (para el log). */
export async function verificarJwtAccess(
  jwt: unknown,
  opts: { aud: string; iss: string; buscarLlave: BuscarLlave; ahora?: number },
): Promise<{ ok: true; claims: ClaimsAccess } | { ok: false; motivo: string }> {
  if (typeof jwt !== 'string' || jwt.length > 8192) return { ok: false, motivo: 'sin JWT de Access' };
  const partes = jwt.split('.');
  if (partes.length !== 3) return { ok: false, motivo: 'JWT mal formado' };
  let cab: any;
  let claims: ClaimsAccess;
  try {
    cab = b64urlJson(partes[0]);
    claims = b64urlJson(partes[1]);
  } catch {
    return { ok: false, motivo: 'JWT mal formado' };
  }
  // Solo RS256: nada de «none» ni HS256 con la llave pública como secreto.
  if (cab?.alg !== 'RS256' || typeof cab?.kid !== 'string') return { ok: false, motivo: 'algoritmo no permitido' };
  const llave = await opts.buscarLlave(cab.kid);
  if (!llave) return { ok: false, motivo: 'llave desconocida' };
  const v = createVerify('RSA-SHA256');
  v.update(`${partes[0]}.${partes[1]}`);
  if (!v.verify(llave, Buffer.from(partes[2], 'base64url'))) return { ok: false, motivo: 'firma inválida' };

  const ahora = Math.floor((opts.ahora ?? Date.now()) / 1000);
  const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!auds.includes(opts.aud)) return { ok: false, motivo: 'aud distinto' };
  if (claims.iss !== opts.iss) return { ok: false, motivo: 'iss distinto' };
  if (typeof claims.exp !== 'number' || claims.exp + MARGEN_RELOJ_S < ahora) return { ok: false, motivo: 'vencido' };
  if (typeof claims.nbf === 'number' && claims.nbf - MARGEN_RELOJ_S > ahora) return { ok: false, motivo: 'todavía no vale' };
  return { ok: true, claims };
}

/** Llaves de Access con caché de 1 h; si llega un kid nuevo (rotación), se vuelve a bajar (máx. 1 vez/min). */
export function llavesAccessRemotas(certsUrl: string, fetchFn: typeof fetch = fetch): BuscarLlave {
  let cache = new Map<string, KeyObject>();
  let bajadoEn = 0;
  const bajar = async () => {
    const res = await fetchFn(certsUrl, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`certs de Access: HTTP ${res.status}`);
    const json: any = await res.json();
    const nuevo = new Map<string, KeyObject>();
    for (const k of json?.keys ?? []) {
      if (k?.kty === 'RSA' && typeof k.kid === 'string') nuevo.set(k.kid, createPublicKey({ key: k, format: 'jwk' }));
    }
    cache = nuevo;
    bajadoEn = Date.now();
  };
  return async (kid) => {
    const viejo = Date.now() - bajadoEn > 3600_000;
    if (viejo || (!cache.has(kid) && Date.now() - bajadoEn > 60_000)) {
      try {
        await bajar();
      } catch (e: any) {
        console.error('[nube-acceso]', e?.message ?? e);
      }
    }
    return cache.get(kid) ?? null;
  };
}

const RUTAS_WORKER = /^\/api\/nube\/pedidos(\/|$)/;

/** Rutas que existen en la nube. Todo lo demás, 404. */
export function rutaPermitidaEnNube(method: string, path: string): boolean {
  if (RUTAS_WORKER.test(path)) return true;
  if (method === 'POST' && ['/api/auth/login', '/api/auth/refresh', '/api/auth/logout', '/api/rpc'].includes(path)) return true;
  if (method === 'GET' || method === 'HEAD') {
    if (['/api/version', '/api/health'].includes(path)) return true;
    if (/^\/api\/files\/\d+$/.test(path)) return true; // adjuntos por id, con JWT de Gourmet
    if (path.startsWith('/api/') || path.startsWith('/pub/') || path.startsWith('/graphql')) return false;
    return true; // app web (estáticos y rutas del SPA)
  }
  return false;
}

/** IP del socket (la del que abrió la conexión: en la nube, cloudflared). Nunca sale de cabeceras. */
function ipSocket(request: { socket?: { remoteAddress?: string } }): string {
  return request.socket?.remoteAddress ?? '';
}

export function esHealthcheckInterno(request: { url: string; headers: Record<string, unknown>; socket?: { remoteAddress?: string } }): boolean {
  const path = request.url.split('?')[0];
  // Solo por la IP del socket (X-Forwarded-For no cuenta: en la nube trustProxy está apagado)
  // y sin cabeceras de Cloudflare: viene del propio contenedor, no del túnel.
  return path === '/api/health' && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ipSocket(request))
    && !request.headers['cf-connecting-ip'] && !request.headers['x-forwarded-for'] && !request.headers['cf-access-jwt-assertion'];
}

/**
 * IP real del cliente en la nube. Cf-Connecting-IP la pone el borde de Cloudflare (pisa la
 * que mande el cliente), pero solo se le cree si el pedido YA pasó la puerta de Access: si
 * alguien llega al contenedor por otro camino, no pasa la puerta y no puede elegir su IP.
 * Si no, la del socket. X-Forwarded-For no se usa nunca (se puede inventar).
 */
export function ipClienteNube(request: { headers: Record<string, unknown>; socket?: { remoteAddress?: string }; accesoNube?: unknown }): string {
  const cf = request.headers['cf-connecting-ip'];
  if (request.accesoNube && typeof cf === 'string' && isIP(cf.trim())) return cf.trim();
  return ipSocket(request);
}

/** IP para auditoría y límites: la de la nube si pasó la puerta; si no, la que calcula Fastify. */
export function ipDe(request: { ip: string; ipNube?: string }): string {
  return request.ipNube ?? request.ip;
}

export function cabecerasSeguridad(reply: FastifyReply, path: string): void {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('X-Frame-Options', 'DENY');
  reply.header('Referrer-Policy', 'no-referrer');
  reply.header('Strict-Transport-Security', 'max-age=31536000');
  reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  reply.header('Cross-Origin-Opener-Policy', 'same-origin');
  if (path.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
}

export interface OpcionesPuerta {
  aud?: string;
  equipo?: string;
  buscarLlave?: BuscarLlave;
}

export function registrarPuertaNube(fastify: FastifyInstance, opts: OpcionesPuerta = {}): void {
  const equipo = opts.equipo ?? process.env['NUBE_CF_ACCESS_EQUIPO'];
  const aud = opts.aud ?? process.env['NUBE_CF_ACCESS_AUD'];
  const iss = equipo ? `https://${equipo}.cloudflareaccess.com` : '';
  const buscarLlave = opts.buscarLlave ?? (equipo ? llavesAccessRemotas(`${iss}/cdn-cgi/access/certs`) : async () => null);
  if (!equipo || !aud) console.error('[nube-acceso] faltan NUBE_CF_ACCESS_EQUIPO o NUBE_CF_ACCESS_AUD: se rechaza todo');

  fastify.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    const path = request.url.split('?')[0];
    cabecerasSeguridad(reply, path);
    if (esHealthcheckInterno(request as any)) return;
    if (!equipo || !aud) return reply.code(503).send({ error: 'nube sin configurar' });

    const r = await verificarJwtAccess(request.headers['cf-access-jwt-assertion'], { aud, iss, buscarLlave });
    if (r.ok === false) {
      console.warn(`[nube-acceso] rechazado ${request.method} ${path}: ${r.motivo}`);
      return reply.code(403).send({ error: 'acceso_denegado' });
    }
    const esServicio = !r.claims.email && !!r.claims.common_name;
    const esWorker = RUTAS_WORKER.test(path);
    // El service token del worker solo entra a sus rutas; una persona no entra a las del worker.
    if (esServicio !== esWorker) return reply.code(403).send({ error: 'acceso_denegado' });
    if (!rutaPermitidaEnNube(request.method, path)) return reply.code(404).send({ error: 'no_disponible_en_la_nube' });
    (request as any).accesoNube = { email: r.claims.email ?? null, servicio: esServicio ? r.claims.common_name : null };
    (request as any).ipNube = ipClienteNube(request as any);
  });
}
