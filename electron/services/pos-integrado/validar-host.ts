/**
 * El server abre una conexión a lo que diga `maquinas_pos.host`. Sin esta validación, quien
 * puede editar una máquina (o llamar a /api/rpc) puede hacer que el server hable con cualquier
 * host: SSRF. Un POS vive en la LAN, así que sólo se aceptan IPs privadas (o un nombre que
 * resuelva a una), validadas al guardar Y al enviar (la base puede cambiar entre medio).
 */
import * as dns from 'dns';
import * as net from 'net';

const SINTAXIS_HOSTNAME = /^(?=.{1,100}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;

export function loopbackPermitido(): boolean {
  if (process.env['FRC_POS_PERMITIR_LOOPBACK'] === '1') return true;
  try {
    // Con la app sin empaquetar (desarrollo) se permite, para usar el simulador.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require('electron');
    return !!app && app.isPackaged === false;
  } catch {
    return false;
  }
}

function octetos(ip: string): number[] | null {
  if (!net.isIPv4(ip)) return null;
  return ip.split('.').map(Number);
}

/** null si la IP es aceptable para un POS; si no, el motivo. */
export function motivoIpNoPermitida(ip: string, permitirLoopback: boolean): string | null {
  const o = octetos(ip);
  if (!o) return 'Sólo se aceptan direcciones IPv4';
  const [a, b] = o;
  if (a === 127) return permitirLoopback ? null : 'No se permite la dirección local (127.x)';
  if (a === 0) return 'Dirección inválida';
  if (a === 169 && b === 254) return 'No se permiten direcciones link-local (169.254.x)';
  if (a >= 224) return 'No se permiten direcciones multicast o reservadas';
  if (a === 10) return null;
  if (a === 172 && b >= 16 && b <= 31) return null;
  if (a === 192 && b === 168) return null;
  if (a === 100 && b >= 64 && b <= 127) return null; // CGNAT / tailnet
  return 'El POS tiene que estar en la red local (IP privada)';
}

/** Valida la forma del host tal como se guarda. null = ok. */
export function motivoHostInvalido(host: string | null | undefined, permitirLoopback = loopbackPermitido()): string | null {
  const h = (host ?? '').trim();
  if (!h) return 'Falta la dirección del POS';
  if (/[\s/@:?#]/.test(h)) return 'La dirección va sola: sin http://, puerto, usuario ni barra';
  if (net.isIP(h)) return motivoIpNoPermitida(h, permitirLoopback);
  if (h.toLowerCase() === 'localhost') return permitirLoopback ? null : 'No se permite la dirección local';
  if (!SINTAXIS_HOSTNAME.test(h)) return 'Nombre de host inválido';
  return null;
}

/**
 * Resuelve el host y revalida la IP resultante. Devuelve la IP a la que hay que conectar (así no
 * hay una segunda resolución que pueda dar otra cosa).
 */
export async function resolverHostPos(host: string, permitirLoopback = loopbackPermitido()): Promise<{ ip: string } | { error: string }> {
  const motivo = motivoHostInvalido(host, permitirLoopback);
  if (motivo) return { error: motivo };
  const h = host.trim();
  if (net.isIPv4(h)) return { ip: h };
  try {
    const r = await dns.promises.lookup(h, { family: 4 });
    const m = motivoIpNoPermitida(r.address, permitirLoopback);
    return m ? { error: `${h} → ${r.address}: ${m}` } : { ip: r.address };
  } catch {
    return { error: `No se pudo resolver ${h}` };
  }
}
