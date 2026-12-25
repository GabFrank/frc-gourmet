import * as jwt from 'jsonwebtoken';
import { clientIpDe } from '../utils/client-ip.util';

/** Lo mínimo del request que necesita la clave (así se prueba sin levantar Fastify). */
export interface RequestParaClave {
  url: string;
  ip: string;
  headers: Record<string, any>;
  socket?: any;
  ipNube?: string;
}

/**
 * Bucket del rate limit (F3): device_id/user para staff, IP para anónimos y /pub.
 *
 * #343: el token se VERIFICA con el secreto del servidor (antes era `jwt.decode`): con
 * decode, un token inventado con un device_id nuevo en cada request abría un bucket
 * nuevo y salteaba el tope. Se ignora el vencimiento: un token vencido pero firmado por
 * nosotros identifica igual a la terminal (el middleware de auth lo rechaza después).
 */
export function claveRateLimit(request: RequestParaClave, secret: string): string {
  // Nube fase 0: la puerta de Access deja la IP real en ipNube (Cf-Connecting-IP verificado).
  const ip = request.ipNube ?? request.ip;
  // /pub: IP real detrás del túnel (cf-connecting-ip), si no todos los
  // clientes de internet comparten el bucket de 127.0.0.1 (PLAN-tienda-online C3).
  if (request.url.startsWith('/pub/')) return `pub:${clientIpDe(request as any).ip}`;
  const authHeader = request.headers['authorization'];
  if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) return ip;

  try {
    const decoded = jwt.verify(authHeader.substring(7), secret, { ignoreExpiration: true });
    if (!decoded || typeof decoded !== 'object') return ip;

    // Enmienda auditoría A: el JWT usa 'id', no 'sub'
    const deviceId = (decoded as any).device_id;
    const userId = (decoded as any).id;

    // Prioridad: device_id (terminal física) > user id > IP
    if (deviceId) return `device:${deviceId}`;
    if (userId) return `user:${userId}`;
    return ip;
  } catch {
    return ip; // Token inválido o con otra firma: fallback a IP
  }
}
