/**
 * Votaciones v2 — scheduler de apertura/cierre automático de sesiones
 * (docs/planes/PLAN-votaciones-v2.md §2.2, §7, §9.3).
 *
 * Corre solo si process.env.RRHH_SCHEDULER_ACTIVO === '1' o ConfiguracionRrhh
 * 'DR_SCHEDULER_ACTIVO' = 'true'. Cada tick (60 s): en Postgres toma
 * pg_try_advisory_lock (si otra instancia lo tiene, no hace nada); cierra los
 * períodos ABIERTO con cierraEn vencido y abre los de encuestas periódicas cuyo
 * horario de hoy (America/Asuncion) ya llegó. Idempotente.
 */
import { DataSource } from 'typeorm';
import { ConfiguracionRrhh } from '../../src/app/database/entities/rrhh/configuracion-rrhh.entity';
import { DrEncuesta } from '../../src/app/database/entities/rrhh/disciplina/dr-encuesta.entity';
import { DrPeriodo } from '../../src/app/database/entities/rrhh/disciplina/dr-periodo.entity';
import { DrPeriodoEstado } from '../../src/app/database/entities/rrhh/disciplina/dr-periodo-estado.enum';
import { abrirSesion, cerrarSesion } from '../handlers/disciplina-votacion.handler';

export const DR_SCHEDULER_LOCK = 735_118_001;
const ZONA = 'America/Asuncion';
const INTERVALO_MS = 60_000;

/** Fecha/hora local en America/Asuncion: { fecha 'YYYY-MM-DD', dow 1..7 (lunes=1), dia, hhmm, offsetMin }. */
export function horaLocal(ahora: Date, zona = ZONA) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zona, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  }).formatToParts(ahora);
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const fecha = `${g('year')}-${g('month')}-${g('day')}`;
  const dow = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(g('weekday')) + 1;
  const hhmm = `${g('hour')}:${g('minute')}`;
  // Offset de la zona: diferencia entre la hora local leída como UTC y el instante real.
  const comoUtc = Date.UTC(+g('year'), +g('month') - 1, +g('day'), +g('hour'), +g('minute'));
  const offsetMin = Math.round((comoUtc - Math.floor(ahora.getTime() / 60000) * 60000) / 60000);
  return { fecha, dow, dia: +g('day'), hhmm, offsetMin };
}

/** Instante real de 'YYYY-MM-DD' + 'HH:MM' en la zona (usa el offset del momento dado). */
function instante(fecha: string, hhmm: string, offsetMin: number): Date {
  const [y, m, d] = fecha.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(y, m - 1, d, h, mi) - offsetMin * 60000);
}

/** ¿Hoy corresponde abrir esta encuesta según su periodicidad? */
export function tocaHoy(enc: any, local: { dow: number; dia: number }): boolean {
  const dia = Number(enc.diaApertura) || 1;
  switch (enc.periodicidad) {
    case 'DIARIA': return true;
    case 'SEMANAL': return local.dow === dia;
    case 'QUINCENAL': return local.dia === dia || local.dia === dia + 15;
    case 'MENSUAL': return local.dia === dia;
    case 'UNICA': return true; // una sola vez: se controla abajo con "nunca tuvo período"
    default: return false;
  }
}

export interface TickResultado { cerrados: number[]; abiertos: number[]; omitido?: 'LOCK' }

export async function tick(ds: DataSource, ahora: Date = new Date()): Promise<TickResultado> {
  const out: TickResultado = { cerrados: [], abiertos: [] };
  const pg = ds.options.type === 'postgres';
  let qr: any = null;
  if (pg) {
    qr = ds.createQueryRunner();
    await qr.connect();
    const r = await qr.query('SELECT pg_try_advisory_lock($1) AS ok', [DR_SCHEDULER_LOCK]);
    if (!r?.[0]?.ok) { await qr.release(); return { ...out, omitido: 'LOCK' }; }
  }
  try {
    // 1) Cierres vencidos (también los que quedaron pendientes tras un reinicio).
    const abiertos = await ds.getRepository(DrPeriodo).createQueryBuilder('p')
      .where('p.estado = :e', { e: DrPeriodoEstado.ABIERTO })
      .andWhere('p.cierra_en IS NOT NULL').andWhere('p.cierra_en <= :ahora', { ahora })
      .getMany();
    for (const p of abiertos) {
      try { await cerrarSesion(ds, p.id, null); out.cerrados.push(p.id); }
      catch (e: any) { if (e?.code !== 'ESTADO_INVALIDO') console.warn('[DR scheduler] no se pudo cerrar', p.id, e?.code ?? e?.message); }
    }
    // 2) Aperturas programadas.
    const local = horaLocal(ahora);
    const encuestas = await ds.getRepository(DrEncuesta).createQueryBuilder('e')
      .where('e.activo = :a', { a: true }).andWhere("e.periodicidad <> 'MANUAL'").getMany();
    for (const enc of encuestas as any[]) {
      if (!enc.horaApertura || !tocaHoy(enc, local)) continue;
      if (local.hhmm < enc.horaApertura) continue;
      const repo = ds.getRepository(DrPeriodo);
      const where: any = enc.periodicidad === 'UNICA' ? { encuesta: { id: enc.id } } : { encuesta: { id: enc.id }, desde: local.fecha };
      if (await repo.count({ where })) continue;
      const abreEn = instante(local.fecha, enc.horaApertura, local.offsetMin);
      let cierraEn: Date | null = null;
      if (enc.horaCierre && enc.horaCierre > enc.horaApertura) cierraEn = instante(local.fecha, enc.horaCierre, local.offsetMin);
      if (!cierraEn) cierraEn = new Date(abreEn.getTime() + (Number(enc.horasAbierta) || 24) * 3600_000);
      if (cierraEn.getTime() <= ahora.getTime()) continue; // ya pasó la ventana de hoy
      try {
        const p = await abrirSesion(ds, { encuestaId: enc.id, desde: local.fecha, hasta: local.fecha, abreEn: ahora, cierraEn, origen: 'AUTO' });
        out.abiertos.push(p.id);
      } catch (e: any) {
        console.warn('[DR scheduler] no se pudo abrir la encuesta', enc.id, e?.code ?? e?.message);
      }
    }
  } finally {
    if (qr) {
      try { await qr.query('SELECT pg_advisory_unlock($1)', [DR_SCHEDULER_LOCK]); } finally { await qr.release(); }
    }
  }
  return out;
}

let timer: NodeJS.Timeout | null = null;
let corriendo = false;

async function activo(ds: DataSource): Promise<boolean> {
  if (process.env['RRHH_SCHEDULER_ACTIVO'] === '1') return true;
  try {
    const c = await ds.getRepository(ConfiguracionRrhh).findOne({ where: { clave: 'DR_SCHEDULER_ACTIVO' } as any });
    return String(c?.valor ?? '').toLowerCase() === 'true';
  } catch { return false; }
}

/** Arranca el scheduler si está habilitado (env o ConfiguracionRrhh). */
export async function iniciarDisciplinaScheduler(ds: DataSource): Promise<boolean> {
  if (timer) return true;
  if (!(await activo(ds))) return false;
  timer = setInterval(async () => {
    if (corriendo || !ds.isInitialized) return;
    corriendo = true;
    try { await tick(ds, new Date()); }
    catch (e: any) { console.warn('[DR scheduler] tick falló:', e?.message); }
    finally { corriendo = false; }
  }, INTERVALO_MS);
  console.log('[DR scheduler] activo (cada 60 s)');
  return true;
}

export function detenerDisciplinaScheduler(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
