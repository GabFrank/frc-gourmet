import { DataSource, EntityManager, In } from 'typeorm';
import { RedEmpresaPar } from '../../../src/app/database/entities/red/red-convenios.entity';
import { RedLimite, RedVenta, RedVentaEstado } from '../../../src/app/database/entities/red/red-venta.entity';

/**
 * PWA «Mis créditos» (#425): el crédito del funcionario de la sesión en cada empresa de la red, visto desde
 * Gourmet como EMPLEADORA. Límite = el que fija Don Franco (red_limites); usado = lo pendiente de las compras
 * que mandó la vendedora (red_ventas). Es referencial: el límite real lo controla la caja de cada empresa.
 */
export const ESTADOS_ABIERTOS: RedVentaEstado[] = ['VIGENTE', 'PENDIENTE_VINCULO', 'EN_RECLAMO'];
export const TOPE_COMPRAS = 100;

export interface CompraRed { uuid: string; comprobante: string | null; fecha: string; periodo: string; estado: RedVentaEstado; monto: number; pendiente: number }
export interface CreditoRed { empresaParId: number; empresa: string; limite: number; usado: number; disponible: number; cantidadCompras: number; compras: CompraRed[] }

const pendienteDe = (v: { monto: number; montoDescontado: number }) => Math.max(0, Number(v.monto) - Number(v.montoDescontado || 0));

export async function misCreditosRed(db: DataSource | EntityManager, funcionarioId: number): Promise<CreditoRed[]> {
  const fid = Number(funcionarioId);
  if (!(fid > 0)) return [];
  const pares = await db.getRepository(RedEmpresaPar).find({ where: { activo: true }, order: { nombre: 'ASC' } });
  if (!pares.length) return [];
  const ids = pares.map((p) => p.id);
  const limites = await db.getRepository(RedLimite).find({ where: { idRemotoFuncionario: String(fid), rol: 'EMPLEADORA', empresaParId: In(ids) } });
  // Todas las abiertas (sin tope): el usado no puede salir de la lista recortada.
  const ventas = await db.getRepository(RedVenta).find({
    where: { funcionarioId: fid, rol: 'EMPLEADORA', estado: In(ESTADOS_ABIERTOS), empresaParId: In(ids) },
    order: { fecha: 'DESC', id: 'DESC' },
  });
  const out: CreditoRed[] = [];
  for (const par of pares) {
    const limite = Number(limites.find((l) => l.empresaParId === par.id)?.limite ?? 0);
    const abiertas = ventas.filter((v) => v.empresaParId === par.id && pendienteDe(v) > 0);
    if (!limites.some((l) => l.empresaParId === par.id) && !abiertas.length) continue;
    const usado = abiertas.reduce((s, v) => s + pendienteDe(v), 0);
    out.push({
      empresaParId: par.id, empresa: par.nombre, limite, usado, disponible: Math.max(0, limite - usado), cantidadCompras: abiertas.length,
      compras: abiertas.slice(0, TOPE_COMPRAS).map((v) => ({
        uuid: v.uuid, comprobante: v.numeroComprobante, fecha: v.fecha, periodo: v.periodo, estado: v.estado, monto: Number(v.monto), pendiente: pendienteDe(v),
      })),
    });
  }
  return out;
}
