/**
 * Nube fase 0: bandeja de pedidos remotos del lado de la nube (SQLite).
 * A) cerrada no acepta pedidos  B) abierta: PENDIENTE → TOMADO → APLICADO
 * C) TOMADO vencido vuelve a PENDIENTE  D) cerrar cancela los PENDIENTES
 * E) resultado repetido es idempotente
 *
 * Uso: npm run test:nube-bandeja
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import { DataSource } from 'typeorm';
import {
  MAX_INTENTOS, asegurarEsquemaBandeja, crearPedidoVale, listarPedidos, ponerBandejaAbierta, registrarResultado, tomarPendientes,
} from '../electron/services/nube/bandeja.service';

let passed = 0;
let failed = 0;
const check = (name: string, ok: boolean, extra?: any) => {
  if (ok) { passed++; console.log(`  ✓ ${name}`); } else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
};

async function main() {
  const tmp = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmp)) fs.mkdirSync(tmp, { recursive: true });
  const file = path.join(tmp, 'test-nube-bandeja.db');
  if (fs.existsSync(file)) fs.unlinkSync(file);
  const ds = new DataSource({ type: 'sqlite', database: file });
  await ds.initialize();
  await asegurarEsquemaBandeja(ds);
  await asegurarEsquemaBandeja(ds);
  check('el esquema se puede crear dos veces', true);

  const payload = { funcionarioId: 1, monedaId: 1, monto: 100000 };
  console.log('\n[A] Cerrada');
  let err = '';
  try { await crearPedidoVale(ds, 1, payload); } catch (e: any) { err = e.message; }
  check('rechaza con la bandeja cerrada', /cerrada/.test(err), err);

  console.log('\n[B] Ciclo normal');
  await ponerBandejaAbierta(ds, true);
  const u1 = await crearPedidoVale(ds, 1, payload);
  const t1 = await tomarPendientes(ds);
  check('entrega el pedido', t1.length === 1 && t1[0].uuid === u1 && t1[0].payload.monto === 100000, t1);
  check('no lo entrega dos veces mientras está TOMADO', (await tomarPendientes(ds)).length === 0);
  await registrarResultado(ds, u1, { estado: 'APLICADO', valeId: 77, yaAplicado: false });
  const l1 = (await listarPedidos(ds, 1)).find((r: any) => r.uuid === u1);
  check('queda APLICADO con el vale 77', l1?.estado === 'APLICADO' && Number(l1?.vale_id) === 77, l1);

  console.log('\n[C] TOMADO vencido');
  const u2 = await crearPedidoVale(ds, 2, payload);
  await tomarPendientes(ds);
  await ds.query(`UPDATE pedido_remoto SET tomado_en = datetime('now', '-10 minutes') WHERE uuid = ?`, [u2]);
  const t2 = await tomarPendientes(ds);
  check('vuelve a entregarse', t2.length === 1 && t2[0].uuid === u2, t2);
  const r2 = (await listarPedidos(ds, 2))[0];
  check('cuenta 2 intentos', Number(r2.intentos) === 2, r2);

  console.log('\n[D] Cerrar cancela los pendientes');
  const u3 = await crearPedidoVale(ds, 3, payload);
  const { cancelados } = await ponerBandejaAbierta(ds, false);
  check('cancela el pendiente', cancelados.includes(u3), cancelados);
  check('el TOMADO no se cancela', !cancelados.includes(u2));
  check('después de cerrar no entrega nada nuevo', (await tomarPendientes(ds)).every((p) => p.uuid !== u3));

  console.log('\n[E] Resultado repetido');
  await registrarResultado(ds, u2, { estado: 'RECHAZADO', motivo: 'tope', yaAplicado: false });
  await registrarResultado(ds, u2, { estado: 'RECHAZADO', motivo: 'tope', yaAplicado: true });
  const r3 = (await listarPedidos(ds, 2))[0];
  check('queda RECHAZADO con el motivo', r3.estado === 'RECHAZADO' && r3.motivo === 'tope', r3);

  console.log('\n[F] Transiciones del resultado (auditoría 24/12)');
  await ponerBandejaAbierta(ds, true);
  const f1 = await crearPedidoVale(ds, 5, payload);
  await tomarPendientes(ds);
  check('APLICADO → 200', await registrarResultado(ds, f1, { estado: 'APLICADO', valeId: 10, yaAplicado: false }));
  check('repetir el mismo APLICADO → ok', await registrarResultado(ds, f1, { estado: 'APLICADO', valeId: 10, yaAplicado: true }));
  check('APLICADO no pasa a RECHAZADO', !(await registrarResultado(ds, f1, { estado: 'RECHAZADO', motivo: 'x', yaAplicado: false })));
  check('APLICADO no cambia de vale', !(await registrarResultado(ds, f1, { estado: 'APLICADO', valeId: 11, yaAplicado: false })));
  const fila = (await listarPedidos(ds, 5)).find((x: any) => x.uuid === f1);
  check('sigue APLICADO con el vale 10', fila.estado === 'APLICADO' && Number(fila.vale_id) === 10, fila);
  const f2 = await crearPedidoVale(ds, 5, payload);
  await ponerBandejaAbierta(ds, false);
  check('CANCELADO → APLICADO (el local ya lo había creado) se registra', await registrarResultado(ds, f2, { estado: 'APLICADO', valeId: 12, yaAplicado: true }));
  check('uuid inexistente → false', !(await registrarResultado(ds, '00000000-0000-4000-8000-000000000000', { estado: 'APLICADO', valeId: 1, yaAplicado: false })));

  console.log('\n[G] Freno por usuario y latido');
  await ponerBandejaAbierta(ds, true);
  for (let i = 0; i < 10; i++) await crearPedidoVale(ds, 6, payload);
  let e2 = '';
  try { await crearPedidoVale(ds, 6, payload); } catch (e: any) { e2 = e.message; }
  check('el pedido 11 esperando del mismo usuario se rechaza', /esperando al local/.test(e2), e2);
  await crearPedidoVale(ds, 7, payload);
  check('otro usuario sí puede', true);
  await tomarPendientes(ds);
  const lat = await ds.query(`SELECT valor FROM nube_estado WHERE clave='latido_local'`);
  check('tomar pendientes deja el latido del local', lat.length === 1 && !Number.isNaN(Date.parse(lat[0].valor)), lat);

  console.log('\n[H] Backoff y tope de reintentos (auditoría 25/12)');
  await ds.query(`DELETE FROM pedido_remoto`);
  const h1 = await crearPedidoVale(ds, 8, payload);
  await tomarPendientes(ds); // intento 1
  await ds.query(`UPDATE pedido_remoto SET intentos = 2, tomado_en = datetime('now', '-7 minutes') WHERE uuid = ?`, [h1]);
  check('con 2 intentos, a los 7 min todavía no vuelve (espera 10)', (await tomarPendientes(ds)).every((p) => p.uuid !== h1));
  await ds.query(`UPDATE pedido_remoto SET tomado_en = datetime('now', '-11 minutes') WHERE uuid = ?`, [h1]);
  check('a los 11 min vuelve a entregarse', (await tomarPendientes(ds)).some((p) => p.uuid === h1));
  await ds.query(`UPDATE pedido_remoto SET intentos = ${MAX_INTENTOS}, tomado_en = datetime('now', '-59 minutes') WHERE uuid = ?`, [h1]);
  await tomarPendientes(ds);
  check('en el tope, antes de los 60 min sigue TOMADO', (await listarPedidos(ds, 8))[0].estado === 'TOMADO');
  await ds.query(`UPDATE pedido_remoto SET tomado_en = datetime('now', '-61 minutes') WHERE uuid = ?`, [h1]);
  const th = await tomarPendientes(ds);
  const fh = (await listarPedidos(ds, 8))[0];
  check('agotado: queda SIN_CONFIRMAR y no se entrega más', fh.estado === 'SIN_CONFIRMAR' && th.every((p) => p.uuid !== h1) && /no confirmó/.test(fh.motivo), fh);
  const aud = await ds.query(`SELECT * FROM nube_auditoria WHERE evento = 'PEDIDO_SIN_CONFIRMAR'`);
  check('queda en nube_auditoria', aud.length === 1 && JSON.parse(aud[0].detalle).uuid === h1, aud);
  check('si el local avisa tarde, SIN_CONFIRMAR → APLICADO se registra', await registrarResultado(ds, h1, { estado: 'APLICADO', valeId: 77, yaAplicado: true }));

  await ds.destroy();
  console.log(`\n[nube-bandeja] Resultado: ${passed} OK, ${failed} FALLARON.`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
