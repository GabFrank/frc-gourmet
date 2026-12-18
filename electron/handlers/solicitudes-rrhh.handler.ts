/**
 * Solicitudes del funcionario (PWA y escritorio). Hoy VALE; el registro de tipos admite sumar otros.
 * Ver docs/planes/PLAN-solicitudes-funcionario.md (y sus observaciones de auditoría).
 *
 * Reglas:
 *  - El funcionario sale SIEMPRE de la sesión. Solo mensualeros activos con la ficha completa.
 *  - Interruptor SOLICITUDES_ACTIVAS (configuraciones_rrhh): apagado solo bloquea CREAR; lo abierto se resuelve igual.
 *  - Disponible = salarioBase × VALE_SOLICITUD_PORCENTAJE_MAX % − vales del mes (SOLICITADO/CONFIRMADO, en la moneda
 *    del salario) − solicitudes de vale abiertas.
 *  - Aprobar solo AUTORIZA: crea un Vale SOLICITADO con autorizadoPor; el pago es después (PdV o caja mayor).
 *  - Nadie resuelve su propia solicitud. Cambios de estado con UPDATE condicional (dos clics no generan dos vales).
 */
import { ipcMain } from 'electron';
import { Between, DataSource, EntityManager, In } from 'typeorm';
import { Usuario } from '../../src/app/database/entities/personas/usuario.entity';
import { Funcionario } from '../../src/app/database/entities/rrhh/funcionario.entity';
import { Vale } from '../../src/app/database/entities/rrhh/vale.entity';
import { ValeEstado } from '../../src/app/database/entities/rrhh/vale-estado.enum';
import { ConfiguracionRrhh } from '../../src/app/database/entities/rrhh/configuracion-rrhh.entity';
import { Moneda } from '../../src/app/database/entities/financiero/moneda.entity';
import { SolicitudRrhh } from '../../src/app/database/entities/rrhh/solicitudes/solicitud-rrhh.entity';
import { SolicitudMensaje } from '../../src/app/database/entities/rrhh/solicitudes/solicitud-mensaje.entity';
import { SolicitudEstado, SolicitudTipo, SOLICITUD_ESTADOS_ABIERTOS } from '../../src/app/database/entities/rrhh/solicitudes/solicitud-rrhh.enums';
import { ensurePermission } from '../utils/auth.utils';
import { NotificacionRrhh } from '../../src/app/database/entities/rrhh/notificacion-rrhh.entity';
import { PrioridadNotificacion, TipoNotificacionRrhh } from '../../src/app/database/entities/rrhh/notificacion-rrhh-enums';
import { funcionarioDeSesion, buscarFuncionarioDeUsuario } from '../utils/funcionario-sesion.utils';
import { convertirMontoValeALiquidacion } from '../utils/moneda.utils';
import { faltantesDeFuncionario } from './funcionario-ficha.handler';

export const P_SOL = { PROPIA: 'RRHH_SOLICITUD_PROPIA', GESTIONAR: 'RRHH_SOLICITUD_GESTIONAR' } as const;
export const CFG_SOL = { ACTIVAS: 'SOLICITUDES_ACTIVAS', PORCENTAJE: 'VALE_SOLICITUD_PORCENTAJE_MAX' } as const;
const PORCENTAJE_DEFECTO = 50;

function fail(code: string, message: string, extra?: Record<string, unknown>): never {
  const e: any = new Error(message);
  e.code = code;
  if (extra) Object.assign(e, extra);
  throw e;
}

type Db = DataSource | EntityManager;

async function cfg(db: Db, clave: string): Promise<string | null> {
  const c = await db.getRepository(ConfiguracionRrhh).findOne({ where: { clave } as any });
  return c && (c as any).activo !== false ? ((c as any).valor ?? null) : null;
}

export async function solicitudesActivas(db: Db): Promise<boolean> {
  return String(await cfg(db, CFG_SOL.ACTIVAS)).toLowerCase() === 'true';
}

export async function porcentajeMaxVale(db: Db): Promise<number> {
  const n = Number(await cfg(db, CFG_SOL.PORCENTAJE));
  return Number.isFinite(n) && n > 0 && n <= 100 ? n : PORCENTAJE_DEFECTO;
}

/** Primer y último día del mes calendario (hora local del servidor, Asunción) de `fecha`, como 'YYYY-MM-DD'. */
export function mesDe(fecha: Date): { desde: string; hasta: string } {
  const y = fecha.getFullYear();
  const m = fecha.getMonth();
  const p = (n: number) => String(n).padStart(2, '0');
  const ultimo = new Date(y, m + 1, 0).getDate();
  return { desde: `${y}-${p(m + 1)}-01`, hasta: `${y}-${p(m + 1)}-${p(ultimo)}` };
}

export interface DatosVale { monto: number; monedaId: number; motivoId?: number | null; nota?: string | null }

const leerDatos = (s: SolicitudRrhh): DatosVale => { try { return JSON.parse(s.datos); } catch { return { monto: 0, monedaId: 0 }; } };

/** Disponible para pedir un vale este mes, en la moneda del salario. `excluirSolicitudId`: al aprobar, no contarse a sí misma. */
export async function valeDisponible(db: Db, func: Funcionario, ahora = new Date(), excluirSolicitudId?: number) {
  const f = await db.getRepository(Funcionario).findOne({ where: { id: func.id } as any, relations: ['monedaSalario'] });
  if (!f) fail('NO_ENCONTRADO', 'FUNCIONARIO NO ENCONTRADO');
  const moneda: Moneda = (f as any).monedaSalario;
  const porcentaje = await porcentajeMaxVale(db);
  const tope = +(Number((f as any).salarioBase ?? 0) * porcentaje / 100).toFixed(2);
  const { desde, hasta } = mesDe(ahora);
  const vales = await db.getRepository(Vale).find({
    where: { funcionario: { id: f.id }, estado: In([ValeEstado.SOLICITADO, ValeEstado.CONFIRMADO]), fecha: Between(desde, hasta) } as any,
    relations: ['moneda'],
  });
  let usado = 0;
  for (const v of vales) usado += (await convertirMontoValeALiquidacion(db as any, v as any, moneda)).monto;
  const abiertas = await db.getRepository(SolicitudRrhh).find({
    where: { funcionario: { id: f.id }, tipo: SolicitudTipo.VALE, estado: In([...SOLICITUD_ESTADOS_ABIERTOS]) } as any,
  });
  let pendiente = 0;
  for (const s of abiertas) {
    if (excluirSolicitudId && s.id === excluirSolicitudId) continue;
    const d = leerDatos(s);
    const mon = d.monedaId ? await db.getRepository(Moneda).findOne({ where: { id: d.monedaId } as any }) : moneda;
    pendiente += (await convertirMontoValeALiquidacion(db as any, { id: 0, monto: d.monto, moneda: mon } as any, moneda)).monto;
  }
  const disponible = Math.max(0, +(tope - usado - pendiente).toFixed(2));
  return { moneda: { id: moneda?.id, simbolo: (moneda as any)?.simbolo }, porcentaje, tope, usado, pendiente, disponible };
}

/** Validación al crear o aprobar un vale. */
async function validarVale(db: Db, func: Funcionario, d: DatosVale, excluirSolicitudId?: number) {
  if (!(func as any).activo) fail('INACTIVO', 'TU FICHA DE FUNCIONARIO NO ESTÁ ACTIVA');
  if ((func as any).esJornalero) fail('SOLO_MENSUALEROS', 'LOS VALES POR LA APP SON SOLO PARA MENSUALEROS');
  const monto = Number(d?.monto);
  if (!Number.isFinite(monto) || monto <= 0) fail('VALIDACION', 'EL MONTO TIENE QUE SER MAYOR A CERO');
  const disp = await valeDisponible(db, func, new Date(), excluirSolicitudId);
  const mon = d.monedaId ? await db.getRepository(Moneda).findOne({ where: { id: d.monedaId } as any }) : null;
  if (d.monedaId && !mon) fail('VALIDACION', 'MONEDA INVÁLIDA');
  const enSalario = (await convertirMontoValeALiquidacion(db as any, { id: 0, monto, moneda: mon } as any, { id: disp.moneda.id } as any)).monto;
  if (enSalario > disp.disponible) fail('SUPERA_DISPONIBLE', `SUPERA TU DISPONIBLE DEL MES (${disp.disponible})`, { disponible: disp.disponible });
  return disp;
}

async function sesionFuncionario(ds: DataSource, getCurrentUser: () => Usuario | null) {
  const user = await ensurePermission(ds, getCurrentUser, P_SOL.PROPIA);
  return { user, func: await funcionarioDeSesion(ds, user) };
}

/** Cambia el estado solo si sigue en uno de `desde` (UPDATE condicional). */
async function moverEstado(m: EntityManager, id: number, desde: SolicitudEstado[], cambios: Record<string, unknown>) {
  const r = await m.createQueryBuilder().update(SolicitudRrhh).set(cambios as any)
    .where('id = :id', { id }).andWhere('estado IN (:...desde)', { desde }).execute();
  if (!r.affected) fail('ESTADO_CAMBIO', 'LA SOLICITUD CAMBIÓ MIENTRAS LA MIRABAS: ACTUALIZÁ');
}

/** Usuarios activos con un permiso (por sus roles activos). */
export async function usuariosConPermiso(db: Db, codigo: string): Promise<number[]> {
  const isPg = ((db as any).connection ?? db).options?.type === 'postgres';
  const si = isPg ? 'true' : '1';
  const rows: any[] = await db.query(
    `SELECT DISTINCT u.id AS id FROM usuarios u
       JOIN usuario_roles ur ON ur.usuario_id = u.id
       JOIN roles r ON r.id = ur.role_id AND r.activo = ${si}
       JOIN role_permissions rp ON rp.role_id = r.id
       JOIN permissions p ON p.id = rp.permission_id
      WHERE p.codigo = ${isPg ? '$1' : '?'} AND u.activo = ${si}`,
    [codigo],
  );
  return rows.map((r) => Number(r.id));
}

/** Aviso en la app (campanita). Nunca frena la operación: si falla, se registra y sigue. */
export async function avisar(db: Db, usuarioIds: number[], tipo: TipoNotificacionRrhh, titulo: string, mensaje: string, accionUrl: string, claveBase: string, funcionarioId?: number) {
  const repo = db.getRepository(NotificacionRrhh);
  for (const uid of [...new Set(usuarioIds)]) {
    const claveDedupe = `${claveBase}|U${uid}`;
    try {
      if (await repo.count({ where: { claveDedupe } as any })) continue;
      await repo.insert({
        tipo, prioridad: PrioridadNotificacion.MEDIA, titulo: titulo.slice(0, 300), mensaje, accionUrl, claveDedupe,
        funcionario: funcionarioId ? { id: funcionarioId } : null, usuarioDestino: { id: uid }, fechaGenerada: new Date(),
      } as any);
    } catch (e) {
      console.warn('[solicitudes] no se pudo crear el aviso:', (e as any)?.message);
    }
  }
}

export function registerSolicitudesRrhhHandlers(ds: DataSource, getCurrentUser: () => Usuario | null) {
  const cargar = async (db: Db, id: number) => {
    const s = await db.getRepository(SolicitudRrhh).findOne({ where: { id } as any, relations: ['funcionario', 'funcionario.persona', 'resueltoPor'] });
    if (!s) fail('NO_ENCONTRADO', 'SOLICITUD NO ENCONTRADA');
    return s;
  };
  /** Aviso al funcionario de la solicitud (a su usuario). */
  const avisarFuncionario = async (s: SolicitudRrhh, tipo: TipoNotificacionRrhh, titulo: string, mensaje: string, clave: string) => {
    const f = await ds.getRepository(Funcionario).findOne({ where: { id: s.funcionario.id } as any, relations: ['usuario'] });
    const uid = (f as any)?.usuario?.id;
    if (uid) await avisar(ds, [uid], tipo, titulo, mensaje, '/rrhh/mis-solicitudes', clave, s.funcionario.id);
  };
  const vista = async (s: SolicitudRrhh) => {
    const msgs = await ds.getRepository(SolicitudMensaje).find({ where: { solicitud: { id: s.id } } as any, relations: ['autor'], order: { id: 'ASC' } as any });
    const p: any = (s.funcionario as any)?.persona ?? {};
    return {
      id: s.id, tipo: s.tipo, estado: s.estado, datos: leerDatos(s), respuesta: s.respuesta ?? null,
      funcionarioId: s.funcionario?.id, funcionario: [p.nombre, p.apellido].filter(Boolean).join(' '),
      creadaEn: s.createdAt, resueltaEn: s.resueltoEn ?? null, resueltaPor: (s.resueltoPor as any)?.nickname ?? null, valeId: s.valeId ?? null,
      mensajes: msgs.map((x) => ({ texto: x.texto, autor: (x.autor as any)?.nickname ?? null, en: x.createdAt })),
    };
  };
  /** El que gestiona no puede resolver lo propio (separación de funciones). */
  const gestor = async (s: SolicitudRrhh) => {
    const user = await ensurePermission(ds, getCurrentUser, P_SOL.GESTIONAR);
    const propio = await buscarFuncionarioDeUsuario(ds, user.id);
    if (propio && propio.id === s.funcionario?.id) fail('PROPIA_NO', 'NO PODÉS RESOLVER TU PROPIA SOLICITUD');
    return user;
  };

  ipcMain.handle('sol-vale-disponible', async () => {
    const { func } = await sesionFuncionario(ds, getCurrentUser);
    return valeDisponible(ds, func);
  });

  ipcMain.handle('sol-mis-solicitudes', async () => {
    const { func } = await sesionFuncionario(ds, getCurrentUser);
    const lista = await ds.getRepository(SolicitudRrhh).find({ where: { funcionario: { id: func.id } } as any, relations: ['funcionario', 'funcionario.persona', 'resueltoPor'], order: { id: 'DESC' } as any, take: 50 });
    return Promise.all(lista.map(vista));
  });

  ipcMain.handle('sol-crear', async (_e, data: { tipo: SolicitudTipo; datos: DatosVale }) => {
    const { user, func } = await sesionFuncionario(ds, getCurrentUser);
    if (data?.tipo !== SolicitudTipo.VALE) fail('VALIDACION', 'TIPO DE SOLICITUD INVÁLIDO');
    if (!(await solicitudesActivas(ds))) fail('APAGADO', 'LAS SOLICITUDES POR LA APP TODAVÍA NO ESTÁN HABILITADAS');
    const faltan = await faltantesDeFuncionario(ds, func.id);
    if (faltan.length) fail('FICHA_INCOMPLETA', 'COMPLETÁ TU FICHA ANTES DE PEDIR UN VALE', { faltantes: faltan });
    const abierta = await ds.getRepository(SolicitudRrhh).count({ where: { funcionario: { id: func.id }, tipo: SolicitudTipo.VALE, estado: In([...SOLICITUD_ESTADOS_ABIERTOS]) } as any });
    if (abierta) fail('YA_HAY_UNA', 'YA TENÉS UNA SOLICITUD DE VALE EN CURSO');
    const d: DatosVale = {
      monto: Number(data.datos?.monto), monedaId: Number(data.datos?.monedaId) || 0,
      motivoId: data.datos?.motivoId ? Number(data.datos.motivoId) : null, nota: data.datos?.nota ? String(data.datos.nota).slice(0, 500) : null,
    };
    if (!d.monedaId) {
      const f = await ds.getRepository(Funcionario).findOne({ where: { id: func.id } as any, relations: ['monedaSalario'] });
      d.monedaId = (f as any)?.monedaSalario?.id;
    }
    await validarVale(ds, func, d);
    const repo = ds.getRepository(SolicitudRrhh);
    const s = await repo.save(repo.create({ tipo: SolicitudTipo.VALE, funcionario: { id: func.id } as any, estado: SolicitudEstado.PENDIENTE, datos: JSON.stringify(d), createdBy: { id: user.id } } as any));
    const v = await vista(await cargar(ds, (s as any).id));
    await avisar(ds, (await usuariosConPermiso(ds, P_SOL.GESTIONAR)).filter((u) => u !== user.id), TipoNotificacionRrhh.SOLICITUD_NUEVA,
      `Solicitud de vale de ${v.funcionario}`, `Pide ${d.monto}${d.nota ? `: ${d.nota}` : ''}`, '/rrhh/solicitudes', `SOL_NUEVA|${v.id}`, func.id);
    return v;
  });

  ipcMain.handle('sol-cancelar', async (_e, id: number) => {
    const { func } = await sesionFuncionario(ds, getCurrentUser);
    const s = await cargar(ds, Number(id));
    if (s.funcionario?.id !== func.id) fail('NO_ENCONTRADO', 'SOLICITUD NO ENCONTRADA');
    await ds.transaction((m) => moverEstado(m, s.id, [...SOLICITUD_ESTADOS_ABIERTOS], { estado: SolicitudEstado.CANCELADA, resueltoEn: new Date() }));
    return vista(await cargar(ds, s.id));
  });

  ipcMain.handle('sol-responder-consulta', async (_e, id: number, texto: string) => {
    const { user, func } = await sesionFuncionario(ds, getCurrentUser);
    const s = await cargar(ds, Number(id));
    if (s.funcionario?.id !== func.id) fail('NO_ENCONTRADO', 'SOLICITUD NO ENCONTRADA');
    const t = String(texto ?? '').trim();
    if (!t) fail('VALIDACION', 'ESCRIBÍ TU RESPUESTA');
    await ds.transaction(async (m) => {
      await moverEstado(m, s.id, [SolicitudEstado.CONSULTA], { estado: SolicitudEstado.PENDIENTE });
      await m.getRepository(SolicitudMensaje).insert({ solicitud: { id: s.id }, autor: { id: user.id }, texto: t.slice(0, 1000), createdBy: { id: user.id } } as any);
    });
    return vista(await cargar(ds, s.id));
  });

  ipcMain.handle('sol-bandeja', async (_e, f: { estado?: string; tipo?: string; funcionarioId?: number } = {}) => {
    await ensurePermission(ds, getCurrentUser, P_SOL.GESTIONAR);
    const where: any = {};
    if (f?.estado) where.estado = f.estado; else where.estado = In([...SOLICITUD_ESTADOS_ABIERTOS]);
    if (f?.tipo) where.tipo = f.tipo;
    if (f?.funcionarioId) where.funcionario = { id: Number(f.funcionarioId) };
    const lista = await ds.getRepository(SolicitudRrhh).find({ where, relations: ['funcionario', 'funcionario.persona', 'resueltoPor'], order: { id: 'DESC' } as any, take: 200 });
    return Promise.all(lista.map(vista));
  });

  ipcMain.handle('sol-consultar', async (_e, id: number, texto: string) => {
    const s = await cargar(ds, Number(id));
    const user = await gestor(s);
    const t = String(texto ?? '').trim();
    if (!t) fail('VALIDACION', 'ESCRIBÍ LA CONSULTA');
    await ds.transaction(async (m) => {
      await moverEstado(m, s.id, [SolicitudEstado.PENDIENTE], { estado: SolicitudEstado.CONSULTA });
      await m.getRepository(SolicitudMensaje).insert({ solicitud: { id: s.id }, autor: { id: user.id }, texto: t.slice(0, 1000), createdBy: { id: user.id } } as any);
    });
    await avisarFuncionario(s, TipoNotificacionRrhh.SOLICITUD_CONSULTA, 'Te consultaron sobre tu solicitud de vale', t, `SOL_CONSULTA|${s.id}|${Date.now()}`);
    return vista(await cargar(ds, s.id));
  });

  ipcMain.handle('sol-rechazar', async (_e, id: number, motivo: string) => {
    const s = await cargar(ds, Number(id));
    const user = await gestor(s);
    const t = String(motivo ?? '').trim();
    if (!t) fail('VALIDACION', 'EL MOTIVO DEL RECHAZO ES OBLIGATORIO');
    await ds.transaction((m) => moverEstado(m, s.id, [...SOLICITUD_ESTADOS_ABIERTOS], {
      estado: SolicitudEstado.RECHAZADA, respuesta: t.slice(0, 1000), resueltoPor: { id: user.id }, resueltoEn: new Date(),
    }));
    await avisarFuncionario(s, TipoNotificacionRrhh.SOLICITUD_RESUELTA, 'Tu solicitud de vale fue rechazada', t, `SOL_RESUELTA|${s.id}`);
    return vista(await cargar(ds, s.id));
  });

  /** Aprobar = autorizar: crea el Vale SOLICITADO (sin mover plata). */
  ipcMain.handle('sol-aprobar', async (_e, id: number, comentario?: string) => {
    const s = await cargar(ds, Number(id));
    const user = await gestor(s);
    await ds.transaction(async (m) => {
      const func = await m.getRepository(Funcionario).findOne({ where: { id: s.funcionario.id } as any });
      if (!func) fail('NO_ENCONTRADO', 'FUNCIONARIO NO ENCONTRADO');
      const d = leerDatos(s);
      await validarVale(m, func, d, s.id);
      await moverEstado(m, s.id, [SolicitudEstado.PENDIENTE], {
        estado: SolicitudEstado.APROBADA, respuesta: comentario ? String(comentario).slice(0, 1000) : null,
        resueltoPor: { id: user.id }, resueltoEn: new Date(),
      });
      const hoy = mesDe(new Date()).desde.slice(0, 8) + String(new Date().getDate()).padStart(2, '0');
      const vale = await m.getRepository(Vale).save(m.getRepository(Vale).create({
        funcionario: { id: func.id }, motivo: d.motivoId ? { id: d.motivoId } : null, monto: d.monto, fecha: hoy,
        descripcion: `SOLICITUD #${s.id} DESDE LA APP${d.nota ? ` - ${d.nota}` : ''}`.slice(0, 255),
        moneda: { id: d.monedaId }, estado: ValeEstado.SOLICITADO, esAdelanto: true, autorizadoPor: { id: user.id }, createdBy: { id: user.id },
      } as any));
      await m.getRepository(SolicitudRrhh).update({ id: s.id } as any, { valeId: (vale as any).id } as any);
    });
    await avisarFuncionario(s, TipoNotificacionRrhh.SOLICITUD_RESUELTA, 'Tu vale fue autorizado',
      'Ya está autorizado: retiralo en caja.', `SOL_RESUELTA|${s.id}`);
    return vista(await cargar(ds, s.id));
  });
}
