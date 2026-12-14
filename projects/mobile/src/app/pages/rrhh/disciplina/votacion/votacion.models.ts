/**
 * Votaciones v2 (PWA): tipos y mapeo de los canales dr-get-sesion, dr-mis-sesiones y
 * dr-mis-resultados. Ver docs/planes/PLAN-votaciones-v2.md §2 (9-10) y §3.
 */

export type TipoPregunta = 'ESCALA' | 'SI_NO' | 'TEXTO';
export type Valor = number | boolean | string | null;
export type EstadoSesion = 'ABIERTO' | 'CERRADO' | 'APROBADO';

export interface PreguntaVM {
  id: number;
  texto: string;
  tipo: TipoPregunta;
  obligatoria: boolean;
  valores: number[];
}

export interface EvaluadoVM {
  id: number;
  nombre: string;
}

export interface RankingVM {
  posicion: number;
  nombre: string;
  puntaje: number | null;
}

export interface SesionVM {
  periodoId: number;
  titulo: string;
  descripcion: string;
  estado: EstadoSesion;
  abreEn: string | null;
  cierraEn: string | null;
  anonima: boolean;
  obligatoria: boolean;
  yaVote: boolean;
  puedoVotar: boolean;
  preguntas: PreguntaVM[];
  evaluados: EvaluadoVM[];
  avance: { votaron: number; total: number } | null;
  ranking: RankingVM[] | null;
}

export interface SesionItemVM {
  periodoId: number;
  titulo: string;
  estado: EstadoSesion;
  cierraEn: string | null;
  yaVote: boolean;
}

export interface ResultadoPreguntaVM {
  preguntaId: number;
  texto: string;
  miPromedio: number | null;
  cantidad: number;
  suficiente: boolean;
  promedioGrupo: number | null;
}

export interface ResultadoSesionVM {
  periodoId: number;
  titulo: string;
  fecha: string | null;
  preguntas: ResultadoPreguntaVM[];
  posicion: number | null;
}

/** Escala sin máximo configurado: se muestra hasta min+4 (5 opciones). */
const ESCALA_OPCIONES_DEFAULT = 5;

const num = (v: any): number | null => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v));

export function mapPregunta(q: any): PreguntaVM {
  const tipo: TipoPregunta = q?.tipo;
  const valores: number[] = [];
  if (tipo === 'ESCALA') {
    const min = Number(q.escalaMin ?? 1);
    const max = q.escalaMax != null ? Number(q.escalaMax) : min + ESCALA_OPCIONES_DEFAULT - 1;
    for (let v = min; v <= max; v++) valores.push(v);
  }
  return { id: q.id, texto: q.texto ?? '', tipo, obligatoria: q.obligatoria !== false, valores };
}

export function mapSesion(s: any): SesionVM {
  return {
    periodoId: Number(s?.periodoId),
    titulo: s?.titulo || 'Votación',
    descripcion: s?.descripcion || '',
    estado: (s?.estado as EstadoSesion) || 'ABIERTO',
    abreEn: s?.abreEn ?? null,
    cierraEn: s?.cierraEn ?? null,
    // Ante la duda se trata como anónima (el aviso fuerte es el seguro).
    anonima: s?.anonima !== false,
    obligatoria: !!s?.obligatoria,
    yaVote: !!s?.yaVote,
    puedoVotar: !!s?.puedoVotar,
    preguntas: (s?.preguntas ?? []).map(mapPregunta),
    evaluados: (s?.evaluados ?? []).map((e: any) => ({ id: e.id, nombre: e.nombre || `#${e.id}` })),
    avance: s?.avance ? { votaron: Number(s.avance.votaron) || 0, total: Number(s.avance.total) || 0 } : null,
    ranking: Array.isArray(s?.ranking)
      ? s.ranking.map((r: any) => ({ posicion: Number(r.posicion), nombre: r.nombre ?? '', puntaje: num(r.puntaje) }))
      : null,
  };
}

export function mapSesionItem(s: any): SesionItemVM {
  return {
    periodoId: Number(s?.periodoId),
    titulo: s?.titulo || 'Votación',
    estado: (s?.estado as EstadoSesion) || 'ABIERTO',
    cierraEn: s?.cierraEn ?? null,
    yaVote: !!s?.yaVote,
  };
}

export function mapResultado(r: any): ResultadoSesionVM {
  return {
    periodoId: Number(r?.periodoId),
    titulo: r?.titulo || 'Votación',
    fecha: r?.fecha ?? null,
    posicion: num(r?.posicion),
    preguntas: (r?.preguntas ?? []).map((q: any) => ({
      preguntaId: q.preguntaId,
      texto: q.texto ?? '',
      miPromedio: num(q.miPromedio),
      cantidad: Number(q.cantidad) || 0,
      suficiente: q.suficiente === true,
      promedioGrupo: num(q.promedioGrupo),
    })),
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Fecha y hora local «dd/MM/yyyy HH:mm» (los instantes vienen en ISO/UTC). */
export function fechaHora(f: string | Date | null | undefined): string {
  if (!f) return '-';
  const d = f instanceof Date ? f : new Date(f);
  if (isNaN(d.getTime())) return String(f);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Solo fecha «dd/MM/yyyy»; si viene 'YYYY-MM-DD' no pasa por zona horaria. */
export function fechaCorta(f: string | Date | null | undefined): string {
  if (!f) return '-';
  if (typeof f === 'string') {
    const m = f.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  }
  return fechaHora(f).slice(0, 10);
}

export const ESTADO_SESION_TEXTO: Record<EstadoSesion, string> = {
  ABIERTO: 'Abierta',
  CERRADO: 'Cerrada',
  APROBADO: 'Resultados publicados',
};
