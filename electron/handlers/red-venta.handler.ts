import { ipcMain } from 'electron';
import { DataSource } from 'typeorm';
import { Usuario } from '../../src/app/database/entities/personas/usuario.entity';
import { ensurePermission } from '../utils/auth.utils';
import { enTransaccionSiPostgres } from '../utils/tx.utils';
import * as rv from '../services/red/red-venta.service';
import { misCreditosRed } from '../services/red/red-mis-creditos';
import { funcionarioDeSesion } from '../utils/funcionario-sesion.utils';

/** Red de convenios G4 v2 (#381): ventas venta por venta (vendedora y empleadora). */
export function registerRedVentaHandlers(dataSource: DataSource, getCurrentUser: () => Usuario | null) {
  const admin = () => ensurePermission(dataSource, getCurrentUser, 'RED_CONVENIOS_ADMIN');
  /** Empleadora: RRHH (liquidación) o admin de la red. */
  const rrhh = async () => {
    try { await ensurePermission(dataSource, getCurrentUser, 'RRHH_LIQUIDACION_GENERAR'); } catch { await admin(); }
  };
  /** Lectura: cualquiera de los dos. */
  const lectura = rrhh;
  const tx = <T>(fn: (m: any) => Promise<T>) => enTransaccionSiPostgres(dataSource, fn);

  ipcMain.handle('red-venta-listar', async (_e, f: rv.FiltroVentas = {}) => { await lectura(); return rv.listarVentas(dataSource, f || {}); });
  ipcMain.handle('red-venta-detalle', async (_e, uuid: string, rol?: string) => { await lectura(); return rv.detalleVenta(dataSource, uuid, rol); });

  // vendedora
  ipcMain.handle('red-venta-anular', async (_e, uuid: string, motivo: string) => { await admin(); return tx((m) => rv.anularVentaRed(m, uuid, motivo)); });
  ipcMain.handle('red-venta-corregir', async (_e, uuid: string, montoNuevo: number, motivo: string) => {
    await admin(); return tx((m) => rv.corregirVentaRed(m, uuid, montoNuevo, motivo));
  });
  ipcMain.handle('red-venta-rechazar-reclamo', async (_e, uuid: string, evidencia: string) => {
    await admin(); return tx((m) => rv.rechazarReclamo(m, uuid, evidencia));
  });
  ipcMain.handle('red-venta-sincronizar', async (_e, parId: number, desde?: string | null) => {
    await admin(); return tx((m) => rv.sincronizarVentasIniciales(m, Number(parId), desde ?? null));
  });

  // empleadora
  ipcMain.handle('red-venta-reclamar', async (_e, uuid: string, motivo: string, nota?: string) => {
    await rrhh(); return tx((m) => rv.reclamar(m, uuid, motivo, nota ?? null));
  });
  ipcMain.handle('red-venta-retirar-reclamo', async (_e, uuid: string) => { await rrhh(); return tx((m) => rv.retirarReclamo(m, uuid)); });
  ipcMain.handle('red-venta-no-descontar', async (_e, uuid: string, motivo: string) => { await rrhh(); return tx((m) => rv.noDescontar(m, uuid, motivo)); });
  ipcMain.handle('red-venta-vincular', async (_e, uuid: string, funcionarioId: number) => {
    await rrhh(); return tx((m) => rv.vincular(m, uuid, Number(funcionarioId)));
  });
  ipcMain.handle('red-venta-asignar-limite', async (_e, parId: number, funcionarioId: number, limite: number) => {
    await rrhh(); return tx((m) => rv.asignarLimite(m, Number(parId), Number(funcionarioId), Number(limite)));
  });
  /** PWA «Mis créditos» (#425): solo el funcionario de la sesión, nunca un id del cliente. */
  ipcMain.handle('red-mis-creditos', async () => {
    const user = await ensurePermission(dataSource, getCurrentUser, 'RRHH_DR_MIS_DATOS');
    const func = await funcionarioDeSesion(dataSource, user);
    return misCreditosRed(dataSource, func.id);
  });
}
