/**
 * E2E: aguinaldo como documento aparte y mes trabajado en las liquidaciones
 * (docs/planes/PLAN-aguinaldo-separado-y-mes-trabajado.md).
 *
 *  A) Cálculo (como FRC Comercial): salario × meses devengados / 12, proporcional
 *     desde el ingreso; proyectado al 31/12.
 *  B) Generar con mes trabajado ≠ mes de pago: HE de noviembre entran, las de
 *     diciembre no; una HE ya incluida en otra liquidación no se duplica; guarda
 *     de mes trabajado y aviso CONFIRMAR_MES_LEGADO.
 *  C) Período -12 sin casilla: no hay aguinaldo. Con casilla: solo APROBADO, queda
 *     reservado; pagar aparte un reservado falla; regenerar sin casilla, borrar el
 *     ítem y anular liberan; pagar la liquidación → PAGADO; anularla → APROBADO.
 *  D) Aprobar: año futuro falla; recalcular no pisa APROBADO.
 *  E) Pagar aparte por Caja Mayor y por banco (saldos), anular pago, bloqueo del
 *     movimiento en Caja Mayor, marcar pagado por fuera.
 *  G) Confirmar mes legado sigue adelante; sin permiso no se aprueba, paga, anula ni marca.
 *  F) Migración: down conserva cajas_mayor_movimientos.aguinaldo_id; up de nuevo.
 *
 * Uso: npx ts-node --transpile-only --project tsconfig.typeorm.json scripts/test-aguinaldo-separado-e2e.ts
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import { DataSource } from 'typeorm';

import { invokeHandlerWithContext } from '../electron/utils/handler-registry';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerLiquidacionSueldoHandlers, seedLiquidacionConceptos } from '../electron/handlers/liquidacion-sueldo.handler';
import { registerCajaMayorHandlers } from '../electron/handlers/caja-mayor.handler';
import { registerReportesRrhhHandlers } from '../electron/handlers/reportes-rrhh.handler';
import { calcularAguinaldoMonto } from '../electron/utils/aguinaldo-calculo';
import { AguinaldoSeparado1795300000000 } from '../src/app/database/migrations/1795300000000-AguinaldoSeparado';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}
function approx(a: number, b: number): boolean { return Math.abs(Number(a) - Number(b)) < 0.01; }
async function rejects(p: Promise<any>, re: RegExp, name: string) {
  try { await p; ok(false, name, 'no rechazó'); } catch (e: any) { ok(re.test(String(e?.message || e)), name, e?.message); }
}

async function main() {
  // ===== A (pura) =====
  console.log('\n[A] Cálculo');
  const corteDic = new Date(2026, 11, 7);
  const a1 = calcularAguinaldoMonto({ salarioBase: 3000000, anio: 2026, fechaIngreso: '2025-03-01', fechaCorte: corteDic });
  ok(a1.montoCalculado === 3000000 && a1.montoProyectado === 3000000, 'año completo en diciembre = 1 salario', a1);
  const a2 = calcularAguinaldoMonto({ salarioBase: 3000000, anio: 2026, fechaIngreso: '2026-07-01', fechaCorte: corteDic });
  ok(a2.montoCalculado === 1500000 && a2.mesesDevengados === 6, 'ingreso 1/7: 6 meses = medio salario', a2);
  const a3 = calcularAguinaldoMonto({ salarioBase: 3100000, anio: 2026, fechaIngreso: '2026-07-17', fechaCorte: corteDic });
  ok(approx(a3.mesesDevengados, 5.48), 'ingreso 17/7: julio cuenta 15/31', a3);
  const a4 = calcularAguinaldoMonto({ salarioBase: 3000000, anio: 2026, fechaIngreso: '2026-01-01', fechaCorte: new Date(2026, 8, 10) });
  ok(a4.montoCalculado === 2250000 && a4.montoProyectado === 3000000, 'en septiembre: devengado 9 meses, proyectado 12', a4);
  const a5 = calcularAguinaldoMonto({ salarioBase: 3000000, anio: 2026, fechaIngreso: '2026-01-01', fechaEgreso: '2026-06-30', fechaCorte: corteDic });
  ok(a5.montoCalculado === 1500000 && a5.montoProyectado === 1500000, 'egreso 30/6: corta ahí', a5);

  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, 'test-aguinaldo-separado.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const baseOptions = getDataSourceOptions(tmpDir);
  const ds = new DataSource({ ...(baseOptions as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  await ds.runMigrations({ transaction: 'each' });
  console.log('[aguinaldo-separado] Migraciones OK.');

  const E = (p: string) => require(`../src/app/database/entities/${p}`);
  const { Usuario } = E('personas/usuario.entity');
  const { Permission } = E('personas/permission.entity');
  const { Role } = E('personas/role.entity');
  const { RolePermission } = E('personas/role-permission.entity');
  const { UsuarioRole } = E('personas/usuario-role.entity');
  const { Persona } = E('personas/persona.entity');
  const { Cargo } = E('rrhh/cargo.entity');
  const { Funcionario } = E('rrhh/funcionario.entity');
  const { HoraExtra } = E('rrhh/hora-extra.entity');
  const { Aguinaldo } = E('rrhh/aguinaldo.entity');
  const { LiquidacionSueldo } = E('rrhh/liquidacion-sueldo.entity');
  const { Moneda } = E('financiero/moneda.entity');
  const { CajaMayor } = E('financiero/caja-mayor.entity');
  const { CajaMayorSaldo } = E('financiero/caja-mayor-saldo.entity');
  const { CajaMayorMovimiento } = E('financiero/caja-mayor-movimiento.entity');
  const { CuentaBancaria } = E('financiero/cuenta-bancaria.entity');
  const { FormasPago } = E('compras/forma-pago.entity');

  const save = <T>(cls: any, data: any): Promise<T> => ds.getRepository(cls).save(ds.getRepository(cls).create(data));
  const get = (cls: any, id: number): Promise<any> => ds.getRepository(cls).findOne({ where: { id } });
  const call = (ch: string, ...args: any[]) => invokeHandlerWithContext(ch, undefined, ...args);

  const admin: any = await save(Usuario, { nickname: 'admin', password: 'x', activo: true });
  const role: any = await save(Role, { descripcion: 'ADMIN', activo: true });
  await save(UsuarioRole, { usuario: admin, role });
  for (const codigo of ['RRHH_LIQUIDACION_GENERAR', 'RRHH_LIQUIDACION_APROBAR', 'RRHH_LIQUIDACION_PAGAR',
    'RRHH_AGUINALDO_APROBAR', 'RRHH_AGUINALDO_PAGAR', 'CAJA_MAYOR_OPERAR']) {
    const perm: any = await save(Permission, { codigo, descripcion: codigo, activo: true });
    await save(RolePermission, { role, permission: perm });
  }
  await seedLiquidacionConceptos(ds);
  let actual: any = admin;
  registerLiquidacionSueldoHandlers(ds, () => actual);
  registerCajaMayorHandlers(ds, () => actual);
  registerReportesRrhhHandlers(ds, () => actual);

  const pyg: any = await save(Moneda, { denominacion: 'GUARANI', simbolo: 'Gs', principal: true, activo: true });
  const cargo: any = await save(Cargo, { nombre: 'COCINA', activo: true });
  const caja: any = await save(CajaMayor, { nombre: 'CAJA CENTRAL', estado: 'ABIERTA', fechaApertura: new Date(), activo: true });
  const formaPago: any = await save(FormasPago, { nombre: 'EFECTIVO', movimentaCaja: true, activo: true });
  await save(CajaMayorSaldo, { cajaMayor: caja, moneda: pyg, formaPago, saldo: 50000000 });
  const banco: any = await save(CuentaBancaria, { nombre: 'ITAU', banco: 'ITAU', numeroCuenta: '1', tipoCuenta: 'CORRIENTE', moneda: pyg, saldo: 20000000, saldoReservado: 0, activo: true });
  const pagoCaja = { fuente: 'CAJA_MAYOR', cajaMayorId: caja.id, monedaId: pyg.id, formaPagoId: formaPago.id };
  const saldoCaja = async () => Number((await ds.getRepository(CajaMayorSaldo).findOne({ where: { cajaMayor: { id: caja.id }, moneda: { id: pyg.id }, formaPago: { id: formaPago.id } } }))?.saldo);

  const nuevoFunc = async (nombre: string, salario: number, ingreso: string) => {
    const persona: any = await save(Persona, { nombre, apellido: 'TEST', activo: true });
    return save<any>(Funcionario, { persona, cargo, fechaIngreso: ingreso, salarioBase: salario, monedaSalario: pyg, activo: true, ipsActivo: false, esJornalero: false });
  };
  const items = async (liqId: number) => (await call('get-liquidacion-sueldo', liqId)).items as any[];
  const aguiDe = async (fid: number, anio = 2026) => ds.getRepository(Aguinaldo).findOne({ where: { funcionario: { id: fid }, anio } });

  // ===== B =====
  console.log('\n[B] Mes trabajado');
  const F: any = await nuevoFunc('FER', 3000000, '2026-01-01');
  // Legado: octubre liquidado como mes de pago 2026-11 (sin mes trabajado), PAGADA.
  const legado: any = await save(LiquidacionSueldo, { funcionario: F, periodo: '2026-11', fechaInicio: '2026-11-01', fechaFin: '2026-11-30', salarioBase: 3000000, totalHaberes: 3000000, totalDescuentos: 0, totalNeto: 3000000, monedaPago: pyg, estado: 'PAGADA' });
  const heNov: any = await save(HoraExtra, { funcionario: F, fecha: '2026-11-20', horas: 2, tipo: 'DIURNA', recargoPorcentaje: 50, montoCalculado: 50000, anulada: false });
  const heDic: any = await save(HoraExtra, { funcionario: F, fecha: '2026-12-03', horas: 1, tipo: 'DIURNA', recargoPorcentaje: 50, montoCalculado: 25000, anulada: false });
  const heNovIncluida: any = await save(HoraExtra, { funcionario: F, fecha: '2026-11-02', horas: 1, tipo: 'DIURNA', recargoPorcentaje: 50, montoCalculado: 30000, anulada: false });
  const { LiquidacionItem } = E('rrhh/liquidacion-item.entity');
  await save(LiquidacionItem, { liquidacion: legado, descripcion: 'HE ya pagada', monto: 30000, tipo: 'HABER', referenciaId: heNovIncluida.id, referenciaTipo: 'HORA_EXTRA', manual: false });

  await rejects(call('generar-liquidacion-borrador', { funcionarioId: F.id, periodo: '2026-12', periodoTrabajado: '2026-10', monedaPagoId: pyg.id }),
    /CONFIRMAR_MES_LEGADO/, 'mes trabajado 2026-10 con legado pagado en 2026-11: pide confirmar');
  const liqF = await call('generar-liquidacion-borrador', { funcionarioId: F.id, periodo: '2026-12', periodoTrabajado: '2026-11', monedaPagoId: pyg.id });
  ok(liqF.periodoTrabajado === '2026-11' && new Date(liqF.fechaInicio).toISOString().startsWith('2026-11'), 'noviembre (pago 2026-12) no choca con octubre legado', liqF);
  let it = await items(liqF.id);
  const heRefs = it.filter((i) => i.referenciaTipo === 'HORA_EXTRA').map((i) => i.referenciaId);
  ok(heRefs.includes(heNov.id) && !heRefs.includes(heDic.id), 'HE de noviembre entra, la de diciembre no', heRefs);
  ok(!heRefs.includes(heNovIncluida.id), 'HE ya incluida en otra liquidación no se duplica', heRefs);
  ok(!it.some((i) => i.referenciaTipo === 'AGUINALDO'), 'período 2026-12 sin casilla: sin aguinaldo');
  const otroF: any = await nuevoFunc('OTRO', 1000000, '2026-01-01');
  await call('generar-liquidacion-borrador', { funcionarioId: otroF.id, periodo: '2026-12', periodoTrabajado: '2026-11', monedaPagoId: pyg.id });
  await rejects(call('generar-liquidacion-borrador', { funcionarioId: otroF.id, periodo: '2027-01', periodoTrabajado: '2026-11', monedaPagoId: pyg.id }),
    /Ya existe la liquidación/, 'dos liquidaciones con el mismo mes trabajado: rechaza');
  const sinMes = await call('generar-liquidacion-borrador', { funcionarioId: otroF.id, periodo: '2026-10', monedaPagoId: pyg.id });
  ok(sinMes.periodoTrabajado == null, 'sin mes trabajado: se comporta como antes (NULL)');

  // ===== C/D =====
  console.log('\n[C/D] Aguinaldo: aprobar, reservar, liberar, pagar con la liquidación');
  const calc = await call('calcular-aguinaldos-anio', 2026);
  let agF: any = await aguiDe(F.id);
  ok(calc.length >= 2 && agF?.estado === 'CALCULADO' && approx(agF.montoCalculado, 3000000), 'calcular: CALCULADO, salario × 12 / 12', agF);
  await save(Aguinaldo, { funcionario: otroF, anio: 2027, montoCalculado: 1, mesesTrabajados: 1, estado: 'CALCULADO' });
  const ag2027: any = await aguiDe(otroF.id, 2027);
  await rejects(call('aprobar-aguinaldo', ag2027.id), /se aprueba recién/, 'aprobar antes del mes de aguinaldo: rechaza');
  await call('aprobar-aguinaldo', agF.id);
  agF = await aguiDe(F.id);
  ok(agF.estado === 'APROBADO' && agF.aprobadoPorId === admin.id, 'aprobar: APROBADO con quién', agF);
  await ds.getRepository(Funcionario).update(F.id, { salarioBase: 9000000 });
  await call('calcular-aguinaldos-anio', 2026);
  ok(approx((await aguiDe(F.id))!.montoCalculado, 3000000), 'recalcular no pisa APROBADO');
  await ds.getRepository(Funcionario).update(F.id, { salarioBase: 3000000 });

  await call('generar-liquidacion-borrador', { funcionarioId: F.id, periodo: '2026-12', periodoTrabajado: '2026-11', monedaPagoId: pyg.id, incluirAguinaldo: true });
  it = await items(liqF.id);
  const itAg = it.find((i) => i.referenciaTipo === 'AGUINALDO');
  ok(!!itAg && approx(itAg.monto, 3000000), 'con casilla: entra el APROBADO', it.map((i) => i.referenciaTipo));
  ok((await aguiDe(F.id))!.liquidacionId === liqF.id, 'queda reservado en la liquidación');
  await rejects(call('pagar-aguinaldo', agF.id, pagoCaja), /incluido en la liquidación/, 'pagar aparte un reservado: rechaza');
  await rejects(call('volver-calculado-aguinaldo', agF.id), /incluido en la liquidación/, 'volver a calculado un reservado: rechaza');
  await call('generar-liquidacion-borrador', { funcionarioId: F.id, periodo: '2026-12', periodoTrabajado: '2026-11', monedaPagoId: pyg.id });
  ok(!(await aguiDe(F.id))!.liquidacionId && !(await items(liqF.id)).some((i) => i.referenciaTipo === 'AGUINALDO'), 'regenerar sin casilla: sale y se libera');
  await call('generar-liquidacion-borrador', { funcionarioId: F.id, periodo: '2026-12', periodoTrabajado: '2026-11', monedaPagoId: pyg.id, incluirAguinaldo: true });
  const itAg2 = (await items(liqF.id)).find((i) => i.referenciaTipo === 'AGUINALDO');
  await call('eliminar-item-liquidacion', itAg2.id);
  ok(!(await aguiDe(F.id))!.liquidacionId, 'borrar el ítem libera');
  await call('generar-liquidacion-borrador', { funcionarioId: F.id, periodo: '2026-12', periodoTrabajado: '2026-11', monedaPagoId: pyg.id, incluirAguinaldo: true });
  await call('aprobar-liquidacion-sueldo', liqF.id);
  await call('pagar-liquidacion-sueldo', liqF.id, pagoCaja);
  agF = await aguiDe(F.id);
  ok(agF.estado === 'PAGADO' && agF.liquidacionId === liqF.id, 'pagar la liquidación: aguinaldo PAGADO', agF);
  await call('anular-liquidacion-sueldo', liqF.id, 'test');
  agF = await aguiDe(F.id);
  ok(agF.estado === 'APROBADO' && !agF.liquidacionId, 'anular la liquidación: vuelve a APROBADO y libre', agF);
  // Anular un BORRADOR con el aguinaldo reservado lo libera
  const liqF2 = await call('generar-liquidacion-borrador', { funcionarioId: F.id, periodo: '2026-12', periodoTrabajado: '2026-11', monedaPagoId: pyg.id, incluirAguinaldo: true });
  ok((await aguiDe(F.id))!.liquidacionId === liqF2.id, 'nuevo borrador lo reserva');
  await call('anular-liquidacion-sueldo', liqF2.id, 'test');
  ok(!(await aguiDe(F.id))!.liquidacionId, 'anular un borrador libera');

  // ===== E =====
  console.log('\n[E] Pago aparte');
  const s0 = await saldoCaja();
  agF = await call('pagar-aguinaldo', agF.id, pagoCaja);
  ok(agF.estado === 'PAGADO' && agF.fuentePago === 'CAJA_MAYOR' && !!agF.movimientoId, 'pagar por caja: PAGADO con movimiento', agF);
  ok(approx(await saldoCaja(), s0 - 3000000), 'saldo de caja baja el monto entero', await saldoCaja());
  const mov: any = await get(CajaMayorMovimiento, agF.movimientoId);
  ok(mov.aguinaldoId === agF.id && mov.tipoMovimiento === 'EGRESO_SALARIO', 'movimiento EGRESO_SALARIO con aguinaldo_id', mov);
  await rejects(call('pagar-aguinaldo', agF.id, pagoCaja), /APROBADO/, 'pagar dos veces: rechaza');
  await rejects(call('anular-caja-mayor-movimiento', mov.id, 'x'), /aguinaldo/, 'anular el movimiento desde Caja Mayor: bloqueado');
  const liqF3 = await call('generar-liquidacion-borrador', { funcionarioId: F.id, periodo: '2026-12', periodoTrabajado: '2026-11', monedaPagoId: pyg.id, incluirAguinaldo: true });
  ok(!(await items(liqF3.id)).some((i) => i.referenciaTipo === 'AGUINALDO'), 'pagado aparte: no vuelve a entrar en el sueldo');
  await call('anular-pago-aguinaldo', agF.id, 'test');
  agF = await aguiDe(F.id);
  ok(agF.estado === 'APROBADO' && !agF.movimientoId && approx(await saldoCaja(), s0), 'anular pago: APROBADO y saldo restituido', { agF, saldo: await saldoCaja() });
  const b0 = Number((await get(CuentaBancaria, banco.id)).saldo);
  agF = await call('pagar-aguinaldo', agF.id, { fuente: 'CUENTA_BANCARIA', cuentaBancariaId: banco.id });
  ok(agF.estado === 'PAGADO' && approx(Number((await get(CuentaBancaria, banco.id)).saldo), b0 - 3000000), 'pagar por banco: debita la cuenta');
  await call('anular-pago-aguinaldo', agF.id);
  ok(approx(Number((await get(CuentaBancaria, banco.id)).saldo), b0), 'anular pago por banco: restituye');
  const recibo = await call('export-recibo-aguinaldo-pdf', agF.id);
  ok(recibo?.mimeType === 'application/pdf' && Buffer.from(recibo.base64, 'base64').subarray(0, 4).toString() === '%PDF', 'recibo del aguinaldo: PDF', recibo?.filename);

  // Plan B: pagado a mano antes de la versión nueva
  const G: any = await nuevoFunc('GLA', 3000000, '2026-07-01');
  await call('calcular-aguinaldos-anio', 2026);
  const agG: any = await aguiDe(G.id);
  const movManual: any = await save(CajaMayorMovimiento, { cajaMayor: caja, tipoMovimiento: 'EGRESO_SALARIO', moneda: pyg, formaPago, monto: 1500000, fecha: new Date(), observacion: 'AGUINALDO GLA a mano' });
  const agGp = await call('marcar-aguinaldo-pagado-externo', agG.id, { movimientoId: movManual.id });
  ok(agGp.estado === 'PAGADO' && agGp.movimientoId === movManual.id && (await get(CajaMayorMovimiento, movManual.id)).aguinaldoId === agG.id, 'marcar pagado por fuera: enlaza sin otro egreso', agGp);
  // Desde PLAN-aguinaldo-manual-parcial: anular un pago enlazado solo lo desenlaza (sin contra-asiento).
  const agGd = await call('anular-pago-aguinaldo', agG.id);
  ok(agGd.estado === 'APROBADO' && !(await get(CajaMayorMovimiento, movManual.id)).aguinaldoId, 'pagado por fuera: anular lo desenlaza', agGd);
  await call('marcar-aguinaldo-pagado-externo', agG.id, { movimientoId: movManual.id });

  // ===== G =====
  console.log('\n[G] Confirmar mes legado y permisos');
  const H: any = await nuevoFunc('HUGO', 2000000, '2026-01-01');
  await save(LiquidacionSueldo, { funcionario: H, periodo: '2026-11', fechaInicio: '2026-11-01', fechaFin: '2026-11-30', salarioBase: 2000000, totalHaberes: 2000000, totalDescuentos: 0, totalNeto: 2000000, monedaPago: pyg, estado: 'PAGADA' });
  await rejects(call('generar-liquidacion-borrador', { funcionarioId: H.id, periodo: '2026-12', periodoTrabajado: '2026-10', monedaPagoId: pyg.id }),
    /CONFIRMAR_MES_LEGADO/, 'sin confirmar: pide confirmar mes legado');
  const liqH = await call('generar-liquidacion-borrador', { funcionarioId: H.id, periodo: '2026-12', periodoTrabajado: '2026-10', monedaPagoId: pyg.id, confirmarMesLegado: true });
  ok(liqH?.id && liqH.periodoTrabajado === '2026-10' && liqH.estado === 'BORRADOR', 'confirmado: genera el borrador', liqH);

  const sinPermiso: any = await save(Usuario, { nickname: 'cajero', password: 'x', activo: true });
  actual = sinPermiso;
  const denegado = async (p: Promise<any>, name: string) => {
    try { await p; ok(false, name, 'no rechazó'); } catch (e: any) { ok(e?.code === 'FORBIDDEN', name, { code: e?.code, msg: e?.message }); }
  };
  await denegado(call('aprobar-aguinaldo', agG.id), 'sin RRHH_AGUINALDO_APROBAR: no aprueba');
  await denegado(call('volver-calculado-aguinaldo', agG.id), 'sin RRHH_AGUINALDO_APROBAR: no vuelve a CALCULADO');
  await denegado(call('pagar-aguinaldo', agG.id, pagoCaja), 'sin RRHH_AGUINALDO_PAGAR: no paga');
  await denegado(call('anular-pago-aguinaldo', agG.id, 'x'), 'sin RRHH_AGUINALDO_PAGAR: no anula el pago');
  await denegado(call('marcar-aguinaldo-pagado-externo', agG.id, { movimientoId: movManual.id }), 'sin RRHH_AGUINALDO_PAGAR: no marca pagado por fuera');
  ok((await get(Aguinaldo, agG.id)).estado === 'PAGADO', 'rechazos sin permiso no cambian el estado');
  actual = admin;

  // ===== F =====
  console.log('\n[F] Migración down/up');
  const qr = ds.createQueryRunner();
  await new AguinaldoSeparado1795300000000().down(qr);
  ok(!(await qr.hasColumn('liquidaciones_sueldo', 'periodo_trabajado')) && !(await qr.hasColumn('aguinaldos', 'fuente_pago')), 'down borra las columnas nuevas');
  ok(await qr.hasColumn('cajas_mayor_movimientos', 'aguinaldo_id'), 'down conserva cajas_mayor_movimientos.aguinaldo_id');
  const estadoTrasDown = (await qr.query(`SELECT estado FROM aguinaldos WHERE id = ${agG.id}`))[0]?.estado;
  ok(estadoTrasDown === 'PAGADO', 'down conserva el estado PAGADO', estadoTrasDown);
  await new AguinaldoSeparado1795300000000().up(qr);
  ok(await qr.hasColumn('aguinaldos', 'fuente_pago'), 'up de nuevo: idempotente');
  await qr.release();

  await ds.destroy();
  console.log(`\n[aguinaldo-separado] Resultado: ${passed} OK, ${failed} FALLARON.`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error('ERROR FATAL:', e); process.exit(1); });
