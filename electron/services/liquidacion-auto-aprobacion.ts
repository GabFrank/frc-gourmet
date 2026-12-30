import { DataSource } from 'typeorm';
import { Funcionario } from '../../src/app/database/entities/rrhh/funcionario.entity';
import { LiquidacionSueldo } from '../../src/app/database/entities/rrhh/liquidacion-sueldo.entity';
import { LiquidacionSueldoEstado } from '../../src/app/database/entities/rrhh/liquidacion-sueldo-estado.enum';
import { getConfigBoolean } from '../handlers/configuracion-rrhh.handler';

/**
 * Aprobación automática del día 1 (docs/planes/PLAN-credito-al-aprobar-y-aprobacion-dia1.md; igual que
 * Comercial #791). Interruptor propio `rrhh.liquidacion.auto.aprobar.enabled`, apagado por defecto.
 *
 * Período: el mes anterior en Asunción (`periodo` = mes de pago de la liquidación, como Comercial).
 * Por cada funcionario activo con sueldo: sin liquidación del período → genera el borrador; con BORRADOR →
 * lo rearma (recalcula consumos); APROBADA / PAGADA / ANULADA → no la toca. Después aprueba las de neto
 * >= 0 con la marca `aprobada_automatica` (el pago pide «Revisado»); las de neto negativo o con disciplina
 * pendiente quedan en borrador. Un error en un funcionario no frena a los demás.
 *
 * Candado: `liquidacion_auto_corrida.periodo` es UNIQUE; la instancia que inserta la fila corre el período y
 * las demás no (varias PCs contra la misma base). Ventana: la corrida sola actúa solo los días 1 a 5 desde
 * las 00:01; prender el interruptor a mitad de mes no aprueba nada. El disparo manual corre en cualquier fecha.
 */
export const CLAVE_INTERRUPTOR = 'rrhh.liquidacion.auto.aprobar.enabled';
const INTERVALO_MS = 15 * 60_000;
const CANDADO_VENCIDO_MS = 2 * 3_600_000;

export function mesAnteriorAsuncion(ahora = new Date()): string {
  const hoy = ahora.toLocaleDateString('sv-SE', { timeZone: 'America/Asuncion' });
  let y = Number(hoy.slice(0, 4));
  let m = Number(hoy.slice(5, 7)) - 1;
  if (m === 0) { m = 12; y -= 1; }
  return `${y}-${String(m).padStart(2, '0')}`;
}

/** true si `ahora` está entre el día 1 a las 00:01 y el día 5 inclusive, hora de Asunción. */
export function enVentana(ahora = new Date()): boolean {
  const hoy = ahora.toLocaleDateString('sv-SE', { timeZone: 'America/Asuncion' });
  const hm = ahora.toLocaleTimeString('sv-SE', { timeZone: 'America/Asuncion', hour12: false }).slice(0, 5);
  const dia = Number(hoy.slice(8, 10));
  if (dia === 1) return hm >= '00:01';
  return dia >= 2 && dia <= 5;
}

export interface ResultadoCorrida {
  periodo: string;
  corrio: boolean;
  motivo?: string;
  generadas: number;
  aprobadas: number;
  enBorrador: number;
  errores: { funcionarioId: number; error: string }[];
}

function sql(ds: DataSource, q: string): string {
  if (ds.options.type !== 'postgres') return q;
  let i = 0;
  return q.replace(/\?/g, () => `$${++i}`);
}

/** Toma el candado del período. Devuelve false si otra instancia lo tiene o ya corrió (salvo manual). */
async function tomarCandado(ds: DataSource, periodo: string, manual: boolean): Promise<boolean> {
  const filas: any[] = await ds.query(sql(ds, 'SELECT id, estado, inicio FROM liquidacion_auto_corrida WHERE periodo = ?'), [periodo]);
  const fila = filas[0];
  if (!fila) {
    try {
      await ds.query(sql(ds, 'INSERT INTO liquidacion_auto_corrida (periodo, estado, manual) VALUES (?, ?, ?)'),
        [periodo, 'EN_CURSO', ds.options.type === 'postgres' ? manual : (manual ? 1 : 0)]);
      return true;
    } catch {
      return false; // otra instancia la insertó primero (UNIQUE)
    }
  }
  const vencido = fila.estado === 'EN_CURSO' && (Date.now() - new Date(fila.inicio).getTime()) > CANDADO_VENCIDO_MS;
  if (fila.estado === 'EN_CURSO' && !vencido) return false;
  if (fila.estado === 'OK' && !manual) return false; // ya corrió este período (un ERROR se reintenta)
  const antes = fila.estado;
  await ds.query(sql(ds, `UPDATE liquidacion_auto_corrida SET estado = 'EN_CURSO', manual = ?, inicio = CURRENT_TIMESTAMP, fin = NULL
    WHERE id = ? AND estado = ?`), [ds.options.type === 'postgres' ? manual : (manual ? 1 : 0), fila.id, antes]);
  const despues: any[] = await ds.query(sql(ds, 'SELECT estado, manual FROM liquidacion_auto_corrida WHERE id = ?'), [fila.id]);
  return despues[0]?.estado === 'EN_CURSO';
}

async function soltarCandado(ds: DataSource, periodo: string, r: ResultadoCorrida, estado: 'OK' | 'ERROR'): Promise<void> {
  await ds.query(sql(ds, `UPDATE liquidacion_auto_corrida SET estado = ?, generadas = ?, aprobadas = ?, en_borrador = ?, errores = ?,
    detalle = ?, fin = CURRENT_TIMESTAMP WHERE periodo = ?`),
  [estado, r.generadas, r.aprobadas, r.enBorrador, r.errores.length, JSON.stringify(r.errores).slice(0, 8000), periodo]);
}

export async function correrAprobacionAutomatica(
  ds: DataSource,
  opts: { periodo?: string; manual?: boolean; ahora?: Date } = {},
): Promise<ResultadoCorrida> {
  const ahora = opts.ahora ?? new Date();
  const periodo = opts.periodo || mesAnteriorAsuncion(ahora);
  const r: ResultadoCorrida = { periodo, corrio: false, generadas: 0, aprobadas: 0, enBorrador: 0, errores: [] };
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodo)) throw new Error('Período inválido (AAAA-MM)');
  if (!opts.manual) {
    if (!(await getConfigBoolean(ds, CLAVE_INTERRUPTOR, false).catch(() => false))) return { ...r, motivo: 'apagado' };
    if (!enVentana(ahora)) return { ...r, motivo: 'fuera de ventana' };
  }
  if (!(await tomarCandado(ds, periodo, !!opts.manual))) return { ...r, motivo: 'ya corrió o la corre otra instancia' };
  r.corrio = true;
  // require: evita el ciclo servicio → handler.
  const { generarBorradorLiquidacion, aprobarLiquidacion } = require('../handlers/liquidacion-sueldo.handler');
  try {
    const funcionarios = await ds.getRepository(Funcionario).find({ where: { activo: true } as any });
    for (const f of funcionarios) {
      if (!(Number((f as any).salarioBase) > 0)) continue;
      try {
        const existentes = await ds.getRepository(LiquidacionSueldo).find({
          where: { funcionario: { id: f.id }, periodo } as any,
        });
        if (existentes.some((l) => l.estado !== LiquidacionSueldoEstado.BORRADOR)) continue; // aprobada, pagada o anulada: a mano
        const liq = await generarBorradorLiquidacion(ds, { funcionarioId: f.id, periodo }, () => null, { verificarPermiso: false });
        if (!existentes.length) r.generadas++;
        if (Number(liq?.totalNeto) < 0) { r.enBorrador++; continue; }
        try {
          await aprobarLiquidacion(ds, liq.id, null, true);
          r.aprobadas++;
        } catch (e: any) {
          r.enBorrador++;
          r.errores.push({ funcionarioId: f.id, error: `queda en borrador: ${e?.message ?? e}` });
        }
      } catch (e: any) {
        r.errores.push({ funcionarioId: f.id, error: String(e?.message ?? e) });
      }
    }
    await soltarCandado(ds, periodo, r, 'OK');
  } catch (e: any) {
    r.errores.push({ funcionarioId: 0, error: String(e?.message ?? e) });
    await soltarCandado(ds, periodo, r, 'ERROR').catch(() => undefined);
  }
  console.log(`[liq-auto] ${periodo}: generadas=${r.generadas} aprobadas=${r.aprobadas} borrador=${r.enBorrador} errores=${r.errores.length}`);
  return r;
}

let timer: NodeJS.Timeout | null = null;
let corriendo = false;

/** Revisa cada 15 minutos; solo actúa con el interruptor prendido y dentro de la ventana. */
export function iniciarAprobacionAutomatica(ds: DataSource): void {
  if (timer) return;
  const tick = async () => {
    if (corriendo || !ds.isInitialized) return;
    corriendo = true;
    try { await correrAprobacionAutomatica(ds); }
    catch (e: any) { console.warn('[liq-auto] falló:', e?.message ?? e); }
    finally { corriendo = false; }
  };
  timer = setInterval(tick, INTERVALO_MS);
}

export function detenerAprobacionAutomatica(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
