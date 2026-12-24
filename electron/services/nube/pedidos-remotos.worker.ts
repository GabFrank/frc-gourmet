import { DataSource } from 'typeorm';
import { getConfig, getConfigBoolean } from '../../handlers/configuracion-rrhh.handler';
import { aplicarPedidoVale, PedidoRemotoVale, ResultadoPedido } from './pedidos-remotos.service';

/**
 * Worker de pedidos remotos (PLAN-nube-fase0.md, 3.6). Corre SOLO en el proceso del
 * servidor del local (main.ts, modo servidor). Cada 30 s trae de la nube los pedidos
 * pendientes, los aplica de a uno y devuelve el resultado. El local inicia siempre la
 * conexión: no se abre nada hacia adentro.
 *
 * Interruptor `NUBE_PEDIDOS_ACTIVO` (apagado por defecto). Apagado no hace nada.
 * URL de la nube en `NUBE_URL`. Credenciales (service token de Cloudflare Access y
 * token de dispositivo de Gourmet) en el llavero del sistema, nunca en la base.
 */

export const CLAVE_ACTIVO = 'NUBE_PEDIDOS_ACTIVO';
export const CLAVE_URL = 'NUBE_URL';
const SERVICIO_KEYTAR = 'frc-gourmet-nube';

export interface TransporteNube {
  pendientes(): Promise<PedidoRemotoVale[]>;
  informar(uuid: string, resultado: ResultadoPedido): Promise<void>;
}

/** Solo https. Devuelve la raíz sin barra final. */
export function validarUrlNube(url: string): string {
  let u: URL;
  try {
    u = new URL(String(url));
  } catch {
    throw new Error('URL de la nube inválida');
  }
  if (u.protocol !== 'https:') throw new Error('La URL de la nube tiene que ser https');
  return u.toString().replace(/\/+$/, '');
}

async function credenciales(): Promise<Record<string, string>> {
  const keytar = require('keytar');
  const [cfId, cfSecret, token] = await Promise.all([
    keytar.getPassword(SERVICIO_KEYTAR, 'cf-access-client-id'),
    keytar.getPassword(SERVICIO_KEYTAR, 'cf-access-client-secret'),
    keytar.getPassword(SERVICIO_KEYTAR, 'token-dispositivo'),
  ]);
  if (!cfId || !cfSecret || !token) throw new Error('Faltan las credenciales de la nube en el llavero');
  return { 'CF-Access-Client-Id': cfId, 'CF-Access-Client-Secret': cfSecret, Authorization: `Bearer ${token}` };
}

export function transporteHttp(base: string): TransporteNube {
  const raiz = validarUrlNube(base);
  const pedir = async (ruta: string, init: RequestInit = {}) => {
    const res = await fetch(`${raiz}${ruta}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(await credenciales()), ...(init.headers as any) },
      signal: AbortSignal.timeout(10_000),
    });
    const texto = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${texto.slice(0, 300)}`);
    return texto ? JSON.parse(texto) : null;
  };
  return {
    pendientes: async () => (await pedir('/api/nube/pedidos/pendientes'))?.pedidos ?? [],
    informar: async (uuid, resultado) => {
      await pedir(`/api/nube/pedidos/${encodeURIComponent(uuid)}/resultado`, { method: 'POST', body: JSON.stringify(resultado) });
    },
  };
}

/**
 * Una pasada: trae, aplica de a uno, informa. Si informar falla, el pedido queda
 * TOMADO en la nube y vuelve a PENDIENTE a los 5 min; al reintentarlo, el servicio
 * devuelve lo ya aplicado (no crea otro vale).
 */
export async function pasadaPedidosRemotos(ds: DataSource, transporte: TransporteNube): Promise<{ aplicados: number; rechazados: number; errores: number }> {
  const out = { aplicados: 0, rechazados: 0, errores: 0 };
  const pedidos = await transporte.pendientes();
  for (const p of pedidos) {
    try {
      const r = await aplicarPedidoVale(ds, p);
      if (r.estado === 'APLICADO') out.aplicados++;
      else out.rechazados++;
      await transporte.informar(p.uuid, r);
    } catch (e: any) {
      out.errores++;
      console.error('[nube-pedidos] no se pudo aplicar o informar', p?.uuid, e?.message ?? e);
    }
  }
  return out;
}

let timer: NodeJS.Timeout | null = null;
let corriendo = false;

/** Arranca el worker (cada 30 s). Idempotente. Con el interruptor apagado, cada pasada no hace nada. */
export function startPedidosRemotosWorker(ds: DataSource, intervaloMs = 30_000): void {
  if (timer) return;
  const pasada = async () => {
    if (corriendo) return;
    corriendo = true;
    try {
      if (!(await getConfigBoolean(ds, CLAVE_ACTIVO, false))) return;
      const url = await getConfig(ds, CLAVE_URL);
      if (!url) return;
      await pasadaPedidosRemotos(ds, transporteHttp(url));
    } catch (e: any) {
      console.error('[nube-pedidos] error en la pasada:', e?.message ?? e);
    } finally {
      corriendo = false;
    }
  };
  timer = setInterval(pasada, intervaloMs);
}

export function stopPedidosRemotosWorker(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
