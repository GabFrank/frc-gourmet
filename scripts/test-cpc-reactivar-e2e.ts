/**
 * E2E reactivar-cuenta-por-cobrar / reactivar-cpc-lote (#380): deshacer la
 * cancelación manual de una CPC sin cobros. Cancelar y reactivar deja saldo,
 * cuotas y saldo por movimientos como estaban.
 *
 * Uso: npm run test:cpc-reactivar
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import { DataSource } from 'typeorm';

import { invokeHandler } from '../electron/utils/handler-registry';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerCajaMayorHandlers } from '../electron/handlers/caja-mayor.handler';
import { registerCuentasPorCobrarHandlers } from '../electron/handlers/cuentas-por-cobrar.handler';
import { registerMovimientosClienteHandlers } from '../electron/handlers/movimientos-cliente.handler';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}

async function esperaError(fn: () => Promise<any>, patron: RegExp, name: string) {
  try {
    await fn();
    ok(false, name, 'no lanzó');
  } catch (e: any) {
    ok(patron.test(e?.message || ''), name, e?.message);
  }
}

async function main() {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, 'test-cpc-reactivar.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);

  const base = getDataSourceOptions(tmpDir);
  const ds = new DataSource({ ...(base as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  await ds.runMigrations({ transaction: 'each' });
  console.log('[cpc-reactivar] Migraciones OK.');

  const E = (p: string) => require(`../src/app/database/entities/${p}`);
  const { Usuario } = E('personas/usuario.entity');
  const { Role } = E('personas/role.entity');
  const { Permission } = E('personas/permission.entity');
  const { RolePermission } = E('personas/role-permission.entity');
  const { UsuarioRole } = E('personas/usuario-role.entity');
  const { Persona } = E('personas/persona.entity');
  const { Cliente } = E('personas/cliente.entity');
  const { Moneda } = E('financiero/moneda.entity');
  const { CuentaPorCobrar } = E('financiero/cuenta-por-cobrar.entity');
  const { CuentaPorCobrarCuota } = E('financiero/cuenta-por-cobrar-cuota.entity');

  const save = (ent: any, data: any) =>
    ds.getRepository(ent).save(ds.getRepository(ent).create(data as any) as any);

  const admin: any = await save(Usuario, { nickname: 'admin', password: 'x', activo: true });
  const role: any = await save(Role, { descripcion: 'ADMIN', activo: true });
  for (const cod of ['CPC_COBRAR', 'CPC_CANCELAR', 'CPC_GESTIONAR']) {
    const perm: any = await save(Permission, { codigo: cod, descripcion: cod, activo: true });
    await save(RolePermission, { role, permission: perm });
  }
  await save(UsuarioRole, { usuario: admin, role });

  const pyg: any = await save(Moneda, { denominacion: 'GUARANI', simbolo: 'Gs', principal: true, decimales: 0, activo: true });
  const persona: any = await save(Persona, { nombre: 'EUDELIO', apellido: 'PRUEBA', activo: true });
  const cliente: any = await save(Cliente, { persona, saldoActual: 0, activo: true });
  const persona2: any = await save(Persona, { nombre: 'OTRO', apellido: 'CLIENTE', activo: true });
  const otro: any = await save(Cliente, { persona: persona2, saldoActual: 0, activo: true });
  const sinPerm: any = await save(Usuario, { nickname: 'sinperm', password: 'x', activo: true });

  registerCajaMayorHandlers(ds, () => admin);
  let actual: any = admin;
  registerCuentasPorCobrarHandlers(ds, () => actual);
  registerMovimientosClienteHandlers(ds, () => admin);


  const { MovimientoCliente } = E('financiero/movimiento-cliente.entity');
  const crearCpc = async (cli: any, montos: number[], estado = 'ACTIVO', cobrado = 0) => {
    const total = montos.reduce((s, m) => s + m, 0);
    const cpc: any = await save(CuentaPorCobrar, {
      cliente: cli, tipo: 'CREDITO_VENTA', descripcion: 'CONSUMO', montoTotal: total,
      montoCobrado: cobrado, cantidadCuotas: montos.length, fechaInicio: new Date(), moneda: pyg, estado,
    });
    for (let i = 0; i < montos.length; i++) {
      await save(CuentaPorCobrarCuota, {
        cuentaPorCobrar: cpc, numero: i + 1, fechaVencimiento: new Date(), monto: montos[i],
        montoCobrado: i === 0 ? cobrado : 0, estado: i === 0 && cobrado > 0 ? 'PARCIAL' : 'PENDIENTE',
      });
    }
    if (estado === 'ACTIVO') {
      const c: any = await ds.getRepository(Cliente).findOne({ where: { id: cli.id } });
      c.saldoActual = Number(c.saldoActual) - cobrado + total;
      await ds.getRepository(Cliente).save(c);
    }
    return cpc;
  };
  const foto = async () => JSON.stringify({
    cpc: await ds.query('SELECT id, estado, motivo_cancelacion FROM cuentas_por_cobrar ORDER BY id'),
    cuotas: await ds.query('SELECT id, estado FROM cuentas_por_cobrar_cuotas ORDER BY id'),
    cli: await ds.query('SELECT id, saldo_actual FROM clientes ORDER BY id'),
    mov: await ds.query('SELECT COUNT(*) AS n FROM movimientos_cliente'),
  });
  const saldo = async (cli: any) => Number((await ds.getRepository(Cliente).findOne({ where: { id: cli.id } }) as any).saldoActual);
  const saldoMov = async (cli: any) => {
    const r: any[] = await ds.query(`SELECT tipo, monto FROM movimientos_cliente WHERE cliente_id = ?`, [cli.id]);
    return r.reduce((s, m) => s + (['CARGO', 'AJUSTE_POSITIVO'].includes(m.tipo) ? Number(m.monto) : ['PAGO', 'AJUSTE_NEGATIVO'].includes(m.tipo) ? -Number(m.monto) : 0), 0);
  };
  const estadoCpc = async (id: number) => (await ds.query('SELECT estado, fecha_cancelacion, motivo_cancelacion, observacion FROM cuentas_por_cobrar WHERE id = ?', [id]))[0];
  const estadosCuotas = async (id: number) => (await ds.query('SELECT estado FROM cuentas_por_cobrar_cuotas WHERE cuenta_por_cobrar_id = ? ORDER BY numero', [id])).map((r: any) => r.estado).join(',');

  // --- individual: cancelar → reactivar vuelve al estado original
  const a1 = await crearCpc(cliente, [10_000, 20_000]);
  const s0 = await saldo(cliente);
  const cuotas0 = await estadosCuotas(a1.id);
  await invokeHandler('cancelar-cuenta-por-cobrar', { id: a1.id, motivo: 'error saneamiento' });
  ok(await saldo(cliente) === s0 - 30_000, 'cancelar baja el saldo');
  ok(await estadosCuotas(a1.id) === 'CANCELADO,CANCELADO', 'cuotas canceladas');
  const smov0 = await saldoMov(cliente);

  await esperaError(() => invokeHandler('reactivar-cuenta-por-cobrar', { id: a1.id }), /motivo/i, 'sin motivo → error');
  actual = sinPerm;
  await esperaError(() => invokeHandler('reactivar-cuenta-por-cobrar', { id: a1.id, motivo: 'x' }), /permis|CPC_CANCELAR/i, 'sin permiso → error');
  actual = admin;

  const r = await invokeHandler('reactivar-cuenta-por-cobrar', { id: a1.id, motivo: 'cancelada por error' });
  ok(r?.success === true, 'reactivar ok');
  const e1 = await estadoCpc(a1.id);
  ok(e1.estado === 'ACTIVO' && e1.fecha_cancelacion == null && e1.motivo_cancelacion == null, 'CPC ACTIVO sin datos de cancelación', e1);
  ok(/REACTIVADA \d\d\/\d\d\/\d{4}: CANCELADA POR ERROR/.test(e1.observacion || ''), 'observación con la reactivación', e1.observacion);
  ok(await estadosCuotas(a1.id) === cuotas0, 'cuotas vuelven a PENDIENTE', await estadosCuotas(a1.id));
  ok(await saldo(cliente) === s0, 'saldo del cliente igual al original');
  ok(await saldoMov(cliente) === smov0 + 30_000, 'saldo por movimientos sube lo reactivado');
  const movs: any[] = await ds.query(`SELECT tipo, monto, observacion FROM movimientos_cliente WHERE cuenta_por_cobrar_id = ? ORDER BY id`, [a1.id]);
  ok(movs.length === 2 && movs[0].tipo === 'AJUSTE_NEGATIVO' && movs[1].tipo === 'AJUSTE_POSITIVO' && Number(movs[1].monto) === 30_000, 'traza: negativo de la cancelación + positivo de la reactivación', movs);

  await esperaError(() => invokeHandler('reactivar-cuenta-por-cobrar', { id: a1.id, motivo: 'otra vez' }), /CANCELADA/i, 'reactivar dos veces → error');
  // cancelar de nuevo y volver a reactivar sí se puede
  await invokeHandler('cancelar-cuenta-por-cobrar', { id: a1.id, motivo: 'segunda' });
  await invokeHandler('reactivar-cuenta-por-cobrar', { id: a1.id, motivo: 'segunda vuelta' });
  ok((await estadoCpc(a1.id)).estado === 'ACTIVO' && await saldo(cliente) === s0, 'cancelar → reactivar dos veces cuadra');

  // --- con cobros
  const conCobro = await crearCpc(cliente, [7_000], 'CANCELADO', 2_000);
  await esperaError(() => invokeHandler('reactivar-cuenta-por-cobrar', { id: conCobro.id, motivo: 'x' }), /cobros/i, 'CPC con cobros → error');
  // --- cancelada por otro camino (sin traza de cancelación manual)
  const otraVia = await crearCpc(cliente, [4_000], 'CANCELADO');
  await esperaError(() => invokeHandler('reactivar-cuenta-por-cobrar', { id: otraVia.id, motivo: 'x' }), /anulación o edición/i, 'cancelada por la venta → error');
  // --- venta de origen cancelada
  const { Venta } = E('ventas/venta.entity');
  let ventaCancelada: any = null;
  try { ventaCancelada = await save(Venta, { estado: 'CANCELADA' }); } catch { /* venta exige más campos */ }
  if (ventaCancelada) {
    const deVenta = await crearCpc(cliente, [6_000]);
    await ds.query('UPDATE cuentas_por_cobrar SET venta_id = ? WHERE id = ?', [ventaCancelada.id, deVenta.id]);
    await invokeHandler('cancelar-cuenta-por-cobrar', { id: deVenta.id, motivo: 'x' });
    await esperaError(() => invokeHandler('reactivar-cuenta-por-cobrar', { id: deVenta.id, motivo: 'x' }), /venta de origen está cancelada/i, 'venta cancelada → error');
  } else console.log('  · (sin venta mínima: se saltea el caso venta cancelada)');

  // --- lote
  const l1 = await crearCpc(otro, [11_000]);
  const l2 = await crearCpc(otro, [22_000, 3_000]);
  await invokeHandler('cancelar-cpc-lote', { ids: [l1.id, l2.id], motivo: 'lote error', esperado: { cantidad: 2, total: 36_000 } });
  const sOtro = await saldo(otro);
  await esperaError(() => invokeHandler('reactivar-cpc-lote', { motivo: 'x', simular: true }), /ids/i, 'lote sin ids → error');
  await esperaError(() => invokeHandler('reactivar-cpc-lote', { ids: [l1.id], motivo: 'x' }), /esperado/i, 'lote real sin esperado → error');
  const antes = await foto();
  const sim: any = await invokeHandler('reactivar-cpc-lote', { ids: [l1.id, l2.id, a1.id, conCobro.id, 999999], motivo: 'lote', simular: true });
  ok(sim.simulado && sim.cantidadReactivadas === 2 && sim.total === 36_000, 'simulación cuenta 2 por 36.000', sim);
  const razones = sim.saltadas.map((x: any) => `${x.id}:${x.razon}`).join(',');
  ok(razones === `${a1.id}:NO_CANCELADA,${conCobro.id}:CON_COBROS,999999:NO_EXISTE`, 'saltadas con su razón', razones);
  ok(await foto() === antes, 'simular no cambia nada');
  await esperaError(() => invokeHandler('reactivar-cpc-lote', { ids: [l1.id, l2.id], motivo: 'lote', esperado: { cantidad: 2, total: 35_000 } }), /no coincide/i, 'esperado distinto → error');
  ok(await foto() === antes, 'esperado distinto no cambia nada');
  const real: any = await invokeHandler('reactivar-cpc-lote', { ids: [l2.id, l1.id, l1.id], motivo: 'lote', esperado: { cantidad: 2, total: 36_000 } });
  ok(!real.simulado && real.cantidadReactivadas === 2, 'lote real reactiva 2 (ids repetidos una vez)', real);
  ok(await saldo(otro) === sOtro + 36_000, 'saldo del otro cliente vuelve');
  ok(await estadosCuotas(l2.id) === 'PENDIENTE,PENDIENTE', 'cuotas del lote PENDIENTE');

  await ds.destroy();
  console.log(`\n[cpc-reactivar] ${passed} ok, ${failed} fallas`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
