/**
 * E2E: Pago de jornal en el PdV (docs/planes/PLAN-pago-jornal-pdv.md).
 *
 *  [1] JORNAL crea gasto + asistencia (PAGO_JORNAL), categoría PERSONAL › JORNALES
 *  [2] varios turnos → un gasto y una asistencia por turno
 *  [3] rechaza no jornalero, inactivo, monto 0, sin turno
 *  [4] monto distinto del jornal exige motivo y lo guarda
 *  [5] anti-duplicado (mismo funcionario/día/turno) y `confirmarDuplicado`
 *  [6] extra: gasto atado al funcionario, sin asistencia
 *  [7] ENTREGADOR exige nombre, no crea asistencia, categoría ENTREGADORES
 *  [8] anular borra la asistencia creada por el pago; NO la de RRHH
 *  [9] caja cerrada → error, sin gasto ni asistencia
 * [10] resumen de cierre: los pagos descuentan del cajón al guaraní
 * [11] reporte: por persona, alerta de habitualidad, entregadores, personal sin vincular
 * [12] get-jornaleros-pdv no trae salario ni IPS
 * [13] (solo --pg) dos pagos simultáneos del mismo turno → pasa uno
 * [14] migración up/down/up idempotente sin tocar gastos existentes
 *
 * Uso: npm run test:pago-jornal   (Postgres: npm run test:pago-jornal-pg)
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import { DataSource } from 'typeorm';
import { invokeHandlerWithContext } from '../electron/utils/handler-registry';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerGastosCajaHandlers } from '../electron/handlers/gastos-caja.handler';
import { computeResumenCaja } from '../electron/utils/resumen-caja.utils';
import { PagoJornalPdv1795800000000 } from '../src/app/database/migrations/1795800000000-PagoJornalPdv';

let fallas = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) console.log(`  ✓ ${name}`);
  else { fallas++; console.log(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}
async function falla(p: Promise<any>, re: RegExp, name: string) {
  try { await p; ok(false, name, 'no lanzó'); } catch (e: any) { ok(re.test(String(e?.message)), name, e?.message); }
}

async function main() {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const PG = process.argv.includes('--pg');
  let cerrarBase: () => Promise<void> = async () => {};
  let ds: DataSource;
  if (!PG) {
    const dbFile = path.join(tmpDir, 'test-pago-jornal.db');
    if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
    ds = new DataSource({ ...(getDataSourceOptions(tmpDir) as any), database: dbFile, synchronize: false, migrationsRun: false });
    await ds.initialize();
  } else {
    const conn = {
      host: process.env['FRC_PG_HOST'] || 'localhost',
      port: process.env['FRC_PG_PORT'] ? Number(process.env['FRC_PG_PORT']) : 5432,
      username: process.env['FRC_PG_USERNAME'] || process.env['USER'] || 'postgres',
      password: process.env['FRC_PG_PASSWORD'] || undefined,
    };
    const nombre = `frc_gourmet_jornaltest_${process.pid}`;
    const admin = new DataSource({ type: 'postgres', ...conn, database: 'postgres' } as any);
    try { await admin.initialize(); } catch (e: any) {
      console.log(`[pago-jornal-pg] SALTEADO: no hay Postgres disponible (${String(e.message).split('\n')[0]}).`);
      process.exit(0);
    }
    await admin.query(`CREATE DATABASE "${nombre}"`);
    ds = new DataSource({ ...(getDataSourceOptions(tmpDir, { type: 'postgres', ...conn, database: nombre } as any) as any), synchronize: false, migrationsRun: false });
    await ds.initialize();
    cerrarBase = async () => { await ds.destroy(); await admin.query(`DROP DATABASE IF EXISTS "${nombre}"`); await admin.destroy(); };
  }
  await ds.runMigrations({ transaction: 'each' });
  console.log(`[pago-jornal${PG ? '-pg' : ''}] Migraciones OK.`);

  const E = (p: string) => require(`../src/app/database/entities/${p}`);
  const { Usuario } = E('personas/usuario.entity');
  const { Permission } = E('personas/permission.entity');
  const { Role } = E('personas/role.entity');
  const { RolePermission } = E('personas/role-permission.entity');
  const { UsuarioRole } = E('personas/usuario-role.entity');
  const { Persona } = E('personas/persona.entity');
  const { Cargo } = E('rrhh/cargo.entity');
  const { Funcionario } = E('rrhh/funcionario.entity');
  const { Turno } = E('rrhh/turno.entity');
  const { Asistencia } = E('rrhh/asistencia.entity');
  const { Caja } = E('financiero/caja.entity');
  const { Conteo } = E('financiero/conteo.entity');
  const { Dispositivo } = E('financiero/dispositivo.entity');
  const { Moneda } = E('financiero/moneda.entity');
  const { GastoCaja } = E('financiero/gasto-caja.entity');
  const { GastoCategoria } = E('financiero/gasto-categoria.entity');

  const save = (ent: any, data: any) => ds.getRepository(ent).save(ds.getRepository(ent).create(data as any) as any) as Promise<any>;
  const call = (canal: string, ...args: any[]) => invokeHandlerWithContext(canal, undefined, ...args);

  const cajero: any = await save(Usuario, { nickname: 'cajero', password: 'x', activo: true });
  const rol: any = await save(Role, { descripcion: 'CAJERO', activo: true });
  for (const codigo of ['VENTAS_PDV', 'FINANCIERO_CAJA_VER']) {
    const perm: any = await save(Permission, { codigo, descripcion: codigo, activo: true });
    await save(RolePermission, { role: rol, permission: perm });
  }
  await save(UsuarioRole, { usuario: cajero, role: rol });
  registerGastosCajaHandlers(ds, () => cajero);

  const gs: any = await save(Moneda, { denominacion: 'GUARANI', simbolo: 'Gs', principal: true, activo: true, decimales: 0, countryCode: 'PY' });
  const cargo: any = await save(Cargo, { nombre: 'COCINA', activo: true });
  const dia: any = await save(Turno, { nombre: 'COCINA 1', horaEntrada: '07:00', horaSalida: '16:00', activo: true });
  const noche: any = await save(Turno, { nombre: 'COCINA 2', horaEntrada: '16:00', horaSalida: '00:00', activo: true });
  const mkFunc = async (nombre: string, extra: any) => save(Funcionario, {
    persona: await save(Persona, { nombre, apellido: 'TEST', activo: true }), cargo,
    fechaIngreso: '2026-01-01', salarioBase: 0, monedaSalario: gs, activo: true, ipsActivo: false, ...extra,
  });
  const antonia = await mkFunc('ANTONIA', { esJornalero: true, valorJornal: 100000, numeroIps: '999' });
  const andres = await mkFunc('ANDRES', { esJornalero: true, valorJornal: 120000 });
  const fijo = await mkFunc('FIJO', { esJornalero: false, salarioBase: 3000000 });
  const baja = await mkFunc('BAJA', { esJornalero: true, valorJornal: 100000, activo: false });

  let seqDisp = 0;
  const nuevaCaja = async () => {
    const disp: any = await save(Dispositivo, { nombre: `TERMINAL ${++seqDisp}`, activo: true });
    const conteo: any = await save(Conteo, { activo: true, tipo: 'APERTURA', fecha: new Date() });
    return save(Caja, { estado: 'ABIERTO', activo: true, fechaApertura: new Date(), conteoApertura: { id: conteo.id }, dispositivo: { id: disp.id } });
  };
  const caja = await nuevaCaja();
  const pagar = (d: any) => call('create-pago-jornal', { cajaId: caja.id, monedaId: gs.id, ...d });
  const asisDe = (fid: number) => ds.getRepository(Asistencia).count({ where: { funcionario: { id: fid } } as any });

  console.log('[1] JORNAL');
  const r1: any[] = await pagar({ tipo: 'JORNAL', funcionarioId: antonia.id, turnoIds: [dia.id], monto: 100000 });
  const g1: any = await ds.getRepository(GastoCaja).findOne({ where: { id: r1[0].id }, relations: ['gastoCategoria', 'gastoCategoria.padre', 'funcionario', 'turno'] });
  ok(r1.length === 1, 'un gasto');
  ok(g1.tipoPago === 'JORNAL' && g1.funcionario?.id === antonia.id && g1.turno?.id === dia.id, 'gasto atado al funcionario y turno');
  ok(g1.gastoCategoria?.nombre === 'JORNALES' && g1.gastoCategoria?.padre?.nombre === 'PERSONAL', 'categoría PERSONAL › JORNALES', g1.gastoCategoria);
  ok(/^JORNAL ANTONIA TEST – COCINA 1 – \d\d\/\d\d$/.test(g1.descripcion), 'descripción con formato fijo', g1.descripcion);
  const a1: any = await ds.getRepository(Asistencia).findOne({ where: { id: g1.asistenciaId }, relations: ['turno'] });
  ok(!!a1 && a1.metodoRegistro === 'PAGO_JORNAL' && a1.estado === 'PRESENTE' && a1.turno?.id === dia.id, 'asistencia PAGO_JORNAL creada');
  ok(g1.asistenciaCreadaPorPago === true && !g1.montoMotivo, 'marcada como creada por el pago, sin motivo');

  console.log('[2] varios turnos');
  const r2: any[] = await pagar({ tipo: 'JORNAL', funcionarioId: andres.id, turnoIds: [dia.id, noche.id], monto: 120000 });
  ok(r2.length === 2, 'dos gastos');
  ok((await asisDe(andres.id)) === 2, 'dos asistencias');

  console.log('[3] validaciones');
  await falla(pagar({ tipo: 'JORNAL', funcionarioId: fijo.id, turnoIds: [dia.id], monto: 1 , montoMotivo: 'x'}), /no está cargado como jornalero/, 'no jornalero');
  await falla(pagar({ tipo: 'JORNAL', funcionarioId: baja.id, turnoIds: [dia.id], monto: 100000 }), /inactivo/, 'inactivo');
  await falla(pagar({ tipo: 'JORNAL', funcionarioId: antonia.id, turnoIds: [noche.id], monto: 0 }), /mayor a cero/, 'monto 0');
  await falla(pagar({ tipo: 'JORNAL', funcionarioId: antonia.id, turnoIds: [], monto: 100000 }), /turno/, 'sin turno');
  await falla(pagar({ tipo: 'OTRO', monto: 1 }), /inválido/, 'tipo inválido');

  console.log('[4] monto distinto del jornal');
  await falla(pagar({ tipo: 'JORNAL', funcionarioId: antonia.id, turnoIds: [noche.id], monto: 80000 }), /motivo/, 'sin motivo → error');
  const r4: any[] = await pagar({ tipo: 'JORNAL', funcionarioId: antonia.id, turnoIds: [noche.id], monto: 80000, montoMotivo: 'medio turno' });
  ok(r4[0].montoMotivo === 'MEDIO TURNO', 'motivo guardado', r4[0].montoMotivo);

  console.log('[5] anti-duplicado');
  await falla(pagar({ tipo: 'JORNAL', funcionarioId: antonia.id, turnoIds: [dia.id], monto: 100000 }), /JORNAL_DUPLICADO.*ya cobró hoy el turno COCINA 1/, 'duplicado rechazado');
  const r5: any[] = await pagar({ tipo: 'JORNAL', funcionarioId: antonia.id, turnoIds: [dia.id], monto: 100000, confirmarDuplicado: true });
  ok(r5.length === 1 && r5[0].asistenciaId === g1.asistenciaId && r5[0].asistenciaCreadaPorPago === false, 'confirmado: reusa la asistencia, no la marca como propia');

  console.log('[6] extra');
  const r6: any[] = await pagar({ tipo: 'JORNAL', funcionarioId: andres.id, turnoIds: [dia.id], monto: 120000, confirmarDuplicado: true, extra: { monto: 20000, motivo: 'limpieza extra' } });
  const extra = r6.find((g) => /^EXTRA/.test(g.descripcion));
  ok(r6.length === 2 && !!extra && !extra.asistenciaId && Number(extra.monto) === 20000, 'extra sin asistencia', r6.map((g) => g.descripcion));
  const nAntes = await ds.getRepository(GastoCaja).count();
  await falla(pagar({ tipo: 'JORNAL', funcionarioId: andres.id, turnoIds: [dia.id], monto: 120000, confirmarDuplicado: true, extra: { monto: 5000, motivo: '' } }), /motivo del extra/, 'extra sin motivo');
  ok((await ds.getRepository(GastoCaja).count()) === nAntes, 'un error no deja gastos sueltos');

  console.log('[7] ENTREGADOR');
  await falla(pagar({ tipo: 'ENTREGADOR', monto: 50000 }), /nombre del entregador/, 'sin nombre');
  const asisAntes = await ds.getRepository(Asistencia).count();
  const r7: any[] = await pagar({ tipo: 'ENTREGADOR', beneficiarioNombre: '  juan  moto ', monto: 50000 });
  const g7: any = await ds.getRepository(GastoCaja).findOne({ where: { id: r7[0].id }, relations: ['gastoCategoria', 'funcionario'] });
  ok(g7.beneficiarioNombre === 'JUAN MOTO' && /^ENTREGADOR JUAN MOTO – /.test(g7.descripcion), 'nombre normalizado en descripción', g7.descripcion);
  ok(g7.gastoCategoria?.nombre === 'ENTREGADORES' && !g7.funcionario, 'categoría ENTREGADORES, sin funcionario');
  ok((await ds.getRepository(Asistencia).count()) === asisAntes, 'no crea asistencia');

  console.log('[8] anular');
  // Asistencia de RRHH preexistente para ANDRES en COCINA 2 de otro día: no se toca.
  const hoyIso = (() => { const d = new Date(); const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; })();
  const rrhh: any = await save(Asistencia, { funcionario: { id: fijo.id }, turno: { id: noche.id }, fecha: hoyIso, estado: 'PRESENTE', metodoRegistro: 'MANUAL' });
  await ds.getRepository(Funcionario).update(fijo.id, { esJornalero: true, valorJornal: 90000 } as any);
  const r8: any[] = await pagar({ tipo: 'JORNAL', funcionarioId: fijo.id, turnoIds: [noche.id], monto: 90000 });
  ok(r8[0].asistenciaId === rrhh.id && r8[0].asistenciaCreadaPorPago === false, 'reusa la asistencia de RRHH');
  await call('anular-gasto-caja', r8[0].id, 'prueba');
  ok(!!(await ds.getRepository(Asistencia).findOneBy({ id: rrhh.id })), 'anular no borra la asistencia de RRHH');
  // g1 (creó la asistencia) y r5 (la reusa): anular g1 no la borra mientras r5 esté activo.
  await call('anular-gasto-caja', g1.id, 'prueba');
  ok(!!(await ds.getRepository(Asistencia).findOneBy({ id: g1.asistenciaId })), 'sigue mientras otro pago activo la use');
  await call('anular-gasto-caja', r5[0].id, 'prueba');
  ok(!!(await ds.getRepository(Asistencia).findOneBy({ id: g1.asistenciaId })), 'r5 no la creó: no la borra');
  // r4 creó la de COCINA 2 de ANTONIA y nadie más la usa → se borra.
  await call('anular-gasto-caja', r4[0].id, 'prueba');
  ok(!(await ds.getRepository(Asistencia).findOneBy({ id: r4[0].asistenciaId })), 'anular borra la asistencia creada por el pago');

  console.log('[10] resumen de cierre');
  const activos: any[] = await ds.getRepository(GastoCaja).find({ where: { caja: { id: caja.id }, estado: 'ACTIVO' } as any });
  const esperado = activos.reduce((s, g) => s + Number(g.monto), 0);
  const resumen: any = await computeResumenCaja(ds, caja.id);
  const totalGastos = (resumen.gastos || []).reduce((s: number, g: any) => s + Number(g.monto ?? g.total ?? 0), 0);
  ok(Math.abs(totalGastos - esperado) < 0.01 && esperado === 120000 * 2 + 120000 + 20000 + 50000, 'gastos del resumen = pagos activos al guaraní', { totalGastos, esperado });

  console.log('[9] caja cerrada');
  const cerrada = await nuevaCaja();
  await ds.getRepository(Caja).update(cerrada.id, { estado: 'CERRADO', fechaCierre: new Date() } as any);
  const gAntes = await ds.getRepository(GastoCaja).count();
  const aAntes = await ds.getRepository(Asistencia).count();
  await falla(call('create-pago-jornal', { cajaId: cerrada.id, tipo: 'JORNAL', funcionarioId: andres.id, turnoIds: [noche.id], monto: 120000, confirmarDuplicado: true }), /cerrad|CAJA_CERRADA/i, 'rechaza caja cerrada');
  ok((await ds.getRepository(GastoCaja).count()) === gAntes && (await ds.getRepository(Asistencia).count()) === aAntes, 'sin gasto ni asistencia');

  console.log('[11] reporte');
  const persCat: any = await ds.getRepository(GastoCategoria).findOne({ where: { nombre: 'PERSONAL' } });
  await call('create-gasto-caja', { cajaId: caja.id, descripcion: 'PAGO ALDO', monto: 70000, gastoCategoriaId: persCat.id });
  const rep: any = await call('get-reporte-jornales', { umbralDias: 1 });
  const pa = rep.porPersona.find((p: any) => p.funcionarioId === andres.id);
  ok(!!pa && pa.dias === 1 && pa.turnos === 3 && pa.total === 120000 * 3 + 20000 && pa.extras === 20000, 'ANDRES: 1 día, 3 turnos, total con extra', pa);
  ok(pa.alertaHabitualidad === true && pa.diasUltimos30 === 1, 'alerta con umbral 1');
  const rep15: any = await call('get-reporte-jornales', {});
  ok(rep15.umbralDias === 15 && rep15.porPersona.every((p: any) => !p.alertaHabitualidad), 'umbral por defecto 15, sin alerta');
  ok(rep.entregadores.length === 1 && rep.entregadores[0].nombre === 'JUAN MOTO' && rep.entregadores[0].total === 50000, 'entregadores aparte');
  ok(rep.personalSinVincular.cantidad === 1 && rep.personalSinVincular.total === 70000, 'personal pagado por Gastos común', rep.personalSinVincular);
  ok(rep.porSemana.length > 0 && rep.porMes.length > 0, 'por semana y por mes');

  console.log('[12] jornaleros PdV');
  const lj: any = await call('get-jornaleros-pdv');
  const ja = lj.jornaleros.find((j: any) => j.id === antonia.id);
  ok(!!ja && ja.valorJornal === 100000 && ja.nombre === 'ANTONIA TEST', 'trae nombre y jornal');
  ok(Object.keys(ja).sort().join(',') === 'id,nombre,valorJornal', 'sin salario, IPS ni otros datos', Object.keys(ja));
  ok(!lj.jornaleros.some((j: any) => j.id === baja.id), 'excluye inactivos');
  ok(lj.entregadores.includes('JUAN MOTO'), 'nombres de entregadores usados');

  if (PG) {
    console.log('[13] concurrencia (Postgres)');
    const nuevo = await mkFunc('CONCU', { esJornalero: true, valorJornal: 100000 });
    const res = await Promise.allSettled([
      pagar({ tipo: 'JORNAL', funcionarioId: nuevo.id, turnoIds: [dia.id], monto: 100000 }),
      pagar({ tipo: 'JORNAL', funcionarioId: nuevo.id, turnoIds: [dia.id], monto: 100000 }),
    ]);
    const okN = res.filter((r) => r.status === 'fulfilled').length;
    const dupN = res.filter((r) => r.status === 'rejected' && /JORNAL_DUPLICADO/.test(String((r as any).reason?.message))).length;
    ok(okN === 1 && dupN === 1, 'pasa uno, el otro es duplicado', res.map((r) => r.status));
  }

  console.log('[14] migración down/up');
  const nGastos = await ds.getRepository(GastoCaja).count();
  const qr = ds.createQueryRunner();
  const mig = new PagoJornalPdv1795800000000();
  await mig.down(qr);
  const cols = PG
    ? (await qr.query(`SELECT column_name AS name FROM information_schema.columns WHERE table_name = 'gastos_caja'`))
    : (await qr.query(`PRAGMA table_info("gastos_caja")`));
  ok(!cols.some((c: any) => c.name === 'tipo_pago'), 'down quita las columnas');
  const nTrasDown = Number((await qr.query(`SELECT COUNT(*) AS n FROM "gastos_caja"`))[0].n);
  ok(nTrasDown === nGastos, 'down no borra gastos');
  await mig.up(qr);
  await mig.up(qr);
  const cats = await qr.query(`SELECT nombre FROM "gastos_categorias" WHERE nombre IN ('JORNALES','ENTREGADORES')`);
  ok(cats.length === 2, 'up idempotente: subcategorías una sola vez', cats);
  await qr.release();

  await cerrarBase();
  console.log(fallas ? `\n[pago-jornal] ${fallas} FALLA(S)` : '\n[pago-jornal] TODO OK');
  process.exit(fallas ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
