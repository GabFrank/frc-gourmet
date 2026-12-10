import { randomUUID } from 'crypto';
import { EntityManager } from 'typeorm';
import { RedEmpresaPar } from '../../../src/app/database/entities/red/red-convenios.entity';
import { RedDeuda, RedDeudaEstado } from '../../../src/app/database/entities/red/red-deuda.entity';
import { RedDeudaMovimiento, RedMovEstado, RedMovTipo } from '../../../src/app/database/entities/red/red-deuda-movimiento.entity';
import { Usuario } from '../../../src/app/database/entities/personas/usuario.entity';
import { encolar, RedErrorPermanente, registrarManejador } from './red-convenios.service';
import { hashMovimiento, montoPlano } from './contrato-hash';
import { cotizacionGs, monedaPorIso } from './red-deuda-cuentas';
import { compensadoCent, exigirLibre } from './red-compensacion-reservas';

/**
 * Red de convenios, G2b (#381): pagos, desembolsos y devoluciones de las deudas entre empresas. Réplica del
 * protocolo de `DeudaMovimientoService` de FRC Comercial (F2b): mismos estados, mensajes, payload y hash.
 *
 * La que manda la plata (EMISOR) la informa; la que la recibe (ARBITRO) concilia o rechaza (DIFERENCIA). La emisora
 * no anula por su cuenta: pide la anulación (ANULACION_PENDIENTE) y decide la árbitra. Lo conciliado no se anula: la
 * receptora lo devuelve (DEVOLUCION, otro movimiento con `devuelve`).
 */

export const MOV_INFORMADO = 'MOV_INFORMADO';
export const MOV_CONCILIADO = 'MOV_CONCILIADO';
export const MOV_DIFERENCIA = 'MOV_DIFERENCIA';
export const MOV_ANULACION_PEDIDA = 'MOV_ANULACION_PEDIDA';
export const MOV_ANULADO = 'MOV_ANULADO';
export const TIPOS_MOV = [MOV_INFORMADO, MOV_CONCILIADO, MOV_DIFERENCIA, MOV_ANULACION_PEDIDA, MOV_ANULADO];

/** Topes de la diferencia al conciliar (iguales a Comercial): 1 % del monto y como mucho ₲ 50.000 equivalentes. */
export const TOPE_PORCENTAJE_BP = 100n; // 1 % = 100 puntos básicos
export const TOPE_GS = 50000n;
export const MOTIVOS_DIFERENCIA = ['COMISION_BANCARIA', 'DIFERENCIA_CAMBIO'] as const;

const S = RedMovEstado;
const VIGENTES = [S.INFORMADO, S.CONCILIADO, S.ANULACION_PENDIENTE, S.DIFERENCIA];

export class RedMovError extends Error {}

/**
 * De dónde sale o adónde entra la plata. Los asientos de caja mayor / banco los hace `asientos` (inyectable); el
 * flag `desdeRedConvenios` que habilita pagar/cobrar la CxP/CxC DEUDA lo pone solo este servicio, nunca un IPC.
 */
export interface RedMovPlata {
  fuente: 'CAJA_MAYOR' | 'BANCO';
  cajaMayorId?: number | null;
  cuentaBancariaId?: number | null;
  /** Moneda de la caja/cuenta; por defecto, la de la deuda. */
  monedaIso?: string | null;
  /** Monto en la moneda de la caja/cuenta. */
  monto: number | string;
  /** Unidades de la moneda de la deuda por unidad de la moneda de salida (1 si es la misma). */
  cotizacion?: number | string | null;
}

export interface AsientosRedMov {
  salida(m: EntityManager, mov: RedDeudaMovimiento, d: RedDeuda, plata: RedMovPlata, opts: { desdeRedConvenios: true }): Promise<{ pagoId?: number | null; movimientoCajaId?: number | null }>;
  entrada(m: EntityManager, mov: RedDeudaMovimiento, d: RedDeuda, plata: RedMovPlata, opts: { desdeRedConvenios: true }): Promise<{ cobroId?: number | null; movimientoCajaId?: number | null }>;
  revertir(m: EntityManager, mov: RedDeudaMovimiento, d: RedDeuda): Promise<void>;
}

/** Sin asientos todavía (ver notas G2b): solo el protocolo. Se reemplaza con `usarAsientos`. */
let asientos: AsientosRedMov = {
  salida: async () => ({}),
  entrada: async () => ({}),
  revertir: async () => undefined,
};
export function usarAsientos(a: AsientosRedMov): void { asientos = a; }

// ── aritmética en centésimos (escala 2, como el hash) ───────────────────────
const cent = (v: number | string): bigint => {
  const t = montoPlano(v as any, 2, 'HALF_UP');
  const neg = t.startsWith('-');
  const [e, f = '00'] = t.replace('-', '').split('.');
  const r = BigInt(e) * 100n + BigInt((f + '00').slice(0, 2));
  return neg ? -r : r;
};
const txt = (c: bigint): string => {
  const neg = c < 0n;
  const a = neg ? -c : c;
  return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
};
const abs = (c: bigint) => (c < 0n ? -c : c);
const texto = (p: any, campo: string): string | null => (p && p[campo] != null ? String(p[campo]) : null);

/** Tope de diferencia en la moneda de la deuda (centésimos), redondeado hacia abajo. PYG a unidades enteras. */
export async function topeDiferencia(m: EntityManager, montoCent: bigint, iso: string): Promise<bigint> {
  const porc = (montoCent * TOPE_PORCENTAJE_BP) / 10000n;
  let maximo = TOPE_GS * 100n;
  if (iso !== 'PYG') {
    const mo = await monedaPorIso(m, iso);
    const cot = mo ? await cotizacionGs(m, mo) : null;
    // Sin cotización no se puede expresar el tope fijo: vale solo el porcentaje (igual que Comercial).
    if (!cot || cot <= 0) return porc;
    const cotCent = cent(cot);
    maximo = (TOPE_GS * 100n * 100n) / cotCent;
  }
  const t = porc < maximo ? porc : maximo;
  return iso === 'PYG' ? (t / 100n) * 100n : t;
}

function payload(mov: RedDeudaMovimiento, d: RedDeuda): Record<string, unknown> {
  const p: Record<string, unknown> = { uuid: mov.uuid, deuda: d.uuid, tipo: mov.tipo, monto: mov.monto, hash: mov.hashSha256 };
  if (mov.monedaSalida) p['monedaSalida'] = mov.monedaSalida;
  if (mov.montoSalida) p['montoSalida'] = mov.montoSalida;
  return p;
}

async function bloquearMov(m: EntityManager, uuid: string): Promise<RedDeudaMovimiento> {
  const qb = m.getRepository(RedDeudaMovimiento).createQueryBuilder('x').where('x.uuid = :u', { u: String(uuid).toLowerCase() });
  if (m.connection.options.type === 'postgres') qb.setLock('pessimistic_write');
  const x = await qb.getOne();
  if (!x) throw new RedMovError(`No existe el movimiento ${uuid}`);
  return x;
}

async function deudaPorId(m: EntityManager, id: number): Promise<RedDeuda> {
  const qb = m.getRepository(RedDeuda).createQueryBuilder('d').where('d.id = :id', { id });
  if (m.connection.options.type === 'postgres') qb.setLock('pessimistic_write');
  return qb.getOneOrFail();
}

async function deudaAplicada(m: EntityManager, uuid: string): Promise<RedDeuda> {
  const qb = m.getRepository(RedDeuda).createQueryBuilder('d').where('d.uuid = :u', { u: String(uuid).toLowerCase() });
  if (m.connection.options.type === 'postgres') qb.setLock('pessimistic_write');
  const d = await qb.getOne();
  if (!d) throw new RedMovError(`No existe la deuda ${uuid}`);
  if (d.estado !== RedDeudaEstado.APLICADO) throw new RedMovError(`La deuda tiene que estar APLICADO para mover plata (está ${d.estado})`);
  if (d.manualDesde) throw new RedMovError('La deuda se pasó al flujo manual: se gestiona por las pantallas comunes');
  try {
    await exigirLibre(m, d.id);
  } catch (e: any) {
    throw new RedMovError(e.message);
  }
  return d;
}

async function cambiarEstado(m: EntityManager, x: RedDeudaMovimiento, nuevo: RedMovEstado, detalle?: string | null): Promise<void> {
  const r = await m.getRepository(RedDeudaMovimiento).update({ id: x.id, version: x.version }, {
    estado: nuevo, version: x.version + 1, ...(detalle != null ? { detalle: String(detalle).slice(0, 500) } : {}),
  });
  if (r.affected === 0) throw new RedMovError(`El movimiento ${x.uuid} cambió mientras tanto; volvé a cargarlo`);
  console.info(`[red-convenios] CONVENIO_MOV ${x.uuid} ${x.tipo} ${x.estado} -> ${nuevo}`);
  x.estado = nuevo;
  x.version += 1;
  if (detalle != null) x.detalle = String(detalle).slice(0, 500);
}

async function suma(m: EntityManager, deudaId: number, tipo: RedMovTipo, lado: 'EMISOR' | 'ARBITRO'): Promise<bigint> {
  const l = await m.getRepository(RedDeudaMovimiento).createQueryBuilder('x')
    .where('x.deudaId = :d AND x.tipo = :t AND x.lado = :l AND x.estado IN (:...e)', { d: deudaId, t: tipo, l: lado, e: VIGENTES })
    .getMany();
  return l.reduce((a, x) => a + cent(x.monto), 0n);
}

/** Saldo abierto de la deuda para la deudora: lo prestado (o el saldo inicial) menos los pagos vigentes, más lo devuelto. */
export async function saldoAbierto(m: EntityManager, d: RedDeuda): Promise<bigint> {
  const base = d.tipo === 'PRESTAMO'
    ? (await suma(m, d.id, 'DESEMBOLSO', d.rolPropio === 'ACREEDORA' ? 'EMISOR' : 'ARBITRO'))
    : cent(d.monto);
  const pagos = await suma(m, d.id, 'PAGO', d.rolPropio === 'DEUDORA' ? 'EMISOR' : 'ARBITRO');
  return base - pagos - (await compensadoCent(m, d.id));
}

/** Monto en la moneda de la deuda de lo que sale/entra. */
function enMonedaDeuda(p: RedMovPlata, d: RedDeuda): bigint {
  const iso = (p.monedaIso || d.monedaIso).toUpperCase();
  if (iso === d.monedaIso) return cent(p.monto);
  const cot = p.cotizacion == null ? 0 : Number(p.cotizacion);
  if (!(cot > 0)) throw new RedMovError(`Falta la cotización de ${iso} a ${d.monedaIso}`);
  return cent((Number(p.monto) * cot).toFixed(2));
}

function validarPlata(p: RedMovPlata | null | undefined): RedMovPlata {
  if (!p) throw new RedMovError('Indicá por dónde sale o entra la plata');
  if (p.fuente !== 'CAJA_MAYOR' && p.fuente !== 'BANCO') throw new RedMovError('La plata va por CAJA_MAYOR o BANCO');
  if (p.fuente === 'CAJA_MAYOR' && !p.cajaMayorId) throw new RedMovError('Indicá la caja mayor');
  if (p.fuente === 'BANCO' && !p.cuentaBancariaId) throw new RedMovError('Indicá la cuenta bancaria');
  if (!(Number(p.monto) > 0)) throw new RedMovError('El monto tiene que ser mayor a cero');
  return p;
}

async function insertar(m: EntityManager, uuid: string, d: RedDeuda, tipo: RedMovTipo, lado: 'EMISOR' | 'ARBITRO', monto: bigint,
                        plata: RedMovPlata | null, devuelve: string | null, detalle: string | null, usuarioId: number | null,
                        hashRecibido?: string): Promise<RedDeudaMovimiento> {
  const montoTxt = txt(monto);
  const salidaIso = plata?.monedaIso && plata.monedaIso.toUpperCase() !== d.monedaIso ? plata.monedaIso.toUpperCase() : null;
  const x = m.getRepository(RedDeudaMovimiento).create({
    uuid, deudaId: d.id, tipo, lado, monto: montoTxt,
    monedaSalida: salidaIso, montoSalida: salidaIso && plata ? montoPlano(plata.monto as any, 2, 'HALF_UP') : null,
    devuelve, estado: S.INFORMADO, detalle, version: 0, usuarioId,
    hashSha256: hashRecibido ?? hashMovimiento(uuid, d.uuid, tipo, montoTxt, devuelve),
  });
  return m.getRepository(RedDeudaMovimiento).save(x);
}

async function existente(m: EntityManager, movUuid?: string | null): Promise<RedDeudaMovimiento | null> {
  if (!movUuid) return null;
  return m.getRepository(RedDeudaMovimiento).findOne({ where: { uuid: movUuid.toLowerCase() } });
}

// ── Emisora ─────────────────────────────────────────────────────────────────

/** La acreedora de un PRESTAMO desembolsa (total o parcial). Idempotente por `movUuid`. */
export async function registrarDesembolso(m: EntityManager, deudaUuid: string, movUuid: string | null, plata: RedMovPlata,
                                          usuarioId: number | null): Promise<RedDeudaMovimiento> {
  const d = await deudaAplicada(m, deudaUuid);
  if (d.tipo !== 'PRESTAMO') throw new RedMovError('Solo se desembolsa un préstamo');
  if (d.rolPropio !== 'ACREEDORA') throw new RedMovError('El desembolso lo registra la empresa que presta');
  const previo = await existente(m, movUuid);
  if (previo) return previo;
  const monto = enMonedaDeuda(validarPlata(plata), d);
  const desembolsado = (await suma(m, d.id, 'DESEMBOLSO', 'EMISOR')) - (await suma(m, d.id, 'DEVOLUCION', 'ARBITRO'));
  if (desembolsado + monto > cent(d.monto)) {
    throw new RedMovError(`El desembolso supera el préstamo: ya salieron ${txt(desembolsado)} de ${d.monto}`);
  }
  return emitir(m, d, movUuid, 'DESEMBOLSO', monto, plata, null, null, usuarioId);
}

/** La deudora paga (total o parcial). */
export async function registrarPago(m: EntityManager, deudaUuid: string, movUuid: string | null, plata: RedMovPlata,
                                    usuarioId: number | null): Promise<RedDeudaMovimiento> {
  const d = await deudaAplicada(m, deudaUuid);
  if (d.rolPropio !== 'DEUDORA') throw new RedMovError('El pago lo registra la empresa que debe');
  const previo = await existente(m, movUuid);
  if (previo) return previo;
  const monto = enMonedaDeuda(validarPlata(plata), d);
  if (monto <= 0n) throw new RedMovError('El pago tiene que ser mayor a cero');
  const abierto = await saldoAbierto(m, d);
  if (monto > abierto) throw new RedMovError(`El pago supera el saldo abierto de la deuda (${txt(abierto)})`);
  return emitir(m, d, movUuid, 'PAGO', monto, plata, null, null, usuarioId);
}

async function emitir(m: EntityManager, d: RedDeuda, movUuid: string | null, tipo: RedMovTipo, monto: bigint, plata: RedMovPlata,
                      devuelve: string | null, detalle: string | null, usuarioId: number | null): Promise<RedDeudaMovimiento> {
  const uuid = (movUuid || randomUUID()).toLowerCase();
  const x = await insertar(m, uuid, d, tipo, 'EMISOR', monto, plata, devuelve, detalle, usuarioId);
  const r = await asientos.salida(m, x, d, plata, { desdeRedConvenios: true });
  if (r.pagoId != null || r.movimientoCajaId != null) {
    await m.getRepository(RedDeudaMovimiento).update({ id: x.id }, { pagoId: r.pagoId ?? null, movimientoCajaId: r.movimientoCajaId ?? null });
    Object.assign(x, { pagoId: r.pagoId ?? null, movimientoCajaId: r.movimientoCajaId ?? null });
  }
  const p = payload(x, d);
  if (devuelve) p['devuelve'] = devuelve;
  await encolar(m, d.empresaParId, MOV_INFORMADO, p);
  return x;
}

/** Quien recibió y concilió un movimiento devuelve la plata (DEVOLUCION); lo concilia la otra empresa. */
export async function registrarDevolucion(m: EntityManager, movOriginalUuid: string, movUuid: string | null, plata: RedMovPlata,
                                          motivo: string | null, usuarioId: number | null): Promise<RedDeudaMovimiento> {
  const orig = await bloquearMov(m, movOriginalUuid);
  if (orig.lado !== 'ARBITRO' || orig.estado !== S.CONCILIADO) throw new RedMovError('Solo se devuelve un movimiento que esta empresa recibió y concilió');
  if (orig.tipo === 'DEVOLUCION') throw new RedMovError('Una devolución no se devuelve: registrá un pago o desembolso nuevo');
  const previo = await existente(m, movUuid);
  if (previo) return previo;
  const ya = await m.getRepository(RedDeudaMovimiento).createQueryBuilder('x')
    .where('x.devuelve = :u AND x.estado IN (:...e)', { u: orig.uuid, e: VIGENTES }).getCount();
  if (ya > 0) throw new RedMovError('Ese movimiento ya tiene una devolución en curso');
  const d = await deudaPorId(m, orig.deudaId);
  validarPlata(plata);
  return emitir(m, d, movUuid, 'DEVOLUCION', cent(orig.monto), plata, orig.uuid, motivo, usuarioId);
}

/** La emisora pide anular un movimiento que la árbitra todavía no concilió; decide la árbitra. */
export async function pedirAnulacionMov(m: EntityManager, movUuid: string, motivo: string | null, _usuarioId: number | null): Promise<RedDeudaMovimiento> {
  const x = await bloquearMov(m, movUuid);
  if (x.lado !== 'EMISOR') throw new RedMovError('Lo anula la empresa que mandó la plata; acá se rechaza por diferencia');
  if (x.estado !== S.INFORMADO && x.estado !== S.DIFERENCIA) {
    throw new RedMovError(`Solo se pide anular un movimiento INFORMADO o con DIFERENCIA (está ${x.estado}); si ya se concilió, la otra empresa lo devuelve`);
  }
  await cambiarEstado(m, x, S.ANULACION_PENDIENTE, motivo);
  const d = await deudaPorId(m, x.deudaId);
  const p = payload(x, d);
  if (motivo != null) p['motivo'] = motivo;
  await encolar(m, d.empresaParId, MOV_ANULACION_PEDIDA, p);
  return x;
}

// ── Árbitra ─────────────────────────────────────────────────────────────────

/**
 * Concilia lo recibido indicando dónde entró y cuánto. Con diferencia, solo con motivo (COMISION_BANCARIA o
 * DIFERENCIA_CAMBIO) y dentro del tope; la deuda baja por lo informado.
 */
export async function conciliarMov(m: EntityManager, movUuid: string, plata: RedMovPlata, motivoDiferencia: string | null,
                                   _usuarioId: number | null): Promise<RedDeudaMovimiento> {
  const x = await bloquearMov(m, movUuid);
  if (x.lado !== 'ARBITRO') throw new RedMovError('Lo concilia la empresa que recibe la plata');
  if (x.estado !== S.INFORMADO) throw new RedMovError(`Solo se concilia un movimiento INFORMADO (está ${x.estado})`);
  const d = await deudaPorId(m, x.deudaId);
  const informado = cent(x.monto);
  const recibido = enMonedaDeuda(validarPlata(plata), d);
  const diferencia = informado - recibido;
  const redondeo = d.monedaIso === 'PYG' ? 100n : 1n;
  const hay = abs(diferencia) > redondeo;
  if (hay) {
    if (!motivoDiferencia) {
      throw new RedMovError(`Entró ${txt(recibido)} y se informó ${x.monto}: indicá el motivo (comisión bancaria o diferencia de cambio) o rechazalo`);
    }
    if (!(MOTIVOS_DIFERENCIA as readonly string[]).includes(motivoDiferencia)) throw new RedMovError(`Motivo de diferencia no válido: ${motivoDiferencia}`);
    const tope = await topeDiferencia(m, informado, d.monedaIso);
    if (abs(diferencia) > tope) {
      throw new RedMovError(`La diferencia (${txt(abs(diferencia))}) supera el tope (${txt(tope)}): rechazalo para que la otra empresa lo anule y lo vuelva a mandar`);
    }
  }
  const r = await asientos.entrada(m, x, d, plata, { desdeRedConvenios: true });
  await m.getRepository(RedDeudaMovimiento).update({ id: x.id }, {
    montoRecibido: txt(recibido), motivoDiferencia: hay ? motivoDiferencia : null,
    cobroId: r.cobroId ?? null, movimientoCajaId: r.movimientoCajaId ?? null,
  });
  Object.assign(x, { montoRecibido: txt(recibido), motivoDiferencia: hay ? motivoDiferencia : null });
  await cambiarEstado(m, x, S.CONCILIADO, hay ? `${motivoDiferencia} ${txt(diferencia)}` : null);
  await encolar(m, d.empresaParId, MOV_CONCILIADO, payload(x, d));
  return x;
}

/** La árbitra no lo concilia (no entró, o entró otro monto fuera del tope): la emisora lo anula y lo rehace. */
export async function rechazarMov(m: EntityManager, movUuid: string, motivo: string | null, _usuarioId: number | null): Promise<RedDeudaMovimiento> {
  const x = await bloquearMov(m, movUuid);
  if (x.lado !== 'ARBITRO' || x.estado !== S.INFORMADO) throw new RedMovError('Solo se rechaza un movimiento recibido e INFORMADO');
  if (!motivo || !motivo.trim()) throw new RedMovError('Indicá el motivo del rechazo');
  await cambiarEstado(m, x, S.DIFERENCIA, motivo.trim());
  const d = await deudaPorId(m, x.deudaId);
  const p = payload(x, d);
  p['motivo'] = motivo.trim();
  await encolar(m, d.empresaParId, MOV_DIFERENCIA, p);
  return x;
}

// ── Recepción ───────────────────────────────────────────────────────────────

async function recibirInformado(m: EntityManager, par: RedEmpresaPar, p: any, existe: RedDeudaMovimiento | null): Promise<void> {
  const uuid = String(texto(p, 'uuid')).toLowerCase();
  const hash = texto(p, 'hash');
  if (existe) {
    if (existe.hashSha256 !== hash) throw new RedErrorPermanente(`Ya existe el movimiento ${uuid} con otros datos`);
    return;
  }
  const deudaUuid = String(texto(p, 'deuda') ?? '').toLowerCase();
  const d = await m.getRepository(RedDeuda).findOne({ where: { uuid: deudaUuid } });
  if (!d) throw new Error(`Todavía no tengo la deuda ${deudaUuid}; reintentar`);
  if (d.empresaParId !== par.id) throw new RedErrorPermanente(`La deuda ${d.uuid} no es de esta empresa`);
  const tipo = texto(p, 'tipo') as RedMovTipo;
  const devuelve = texto(p, 'devuelve')?.toLowerCase() ?? null;
  if (tipo === 'DEVOLUCION') {
    const orig = devuelve ? await m.getRepository(RedDeudaMovimiento).findOne({ where: { uuid: devuelve } }) : null;
    if (!orig) throw new RedErrorPermanente('No existe el movimiento que se devuelve');
    if (orig.lado !== 'EMISOR' || orig.estado !== S.CONCILIADO) throw new RedErrorPermanente('Solo se devuelve un movimiento conciliado que mandó esta empresa');
  } else if (!(tipo === 'DESEMBOLSO' && d.rolPropio === 'DEUDORA') && !(tipo === 'PAGO' && d.rolPropio === 'ACREEDORA')) {
    throw new RedErrorPermanente(`Un ${tipo} no corresponde a esta deuda`);
  }
  let monto: bigint;
  try { monto = cent(montoPlano(texto(p, 'monto') as any, 2)); } catch { throw new RedErrorPermanente('Monto inválido'); }
  if (hashMovimiento(uuid, d.uuid, tipo, txt(monto), devuelve) !== hash) throw new RedErrorPermanente('El hash del movimiento no coincide');
  const x = m.getRepository(RedDeudaMovimiento).create({
    uuid, deudaId: d.id, tipo, lado: 'ARBITRO', monto: txt(monto), monedaSalida: texto(p, 'monedaSalida'),
    montoSalida: texto(p, 'montoSalida'), devuelve, estado: S.INFORMADO, version: 0, hashSha256: hash!,
  });
  await m.getRepository(RedDeudaMovimiento).save(x);
}

/** Procesa un MOV_* de la empresa par autenticada, dentro de la recepción (misma transacción). */
export async function recibirMovimiento(m: EntityManager, par: RedEmpresaPar, _mensajeUuid: string, tipo: string, p: any, _autor: Usuario): Promise<void> {
  const uuidTxt = texto(p, 'uuid');
  if (!uuidTxt) throw new RedErrorPermanente('Falta el uuid del movimiento');
  const qb = m.getRepository(RedDeudaMovimiento).createQueryBuilder('x').where('x.uuid = :u', { u: uuidTxt.toLowerCase() });
  if (m.connection.options.type === 'postgres') qb.setLock('pessimistic_write');
  const x = await qb.getOne();
  if (tipo === MOV_INFORMADO) return recibirInformado(m, par, p, x);
  if (!x) throw new Error(`Todavía no tengo el movimiento ${uuidTxt}; reintentar`);
  const d = await deudaPorId(m, x.deudaId);
  if (d.empresaParId !== par.id) throw new RedErrorPermanente(`El movimiento ${uuidTxt} no es de esta empresa`);
  const estado = x.estado;
  switch (tipo) {
    case MOV_CONCILIADO: // en la emisora
      if (estado === S.INFORMADO || estado === S.ANULACION_PENDIENTE || estado === S.DIFERENCIA) {
        await cambiarEstado(m, x, S.CONCILIADO, estado === S.ANULACION_PENDIENTE
          ? 'anulación rechazada: la otra empresa ya lo había conciliado' : 'conciliado por la otra empresa');
      }
      return;
    case MOV_DIFERENCIA: // en la emisora
      if (estado === S.INFORMADO) await cambiarEstado(m, x, S.DIFERENCIA, texto(p, 'motivo'));
      return;
    case MOV_ANULACION_PEDIDA: // en la árbitra
      if (estado === S.INFORMADO || estado === S.DIFERENCIA) {
        await cambiarEstado(m, x, S.ANULADO, texto(p, 'motivo'));
        await encolar(m, par.id, MOV_ANULADO, payload(x, d));
      } else if (estado === S.CONCILIADO) {
        await encolar(m, par.id, MOV_CONCILIADO, payload(x, d));
      } else if (estado === S.ANULADO) {
        await encolar(m, par.id, MOV_ANULADO, payload(x, d));
      }
      return;
    case MOV_ANULADO: // en la emisora: recién ahora revierte su plata
      if (estado === S.ANULACION_PENDIENTE) {
        await asientos.revertir(m, x, d);
        await cambiarEstado(m, x, S.ANULADO, 'la otra empresa confirmó la anulación');
      }
      return;
    default:
      throw new RedErrorPermanente(`Tipo de envío no soportado: ${tipo}`);
  }
}

export function registrarManejadoresMovimiento(): void {
  for (const t of TIPOS_MOV) registrarManejador(t, (m, par, uuid, payload, autor) => recibirMovimiento(m, par, uuid, t, payload, autor));
}

export async function listarMovimientos(m: EntityManager, deudaId: number): Promise<RedDeudaMovimiento[]> {
  return m.getRepository(RedDeudaMovimiento).find({ where: { deudaId }, order: { id: 'ASC' } });
}
