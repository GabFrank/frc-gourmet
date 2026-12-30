/** Contexto común a todos los tickets (empresa y hora de impresión). */
import type { DataSource } from 'typeorm';
import { getEmpresaParaTicket } from '../ticket.utils';
import type { ContextoTicket } from './render-escpos';

export async function contextoBase(
  ds: DataSource,
  vars: Record<string, any> = {},
  listas: Record<string, Record<string, any>[]> = {},
): Promise<ContextoTicket> {
  const e: any = await getEmpresaParaTicket(ds);
  return {
    vars: {
      empresa: {
        nombre: (e?.razonSocial || e?.nombre || '').toUpperCase(),
        ruc: e?.ruc || '', direccion: e?.direccion || '', telefono: e?.telefono || '',
        timbrado: e?.timbradoNumero || '',
      },
      fechaImpresion: new Date(),
      ...vars,
    },
    listas,
  };
}
