import { DataSource } from 'typeorm';
import { RedEmpresaPar, RedEnvio } from '../../../src/app/database/entities/red/red-convenios.entity';
import { procesarBandeja, redHabilitada, Transporte } from './red-convenios.service';
import { cerrarPeriodo, mesAnterior, reemitirSiCorresponde } from './red-cierre.service';
import { RedCierre, RedVenta } from '../../../src/app/database/entities/red/red-venta.entity';
import { LiquidacionSueldo } from '../../../src/app/database/entities/rrhh/liquidacion-sueldo.entity';
import { enTransaccionSiPostgres } from '../../utils/tx.utils';
import { getConfigBoolean } from '../../handlers/configuracion-rrhh.handler';
import { latidoConexion } from './red-venta.service';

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
      if (await redHabilitada(ds)) {
        // #421: mantiene el contacto con cada par para que el gate de crédito no rechace en ratos sin movimiento.
        await latidoConexion(ds, transporteHttp);
        await procesarBandeja(ds, transporteHttp);
        await cierresDelPeriodo(ds);
      }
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

// ── G4 v2: cierre del período (00:01 del día 1, hora de Asunción) ────────────

let ultimoIntentoCierre = 0;

/** Desde las 00:01 del día 1 y luego cada hora hasta lograrlo: cierra el mes anterior como vendedora con cada par activo. */
export async function cierresDelPeriodo(ds: DataSource, ahora = new Date(), forzar = false): Promise<void> {
  const dia = Number(ahora.toLocaleDateString('sv-SE', { timeZone: 'America/Asuncion' }).slice(8, 10));
  const hm = ahora.toLocaleTimeString('sv-SE', { timeZone: 'America/Asuncion', hour12: false }).slice(0, 5);
  if (!forzar && (Date.now() - ultimoIntentoCierre) < 3_600_000) return;
  const periodo = mesAnterior(ahora);
  const pares = await ds.getRepository(RedEmpresaPar).find({ where: { activo: true } });
  let pendientes = 0;
  for (const par of pares) {
    try {
      await enTransaccionSiPostgres(ds, async (m: any) => {
        // Cambios antes de confirmar: reemitir con version+1.
        await reemitirSiCorresponde(m, par.id);
        if (!forzar && dia === 1 && hm < '00:01') return;
        const c = await m.getRepository(RedCierre).findOne({ where: { empresaParId: par.id, rol: 'VENDEDORA', periodo } });
        if (c && (c.estado === 'CONFIRMADO' || c.estado === 'ENVIADO' || c.estado === 'DESCUADRE')) return;
        const r = await cerrarPeriodo(m, par.id, periodo);
        if (r.estado === 'PENDIENTE_ENTREGA') pendientes++;
      });
    } catch (e: any) {
      pendientes++;
      console.error(`[red-convenios] cierre par=${par.id} periodo=${periodo}:`, e?.message ?? e);
    }
  }
  if (!pendientes) ultimoIntentoCierre = Date.now();
  await borradoresAutomaticos(ds, periodo);
}

/**
 * Borradores automáticos (flag `rrhh.liquidacion.auto.enabled`, apagado por defecto): solo cuando todos los cierres
 * EMPLEADORA del período están CONFIRMADOS. Un borrador por funcionario con ventas EMPLEADORA VIGENTE del período que
 * todavía no tenga liquidación de ese período (en cualquier estado); idempotente. Si falta un cierre, se reintenta la hora siguiente.
 * Período: el mes anterior en Asunción, que es a la vez el período de la red y el `periodo` (mes de pago) de la
 * liquidación, igual que `LiquidacionAutoScheduler` de Comercial (`YearMonth.now(Asuncion).minusMonths(1)`).
 * Con `rrhh.liquidacion.auto.aprobar.enabled` no corre: lo cubre la aprobación automática general.
 */
export async function borradoresAutomaticos(ds: DataSource, periodo: string): Promise<number> {
  if (!(await getConfigBoolean(ds, 'rrhh.liquidacion.auto.enabled', false).catch(() => false))) return 0;
  if (await getConfigBoolean(ds, 'rrhh.liquidacion.auto.aprobar.enabled', false).catch(() => false)) return 0;
  const pares = await ds.getRepository(RedEmpresaPar).find({ where: { activo: true } });
  const cierres = await ds.getRepository(RedCierre).find({ where: { rol: 'EMPLEADORA', periodo } });
  const faltan = pares.filter((p) => !cierres.some((c) => c.empresaParId === p.id && c.estado === 'CONFIRMADO'));
  if (faltan.length) {
    console.warn(`[red-convenios] borradores ${periodo}: faltan ${faltan.length} cierre(s) confirmados; se reintenta en una hora`);
    return 0;
  }
  const filas: any[] = await ds.getRepository(RedVenta).createQueryBuilder('v')
    .select('DISTINCT v.funcionarioId', 'fid')
    .where('v.rol = :rol', { rol: 'EMPLEADORA' })
    .andWhere('v.estado = :est', { est: 'VIGENTE' })
    .andWhere('v.periodo = :periodo', { periodo })
    .andWhere('v.funcionarioId IS NOT NULL')
    .getRawMany();
  // require: evita el ciclo worker → handler → servicios de la red.
  const { generarBorradorLiquidacion } = require('../../handlers/liquidacion-sueldo.handler');
  let creados = 0;
  for (const f of filas) {
    const funcionarioId = Number(f.fid);
    try {
      // Como LiquidacionAutoScheduler de Comercial: cualquier liquidación del período, en cualquier estado (también
      // ANULADA), frena el automático; rehacerla queda a mano.
      const ya = await ds.getRepository(LiquidacionSueldo).createQueryBuilder('l')
        .where('l.funcionario_id = :fid', { fid: funcionarioId })
        .andWhere('l.periodo = :periodo', { periodo })
        .getCount();
      if (ya) continue;
      const liq = await generarBorradorLiquidacion(ds, { funcionarioId, periodo }, () => null, { verificarPermiso: false });
      creados++;
      console.log(`[red-convenios] borradores ${periodo}: funcionario=${funcionarioId} liquidacion=${liq?.id}`);
    } catch (e: any) {
      console.error(`[red-convenios] borradores ${periodo}: funcionario=${funcionarioId}:`, e?.message ?? e);
    }
  }
  return creados;
}
