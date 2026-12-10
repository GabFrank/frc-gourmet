import { RedLote, RedLoteEvento, RedLoteItem } from '../../src/app/database/entities/red/red-lote.entity';
import { aplicarLote, armarLote, pedirAnulacionLote, proponerLote, revisarLote, RevisionItem } from '../services/red/red-lote.service';
import { ipcMain } from 'electron';
import { DataSource } from 'typeorm';
import { Usuario } from '../../src/app/database/entities/personas/usuario.entity';
import { Empresa } from '../../src/app/database/entities/sistema/empresa.entity';
import { Cliente } from '../../src/app/database/entities/personas/cliente.entity';
import { Proveedor } from '../../src/app/database/entities/compras/proveedor.entity';
import {
  RedClaveEntrante, RedEmpresaPar, RedEnvio, RedEnvioEstado,
} from '../../src/app/database/entities/red/red-convenios.entity';
import { ensurePermission } from '../utils/auth.utils';
import { emitirClaveEntrante, encolar, reintentarEnvio, revocarClaveEntrante } from '../services/red/red-convenios.service';
import { guardarClaveSaliente, tieneClaveSaliente, validarUrlApi } from '../services/red/red-convenios.worker';
import {
  aplicarDeuda, confirmarDeuda, listarDeudas, pedirAnulacionDeuda, PropuestaDeuda, proponerDeuda, rechazarDeuda,
  resolverDescuadreDeuda, saldoDeudas,
} from '../services/red/red-deuda.service';
import { RedDeudaEvento } from '../../src/app/database/entities/red/red-deuda.entity';
import { enTransaccionSiPostgres } from '../utils/tx.utils';
import * as comp from '../services/red/red-compensacion.service';
import {
  conciliarMov, listarMovimientos, pedirAnulacionMov, rechazarMov, RedMovPlata, registrarDesembolso, registrarDevolucion, registrarPago,
} from '../services/red/red-movimiento.service';
import {
  aprobarVinculo, listarVinculos, mandarARevisar, marcarAutorizacionDescuento, vincularManual,
} from '../services/red/red-vinculo.service';

/**
 * Red de convenios (#381, G1): pantallas de empresas par, claves y bandeja. Todo con RED_CONVENIOS_ADMIN.
 * Ninguna respuesta devuelve claves guardadas: la clave entrante se muestra una sola vez al emitirla.
 */
export function registerRedConveniosHandlers(dataSource: DataSource, getCurrentUser: () => Usuario | null) {
  const admin = () => ensurePermission(dataSource, getCurrentUser, 'RED_CONVENIOS_ADMIN');
  const pares = () => dataSource.getRepository(RedEmpresaPar);

  ipcMain.handle('red-convenios-estado', async () => {
    await admin();
    const empresa = await dataSource.getRepository(Empresa).findOne({ where: {}, order: { id: 'ASC' } as any });
    const lista = await pares().find({ order: { nombre: 'ASC' } });
    const claves = await dataSource.getRepository(RedClaveEntrante).find({ order: { id: 'DESC' } });
    const conteo = await dataSource.getRepository(RedEnvio).createQueryBuilder('e')
      .select('e.estado', 'estado').addSelect('COUNT(*)', 'cantidad').groupBy('e.estado').getRawMany();
    return {
      habilitada: !!(empresa as any)?.redConveniosHabilitada,
      bandeja: Object.fromEntries(conteo.map((c: any) => [c.estado, Number(c.cantidad)])),
      empresas: await Promise.all(lista.map(async (p) => ({
        ...p,
        tieneClaveSaliente: await tieneClaveSaliente(p.id),
        clavesEntrantes: claves.filter((c) => c.empresaParId === p.id)
          .map((c) => ({ id: c.id, prefijo: c.prefijo, activa: c.activa, createdAt: c.createdAt, revocadaEn: c.revocadaEn })),
      }))),
    };
  });

  ipcMain.handle('red-convenios-habilitar', async (_e, habilitada: boolean) => {
    await admin();
    await dataSource.getRepository(Empresa).createQueryBuilder().update(Empresa)
      .set({ redConveniosHabilitada: !!habilitada } as any).execute();
    return { habilitada: !!habilitada };
  });

  ipcMain.handle('red-convenios-guardar-empresa', async (_e, data: Partial<RedEmpresaPar> & { id?: number }) => {
    await admin();
    const ruc = String(data.ruc ?? '').trim();
    if (!/^\d{3,12}-\d$/.test(ruc)) throw new Error('RUC inválido: tiene que ser número-DV');
    const nombre = String(data.nombre ?? '').trim().toUpperCase();
    if (!nombre) throw new Error('Falta el nombre de la empresa');
    const urlApi = validarUrlApi(String(data.urlApi ?? ''));
    const diaCorte = data.diaCorte == null || (data.diaCorte as any) === '' ? null : Number(data.diaCorte);
    if (diaCorte !== null && !(Number.isInteger(diaCorte) && diaCorte >= 1 && diaCorte <= 31)) throw new Error('Día de corte inválido');
    const inicioRed = data.inicioRed ? String(data.inicioRed) : null;
    if (inicioRed && !/^\d{4}-\d{2}-\d{2}$/.test(inicioRed)) throw new Error('Inicio de la red inválido (AAAA-MM-DD)');
    const otra = await pares().findOneBy({ ruc });
    if (otra && otra.id !== data.id) throw new Error(`Ya hay una empresa con el RUC ${ruc}: ${otra.nombre}`);
    // G2a: el cliente y el proveedor de la empresa par tienen que existir (ahí se cargan sus deudas).
    const idOpc = (v: any) => (v === null || v === undefined || v === '' ? null : Number(v));
    const clienteId = idOpc(data.clienteId);
    const proveedorId = idOpc(data.proveedorId);
    if (clienteId !== null && !(await dataSource.getRepository(Cliente).findOneBy({ id: clienteId }))) throw new Error(`No existe el cliente n.º ${clienteId}`);
    if (proveedorId !== null && !(await dataSource.getRepository(Proveedor).findOneBy({ id: proveedorId }))) throw new Error(`No existe el proveedor n.º ${proveedorId}`);
    const fila = data.id ? await pares().findOneByOrFail({ id: data.id }) : pares().create();
    Object.assign(fila, {
      nombre, ruc, urlApi, diaCorte, inicioRed,
      activo: !!data.activo,
      clienteId, proveedorId, convenioId: data.convenioId ?? null,
    });
    return pares().save(fila);
  });

  ipcMain.handle('red-convenios-emitir-clave', async (_e, empresaParId: number) => {
    await admin();
    await pares().findOneByOrFail({ id: empresaParId });
    // Se muestra una sola vez: después solo queda el hash.
    return { clave: await emitirClaveEntrante(dataSource, empresaParId) };
  });

  ipcMain.handle('red-convenios-revocar-clave', async (_e, claveId: number) => {
    await admin();
    await revocarClaveEntrante(dataSource, claveId);
    return { ok: true };
  });

  ipcMain.handle('red-convenios-guardar-clave-saliente', async (_e, empresaParId: number, clave: string) => {
    await admin();
    await pares().findOneByOrFail({ id: empresaParId });
    const c = String(clave ?? '').trim();
    if (!c.startsWith('frc_cv_') || c.length < 20 || c.length > 200) throw new Error('Clave inválida');
    await guardarClaveSaliente(empresaParId, c);
    return { ok: true };
  });

  ipcMain.handle('red-convenios-ping', async (_e, empresaParId: number) => {
    await admin();
    await pares().findOneByOrFail({ id: empresaParId });
    const uuid = await dataSource.transaction((m) => encolar(m, empresaParId, 'PING', {}));
    return { uuid };
  });

  ipcMain.handle('red-convenios-bandeja', async (_e, filtro?: { estado?: RedEnvioEstado; limite?: number }) => {
    await admin();
    const q = dataSource.getRepository(RedEnvio).createQueryBuilder('e').orderBy('e.id', 'DESC')
      .limit(Math.min(Math.max(Number(filtro?.limite) || 100, 1), 500));
    if (filtro?.estado) q.where('e.estado = :estado', { estado: filtro.estado });
    // Sin el payload: puede traer documentos de personas y no hace falta en la lista.
    return (await q.getMany()).map(({ payload: _p, ...resto }) => resto);
  });

  ipcMain.handle('red-convenios-reintentar', async (_e, envioId: number) => {
    await admin();
    return { ok: await reintentarEnvio(dataSource, envioId) };
  });

  // ── G2a: deudas entre empresas (proponer y responder: RED_CONVENIOS_ADMIN; ver: también tesorería) ──
  const verDeudas = async () => {
    const u = getCurrentUser();
    try { await ensurePermission(dataSource, () => u, 'RED_CONVENIOS_TESORERIA'); } catch { await admin(); }
  };
  const usuarioId = () => getCurrentUser()?.id ?? null;
  const enTx = <T>(fn: (m: any) => Promise<T>) => enTransaccionSiPostgres(dataSource, fn);

  ipcMain.handle('red-convenios-deudas', async (_e, filtro?: { empresaParId?: number; estado?: string }) => {
    await verDeudas();
    const lista = await listarDeudas(dataSource, filtro?.empresaParId ?? null, filtro?.estado ?? null);
    const saldos = filtro?.empresaParId ? await saldoDeudas(dataSource, filtro.empresaParId) : [];
    return { deudas: lista, saldos };
  });

  ipcMain.handle('red-convenios-deuda-eventos', async (_e, deudaId: number) => {
    await verDeudas();
    return dataSource.getRepository(RedDeudaEvento).find({ where: { deudaId }, order: { id: 'ASC' } });
  });

  ipcMain.handle('red-convenios-deuda-proponer', async (_e, data: PropuestaDeuda) => {
    await admin();
    return enTx((m) => proponerDeuda(m, data, usuarioId()));
  });

  ipcMain.handle('red-convenios-deuda-confirmar', async (_e, uuid: string) => {
    await admin();
    return enTx((m) => confirmarDeuda(m, uuid, getCurrentUser(), usuarioId()));
  });

  ipcMain.handle('red-convenios-deuda-rechazar', async (_e, uuid: string, motivo: string) => {
    await admin();
    return enTx((m) => rechazarDeuda(m, uuid, String(motivo ?? '').trim() || null, usuarioId()));
  });

  ipcMain.handle('red-convenios-deuda-pedir-anulacion', async (_e, uuid: string, motivo: string) => {
    await admin();
    return enTx((m) => pedirAnulacionDeuda(m, uuid, String(motivo ?? '').trim() || null, usuarioId()));
  });

  ipcMain.handle('red-convenios-deuda-resolver-descuadre', async (_e, uuid: string, motivo: string) => {
    await admin();
    return enTx((m) => resolverDescuadreDeuda(m, uuid, motivo, usuarioId()));
  });

  ipcMain.handle('red-convenios-deuda-aplicar', async (_e, uuid: string) => {
    await admin();
    return enTx((m) => aplicarDeuda(m, uuid, getCurrentUser(), usuarioId()));
  });

  // ── G4: cierre mensual por lote (acreedora: RED_CONVENIOS_ADMIN; revisión de la empleadora: RRHH o ADMIN) ──
  const rrhhLote = async () => {
    const u = getCurrentUser();
    try { await ensurePermission(dataSource, () => u, 'RRHH_LIQUIDACION_GENERAR'); } catch { await admin(); }
  };
  ipcMain.handle('red-convenios-lote-listar', async (_e, filtro?: { empresaParId?: number; rol?: string; estado?: string }) => {
    await rrhhLote();
    const q = dataSource.getRepository(RedLote).createQueryBuilder('l').orderBy('l.id', 'DESC').take(500);
    if (filtro?.empresaParId) q.andWhere('l.empresaParId = :p', { p: filtro.empresaParId });
    if (filtro?.rol) q.andWhere('l.rol = :r', { r: filtro.rol });
    if (filtro?.estado) q.andWhere('l.estado = :e', { e: filtro.estado });
    return q.getMany();
  });
  ipcMain.handle('red-convenios-lote-detalle', async (_e, loteId: number) => {
    await rrhhLote();
    const lote = await dataSource.getRepository(RedLote).findOne({ where: { id: loteId } });
    if (!lote) throw new Error('Lote inexistente');
    const items = await dataSource.getRepository(RedLoteItem).find({ where: { loteId }, order: { id: 'ASC' } });
    const eventos = await dataSource.getRepository(RedLoteEvento).find({ where: { loteId }, order: { id: 'ASC' } });
    return { lote, items, eventos };
  });
  ipcMain.handle('red-convenios-lote-armar', async (_e, empresaParId: number, periodo: string) => {
    await admin();
    return enTx((m) => armarLote(m, empresaParId, periodo, usuarioId()));
  });
  ipcMain.handle('red-convenios-lote-proponer', async (_e, loteId: number) => {
    await admin();
    return enTx((m) => proponerLote(m, loteId, usuarioId()));
  });
  ipcMain.handle('red-convenios-lote-aplicar', async (_e, loteId: number) => {
    await admin();
    return enTx((m) => aplicarLote(m, loteId, usuarioId()));
  });
  ipcMain.handle('red-convenios-lote-anular', async (_e, loteId: number, motivo: string) => {
    await admin();
    return enTx((m) => pedirAnulacionLote(m, loteId, String(motivo ?? '').trim() || null, usuarioId()));
  });
  /** Empleadora: confirmar todo (revision vacía) u observar ítems ({itemUuid, observar}); `descuento` fuerza la marca. */
  ipcMain.handle('red-convenios-lote-revisar', async (_e, loteId: number, revision: RevisionItem[]) => {
    await rrhhLote();
    return enTx((m) => revisarLote(m, loteId, Array.isArray(revision) ? revision : [], usuarioId()));
  });
  ipcMain.handle('red-convenios-lote-confirmar', async (_e, loteId: number, descuentos?: RevisionItem[]) => {
    await rrhhLote();
    const rev = (Array.isArray(descuentos) ? descuentos : []).map((r) => ({ itemUuid: r.itemUuid, descuento: r.descuento ?? null }));
    return enTx((m) => revisarLote(m, loteId, rev, usuarioId()));
  });
  ipcMain.handle('red-convenios-lote-observar', async (_e, loteId: number, items: { itemUuid: string; motivo: string }[]) => {
    await rrhhLote();
    const rev = (Array.isArray(items) ? items : []).map((r) => ({ itemUuid: r.itemUuid, observar: String(r.motivo ?? '').trim() || 'observado' }));
    if (!rev.length) throw new Error('Indicá qué ítems se observan');
    return enTx((m) => revisarLote(m, loteId, rev, usuarioId()));
  });

  // ── G2b: pagos, desembolsos y devoluciones (RED_CONVENIOS_TESORERIA o ADMIN) ──
  // `plata` se arma campo por campo: ningún flag (p. ej. desdeRedConvenios) llega desde el IPC.
  const plataDe = (p: any): RedMovPlata => ({
    fuente: p?.fuente, cajaMayorId: p?.cajaMayorId ?? null, cuentaBancariaId: p?.cuentaBancariaId ?? null,
    monedaIso: p?.monedaIso ?? null, monto: p?.monto, cotizacion: p?.cotizacion ?? null,
  });
  const motivoDe = (x: unknown) => String(x ?? '').trim() || null;

  ipcMain.handle('red-convenios-movimientos', async (_e, deudaId: number) => {
    await verDeudas();
    return listarMovimientos(dataSource.manager, Number(deudaId));
  });

  ipcMain.handle('red-convenios-mov-pagar', async (_e, deudaUuid: string, movUuid: string | null, plata: RedMovPlata) => {
    await verDeudas();
    return enTx((m) => registrarPago(m, deudaUuid, movUuid ?? null, plataDe(plata), usuarioId()));
  });

  ipcMain.handle('red-convenios-mov-desembolsar', async (_e, deudaUuid: string, movUuid: string | null, plata: RedMovPlata) => {
    await verDeudas();
    return enTx((m) => registrarDesembolso(m, deudaUuid, movUuid ?? null, plataDe(plata), usuarioId()));
  });

  ipcMain.handle('red-convenios-mov-devolver', async (_e, movOriginalUuid: string, movUuid: string | null, plata: RedMovPlata, motivo?: string) => {
    await verDeudas();
    return enTx((m) => registrarDevolucion(m, movOriginalUuid, movUuid ?? null, plataDe(plata), motivoDe(motivo), usuarioId()));
  });

  ipcMain.handle('red-convenios-mov-conciliar', async (_e, movUuid: string, plata: RedMovPlata, motivoDiferencia?: string | null) => {
    await verDeudas();
    return enTx((m) => conciliarMov(m, movUuid, plataDe(plata), motivoDe(motivoDiferencia), usuarioId()));
  });

  ipcMain.handle('red-convenios-mov-diferencia', async (_e, movUuid: string, motivo: string) => {
    await verDeudas();
    return enTx((m) => rechazarMov(m, movUuid, motivoDe(motivo), usuarioId()));
  });

  ipcMain.handle('red-convenios-mov-pedir-anulacion', async (_e, movUuid: string, motivo: string) => {
    await verDeudas();
    return enTx((m) => pedirAnulacionMov(m, movUuid, motivoDe(motivo), usuarioId()));
  });

  // ── G2c: compensación de saldos cruzados (solo RED_CONVENIOS_ADMIN) ──
  ipcMain.handle('red-convenios-comp-listar', async () => { await admin(); return comp.listar(dataSource.manager); });
  ipcMain.handle('red-convenios-comp-proponer', async (_e, items: comp.RedCompItemPedido[], horasRespuesta?: number) => {
    await admin();
    return enTx((m) => comp.proponer(m, items, Number(horasRespuesta) > 0 ? Number(horasRespuesta) : 72, usuarioId()));
  });
  ipcMain.handle('red-convenios-comp-confirmar', async (_e, uuid: string) => { await admin(); return enTx((m) => comp.confirmar(m, uuid, usuarioId())); });
  ipcMain.handle('red-convenios-comp-rechazar', async (_e, uuid: string, motivo: string) => { await admin(); return enTx((m) => comp.rechazar(m, uuid, motivoDe(motivo), usuarioId())); });
  ipcMain.handle('red-convenios-comp-retirar', async (_e, uuid: string) => { await admin(); return enTx((m) => comp.retirar(m, uuid, usuarioId())); });
  ipcMain.handle('red-convenios-comp-pedir-anulacion', async (_e, uuid: string, motivo: string) => { await admin(); return enTx((m) => comp.pedirAnulacion(m, uuid, motivoDe(motivo), usuarioId())); });
  ipcMain.handle('red-convenios-comp-aceptar-anulacion', async (_e, uuid: string) => { await admin(); return enTx((m) => comp.aceptarAnulacion(m, uuid, usuarioId())); });
  ipcMain.handle('red-convenios-comp-rechazar-anulacion', async (_e, uuid: string, motivo: string) => { await admin(); return enTx((m) => comp.rechazarAnulacion(m, uuid, motivoDe(motivo), usuarioId())); });
  // ── G3: vínculos de funcionarios de empresas par (#381) ──
  ipcMain.handle('red-convenios-vinculo-listar', async (_e, filtro?: { empresaParId?: number; estado?: string }) => {
    await admin();
    return listarVinculos(dataSource, filtro?.empresaParId ?? null, filtro?.estado ?? null);
  });
  ipcMain.handle('red-convenios-vinculo-aprobar', async (_e, id: number, limite: number) => {
    await admin();
    return enTx((m) => aprobarVinculo(m, Number(id), Number(limite)));
  });
  ipcMain.handle('red-convenios-vinculo-revisar', async (_e, id: number, motivo: string) => {
    await admin();
    return enTx((m) => mandarARevisar(m, Number(id), motivo));
  });
  ipcMain.handle('red-convenios-vinculo-vincular', async (_e, id: number, clienteId: number) => {
    await admin();
    return enTx((m) => vincularManual(m, Number(id), Number(clienteId)));
  });
  ipcMain.handle('red-convenios-vinculo-autorizacion', async (_e, id: number, autorizado: boolean) => {
    await admin();
    return enTx((m) => marcarAutorizacionDescuento(m, Number(id), !!autorizado));
  });
}
