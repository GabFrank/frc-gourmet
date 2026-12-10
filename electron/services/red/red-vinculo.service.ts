import { DataSource, EntityManager } from 'typeorm';
import { RedEmpresaPar } from '../../../src/app/database/entities/red/red-convenios.entity';
import { RedVinculo, RedVinculoEstado as E } from '../../../src/app/database/entities/red/red-vinculo.entity';
import { Persona } from '../../../src/app/database/entities/personas/persona.entity';
import { Cliente } from '../../../src/app/database/entities/personas/cliente.entity';
import { Funcionario } from '../../../src/app/database/entities/rrhh/funcionario.entity';
import { encolar, redHabilitada, RedErrorPermanente, registrarManejador } from './red-convenios.service';
import { canonicoONull, esDocumentoRelleno } from './documento-canonico';

/**
 * Red de convenios, G3 (#381): alta/baja automática de funcionarios con convenio. Espejo del contrato de
 * `ConvenioFuncionarioEmisor` / `ConvenioFuncionarioReceptor` de FRC Comercial (F3). Ver docs/convenios/contrato-red.md.
 */
export const FUNC_ALTA = 'FUNC_ALTA';
export const FUNC_BAJA = 'FUNC_BAJA';
/** Altas automáticas (vincular o crear cliente) por par y por día; el resto queda en REVISAR. */
export const TOPE_ALTAS_DIA = 50;

const texto = (p: any, k: string): string | null => {
  const v = p?.[k];
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
};
const hoy = () => new Date().toISOString().slice(0, 10);

/** Personas (con su cliente, si tiene) cuyo documento canónico coincide. */
async function candidatos(m: EntityManager, tipoDoc: string, canonico: string): Promise<{ personaId: number; clienteId: number | null }[]> {
  // El documento de Persona se guarda libre (con puntos, ceros, espacios): se prefiltra por el último carácter
  // y se compara el canónico en memoria.
  const filas: any[] = await m.query(
    `SELECT p.id AS persona_id, p.documento, p."tipoDocumento" AS tipo, c.id AS cliente_id
       FROM personas p LEFT JOIN clientes c ON c.persona_id = p.id
      WHERE p.documento IS NOT NULL AND TRIM(p.documento) LIKE $1`.replace('$1', m.connection.options.type === 'postgres' ? '$1' : '?'),
    [`%${canonico.slice(-1)}`]);
  const r: { personaId: number; clienteId: number | null }[] = [];
  for (const f of filas) {
    const t = (f.tipo || 'CI').toUpperCase();
    const tipoComparable = t === 'CI' || t === 'RUC' ? t : 'OTRO';
    if (tipoComparable !== tipoDoc) continue;
    if (canonicoONull(tipoComparable, f.documento) !== canonico) continue;
    r.push({ personaId: Number(f.persona_id), clienteId: f.cliente_id == null ? null : Number(f.cliente_id) });
  }
  return r;
}

async function ponerEnConvenio(m: EntityManager, clienteId: number, convenioId: number | null | undefined): Promise<void> {
  if (!convenioId) return;
  const ya = await m.query(m.connection.options.type === 'postgres'
    ? 'SELECT 1 FROM cliente_convenios WHERE cliente_id = $1 AND convenio_id = $2'
    : 'SELECT 1 FROM cliente_convenios WHERE cliente_id = ? AND convenio_id = ?', [clienteId, convenioId]);
  if (ya.length === 0) await m.query(m.connection.options.type === 'postgres'
    ? 'INSERT INTO cliente_convenios (cliente_id, convenio_id) VALUES ($1, $2)'
    : 'INSERT INTO cliente_convenios (cliente_id, convenio_id) VALUES (?, ?)', [clienteId, convenioId]);
}

async function altasAutomaticasHoy(m: EntityManager, par: number): Promise<number> {
  const desde = new Date(); desde.setHours(0, 0, 0, 0);
  return m.getRepository(RedVinculo).createQueryBuilder('v')
    .where('v.empresaParId = :par AND v.altaAutomatica = :t AND v.createdAt >= :desde', { par, t: true, desde })
    .getCount();
}

export async function recibirFuncionario(m: EntityManager, par: RedEmpresaPar, tipo: string, p: any): Promise<void> {
  const idRemoto = texto(p, 'idRemoto');
  const version = Number(p?.version ?? 0);
  if (!idRemoto || !(version > 0)) throw new RedErrorPermanente('Funcionario sin id o versión');
  const repo = m.getRepository(RedVinculo);
  const v = await repo.findOne({ where: { empresaParId: par.id, idRemoto } });
  if (v && version <= v.version) return; // versión vieja o duplicado lógico: se descarta, responde OK

  if (tipo === FUNC_BAJA) {
    const fechaEgreso = texto(p, 'fechaEgreso') ?? hoy();
    if (!v) {
      // sin vínculo: se registra la baja para que un alta vieja que llegue después se descarte por versión
      await repo.insert({ empresaParId: par.id, tipoDoc: 'OTRO', documentoCanonico: '?', idRemoto, version, estado: E.BAJA, fechaEgreso });
      return;
    }
    await repo.update(v.id, { estado: E.BAJA, version, fechaEgreso });
    if (v.clienteId) await m.getRepository(Cliente).update(v.clienteId, { credito: false, limite_credito: 0 } as any);
    return;
  }

  // ---- alta ----
  const tipoDoc = (texto(p, 'tipoDoc') ?? 'CI').toUpperCase();
  const canonico = canonicoONull(tipoDoc, texto(p, 'documento'));
  const nombre = texto(p, 'nombre');
  const fechaIngreso = texto(p, 'fechaIngreso');
  let motivo: string | null = null;
  let clienteId: number | null = null;
  let estado = E.VINCULADO;
  let automatica = false;

  if (v && (v.motivoRevision ?? '').startsWith('MANUAL:')) {
    // resuelto a mano: las altas no pisan la decisión manual
    await repo.update(v.id, { version, nombre: nombre ?? v.nombre, estado: v.estado === E.BAJA ? E.VINCULADO : v.estado });
    return;
  }
  if (!canonico || esDocumentoRelleno(canonico)) motivo = 'Documento vacío, inválido o de relleno';
  else if (v && v.clienteId && v.documentoCanonico === canonico) clienteId = v.clienteId; // reingreso sobre el mismo cliente
  else if (v && v.clienteId) motivo = 'La empleadora cambió el documento de un vínculo con cliente';
  else {
    const cands = await candidatos(m, tipoDoc, canonico);
    const clientes = cands.filter((c) => c.clienteId != null);
    if (cands.length > 1 || clientes.length > 1) motivo = 'Hay más de una persona o cliente con ese documento';
    else if ((await altasAutomaticasHoy(m, par.id)) >= TOPE_ALTAS_DIA) motivo = `Tope de ${TOPE_ALTAS_DIA} altas automáticas por día`;
    else if (clientes.length === 1) { clienteId = clientes[0].clienteId; automatica = true; }
    else {
      // sin cliente: se crea con crédito apagado y queda para aprobar (no habilita crédito solo)
      let personaId = cands[0]?.personaId;
      if (!personaId) {
        const per = await m.getRepository(Persona).save(m.getRepository(Persona).create({
          nombre: nombre ?? canonico, documento: canonico, tipoDocumento: tipoDoc === 'OTRO' ? 'PASAPORTE' : tipoDoc,
        } as any) as any) as unknown as Persona;
        personaId = per.id;
      }
      const cli = await m.getRepository(Cliente).save(m.getRepository(Cliente).create({
        persona: { id: personaId }, credito: false, limite_credito: 0, activo: true,
      } as any) as any) as unknown as Cliente;
      clienteId = cli.id;
      estado = E.PENDIENTE_APROBAR;
      automatica = true;
    }
  }
  if (motivo) { estado = E.REVISAR; clienteId = v?.clienteId ?? null; }

  const datos: Partial<RedVinculo> = {
    tipoDoc, documentoCanonico: canonico ?? v?.documentoCanonico ?? '?', nombre, version, clienteId, estado,
    motivoRevision: motivo, fechaIngreso, fechaEgreso: null,
  };
  if (v) await repo.update(v.id, datos);
  else await repo.insert({ ...datos, empresaParId: par.id, idRemoto, altaAutomatica: automatica } as any);
  if (motivo) { console.warn(`[red-convenios] vínculo a revisar par=${par.id} idRemoto=${idRemoto}: ${motivo}`); return; }
  if (clienteId) await ponerEnConvenio(m, clienteId, par.convenioId);
}

export function registrarManejadoresVinculo(): void {
  for (const t of [FUNC_ALTA, FUNC_BAJA]) registrarManejador(t, (m, par, _uuid, payload) => recibirFuncionario(m, par, t, payload));
}

// ---- saliente ----

/** Minimización de datos (igual que Comercial): solo identificación, nombre, versión y fechas. */
export function payloadFuncionario(f: any, tipo: string, version: number): Record<string, unknown> {
  const fecha = (d: any) => (d ? (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10)) : null);
  if (tipo === FUNC_BAJA) return { idRemoto: String(f.id), version, fechaEgreso: fecha(f.fechaEgreso) ?? hoy() };
  const per = f.persona ?? {};
  const t = String(per.tipoDocumento ?? 'CI').toUpperCase();
  const tipoDoc = t === 'CI' || t === 'RUC' ? t : 'OTRO';
  const p: Record<string, unknown> = {
    idRemoto: String(f.id), tipoDoc, documento: per.documento ?? null,
    nombre: [per.nombre, per.apellido].filter(Boolean).join(' ') || null, version, fechaIngreso: fecha(f.fechaIngreso),
  };
  const can = canonicoONull(tipoDoc, per.documento);
  if (can) p['documentoCanonico'] = can;
  return p;
}

/**
 * Encola FUNC_ALTA/FUNC_BAJA a cada empresa par activa, dentro de la transacción del llamador. La versión es
 * monotónica (ms desde epoch), así un alta vieja reintentada nunca pisa una baja posterior.
 */
export async function encolarFuncionario(m: EntityManager, funcionario: any, tipo: typeof FUNC_ALTA | typeof FUNC_BAJA): Promise<number> {
  if (!(await redHabilitada(m))) return 0;
  const pares = await m.getRepository(RedEmpresaPar).find({ where: { activo: true } as any });
  const version = Date.now();
  for (const par of pares) await encolar(m, par.id, tipo, payloadFuncionario(funcionario, tipo, version));
  return pares.length;
}

// ---- lectura (convenioEstadoFuncionarios, lado empleadora) ----

/**
 * Para la empresa par: estado de los funcionarios propios que pregunta (igual que `estadoParaPar` de Comercial).
 * ACTIVO / INACTIVO (con fechaEgreso) / SIN_ADHESION (id inválido o inexistente). Máximo 2000 ids.
 */
export async function estadoFuncionarios(ds: DataSource | EntityManager, _par: RedEmpresaPar, idsRemotos: unknown): Promise<any[]> {
  if (!Array.isArray(idsRemotos)) throw new RedErrorPermanente('idsRemotos inválido');
  if (idsRemotos.length > 2000) throw new Error('Demasiados ids (máximo 2000)');
  const r: any[] = [];
  for (const raw of idsRemotos) {
    const id = String(raw);
    const fid = /^\s*\d+\s*$/.test(id) ? Number(id.trim()) : null;
    const f: any = fid ? await ds.getRepository(Funcionario).findOne({ where: { id: fid } }) : null;
    if (!f) { r.push({ idRemoto: id, estado: 'SIN_ADHESION' }); continue; }
    const act = f.activo !== false && !f.fechaEgreso;
    const eg = f.fechaEgreso ? (f.fechaEgreso instanceof Date ? f.fechaEgreso.toISOString() : String(f.fechaEgreso)).slice(0, 10) : null;
    r.push({ idRemoto: id, estado: act ? 'ACTIVO' : 'INACTIVO', fechaEgreso: act ? null : eg });
  }
  return r;
}

// ---- administración (IPC) ----

export async function listarVinculos(ds: DataSource, empresaParId?: number | null, estado?: string | null): Promise<RedVinculo[]> {
  const where: any = {};
  if (empresaParId) where.empresaParId = empresaParId;
  if (estado) where.estado = estado;
  return ds.getRepository(RedVinculo).find({ where, order: { id: 'DESC' }, take: 1000 });
}

async function vinculo(m: EntityManager, id: number): Promise<RedVinculo> {
  const v = await m.getRepository(RedVinculo).findOne({ where: { id } });
  if (!v) throw new Error('Vínculo no encontrado');
  return v;
}

/** Aprueba un vínculo: habilita crédito con el límite dado. */
export async function aprobarVinculo(m: EntityManager, id: number, limite: number): Promise<RedVinculo> {
  const v = await vinculo(m, id);
  if (v.estado === E.BAJA) throw new Error('El funcionario está de baja');
  if (!v.clienteId) throw new Error('El vínculo no tiene cliente: vinculalo a mano primero');
  if (!(Number(limite) >= 0)) throw new Error('Límite inválido');
  await m.getRepository(Cliente).update(v.clienteId, { credito: Number(limite) > 0, limite_credito: Number(limite) } as any);
  const par = await m.getRepository(RedEmpresaPar).findOne({ where: { id: v.empresaParId } });
  await ponerEnConvenio(m, v.clienteId, par?.convenioId);
  await m.getRepository(RedVinculo).update(id, { estado: E.VINCULADO, motivoRevision: null });
  return vinculo(m, id);
}

export async function mandarARevisar(m: EntityManager, id: number, motivo: string): Promise<RedVinculo> {
  await vinculo(m, id);
  await m.getRepository(RedVinculo).update(id, { estado: E.REVISAR, motivoRevision: String(motivo || 'Revisión manual').slice(0, 300) });
  return vinculo(m, id);
}

/** Vincula a mano a un cliente; las altas posteriores no pisan esta decisión (prefijo MANUAL:, como Comercial). */
export async function vincularManual(m: EntityManager, id: number, clienteId: number): Promise<RedVinculo> {
  const v = await vinculo(m, id);
  if (!(await m.getRepository(Cliente).findOne({ where: { id: clienteId } }))) throw new Error('Cliente no encontrado');
  const par = await m.getRepository(RedEmpresaPar).findOne({ where: { id: v.empresaParId } });
  await ponerEnConvenio(m, clienteId, par?.convenioId);
  await m.getRepository(RedVinculo).update(id, {
    clienteId, estado: v.estado === E.BAJA ? E.BAJA : E.PENDIENTE_APROBAR, motivoRevision: `MANUAL: cliente ${clienteId}`,
  });
  return vinculo(m, id);
}

export async function marcarAutorizacionDescuento(m: EntityManager, id: number, autorizado: boolean): Promise<RedVinculo> {
  await vinculo(m, id);
  await m.getRepository(RedVinculo).update(id, { autorizacionDescuento: !!autorizado, fechaAutorizacion: autorizado ? new Date().toISOString() : null });
  return vinculo(m, id);
}
