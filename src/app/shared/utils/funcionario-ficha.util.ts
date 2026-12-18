/**
 * Ficha del funcionario (solicitudes en la PWA): qué datos faltan, validación de CI y lectura de
 * coordenadas desde un link de Google Maps. Funciones puras: las usan el servidor (que es quien
 * decide) y la PWA (que solo muestra). Ver docs/planes/PLAN-solicitudes-funcionario.md.
 */

export type FichaCampo =
  | 'FOTO'
  | 'NOMBRE'
  | 'APELLIDO'
  | 'CI'
  | 'TELEFONO'
  | 'UBICACION'
  | 'EMERGENCIA_NOMBRE'
  | 'EMERGENCIA_TELEFONO';

export const FICHA_CAMPO_ETIQUETA: Record<FichaCampo, string> = {
  FOTO: 'Foto',
  NOMBRE: 'Nombre',
  APELLIDO: 'Apellido',
  CI: 'Cédula de identidad',
  TELEFONO: 'Teléfono',
  UBICACION: 'Ubicación de tu casa',
  EMERGENCIA_NOMBRE: 'Contacto de emergencia: nombre',
  EMERGENCIA_TELEFONO: 'Contacto de emergencia: teléfono',
};

export const GRUPOS_SANGUINEOS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'NO_SABE'] as const;

export interface FichaDatos {
  imageUrl?: string | null;
  nombre?: string | null;
  apellido?: string | null;
  documento?: string | null;
  telefono?: string | null;
  lat?: number | string | null;
  lng?: number | string | null;
  emergenciaNombre?: string | null;
  emergenciaTelefono?: string | null;
}

const lleno = (v: unknown) => typeof v === 'string' ? v.trim().length > 0 : v !== null && v !== undefined;

/** Coordenada válida (número finito dentro de rango, y no el 0,0 de un GPS sin señal). */
export function coordenadasValidas(lat: unknown, lng: unknown): boolean {
  const a = Number(lat);
  const b = Number(lng);
  if (lat === null || lat === undefined || lat === '' || lng === null || lng === undefined || lng === '') return false;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  if (Math.abs(a) > 90 || Math.abs(b) > 180) return false;
  return !(a === 0 && b === 0);
}

/** Datos obligatorios que faltan para poder hacer una solicitud (vacío = ficha completa). */
export function fichaFaltantes(f: FichaDatos | null | undefined): FichaCampo[] {
  const d = f ?? {};
  const faltan: FichaCampo[] = [];
  if (!lleno(d.imageUrl)) faltan.push('FOTO');
  if (!lleno(d.nombre)) faltan.push('NOMBRE');
  if (!lleno(d.apellido)) faltan.push('APELLIDO');
  if (!lleno(d.documento)) faltan.push('CI');
  if (!telefonoValido(d.telefono)) faltan.push('TELEFONO');
  if (!coordenadasValidas(d.lat, d.lng)) faltan.push('UBICACION');
  if (!lleno(d.emergenciaNombre)) faltan.push('EMERGENCIA_NOMBRE');
  if (!telefonoValido(d.emergenciaTelefono)) faltan.push('EMERGENCIA_TELEFONO');
  return faltan;
}

/** CI paraguaya: solo dígitos (se aceptan puntos y espacios al escribir), de 5 a 9. Devuelve la CI limpia o null. */
export function normalizarCi(ci: unknown): string | null {
  if (ci === null || ci === undefined) return null;
  const limpio = String(ci).replace(/[.\s-]/g, '');
  return /^\d{5,9}$/.test(limpio) ? limpio : null;
}

/** Teléfono: al menos 6 dígitos (acepta +, espacios, guiones y paréntesis). */
export function telefonoValido(tel: unknown): boolean {
  if (tel === null || tel === undefined) return false;
  const s = String(tel).trim();
  if (!/^[+\d\s()-]+$/.test(s)) return false;
  return s.replace(/\D/g, '').length >= 6;
}

export type MapsLink =
  | { ok: true; lat: number; lng: number }
  | { ok: false; motivo: 'VACIO' | 'LINK_CORTO' | 'SIN_COORDENADAS' };

/**
 * Coordenadas de un link de Google Maps o de un texto «lat, lng».
 * Prioridad: el lugar marcado (`!3d…!4d…`), después `q=`/`query=`/`ll=`, después el centro del mapa (`@lat,lng`).
 * Los links cortos (maps.app.goo.gl, goo.gl/maps) no traen coordenadas: hay que abrirlos y copiar el largo.
 */
export function coordenadasDeLinkMaps(texto: unknown): MapsLink {
  const s = String(texto ?? '').trim();
  if (!s) return { ok: false, motivo: 'VACIO' };
  let t = s;
  try { t = decodeURIComponent(s); } catch { /* se usa tal cual */ }
  const num = '(-?\\d{1,3}(?:\\.\\d+)?)';
  const probar = (re: RegExp): MapsLink | null => {
    const m = t.match(re);
    if (!m) return null;
    const lat = Number(m[1]);
    const lng = Number(m[2]);
    return coordenadasValidas(lat, lng) ? { ok: true, lat, lng } : null;
  };
  const r =
    probar(new RegExp(`!3d${num}!4d${num}`)) ??
    probar(new RegExp(`[?&](?:q|query|ll|destination)=(?:loc:)?${num}\\s*,\\s*${num}`)) ??
    probar(new RegExp(`@${num},${num}`)) ??
    probar(new RegExp(`^${num}\\s*,\\s*${num}$`));
  if (r) return r;
  if (/(?:maps\.app\.goo\.gl|goo\.gl\/maps)/i.test(t)) return { ok: false, motivo: 'LINK_CORTO' };
  return { ok: false, motivo: 'SIN_COORDENADAS' };
}

/** Link para abrir un punto en Google Maps. */
export function linkGoogleMaps(lat: number | string, lng: number | string): string {
  return `https://www.google.com/maps/search/?api=1&query=${Number(lat)},${Number(lng)}`;
}
