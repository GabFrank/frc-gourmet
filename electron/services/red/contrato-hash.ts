import { createHash } from 'crypto';

/**
 * Red de convenios (#381): hash v1 de los documentos que se intercambian con FRC Comercial.
 * Tiene que dar EXACTAMENTE lo mismo que el código Java de Comercial (`LoteHash.calcular`),
 * así que replica `LocalDateTime.toString()` y `BigDecimal.toPlainString()`.
 * Contrato: docs/convenios/contrato-red.md.
 */

/** Fecha y hora local (Asunción) sin zona, como la arma Java. */
export interface FechaHoraLocal {
  anio: number;
  mes: number; // 1-12
  dia: number;
  hora: number;
  minuto: number;
  segundo?: number;
  nanos?: number; // 0..999_999_999
}

const dos = (n: number) => String(n).padStart(2, '0');

/**
 * `java.time.LocalDateTime.toString()`: `uuuu-MM-ddTHH:mm`, con `:ss` solo si hay segundos o fracción,
 * y la fracción en grupos de 3, 6 o 9 dígitos.
 */
export function javaLocalDateTime(f: FechaHoraLocal): string {
  const seg = f.segundo ?? 0;
  const nanos = f.nanos ?? 0;
  let s = `${String(f.anio).padStart(4, '0')}-${dos(f.mes)}-${dos(f.dia)}T${dos(f.hora)}:${dos(f.minuto)}`;
  if (seg > 0 || nanos > 0) {
    s += `:${dos(seg)}`;
    if (nanos > 0) {
      if (nanos % 1_000_000 === 0) s += '.' + String(nanos / 1_000_000).padStart(3, '0');
      else if (nanos % 1_000 === 0) s += '.' + String(nanos / 1_000).padStart(6, '0');
      else s += '.' + String(nanos).padStart(9, '0');
    }
  }
  return s;
}

const ZONA_ASUNCION = 'America/Asuncion';

/** Un instante (Date) a fecha y hora local de Asunción, con milisegundos. */
export function aHoraAsuncion(d: Date): FechaHoraLocal {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONA_ASUNCION, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(d);
  const v = (t: string) => Number(partes.find((p) => p.type === t)?.value);
  return {
    anio: v('year'), mes: v('month'), dia: v('day'), hora: v('hour'), minuto: v('minute'), segundo: v('second'),
    nanos: d.getUTCMilliseconds() * 1_000_000,
  };
}

/**
 * `BigDecimal.setScale(escala, UNNECESSARY|HALF_UP).toPlainString()` para montos que vienen como número o texto.
 * Trabaja con texto/BigInt para no perder precisión.
 */
export function montoPlano(monto: number | string | bigint, escala: number, modo: 'EXACTO' | 'HALF_UP' = 'EXACTO'): string {
  let txt = typeof monto === 'bigint' ? monto.toString() : typeof monto === 'number' ? numeroATexto(monto) : monto.trim();
  if (!/^-?\d+(\.\d+)?$/.test(txt)) throw new Error(`Monto inválido para el hash: ${monto}`);
  const negativo = txt.startsWith('-');
  if (negativo) txt = txt.slice(1);
  const [ent, dec = ''] = txt.split('.');
  // Redondeo HALF_UP a `escala` decimales sobre el entero escalado.
  const relleno = (dec + '0'.repeat(escala + 1)).slice(0, escala + 1);
  if (modo === 'EXACTO' && /[1-9]/.test(dec.slice(escala))) {
    // Java RoundingMode.UNNECESSARY: más decimales que la escala es un error, no se redondea.
    throw new Error(`El monto ${monto} tiene más de ${escala} decimales`);
  }
  let escalado = BigInt(ent + relleno.slice(0, escala) || '0');
  if (modo === 'HALF_UP' && Number(relleno[escala]) >= 5) escalado += 1n;
  let s = escalado.toString();
  if (escala > 0) {
    s = s.padStart(escala + 1, '0');
    s = `${s.slice(0, -escala)}.${s.slice(-escala)}`;
  }
  const esCero = escalado === 0n;
  return negativo && !esCero ? `-${s}` : s;
}

function numeroATexto(n: number): string {
  if (!Number.isFinite(n)) throw new Error(`Monto inválido para el hash: ${n}`);
  // toFixed(12) evita la notación exponencial; montos de la red tienen como mucho 2 decimales.
  return n.toFixed(12).replace(/\.?0+$/, '') || '0';
}

const vacio = (x: unknown) => (x === null || x === undefined ? '' : String(x));

/** `String.trim()` de Java: saca solo caracteres <= U+0020 de las puntas (no los espacios Unicode). */
export function javaTrim(s: string): string {
  let a = 0;
  let b = s.length;
  while (a < b && s.charCodeAt(a) <= 0x20) a++;
  while (b > a && s.charCodeAt(b - 1) <= 0x20) b--;
  return s.slice(a, b);
}

/** `DeudaHash.concepto`: trim de Java + NFC; null como vacío. */
export function textoCanonico(c: string | null | undefined): string {
  return c === null || c === undefined ? '' : javaTrim(c).normalize('NFC');
}

/** Escala del monto según la moneda (como `DeudaHash.escala`): PYG 0, el resto 2. */
export function escalaMoneda(monedaIso: string): number {
  return monedaIso.toUpperCase() === 'PYG' ? 0 : 2;
}

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

export interface LoteItemHash {
  itemUuid: string;
  tipo: 'CONSUMO' | 'AJUSTE' | 'ARRASTRE';
  idRemoto?: number | string | null;
  documento?: string | null;
  nombre?: string | null;
  ventaCreditoId?: number | string | null;
  sucursalId?: number | string | null;
  cuotaId?: number | string | null;
  cuotaSucursalId?: number | string | null;
  /** Ya formateada con `javaLocalDateTime`, o null en AJUSTE/ARRASTRE. */
  fechaVenta?: string | null;
  monto: number | string;
  ajusteDe?: string | null;
}

export interface LoteHash {
  uuid: string;
  version: number;
  rucAcreedora: string;
  rucEmpleadora: string;
  tipo: 'MENSUAL' | 'EGRESO';
  periodo: string; // YYYY-MM
  inicio: string; // javaLocalDateTime
  corte: string; // javaLocalDateTime
  monedaIso: string;
  total: number | string;
  items: LoteItemHash[];
}

/** Hash v1 del lote (contrato-lote.md). SHA-256 en hex. */
export function hashLote(l: LoteHash): string {
  const cabecera = [
    'v1', l.uuid, l.version, l.rucAcreedora, l.rucEmpleadora, l.tipo, l.periodo, l.inicio, l.corte,
    vacio(l.monedaIso).toUpperCase(), montoPlano(l.total, 0),
  ].map(vacio).join('|');
  const items = [...l.items]
    .sort((a, b) => (a.itemUuid < b.itemUuid ? -1 : a.itemUuid > b.itemUuid ? 1 : 0))
    .map((i) => [
      i.itemUuid, i.tipo, i.idRemoto, i.documento, textoCanonico(i.nombre),
      i.ventaCreditoId, i.sucursalId, i.cuotaId, i.cuotaSucursalId, i.fechaVenta, montoPlano(i.monto, 0), i.ajusteDe,
    ].map(vacio).join('|'));
  return sha256([cabecera, ...items].join('\n'));
}

export interface DeudaHashDatos {
  uuid: string;
  tipo: string;
  rucAcreedora: string;
  rucDeudora: string;
  monedaIso: string;
  monto: number | string;
  fechaDocumento: string; // YYYY-MM-DD (LocalDate.toString)
  fechaVencimiento?: string | null;
  cuotas?: number | null;
  interes?: number | string | null;
  concepto?: string | null;
}

/** Hash v1 de una deuda entre empresas (`DeudaHash.calcular` de Comercial). */
export function hashDeuda(d: DeudaHashDatos): string {
  return sha256([
    'v1', d.uuid, d.tipo, d.rucAcreedora, d.rucDeudora, d.monedaIso.toUpperCase(),
    montoPlano(d.monto, escalaMoneda(d.monedaIso)),
    d.fechaDocumento, vacio(d.fechaVencimiento), vacio(d.cuotas),
    d.interes === null || d.interes === undefined ? '' : montoPlano(d.interes, 4, 'HALF_UP'),
    textoCanonico(d.concepto),
  ].join('|'));
}

/**
 * Hash de un movimiento de plata de una deuda (`DeudaMovimientoService.hash` de Comercial, G2b): monto siempre con
 * 2 decimales y sin redondeo, también en PYG; uuids en minúscula; `devuelve` null como vacío.
 */
export function hashMovimiento(uuid: string, deudaUuid: string, tipo: string, monto: number | string, devuelve?: string | null): string {
  return sha256([uuid.toLowerCase(), deudaUuid.toLowerCase(), tipo, montoPlano(monto, 2), devuelve ? devuelve.toLowerCase() : ''].join('|'));
}

/** Orden de `String.compareTo` de Java (unidades UTF-16), no el de localeCompare. */
const compararJava = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Hash de una compensación (`CompensacionService.hash` de Comercial, G2c): montos con 2 decimales HALF_UP; ítems
 * «deuda:monto» ordenados y unidos con «;»; RUC tal cual.
 */
export function hashCompensacion(uuid: string, rucProponente: string, rucArbitra: string, iso: string, monto: number | string,
                                 items: { deuda: string; monto: number | string }[]): string {
  const partes = items.map((it) => `${it.deuda.toLowerCase()}:${montoPlano(it.monto, 2, 'HALF_UP')}`).sort(compararJava);
  return sha256([uuid.toLowerCase(), rucProponente, rucArbitra, iso, montoPlano(monto, 2, 'HALF_UP'), partes.join(';')].join('|'));
}
