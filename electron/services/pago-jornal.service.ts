import { DataSource, EntityManager } from 'typeorm';
import { GastoCaja } from '../../src/app/database/entities/financiero/gasto-caja.entity';
import { GastoCategoria } from '../../src/app/database/entities/financiero/gasto-categoria.entity';
import { Funcionario } from '../../src/app/database/entities/rrhh/funcionario.entity';
import { Asistencia } from '../../src/app/database/entities/rrhh/asistencia.entity';
import { Turno } from '../../src/app/database/entities/rrhh/turno.entity';
import { AsistenciaEstado } from '../../src/app/database/entities/rrhh/asistencia-estado.enum';
import { CATEGORIA_ENTREGADORES, CATEGORIA_JORNALES } from '../../src/app/database/migrations/1795800000000-PagoJornalPdv';

/**
 * Pago de jornal en el PdV (docs/planes/PLAN-pago-jornal-pdv.md).
 *
 * Un pago es un `GastoCaja` más (descuenta del cajón y entra al resumen de
 * cierre igual que un gasto común) con el vínculo al funcionario, el turno y
 * la asistencia que marca. Todo corre con el `manager` de la transacción del
 * handler, la misma que toma el guard de caja abierta.
 */

export const TIPO_PAGO_JORNAL = 'JORNAL';
export const TIPO_PAGO_ENTREGADOR = 'ENTREGADOR';
export const METODO_REGISTRO_PAGO_JORNAL = 'PAGO_JORNAL';
/** Días pagados en los últimos 30 desde los que el reporte marca habitualidad. */
export const UMBRAL_HABITUALIDAD_DEFAULT = 15;

export const ERROR_JORNAL_DUPLICADO = 'JORNAL_DUPLICADO';

export interface PagoJornalInput {
  cajaId: number;
  tipo: 'JORNAL' | 'ENTREGADOR';
  funcionarioId?: number;
  /** Uno o varios turnos: un gasto (y una asistencia) por turno. */
  turnoIds?: number[];
  /** Monto POR TURNO (JORNAL) o total (ENTREGADOR). */
  monto: number;
  /** Obligatorio si el monto por turno no es el `valorJornal` del funcionario. */
  montoMotivo?: string;
  extra?: { monto: number; motivo: string } | null;
  beneficiarioNombre?: string;
  observacion?: string;
  monedaId?: number;
  formaPagoId?: number;
  fecha?: string | Date;
  confirmarDuplicado?: boolean;
}

const limpiar = (s: any): string => String(s ?? '').toUpperCase().replace(/\s+/g, ' ').trim();

/** Fecha local YYYY-MM-DD (la asistencia es por día del local, no UTC). */
export function fechaLocalISO(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const ddmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

function nombreFuncionario(f: any): string {
  const p = f?.persona;
  return limpiar([p?.nombre, p?.apellido].filter(Boolean).join(' ')) || `FUNCIONARIO #${f?.id}`;
}

/** Subcategoría PERSONAL › <nombre>; la crea si una base vieja no la tiene. */
export async function resolverCategoriaPersonal(manager: EntityManager, nombre: string): Promise<GastoCategoria> {
  const repo = manager.getRepository(GastoCategoria);
  let padre = await repo.createQueryBuilder('c')
    .where('UPPER(c.nombre) = :n', { n: 'PERSONAL' }).andWhere('c.padre_id IS NULL')
    .orderBy('c.id', 'ASC').getOne();
  if (!padre) padre = await repo.save(repo.create({ nombre: 'PERSONAL', activo: true }));
  let cat = await repo.createQueryBuilder('c')
    .where('UPPER(c.nombre) = :n', { n: nombre }).andWhere('c.padre_id = :p', { p: padre.id })
    .getOne();
  if (!cat) cat = await repo.save(repo.create({ nombre, padre: { id: padre.id } as any, activo: true }));
  return cat;
}

/**
 * Crea el/los gastos del pago. Devuelve los gastos creados.
 * Lanza `JORNAL_DUPLICADO: …` si ese funcionario ya cobró ese turno ese día y
 * no vino `confirmarDuplicado`.
 */
export async function crearPagoJornal(
  manager: EntityManager,
  data: PagoJornalInput,
  usuarioId: number | null | undefined,
): Promise<GastoCaja[]> {
  const repoGasto = manager.getRepository(GastoCaja);
  const isPg = manager.connection.options.type === 'postgres';
  const fecha = data.fecha ? new Date(data.fecha) : new Date();
  const dia = fechaLocalISO(fecha);
  const monto = Number(data.monto);
  if (!monto || monto <= 0) throw new Error('El monto debe ser mayor a cero');
  const usuario = usuarioId ? ({ id: usuarioId } as any) : null;
  const base = {
    caja: { id: data.cajaId } as any,
    moneda: data.monedaId ? ({ id: data.monedaId } as any) : null,
    formaPago: data.formaPagoId ? ({ id: data.formaPagoId } as any) : null,
    fecha,
    estado: 'ACTIVO',
    createdBy: usuario,
    updatedBy: usuario,
  };

  if (data.tipo === TIPO_PAGO_ENTREGADOR) {
    const nombre = limpiar(data.beneficiarioNombre);
    if (!nombre) throw new Error('Falta el nombre del entregador');
    if (nombre.length > 120) throw new Error('El nombre del entregador es demasiado largo');
    const cat = await resolverCategoriaPersonal(manager, CATEGORIA_ENTREGADORES);
    const obs = limpiar(data.observacion);
    const g = repoGasto.create({
      ...base,
      gastoCategoria: { id: cat.id } as any,
      descripcion: `ENTREGADOR ${nombre} – ${ddmm(dia)}${obs ? ` – ${obs}` : ''}`.slice(0, 255),
      monto,
      tipoPago: TIPO_PAGO_ENTREGADOR,
      beneficiarioNombre: nombre,
      asistenciaCreadaPorPago: false,
    } as any);
    return [(await repoGasto.save(g)) as any];
  }

  if (data.tipo !== TIPO_PAGO_JORNAL) throw new Error('Tipo de pago inválido');
  if (!data.funcionarioId) throw new Error('Falta el jornalero');
  const turnoIds = Array.from(new Set((data.turnoIds || []).map(Number).filter(Boolean)));
  if (!turnoIds.length) throw new Error('Elegí al menos un turno');

  // Bloqueo del funcionario: dos terminales pagando el mismo turno a la vez se
  // serializan acá y la segunda ve el pago de la primera (anti-duplicado).
  const qbF = manager.getRepository(Funcionario).createQueryBuilder('f')
    .leftJoinAndSelect('f.persona', 'persona')
    .where('f.id = :id', { id: data.funcionarioId });
  if (isPg) qbF.setLock('pessimistic_write', undefined, ['f']);
  const func: any = await qbF.getOne();
  if (!func) throw new Error(`Funcionario ${data.funcionarioId} no encontrado`);
  if (!func.activo) throw new Error(`${nombreFuncionario(func)} está inactivo`);
  if (!func.esJornalero) throw new Error(`${nombreFuncionario(func)} no está cargado como jornalero`);

  const valorJornal = func.valorJornal != null ? Number(func.valorJornal) : null;
  const motivo = limpiar(data.montoMotivo);
  const difiere = valorJornal == null || Math.abs(valorJornal - monto) >= 0.005;
  if (difiere && !motivo) {
    throw new Error(valorJornal == null
      ? 'Este jornalero no tiene jornal cargado: poné el motivo del monto'
      : 'El monto no es el jornal cargado: poné el motivo');
  }

  // Todo lo validable va ANTES de escribir: en SQLite no hay transacción y un
  // error a mitad de camino dejaría gastos sueltos.
  const extraMonto = data.extra ? Number(data.extra.monto) || 0 : 0;
  const extraMotivo = limpiar(data.extra?.motivo);
  if (extraMonto < 0) throw new Error('El extra no puede ser negativo');
  if (extraMonto > 0 && !extraMotivo) throw new Error('Poné el motivo del extra');

  const turnos = await manager.getRepository(Turno).findByIds(turnoIds);
  if (turnos.length !== turnoIds.length) throw new Error('Turno inválido');

  // Anti-duplicado: mismo funcionario, mismo día local, mismo turno, ACTIVO.
  const yaPagados: any[] = await repoGasto.createQueryBuilder('g')
    .leftJoinAndSelect('g.turno', 'turno')
    .where('g.funcionario_id = :f', { f: func.id })
    .andWhere('g.tipo_pago = :t', { t: TIPO_PAGO_JORNAL })
    .andWhere('g.estado = :e', { e: 'ACTIVO' })
    .andWhere('g.turno_id IN (:...ts)', { ts: turnoIds })
    .andWhere('g.fecha >= :d0', { d0: new Date(`${dia}T00:00:00`) })
    .andWhere('g.fecha <= :d1', { d1: new Date(`${dia}T23:59:59.999`) })
    .getMany();
  const dup = yaPagados.filter((g) => fechaLocalISO(new Date(g.fecha)) === dia);
  if (dup.length && !data.confirmarDuplicado) {
    const nombres = Array.from(new Set(dup.map((g) => g.turno?.nombre))).join(', ');
    throw new Error(`${ERROR_JORNAL_DUPLICADO}: ${nombreFuncionario(func)} ya cobró hoy el turno ${nombres}`);
  }

  const cat = await resolverCategoriaPersonal(manager, CATEGORIA_JORNALES);
  const repoAsis = manager.getRepository(Asistencia);
  const nombre = nombreFuncionario(func);
  const creados: GastoCaja[] = [];

  for (const turno of turnos) {
    let asis: any = await repoAsis.createQueryBuilder('a')
      .where('a.funcionario_id = :f', { f: func.id })
      .andWhere('a.turno_id = :t', { t: turno.id })
      .andWhere('a.fecha = :d', { d: dia })
      .getOne();
    let creada = false;
    if (!asis) {
      asis = await repoAsis.save(repoAsis.create({
        funcionario: { id: func.id } as any,
        turno: { id: turno.id } as any,
        fecha: dia as any,
        estado: AsistenciaEstado.PRESENTE,
        metodoRegistro: METODO_REGISTRO_PAGO_JORNAL,
        registradoPor: usuario,
        createdBy: usuario,
        updatedBy: usuario,
      } as any));
      creada = true;
    }
    const g = repoGasto.create({
      ...base,
      gastoCategoria: { id: cat.id } as any,
      descripcion: `JORNAL ${nombre} – ${limpiar(turno.nombre)} – ${ddmm(dia)}`.slice(0, 255),
      monto,
      tipoPago: TIPO_PAGO_JORNAL,
      funcionario: { id: func.id } as any,
      turno: { id: turno.id } as any,
      asistenciaId: asis.id,
      asistenciaCreadaPorPago: creada,
      montoMotivo: difiere ? motivo.slice(0, 255) : null,
    } as any);
    creados.push((await repoGasto.save(g)) as any);
  }

  if (extraMonto > 0) {
    const mot = extraMotivo;
    const g = repoGasto.create({
      ...base,
      gastoCategoria: { id: cat.id } as any,
      descripcion: `EXTRA JORNAL ${nombre} – ${mot} – ${ddmm(dia)}`.slice(0, 255),
      monto: extraMonto,
      tipoPago: TIPO_PAGO_JORNAL,
      funcionario: { id: func.id } as any,
      asistenciaCreadaPorPago: false,
      montoMotivo: mot.slice(0, 255),
    } as any);
    creados.push((await repoGasto.save(g)) as any);
  }
  return creados;
}

/**
 * Al anular un pago: borra la asistencia SOLO si la creó este pago y ningún
 * otro pago activo la sigue usando. Las asistencias de RRHH no se tocan.
 */
export async function liberarAsistenciaDePago(manager: EntityManager, gasto: any): Promise<boolean> {
  if (!gasto?.asistenciaId || !gasto.asistenciaCreadaPorPago) return false;
  const otros = await manager.getRepository(GastoCaja).createQueryBuilder('g')
    .where('g.asistencia_id = :a', { a: gasto.asistenciaId })
    .andWhere('g.estado = :e', { e: 'ACTIVO' })
    .andWhere('g.id <> :id', { id: gasto.id })
    .getCount();
  if (otros > 0) return false;
  const res = await manager.getRepository(Asistencia).createQueryBuilder()
    .delete().where('id = :id', { id: gasto.asistenciaId })
    .andWhere('metodo_registro = :m', { m: METODO_REGISTRO_PAGO_JORNAL })
    .execute();
  return (res.affected ?? 0) > 0;
}

/** Jornaleros activos para el PdV: solo lo necesario, sin salario ni IPS. */
export async function listarJornalerosPdv(ds: DataSource | EntityManager): Promise<any[]> {
  const rows = await ds.getRepository(Funcionario).createQueryBuilder('f')
    .leftJoin('f.persona', 'p')
    .select(['f.id', 'f.valorJornal', 'p.id', 'p.nombre', 'p.apellido'])
    .where('f.activo = :a', { a: true }).andWhere('f.esJornalero = :j', { j: true })
    .orderBy('p.nombre', 'ASC').getMany();
  return rows.map((f: any) => ({
    id: f.id,
    nombre: nombreFuncionario(f),
    valorJornal: f.valorJornal != null ? Number(f.valorJornal) : null,
  }));
}

/** Nombres de entregadores ya usados (autocompletar). */
export async function listarEntregadoresUsados(ds: DataSource | EntityManager): Promise<string[]> {
  const rows = await ds.getRepository(GastoCaja).createQueryBuilder('g')
    .select('DISTINCT g.beneficiario_nombre', 'nombre')
    .where('g.tipo_pago = :t', { t: TIPO_PAGO_ENTREGADOR })
    .andWhere('g.beneficiario_nombre IS NOT NULL')
    .orderBy('nombre', 'ASC').getRawMany();
  return rows.map((r: any) => r.nombre).filter(Boolean);
}

/** Lunes (YYYY-MM-DD) de la semana de una fecha ISO. */
function lunesDe(iso: string): string {
  const d = new Date(`${iso}T12:00:00`);
  const dow = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - dow);
  return fechaLocalISO(d);
}

/**
 * Reporte de jornales: por persona (días, turnos, total, días en los últimos
 * 30 → alerta de habitualidad), por semana y por mes, entregadores aparte, y
 * cuántos gastos de PERSONAL siguen saliendo por «Gastos» común (transición).
 */
export async function reporteJornales(
  ds: DataSource | EntityManager,
  filtros: { desde?: string; hasta?: string; funcionarioId?: number; umbralDias?: number } = {},
): Promise<any> {
  const hoy = new Date();
  const hasta = filtros.hasta || fechaLocalISO(hoy);
  const desde = filtros.desde || fechaLocalISO(new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() - 30));
  const umbral = Number(filtros.umbralDias) || UMBRAL_HABITUALIDAD_DEFAULT;
  const ini = new Date(`${desde}T00:00:00`);
  const fin = new Date(`${hasta}T23:59:59.999`);
  const hace30 = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() - 30);

  // Ventana: desde el menor entre `desde` y hace 30 días (para la alerta).
  const iniQ = ini < hace30 ? ini : hace30;
  const qb = ds.getRepository(GastoCaja).createQueryBuilder('g')
    .leftJoin('g.funcionario', 'f').leftJoin('f.persona', 'p').leftJoin('g.turno', 't')
    .select(['g.id', 'g.fecha', 'g.monto', 'g.tipoPago', 'g.beneficiarioNombre', 'g.montoMotivo', 'g.asistenciaId',
      'f.id', 'p.nombre', 'p.apellido', 't.id', 't.nombre'])
    .where('g.estado = :e', { e: 'ACTIVO' })
    .andWhere('g.tipo_pago IS NOT NULL')
    .andWhere('g.fecha >= :i', { i: iniQ }).andWhere('g.fecha <= :fin', { fin });
  if (filtros.funcionarioId) qb.andWhere('g.funcionario_id = :fid', { fid: filtros.funcionarioId });
  const rows: any[] = await qb.getMany();

  const personas = new Map<string, any>();
  const entregadores = new Map<string, any>();
  const semanas = new Map<string, any>();
  const meses = new Map<string, any>();
  const dias30 = new Map<number, Set<string>>();

  for (const g of rows) {
    const f = new Date(g.fecha);
    const dia = fechaLocalISO(f);
    const monto = Number(g.monto) || 0;
    if (g.tipoPago === TIPO_PAGO_JORNAL && g.funcionario?.id && g.asistenciaId && f >= hace30) {
      if (!dias30.has(g.funcionario.id)) dias30.set(g.funcionario.id, new Set());
      dias30.get(g.funcionario.id)!.add(dia);
    }
    if (f < ini) continue; // fuera del rango pedido (solo cuenta para la alerta)
    if (g.tipoPago === TIPO_PAGO_ENTREGADOR) {
      const k = g.beneficiarioNombre || 'SIN NOMBRE';
      const e = entregadores.get(k) || { nombre: k, pagos: 0, dias: new Set<string>(), total: 0 };
      e.pagos++; e.dias.add(dia); e.total += monto;
      entregadores.set(k, e);
      continue;
    }
    const key = String(g.funcionario?.id);
    const p = personas.get(key) || {
      funcionarioId: g.funcionario?.id, nombre: nombreFuncionario(g.funcionario),
      dias: new Set<string>(), turnos: 0, total: 0, extras: 0, montosDistintos: 0,
    };
    if (g.asistenciaId) { p.dias.add(dia); p.turnos++; } else { p.extras += monto; }
    if (g.montoMotivo && g.asistenciaId) p.montosDistintos++;
    p.total += monto;
    personas.set(key, p);
    for (const [map, k] of [[semanas, lunesDe(dia)], [meses, dia.slice(0, 7)]] as [Map<string, any>, string][]) {
      const mk = `${k}|${key}`;
      const r = map.get(mk) || { periodo: k, funcionarioId: g.funcionario?.id, nombre: p.nombre, dias: new Set<string>(), total: 0 };
      if (g.asistenciaId) r.dias.add(dia);
      r.total += monto;
      map.set(mk, r);
    }
  }

  const porPersona = Array.from(personas.values()).map((p) => {
    const d30 = dias30.get(p.funcionarioId)?.size ?? 0;
    return {
      funcionarioId: p.funcionarioId, nombre: p.nombre, dias: p.dias.size, turnos: p.turnos,
      total: p.total, extras: p.extras, montosDistintos: p.montosDistintos,
      diasUltimos30: d30, alertaHabitualidad: d30 >= umbral,
    };
  }).sort((a, b) => b.total - a.total);
  const serial = (m: Map<string, any>) => Array.from(m.values())
    .map((r) => ({ ...r, dias: r.dias.size }))
    .sort((a, b) => (a.periodo < b.periodo ? 1 : a.periodo > b.periodo ? -1 : a.nombre.localeCompare(b.nombre)));

  // Transición: gastos de PERSONAL (o sus subcategorías) cargados por «Gastos» común.
  const sinVinculo = await ds.getRepository(GastoCaja).createQueryBuilder('g')
    .innerJoin('g.gastoCategoria', 'c').leftJoin('c.padre', 'cp')
    .select('COUNT(g.id)', 'cantidad').addSelect('COALESCE(SUM(g.monto), 0)', 'total')
    .where('g.estado = :e', { e: 'ACTIVO' })
    .andWhere('g.tipo_pago IS NULL')
    .andWhere("(UPPER(c.nombre) = 'PERSONAL' OR UPPER(cp.nombre) = 'PERSONAL')")
    .andWhere('g.fecha >= :i', { i: ini }).andWhere('g.fecha <= :fin', { fin })
    .getRawOne();

  return {
    desde, hasta, umbralDias: umbral,
    porPersona,
    porSemana: serial(semanas),
    porMes: serial(meses),
    entregadores: Array.from(entregadores.values())
      .map((e) => ({ nombre: e.nombre, pagos: e.pagos, dias: e.dias.size, total: e.total }))
      .sort((a, b) => b.total - a.total),
    personalSinVincular: { cantidad: Number(sinVinculo?.cantidad || 0), total: Number(sinVinculo?.total || 0) },
  };
}
