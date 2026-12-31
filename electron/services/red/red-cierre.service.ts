import { createHash, randomUUID } from 'crypto';
import { DataSource, EntityManager, In, IsNull, LessThanOrEqual, Not } from 'typeorm';
import { Empresa } from '../../../src/app/database/entities/sistema/empresa.entity';
import { RedEmpresaPar, RedEnvio, RedEnvioEstado } from '../../../src/app/database/entities/red/red-convenios.entity';
import { RedCierre, RedCierreAjuste, RedVenta } from '../../../src/app/database/entities/red/red-venta.entity';
import { encolar, RedErrorPermanente, registrarManejador } from './red-convenios.service';
import { hashCierreRed } from './contrato-hash';
import { proponerDeuda } from './red-deuda.service';

/**
 * Red de convenios, G4 v2 (#381): cierre del período venta por venta. Réplica de `CierrePeriodoService` de FRC
 * Comercial: la VENDEDORA arma CIERRE_PERIODO por par y mes; la EMPLEADORA compara y responde CIERRE_CONFIRMADO o
 * CIERRE_DESCUADRE; confirmado con total > 0, la vendedora propone una sola deuda CONVENIO (uuid = deudaUuid).
 * Los logs llevan solo uuids, períodos y montos (nunca documento ni nombre).
 */

export const CIERRE_PERIODO = 'CIERRE_PERIODO';
export const CIERRE_CONFIRMADO = 'CIERRE_CONFIRMADO';
export const CIERRE_DESCUADRE = 'CIERRE_DESCUADRE';

export class RedCierreError extends Error {}

/** Java `UUID.nameUUIDFromBytes` (v3, MD5). */
export function uuidNombre(texto: string): string {
  const b = createHash('md5').update(texto, 'utf8').digest();
  b[6] = (b[6] & 0x0f) | 0x30;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** uuid de la deuda de un cierre en una versión: el mismo en las dos empresas (CierrePeriodoService.deudaUuid). */
export function deudaUuid(cierreUuid: string, version: number): string {
  return uuidNombre(`convenio-cierre-deuda:${cierreUuid.toLowerCase()}:${version}`);
}

/** Mes (YYYY-MM) anterior a `ahora` en hora de Asunción. */
export function mesAnterior(ahora = new Date()): string {
  const hoy = ahora.toLocaleDateString('sv-SE', { timeZone: 'America/Asuncion' });
  let y = Number(hoy.slice(0, 4));
  let mm = Number(hoy.slice(5, 7)) - 1;
  if (mm === 0) { mm = 12; y--; }
  return `${y}-${String(mm).padStart(2, '0')}`;
}

async function rucPropio(m: EntityManager): Promise<string> {
  const e = await m.getRepository(Empresa).findOne({ where: {}, order: { id: 'ASC' } as any });
  const ruc = (e?.ruc ?? '').trim();
  if (!ruc) throw new RedCierreError('Falta el RUC de la empresa en Configuración');
  return ruc;
}

const hoyAsuncion = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Asuncion' });
const parseJson = (s: string | null | undefined): any[] => { try { return JSON.parse(s || '[]'); } catch { return []; } };
const num = (v: any) => Number(v ?? 0);

/** Tipos de la bandeja que tienen que salir antes del cierre (entrega diferida, plan §auditoría). */
const TIPOS_ANTES_DEL_CIERRE = ['VENTA_CONVENIO', 'VENTA_CORREGIDA', 'VENTA_ANULADA', 'RECLAMO_RECHAZADO'];

export async function enviosPendientesAntesDelCierre(m: EntityManager, parId: number): Promise<number> {
  return m.getRepository(RedEnvio).count({
    where: { empresaParId: parId, tipo: In(TIPOS_ANTES_DEL_CIERRE), estado: Not(RedEnvioEstado.ENVIADO) } as any,
  });
}

/** Empleadora (red-deuda): la deuda CONVENIO entrante corresponde a un cierre CONFIRMADO acá. */
export async function cierreConfirmadoDeDeuda(m: EntityManager, parId: number, uuidDeuda: string): Promise<{ total: number } | null> {
  const l = await m.getRepository(RedCierre).find({ where: { empresaParId: parId, rol: 'EMPLEADORA', estado: 'CONFIRMADO' } });
  const u = String(uuidDeuda).toLowerCase();
  for (const c of l) {
    if (deudaUuid(c.uuid, c.version) === u) {
      if (c.deudaUuid !== u) await m.getRepository(RedCierre).update({ id: c.id }, { deudaUuid: u });
      return { total: c.total };
    }
  }
  return null;
}

export type ResultadoCierre = { estado: 'PENDIENTE_ENTREGA' | 'SIN_VENTAS' | 'YA_CONFIRMADO' | 'SIN_CAMBIOS' | 'EMITIDO'; cierre?: RedCierre };

function lineaVenta(v: RedVenta) {
  return {
    ventaUuid: v.uuid, version: v.version, estado: v.estado, monto: String(v.monto),
    idRemotoFuncionario: v.idRemotoFuncionario, tipoDoc: v.tipoDoc, documentoCanonico: v.documentoCanonico, nombre: v.nombre,
    ventaIdOrigen: v.ventaIdOrigen, numeroComprobante: v.numeroComprobante, sucursalId: v.sucursalId,
    fecha: v.fecha, periodo: v.periodo, fueraTermino: v.fueraTermino,
  };
}

/**
 * Vendedora: cierra (o reemite con version+1) el período del par. Ventas VIGENTE, NO_DESCONTAR y PENDIENTE_VINCULO de
 * períodos ≤ M sin cierre (o ya en este), ajustes pendientes y saldo negativo del último cierre confirmado no absorbido.
 */
export async function cerrarPeriodo(m: EntityManager, parId: number, periodo: string, forzarReemision = false): Promise<ResultadoCierre> {
  const par = await m.getRepository(RedEmpresaPar).findOne({ where: { id: parId } });
  if (!par || !par.activo) throw new RedCierreError('La empresa de la red no está activa');
  if (!/^\d{4}-\d{2}$/.test(periodo)) throw new RedCierreError('Período inválido (AAAA-MM)');
  if ((await enviosPendientesAntesDelCierre(m, parId)) > 0) return { estado: 'PENDIENTE_ENTREGA' };
  const rC = m.getRepository(RedCierre);
  const rV = m.getRepository(RedVenta);
  const rA = m.getRepository(RedCierreAjuste);
  const previo = await rC.findOne({ where: { empresaParId: parId, rol: 'VENDEDORA', periodo } });
  if (previo?.estado === 'CONFIRMADO') return { estado: 'YA_CONFIRMADO', cierre: previo };
  const uuid = previo?.uuid ?? randomUUID();
  // Las que estaban en este cierre y pasaron a EN_RECLAMO o ANULADA salen.
  await rV.update({ empresaParId: parId, rol: 'VENDEDORA', cierreUuid: uuid, estado: In(['EN_RECLAMO', 'ANULADA']) } as any, { cierreUuid: null });
  const ventas = (await rV.find({
    where: [
      { empresaParId: parId, rol: 'VENDEDORA', periodo: LessThanOrEqual(periodo), estado: In(['VIGENTE', 'NO_DESCONTAR', 'PENDIENTE_VINCULO']), cierreUuid: IsNull() },
      { empresaParId: parId, rol: 'VENDEDORA', estado: In(['VIGENTE', 'NO_DESCONTAR', 'PENDIENTE_VINCULO']), cierreUuid: uuid },
    ] as any,
  })).sort((a, b) => (a.uuid < b.uuid ? -1 : a.uuid > b.uuid ? 1 : 0));
  const ajustes = await rA.find({ where: [{ empresaParId: parId, rol: 'VENDEDORA', cierreUuid: IsNull() }, { empresaParId: parId, rol: 'VENDEDORA', cierreUuid: uuid }] as any });
  if (!ventas.length && !ajustes.length && !previo) return { estado: 'SIN_VENTAS' };
  // Saldo negativo de un cierre anterior confirmado, no cancelado y no absorbido por otro.
  const negs = (await rC.find({ where: { empresaParId: parId, rol: 'VENDEDORA', estado: 'CONFIRMADO' } }))
    .filter((c) => c.total < 0 && c.periodo < periodo && (c.absorbidoPor == null || c.absorbidoPor === uuid))
    .sort((a, b) => (a.periodo < b.periodo ? 1 : -1));
  const neg = negs[0] ?? null;
  const saldoAnterior = neg ? neg.total : 0;
  const lv = ventas.map(lineaVenta);
  const la = ajustes.map((a) => ({ ajusteUuid: a.ajusteUuid, ventaUuid: a.ventaUuid, monto: String(a.monto) }));
  const total = ventas.reduce((s, v) => s + v.monto, 0) + ajustes.reduce((s, a) => s + a.monto, 0) + saldoAnterior;
  const resumen = JSON.stringify(lv.map((v) => [v.ventaUuid, v.version, v.estado, v.monto]));
  const resumenAj = JSON.stringify(la);
  if (previo && !forzarReemision && previo.estado === 'ENVIADO' && previo.ventas && previo.total === total
    && JSON.stringify(parseJson(previo.ventas).map((v: any) => [v.ventaUuid, v.version, v.estado, v.monto])) === resumen
    && JSON.stringify(parseJson(previo.ajustes)) === resumenAj && (previo.cierreAnteriorUuid ?? null) === (neg?.uuid ?? null)) {
    return { estado: 'SIN_CAMBIOS', cierre: previo };
  }
  if (previo && previo.estado === 'DESCUADRE' && !forzarReemision && previo.total === total
    && JSON.stringify(parseJson(previo.ventas).map((v: any) => [v.ventaUuid, v.version, v.estado, v.monto])) === resumen
    && JSON.stringify(parseJson(previo.ajustes)) === resumenAj) {
    return { estado: 'SIN_CAMBIOS', cierre: previo }; // DESCUADRE: se reemite cuando algo cambie
  }
  const version = previo ? previo.version + 1 : 1;
  const rucV = await rucPropio(m);
  const huella = hashCierreRed({
    uuid, version, rucVendedora: rucV, rucEmpleadora: par.ruc, periodo, total, ventas: lv, ajustes: la,
    cierreAnteriorUuid: neg?.uuid ?? null, saldoAnterior,
  });
  for (const v of ventas) await rV.update({ id: v.id }, { cierreUuid: uuid });
  for (const a of ajustes) await rA.update({ id: a.id }, { cierreUuid: uuid });
  if (neg) await rC.update({ id: neg.id }, { absorbidoPor: uuid });
  const datos = {
    uuid, version, rol: 'VENDEDORA' as const, empresaParId: parId, rucVendedora: rucV, rucEmpleadora: par.ruc, periodo, total,
    cierreAnteriorUuid: neg?.uuid ?? null, saldoAnterior, ventas: JSON.stringify(lv), ajustes: JSON.stringify(la), huella,
    estado: 'ENVIADO' as const, detalle: null,
  };
  let cierre: RedCierre;
  if (previo) { await rC.update({ id: previo.id }, datos); cierre = (await rC.findOneOrFail({ where: { id: previo.id } })); }
  else cierre = await rC.save(rC.create(datos));
  const msg: Record<string, unknown> = {
    cierreUuid: uuid, version, rucVendedora: rucV, rucEmpleadora: par.ruc, periodo, total: String(total), ventas: lv, ajustes: la,
  };
  if (neg) { msg.cierreAnteriorUuid = neg.uuid; msg.saldoAnterior = String(saldoAnterior); }
  msg.huella = huella;
  await encolar(m, parId, CIERRE_PERIODO, msg);
  console.log(`[red] CIERRE_PERIODO par=${parId} periodo=${periodo} v${version} ventas=${lv.length} total=${total}`);
  return { estado: 'EMITIDO', cierre };
}

/** Vendedora: una venta del cierre cambió antes de la confirmación → reemitir (lo llama B o el worker). */
export async function reemitirSiCorresponde(m: EntityManager, parId: number): Promise<void> {
  const abiertos = await m.getRepository(RedCierre).find({ where: { empresaParId: parId, rol: 'VENDEDORA', estado: In(['ENVIADO', 'DESCUADRE']) } });
  for (const c of abiertos) await cerrarPeriodo(m, parId, c.periodo);
}

// ── Recepción ────────────────────────────────────────────────────────────────

const txt = (p: any, k: string): string | null => (p?.[k] === null || p?.[k] === undefined ? null : String(p[k]));

async function crearDesdeCierre(m: EntityManager, parId: number, v: any, rucV: string, rucE: string): Promise<void> {
  // Adhesión: el idRemoto es el id del funcionario acá (lo mandamos en FUNC_ALTA).
  const idF = Number(v.idRemotoFuncionario);
  let ok = false;
  if (Number.isInteger(idF) && idF > 0) {
    const r = await m.query(m.connection.options.type === 'postgres'
      ? "SELECT 1 FROM convenio_vinculo WHERE empresa_par_id = $1 AND id_remoto = $2 AND estado = 'VINCULADO' LIMIT 1"
      : "SELECT 1 FROM convenio_vinculo WHERE empresa_par_id = ? AND id_remoto = ? AND estado = 'VINCULADO' LIMIT 1", [parId, String(idF)]).catch(() => []);
    ok = r.length > 0;
  }
  let estado = String(v.estado);
  if (!ok && estado === 'VIGENTE') estado = 'PENDIENTE_VINCULO';
  const monto = num(v.monto);
  const rV = m.getRepository(RedVenta);
  await rV.save(rV.create({
    uuid: String(v.ventaUuid).toLowerCase(), rol: 'EMPLEADORA', empresaParId: parId, version: Number(v.version), versionEmpleadora: 0,
    rucVendedora: rucV, rucEmpleadora: rucE, idRemotoFuncionario: String(v.idRemotoFuncionario ?? ''),
    tipoDoc: v.tipoDoc ?? null, documentoCanonico: v.documentoCanonico ?? null, nombre: v.nombre ?? null,
    ventaIdOrigen: String(v.ventaIdOrigen ?? ''), numeroComprobante: v.numeroComprobante ?? null,
    sucursalId: v.sucursalId == null ? null : Number(v.sucursalId), fecha: String(v.fecha ?? ''), periodo: String(v.periodo ?? ''),
    fueraTermino: v.fueraTermino === true || v.fueraTermino === 'true', monedaIso: 'PYG', monto, montoOriginal: monto,
    estado: estado as any, huella: '0'.repeat(64), funcionarioId: ok ? idF : null, montoDescontado: 0,
  }));
}

/** Empleadora: compara el cierre con su copia. */
async function recibirCierre(m: EntityManager, par: RedEmpresaPar, p: any): Promise<void> {
  const uuid = String(txt(p, 'cierreUuid') ?? '').toLowerCase();
  const version = Number(p?.version);
  const periodo = String(txt(p, 'periodo') ?? '');
  const total = num(txt(p, 'total'));
  const lv: any[] = Array.isArray(p?.ventas) ? p.ventas : [];
  const la: any[] = Array.isArray(p?.ajustes) ? p.ajustes : [];
  const cierreAnterior = txt(p, 'cierreAnteriorUuid')?.toLowerCase() ?? null;
  const saldoAnterior = p?.saldoAnterior == null ? 0 : num(p.saldoAnterior);
  if (!uuid || !Number.isInteger(version) || !/^\d{4}-\d{2}$/.test(periodo)) throw new RedErrorPermanente('Cierre inválido');
  if (saldoAnterior > 0 || (saldoAnterior < 0) !== (cierreAnterior != null)) throw new RedErrorPermanente(`Saldo anterior inválido en el cierre ${uuid}`);
  const rucV = String(txt(p, 'rucVendedora') ?? '');
  const rucE = String(txt(p, 'rucEmpleadora') ?? '');
  const huella = hashCierreRed({ uuid, version, rucVendedora: rucV, rucEmpleadora: rucE, periodo, total, ventas: lv, ajustes: la, cierreAnteriorUuid: cierreAnterior, saldoAnterior });
  if (huella !== txt(p, 'huella')) throw new RedErrorPermanente(`La huella del cierre ${uuid} no coincide`);
  const suma = saldoAnterior + lv.reduce((s, v) => s + num(v.monto), 0) + la.reduce((s, a) => s + num(a.monto), 0);
  if (suma !== total) throw new RedErrorPermanente('El total del cierre no es la suma de sus ventas y ajustes');

  const rC = m.getRepository(RedCierre);
  const rV = m.getRepository(RedVenta);
  const previo = await rC.findOne({ where: { empresaParId: par.id, rol: 'EMPLEADORA', periodo } });
  if (previo && previo.version >= version) return;

  const dif: string[] = [];
  const enCierre = new Set<string>();
  for (const v of lv) {
    const vu = String(v.ventaUuid).toLowerCase();
    enCierre.add(vu);
    const ver = Number(v.version);
    const n = await rV.findOne({ where: { uuid: vu, rol: 'EMPLEADORA', empresaParId: par.id } });
    if (!n) { await crearDesdeCierre(m, par.id, v, rucV, rucE); await rV.update({ uuid: vu, rol: 'EMPLEADORA' }, { cierreUuid: uuid }); continue; }
    if (n.version > ver && (n.estado === 'EN_RECLAMO' || n.estado === 'ANULADA')) {
      dif.push(`${vu}: acá ${n.estado} v${n.version}, en el cierre v${ver}`); continue;
    }
    if (n.version >= ver && n.estado === 'EN_RECLAMO' && String(v.estado) !== 'EN_RECLAMO') {
      dif.push(`${vu}: acá EN_RECLAMO, en el cierre ${v.estado}`); continue;
    }
    if (n.version < ver) {
      await rV.update({ id: n.id }, { version: ver, estado: String(v.estado) as any, monto: num(v.monto) });
    } else if (n.monto !== num(v.monto)) {
      dif.push(`${vu}: monto acá ${n.monto}, en el cierre ${v.monto}`);
    }
    await rV.update({ id: n.id }, { cierreUuid: uuid });
  }
  // EN_RECLAMO local de períodos ≤ M que no vino en el cierre: lo trata el cierre siguiente (la vendedora la deja afuera).
  if (cierreAnterior) {
    const ant = await rC.findOne({ where: { uuid: cierreAnterior, rol: 'EMPLEADORA', empresaParId: par.id, estado: 'CONFIRMADO' } });
    if (!ant || ant.total !== saldoAnterior || (ant.absorbidoPor != null && ant.absorbidoPor !== uuid)) {
      dif.push(`saldo anterior ${saldoAnterior} del cierre ${cierreAnterior} no coincide con el de acá`);
    } else await rC.update({ id: ant.id }, { absorbidoPor: uuid });
  }
  const estado = dif.length ? 'DESCUADRE' : 'CONFIRMADO';
  const detalle = dif.length ? dif.join('\n') : null;
  const datos = {
    uuid, version, rol: 'EMPLEADORA' as const, empresaParId: par.id, rucVendedora: rucV, rucEmpleadora: rucE, periodo, total,
    cierreAnteriorUuid: cierreAnterior, saldoAnterior, ventas: JSON.stringify(lv.map((v) => ({ ventaUuid: v.ventaUuid, version: v.version, estado: v.estado, monto: v.monto }))),
    ajustes: JSON.stringify(la), huella, estado: estado as any, detalle,
  };
  if (previo) await rC.update({ id: previo.id }, datos); else await rC.save(rC.create(datos));
  const r: Record<string, unknown> = { cierreUuid: uuid, version, periodo, huella };
  if (detalle) r.detalle = detalle;
  await encolar(m, par.id, dif.length ? CIERRE_DESCUADRE : CIERRE_CONFIRMADO, r);
  if (detalle) console.warn(`[red] CIERRE_DESCUADRE par=${par.id} periodo=${periodo} v${version} diferencias=${dif.length}`);
}

/** Vendedora: respuesta de la empleadora. Confirmado → propone la deuda única del período. */
async function recibirRespuesta(m: EntityManager, par: RedEmpresaPar, tipo: string, p: any): Promise<void> {
  const rC = m.getRepository(RedCierre);
  const uuid = String(txt(p, 'cierreUuid') ?? '').toLowerCase();
  const c = await rC.findOne({ where: { uuid, rol: 'VENDEDORA', empresaParId: par.id } });
  if (!c) throw new RedErrorPermanente(`Cierre desconocido: ${uuid}`);
  if (Number(p?.version) !== c.version) return; // versión vieja: ya se reemitió
  if (c.estado === 'CONFIRMADO') return;
  if (tipo === CIERRE_DESCUADRE) {
    await rC.update({ id: c.id }, { estado: 'DESCUADRE', detalle: txt(p, 'detalle') });
    console.warn(`[red] CIERRE_DESCUADRE recibido par=${par.id} periodo=${c.periodo} v${c.version}`);
    return;
  }
  if (c.huella !== txt(p, 'huella')) throw new RedErrorPermanente('La confirmación no corresponde a la huella del cierre');
  const deuda = deudaUuid(c.uuid, c.version);
  await rC.update({ id: c.id }, { estado: 'CONFIRMADO', deudaUuid: deuda, detalle: null });
  if (c.total > 0) {
    await proponerDeuda(m, {
      empresaParId: par.id, rolPropio: 'ACREEDORA', tipo: 'CONVENIO' as any, monedaIso: 'PYG', monto: c.total,
      fechaDocumento: hoyAsuncion(), concepto: `CONSUMOS DE FUNCIONARIOS ${c.periodo}`, uuid: deuda, desdeCierre: true,
    }, null);
  } else if (c.total < 0) {
    console.warn(`[red] CIERRE_NEGATIVO par=${par.id} periodo=${c.periodo} total=${c.total}: se descuenta del cierre siguiente`);
  }
}

/** Vendedora: cancela a mano el saldo negativo de un cierre confirmado con una deuda PRESTAMO a favor de la empleadora. */
export async function cancelarSaldo(m: EntityManager, parId: number, periodo: string, usuarioId: number | null): Promise<string> {
  const rC = m.getRepository(RedCierre);
  const c = await rC.findOne({ where: { empresaParId: parId, rol: 'VENDEDORA', periodo } });
  if (!c) throw new RedCierreError(`No hay cierre de ${periodo} con esa empresa`);
  if (c.estado !== 'CONFIRMADO' || c.total >= 0) throw new RedCierreError('Solo se cancela el saldo de un cierre confirmado con total negativo');
  if (c.absorbidoPor === 'CANCELADO') throw new RedCierreError('El saldo ya se canceló');
  if (c.absorbidoPor) throw new RedCierreError('El saldo ya se descontó en un cierre siguiente');
  const d = await proponerDeuda(m, {
    empresaParId: parId, rolPropio: 'DEUDORA', tipo: 'PRESTAMO' as any, monedaIso: 'PYG', monto: -c.total,
    fechaDocumento: hoyAsuncion(), concepto: `SALDO A FAVOR CIERRE CONVENIO ${periodo}`, forzar: true,
  }, usuarioId);
  await rC.update({ id: c.id }, { absorbidoPor: 'CANCELADO' });
  return d.uuid;
}

export async function listarCierres(ds: DataSource | EntityManager, f: { empresaParId?: number | null; rol?: string | null; periodo?: string | null } = {}): Promise<RedCierre[]> {
  const where: any = {};
  if (f.empresaParId) where.empresaParId = f.empresaParId;
  if (f.rol) where.rol = f.rol;
  if (f.periodo) where.periodo = f.periodo;
  return (ds as any).getRepository(RedCierre).find({ where, order: { periodo: 'DESC', id: 'DESC' } });
}

export async function detalleCierre(ds: DataSource | EntityManager, id: number) {
  const c = await (ds as any).getRepository(RedCierre).findOne({ where: { id } }) as RedCierre | null;
  if (!c) return null;
  return { ...c, ventas: parseJson(c.ventas), ajustes: parseJson(c.ajustes) };
}

let registrados = false;
export function registrarManejadoresCierre(): void {
  if (registrados) return;
  registrados = true;
  registrarManejador(CIERRE_PERIODO, (m, par, _u, p) => recibirCierre(m, par, p));
  registrarManejador(CIERRE_CONFIRMADO, (m, par, _u, p) => recibirRespuesta(m, par, CIERRE_CONFIRMADO, p));
  registrarManejador(CIERRE_DESCUADRE, (m, par, _u, p) => recibirRespuesta(m, par, CIERRE_DESCUADRE, p));
  // DESCUENTO_APLICADO / DESCUENTO_REVERTIDO (vendedora: reponer crédito)
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const desc = require('./red-venta-descuentos');
  registrarManejador('DESCUENTO_APLICADO', (m, par, _u, p, autor) => desc.recibirDescuentoAplicado(m, par, p, autor));
  registrarManejador('DESCUENTO_REVERTIDO', (m, par, _u, p, autor) => desc.recibirDescuentoRevertido(m, par, p, autor));
}
