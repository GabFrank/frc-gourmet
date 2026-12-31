/**
 * E2E: aguinaldo con monto a mano, pago parcial y mixto, y pagos hechos por
 * fuera (docs/planes/PLAN-aguinaldo-manual-parcial.md).
 *
 *  A) Monto a mano: se fija con motivo, recalcular y aprobar no lo pisan; quitarlo.
 *  B) Jornalero sin salario: crear-aguinaldo-manual (APROBADO); duplicado rechaza.
 *  C) Pago parcial y mixto (caja + banco): PARCIAL → PAGADO, saldos, no pasa el saldo.
 *  D) Anular una línea recalcula el estado y restituye solo esa plata.
 *  E) Enlazar egresos por fuera (caja y banco): sin egreso doble, no dos veces,
 *     no más que el saldo, lista de sin enlazar; anular desenlaza.
 *  F) Liquidación usa el monto a pagar; recibo PDF en PARCIAL; permisos.
 *  G) Migración: copia los pagos aparte viejos a aguinaldo_pagos; down/up.
 *
 * Uso: npm run test:aguinaldo-manual-parcial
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
import { AguinaldoManualParcial1796200000000 } from '../src/app/database/migrations/1796200000000-AguinaldoManualParcial';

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
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, 'test-aguinaldo-manual-parcial.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const ds = new DataSource({ ...(getDataSourceOptions(tmpDir) as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  await ds.runMigrations({ transaction: 'each' });
  console.log('[aguinaldo-manual-parcial] Migraciones OK.');

  const E = (p: string) => require(`../src/app/database/entities/${p}`);
  const { Usuario } = E('personas/usuario.entity');
  const { Permission } = E('personas/permission.entity');
  const { Role } = E('personas/role.entity');
  const { RolePermission } = E('personas/role-permission.entity');
  const { UsuarioRole } = E('personas/usuario-role.entity');
  const { Persona } = E('personas/persona.entity');
  const { Cargo } = E('rrhh/cargo.entity');
  const { Funcionario } = E('rrhh/funcionario.entity');
  const { Aguinaldo } = E('rrhh/aguinaldo.entity');
  const { AguinaldoPago } = E('rrhh/aguinaldo-pago.entity');
  const { Moneda } = E('financiero/moneda.entity');
  const { CajaMayor } = E('financiero/caja-mayor.entity');
  const { CajaMayorSaldo } = E('financiero/caja-mayor-saldo.entity');
  const { CajaMayorMovimiento } = E('financiero/caja-mayor-movimiento.entity');
  const { CuentaBancaria } = E('financiero/cuenta-bancaria.entity');
  const { MovimientoBancario } = E('financiero/movimiento-bancario.entity');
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
  const lineaCaja = (monto: number) => ({ fuente: 'CAJA_MAYOR', monto, cajaMayorId: caja.id, monedaId: pyg.id, formaPagoId: formaPago.id });
  const lineaBanco = (monto: number) => ({ fuente: 'CUENTA_BANCARIA', monto, cuentaBancariaId: banco.id });
  const saldoCaja = async () => Number((await ds.getRepository(CajaMayorSaldo).findOne({ where: { cajaMayor: { id: caja.id }, moneda: { id: pyg.id }, formaPago: { id: formaPago.id } } }))?.saldo);
  const saldoBanco = async () => Number((await get(CuentaBancaria, banco.id)).saldo);
  const nuevoFunc = async (nombre: string, salario: number, ingreso: string, esJornalero = false) => {
    const persona: any = await save(Persona, { nombre, apellido: 'TEST', activo: true });
    return save<any>(Funcionario, { persona, cargo, fechaIngreso: ingreso, salarioBase: salario, monedaSalario: pyg, activo: true, ipsActivo: false, esJornalero });
  };
  const ver = async (id: number) => (await call('get-aguinaldos', { anio: 2026 })).find((a: any) => a.id === id);

  // ===== A =====
  console.log('\n[A] Monto a mano');
  const D: any = await nuevoFunc('DAVID', 3000000, '2021-06-01');
  await call('calcular-aguinaldos-anio', 2026);
  let agD: any = (await call('get-aguinaldos', { funcionarioId: D.id }))[0];
  ok(approx(agD.montoCalculado, 3000000) && agD.montoAPagar === 3000000, 'calculado 3M y a pagar = calculado', agD);
  await rejects(call('fijar-monto-aguinaldo', agD.id, { monto: 3992000 }), /motivo/, 'sin motivo: rechaza');
  await rejects(call('fijar-monto-aguinaldo', agD.id, { monto: 0, motivo: 'x' }), /mayor a cero/, 'monto cero: rechaza');
  agD = await call('fijar-monto-aguinaldo', agD.id, { monto: 3992000, motivo: 'Monto decidido por Gabriel' });
  ok(approx(agD.montoManual, 3992000) && agD.montoManualMotivo === 'Monto decidido por Gabriel' && agD.montoManualPorId === admin.id && !!agD.montoManualEn, 'fija monto, motivo, quién y cuándo', agD);
  ok(agD.estado === 'CALCULADO', 'fijar no aprueba solo', agD.estado);
  await ds.getRepository(Funcionario).update({ id: D.id }, { salarioBase: 3500000 });
  await call('calcular-aguinaldos-anio', 2026);
  agD = await ver(agD.id);
  ok(approx(agD.montoCalculado, 3500000) && approx(agD.montoManual, 3992000) && agD.montoAPagar === 3992000, 'recalcular actualiza el calculado y no pisa el manual', agD);
  agD = await call('aprobar-aguinaldo', agD.id);
  ok(agD.estado === 'APROBADO' && approx(agD.montoManual, 3992000), 'aprobar no pisa el manual', agD);
  const Q: any = await nuevoFunc('QUITA', 3000000, '2026-01-01');
  await call('calcular-aguinaldos-anio', 2026);
  let agQ: any = (await call('get-aguinaldos', { funcionarioId: Q.id }))[0];
  await call('fijar-monto-aguinaldo', agQ.id, { monto: 100, motivo: 'x' });
  agQ = await call('fijar-monto-aguinaldo', agQ.id, { monto: null });
  ok(agQ.montoManual === null && (await ver(agQ.id)).montoAPagar === 3000000, 'quitar el manual vuelve al calculado', agQ);

  // ===== B =====
  console.log('\n[B] Jornalero sin salario');
  const J: any = await nuevoFunc('IDALINA', 0, '2026-07-09', true);
  await call('calcular-aguinaldos-anio', 2026);
  ok(!(await call('get-aguinaldos', { funcionarioId: J.id })).length, 'el cálculo no le crea aguinaldo (salario 0)');
  let agJ: any = await call('crear-aguinaldo-manual', { funcionarioId: J.id, anio: 2026, monto: 1471000, motivo: 'Monto decidido por Gabriel' });
  ok(agJ.estado === 'APROBADO' && approx(agJ.montoManual, 1471000) && Number(agJ.montoCalculado) === 0, 'crear manual: APROBADO con el monto', agJ);
  await rejects(call('crear-aguinaldo-manual', { funcionarioId: J.id, anio: 2026, monto: 1, motivo: 'x' }), /Ya existe/, 'duplicado del año: rechaza');
  await rejects(call('crear-aguinaldo-manual', { funcionarioId: D.id, anio: 2026, monto: 1, motivo: 'x' }), /Ya existe/, 'quien ya tiene calculado: rechaza (se fija el monto)');
  await call('calcular-aguinaldos-anio', 2026);
  ok(approx((await ver(agJ.id)).montoManual, 1471000) && (await ver(agJ.id)).estado === 'APROBADO', 'recalcular no toca el manual del jornalero');

  // ===== C =====
  console.log('\n[C] Pago parcial y mixto');
  const c0 = await saldoCaja(), b0 = await saldoBanco();
  await rejects(call('pagar-aguinaldo', agD.id, { lineas: [lineaCaja(3000000), lineaBanco(1000000)] }), /saldo pendiente/, 'pagos que pasan el saldo: rechaza');
  ok(approx(await saldoCaja(), c0) && approx(await saldoBanco(), b0), 'el rechazo no mueve plata');
  agD = await call('pagar-aguinaldo', agD.id, { lineas: [lineaCaja(1000000), lineaBanco(500000)] });
  let vD = await ver(agD.id);
  ok(vD.estado === 'PARCIAL' && vD.montoPagado === 1500000 && vD.saldoPendiente === 2492000 && vD.pagos.length === 2, 'mixto parcial: PARCIAL, pagado y saldo', vD);
  ok(approx(await saldoCaja(), c0 - 1000000) && approx(await saldoBanco(), b0 - 500000), 'caja y banco bajan cada uno lo suyo');
  const mbD: any = await get(MovimientoBancario, vD.pagos.find((p: any) => p.fuente === 'CUENTA_BANCARIA').movimientoBancarioId);
  ok(mbD.aguinaldoId === agD.id && mbD.tipoMovimiento === 'SALIDA_MANUAL', 'salida bancaria marcada con el aguinaldo', mbD);
  const liqD = await call('generar-liquidacion-borrador', { funcionarioId: D.id, periodo: '2026-12', periodoTrabajado: '2026-11', monedaPagoId: pyg.id, incluirAguinaldo: true });
  ok(!(await call('get-liquidacion-sueldo', liqD.id)).items.some((i: any) => i.referenciaTipo === 'AGUINALDO'), 'PARCIAL no entra en el sueldo');
  await call('anular-liquidacion-sueldo', liqD.id, 'test');
  await rejects(call('fijar-monto-aguinaldo', agD.id, { monto: 1000000, motivo: 'x' }), /no puede ser menor/, 'bajar el monto debajo de lo pagado: rechaza');
  await rejects(call('fijar-monto-aguinaldo', agD.id, { monto: null }), /tiene pagos/, 'quitar el manual con pagos: rechaza');
  agD = await call('pagar-aguinaldo', agD.id, lineaCaja(0)); // payload viejo: paga el saldo entero
  vD = await ver(agD.id);
  ok(vD.estado === 'PAGADO' && vD.saldoPendiente === 0 && approx(await saldoCaja(), c0 - 1000000 - 2492000), 'payload viejo paga el saldo: PAGADO', vD);
  await rejects(call('pagar-aguinaldo', agD.id, { lineas: [lineaCaja(1)] }), /APROBADO o PARCIAL/, 'pagado: no se paga otra vez');

  // ===== D =====
  console.log('\n[D] Anular una línea');
  const pBanco = vD.pagos.find((p: any) => p.fuente === 'CUENTA_BANCARIA');
  agD = await call('anular-pago-aguinaldo', agD.id, { pagoId: pBanco.id, motivo: 'test' });
  vD = await ver(agD.id);
  ok(vD.estado === 'PARCIAL' && vD.saldoPendiente === 500000 && approx(await saldoBanco(), b0), 'anular la línea de banco: PARCIAL y vuelve la plata al banco', vD);
  ok(approx(await saldoCaja(), c0 - 3492000), 'la caja no se toca');
  await rejects(call('anular-pago-aguinaldo', agD.id, { pagoId: pBanco.id }), /no encontrado/, 'anular la misma línea dos veces: rechaza');
  agD = await call('anular-pago-aguinaldo', agD.id, 'todo');
  vD = await ver(agD.id);
  ok(vD.estado === 'APROBADO' && vD.montoPagado === 0 && approx(await saldoCaja(), c0) && approx(await saldoBanco(), b0), 'anular todo: APROBADO y saldos como al principio', vD);

  // ===== E =====
  console.log('\n[E] Pagos hechos por fuera');
  const movA: any = await save(CajaMayorMovimiento, { cajaMayor: caja, tipoMovimiento: 'EGRESO_GASTO', moneda: pyg, formaPago, monto: 1000000, fecha: new Date(), observacion: 'AGUINALDO 2026 - IDALINA' });
  const mbA: any = await save(MovimientoBancario, { cuentaBancaria: banco, tipoMovimiento: 'SALIDA_MANUAL', monto: 471000, fecha: new Date(), observacion: 'AGUINALDO 2026 - IDALINA', anulado: false });
  const movOtro: any = await save(CajaMayorMovimiento, { cajaMayor: caja, tipoMovimiento: 'EGRESO_GASTO', moneda: pyg, formaPago, monto: 5000000, fecha: new Date(), observacion: 'AGUINALDO 2026 - OTRO' });
  const ingreso: any = await save(CajaMayorMovimiento, { cajaMayor: caja, tipoMovimiento: 'AJUSTE_POSITIVO', moneda: pyg, formaPago, monto: 1000, fecha: new Date(), observacion: 'AGUINALDO ajuste' });
  const lista = await call('get-movimientos-aguinaldo-sin-enlazar', { anio: 2026 });
  ok(lista.some((m: any) => m.movimientoId === movA.id) && lista.some((m: any) => m.movimientoBancarioId === mbA.id) && !lista.some((m: any) => m.movimientoId === ingreso.id),
    'sin enlazar: egresos de caja y banco con AGUINALDO, sin ingresos', lista);
  const c1 = await saldoCaja(), b1 = await saldoBanco();
  await rejects(call('marcar-aguinaldo-pagado-externo', agJ.id, { movimientoId: ingreso.id }), /no es un egreso/, 'enlazar un ingreso: rechaza');
  await rejects(call('marcar-aguinaldo-pagado-externo', agJ.id, { movimientoId: movOtro.id }), /saldo pendiente/, 'enlazar más que el saldo: rechaza');
  await rejects(call('marcar-aguinaldo-pagado-externo', agJ.id, {}), /uno solo/, 'sin movimiento: rechaza');
  agJ = await call('marcar-aguinaldo-pagado-externo', agJ.id, { movimientoId: movA.id });
  ok(agJ.estado === 'PARCIAL' && (await get(CajaMayorMovimiento, movA.id)).aguinaldoId === agJ.id, 'enlazar caja: PARCIAL y movimiento marcado', agJ);
  await rejects(call('marcar-aguinaldo-pagado-externo', agD.id, { movimientoId: movA.id }), /enlazado a otro/, 'el mismo movimiento en otro aguinaldo: rechaza');
  agJ = await call('marcar-aguinaldo-pagado-externo', agJ.id, { movimientoBancarioId: mbA.id });
  const vJ = await ver(agJ.id);
  ok(vJ.estado === 'PAGADO' && vJ.montoPagado === 1471000 && approx(vJ.montoManual, 1471000), 'enlazar banco: PAGADO y el monto no se pisa', vJ);
  ok(approx(await saldoCaja(), c1) && approx(await saldoBanco(), b1), 'enlazar no genera otro egreso');
  const lista2 = await call('get-movimientos-aguinaldo-sin-enlazar', { anio: 2026 });
  ok(!lista2.some((m: any) => m.movimientoId === movA.id || m.movimientoBancarioId === mbA.id), 'ya no aparecen como sin enlazar');
  await rejects(call('anular-caja-mayor-movimiento', movA.id, 'x'), /aguinaldo/, 'anular desde Caja Mayor el enlazado: bloqueado');
  const pExt = vJ.pagos.find((p: any) => p.fuente === 'CUENTA_BANCARIA');
  await call('anular-pago-aguinaldo', agJ.id, { pagoId: pExt.id, motivo: 'test' });
  ok((await ver(agJ.id)).estado === 'PARCIAL' && !(await get(MovimientoBancario, mbA.id)).aguinaldoId && approx(await saldoBanco(), b1), 'anular el enlace de banco: desenlaza sin contra-asiento');
  // Parte de un movimiento: monto menor al del movimiento.
  const D2: any = await nuevoFunc('DOS', 0, '2026-08-01', true);
  const agD2: any = await call('crear-aguinaldo-manual', { funcionarioId: D2.id, anio: 2026, monto: 300000, motivo: 'x' });
  await rejects(call('marcar-aguinaldo-pagado-externo', agD2.id, { movimientoBancarioId: mbA.id, monto: 500000 }), /pasa el del movimiento|saldo/, 'monto mayor al movimiento: rechaza');
  const agD2b = await call('marcar-aguinaldo-pagado-externo', agD2.id, { movimientoBancarioId: mbA.id, monto: 300000 });
  ok(agD2b.estado === 'PAGADO', 'enlazar parte de un movimiento', agD2b);

  // ===== F =====
  console.log('\n[F] Liquidación, recibo y permisos');
  const L: any = await nuevoFunc('LIQ', 3000000, '2026-01-01');
  await call('calcular-aguinaldos-anio', 2026);
  let agL: any = (await call('get-aguinaldos', { funcionarioId: L.id }))[0];
  await call('fijar-monto-aguinaldo', agL.id, { monto: 2971000, motivo: 'mínimo' });
  await call('aprobar-aguinaldo', agL.id);
  const liqL = await call('generar-liquidacion-borrador', { funcionarioId: L.id, periodo: '2026-12', periodoTrabajado: '2026-11', monedaPagoId: pyg.id, incluirAguinaldo: true });
  const itL = (await call('get-liquidacion-sueldo', liqL.id)).items.find((i: any) => i.referenciaTipo === 'AGUINALDO');
  ok(itL && approx(itL.monto, 2971000), 'la liquidación usa el monto a pagar (manual)', itL);
  await rejects(call('fijar-monto-aguinaldo', agL.id, { monto: 1, motivo: 'x' }), /liquidación/, 'reservado en liquidación: no se cambia el monto');
  await call('anular-liquidacion-sueldo', liqL.id, 'test');
  const recibo = await call('export-recibo-aguinaldo-pdf', agJ.id);
  ok(recibo?.mimeType === 'application/pdf' && Buffer.from(recibo.base64, 'base64').subarray(0, 4).toString() === '%PDF', 'recibo en PARCIAL: PDF', recibo?.filename);
  const xls = await call('export-reporte-aguinaldo-anual-excel', 2026);
  ok(!!xls?.base64, 'reporte anual Excel');

  const sinPermiso: any = await save(Usuario, { nickname: 'cajero', password: 'x', activo: true });
  actual = sinPermiso;
  const denegado = async (p: Promise<any>, name: string) => {
    try { await p; ok(false, name, 'no rechazó'); } catch (e: any) { ok(e?.code === 'FORBIDDEN', name, { code: e?.code, msg: e?.message }); }
  };
  await denegado(call('fijar-monto-aguinaldo', agL.id, { monto: 5, motivo: 'x' }), 'sin RRHH_AGUINALDO_APROBAR: no fija monto');
  await denegado(call('crear-aguinaldo-manual', { funcionarioId: L.id, anio: 2025, monto: 5, motivo: 'x' }), 'sin RRHH_AGUINALDO_APROBAR: no crea');
  await denegado(call('pagar-aguinaldo', agL.id, { lineas: [lineaCaja(1)] }), 'sin RRHH_AGUINALDO_PAGAR: no paga');
  await denegado(call('marcar-aguinaldo-pagado-externo', agL.id, { movimientoId: movOtro.id }), 'sin RRHH_AGUINALDO_PAGAR: no enlaza');
  actual = admin;

  // ===== G =====
  console.log('\n[G] Migración');
  const qr = ds.createQueryRunner();
  const M: any = await nuevoFunc('VIEJO', 2000000, '2026-01-01');
  const movViejo: any = await save(CajaMayorMovimiento, { cajaMayor: caja, tipoMovimiento: 'EGRESO_SALARIO', moneda: pyg, formaPago, monto: 2000000, fecha: new Date(), observacion: 'viejo' });
  const agViejo: any = await save(Aguinaldo, { funcionario: M, anio: 2025, montoCalculado: 2000000, mesesTrabajados: 12, estado: 'PAGADO', fuentePago: 'CAJA_MAYOR', movimientoId: movViejo.id, fechaPago: new Date() });
  await new AguinaldoManualParcial1796200000000().down(qr);
  ok(!(await qr.hasTable('aguinaldo_pagos')) && !(await qr.hasColumn('aguinaldos', 'monto_manual')) && !(await qr.hasColumn('movimientos_bancarios', 'aguinaldo_id')), 'down borra tabla y columnas');
  await new AguinaldoManualParcial1796200000000().up(qr);
  const copiados = await qr.query(`SELECT * FROM aguinaldo_pagos WHERE aguinaldo_id = ${agViejo.id}`);
  ok(copiados.length === 1 && approx(copiados[0].monto, 2000000) && copiados[0].caja_mayor_movimiento_id === movViejo.id, 'up copia el pago aparte viejo', copiados);
  const todos = await qr.query(`SELECT COUNT(*) AS n FROM aguinaldo_pagos`);
  ok(Number(todos[0].n) >= 1, 'up de nuevo: crea la tabla', todos);
  await new AguinaldoManualParcial1796200000000().up(qr);
  ok((await qr.query(`SELECT * FROM aguinaldo_pagos WHERE aguinaldo_id = ${agViejo.id}`)).length === 1, 'up dos veces: idempotente');
  await qr.release();
  void AguinaldoPago;

  await ds.destroy();
  console.log(`\n[aguinaldo-manual-parcial] Resultado: ${passed} OK, ${failed} FALLARON.`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error('ERROR FATAL:', e); process.exit(1); });
