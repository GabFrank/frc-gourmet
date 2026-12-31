/**
 * E2E: vales en otra moneda en la liquidación de sueldo
 * (docs/planes/PLAN-vales-moneda-liquidacion.md).
 *
 *  A) Vale en ₲ → se descuenta igual que antes, sin observación.
 *  B) Vale R$ 1.600 con cotización 1.000 → ítem ₲ 1.600.000 con R$ y cotización a la vista.
 *  C) Vale R$ 94,89 → redondeo a ₲ entero (94.890).
 *  D) Vale en USD sin cotización → la generación falla con mensaje claro y no deja nada (rollback).
 *  E) Helper: moneda destino con decimales (₲ → R$) y misma moneda.
 *  F) Liquidación final: el vale en R$ entra convertido (o no entra si no cabe completo).
 *
 * Uso: npm run test:vales-moneda-liquidacion
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import { DataSource } from 'typeorm';

import { invokeHandlerWithContext } from '../electron/utils/handler-registry';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerLiquidacionSueldoHandlers, seedLiquidacionConceptos } from '../electron/handlers/liquidacion-sueldo.handler';
import { registerLiquidacionFinalHandlers } from '../electron/handlers/liquidacion-final.handler';
import { convertirMontoValeALiquidacion } from '../electron/utils/moneda.utils';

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
  const dbFile = path.join(tmpDir, 'test-vales-moneda-liquidacion.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const baseOptions = getDataSourceOptions(tmpDir);
  const ds = new DataSource({ ...(baseOptions as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  await ds.runMigrations({ transaction: 'each' });
  console.log('[vales-moneda] Migraciones OK.');

  const E = (p: string) => require(`../src/app/database/entities/${p}`);
  const { Usuario } = E('personas/usuario.entity');
  const { Permission } = E('personas/permission.entity');
  const { Role } = E('personas/role.entity');
  const { RolePermission } = E('personas/role-permission.entity');
  const { UsuarioRole } = E('personas/usuario-role.entity');
  const { Persona } = E('personas/persona.entity');
  const { Cargo } = E('rrhh/cargo.entity');
  const { Funcionario } = E('rrhh/funcionario.entity');
  const { Vale } = E('rrhh/vale.entity');
  const { LiquidacionSueldo } = E('rrhh/liquidacion-sueldo.entity');
  const { LiquidacionItem } = E('rrhh/liquidacion-item.entity');
  const { LiquidacionFinal } = E('rrhh/liquidacion-final.entity');
  const { LiquidacionFinalItem } = E('rrhh/liquidacion-final-item.entity');
  const { Moneda } = E('financiero/moneda.entity');
  const { MonedaCambio } = E('financiero/moneda-cambio.entity');

  const save = <T>(cls: any, data: any): Promise<T> => ds.getRepository(cls).save(ds.getRepository(cls).create(data));
  const call = (ch: string, ...args: any[]) => invokeHandlerWithContext(ch, undefined, ...args);

  const admin: any = await save(Usuario, { nickname: 'admin', password: 'x', activo: true });
  const role: any = await save(Role, { descripcion: 'ADMIN', activo: true });
  await save(UsuarioRole, { usuario: admin, role });
  for (const codigo of ['RRHH_LIQUIDACION_GENERAR', 'RRHH_LIQUIDACION_FINAL_GENERAR']) {
    const perm: any = await save(Permission, { codigo, descripcion: codigo, activo: true });
    await save(RolePermission, { role, permission: perm });
  }
  await seedLiquidacionConceptos(ds);
  registerLiquidacionSueldoHandlers(ds, () => admin);
  registerLiquidacionFinalHandlers(ds, () => admin);

  const pyg: any = await save(Moneda, { denominacion: 'GUARANI', simbolo: '₲', principal: true, activo: true, decimales: 0 });
  const brl: any = await save(Moneda, { denominacion: 'REAL', simbolo: 'R$', principal: false, activo: true, decimales: 2 });
  const usd: any = await save(Moneda, { denominacion: 'DOLAR', simbolo: '$', principal: false, activo: true, decimales: 2 });
  // Como en producción: fila guardada extranjera → principal.
  await save(MonedaCambio, { monedaOrigen: brl, monedaDestino: pyg, compraOficial: 1135, ventaOficial: 1175, compraLocal: 1000, ventaLocal: 1175, activo: true });
  const cargo: any = await save(Cargo, { nombre: 'COCINA', activo: true });

  const nuevoFunc = async (nombre: string, salario: number, ingreso = '2024-01-01') => {
    const persona: any = await save(Persona, { nombre, apellido: 'TEST', activo: true });
    return save<any>(Funcionario, { persona, cargo, fechaIngreso: ingreso, salarioBase: salario, monedaSalario: pyg, activo: true, ipsActivo: false, esJornalero: false });
  };
  const nuevoVale = (funcionario: any, moneda: any, monto: number, esAdelanto = true) =>
    save<any>(Vale, { funcionario, moneda, monto, fecha: '2026-11-10', estado: 'CONFIRMADO', esAdelanto });
  const itemsDe = (liqId: number) => ds.getRepository(LiquidacionItem).find({ where: { liquidacion: { id: liqId } } as any });

  // ===== A, B, C =====
  console.log('\n[A-C] Generar borrador con vales en ₲ y en R$');
  const david = await nuevoFunc('DAVID', 4000000);
  const vGs: any = await nuevoVale(david, pyg, 300000);
  const vBrl: any = await nuevoVale(david, brl, 1600);
  const vCent: any = await nuevoVale(david, brl, 94.89, false);
  const liq = await call('generar-liquidacion-borrador', { funcionarioId: david.id, periodo: '2026-12', periodoTrabajado: '2026-11', monedaPagoId: pyg.id });
  const its = await itemsDe(liq.id);
  const it = (valeId: number) => its.find((i: any) => i.referenciaTipo === 'VALE' && i.referenciaId === valeId) as any;
  ok(approx(it(vGs.id)?.monto, 300000) && !it(vGs.id)?.observacion, 'A) vale en ₲: igual que antes, sin observación', it(vGs.id));
  ok(approx(it(vBrl.id)?.monto, 1600000), 'B) vale R$ 1.600 → ₲ 1.600.000', it(vBrl.id)?.monto);
  ok(/R\$ 1\.600,00 × 1\.000 = ₲ 1\.600\.000/.test(it(vBrl.id)?.observacion || ''), 'B) observación con moneda original y cotización', it(vBrl.id)?.observacion);
  ok(approx(it(vCent.id)?.monto, 94890), 'C) vale R$ 94,89 → ₲ 94.890 (sin centavos)', it(vCent.id)?.monto);
  const liqDb: any = await ds.getRepository(LiquidacionSueldo).findOne({ where: { id: liq.id } });
  ok(approx(liqDb.totalNeto, 4000000 - 300000 - 1600000 - 94890), 'neto = salario − vales convertidos', liqDb.totalNeto);
  ok(Number(liqDb.totalNeto) % 1 === 0, 'neto en ₲ sin centavos', liqDb.totalNeto);

  // Regenerar: no duplica y mantiene la conversión.
  await call('generar-liquidacion-borrador', { funcionarioId: david.id, periodo: '2026-12', periodoTrabajado: '2026-11', monedaPagoId: pyg.id });
  const its2 = (await itemsDe(liq.id)).filter((i: any) => i.referenciaTipo === 'VALE');
  ok(its2.length === 3 && approx(its2.reduce((s: number, i: any) => s + Number(i.monto), 0), 1994890), 'regenerar: mismos 3 vales convertidos', its2.map((i: any) => i.monto));

  // ===== D =====
  console.log('\n[D] Vale en USD sin cotización');
  const otro = await nuevoFunc('REINILDA', 2500000);
  const vUsd: any = await nuevoVale(otro, usd, 100);
  await rejects(call('generar-liquidacion-borrador', { funcionarioId: otro.id, periodo: '2026-12', periodoTrabajado: '2026-11', monedaPagoId: pyg.id }),
    /Falta la cotización \$ → ₲ para descontar el vale #\d+/, 'D) sin cotización: no genera y avisa qué falta');
  const liqsOtro = await ds.getRepository(LiquidacionSueldo).count({ where: { funcionario: { id: otro.id } } as any });
  ok(liqsOtro === 0, 'D) rollback: no queda liquidación a medias', liqsOtro);
  const vUsdDb: any = await ds.getRepository(Vale).findOne({ where: { id: vUsd.id } });
  ok(!vUsdDb.liquidacionId && vUsdDb.estado === 'CONFIRMADO', 'D) el vale sigue libre', vUsdDb);
  // Con la cotización cargada, ahora sí.
  await save(MonedaCambio, { monedaOrigen: usd, monedaDestino: pyg, compraOficial: 7300, ventaOficial: 7400, compraLocal: 7250, ventaLocal: 7400, activo: true });
  const liqOtro = await call('generar-liquidacion-borrador', { funcionarioId: otro.id, periodo: '2026-12', periodoTrabajado: '2026-11', monedaPagoId: pyg.id });
  const itUsd: any = (await itemsDe(liqOtro.id)).find((i: any) => i.referenciaId === vUsd.id && i.referenciaTipo === 'VALE');
  ok(approx(itUsd?.monto, 725000), 'D) con cotización: USD 100 → ₲ 725.000', itUsd?.monto);

  // ===== E =====
  console.log('\n[E] Helper');
  const e1 = await convertirMontoValeALiquidacion(ds, { id: 1, monto: 1000000, moneda: pyg }, brl);
  ok(approx(e1.monto, 1000) && /÷ 1\.000,00/.test(e1.observacion || ''), 'E) ₲ 1.000.000 → R$ 1.000,00 (divide)', e1);
  const e2 = await convertirMontoValeALiquidacion(ds, { id: 2, monto: 10.555, moneda: brl }, brl);
  ok(e2.tasa === 1 && !e2.observacion, 'E) misma moneda: sin conversión', e2);
  const e3 = await convertirMontoValeALiquidacion(ds, { id: 3, monto: 1, moneda: usd }, brl);
  ok(approx(e3.monto, 7.25), 'E) USD → R$ cruzando por ₲ (7.250 / 1.000)', e3);

  // ===== F =====
  console.log('\n[F] Liquidación final');
  const fin = await nuevoFunc('FINAL', 3000000, '2020-01-01');
  const vFin: any = await nuevoVale(fin, brl, 200);
  const lf = await call('generar-liquidacion-final', { funcionarioId: fin.id, fechaEgreso: '2026-12-10', motivoEgreso: 'DESPIDO_INJUSTIFICADO' });
  const lfItems: any[] = await ds.getRepository(LiquidacionFinalItem).find({ where: { liquidacionFinal: { id: lf.id } } as any });
  const lfVale = lfItems.find((i: any) => i.referenciaTipo === 'VALE' && i.referenciaId === vFin.id);
  const lfDb: any = await ds.getRepository(LiquidacionFinal).findOne({ where: { id: lf.id } });
  ok(Number(lfDb.totalHaberes) > 200000, 'F) hay haberes para descontar el vale', lfDb?.totalHaberes);
  ok(approx(lfVale?.monto, 200000) && /R\$ 200,00 × 1\.000/.test(lfVale?.descripcion || ''), 'F) vale R$ 200 → ₲ 200.000 con la cotización en la descripción', lfVale);

  await ds.destroy();
  console.log(`\n[vales-moneda] Resultado: ${passed} OK, ${failed} FALLARON.`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error('ERROR FATAL:', e); process.exit(1); });
