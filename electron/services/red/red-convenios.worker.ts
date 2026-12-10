import { DataSource } from 'typeorm';
import { RedEmpresaPar, RedEnvio } from '../../../src/app/database/entities/red/red-convenios.entity';
import { procesarBandeja, redHabilitada, Transporte } from './red-convenios.service';

/**
 * Worker de la bandeja de salida de la red de convenios (#381, G1). Corre SOLO en el proceso que levanta el
 * servidor (main.ts, modo servidor), no en las terminales cliente. Con la red apagada no hace nada: la bandeja
 * queda congelada y se reanuda al prenderla.
 */

const SERVICIO_KEYTAR = 'frc-gourmet-red-convenios';
const cuentaKeytar = (empresaParId: number) => `empresa-par-${empresaParId}`;

/** Clave con la que Gourmet llama a la empresa par (la emitió ella). Va al llavero del sistema, no a la base. */
export async function guardarClaveSaliente(empresaParId: number, clave: string): Promise<void> {
  const keytar = require('keytar');
  await keytar.setPassword(SERVICIO_KEYTAR, cuentaKeytar(empresaParId), clave);
}

export async function claveSaliente(empresaParId: number): Promise<string | null> {
  const keytar = require('keytar');
  return keytar.getPassword(SERVICIO_KEYTAR, cuentaKeytar(empresaParId));
}

export async function tieneClaveSaliente(empresaParId: number): Promise<boolean> {
  return !!(await claveSaliente(empresaParId));
}

/** Solo https (como Comercial). Devuelve la raíz sin barra final. */
export function validarUrlApi(url: string): string {
  let u: URL;
  try {
    u = new URL(String(url));
  } catch {
    throw new Error('URL de la empresa par inválida');
  }
  if (u.protocol !== 'https:') throw new Error('La URL de la empresa par tiene que ser https');
  return u.toString().replace(/\/+$/, '');
}

const RECIBIR = 'mutation($uuid: String!, $tipo: String!, $payload: String!) {'
  + ' convenioRecibir(uuid: $uuid, tipo: $tipo, payload: $payload) }';

/** Transporte real: `POST <url>/graphql`, 5 s de tope (Node no separa conexión y lectura). */
export const transporteHttp: Transporte = async (par: RedEmpresaPar, envio: RedEnvio) => {
  const clave = await claveSaliente(par.id);
  if (!clave) throw new Error(`Falta la clave para la empresa par ${par.id}`);
  const res = await fetch(`${validarUrlApi(par.urlApi)}/graphql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Convenio-Token': clave },
    body: JSON.stringify({ query: RECIBIR, variables: { uuid: envio.uuid, tipo: envio.tipo, payload: envio.payload } }),
    signal: AbortSignal.timeout(5_000),
  });
  const texto = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${texto.slice(0, 300)}`);
  let cuerpo: any;
  try {
    cuerpo = JSON.parse(texto);
  } catch {
    throw new Error('Respuesta inválida de la empresa par');
  }
  if (cuerpo?.errors?.length) throw new Error(`La empresa par respondió con error: ${cuerpo.errors[0]?.message}`);
  return cuerpo?.data?.convenioRecibir;
};

let timer: NodeJS.Timeout | null = null;
let corriendo = false;

/** Arranca el worker (cada 30 s, primera pasada al minuto, como Comercial). Idempotente. */
export function startRedConveniosWorker(ds: DataSource, intervaloMs = 30_000): void {
  if (timer) return;
  const pasada = async () => {
    if (corriendo) return; // una pasada a la vez en este proceso
    corriendo = true;
    try {
      if (await redHabilitada(ds)) await procesarBandeja(ds, transporteHttp);
    } catch (e: any) {
      console.error('[red-convenios] error en la pasada de la bandeja:', e?.message ?? e);
    } finally {
      corriendo = false;
    }
  };
  setTimeout(() => {
    pasada();
    timer = setInterval(pasada, intervaloMs);
  }, 60_000);
}
