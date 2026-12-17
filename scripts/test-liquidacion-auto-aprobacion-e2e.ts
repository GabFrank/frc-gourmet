/**
 * Aprobación automática del día 1 + marca «Revisado» (docs/planes/PLAN-credito-al-aprobar-y-aprobacion-dia1.md).
 * Uso: npm run test:liquidacion-auto-aprobacion
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import { DataSource } from 'typeorm';

import { invokeHandlerWithContext } from '../electron/utils/handler-registry';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerLiquidacionSueldoHandlers, seedLiquidacionConceptos } from '../electron/handlers/liquidacion-sueldo.handler';
import { correrAprobacionAutomatica, enVentana, mesAnteriorAsuncion, CLAVE_INTERRUPTOR } from '../electron/services/liquidacion-auto-aprobacion';
import { ADAPTERS } from '../electron/handlers/pago-consolidado-adapters';
import { PagoConcepto } from '../src/app/database/entities/financiero/pago-consolidado-enums';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}
async function rejects(p: Promise<any>, re: RegExp, name: string) {
  try { await p; ok(false, name, 'no rechazó'); } catch (e: any) { ok(re.test(String(e?.message || e)), name, e?.message); }
}

async function main() {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, 'test-liquidacion-auto-aprobacion.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const ds = new DataSource({ ...(getDataSourceOptions(tmpDir) as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  await ds.runMigrations({ transaction: 'each' });

  const E = (p: string) => require(`../src/app/database/entities/${p}`);
  const { Usuario } = E('personas/usuario.entity');
  const { Permission } = E('personas/permission.entity');
  const { Role } = E('personas/role.entity');
  const { RolePermission } = E('personas/role-permission.entity');
  const { UsuarioRole } = E('personas/usuario-role.entity');
  const { Persona } = E('personas/persona.entity');
  const { Cargo } = E('rrhh/cargo.entity');
  const { Funcionario } = E('rrhh/funcionario.entity');
  const { LiquidacionSueldo } = E('rrhh/liquidacion-sueldo.entity');
  const { LiquidacionItem } = E('rrhh/liquidacion-item.entity');
  const { LiquidacionConcepto } = E('rrhh/liquidacion-concepto.entity');
  const { ConfiguracionRrhh } = E('rrhh/configuracion-rrhh.entity');
  const { Moneda } = E('financiero/moneda.entity');
  const { CajaMayor } = E('financiero/caja-mayor.entity');
  const { FormasPago } = E('compras/forma-pago.entity');

  const save = <T>(cls: any, data: any): Promise<T> => ds.getRepository(cls).save(ds.getRepository(cls).create(data));
  const get = (cls: any, id: number): Promise<any> => ds.getRepository(cls).findOne({ where: { id } });
  const call = (ch: string, ...args: any[]) => invokeHandlerWithContext(ch, undefined, ...args);

  const admin: any = await save(Usuario, { nickname: 'admin', password: 'x', activo: true });
  const role: any = await save(Role, { descripcion: 'ADMIN', activo: true });
  await save(UsuarioRole, { usuario: admin, role });
  for (const codigo of ['RRHH_LIQUIDACION_GENERAR', 'RRHH_LIQUIDACION_APROBAR', 'RRHH_LIQUIDACION_PAGAR']) {
    const perm: any = await save(Permission, { codigo, descripcion: codigo, activo: true });
    await save(RolePermission, { role, permission: perm });
  }
  await seedLiquidacionConceptos(ds);
  registerLiquidacionSueldoHandlers(ds, () => admin);
  const pyg: any = await save(Moneda, { denominacion: 'GUARANI', simbolo: 'Gs', principal: true, activo: true });
  const cargo: any = await save(Cargo, { nombre: 'COCINA', activo: true });
  const caja: any = await save(CajaMayor, { nombre: 'CAJA CENTRAL', estado: 'ABIERTA', fechaApertura: new Date(), activo: true });
  const formaPago: any = await save(FormasPago, { nombre: 'EFECTIVO', movimentaCaja: true, activo: true });
  const pagoCaja = { fuente: 'CAJA_MAYOR', cajaMayorId: caja.id, monedaId: pyg.id, formaPagoId: formaPago.id };
  const nuevoFunc = async (nombre: string, salario: number, activo = true) => {
    const persona: any = await save(Persona, { nombre, apellido: 'TEST', activo: true });
    return save<any>(Funcionario, { persona, cargo, fechaIngreso: '2026-01-01', salarioBase: salario, monedaSalario: pyg, activo, ipsActivo: false, esJornalero: false });
  };
  const liqDe = (fid: number, periodo: string) => ds.getRepository(LiquidacionSueldo).find({ where: { funcionario: { id: fid }, periodo } });
  const setInterruptor = async (v: boolean) => {
    const r = ds.getRepository(ConfiguracionRrhh);
    const c: any = await r.findOne({ where: { clave: CLAVE_INTERRUPTOR } });
    if (c) await r.update(c.id, { valor: String(v), activo: true });
    else await r.save(r.create({ clave: CLAVE_INTERRUPTOR, valor: String(v), tipo: 'BOOLEAN', descripcion: 'test', activo: true } as any));
  };

  const periodo = '2026-11';
  const dia1 = new Date('2026-12-01T03:05:00Z'); // 00:05 en Asunción (UTC-3)

  console.log('\n[V] Ventana y período');
  ok(mesAnteriorAsuncion(dia1) === '2026-11', 'período = mes anterior en Asunción', mesAnteriorAsuncion(dia1));
  ok(mesAnteriorAsuncion(new Date('2027-01-01T03:05:00Z')) === '2026-12', 'enero → diciembre del año anterior');
  ok(!enVentana(new Date('2026-12-01T03:00:30Z')), '00:00 del día 1: todavía no');
  ok(enVentana(dia1), '00:05 del día 1: sí');
  ok(enVentana(new Date('2026-12-05T20:00:00Z')), 'día 5: sí');
  ok(!enVentana(new Date('2026-12-06T12:00:00Z')), 'día 6: no (prender a mitad de mes no aprueba)');

  const fNuevo = await nuevoFunc('NUEVO', 3000000);
  const fBorr = await nuevoFunc('BORRADOR', 3000000);
  const fNeg = await nuevoFunc('NEGATIVO', 100000);
  const fAprob = await nuevoFunc('APROBADA', 3000000);
  const fInact = await nuevoFunc('INACTIVO', 3000000, false);
  const fSinSueldo = await nuevoFunc('SINSUELDO', 0);

  const lb: any = await call('generar-liquidacion-borrador', { funcionarioId: fBorr.id, periodo, monedaPagoId: pyg.id });
  const ln: any = await call('generar-liquidacion-borrador', { funcionarioId: fNeg.id, periodo, monedaPagoId: pyg.id });
  const conc: any = (await ds.getRepository(LiquidacionConcepto).findOne({ where: { esHaber: false, esCalculadoAuto: false } }))
    || (await ds.getRepository(LiquidacionConcepto).findOne({ where: { esHaber: false } }));
  await save(LiquidacionItem, { liquidacion: { id: ln.id }, concepto: conc, descripcion: 'DESCUENTO GRANDE', monto: 500000, tipo: 'DESCUENTO', manual: true });
  const la: any = await call('generar-liquidacion-borrador', { funcionarioId: fAprob.id, periodo, monedaPagoId: pyg.id });
  await call('aprobar-liquidacion-sueldo', la.id);

  console.log('\n[A] Interruptor apagado y fuera de ventana');
  const r0 = await correrAprobacionAutomatica(ds, { ahora: dia1 });
  ok(!r0.corrio && r0.motivo === 'apagado', 'apagado por defecto: no corre', r0);
  await setInterruptor(true);
  const r1 = await correrAprobacionAutomatica(ds, { ahora: new Date('2026-12-15T12:00:00Z') });
  ok(!r1.corrio && r1.motivo === 'fuera de ventana', 'prendido a mitad de mes: no corre', r1);

  console.log('\n[B] Corrida del día 1');
  const r2 = await correrAprobacionAutomatica(ds, { ahora: dia1 });
  ok(r2.corrio, 'corre', r2);
  const ln1 = (await liqDe(fNuevo.id, periodo));
  ok(ln1.length === 1 && ln1[0].estado === 'APROBADA' && ln1[0].aprobadaAutomatica && !ln1[0].revisado, 'genera la que faltaba y la aprueba con la marca automática', ln1);
  const lb1: any = await get(LiquidacionSueldo, lb.id);
  ok(lb1.estado === 'APROBADA' && lb1.aprobadaAutomatica, 'rearma el borrador existente y lo aprueba', lb1.estado);
  ok((await liqDe(fBorr.id, periodo)).length === 1, 'no duplica el borrador existente');
  const ln2: any = await get(LiquidacionSueldo, ln.id);
  ok(ln2.estado === 'BORRADOR' && Number(ln2.totalNeto) < 0, 'neto negativo queda en BORRADOR', { estado: ln2.estado, neto: ln2.totalNeto });
  const la1: any = await get(LiquidacionSueldo, la.id);
  ok(la1.estado === 'APROBADA' && !la1.aprobadaAutomatica, 'la aprobada a mano no se toca');
  ok((await liqDe(fInact.id, periodo)).length === 0, 'inactivo: nada');
  ok((await liqDe(fSinSueldo.id, periodo)).length === 0, 'sin sueldo: nada');

  console.log('\n[C] Candado: una sola vez por período');
  const r3 = await correrAprobacionAutomatica(ds, { ahora: new Date('2026-12-02T12:00:00Z') });
  ok(!r3.corrio, 'segunda corrida automática del mismo período: no corre', r3);
  const [p1, p2] = await Promise.all([
    correrAprobacionAutomatica(ds, { periodo: '2026-10', ahora: dia1 }),
    correrAprobacionAutomatica(ds, { periodo: '2026-10', ahora: dia1 }),
  ]);
  ok(Number(p1.corrio) + Number(p2.corrio) === 1, 'dos corridas a la vez: solo una toma el período', { a: p1.corrio, b: p2.corrio });

  console.log('\n[D] Pago con y sin «Revisado»');
  const auto: any = ln1[0];
  await rejects(call('pagar-liquidacion-sueldo', auto.id, pagoCaja), /REVISADO/, 'pago directo sin «Revisado»: rechazado');
  const adapter = ADAPTERS[PagoConcepto.LIQUIDACION_SUELDO];
  const pend = await adapter.listarPendientes(ds, {});
  const fila = pend.find((o: any) => o.origenId === auto.id);
  ok(!!fila?.bloqueado && /Revisado/.test(fila?.bloqueoMotivo || ''), 'pago consolidado: aparece bloqueada', fila);
  const filaManual = pend.find((o: any) => o.origenId === la.id);
  ok(!!filaManual && !filaManual.bloqueado, 'pago consolidado: la aprobada a mano no se bloquea', filaManual);
  const qr = ds.createQueryRunner(); await qr.connect(); await qr.startTransaction();
  await rejects(adapter.leerYBloquear(qr, auto.id), /REVISADO/, 'pago consolidado sin «Revisado»: rechazado');
  await qr.rollbackTransaction(); await qr.release();
  await call('marcar-revisado-liquidacion', auto.id);
  const auto2: any = await get(LiquidacionSueldo, auto.id);
  ok(auto2.revisado && !!auto2.fechaRevisado, 'marca «Revisado» guardada');
  await call('quitar-revisado-liquidacion', auto.id);
  ok(!(await get(LiquidacionSueldo, auto.id)).revisado, 'quitar la marca');
  await call('marcar-revisado-liquidacion', auto.id);
  const pagada: any = await call('pagar-liquidacion-sueldo', auto.id, pagoCaja);
  ok((await get(LiquidacionSueldo, auto.id)).estado === 'PAGADA', 'con «Revisado»: se paga', pagada?.estado);
  await call('pagar-liquidacion-sueldo', la.id, pagoCaja);
  ok((await get(LiquidacionSueldo, la.id)).estado === 'PAGADA', 'aprobada a mano: se paga sin marca');

  console.log('\n[E] Volver a borrador limpia las marcas; disparo manual');
  await call('marcar-revisado-liquidacion', lb.id);
  await call('volver-borrador-liquidacion-sueldo', lb.id);
  const lb2: any = await get(LiquidacionSueldo, lb.id);
  ok(lb2.estado === 'BORRADOR' && !lb2.aprobadaAutomatica && !lb2.revisado, 'vuelta a borrador limpia las marcas', lb2);
  await setInterruptor(false);
  const rm: any = await call('ejecutar-aprobacion-automatica-liquidaciones', { periodo });
  ok(rm.corrio, 'disparo manual: corre aunque el interruptor esté apagado y el período ya haya corrido', rm);
  ok((await get(LiquidacionSueldo, lb.id)).estado === 'APROBADA', 'disparo manual: vuelve a aprobar el borrador');

  await ds.destroy();
  console.log(`\n[liquidacion-auto-aprobacion] Resultado: ${passed} OK, ${failed} FALLARON.`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
