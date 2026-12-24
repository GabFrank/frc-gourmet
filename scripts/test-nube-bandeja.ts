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
  asegurarEsquemaBandeja, crearPedidoVale, listarPedidos, ponerBandejaAbierta, registrarResultado, tomarPendientes,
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

  await ds.destroy();
  console.log(`\n[nube-bandeja] Resultado: ${passed} OK, ${failed} FALLARON.`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
