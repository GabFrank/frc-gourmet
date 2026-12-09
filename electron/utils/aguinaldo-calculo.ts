/**
 * Cálculo del aguinaldo, como en FRC Comercial (`AguinaldoCalculator`):
 * salario base × meses devengados / 12, proporcional desde la fecha de ingreso.
 *
 * - `montoCalculado`: devengado hasta el fin del mes de `fechaCorte`.
 * - `montoProyectado`: lo que se va a deber al 31/12 (informativo).
 *
 * Un mes parcial (ingreso o egreso a mitad de mes) cuenta por días.
 * Función pura: sin base de datos, para poder testearla sola.
 */

export interface AguinaldoCalculoInput {
  salarioBase: number;
  anio: number;
  fechaIngreso?: string | Date | null;
  fechaEgreso?: string | Date | null;
  fechaCorte: Date;
}

export interface AguinaldoCalculoResultado {
  montoCalculado: number;
  montoProyectado: number;
  mesesDevengados: number;
  mesesProyectados: number;
}

function aFecha(v: string | Date | null | undefined): Date | null {
  if (!v) return null;
  if (v instanceof Date) return new Date(v.getFullYear(), v.getMonth(), v.getDate());
  const [y, m, d] = String(v).slice(0, 10).split('-').map((n) => parseInt(n, 10));
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

const DIA_MS = 24 * 60 * 60 * 1000;
function diasEntre(a: Date, b: Date): number {
  // inclusive; las fechas son medianoche local
  return Math.round((b.getTime() - a.getTime()) / DIA_MS) + 1;
}

/** Meses (con fracción) entre `desde` y `hasta` dentro del año. */
export function mesesEnAnio(anio: number, desde: Date, hasta: Date): number {
  let total = 0;
  for (let m = 0; m < 12; m++) {
    const ini = new Date(anio, m, 1);
    const fin = new Date(anio, m + 1, 0);
    const a = desde > ini ? desde : ini;
    const b = hasta < fin ? hasta : fin;
    if (a > b) continue;
    total += diasEntre(a, b) / diasEntre(ini, fin);
  }
  return total;
}

export function calcularAguinaldoMonto(input: AguinaldoCalculoInput): AguinaldoCalculoResultado {
  const { anio } = input;
  const salario = Number(input.salarioBase) || 0;
  const inicioAnio = new Date(anio, 0, 1);
  const finAnio = new Date(anio, 11, 31);
  const ingreso = aFecha(input.fechaIngreso);
  const egreso = aFecha(input.fechaEgreso);
  const desde = ingreso && ingreso > inicioAnio ? ingreso : inicioAnio;
  const tope = egreso && egreso < finAnio ? egreso : finAnio;

  const corte = new Date(input.fechaCorte.getFullYear(), input.fechaCorte.getMonth() + 1, 0);
  const hastaCalc = corte < tope ? corte : tope;

  const mesesDevengados = hastaCalc >= desde ? mesesEnAnio(anio, desde, hastaCalc) : 0;
  const mesesProyectados = tope >= desde ? mesesEnAnio(anio, desde, tope) : 0;

  return {
    montoCalculado: Math.round((salario * mesesDevengados) / 12),
    montoProyectado: Math.round((salario * mesesProyectados) / 12),
    mesesDevengados: +mesesDevengados.toFixed(2),
    mesesProyectados: +mesesProyectados.toFixed(2),
  };
}
