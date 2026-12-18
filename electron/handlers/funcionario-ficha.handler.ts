/**
 * Ficha del funcionario (solicitudes en la PWA, fase A). Ver docs/planes/PLAN-solicitudes-funcionario.md.
 *
 * `mi-ficha-*`: el funcionario sale SIEMPRE de la sesión (funcionarioDeSesion), nunca de un id del cliente.
 * Nombre, apellido y CI solo se cargan si están vacíos; si ya tienen valor son de RRHH (SOLO_RRHH).
 * `ficha-*`: RRHH. Salud (grupo sanguíneo y condiciones) solo con RRHH_FICHA_SALUD_VER.
 */
import { ipcMain } from 'electron';
import { DataSource, EntityManager, Not } from 'typeorm';
import { Usuario } from '../../src/app/database/entities/personas/usuario.entity';
import { Persona } from '../../src/app/database/entities/personas/persona.entity';
import { Funcionario } from '../../src/app/database/entities/rrhh/funcionario.entity';
import { FuncionarioFicha } from '../../src/app/database/entities/rrhh/funcionario-ficha.entity';
import { FuncionarioDocumento } from '../../src/app/database/entities/rrhh/funcionario-documento.entity';
import { FuncionarioDocumentoTipo } from '../../src/app/database/entities/rrhh/funcionario-documento-tipo.enum';
import { checkPermission, ensurePermission } from '../utils/auth.utils';
import { TipoNotificacionRrhh } from '../../src/app/database/entities/rrhh/notificacion-rrhh-enums';
import { funcionarioDeSesion } from '../utils/funcionario-sesion.utils';
import { saveProfileImage } from '../utils/image-handler.utils';
import { saveFuncionarioDocumento } from '../utils/document-handler.utils';
import {
  coordenadasValidas, fichaFaltantes, FichaCampo, GRUPOS_SANGUINEOS, normalizarCi, telefonoValido,
} from '../../src/app/shared/utils/funcionario-ficha.util';

export const P_FICHA = {
  PROPIA: 'RRHH_SOLICITUD_PROPIA',
  SALUD_VER: 'RRHH_FICHA_SALUD_VER',
  RRHH_VER: 'RRHH_FUNCIONARIO_VER',
  RRHH_EDITAR: 'RRHH_FUNCIONARIO_EDITAR',
} as const;

const MAX_FOTO_BYTES = 3 * 1024 * 1024;

function fail(code: string, message: string): never {
  const e: any = new Error(message);
  e.code = code;
  throw e;
}

const txt = (v: unknown, max = 200): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
};

/** Ficha 1:1 (la crea vacía si no existe). */
export async function fichaDe(db: DataSource | EntityManager, funcionarioId: number): Promise<FuncionarioFicha> {
  const repo = db.getRepository(FuncionarioFicha);
  const f = await repo.findOne({ where: { funcionario: { id: funcionarioId } } as any });
  if (f) return f;
  return repo.save(repo.create({ funcionario: { id: funcionarioId } as any, identidadCargadaPorFuncionario: false }));
}

/** Vista de la ficha. `conSalud=false` omite grupo sanguíneo y condiciones. */
export function vistaFicha(func: Funcionario, ficha: FuncionarioFicha, conSalud: boolean) {
  const p: Persona = (func as any).persona ?? ({} as Persona);
  const datos = {
    imageUrl: p.imageUrl ?? null,
    nombre: p.nombre ?? null,
    apellido: (p as any).apellido ?? null,
    documento: p.documento ?? null,
    telefono: p.telefono ?? null,
    lat: ficha.direccionLat ?? null,
    lng: ficha.direccionLng ?? null,
    emergenciaNombre: ficha.contactoEmergenciaNombre ?? null,
    emergenciaTelefono: ficha.contactoEmergenciaTelefono ?? null,
  };
  return {
    funcionarioId: func.id,
    esJornalero: !!(func as any).esJornalero,
    ...datos,
    lat: datos.lat === null ? null : Number(datos.lat),
    lng: datos.lng === null ? null : Number(datos.lng),
    direccion: p.direccion ?? null,
    direccionReferencia: ficha.direccionReferencia ?? null,
    direccionOrigen: ficha.direccionOrigen ?? null,
    emergenciaParentesco: ficha.contactoEmergenciaParentesco ?? null,
    grupoSanguineo: conSalud ? ficha.grupoSanguineo ?? null : undefined,
    condicionesSalud: conSalud ? ficha.condicionesSalud ?? null : undefined,
    identidadEditable: { nombre: !datos.nombre, apellido: !datos.apellido, documento: !datos.documento },
    identidadSinVerificar: !!ficha.identidadCargadaPorFuncionario && !ficha.fichaVerificadaEn,
    verificadaEn: ficha.fichaVerificadaEn ?? null,
    faltantes: fichaFaltantes(datos) as FichaCampo[],
  };
}

/** Faltantes de la ficha de un funcionario (lo usa sol-crear). */
export async function faltantesDeFuncionario(db: DataSource | EntityManager, funcionarioId: number): Promise<FichaCampo[]> {
  const func = await db.getRepository(Funcionario).findOne({ where: { id: funcionarioId } as any, relations: ['persona'] });
  if (!func) fail('NO_ENCONTRADO', 'FUNCIONARIO NO ENCONTRADO');
  return vistaFicha(func, await fichaDe(db, funcionarioId), false).faltantes;
}

export interface FichaCambios {
  nombre?: string; apellido?: string; documento?: string; telefono?: string;
  direccion?: string; lat?: number | string | null; lng?: number | string | null;
  direccionReferencia?: string; direccionOrigen?: string;
  emergenciaNombre?: string; emergenciaTelefono?: string; emergenciaParentesco?: string;
  grupoSanguineo?: string | null; condicionesSalud?: string | null;
}

/**
 * Aplica cambios de la ficha (en una transacción). `porFuncionario=true`: nombre/apellido/CI solo si están vacíos
 * (si no, SOLO_RRHH) y quedan «sin verificar»; RRHH puede cambiarlos siempre.
 */
export async function aplicarCambiosFicha(m: EntityManager, func: Funcionario, d: FichaCambios, porFuncionario: boolean, usuarioId: number | null) {
  const persona = await m.getRepository(Persona).findOne({ where: { id: (func as any).persona.id } as any });
  if (!persona) fail('NO_ENCONTRADO', 'PERSONA NO ENCONTRADA');
  const ficha = await fichaDe(m, func.id);
  const pCambios: Partial<Persona> = {};

  const identidad: [keyof FichaCambios, 'nombre' | 'apellido' | 'documento'][] = [['nombre', 'nombre'], ['apellido', 'apellido'], ['documento', 'documento']];
  for (const [k, col] of identidad) {
    if (d[k] === undefined) continue;
    let nuevo = txt(d[k], 120);
    if (col === 'documento' && nuevo !== null) {
      nuevo = normalizarCi(nuevo);
      if (!nuevo) fail('CI_INVALIDA', 'LA CÉDULA DEBE TENER SOLO NÚMEROS (5 A 9 DÍGITOS)');
    } else if (nuevo) nuevo = nuevo.toUpperCase();
    const actual = (persona as any)[col];
    if ((actual ?? '') === (nuevo ?? '')) continue;
    if (porFuncionario && actual && String(actual).trim()) fail('SOLO_RRHH', 'ESTE DATO LO CORRIGE RRHH: PEDÍ LA CORRECCIÓN');
    if (!nuevo) { if (porFuncionario) continue; }
    if (col === 'documento' && nuevo) {
      const otra = await m.getRepository(Persona).findOne({ where: { documento: nuevo, id: Not(persona.id) } as any });
      if (otra) fail('CI_DUPLICADA', 'ESA CÉDULA YA ESTÁ CARGADA EN OTRA FICHA: AVISÁ A RRHH');
    }
    (pCambios as any)[col] = nuevo;
    if (porFuncionario) ficha.identidadCargadaPorFuncionario = true;
  }

  if (d.telefono !== undefined) {
    const t = txt(d.telefono, 40);
    if (t && !telefonoValido(t)) fail('TELEFONO_INVALIDO', 'TELÉFONO INVÁLIDO');
    (pCambios as any).telefono = t;
  }
  if (d.direccion !== undefined) (pCambios as any).direccion = txt(d.direccion, 300);
  if (d.lat !== undefined || d.lng !== undefined) {
    if (d.lat === null || d.lng === null || d.lat === '' || d.lng === '') {
      ficha.direccionLat = null; ficha.direccionLng = null;
    } else {
      if (!coordenadasValidas(d.lat, d.lng)) fail('UBICACION_INVALIDA', 'UBICACIÓN INVÁLIDA');
      ficha.direccionLat = Number(Number(d.lat).toFixed(7));
      ficha.direccionLng = Number(Number(d.lng).toFixed(7));
    }
  }
  if (d.direccionReferencia !== undefined) ficha.direccionReferencia = txt(d.direccionReferencia, 300);
  if (d.direccionOrigen !== undefined) {
    const o = txt(d.direccionOrigen, 10);
    ficha.direccionOrigen = o && ['GPS', 'MAPA', 'LINK'].includes(o) ? o : null;
  }
  if (d.emergenciaNombre !== undefined) ficha.contactoEmergenciaNombre = txt(d.emergenciaNombre, 120)?.toUpperCase() ?? null;
  if (d.emergenciaTelefono !== undefined) {
    const t = txt(d.emergenciaTelefono, 40);
    if (t && !telefonoValido(t)) fail('TELEFONO_INVALIDO', 'TELÉFONO DE EMERGENCIA INVÁLIDO');
    ficha.contactoEmergenciaTelefono = t;
  }
  if (d.emergenciaParentesco !== undefined) ficha.contactoEmergenciaParentesco = txt(d.emergenciaParentesco, 40);
  if (d.grupoSanguineo !== undefined) {
    const g = txt(d.grupoSanguineo, 10);
    if (g && !(GRUPOS_SANGUINEOS as readonly string[]).includes(g)) fail('VALIDACION', 'GRUPO SANGUÍNEO INVÁLIDO');
    ficha.grupoSanguineo = g;
  }
  if (d.condicionesSalud !== undefined) ficha.condicionesSalud = txt(d.condicionesSalud, 1000);

  if (Object.keys(pCambios).length) {
    if (usuarioId) (pCambios as any).updatedBy = { id: usuarioId };
    await m.getRepository(Persona).update({ id: persona.id } as any, pCambios as any);
  }
  if (usuarioId) ficha.updatedBy = { id: usuarioId };
  await m.getRepository(FuncionarioFicha).save(ficha);
}

function validarFoto(base64: unknown): string {
  const s = String(base64 ?? '');
  const m = s.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) fail('FOTO_INVALIDA', 'LA FOTO DEBE SER JPG, PNG O WEBP');
  if (Math.floor((m[2].length * 3) / 4) > MAX_FOTO_BYTES) fail('FOTO_GRANDE', 'LA FOTO ES MUY GRANDE');
  return s;
}

export function registerFuncionarioFichaHandlers(dataSource: DataSource, getCurrentUser: () => Usuario | null) {
  const sesion = async () => {
    const user = await ensurePermission(dataSource, getCurrentUser, P_FICHA.PROPIA);
    const func = await funcionarioDeSesion(dataSource, user);
    return { user, func };
  };
  const recargar = async (id: number) =>
    (await dataSource.getRepository(Funcionario).findOne({ where: { id } as any, relations: ['persona'] }))!;

  /** Mi ficha (con mi salud: es mía). */
  ipcMain.handle('mi-ficha-get', async () => {
    const { func } = await sesion();
    return vistaFicha(await recargar(func.id), await fichaDe(dataSource, func.id), true);
  });

  ipcMain.handle('mi-ficha-guardar', async (_e, d: FichaCambios) => {
    const { user, func } = await sesion();
    await dataSource.transaction((m) => aplicarCambiosFicha(m, func, d ?? {}, true, user.id));
    return vistaFicha(await recargar(func.id), await fichaDe(dataSource, func.id), true);
  });

  /** Foto de perfil (cámara del celular, ya comprimida). Va a Persona.imageUrl. */
  ipcMain.handle('mi-ficha-foto', async (_e, base64: string) => {
    const { user, func } = await sesion();
    const data = validarFoto(base64);
    const { imageUrl: url } = saveProfileImage(data, `func-${func.id}-${Date.now()}.jpg`);
    await dataSource.getRepository(Persona).update({ id: (func as any).persona.id } as any, { imageUrl: url, updatedBy: { id: user.id } } as any);
    return vistaFicha(await recargar(func.id), await fichaDe(dataSource, func.id), true);
  });

  /** Foto de la cédula (opcional): documento CEDULA del funcionario. */
  ipcMain.handle('mi-ficha-cedula', async (_e, base64: string) => {
    const { user, func } = await sesion();
    const data = validarFoto(base64);
    const meta = saveFuncionarioDocumento(func.id, data, 'cedula.jpg');
    const repo = dataSource.getRepository(FuncionarioDocumento);
    await repo.save(repo.create({
      funcionario: { id: func.id } as any, tipo: FuncionarioDocumentoTipo.CEDULA, nombreArchivo: 'CEDULA (CARGADA POR EL FUNCIONARIO)',
      rutaRelativa: meta.rutaRelativa, mimeType: meta.mimeType, tamanoBytes: meta.tamanoBytes, fechaSubida: new Date(),
      createdBy: { id: user.id },
    } as any));
    return { ok: true };
  });

  /** El funcionario pide a RRHH que corrija su nombre o CI (aviso a quienes gestionan solicitudes). */
  ipcMain.handle('mi-ficha-pedir-correccion', async (_e, texto: string) => {
    const { user, func } = await sesion();
    const t = String(texto ?? '').trim();
    if (!t) fail('VALIDACION', 'CONTÁ QUÉ HAY QUE CORREGIR');
    const { avisar, usuariosConPermiso } = await import('./solicitudes-rrhh.handler');
    const p: any = (await recargar(func.id) as any).persona ?? {};
    const destinos = (await usuariosConPermiso(dataSource, 'RRHH_SOLICITUD_GESTIONAR')).filter((u) => u !== user.id);
    await avisar(dataSource, destinos, TipoNotificacionRrhh.FICHA_CORRECCION, `Corrección de ficha: ${[p.nombre, p.apellido].filter(Boolean).join(' ')}`,
      t.slice(0, 1000), `/rrhh/funcionarios/${func.id}`, `FICHA_CORR|${func.id}|${Date.now()}`, func.id);
    return { ok: true, avisados: destinos.length };
  });

  /** RRHH: ficha de un funcionario. Salud solo con RRHH_FICHA_SALUD_VER. */
  ipcMain.handle('ficha-get', async (_e, funcionarioId: number) => {
    await ensurePermission(dataSource, getCurrentUser, [P_FICHA.RRHH_VER, P_FICHA.RRHH_EDITAR]);
    const func = await recargar(Number(funcionarioId));
    if (!func) fail('NO_ENCONTRADO', 'FUNCIONARIO NO ENCONTRADO');
    const conSalud = (await checkPermission(dataSource, getCurrentUser, P_FICHA.SALUD_VER)).ok;
    return vistaFicha(func, await fichaDe(dataSource, func.id), conSalud);
  });

  ipcMain.handle('ficha-guardar', async (_e, funcionarioId: number, d: FichaCambios) => {
    const user = await ensurePermission(dataSource, getCurrentUser, P_FICHA.RRHH_EDITAR);
    const func = await recargar(Number(funcionarioId));
    if (!func) fail('NO_ENCONTRADO', 'FUNCIONARIO NO ENCONTRADO');
    const conSalud = (await checkPermission(dataSource, getCurrentUser, P_FICHA.SALUD_VER)).ok;
    const cambios = { ...(d ?? {}) };
    if (!conSalud) { delete cambios.grupoSanguineo; delete cambios.condicionesSalud; }
    await dataSource.transaction((m) => aplicarCambiosFicha(m, func, cambios, false, user.id));
    return vistaFicha(await recargar(func.id), await fichaDe(dataSource, func.id), conSalud);
  });

  /** RRHH: marca la ficha como verificada (nombre/CI revisados). */
  ipcMain.handle('ficha-verificar', async (_e, funcionarioId: number) => {
    const user = await ensurePermission(dataSource, getCurrentUser, P_FICHA.RRHH_EDITAR);
    const ficha = await fichaDe(dataSource, Number(funcionarioId));
    await dataSource.getRepository(FuncionarioFicha).update({ id: ficha.id } as any, { fichaVerificadaPor: { id: user.id }, fichaVerificadaEn: new Date() } as any);
    return { ok: true };
  });

}
