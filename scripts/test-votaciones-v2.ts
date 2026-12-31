/**
 * Votaciones v2 (docs/planes/PLAN-votaciones-v2.md): handlers REALES contra SQLite temporal.
 *  - Congelado de participantes (grupo + funcionario suelto) y notificación de apertura.
 *  - Voto rechazado a quien no participa; avance «X de Y».
 *  - Cierre por cierraEn vencido (tick) y tick idempotente (dos ticks no abren dos sesiones).
 *  - Mis resultados: null con < 5 votantes, redondeado a 0,5 con ≥ 5; ranking excluye n < mínimo.
 * Uso: npm run test:votaciones-v2
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import { DataSource } from 'typeorm';
import { invokeHandlerWithContext } from '../electron/utils/handler-registry';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerDisciplinaVotacionHandlers } from '../electron/handlers/disciplina-votacion.handler';
import { registerDisciplinaCatalogosHandlers } from '../electron/handlers/disciplina-catalogos.handler';
import { withRequestUser } from '../electron/utils/auth.utils';
import { tick } from '../electron/services/disciplina-scheduler';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}
async function rechaza(p: Promise<any>, codigo: string, name: string) {
  try { await p; ok(false, name, 'no lanzó'); } catch (e: any) { ok(e?.code === codigo, name, { code: e?.code, msg: e?.message }); }
}
const call = (canal: string, ...args: any[]) => invokeHandlerWithContext(canal, undefined, ...args);

async function main() {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, 'test-votaciones-v2.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const ds = new DataSource({ ...(getDataSourceOptions(tmpDir) as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  await ds.runMigrations({ transaction: 'each' });
  console.log('[votaciones-v2] Migraciones OK.');

  const E = (p: string) => require(`../src/app/database/entities/${p}`);
  const { Usuario } = E('personas/usuario.entity');
  const { Permission } = E('personas/permission.entity');
  const { Role } = E('personas/role.entity');
  const { RolePermission } = E('personas/role-permission.entity');
  const { UsuarioRole } = E('personas/usuario-role.entity');
  const { Persona } = E('personas/persona.entity');
  const { Cargo } = E('rrhh/cargo.entity');
  const { Funcionario } = E('rrhh/funcionario.entity');
  const { Moneda } = E('financiero/moneda.entity');
  const { DrGrupo } = E('rrhh/disciplina/dr-grupo.entity');
  const { DrGrupoMiembro } = E('rrhh/disciplina/dr-grupo-miembro.entity');
  const { DrEncuesta } = E('rrhh/disciplina/dr-encuesta.entity');
  const { DrEncuestaPregunta } = E('rrhh/disciplina/dr-encuesta-pregunta.entity');
  const { DrPeriodo } = E('rrhh/disciplina/dr-periodo.entity');
  const { DrPeriodoParticipante } = E('rrhh/disciplina/dr-periodo-participante.entity');
  const { NotificacionRrhh } = E('rrhh/notificacion-rrhh.entity');

  const save = <T>(cls: any, data: any): Promise<T> => ds.getRepository(cls).save(ds.getRepository(cls).create(data));
  const permisos = async (u: any, rol: string, codigos: string[]) => {
    const role: any = await save(Role, { descripcion: rol, activo: true });
    await save(UsuarioRole, { usuario: u, role });
    for (const codigo of codigos) {
      let perm: any = await ds.getRepository(Permission).findOne({ where: { codigo } });
      if (!perm) perm = await save(Permission, { codigo, descripcion: codigo, activo: true });
      await save(RolePermission, { role, permission: perm });
    }
  };
  const admin: any = await save(Usuario, { nickname: 'ADMIN', password: 'x', activo: true });
  await permisos(admin, 'ADMIN_DR', ['RRHH_DR_CONFIGURAR', 'RRHH_DR_APROBAR', 'RRHH_DR_RESULTADOS_VER', 'RRHH_DR_VOTAR']);
  let actual: any = admin;
  const como = async <T>(u: any, fn: () => Promise<T>) => { const prev = actual; actual = u; try { return await withRequestUser(u, fn) as T; } finally { actual = prev; } };
  registerDisciplinaVotacionHandlers(ds, () => actual);
  registerDisciplinaCatalogosHandlers(ds, () => actual);

  const pyg: any = await save(Moneda, { denominacion: 'GUARANI', simbolo: 'Gs', principal: true, activo: true });
  const cargo: any = await save(Cargo, { nombre: 'COCINERO', activo: true });
  const mk = async (nombre: string) => {
    const u: any = await save(Usuario, { nickname: nombre, password: 'x', activo: true });
    await permisos(u, `COLAB_${nombre}`, ['RRHH_DR_VOTAR']);
    const persona: any = await save(Persona, { nombre, apellido: 'T', activo: true });
    const f: any = await save(Funcionario, { persona, cargo, fechaIngreso: '2024-01-01', salarioBase: 1, monedaSalario: pyg, activo: true, ipsActivo: false, esJornalero: false, usuario: u });
    return { u, f };
  };
  const grupo: any = await save(DrGrupo, { nombre: 'COCINA', activo: true });
  const g: any[] = [];
  for (const n of ['V1', 'V2', 'V3', 'V4', 'V5', 'V6', 'V7']) g.push(await mk(n));
  for (const [i, v] of g.entries()) await save(DrGrupoMiembro, { grupo, funcionario: v.f, rol: 'MIEMBRO', pesoVoto: i === 0 ? 2 : 1, activo: true });
  const X = await mk('SUELTO');
  const O = await mk('AJENO');

  console.log('\n[1] Encuesta y participantes');
  await rechaza(call('dr-save-encuestas', { titulo: 'X', anonima: false }), 'NO_SOPORTADO', 'encuesta nominal rechazada');
  await rechaza(call('dr-save-encuestas', { titulo: 'X', minVotantesVistaPersonal: 3 }), 'VALIDACION', 'mínimo de vista personal < 5 rechazado');
  const enc: any = await call('dr-save-encuestas', { titulo: 'Compañerismo', visibilidadResultado: 'PUBLICO_TOP', topN: 3, periodicidad: 'MANUAL' });
  const q: any = await save(DrEncuestaPregunta, { encuesta: { id: enc.id }, texto: 'AYUDA', tipo: 'ESCALA', escalaMin: 1, escalaMax: 5, obligatoria: false, orden: 1, activo: true });
  await call('dr-set-participantes-encuesta', enc.id, [{ grupoId: grupo.id, rol: 'AMBOS' }, { funcionarioId: X.f.id, rol: 'EVALUADOR' }]);
  const parts = await call('dr-get-participantes-encuesta', enc.id);
  ok(parts.length === 2 && parts.some((p: any) => p.grupoNombre === 'COCINA') && parts.some((p: any) => p.funcionarioId === X.f.id && p.rol === 'EVALUADOR'), 'participantes guardados', parts);

  const cierraEn = new Date(Date.now() + 3600_000).toISOString();
  const per: any = await call('dr-abrir-periodo', { encuestaId: enc.id, desde: '2026-12-01', hasta: '2026-12-01', cierraEn });
  const cong: any[] = await ds.getRepository(DrPeriodoParticipante).find({ where: { periodo: { id: per.id } }, relations: ['funcionario'] });
  const cx = cong.find((c) => c.funcionario.id === X.f.id);
  const c1 = cong.find((c) => c.funcionario.id === g[0].f.id);
  ok(cong.length === 8 && cx?.evaluador && !cx?.evaluado && c1?.evaluado && Number(c1?.pesoVoto) === 2, 'congela 7 del grupo + suelto (evaluador, peso del miembro)', cong.length);
  ok(!!JSON.parse((await ds.getRepository(DrPeriodo).findOne({ where: { id: per.id } })).configSnapshot).preguntas?.length, 'guarda configSnapshot');
  ok(await ds.getRepository(NotificacionRrhh).count() === 8, 'notifica a los 8 evaluadores');
  // Un cambio posterior en el grupo no altera la sesión.
  await ds.getRepository(DrGrupoMiembro).update({ funcionario: { id: g[6].f.id } }, { activo: false });

  console.log('\n[2] Votos y avance');
  await rechaza(como(O.u, () => call('dr-votar', per.id, [])), 'NO_MIEMBRO', 'no participante no puede votar');
  const evaluados = g.map((v) => v.f);
  // Votan X, V1..V5. V4 y V5 dejan en blanco a V6 → V6 queda con 4 respuestas.
  const votantes = [X, g[0], g[1], g[2], g[3], g[4]];
  for (const v of votantes) {
    const resp = evaluados.filter((e) => e.id !== v.f.id).map((e) => ({
      evaluadoId: e.id, preguntaId: q.id,
      valor: e.id === g[5].f.id && (v === g[3] || v === g[4]) ? null : e.id === g[6].f.id ? (v === X ? 5 : 4) : e.id === g[5].f.id ? 5 : 3,
    }));
    await como(v.u, () => call('dr-votar', per.id, resp));
  }
  const av = await call('dr-get-avance-periodo', per.id);
  ok(av.votaron === 6 && av.total === 8 && av.faltan.length === 2, 'avance 6 de 8 con 2 que faltan', av);
  const ses = await como(g[6].u, () => call('dr-get-sesion', per.id));
  ok(ses.puedoVotar === true && ses.evaluados.length === 6 && ses.ranking === null, 'V7 (dado de baja del grupo después) sigue en la sesión', ses);
  await rechaza(como(O.u, () => call('dr-get-sesion', per.id)), 'NO_MIEMBRO', 'ajeno no ve la sesión');

  console.log('\n[3] Scheduler');
  const r1 = await tick(ds, new Date(Date.now() + 2 * 3600_000));
  ok(r1.cerrados.includes(per.id), 'tick cierra sesión con cierraEn vencido', r1);
  const r1b = await tick(ds, new Date(Date.now() + 2 * 3600_000));
  ok(r1b.cerrados.length === 0, 'segundo tick no vuelve a cerrar', r1b);
  const enc2: any = await call('dr-save-encuestas', { titulo: 'Diaria', periodicidad: 'DIARIA', horaApertura: '08:00', horaCierre: '20:00', grupo: grupo.id });
  const ahora = new Date('2027-01-05T15:00:00Z'); // 12:00 en Asunción (UTC-3)
  const t1 = await tick(ds, ahora);
  const t2 = await tick(ds, new Date(ahora.getTime() + 60_000));
  const n2 = await ds.getRepository(DrPeriodo).count({ where: { encuesta: { id: enc2.id } } });
  ok(t1.abiertos.length === 1 && t2.abiertos.length === 0 && n2 === 1, 'dos ticks abren una sola sesión', { t1, t2, n2 });
  const p2: any = await ds.getRepository(DrPeriodo).findOne({ where: { encuesta: { id: enc2.id } } });
  ok(p2.origen === 'AUTO' && new Date(p2.cierraEn).toISOString() === '2027-01-05T23:00:00.000Z', 'origen AUTO y cierre a la hora_cierre local', { o: p2.origen, c: p2.cierraEn });
  const t3 = await tick(ds, new Date('2027-01-05T23:30:00Z'));
  ok(t3.cerrados.includes(p2.id) && t3.abiertos.length === 0, 'cierra a la hora de cierre sin reabrir', t3);

  console.log('\n[4] Resultados');
  await call('dr-publicar-resultados', per.id);
  const res7 = await como(g[6].u, () => call('dr-mis-resultados'));
  ok(res7.length === 1 && res7[0].preguntas[0].miPromedio === 4 && res7[0].preguntas[0].cantidad === 6, 'V7: promedio sin ponderar redondeado (25/6 → 4)', res7);
  const res6 = await como(g[5].u, () => call('dr-mis-resultados'));
  ok(res6[0].preguntas[0].miPromedio === null && res6[0].preguntas[0].suficiente === false && res6[0].preguntas[0].cantidad === 4, 'V6: con 4 votantes no ve su promedio', res6);
  const sesP = await como(g[0].u, () => call('dr-get-sesion', per.id));
  ok(Array.isArray(sesP.ranking) && sesP.ranking.length === 3 && !sesP.ranking.some((r: any) => r.nombre.startsWith('V6')), 'ranking top 3 sin V6 (n < mínimo)', sesP.ranking);
  ok(sesP.ranking[0].nombre.startsWith('V7') && res7[0].posicion === 1 && res6[0].posicion === null, 'V7 primero y ve su posición', { r: sesP.ranking, p: res7[0].posicion });
  const mis = await como(g[0].u, () => call('dr-mis-sesiones'));
  ok(mis.some((s: any) => s.periodoId === per.id && s.estado === 'APROBADO' && s.yaVote), 'mis-sesiones incluye la publicada', mis);

  await ds.destroy();
  console.log(`\n[votaciones-v2] ${passed} ok, ${failed} fallaron`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
