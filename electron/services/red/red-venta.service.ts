import { createHash, randomUUID } from 'crypto';
import { noDescontarReponer } from './red-venta-descuentos';
import { DataSource, EntityManager, In, Not } from 'typeorm';
import { RedEmpresaPar, RedEnvio, RedEnvioEstado, RedRecibido } from '../../../src/app/database/entities/red/red-convenios.entity';
import { RedVinculo, RedVinculoEstado } from '../../../src/app/database/entities/red/red-vinculo.entity';
import {
  RedCierre, RedCierreAjuste, RedLimite, RedVenta, RedVentaDescuento, RedVentaEstado,
} from '../../../src/app/database/entities/red/red-venta.entity';
import { Empresa } from '../../../src/app/database/entities/sistema/empresa.entity';
import { Funcionario } from '../../../src/app/database/entities/rrhh/funcionario.entity';
import { hashVentaRed, periodoDe } from './contrato-hash';
import { encolar, redHabilitada, RedErrorPermanente, registrarManejador } from './red-convenios.service';

/**
 * Red de convenios G4 v2 (#381): venta por venta. Espejo de `VentaRedService` de FRC Comercial.
 * Contrato: /estacion/ref-comercial/docs/convenios/contrato-venta.md (página Loom «red-convenios-contrato-venta»).
 * Logs: solo uuids y montos (nunca documento ni nombre).
 */
export const VENTA_CONVENIO = 'VENTA_CONVENIO';
export const VENTA_ANULADA = 'VENTA_ANULADA';
export const VENTA_CORREGIDA = 'VENTA_CORREGIDA';
export const RECLAMO_ABIERTO = 'RECLAMO_ABIERTO';
export const RECLAMO_RETIRADO = 'RECLAMO_RETIRADO';
export const RECLAMO_RECHAZADO = 'RECLAMO_RECHAZADO';
export const NO_DESCONTAR = 'NO_DESCONTAR';
export const LIMITE_ASIGNADO = 'LIMITE_ASIGNADO';
export const MOTIVOS_RECLAMO = ['NO_RECONOCIDA', 'MONTO', 'NO_ES_FUNCIONARIO'];
/** Ventana de conexión para el gate de crédito: PING o envío OK en los últimos 5 minutos. */
export const VENTANA_CONEXION_MS = 5 * 60_000;
/** Envío trabado: en ERROR o con más de estos intentos fallidos. */
export const INTENTOS_TRABADO = 3;

// ── Huella (copia privada de VentaRedHash.java) ─────────────────────────────
// Huella y período: hashVentaRed/periodoDe de contrato-hash.ts (A).
const OFFSET_MS = 3 * 3600_000; // America/Asuncion: -03:00 fijo desde 2024

/** ISO -03:00 a segundos. */
export function fechaCanonica(d: Date | string): string {
  const t = (d instanceof Date ? d : new Date(d)).getTime();
  return new Date(t - OFFSET_MS).toISOString().slice(0, 19) + '-03:00';
}
export const periodoVenta = (d: Date | string) => periodoDe(d instanceof Date ? d : new Date(d));
export function periodoSiguiente(p: string): string {
  const [y, m] = p.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}
const txt = (t: string | null | undefined) => (t == null ? '' : String(t).trim().normalize('NFC'));
export function montoTexto(m: number | string): string {
  const s = String(m).trim();
  if (!/^-?\d+(\.0+)?$/.test(s)) throw new Error(`Monto no entero: ${s}`);
  return String(BigInt(s.split('.')[0]));
}

export interface VentaHashDatos {
  uuid: string; version: number; rucVendedora: string; rucEmpleadora: string; idRemoto: string;
  tipoDoc: string | null; documento: string | null; nombre: string | null; ventaIdOrigen: string; comprobante: string | null;
  sucursalId: number | null; fecha: string; periodo: string; fueraTermino: boolean; monedaIso: string; monto: number | string;
}
export function huellaVenta(d: VentaHashDatos): string {
  return hashVentaRed({ ...d, fecha: new Date(d.fecha), fueraTermino: !!d.fueraTermino, monto: montoTexto(d.monto) });
}
const huellaDe = (v: RedVenta, version = v.version) => huellaVenta({
  uuid: v.uuid, version, rucVendedora: v.rucVendedora, rucEmpleadora: v.rucEmpleadora, idRemoto: v.idRemotoFuncionario,
  tipoDoc: v.tipoDoc, documento: v.documentoCanonico, nombre: v.nombre, ventaIdOrigen: v.ventaIdOrigen,
  comprobante: v.numeroComprobante, sucursalId: v.sucursalId, fecha: v.fecha, periodo: v.periodo, fueraTermino: v.fueraTermino,
  monedaIso: v.monedaIso, monto: v.monto,
});

// ── auxiliares ──────────────────────────────────────────────────────────────
const texto = (p: any, k: string): string | null => {
  const v = p?.[k];
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
};
export async function rucPropio(m: DataSource | EntityManager): Promise<string> {
  const e = await m.getRepository(Empresa).findOne({ where: {}, order: { id: 'ASC' } as any });
  const r = (e as any)?.ruc ? String((e as any).ruc).trim() : '';
  if (!r) throw new Error('Falta el RUC de la empresa (Configuración → Empresa)');
  return r;
}
async function parDe(m: EntityManager, id: number): Promise<RedEmpresaPar> {
  const p = await m.getRepository(RedEmpresaPar).findOne({ where: { id } });
  if (!p) throw new Error('Empresa par inexistente');
  return p;
}
async function bloquear(m: EntityManager, uuid: string, rol: 'VENDEDORA' | 'EMPLEADORA'): Promise<RedVenta> {
  const qb = m.getRepository(RedVenta).createQueryBuilder('v').where('v.uuid = :u AND v.rol = :r', { u: String(uuid).toLowerCase(), r: rol });
  if (m.connection.options.type === 'postgres') qb.setLock('pessimistic_write');
  const v = await qb.getOne();
  if (!v) throw new Error(`Venta de la red inexistente: ${uuid}`);
  return v;
}
const previo = (v: RedVenta): RedVentaEstado => v.estadoPrevio ?? 'VIGENTE';
const leer = (m: EntityManager, id: number) => m.getRepository(RedVenta).findOneOrFail({ where: { id } });

/** Lo último que este lado vio del otro: la empleadora ve `version`, la vendedora `versionEmpleadora`. */
const vistoDelParDe = (v: RedVenta) => (v.rol === 'EMPLEADORA' ? v.version : v.versionEmpleadora);

async function enviar(m: EntityManager, v: RedVenta, tipo: string, version: number, extra: Record<string, unknown> = {}): Promise<void> {
  await encolar(m, v.empresaParId, tipo, { ventaUuid: v.uuid, version, vistoDelPar: vistoDelParDe(v), ...extra });
}

/** Cambio local: sube la versión propia de este lado; al entrar en reclamo guarda el estado previo. */
async function cambiar(m: EntityManager, v: RedVenta, hasta: RedVentaEstado, set: Partial<RedVenta> = {}): Promise<number> {
  const col = v.rol === 'EMPLEADORA' ? 'versionEmpleadora' : 'version';
  const ver = (v as any)[col] + 1;
  const datos: any = { ...set, estado: hasta, [col]: ver };
  if (hasta === 'EN_RECLAMO' && v.estado !== 'EN_RECLAMO') datos.estadoPrevio = v.estado;
  await m.getRepository(RedVenta).update(v.id, datos);
  Object.assign(v, datos);
  return ver;
}

/** Aplica un cambio recibido del otro lado (guarda su versión en la columna del otro). */
async function aplicarRemoto(m: EntityManager, v: RedVenta, hasta: RedVentaEstado, ver: number, set: Partial<RedVenta> = {}): Promise<void> {
  const col = v.rol === 'EMPLEADORA' ? 'version' : 'versionEmpleadora';
  const datos: any = { ...set, estado: hasta, [col]: ver, vistoDelPar: ver };
  if (hasta === 'EN_RECLAMO' && v.estado !== 'EN_RECLAMO') datos.estadoPrevio = v.estado;
  await m.getRepository(RedVenta).update(v.id, datos);
  console.log(`[red-venta] ${v.rol} ${v.uuid} ${v.estado}→${hasta} v${ver} monto=${set.monto ?? v.monto}`);
}

/**
 * Vendedora: la venta ya entró en un cierre CONFIRMADO → no se reabre; la diferencia entra como ajuste al cierre
 * siguiente (negativo = a favor de la empleadora).
 */
async function ajusteSiCerrada(m: EntityManager, v: RedVenta, montoNuevo: number): Promise<void> {
  if (!v.cierreUuid) return;
  const c = await m.getRepository(RedCierre).findOne({ where: { uuid: v.cierreUuid, rol: 'VENDEDORA' } });
  if (!c || c.estado !== 'CONFIRMADO') return; // cierre no confirmado: lo rearma C al reemitir
  const previos = await m.getRepository(RedCierreAjuste).find({ where: { ventaUuid: v.uuid, rol: 'VENDEDORA' } });
  const cerrado = v.monto + 0; // monto vigente (ya incluye ajustes anteriores aplicados sobre `monto`)
  const dif = montoNuevo - cerrado;
  if (dif === 0) return;
  await m.getRepository(RedCierreAjuste).insert({
    ajusteUuid: randomUUID(), rol: 'VENDEDORA', empresaParId: v.empresaParId, ventaUuid: v.uuid, monto: dif, cierreUuid: null,
  });
  console.log(`[red-venta] ajuste ${v.uuid} ${dif} (cierre confirmado ${c.uuid}, ajustes previos ${previos.length})`);
}

/** Vendedora: la venta está en un cierre ENVIADO/DESCUADRE → se reemite (version+1) al momento (CierrePeriodoService). */
async function reemitirSiAbierto(m: EntityManager, v: RedVenta): Promise<void> {
  if (v.rol !== 'VENDEDORA') return;
  // require: red-cierre.service importa este módulo (ciclo)
  const { reemitirSiCorresponde } = require('./red-cierre.service');
  await reemitirSiCorresponde(m, v.empresaParId);
}

/**
 * Empleadora: si ya se descontó al funcionario más que el monto nuevo (o la venta se anuló con algo descontado),
 * queda un RedCierreAjuste EMPLEADORA negativo sin cierre que `reintegros()` devuelve como HABER en la liquidación
 * siguiente (VentaRedDescuentos.reintegros). Solo el exceso nuevo: se descuentan los ajustes previos de la venta.
 */
async function reintegroSiDescontada(m: EntityManager, v: RedVenta, montoNuevo: number): Promise<void> {
  if (v.rol !== 'EMPLEADORA' || !(v.montoDescontado > 0)) return;
  const previos = await m.getRepository(RedCierreAjuste).find({ where: { ventaUuid: v.uuid, rol: 'EMPLEADORA' } });
  const yaReintegrado = previos.reduce((a, x) => a - Number(x.monto), 0);
  const exceso = v.montoDescontado - Math.max(0, montoNuevo) - yaReintegrado;
  if (exceso <= 0) return;
  await m.getRepository(RedCierreAjuste).insert({
    ajusteUuid: randomUUID(), rol: 'EMPLEADORA', empresaParId: v.empresaParId, ventaUuid: v.uuid, monto: -exceso, cierreUuid: null,
  });
  console.log(`[red-venta] reintegro ${v.uuid} ${exceso}`);
}

// ── Gate de crédito (cobro a crédito de un cliente vinculado) ───────────────

/** Vínculo VINCULADO del cliente (si lo hay) y su par. */
async function vinculoDeCliente(m: EntityManager, clienteId: number): Promise<RedVinculo | null> {
  return m.getRepository(RedVinculo).findOne({ where: { clienteId, estado: RedVinculoEstado.VINCULADO } as any, order: { id: 'DESC' } });
}

/** ¿Hubo contacto OK con el par en la ventana? (envío ENVIADO o mensaje recibido de él, p. ej. PING). */
export async function parConectado(m: EntityManager, parId: number, ahora = Date.now(), ventanaMs = VENTANA_CONEXION_MS): Promise<boolean> {
  const desde = ahora - ventanaMs;
  const env = await m.getRepository(RedEnvio).createQueryBuilder('e')
    .where('e.empresa_par_id = :p AND e.estado = :ok AND e.enviado_en >= :d', { p: parId, ok: RedEnvioEstado.ENVIADO, d: desde })
    .getCount();
  if (env > 0) return true;
  const rec = await m.getRepository(RedRecibido).createQueryBuilder('r')
    .where('r.empresa_par_id = :p AND r.created_at >= :d', { p: parId, d: new Date(desde) })
    .getCount();
  return rec > 0;
}

/** Latido (#421): sin contacto con el par en este plazo, el worker le manda un PING. Queda margen dentro de la ventana. */
export const LATIDO_CADA_MS = 2 * 60_000;
/** Tras un latido fallido, no se reintenta a ese par antes de este plazo (no recarga cada pasada con un par caído). */
export const LATIDO_ESPERA_FALLO_MS = 60_000;
const proximoLatido = new Map<number, number>();
const latidoFallando = new Set<number>();

/**
 * Latido de conexión (#421): el gate de crédito exige contacto en los últimos 5 min y nada lo generaba solo.
 * A cada par activa sin contacto en `LATIDO_CADA_MS` le manda un PING directo (sin pasar por la bandeja, en
 * paralelo). Si responde, lo registra en UNA fila PING ENVIADO por par (la última, con el uuid del latido), así
 * `parConectado` lo ve y `red_envios` no crece. Si falla, no deja nada: ni PENDIENTE ni ERROR que trabe la bandeja.
 * Devuelve cuántos latidos salieron bien.
 */
export async function latidoConexion(ds: DataSource, transporte: (par: RedEmpresaPar, envio: RedEnvio) => Promise<string>, ahora = Date.now()): Promise<number> {
  const pares = await ds.getRepository(RedEmpresaPar).find({ where: { activo: true } });
  const res = await Promise.all(pares.map(async (par) => {
    try {
      if ((proximoLatido.get(par.id) ?? 0) > ahora) return false;
      if (await parConectado(ds.manager, par.id, ahora, LATIDO_CADA_MS)) return false;
      const uuid = randomUUID();
      const envio = { uuid, empresaParId: par.id, tipo: 'PING', payload: '{}' } as RedEnvio;
      const r = await transporte(par, envio);
      if (r !== 'OK' && r !== 'DUPLICADO') throw new Error(`Respuesta inesperada: ${String(r).slice(0, 100)}`);
      const repo = ds.getRepository(RedEnvio);
      const fila = await repo.findOne({ where: { empresaParId: par.id, tipo: 'PING', estado: RedEnvioEstado.ENVIADO }, order: { id: 'DESC' } });
      if (fila) await repo.update(fila.id, { uuid, enviadoEn: ahora, ultimoError: null } as any);
      else await repo.insert({ uuid, empresaParId: par.id, tipo: 'PING', payload: '{}', estado: RedEnvioEstado.ENVIADO, intentos: 1, proximoIntento: 0, enviadoEn: ahora } as any);
      proximoLatido.delete(par.id);
      if (latidoFallando.delete(par.id)) console.log(`[red-convenios] latido a la empresa par ${par.id}: conexión recuperada`);
      return true;
    } catch (e: any) {
      proximoLatido.set(par.id, ahora + LATIDO_ESPERA_FALLO_MS);
      // Un aviso al empezar a fallar y otro al recuperarse: no llena el log con un par caído.
      if (!latidoFallando.has(par.id)) console.warn(`[red-convenios] latido a la empresa par ${par.id} falló: ${String(e?.message ?? e).slice(0, 200)}`);
      latidoFallando.add(par.id);
      return false;
    }
  }));
  return res.filter(Boolean).length;
}

/** Solo para pruebas: olvida las esperas tras fallos. */
export function reiniciarLatidos(): void {
  proximoLatido.clear();
  latidoFallando.clear();
}

async function bandejaTrabada(m: EntityManager, parId: number): Promise<boolean> {
  const n = await m.getRepository(RedEnvio).createQueryBuilder('e')
    .where('e.empresa_par_id = :p AND (e.estado = :err OR (e.estado IN (:...pend) AND e.intentos >= :i))',
      { p: parId, err: RedEnvioEstado.ERROR, pend: [RedEnvioEstado.PENDIENTE, RedEnvioEstado.ENVIANDO], i: INTENTOS_TRABADO })
    .getCount();
  return n > 0;
}

/**
 * Antes de vender a crédito a un cliente vinculado por la red: exige par activa y aplica el LIMITE_ASIGNADO si existe.
 * Sin contacto en los últimos 5 minutos o con envíos trabados NO bloquea (decisión Gabriel 29/12/2026: vender igual
 * con aviso): el saldo y el límite los controla Gourmet y la venta queda en la bandeja hasta que el par responda.
 * Devuelve el aviso para la caja (o null). Red apagada o cliente común: no hace nada.
 * `montoNuevo` (opcional): si viene, valida que entre en el disponible de la red. `saldoActual` es el saldo local
 * del cliente, que ya incluye las ventas a crédito todavía no entregadas al par.
 */
export async function gateCreditoRed(m: EntityManager, clienteId: number, montoNuevo?: number, saldoActual?: number): Promise<string | null> {
  if (!clienteId || !(await redHabilitada(m))) return null;
  const v = await vinculoDeCliente(m, clienteId);
  if (!v) return null;
  const par = await m.getRepository(RedEmpresaPar).findOne({ where: { id: v.empresaParId } });
  const nombre = par?.nombre ?? 'la empresa del convenio';
  if (!par || !par.activo) throw new Error(`El convenio con ${nombre} está inactivo: no se puede vender a crédito por convenio. Cobrá con otro medio.`);
  if (montoNuevo != null) {
    const lim = await m.getRepository(RedLimite).findOne({ where: { empresaParId: par.id, idRemotoFuncionario: v.idRemoto, rol: 'VENDEDORA' } });
    const saldo = Number(saldoActual) || 0;
    if (lim && saldo + Number(montoNuevo) > lim.limite + 0.005) {
      throw new Error(`No alcanza el crédito del convenio con ${nombre}: límite asignado ${lim.limite}, disponible ${Math.max(0, lim.limite - saldo)}.`);
    }
  }
  if (await bandejaTrabada(m, par.id)) {
    console.warn(`[red-venta] crédito por convenio con la bandeja trabada (empresa par ${par.id}, cliente ${clienteId})`);
    return `Hay envíos con error hacia ${nombre}: la venta se registró, pero queda en la lista de envíos. Avisá al administrador para revisar la Red de convenios.`;
  }
  if (!(await parConectado(m, par.id))) {
    console.warn(`[red-venta] crédito por convenio sin conexión (empresa par ${par.id}, cliente ${clienteId})`);
    return `Sin conexión con ${nombre}: la venta se registró y se le enviará cuando vuelva la conexión.`;
  }
  return null;
}

// ── Vendedora: alta en el cobro ─────────────────────────────────────────────

async function periodoAbierto(m: EntityManager, parId: number, fecha: Date | string): Promise<{ periodo: string; fuera: boolean }> {
  let periodo = periodoVenta(fecha);
  let fuera = false;
  for (let i = 0; i < 24; i++) {
    const c = await m.getRepository(RedCierre).findOne({ where: { empresaParId: parId, rol: 'VENDEDORA', periodo, estado: Not('BORRADOR') } as any });
    if (!c) break;
    periodo = periodoSiguiente(periodo);
    fuera = true;
  }
  return { periodo, fuera };
}

/**
 * En la MISMA transacción del cobro a crédito: si el cliente está vinculado por la red (y la red está prendida),
 * guarda la copia VENDEDORA y encola VENTA_CONVENIO. Devuelve la RedVenta o null.
 */
export async function crearVentaRedEnCobro(m: EntityManager, venta: any, cliente: any, cpc: any): Promise<RedVenta | null> {
  const clienteId = Number(cliente?.id ?? cliente);
  if (!clienteId || !(await redHabilitada(m))) return null;
  const vin = await vinculoDeCliente(m, clienteId);
  if (!vin) return null;
  const ventaId = venta?.id != null ? Number(venta.id) : (cpc?.ventaId != null ? Number(cpc.ventaId) : null);
  if (ventaId != null) {
    const ya = await m.getRepository(RedVenta).findOne({ where: { rol: 'VENDEDORA', ventaId } as any });
    if (ya) return ya;
  }
  const par = await parDe(m, vin.empresaParId);
  const fechaRaw = venta?.fecha ?? venta?.createdAt ?? cpc?.createdAt ?? cpc?.fechaInicio ?? new Date();
  const fechaD = fechaRaw instanceof Date ? fechaRaw : new Date(fechaRaw);
  const fecha = fechaCanonica(isNaN(fechaD.getTime()) ? new Date() : fechaD);
  const { periodo, fuera } = await periodoAbierto(m, par.id, fecha);
  const monto = Math.round(Number(cpc?.montoTotal ?? cpc?.monto ?? venta?.total ?? 0));
  if (!(monto > 0)) throw new Error('Monto de la venta a crédito inválido para la red');
  const uuid = randomUUID();
  const sucursalId = venta?.sucursalId ?? venta?.sucursal?.id ?? null;
  const ventaIdOrigen = String(ventaId ?? `cpc-${cpc?.id}`);
  const datos: Partial<RedVenta> = {
    uuid, rol: 'VENDEDORA', empresaParId: par.id, version: 1, versionEmpleadora: 0,
    rucVendedora: await rucPropio(m), rucEmpleadora: String(par.ruc).trim(), idRemotoFuncionario: vin.idRemoto,
    tipoDoc: vin.tipoDoc ?? null, documentoCanonico: vin.documentoCanonico ?? null, nombre: vin.nombre ?? null,
    ventaIdOrigen, numeroComprobante: ventaId != null ? String(ventaId) : null,
    sucursalId: sucursalId == null ? null : Number(sucursalId), fecha, periodo, fueraTermino: fuera, monedaIso: 'PYG',
    monto, montoOriginal: monto, estado: 'VIGENTE', estadoPrevio: null, vistoDelPar: 0,
    ventaId, cpcId: cpc?.id ?? null, clienteId, funcionarioId: null, cierreUuid: null, montoDescontado: 0,
  };
  datos.huella = huellaDe(datos as RedVenta, 1);
  const r = await m.getRepository(RedVenta).insert(datos as any);
  await encolar(m, par.id, VENTA_CONVENIO, payloadVenta(datos as RedVenta));
  console.log(`[red-venta] VENTA_CONVENIO ${uuid} par=${par.id} monto=${monto} periodo=${periodo}${fuera ? ' (fuera de término)' : ''}`);
  return leer(m, Number(r.identifiers[0].id));
}

export function payloadVenta(v: RedVenta): Record<string, unknown> {
  return {
    ventaUuid: v.uuid, version: v.version, rucVendedora: v.rucVendedora, rucEmpleadora: v.rucEmpleadora,
    idRemotoFuncionario: v.idRemotoFuncionario, tipoDoc: v.tipoDoc, documentoCanonico: v.documentoCanonico, nombre: v.nombre,
    ventaIdOrigen: v.ventaIdOrigen, numeroComprobante: v.numeroComprobante, sucursalId: v.sucursalId, fecha: v.fecha,
    periodo: v.periodo, fueraTermino: v.fueraTermino, monedaIso: v.monedaIso, monto: montoTexto(v.monto), huella: v.huella,
  };
}

/**
 * Manda VENTA_CONVENIO de las ventas a crédito (CPC CREDITO_VENTA) de clientes vinculados a ese par desde `desde`
 * (por defecto `inicio_red` del par). Idempotente: una venta que ya tiene RedVenta no se duplica.
 */
export async function sincronizarVentasIniciales(m: EntityManager, parId: number, desde?: string | null): Promise<number> {
  const par = await parDe(m, parId);
  const inicio = desde ?? (par as any).inicioRed ?? null;
  if (!inicio) throw new Error('El par no tiene fecha de inicio de la red (inicio_red)');
  const vins = await m.getRepository(RedVinculo).find({ where: { empresaParId: parId, estado: RedVinculoEstado.VINCULADO } as any });
  const clientes = vins.map((v) => v.clienteId).filter((x): x is number => x != null);
  if (!clientes.length) return 0;
  const pg = m.connection.options.type === 'postgres';
  const ph = (i: number) => (pg ? `$${i}` : '?');
  const cpcs: any[] = await m.query(
    `SELECT id, cliente_id, venta_id, monto_total, fecha_inicio, created_at FROM cuentas_por_cobrar
      WHERE tipo = 'CREDITO_VENTA' AND estado <> 'CANCELADO' AND created_at >= ${ph(1)}
        AND cliente_id IN (${clientes.map((_, i) => ph(i + 2)).join(',')}) ORDER BY id`, [inicio, ...clientes]);
  let n = 0;
  for (const c of cpcs) {
    const ventaId = c.venta_id == null ? null : Number(c.venta_id);
    const ya = await m.getRepository(RedVenta).findOne({ where: ventaId != null ? { rol: 'VENDEDORA', ventaId } : { rol: 'VENDEDORA', cpcId: Number(c.id) } as any });
    if (ya) continue;
    const r = await crearVentaRedEnCobro(m, { id: ventaId, fecha: c.fecha_inicio ?? c.created_at }, { id: Number(c.cliente_id) },
      { id: Number(c.id), montoTotal: Number(c.monto_total), ventaId, fechaInicio: c.fecha_inicio ?? c.created_at });
    if (r) n++;
  }
  return n;
}

// ── Vendedora: acciones ─────────────────────────────────────────────────────

export async function anularVentaRed(m: EntityManager, uuid: string, motivo: string): Promise<RedVenta> {
  const v = await bloquear(m, uuid, 'VENDEDORA');
  if (v.estado === 'ANULADA') return v;
  await ajusteSiCerrada(m, v, 0);
  const ver = await cambiar(m, v, 'ANULADA', { motivo: String(motivo ?? '').slice(0, 500) || null });
  await enviar(m, v, VENTA_ANULADA, ver, { motivo: motivo ?? null });
  console.log(`[red-venta] VENTA_ANULADA ${v.uuid} v${ver}`);
  await reemitirSiAbierto(m, v);
  return leer(m, v.id);
}

/** Anula la copia VENDEDORA de una venta o CPC (si la hay). Para enganchar en la anulación de la venta a crédito. */
export async function anularVentaRedDeVenta(m: EntityManager, ref: { ventaId?: number | null; cpcId?: number | null }, motivo: string): Promise<void> {
  const where: any[] = [];
  if (ref.ventaId) where.push({ rol: 'VENDEDORA', ventaId: ref.ventaId });
  if (ref.cpcId) where.push({ rol: 'VENDEDORA', cpcId: ref.cpcId });
  if (!where.length) return;
  const l = await m.getRepository(RedVenta).find({ where });
  for (const v of l) if (v.estado !== 'ANULADA') await anularVentaRed(m, v.uuid, motivo);
}

export async function corregirVentaRed(m: EntityManager, uuid: string, montoNuevo: number, motivo: string): Promise<RedVenta> {
  const mn = Number(montoNuevo);
  if (!(mn > 0) || !Number.isInteger(mn)) throw new Error('El monto tiene que ser un entero mayor a cero');
  if (!motivo || String(motivo).trim().length < 5) throw new Error('Falta el motivo');
  const v = await bloquear(m, uuid, 'VENDEDORA');
  if (v.estado === 'ANULADA') throw new Error('La venta está anulada');
  await ajusteSiCerrada(m, v, mn);
  const destino = v.estado === 'EN_RECLAMO' ? previo(v) : v.estado;
  v.monto = mn;
  const ver = await cambiar(m, v, destino, { monto: mn, motivo: `corregida: ${motivo}`.slice(0, 500) });
  const huella = huellaDe(v, ver);
  await m.getRepository(RedVenta).update(v.id, { huella });
  await enviar(m, v, VENTA_CORREGIDA, ver, { montoNuevo: montoTexto(mn), motivo, huella });
  console.log(`[red-venta] VENTA_CORREGIDA ${v.uuid} v${ver} monto=${mn}`);
  await reemitirSiAbierto(m, v);
  return leer(m, v.id);
}

export async function rechazarReclamo(m: EntityManager, uuid: string, evidencia: string): Promise<RedVenta> {
  if (!evidencia || String(evidencia).trim().length < 5) throw new Error('Falta la evidencia');
  const v = await bloquear(m, uuid, 'VENDEDORA');
  if (v.estado !== 'EN_RECLAMO') throw new Error('La venta no está en reclamo');
  const ver = await cambiar(m, v, previo(v), { motivo: `rechazado: ${evidencia}`.slice(0, 500) });
  await enviar(m, v, RECLAMO_RECHAZADO, ver, { evidencia });
  return leer(m, v.id);
}

// ── Empleadora: acciones ────────────────────────────────────────────────────

export async function reclamar(m: EntityManager, uuid: string, motivo: string, nota?: string | null): Promise<RedVenta> {
  if (!MOTIVOS_RECLAMO.includes(motivo)) throw new Error(`Motivo de reclamo no válido: ${motivo}`);
  const v = await bloquear(m, uuid, 'EMPLEADORA');
  if (v.estado !== 'VIGENTE' && v.estado !== 'PENDIENTE_VINCULO') throw new Error(`Solo se reclama una venta vigente o sin vincular (está ${v.estado})`);
  const ver = await cambiar(m, v, 'EN_RECLAMO', { reclamoMotivo: motivo, reclamoNota: nota ? String(nota).slice(0, 500) : null });
  await enviar(m, v, RECLAMO_ABIERTO, ver, { motivo, nota: nota ?? null });
  return leer(m, v.id);
}

export async function retirarReclamo(m: EntityManager, uuid: string): Promise<RedVenta> {
  const v = await bloquear(m, uuid, 'EMPLEADORA');
  if (v.estado !== 'EN_RECLAMO') throw new Error('La venta no está en reclamo');
  const ver = await cambiar(m, v, previo(v));
  await enviar(m, v, RECLAMO_RETIRADO, ver);
  return leer(m, v.id);
}

export async function noDescontar(m: EntityManager, uuid: string, motivo: string): Promise<RedVenta> {
  const v = await bloquear(m, uuid, 'EMPLEADORA');
  if (v.estado !== 'VIGENTE') throw new Error('Solo una venta vigente se marca «no descontar»');
  const desc = await m.getRepository(RedVentaDescuento).count({ where: { ventaUuid: v.uuid, rol: 'EMPLEADORA', vigente: true, descontadoAlFuncionario: true } });
  if (desc > 0) throw new Error('Ya descontada: reclamala');
  const ver = await cambiar(m, v, 'NO_DESCONTAR', { motivo: String(motivo ?? '').slice(0, 500) || null });
  await enviar(m, v, NO_DESCONTAR, ver, { motivo: motivo ?? null });
  // La deuda entre empresas se mantiene; a la vendedora se le repone el crédito sin descontar al funcionario.
  await noDescontarReponer(m, await leer(m, v.id));
  return leer(m, v.id);
}

/** Funcionario local activo (G3 manda FUNC_ALTA a todos los pares activos: no hay adhesión por par guardada). */
async function adherido(m: EntityManager, funcionarioId: number, parId: number): Promise<boolean> {
  const par = await m.getRepository(RedEmpresaPar).findOne({ where: { id: parId } });
  if (!par || !par.activo) return false;
  const f: any = await m.getRepository(Funcionario).findOne({ where: { id: funcionarioId } });
  return !!f && f.activo !== false && !f.fechaEgreso;
}

export async function vincular(m: EntityManager, uuid: string, funcionarioId: number): Promise<RedVenta> {
  const v = await bloquear(m, uuid, 'EMPLEADORA');
  if (v.estado !== 'PENDIENTE_VINCULO') throw new Error('La venta no está pendiente de vínculo');
  if (!(await adherido(m, Number(funcionarioId), v.empresaParId))) throw new Error('Ese funcionario no tiene adhesión activa con esta empresa');
  await m.getRepository(RedVenta).update(v.id, { funcionarioId: Number(funcionarioId), estado: 'VIGENTE', motivo: `vinculada a funcionario ${funcionarioId}` });
  return leer(m, v.id);
}

/**
 * Empleadora: límite del funcionario en esa empresa. La suma de todas las empresas no pasa de lo descontable;
 * Gourmet no tiene dato de «descontable», así que el tope es el salario base del funcionario (si lo tiene).
 */
export async function asignarLimite(m: EntityManager, parId: number, funcionarioId: number, limite: number): Promise<RedLimite> {
  const lim = Math.floor(Number(limite));
  if (!(lim >= 0)) throw new Error('Límite no válido');
  if (!(await adherido(m, Number(funcionarioId), parId))) throw new Error('El funcionario no tiene adhesión activa con esa empresa');
  const idRemoto = String(funcionarioId);
  const otros = (await m.getRepository(RedLimite).find({ where: { idRemotoFuncionario: idRemoto, rol: 'EMPLEADORA' } }))
    .filter((l) => l.empresaParId !== parId).reduce((s, l) => s + l.limite, 0);
  const f: any = await m.getRepository(Funcionario).findOne({ where: { id: funcionarioId } });
  const tope = Number(f?.salarioBase) || 0;
  if (tope > 0 && otros + lim > tope) throw new Error(`La suma de los límites (${otros + lim}) pasa de lo descontable del sueldo (${tope})`);
  const vigenteDesde = fechaCanonica(new Date()).slice(0, 10);
  const repo = m.getRepository(RedLimite);
  const ya = await repo.findOne({ where: { empresaParId: parId, idRemotoFuncionario: idRemoto, rol: 'EMPLEADORA' } });
  if (ya) await repo.update(ya.id, { limite: lim, vigenteDesde });
  else await repo.insert({ empresaParId: parId, idRemotoFuncionario: idRemoto, rol: 'EMPLEADORA', limite: lim, vigenteDesde });
  await encolar(m, parId, LIMITE_ASIGNADO, { idRemotoFuncionario: idRemoto, limite: String(lim), vigenteDesde });
  return repo.findOneOrFail({ where: { empresaParId: parId, idRemotoFuncionario: idRemoto, rol: 'EMPLEADORA' } });
}

// ── Recepción ───────────────────────────────────────────────────────────────

export async function recibirVenta(m: EntityManager, par: RedEmpresaPar, p: any): Promise<void> {
  const uuid = texto(p, 'ventaUuid')?.toLowerCase();
  const ver = Number(p?.version ?? 0);
  if (!uuid || !(ver > 0)) throw new RedErrorPermanente('Venta sin uuid o versión');
  if (String(par.ruc).trim() !== texto(p, 'rucVendedora') || (await rucPropio(m)) !== texto(p, 'rucEmpleadora')) {
    throw new RedErrorPermanente('Los RUC de la venta no son los de estas dos empresas');
  }
  const fecha = texto(p, 'fecha');
  const periodo = texto(p, 'periodo');
  const montoS = texto(p, 'monto');
  if (!fecha || !periodo || !montoS || isNaN(new Date(fecha).getTime())) throw new RedErrorPermanente('Venta con fecha, período o monto inválido');
  let monto: number;
  try { monto = Number(montoTexto(montoS)); } catch { throw new RedErrorPermanente('Monto inválido'); }
  const suc = p?.sucursalId == null || p.sucursalId === '' ? null : Number(p.sucursalId);
  const datos: Partial<RedVenta> = {
    uuid, rol: 'EMPLEADORA', empresaParId: par.id, version: ver, versionEmpleadora: 0,
    rucVendedora: texto(p, 'rucVendedora')!, rucEmpleadora: texto(p, 'rucEmpleadora')!,
    idRemotoFuncionario: texto(p, 'idRemotoFuncionario') ?? '', tipoDoc: texto(p, 'tipoDoc'), documentoCanonico: texto(p, 'documentoCanonico'),
    nombre: texto(p, 'nombre'), ventaIdOrigen: texto(p, 'ventaIdOrigen') ?? '', numeroComprobante: texto(p, 'numeroComprobante'),
    sucursalId: suc, fecha: fechaCanonica(fecha), periodo, fueraTermino: p?.fueraTermino === true || p?.fueraTermino === 'true',
    monedaIso: (texto(p, 'monedaIso') ?? 'PYG').toUpperCase(), monto, montoOriginal: monto, vistoDelPar: ver,
  };
  const h = huellaDe(datos as RedVenta, ver);
  if (h !== texto(p, 'huella')) throw new RedErrorPermanente(`La huella de la venta ${uuid} no coincide`);
  if (await m.getRepository(RedVenta).findOne({ where: { uuid, rol: 'EMPLEADORA' } })) return; // idempotente
  const fid = /^\d+$/.test(datos.idRemotoFuncionario!) ? Number(datos.idRemotoFuncionario) : null;
  const ok = fid != null && (await adherido(m, fid, par.id));
  await m.getRepository(RedVenta).insert({
    ...datos, huella: h, estado: ok ? 'VIGENTE' : 'PENDIENTE_VINCULO', funcionarioId: ok ? fid : null,
    motivo: ok ? null : 'funcionario sin adhesión activa con esta empresa',
  } as any);
  if (!ok) console.warn(`[red-venta] venta ${uuid} PENDIENTE_VINCULO par=${par.id} monto=${monto}`);
}

/** Cambios de estado entre las dos copias, con versiones cruzadas (VentaRedService.recibirCambio). */
export async function recibirCambio(m: EntityManager, par: RedEmpresaPar, tipo: string, p: any): Promise<void> {
  const uuid = texto(p, 'ventaUuid')?.toLowerCase();
  const ver = Number(p?.version ?? 0);
  if (!uuid || !(ver > 0)) throw new RedErrorPermanente('Cambio sin uuid o versión');
  const somosEmpleadora = tipo === VENTA_ANULADA || tipo === VENTA_CORREGIDA || tipo === RECLAMO_RECHAZADO;
  const rol = somosEmpleadora ? 'EMPLEADORA' : 'VENDEDORA';
  const v = await m.getRepository(RedVenta).findOne({ where: { uuid, rol, empresaParId: par.id } });
  if (!v) throw new Error(`Venta ${uuid} todavía no recibida: se reintenta`);
  if (ver <= (somosEmpleadora ? v.version : v.versionEmpleadora)) return;
  const reclamoNoVisto = somosEmpleadora && p?.vistoDelPar != null && v.versionEmpleadora > Number(p.vistoDelPar);
  const col = somosEmpleadora ? 'version' : 'versionEmpleadora';
  if (v.estado === 'ANULADA') {
    await m.getRepository(RedVenta).update(v.id, { [col]: ver, vistoDelPar: ver } as any);
    return;
  }
  if (tipo === VENTA_ANULADA) await reintegroSiDescontada(m, v, 0);
  if (tipo === VENTA_CORREGIDA) { try { await reintegroSiDescontada(m, v, Number(montoTexto(texto(p, 'montoNuevo') ?? ''))); } catch { /* lo valida el switch */ } }
  try { return await recibirCambioSwitch(m, v, tipo, p, ver, reclamoNoVisto, uuid); }
  finally { if (!somosEmpleadora) await reemitirSiAbierto(m, await leer(m, v.id)); }
}

async function recibirCambioSwitch(m: EntityManager, v: RedVenta, tipo: string, p: any, ver: number, reclamoNoVisto: boolean, uuid: string): Promise<void> {
  switch (tipo) {
    case VENTA_ANULADA:
      await aplicarRemoto(m, v, 'ANULADA', ver, { motivo: texto(p, 'motivo') });
      return;
    case VENTA_CORREGIDA: {
      let nuevo: number;
      try { nuevo = Number(montoTexto(texto(p, 'montoNuevo') ?? '')); } catch { throw new RedErrorPermanente('montoNuevo inválido'); }
      const h = huellaDe({ ...v, monto: nuevo } as RedVenta, ver);
      if (h !== texto(p, 'huella')) throw new RedErrorPermanente(`La huella de la corrección de ${uuid} no coincide`);
      await aplicarRemoto(m, v, v.estado === 'EN_RECLAMO' && !reclamoNoVisto ? previo(v) : v.estado, ver,
        { monto: nuevo, huella: h, motivo: `corregida: ${texto(p, 'motivo') ?? ''}`.slice(0, 500) });
      return;
    }
    case RECLAMO_RECHAZADO:
      await aplicarRemoto(m, v, v.estado === 'EN_RECLAMO' && !reclamoNoVisto ? previo(v) : v.estado, ver,
        { motivo: `rechazado: ${texto(p, 'evidencia') ?? ''}`.slice(0, 500) });
      return;
    case RECLAMO_ABIERTO: {
      const mot = texto(p, 'motivo');
      if (!mot || !MOTIVOS_RECLAMO.includes(mot)) throw new RedErrorPermanente('Motivo de reclamo no válido');
      await aplicarRemoto(m, v, 'EN_RECLAMO', ver, { reclamoMotivo: mot, reclamoNota: texto(p, 'nota')?.slice(0, 500) ?? null });
      return;
    }
    case RECLAMO_RETIRADO:
      await aplicarRemoto(m, v, v.estado === 'EN_RECLAMO' ? previo(v) : v.estado, ver);
      return;
    case NO_DESCONTAR:
      await aplicarRemoto(m, v, 'NO_DESCONTAR', ver, { motivo: texto(p, 'motivo') });
      return;
    default:
      throw new RedErrorPermanente(`Tipo de envío no soportado: ${tipo}`);
  }
}

export async function recibirLimite(m: EntityManager, par: RedEmpresaPar, p: any): Promise<void> {
  const idRemoto = texto(p, 'idRemotoFuncionario');
  const ls = texto(p, 'limite');
  if (!idRemoto || ls == null) throw new RedErrorPermanente('Límite sin funcionario o monto');
  let limite: number;
  try { limite = Number(montoTexto(ls)); } catch { throw new RedErrorPermanente('Límite inválido'); }
  const vigenteDesde = texto(p, 'vigenteDesde') ?? fechaCanonica(new Date()).slice(0, 10);
  const repo = m.getRepository(RedLimite);
  const ya = await repo.findOne({ where: { empresaParId: par.id, idRemotoFuncionario: idRemoto, rol: 'VENDEDORA' } });
  if (ya) await repo.update(ya.id, { limite, vigenteDesde });
  else await repo.insert({ empresaParId: par.id, idRemotoFuncionario: idRemoto, rol: 'VENDEDORA', limite, vigenteDesde });
}

export function registrarManejadoresVenta(): void {
  registrarManejador(VENTA_CONVENIO, (m, par, _u, p) => recibirVenta(m, par, p));
  registrarManejador(LIMITE_ASIGNADO, (m, par, _u, p) => recibirLimite(m, par, p));
  for (const t of [VENTA_ANULADA, VENTA_CORREGIDA, RECLAMO_ABIERTO, RECLAMO_RETIRADO, RECLAMO_RECHAZADO, NO_DESCONTAR]) {
    registrarManejador(t, (m, par, _u, p) => recibirCambio(m, par, t, p));
  }
}

// ── Consultas ───────────────────────────────────────────────────────────────

export interface FiltroVentas { rol?: string; parId?: number; estado?: string; periodo?: string; funcionarioId?: number; limite?: number; offset?: number }
export async function listarVentas(ds: DataSource | EntityManager, f: FiltroVentas = {}): Promise<RedVenta[]> {
  const where: any = {};
  if (f.rol) where.rol = f.rol;
  if (f.parId) where.empresaParId = Number(f.parId);
  if (f.estado) where.estado = Array.isArray(f.estado) ? In(f.estado) : f.estado;
  if (f.periodo) where.periodo = f.periodo;
  if (f.funcionarioId) where.funcionarioId = Number(f.funcionarioId);
  return ds.getRepository(RedVenta).find({
    where, order: { fecha: 'DESC', id: 'DESC' }, take: Math.min(Math.max(Number(f.limite) || 200, 1), 1000), skip: Math.max(Number(f.offset) || 0, 0),
  });
}
export async function detalleVenta(ds: DataSource | EntityManager, uuid: string, rol?: string) {
  const v = await ds.getRepository(RedVenta).findOne({ where: rol ? { uuid: String(uuid).toLowerCase(), rol: rol as any } : { uuid: String(uuid).toLowerCase() } });
  if (!v) throw new Error('Venta de la red inexistente');
  const descuentos = await ds.getRepository(RedVentaDescuento).find({ where: { ventaUuid: v.uuid, rol: v.rol }, order: { id: 'ASC' } });
  const ajustes = await ds.getRepository(RedCierreAjuste).find({ where: { ventaUuid: v.uuid, rol: v.rol }, order: { id: 'ASC' } });
  return { venta: v, descuentos, ajustes };
}
