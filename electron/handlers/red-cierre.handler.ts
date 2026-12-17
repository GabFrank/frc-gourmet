import { ipcMain } from 'electron';
import { DataSource } from 'typeorm';
import { Usuario } from '../../src/app/database/entities/personas/usuario.entity';
import { ensurePermission } from '../utils/auth.utils';
import { enTransaccionSiPostgres } from '../utils/tx.utils';
import { cancelarSaldo, cerrarPeriodo, detalleCierre, listarCierres } from '../services/red/red-cierre.service';
import { anexo } from '../services/red/red-venta-descuentos';

/** Red de convenios G4 v2 (#381): cierres del período (RED_CONVENIOS_ADMIN) y anexo de la liquidación (RRHH). */
export function registerRedCierreHandlers(dataSource: DataSource, getCurrentUser: () => Usuario | null) {
  const admin = () => ensurePermission(dataSource, getCurrentUser, 'RED_CONVENIOS_ADMIN');
  const rrhh = () => ensurePermission(dataSource, getCurrentUser, 'RRHH_LIQUIDACION_GENERAR');
  const enTx = <T>(fn: (m: any) => Promise<T>) => enTransaccionSiPostgres(dataSource, fn);

  ipcMain.handle('red-cierre-listar', async (_e, f?: { empresaParId?: number; rol?: string; periodo?: string }) => {
    await admin();
    return listarCierres(dataSource, f ?? {});
  });
  ipcMain.handle('red-cierre-detalle', async (_e, id: number) => {
    await admin();
    return detalleCierre(dataSource, Number(id));
  });
  ipcMain.handle('red-cierre-cerrar', async (_e, empresaParId: number, periodo: string) => {
    await admin();
    return enTx(async (m) => {
      const r = await cerrarPeriodo(m, Number(empresaParId), String(periodo), true);
      return { estado: r.estado, cierreId: r.cierre?.id ?? null, version: r.cierre?.version ?? null, total: r.cierre?.total ?? null };
    });
  });
  ipcMain.handle('red-cierre-cancelar-saldo', async (_e, empresaParId: number, periodo: string) => {
    await admin();
    return enTx((m) => cancelarSaldo(m, Number(empresaParId), String(periodo), getCurrentUser()?.id ?? null));
  });
  ipcMain.handle('red-venta-anexo-liquidacion', async (_e, liquidacionId: number) => {
    await rrhh();
    return anexo(dataSource.manager, Number(liquidacionId));
  });
}
