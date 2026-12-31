/**
 * Disciplina y Reconocimiento (DR) — votación anónima entre compañeros.
 * Ver docs/planes/PLAN-multas-premios-encuestas.md §12 (anonimato).
 *
 * Anonimato por diseño:
 *  - dr_participacion guarda SOLO que el funcionario votó en el período (para no votar dos veces).
 *  - dr_voto_agregado guarda la SUMA por (período, evaluado, pregunta), cifrada con AES-GCM
 *    mientras el período está ABIERTO (clave en un archivo de userData, fuera de la base).
 *  - Participación y agregados se escriben en UNA sola transacción (si falla algo, no queda
 *    «votó» sin voto contado). Ninguna fila de votos tiene votante y no se registra el
 *    contenido del voto en logs.
 *  - Los textos libres (dr_respuesta_texto) no tienen votante; se muestran mezclados.
 *  - Resultados: solo con el período cerrado y con un mínimo de votantes.
 */
import { ipcMain, app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { DataSource, In } from 'typeorm';
import { Usuario } from '../../src/app/database/entities/personas/usuario.entity';
import { Funcionario } from '../../src/app/database/entities/rrhh/funcionario.entity';
import { ConfiguracionRrhh } from '../../src/app/database/entities/rrhh/configuracion-rrhh.entity';
import { DrPeriodo } from '../../src/app/database/entities/rrhh/disciplina/dr-periodo.entity';
import { DrPeriodoEstado } from '../../src/app/database/entities/rrhh/disciplina/dr-periodo-estado.enum';
import { DrEncuesta } from '../../src/app/database/entities/rrhh/disciplina/dr-encuesta.entity';
import { DrEncuestaPregunta } from '../../src/app/database/entities/rrhh/disciplina/dr-encuesta-pregunta.entity';
import { DrGrupoMiembro } from '../../src/app/database/entities/rrhh/disciplina/dr-grupo-miembro.entity';
import { DrParticipacion } from '../../src/app/database/entities/rrhh/disciplina/dr-participacion.entity';
import { DrVotoAgregado } from '../../src/app/database/entities/rrhh/disciplina/dr-voto-agregado.entity';
import { DrRespuestaTexto } from '../../src/app/database/entities/rrhh/disciplina/dr-respuesta-texto.entity';
import { drNuevoUuid } from '../../src/app/database/entities/rrhh/disciplina/dr-uuid';
import { checkPermission, ensurePermission, getRequestUser } from '../utils/auth.utils';
import { DrEncuestaParticipante } from '../../src/app/database/entities/rrhh/disciplina/dr-encuesta-participante.entity';
import { DrPeriodoParticipante } from '../../src/app/database/entities/rrhh/disciplina/dr-periodo-participante.entity';
import { NotificacionRrhh } from '../../src/app/database/entities/rrhh/notificacion-rrhh.entity';
import { PrioridadNotificacion, TipoNotificacionRrhh } from '../../src/app/database/entities/rrhh/notificacion-rrhh-enums';
import {
  acumular,
  assertEnvioValido,
  cifrarAgregado,
  descifrarAgregado,
  generarClaveVotos,
  mezclar,
  AgregadoVoto,
  DisciplinaError,
  MIN_VOTANTES_DEFAULT,
  PreguntaEncuesta,
  RespuestaEnvio,
} from '../services/disciplina';

const P = {
  APROBAR: 'RRHH_DR_APROBAR',
  RESULTADOS: 'RRHH_DR_RESULTADOS_VER',
  VOTAR: 'RRHH_DR_VOTAR',
  CONFIGURAR: 'RRHH_DR_CONFIGURAR',
};
const ARCHIVO_CLAVE = 'dr-votos.key';

function fail(codigo: string, mensaje: string): never {
  const err: any = new Error(mensaje);
  err.code = codigo;
  throw err;
}
function aError(e: unknown): never {
  if (e instanceof DisciplinaError) fail((e as any).codigo, e.message);
  throw e;
}

let claveCache: Buffer | null = null;
/** Clave AES de 32 bytes en userData (se crea la primera vez, permisos 0600). */
export function claveVotos(): Buffer {
  if (claveCache) return claveCache;
  const dir = app.getPath('userData');
  const file = path.join(dir, ARCHIVO_CLAVE);
  if (fs.existsSync(file)) {
    claveCache = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
  } else {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    claveCache = generarClaveVotos();
    fs.writeFileSync(file, claveCache.toString('base64'), { mode: 0o600 });
  }
  return claveCache;
}
/** Solo para tests: olvida la clave cacheada. */
export function _resetClaveVotos() {
  claveCache = null;
}

const ctx = (periodoId: any, evaluadoId: any, preguntaId: any) => `${periodoId}|${evaluadoId}|${preguntaId}`;

async function minVotantes(ds: DataSource): Promise<number> {
  const c = await ds.getRepository(ConfiguracionRrhh).findOne({ where: { clave: 'DR_VOTACION_MIN_VOTANTES' } as any });
  const n = Number(c?.valor);
  return Number.isFinite(n) && n > 0 ? n : MIN_VOTANTES_DEFAULT;
}

async function funcionarioDe(ds: DataSource, user: Usuario): Promise<Funcionario> {
  const f = await ds.getRepository(Funcionario).findOne({ where: { usuario: { id: user.id } } as any });
  if (!f) fail('SIN_FUNCIONARIO', 'TU USUARIO NO ESTÁ VINCULADO A UN FUNCIONARIO');
  return f;
}

async function miembrosDeEncuesta(ds: DataSource, encuesta: DrEncuesta): Promise<DrGrupoMiembro[]> {
  const grupoId = (encuesta as any).grupo?.id;
  if (!grupoId) fail('CONFIGURACION', 'LA ENCUESTA NO TIENE GRUPO');
  return ds.getRepository(DrGrupoMiembro).find({
    where: { grupo: { id: grupoId }, activo: true } as any,
    relations: ['funcionario', 'funcionario.persona'],
  });
}

const esPostgres = (ds: DataSource) => ds.options.type === 'postgres';

// ===========================================================================
// v2 (docs/planes/PLAN-votaciones-v2.md): participantes congelados, sesiones,
// scheduler, avance y resultados personales.
// ===========================================================================
export const DR_TIPOS_ENCUESTA = ['EVALUACION_COMPANEROS', 'AUTOEVALUACION', 'ENCUESTA_GENERAL'];
export const DR_VISIBILIDADES = ['PRIVADO_ADMIN', 'PUBLICO_TOP'];
export const DR_PERIODICIDADES = ['MANUAL', 'UNICA', 'DIARIA', 'SEMANAL', 'QUINCENAL', 'MENSUAL'];
export const DR_ROLES_PARTICIPANTE = ['EVALUADOR', 'EVALUADO', 'AMBOS'];
export const DR_MIN_VISTA_PERSONAL = 5;
/** La bandeja (SQLite) tiene CHECK sobre `tipo`: se reusa un tipo existente hasta ampliar el enum. */
const TIPO_NOTIF_VOTACION = TipoNotificacionRrhh.LIQUIDACION_PENDIENTE;

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Valida los campos v2 de una encuesta (edición). Lanza VALIDACION / NO_SOPORTADO. */
export function validarCamposEncuestaV2(d: any): void {
  if (d.tipo !== undefined && !DR_TIPOS_ENCUESTA.includes(d.tipo)) fail('VALIDACION', 'TIPO DE ENCUESTA INVÁLIDO');
  if (d.anonima !== undefined && d.anonima !== true && d.anonima !== 1) fail('NO_SOPORTADO', 'POR AHORA SOLO SE ADMITEN ENCUESTAS ANÓNIMAS');
  if (d.visibilidadResultado !== undefined && !DR_VISIBILIDADES.includes(d.visibilidadResultado)) fail('VALIDACION', 'VISIBILIDAD INVÁLIDA');
  if (d.periodicidad !== undefined && !DR_PERIODICIDADES.includes(d.periodicidad)) fail('VALIDACION', 'PERIODICIDAD INVÁLIDA');
  if (d.topN !== undefined && (!Number.isInteger(Number(d.topN)) || Number(d.topN) < 1)) fail('VALIDACION', 'TOP N INVÁLIDO');
  if (d.minVotantesVistaPersonal !== undefined && !(Number(d.minVotantesVistaPersonal) >= DR_MIN_VISTA_PERSONAL)) {
    fail('VALIDACION', `EL MÍNIMO DE VOTANTES PARA LA VISTA PERSONAL ES ${DR_MIN_VISTA_PERSONAL}`);
  }
  if (d.horaCierre !== undefined && d.horaCierre !== null && d.horaCierre !== '' && !HHMM.test(String(d.horaCierre))) fail('VALIDACION', 'HORA DE CIERRE INVÁLIDA (HH:MM)');
  if (d.horaApertura !== undefined && d.horaApertura !== null && d.horaApertura !== '' && !HHMM.test(String(d.horaApertura))) fail('VALIDACION', 'HORA DE APERTURA INVÁLIDA (HH:MM)');
  if (d.diaApertura !== undefined && d.diaApertura !== null && !(Number(d.diaApertura) >= 1 && Number(d.diaApertura) <= 31)) fail('VALIDACION', 'DÍA DE APERTURA INVÁLIDO');
}

export const round05 = (x: number) => Math.round(x * 2) / 2;
export const round10 = (x: number) => Math.round(x / 10) * 10;
const nombreDe = (f: any) => `${f?.persona?.nombre ?? ''} ${f?.persona?.apellido ?? ''}`.trim();

interface Congelado { funcionarioId: number; evaluador: boolean; evaluado: boolean; peso: number; funcionario?: any }

/** Participantes de la sesión: congelados (v2) o, si no hay, miembros activos del grupo (v1, rol AMBOS). */
async function participantesDe(ds: DataSource, periodo: DrPeriodo): Promise<{ v2: boolean; lista: Congelado[] }> {
  const filas = await ds.getRepository(DrPeriodoParticipante).find({
    where: { periodo: { id: periodo.id } } as any,
    relations: ['funcionario', 'funcionario.persona'],
  });
  if (filas.length) {
    return {
      v2: true,
      lista: filas.map((f) => ({ funcionarioId: f.funcionario.id, evaluador: !!f.evaluador, evaluado: !!f.evaluado, peso: Number(f.pesoVoto) || 1, funcionario: f.funcionario })),
    };
  }
  const enc: any = (periodo as any).encuesta;
  if (!enc?.grupo?.id) return { v2: false, lista: [] };
  const miembros = await miembrosDeEncuesta(ds, enc);
  return {
    v2: false,
    lista: miembros.map((m) => ({ funcionarioId: m.funcionario.id, evaluador: true, evaluado: true, peso: Number(m.pesoVoto) || 1, funcionario: m.funcionario })),
  };
}

/** Expande la config de participantes de la encuesta (grupos → miembros activos). */
async function expandirParticipantes(ds: DataSource, encuesta: DrEncuesta): Promise<Congelado[]> {
  const items = await ds.getRepository(DrEncuestaParticipante).find({
    where: { encuesta: { id: encuesta.id } } as any,
    relations: ['grupo', 'funcionario'],
  });
  const fuentes: { grupoId?: number; funcionarioId?: number; rol: string }[] = items.length
    ? items.map((i) => ({ grupoId: i.grupo?.id, funcionarioId: i.funcionario?.id, rol: i.rol }))
    : (encuesta as any).grupo?.id ? [{ grupoId: (encuesta as any).grupo.id, rol: 'AMBOS' }] : [];
  const mapa = new Map<number, Congelado>();
  const sumar = (fid: number, rol: string, peso: number) => {
    const c = mapa.get(fid) ?? { funcionarioId: fid, evaluador: false, evaluado: false, peso: 0 };
    if (rol === 'EVALUADOR' || rol === 'AMBOS') c.evaluador = true;
    if (rol === 'EVALUADO' || rol === 'AMBOS') c.evaluado = true;
    c.peso = Math.max(c.peso, peso);
    mapa.set(fid, c);
  };
  for (const f of fuentes) {
    if (f.grupoId) {
      const miembros = await ds.getRepository(DrGrupoMiembro).find({ where: { grupo: { id: f.grupoId }, activo: true } as any, relations: ['funcionario'] });
      for (const m of miembros) sumar(m.funcionario.id, f.rol, Number(m.pesoVoto) || 1);
    } else if (f.funcionarioId) {
      sumar(f.funcionarioId, f.rol, 1);
    }
  }
  return [...mapa.values()];
}

/** Configuración efectiva de la sesión: snapshot congelado (v2) o la encuesta actual (v1). */
function configDe(periodo: DrPeriodo): any {
  const enc: any = (periodo as any).encuesta ?? {};
  let snap: any = {};
  try { snap = periodo.configSnapshot ? JSON.parse(periodo.configSnapshot) : {}; } catch { snap = {}; }
  return {
    titulo: snap.titulo ?? enc.titulo ?? '',
    descripcion: snap.descripcion ?? enc.descripcion ?? null,
    tipo: snap.tipo ?? enc.tipo ?? 'EVALUACION_COMPANEROS',
    anonima: snap.anonima ?? enc.anonima ?? true,
    obligatoria: snap.obligatoria ?? enc.obligatoria ?? false,
    visibilidadResultado: snap.visibilidadResultado ?? enc.visibilidadResultado ?? 'PRIVADO_ADMIN',
    topN: Number(snap.topN ?? enc.topN ?? 3) || 3,
    minVotantesVistaPersonal: Math.max(DR_MIN_VISTA_PERSONAL, Number(snap.minVotantesVistaPersonal ?? enc.minVotantesVistaPersonal ?? DR_MIN_VISTA_PERSONAL) || 0),
  };
}

/** Crea NotificacionRrhh (bandeja) para los funcionarios con usuario vinculado. Nunca falla la operación principal. */
async function notificar(ds: DataSource, funcionarioIds: number[], titulo: string, mensaje: string, accionUrl: string, claveBase: string): Promise<number> {
  if (!funcionarioIds.length) return 0;
  let n = 0;
  try {
    const funcs = await ds.getRepository(Funcionario).find({ where: { id: In(funcionarioIds) } as any, relations: ['usuario'] });
    const repo = ds.getRepository(NotificacionRrhh);
    for (const f of funcs as any[]) {
      if (!f.usuario?.id) continue;
      const claveDedupe = `${claveBase}|U${f.usuario.id}`;
      if (await repo.count({ where: { claveDedupe } as any })) continue;
      try {
        await repo.insert({
          tipo: TIPO_NOTIF_VOTACION, prioridad: PrioridadNotificacion.MEDIA, titulo: titulo.slice(0, 300), mensaje,
          funcionario: { id: f.id }, usuarioDestino: { id: f.usuario.id }, fechaGenerada: new Date(), accionUrl, claveDedupe,
        } as any);
        n++;
      } catch { /* dedupe concurrente */ }
    }
  } catch (e) {
    console.warn('[DR] no se pudieron crear notificaciones de votación:', (e as any)?.message);
  }
  return n;
}

export interface AbrirSesionData {
  encuestaId?: number | null;
  premioId?: number | null;
  desde: string;
  hasta: string;
  /** ISO opcional. */
  cierraEn?: string | Date | null;
  abreEn?: Date | null;
  origen?: 'MANUAL' | 'AUTO';
}

/** Abre una sesión (período): congela participantes, guarda snapshot y notifica a los evaluadores. */
export async function abrirSesion(ds: DataSource, data: AbrirSesionData): Promise<DrPeriodo> {
  if (!data?.encuestaId && !data?.premioId) fail('VALIDACION', 'FALTA ENCUESTA O PREMIO');
  if (!data?.desde || !data?.hasta || String(data.desde) > String(data.hasta)) fail('VALIDACION', 'RANGO DE FECHAS INVÁLIDO');
  const abreEn = data.abreEn ? new Date(data.abreEn) : new Date();
  let cierraEn: Date | null = null;
  if (data.cierraEn) {
    cierraEn = new Date(data.cierraEn as any);
    if (isNaN(cierraEn.getTime())) fail('VALIDACION', 'FECHA DE CIERRE INVÁLIDA');
    if (cierraEn.getTime() <= abreEn.getTime()) fail('VALIDACION', 'EL CIERRE DEBE SER POSTERIOR A LA APERTURA');
  }
  let encuesta: DrEncuesta | null = null;
  let congelados: Congelado[] = [];
  let snapshot: string | null = null;
  if (data.encuestaId) {
    encuesta = await ds.getRepository(DrEncuesta).findOne({ where: { id: data.encuestaId } as any, relations: ['grupo', 'preguntas'] });
    if (!encuesta) fail('NO_ENCONTRADO', 'ENCUESTA NO ENCONTRADA');
    if ((encuesta as any).anonima === false) fail('NO_SOPORTADO', 'POR AHORA SOLO SE ADMITEN ENCUESTAS ANÓNIMAS');
    congelados = await expandirParticipantes(ds, encuesta);
    const tipo = (encuesta as any).tipo ?? 'EVALUACION_COMPANEROS';
    if (tipo === 'EVALUACION_COMPANEROS') {
      if (congelados.filter((c) => c.evaluador).length < 2) fail('VALIDACION', 'SE NECESITAN AL MENOS 2 EVALUADORES');
      if (congelados.filter((c) => c.evaluado).length < 1) fail('VALIDACION', 'SE NECESITA AL MENOS 1 EVALUADO');
    }
    const e: any = encuesta;
    snapshot = JSON.stringify({
      titulo: e.titulo, descripcion: e.descripcion ?? null, tipo, anonima: e.anonima ?? true, obligatoria: !!e.obligatoria,
      visibilidadResultado: e.visibilidadResultado ?? 'PRIVADO_ADMIN', topN: e.topN ?? 3,
      minVotantesVistaPersonal: Math.max(DR_MIN_VISTA_PERSONAL, Number(e.minVotantesVistaPersonal) || DR_MIN_VISTA_PERSONAL),
      preguntas: (e.preguntas ?? []).filter((q: any) => q.activo).map((q: any) => ({ id: q.id, texto: q.texto, tipo: q.tipo, escalaMin: q.escalaMin, escalaMax: q.escalaMax, obligatoria: q.obligatoria, orden: q.orden })),
    });
  }
  const periodo = await ds.transaction(async (m) => {
    const repo = m.getRepository(DrPeriodo);
    const p: DrPeriodo = await repo.save(repo.create({
      encuesta: data.encuestaId ? ({ id: data.encuestaId } as any) : null,
      premio: data.premioId ? ({ id: data.premioId } as any) : null,
      desde: data.desde,
      hasta: data.hasta,
      abreEn,
      cierraEn: cierraEn ?? undefined,
      estado: DrPeriodoEstado.ABIERTO,
      configSnapshot: snapshot,
      origen: data.origen ?? 'MANUAL',
    } as any) as any as DrPeriodo);
    for (const c of congelados) {
      await m.getRepository(DrPeriodoParticipante).insert({
        periodo: { id: p.id }, funcionario: { id: c.funcionarioId }, evaluador: c.evaluador, evaluado: c.evaluado, pesoVoto: c.peso,
      } as any);
    }
    return p;
  });
  if (encuesta) {
    await notificar(ds, congelados.filter((c) => c.evaluador).map((c) => c.funcionarioId),
      `Votación abierta: ${encuesta.titulo}`, 'Tenés una votación abierta. Entrá para votar.',
      `/rrhh/disciplina/votacion/${periodo.id}`, `DR_VOT_ABRE|${periodo.id}`);
  }
  return periodo;
}

/** Cierra la sesión: descifra agregados, reescribe textos/participaciones y notifica. usuarioId null = scheduler. */
export async function cerrarSesion(ds: DataSource, periodoId: number, usuarioId: number | null): Promise<{ ok: true; votantes: number }> {
  const clave = claveVotos();
  const res = await ds.transaction(async (m) => {
    const upd = await m.getRepository(DrPeriodo).update(
      { id: periodoId, estado: DrPeriodoEstado.ABIERTO } as any,
      { estado: DrPeriodoEstado.CERRADO, cerradoPor: usuarioId ? { id: usuarioId } : null, cerradoEn: new Date(), cierraEn: new Date() } as any,
    );
    if (!upd.affected) fail('ESTADO_INVALIDO', 'EL PERÍODO NO ESTÁ ABIERTO');
    const filas = await m.getRepository(DrVotoAgregado).find({ where: { periodo: { id: periodoId } } as any, relations: ['evaluado', 'pregunta'] });
    for (const f of filas) {
      if (!f.datosCifrados) continue;
      const a = descifrarAgregado<AgregadoVoto>(f.datosCifrados, clave, ctx(periodoId, f.evaluado.id, f.pregunta.id));
      await m.getRepository(DrVotoAgregado).update({ id: f.id } as any, {
        sumaPonderada: a.sumaPonderada, sumaPesos: a.sumaPesos, cantidad: a.cantidad, conteoSi: a.conteoSi, conteoNo: a.conteoNo,
        sumaSimple: a.sumaSimple ?? null, datosCifrados: null,
      } as any);
    }
    // §12: reescribir textos y participaciones en orden aleatorio (borrar + reinsertar con ids
    // nuevos). Así ni el orden físico ni los metadatos de transacción de la base (p. ej. xmin
    // en Postgres) vinculan un comentario con quien votó en la misma transacción.
    const textos = await m.getRepository(DrRespuestaTexto).find({ where: { periodo: { id: periodoId } } as any, loadRelationIds: true });
    const partes = await m.getRepository(DrParticipacion).find({ where: { periodo: { id: periodoId } } as any, loadRelationIds: true });
    if (textos.length) await m.getRepository(DrRespuestaTexto).delete({ id: In(textos.map((t) => t.id)) } as any);
    if (partes.length) await m.getRepository(DrParticipacion).delete({ id: In(partes.map((x) => x.id)) } as any);
    for (const t of mezclar(textos) as any[]) {
      await m.getRepository(DrRespuestaTexto).insert({
        id: drNuevoUuid(), periodo: { id: periodoId }, evaluado: { id: t.evaluado }, pregunta: { id: t.pregunta }, texto: t.texto,
      } as any);
    }
    for (const pa of mezclar(partes) as any[]) {
      await m.getRepository(DrParticipacion).insert({ id: drNuevoUuid(), periodo: { id: periodoId }, funcionario: { id: pa.funcionario } } as any);
    }
    return { ok: true as const, votantes: partes.length };
  });
  const periodo = await ds.getRepository(DrPeriodo).findOne({ where: { id: periodoId } as any, relations: ['encuesta', 'encuesta.grupo'] });
  if (periodo?.encuesta) {
    const { lista } = await participantesDe(ds, periodo);
    await notificar(ds, lista.map((c) => c.funcionarioId), `Votación cerrada: ${configDe(periodo).titulo}`,
      'La votación cerró. Los resultados se publican cuando los revise el administrador.',
      `/rrhh/disciplina/votacion/${periodoId}`, `DR_VOT_CIERRA|${periodoId}`);
  }
  return res;
}

/** Ranking público (solo agregados cerrados): top N por promedio ponderado de preguntas ESCALA, sin evaluados con n < mínimo. */
export async function rankingDe(ds: DataSource, periodo: DrPeriodo): Promise<{ posicion: number; funcionarioId: number; nombre: string; puntaje: number }[]> {
  const cfg = configDe(periodo);
  const filas = await ds.getRepository(DrVotoAgregado).find({
    where: { periodo: { id: periodo.id } } as any,
    relations: ['evaluado', 'evaluado.persona', 'pregunta'],
  });
  const porEval = new Map<number, { f: any; proms: number[]; insuf: boolean }>();
  for (const r of filas as any[]) {
    if (r.pregunta?.tipo !== 'ESCALA') continue;
    const e = porEval.get(r.evaluado.id) ?? { f: r.evaluado, proms: [], insuf: false };
    const n = Number(r.cantidad) || 0;
    // Ranking público sin ponderar (plan §3): comparar ponderado vs simple dejaría deducir el voto de quien pesa distinto.
    if (n < cfg.minVotantesVistaPersonal || r.sumaSimple === null || r.sumaSimple === undefined) e.insuf = true;
    else e.proms.push(Number(r.sumaSimple) / n);
    porEval.set(r.evaluado.id, e);
  }
  const lista = [...porEval.entries()]
    .filter(([, e]) => !e.insuf && e.proms.length)
    .map(([id, e]) => ({ funcionarioId: id, nombre: nombreDe(e.f), bruto: e.proms.reduce((a, b) => a + b, 0) / e.proms.length }))
    .sort((a, b) => b.bruto - a.bruto)
    .slice(0, cfg.topN);
  return lista.map((x, i) => ({ posicion: i + 1, funcionarioId: x.funcionarioId, nombre: x.nombre, puntaje: round05(x.bruto) }));
}

export function registerDisciplinaVotacionHandlers(dataSource: DataSource, getCurrentUser: () => Usuario | null) {
  /** Lista los períodos (más recientes primero) para elegirlos en pantalla. filtros: { estado?, conPremio? } */
  ipcMain.handle('dr-get-periodos', async (_e, f: any = {}) => {
    await ensurePermission(dataSource, getCurrentUser, [P.APROBAR, P.RESULTADOS]);
    const qb = dataSource.getRepository(DrPeriodo).createQueryBuilder('p')
      .leftJoinAndSelect('p.premio', 'pr')
      .leftJoinAndSelect('p.encuesta', 'en')
      .orderBy('p.desde', 'DESC').addOrderBy('p.id', 'DESC');
    if (f?.estado) qb.andWhere('p.estado = :e', { e: f.estado });
    if (f?.conPremio) qb.andWhere('pr.id IS NOT NULL');
    qb.take(Math.min(Number(f?.limite) || 100, 500));
    return qb.getMany();
  });

  /** Abre un período de encuesta (y opcionalmente de premio). data: { encuestaId?, premioId?, desde, hasta, cierraEn? } */
  ipcMain.handle('dr-abrir-periodo', async (_e, data: any) => {
    await ensurePermission(dataSource, getCurrentUser, P.APROBAR);
    return abrirSesion(dataSource, { ...(data ?? {}), origen: 'MANUAL', abreEn: null });
  });

  /** Participantes configurados de una encuesta (plantilla). */
  ipcMain.handle('dr-get-participantes-encuesta', async (_e, encuestaId: number) => {
    await ensurePermission(dataSource, getCurrentUser, [P.CONFIGURAR, P.APROBAR]);
    const filas = await dataSource.getRepository(DrEncuestaParticipante).find({
      where: { encuesta: { id: encuestaId } } as any,
      relations: ['grupo', 'funcionario', 'funcionario.persona'],
      order: { id: 'ASC' } as any,
    });
    return filas.map((f: any) => ({
      id: f.id,
      grupoId: f.grupo?.id ?? null,
      grupoNombre: f.grupo?.nombre ?? null,
      funcionarioId: f.funcionario?.id ?? null,
      funcionarioNombre: f.funcionario ? nombreDe(f.funcionario) : null,
      rol: f.rol,
    }));
  });

  /** Reemplaza la lista de participantes. items: [{ grupoId? | funcionarioId?, rol }] */
  ipcMain.handle('dr-set-participantes-encuesta', async (_e, encuestaId: number, items: any[]) => {
    await ensurePermission(dataSource, getCurrentUser, [P.CONFIGURAR, P.APROBAR]);
    if (!Array.isArray(items)) fail('VALIDACION', 'LISTA DE PARTICIPANTES INVÁLIDA');
    const enc = await dataSource.getRepository(DrEncuesta).findOne({ where: { id: encuestaId } as any });
    if (!enc) fail('NO_ENCONTRADO', 'ENCUESTA NO ENCONTRADA');
    const vistos = new Set<string>();
    for (const it of items) {
      const g = it?.grupoId ? Number(it.grupoId) : null;
      const f = it?.funcionarioId ? Number(it.funcionarioId) : null;
      if ((g ? 1 : 0) + (f ? 1 : 0) !== 1) fail('VALIDACION', 'CADA PARTICIPANTE ES UN GRUPO O UN FUNCIONARIO');
      if (!DR_ROLES_PARTICIPANTE.includes(it.rol)) fail('VALIDACION', 'ROL DE PARTICIPANTE INVÁLIDO');
      const k = g ? `G${g}` : `F${f}`;
      if (vistos.has(k)) fail('VALIDACION', 'PARTICIPANTE REPETIDO');
      vistos.add(k);
    }
    await dataSource.transaction(async (m) => {
      await m.getRepository(DrEncuestaParticipante).delete({ encuesta: { id: encuestaId } } as any);
      for (const it of items) {
        await m.getRepository(DrEncuestaParticipante).insert({
          encuesta: { id: encuestaId },
          grupo: it.grupoId ? { id: Number(it.grupoId) } : null,
          funcionario: it.funcionarioId ? { id: Number(it.funcionarioId) } : null,
          rol: it.rol,
        } as any);
      }
    });
    return { ok: true, cantidad: items.length };
  });

  /** Encuestas abiertas donde el usuario de la sesión todavía no votó, con a quién evaluar. */
  ipcMain.handle('dr-mis-encuestas-pendientes', async () => {
    const user = await ensurePermission(dataSource, getCurrentUser, P.VOTAR);
    const yo = await funcionarioDe(dataSource, getRequestUser() ?? user);
    const periodos = await dataSource.getRepository(DrPeriodo).find({
      where: { estado: DrPeriodoEstado.ABIERTO } as any,
      relations: ['encuesta', 'encuesta.grupo', 'encuesta.preguntas'],
    });
    const out: any[] = [];
    for (const p of periodos) {
      if (!p.encuesta) continue;
      const { lista } = await participantesDe(dataSource, p);
      if (!lista.some((c) => c.funcionarioId === yo.id && c.evaluador)) continue;
      const ya = await dataSource.getRepository(DrParticipacion).count({ where: { periodo: { id: p.id }, funcionario: { id: yo.id } } as any });
      if (ya) continue;
      out.push({
        periodoId: p.id,
        encuesta: { id: p.encuesta.id, titulo: p.encuesta.titulo },
        cierraEn: p.cierraEn ?? null,
        preguntas: ((p.encuesta as any).preguntas ?? []).filter((q: any) => q.activo).sort((a: any, b: any) => a.orden - b.orden),
        evaluados: lista
          .filter((c) => c.evaluado && c.funcionarioId !== yo.id)
          .map((c) => ({ id: c.funcionarioId, nombre: `${c.funcionario?.persona?.nombre ?? ''}`.trim() })),
      });
    }
    return out;
  });

  /**
   * Voto único por período. respuestas: [{ evaluadoId, preguntaId, valor }].
   * Exige usuario del request (PWA en modo servidor) o la sesión local; la identidad nunca viene del cliente.
   */
  ipcMain.handle('dr-votar', async (_e, periodoId: number, respuestas: RespuestaEnvio[]) => {
    const user = await ensurePermission(dataSource, getCurrentUser, P.VOTAR);
    const votante = getRequestUser() ?? user;
    const yo = await funcionarioDe(dataSource, votante);
    const periodo = await dataSource.getRepository(DrPeriodo).findOne({
      where: { id: periodoId } as any,
      relations: ['encuesta', 'encuesta.grupo', 'encuesta.preguntas'],
    });
    if (!periodo || !periodo.encuesta) fail('NO_ENCONTRADO', 'ENCUESTA NO ENCONTRADA');
    if (periodo.estado !== DrPeriodoEstado.ABIERTO) fail('PERIODO_CERRADO', 'LA ENCUESTA YA CERRÓ');
    const { lista } = await participantesDe(dataSource, periodo);
    const mio = lista.find((c) => c.funcionarioId === yo.id && c.evaluador);
    if (!mio) fail('NO_MIEMBRO', 'NO PARTICIPÁS DE ESTA ENCUESTA');
    const evaluados = lista.filter((c) => c.evaluado).map((c) => c.funcionarioId);
    const preguntasEnt: DrEncuestaPregunta[] = ((periodo.encuesta as any).preguntas ?? []).filter((q: any) => q.activo);
    const preguntas: PreguntaEncuesta[] = preguntasEnt.map((q: any) => ({
      id: q.id, tipo: q.tipo, escalaMin: q.escalaMin, escalaMax: q.escalaMax, obligatoria: q.obligatoria,
    }));
    try {
      assertEnvioValido(yo.id, evaluados, preguntas, respuestas ?? []);
    } catch (e) {
      aError(e);
    }

    const peso = Number(mio.peso) || 1;
    const tipoDe = new Map(preguntas.map((q) => [String(q.id), q.tipo]));
    const clave = claveVotos();
    // Una sola transacción: participación + agregados. Si algo falla, no queda participación
    // registrada sin su voto (y la persona puede volver a votar).
    await dataSource.transaction(async (m) => {
      // 0) El período sigue ABIERTO dentro de la transacción (en Postgres, FOR SHARE: un cierre
      //    concurrente espera a que termine este voto y viceversa).
      const vigente = await m.getRepository(DrPeriodo).findOne({
        where: { id: periodo.id } as any,
        ...(esPostgres(dataSource) ? { lock: { mode: 'pessimistic_read' as const } } : {}),
      });
      if (!vigente || vigente.estado !== DrPeriodoEstado.ABIERTO) fail('PERIODO_CERRADO', 'LA ENCUESTA YA CERRÓ');
      // 1) Participación (índice único periodo+funcionario: un segundo voto choca acá).
      try {
        await m.getRepository(DrParticipacion).insert({ id: drNuevoUuid(), periodo: { id: periodo.id }, funcionario: { id: yo.id } } as any);
      } catch {
        fail('YA_VOTO', 'YA VOTASTE EN ESTA ENCUESTA');
      }
      // 2) Agregados cifrados + textos, sin votante.
      for (const r of respuestas) {
        const tipo = tipoDe.get(String(r.preguntaId))!;
        if (r.valor === null || r.valor === undefined || (typeof r.valor === 'string' && !r.valor.trim())) continue;
        if (tipo === 'TEXTO') {
          await m.getRepository(DrRespuestaTexto).insert({
            id: drNuevoUuid(),
            periodo: { id: periodo.id }, evaluado: { id: r.evaluadoId }, pregunta: { id: r.preguntaId },
            texto: String(r.valor).trim().toUpperCase(),
          } as any);
          continue;
        }
        const repo = m.getRepository(DrVotoAgregado);
        const where = { periodo: { id: periodo.id }, evaluado: { id: r.evaluadoId }, pregunta: { id: r.preguntaId } } as any;
        const fila = await repo.findOne({ where, ...(esPostgres(dataSource) ? { lock: { mode: 'pessimistic_write' as const } } : {}) });
        const c = ctx(periodo.id, r.evaluadoId, r.preguntaId);
        const previo = fila?.datosCifrados ? descifrarAgregado<AgregadoVoto>(fila.datosCifrados, clave, c) : null;
        const nuevo = acumular(previo, { tipo, valor: r.valor }, peso);
        if (fila) await repo.update({ id: fila.id } as any, { datosCifrados: cifrarAgregado(nuevo, clave, c) } as any);
        else await repo.insert({ id: drNuevoUuid(), ...where, datosCifrados: cifrarAgregado(nuevo, clave, c) });
      }
    });
    return { ok: true };
  });

  /** Cierra el período: descifra los agregados a columnas numéricas y borra el cifrado. */
  ipcMain.handle('dr-cerrar-periodo', async (_e, periodoId: number) => {
    const user = await ensurePermission(dataSource, getCurrentUser, P.APROBAR);
    return cerrarSesion(dataSource, periodoId, user.id);
  });

  const avanceDe = async (periodo: DrPeriodo) => {
    const { lista } = await participantesDe(dataSource, periodo);
    const evaluadores = lista.filter((c) => c.evaluador);
    const partes = await dataSource.getRepository(DrParticipacion).find({ where: { periodo: { id: periodo.id } } as any, loadRelationIds: true });
    const votaron = new Set(partes.map((x: any) => Number(x.funcionario)));
    return { votaron: evaluadores.filter((c) => votaron.has(c.funcionarioId)).length, total: evaluadores.length, evaluadores, votaronSet: votaron };
  };

  /** «X de Y votaron» + nombres de quienes faltan (nunca qué votó nadie). */
  ipcMain.handle('dr-get-avance-periodo', async (_e, periodoId: number) => {
    await ensurePermission(dataSource, getCurrentUser, P.APROBAR);
    const periodo = await dataSource.getRepository(DrPeriodo).findOne({ where: { id: periodoId } as any, relations: ['encuesta', 'encuesta.grupo'] });
    if (!periodo) fail('NO_ENCONTRADO', 'PERÍODO NO ENCONTRADO');
    const a = await avanceDe(periodo);
    return {
      votaron: a.votaron,
      total: a.total,
      faltan: a.evaluadores.filter((c) => !a.votaronSet.has(c.funcionarioId)).map((c) => ({ funcionarioId: c.funcionarioId, nombre: nombreDe(c.funcionario) })),
    };
  });

  /** Publica resultados: CERRADO → APROBADO y avisa a los participantes. */
  ipcMain.handle('dr-publicar-resultados', async (_e, periodoId: number) => {
    const user = await ensurePermission(dataSource, getCurrentUser, P.APROBAR);
    const res = await dataSource.getRepository(DrPeriodo).update(
      { id: periodoId, estado: DrPeriodoEstado.CERRADO } as any,
      { estado: DrPeriodoEstado.APROBADO, aprobadoPor: { id: user.id }, aprobadoEn: new Date() } as any,
    );
    if (!res.affected) fail('ESTADO_INVALIDO', 'EL PERÍODO NO ESTÁ CERRADO');
    const periodo = await dataSource.getRepository(DrPeriodo).findOne({ where: { id: periodoId } as any, relations: ['encuesta', 'encuesta.grupo'] });
    if (periodo?.encuesta) {
      const { lista } = await participantesDe(dataSource, periodo);
      await notificar(dataSource, lista.map((c) => c.funcionarioId), `Resultados publicados: ${configDe(periodo).titulo}`,
        'Ya podés ver los resultados de la votación.', `/rrhh/disciplina/votacion/${periodoId}`, `DR_VOT_PUBLICA|${periodoId}`);
    }
    return { ok: true };
  });

  const esAdmin = async () => (await checkPermission(dataSource, getCurrentUser, P.APROBAR)).ok;

  /** Detalle de una sesión para el participante (PWA /rrhh/disciplina/votacion/:periodoId). */
  ipcMain.handle('dr-get-sesion', async (_e, periodoId: number) => {
    const user = await ensurePermission(dataSource, getCurrentUser, P.VOTAR);
    const quien = getRequestUser() ?? user;
    const periodo = await dataSource.getRepository(DrPeriodo).findOne({
      where: { id: periodoId } as any,
      relations: ['encuesta', 'encuesta.grupo', 'encuesta.preguntas'],
    });
    if (!periodo || !periodo.encuesta) fail('NO_ENCONTRADO', 'SESIÓN NO ENCONTRADA');
    const yo = await dataSource.getRepository(Funcionario).findOne({ where: { usuario: { id: quien.id } } as any });
    const { lista } = await participantesDe(dataSource, periodo);
    const mio = yo ? lista.find((c) => c.funcionarioId === yo.id) : undefined;
    if (!mio && !(await esAdmin())) fail('NO_MIEMBRO', 'NO PARTICIPÁS DE ESTA VOTACIÓN');
    const cfg = configDe(periodo);
    const yaVote = yo ? (await dataSource.getRepository(DrParticipacion).count({ where: { periodo: { id: periodo.id }, funcionario: { id: yo.id } } as any })) > 0 : false;
    const abierta = periodo.estado === DrPeriodoEstado.ABIERTO;
    const a = await avanceDe(periodo);
    let ranking: any[] | null = null;
    if (periodo.estado === DrPeriodoEstado.APROBADO && cfg.visibilidadResultado === 'PUBLICO_TOP') {
      ranking = (await rankingDe(dataSource, periodo)).map((r) => ({ posicion: r.posicion, nombre: r.nombre, puntaje: r.puntaje }));
    }
    return {
      periodoId: periodo.id,
      titulo: cfg.titulo,
      descripcion: cfg.descripcion,
      estado: periodo.estado,
      abreEn: periodo.abreEn ?? null,
      cierraEn: periodo.cierraEn ?? null,
      anonima: cfg.anonima !== false,
      obligatoria: !!cfg.obligatoria,
      yaVote,
      puedoVotar: abierta && !!mio?.evaluador && !yaVote,
      preguntas: ((periodo.encuesta as any).preguntas ?? []).filter((q: any) => q.activo).sort((x: any, y: any) => x.orden - y.orden)
        .map((q: any) => ({ id: q.id, texto: q.texto, tipo: q.tipo, escalaMin: q.escalaMin, escalaMax: q.escalaMax ?? null, obligatoria: q.obligatoria })),
      evaluados: lista.filter((c) => c.evaluado && c.funcionarioId !== yo?.id).map((c) => ({ id: c.funcionarioId, nombre: nombreDe(c.funcionario) })),
      avance: { votaron: a.votaron, total: a.total },
      ranking,
    };
  });

  /** Mis sesiones: abiertas donde participo + publicadas (APROBADO) de los últimos 90 días. */
  ipcMain.handle('dr-mis-sesiones', async () => {
    const user = await ensurePermission(dataSource, getCurrentUser, P.VOTAR);
    const yo = await funcionarioDe(dataSource, getRequestUser() ?? user);
    const desde = new Date(Date.now() - 90 * 86400000);
    const periodos = await dataSource.getRepository(DrPeriodo).find({
      where: [{ estado: DrPeriodoEstado.ABIERTO }, { estado: DrPeriodoEstado.APROBADO }] as any,
      relations: ['encuesta', 'encuesta.grupo'],
      order: { id: 'DESC' } as any,
    });
    const out: any[] = [];
    for (const p of periodos) {
      if (!p.encuesta) continue;
      if (p.estado === DrPeriodoEstado.APROBADO) {
        const ref = p.aprobadoEn ?? p.cerradoEn ?? (p.desde as any);
        if (ref && new Date(ref as any).getTime() < desde.getTime()) continue;
      }
      const { lista } = await participantesDe(dataSource, p);
      if (!lista.some((c) => c.funcionarioId === yo.id)) continue;
      const ya = await dataSource.getRepository(DrParticipacion).count({ where: { periodo: { id: p.id }, funcionario: { id: yo.id } } as any });
      out.push({ periodoId: p.id, titulo: configDe(p).titulo, estado: p.estado, cierraEn: p.cierraEn ?? null, yaVote: ya > 0 });
    }
    return out;
  });

  /** Mis resultados (sesiones publicadas donde fui evaluado), con los resguardos de anonimato §3. */
  ipcMain.handle('dr-mis-resultados', async () => {
    const user = await ensurePermission(dataSource, getCurrentUser, P.VOTAR);
    const yo = await funcionarioDe(dataSource, getRequestUser() ?? user);
    const periodos = await dataSource.getRepository(DrPeriodo).find({
      where: { estado: DrPeriodoEstado.APROBADO } as any,
      relations: ['encuesta', 'encuesta.grupo', 'encuesta.preguntas'],
      order: { id: 'DESC' } as any,
    });
    const out: any[] = [];
    for (const p of periodos) {
      if (!p.encuesta) continue;
      const { lista } = await participantesDe(dataSource, p);
      if (!lista.some((c) => c.funcionarioId === yo.id && c.evaluado)) continue;
      const cfg = configDe(p);
      const filas = await dataSource.getRepository(DrVotoAgregado).find({ where: { periodo: { id: p.id } } as any, loadRelationIds: true });
      const preguntas = ((p.encuesta as any).preguntas ?? []).filter((q: any) => q.activo && q.tipo !== 'TEXTO').sort((x: any, y: any) => x.orden - y.orden);
      const valor = (tipo: string, f: any): number | null => {
        const n = Number(f?.cantidad) || 0;
        if (!n) return null;
        if (tipo === 'SI_NO') return round10(((Number(f.conteoSi) || 0) / n) * 100);
        // Sin sumaSimple (sesiones v1) no se muestra: el ponderado no sale a la vista personal.
        if (f.sumaSimple === null || f.sumaSimple === undefined) return null;
        return round05(Number(f.sumaSimple) / n);
      };
      const items = preguntas.map((q: any) => {
        const deQ = filas.filter((f: any) => Number(f.pregunta) === q.id);
        const mia: any = deQ.find((f: any) => Number(f.evaluado) === yo.id);
        const cantidad = Number(mia?.cantidad) || 0;
        const suficiente = cantidad >= cfg.minVotantesVistaPersonal;
        // Promedio del grupo: solo con evaluados que alcanzan el mínimo (sin ponderar).
        // Mínimo 3 evaluados sin contarme: con 2 el promedio del grupo revelaría el resultado del otro.
        const ok = deQ.filter((f: any) => (Number(f.cantidad) || 0) >= cfg.minVotantesVistaPersonal);
        const otros = ok.filter((f: any) => Number(f.evaluado) !== yo.id).length;
        let promedioGrupo: number | null = null;
        if (otros >= 3) {
          const tot = ok.reduce((acc: number, f: any) => acc + (Number(f.cantidad) || 0), 0);
          if (q.tipo === 'SI_NO') promedioGrupo = round10((ok.reduce((acc: number, f: any) => acc + (Number(f.conteoSi) || 0), 0) / tot) * 100);
          else {
            const vals = ok.map((f: any) => valor('ESCALA', f)).filter((v: any) => v !== null) as number[];
            promedioGrupo = vals.length ? round05(vals.reduce((x, y) => x + y, 0) / vals.length) : null;
          }
        }
        return { preguntaId: q.id, texto: q.texto, tipo: q.tipo, miPromedio: suficiente ? valor(q.tipo, mia) : null, cantidad, suficiente, promedioGrupo };
      });
      let posicion: number | null = null;
      if (cfg.visibilidadResultado === 'PUBLICO_TOP') {
        posicion = (await rankingDe(dataSource, p)).find((r) => r.funcionarioId === yo.id)?.posicion ?? null;
      }
      out.push({ periodoId: p.id, titulo: cfg.titulo, fecha: p.desde, preguntas: items, posicion });
    }
    return out;
  });

  /** Resultados (solo período cerrado y con mínimo de votantes). Promedio ponderado por evaluado/pregunta. */
  ipcMain.handle('dr-get-resultados-encuesta', async (_e, periodoId: number) => {
    await ensurePermission(dataSource, getCurrentUser, P.RESULTADOS);
    const periodo = await dataSource.getRepository(DrPeriodo).findOne({ where: { id: periodoId } as any });
    if (!periodo) fail('NO_ENCONTRADO', 'PERÍODO NO ENCONTRADO');
    if (periodo.estado === DrPeriodoEstado.ABIERTO) fail('PERIODO_ABIERTO', 'LOS RESULTADOS SE VEN CON EL PERÍODO CERRADO');
    const votantes = await dataSource.getRepository(DrParticipacion).count({ where: { periodo: { id: periodoId } } as any });
    const minimo = await minVotantes(dataSource);
    if (votantes < minimo) return { votantes, minimo, suficiente: false, filas: [], textos: [] };
    const filas = await dataSource.getRepository(DrVotoAgregado).find({
      where: { periodo: { id: periodoId } } as any,
      relations: ['evaluado', 'evaluado.persona', 'pregunta'],
    });
    const textos = await dataSource.getRepository(DrRespuestaTexto).find({
      where: { periodo: { id: periodoId } } as any,
      relations: ['evaluado', 'evaluado.persona', 'pregunta'],
    });
    return {
      votantes,
      minimo,
      suficiente: true,
      filas: filas.map((f: any) => ({
        evaluadoId: f.evaluado.id,
        evaluado: `${f.evaluado.persona?.nombre ?? ''} ${f.evaluado.persona?.apellido ?? ''}`.trim(),
        preguntaId: f.pregunta.id,
        pregunta: f.pregunta.texto,
        tipo: f.pregunta.tipo,
        promedio: Number(f.sumaPesos) > 0 ? Number(f.sumaPonderada) / Number(f.sumaPesos) : null,
        cantidad: Number(f.cantidad) || 0,
        conteoSi: Number(f.conteoSi) || 0,
        conteoNo: Number(f.conteoNo) || 0,
      })),
      // Sin fechas ni ids de fila: no se puede reconstruir el orden de llegada.
      textos: mezclar(textos.map((t: any) => ({ evaluadoId: t.evaluado.id, preguntaId: t.pregunta.id, texto: t.texto }))),
    };
  });
}
