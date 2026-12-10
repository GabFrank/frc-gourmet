import { ipcMain } from 'electron';
import { DataSource } from 'typeorm';
import { Usuario } from '../../src/app/database/entities/personas/usuario.entity';
import { Empresa } from '../../src/app/database/entities/sistema/empresa.entity';
import {
  RedClaveEntrante, RedEmpresaPar, RedEnvio, RedEnvioEstado,
} from '../../src/app/database/entities/red/red-convenios.entity';
import { ensurePermission } from '../utils/auth.utils';
import { emitirClaveEntrante, encolar, reintentarEnvio, revocarClaveEntrante } from '../services/red/red-convenios.service';
import { guardarClaveSaliente, tieneClaveSaliente, validarUrlApi } from '../services/red/red-convenios.worker';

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
    const fila = data.id ? await pares().findOneByOrFail({ id: data.id }) : pares().create();
    Object.assign(fila, {
      nombre, ruc, urlApi, diaCorte, inicioRed,
      activo: !!data.activo,
      clienteId: data.clienteId ?? null, proveedorId: data.proveedorId ?? null, convenioId: data.convenioId ?? null,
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
}
