/**
 * Red de convenios, G4 (#381): cierre mensual por lote en una sola base (acreedora y empleadora): armar, proponer,
 * observación, confirmación, revisión RRHH, aplicar (cobro sin caja, deuda CONVENIO), revalidación, total 0,
 * CONSUMO_CONVENIO reservado/liberado y anulación aceptada y rechazada. PENDIENTE: ciclo entre dos instalaciones.
 * RED_PG_B=<base>: corre en Postgres.
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import { DataSource } from 'typeorm';

import { getDataSourceOptions } from '../src/app/database/database.config';
import { RedEmpresaPar, RedEnvio } from '../src/app/database/entities/red/red-convenios.entity';
import { RedVinculo, RedVinculoEstado } from '../src/app/database/entities/red/red-vinculo.entity';
import { RedLote, RedLoteEstado as E } from '../src/app/database/entities/red/red-lote.entity';
import { RedDeuda } from '../src/app/database/entities/red/red-deuda.entity';
import { Empresa } from '../src/app/database/entities/sistema/empresa.entity';
import { hashLote } from '../electron/services/red/contrato-hash';
import {
  armarLote, convenioLoteEstado, datosHash, deudaUuidLote, LOTE_PROPUESTO, proponerLote, rangoPeriodo,
  recibirConfirmado, recibirObservado, recibirPropuesto, uuidV3Java, aplicarLote, recibirAplicado, LOTE_APLICADO, revisarLote, reservarConsumosConvenio, liberarConsumosConvenio, LOTE_CONFIRMADO,
  pedirAnulacionLote, recibirAnulacionPedida, recibirAnulado, recibirAnulacionRechazada, LOTE_ANULADO, LOTE_ANULACION_RECHAZADA, LOTE_ANULACION_PEDIDA,
} from '../electron/services/red/red-lote.service';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}

async function nuevaBase(): Promise<DataSource> {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, 'test-red-lote.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const pg = process.env['RED_PG_B'];
  const ds = pg
    ? new DataSource({ ...(getDataSourceOptions(tmpDir, { type: 'postgres', host: process.env['PGHOST'] || '127.0.0.1', database: pg, username: process.env['PGUSER'] || 'postgres', password: process.env['PGPASSWORD'] || '' } as any) as any), synchronize: false, migrationsRun: false })
    : new DataSource({ ...(getDataSourceOptions(tmpDir) as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  if (pg) { await ds.query('DROP SCHEMA public CASCADE'); await ds.query('CREATE SCHEMA public'); }
  await ds.runMigrations({ transaction: 'each' });
  console.log(`[red-lote] ${pg ? 'postgres' : 'sqlite'}`);
  return ds;
}

async function main() {
  console.log('[0] uuid v3 y período');
  // PENDIENTE: vector dorado de UUID.nameUUIDFromBytes pedido a Comercial; por ahora, forma de v3.
  ok(/^[0-9a-f]{8}-[0-9a-f]{4}-3[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(uuidV3Java('hola')),
    'uuidV3Java tiene versión 3 y variante IETF', uuidV3Java('hola'));
  ok(deudaUuidLote('a', 1) === uuidV3Java('convenio-lote-deuda:a:1') && deudaUuidLote('a', 1) !== deudaUuidLote('a', 2), 'uuid de deuda por (lote, versión)');
  const r = rangoPeriodo('2026-12');
  ok(r.inicio === '2026-12-01T00:00' && r.corte === '2027-01-01T00:00', 'rango de diciembre cruza el año', r);

  const B = await nuevaBase();
  const pg = B.options.type === 'postgres';
  await B.getRepository(Empresa).save(B.getRepository(Empresa).create({ nombre: 'FRANCO GOURMET', ruc: '80000002-2', redConveniosHabilitada: true } as any));
  const par = await B.getRepository(RedEmpresaPar).save({ nombre: 'DON FRANCO', ruc: '80000001-1', urlApi: 'https://x.test', activo: true });

  // Datos mínimos: persona/cliente vinculados, ventas a crédito con su CPC y cuota.
  const ins = async (sql: string, params: any[]): Promise<number> => {
    if (pg) {
      const ph = sql.replace(/\?/g, (() => { let i = 0; return () => `$${++i}`; })());
      const res = await B.query(ph + ' RETURNING id', params);
      return Number(res[0].id);
    }
    await B.query(sql, params);
    return Number((await B.query('SELECT last_insert_rowid() AS id'))[0].id);
  };
  const persona = await ins(`INSERT INTO personas (nombre, documento, "tipoDocumento") VALUES (?, ?, ?)`, ['JUAN', '4567890', 'CI']);
  const cliente = await ins(`INSERT INTO clientes (persona_id, credito, limite_credito) VALUES (?, ?, ?)`, [persona, pg ? true : 1, 1000000]);
  await B.getRepository(RedVinculo).save({ empresaParId: par.id, tipoDoc: 'CI', documentoCanonico: '4567890', idRemoto: '77', nombre: 'JUAN',
    version: 1, clienteId: cliente, estado: RedVinculoEstado.VINCULADO, autorizacionDescuento: true } as any);
  const moneda = Number((await B.query(`SELECT id FROM monedas ORDER BY id LIMIT 1`))[0]?.id ?? 0) || await ins(`INSERT INTO monedas (denominacion, simbolo) VALUES (?, ?)`, ['GUARANI', 'Gs']);
  const venta = async (utc: string, monto: number) => {
    const v = await ins(`INSERT INTO ventas (cliente_id, estado, created_at, updated_at) VALUES (?, ?, ?, ?)`, [cliente, 'CONCLUIDA', utc, utc]);
    const c = await ins(`INSERT INTO cuentas_por_cobrar (cliente_id, tipo, monto_total, monto_cobrado, cantidad_cuotas, fecha_inicio, moneda_id, estado, venta_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [cliente, 'CREDITO_VENTA', monto, 0, 1, utc.slice(0, 10), moneda, 'ACTIVO', v]);
    const q = await ins(`INSERT INTO cuentas_por_cobrar_cuotas (cuenta_por_cobrar_id, numero, fecha_vencimiento, monto, monto_cobrado, estado) VALUES (?, ?, ?, ?, ?, ?)`,
      [c, 1, utc.slice(0, 10), monto, 0, 'PENDIENTE']);
    return { v, c, q };
  };
  // Asunción UTC-3: 30/11 23:30 local = 01/12 02:30 UTC → noviembre. 01/12 00:30 local = 01/12 03:30 UTC → diciembre.
  const vNov = await venta('2026-12-01 02:30:00', 50000);
  const vNov2 = await venta('2026-11-10 15:00:00', 30000);
  const vDic = await venta('2026-12-01 03:30:00', 20000);

  console.log('\n[1] Armar lote de noviembre');
  const { lote, items } = await armarLote(B.manager, par.id, '2026-11', null);
  const cuotas = items.map((i) => i.cuotaId).sort();
  ok(cuotas.length === 2 && cuotas.includes(vNov.q) && cuotas.includes(vNov2.q) && !cuotas.includes(vDic.q),
    'la venta de las 23:30 del 30/11 (hora de Asunción) cae en noviembre; la del 01/12 00:30 no', items);
  ok(Number(lote.total) === 80000 && lote.estado === E.BORRADOR && lote.version === 1, 'total 80000, BORRADOR v1', lote);
  ok(items.find((i) => i.cuotaId === vNov.q)?.fechaVenta === '2026-11-30T23:30', 'fechaVenta en hora local formato Java', items.map((i) => i.fechaVenta));
  ok(lote.hash === hashLote(datosHash(lote, items)), 'hash v1 del contrato');

  console.log('\n[2] Proponer');
  await proponerLote(B.manager, lote.id, null);
  const env = await B.getRepository(RedEnvio).find({ where: { tipo: LOTE_PROPUESTO } as any });
  const pay = JSON.parse((env[0] as any).payload);
  ok(env.length === 1 && pay.uuid === lote.uuid && pay.version === 1 && pay.total === '80000' && pay.items.length === 2, 'encola LOTE_PROPUESTO v1', pay);
  let err = ''; try { await armarLote(B.manager, par.id, '2026-11', null); } catch (e: any) { err = e.message; }
  ok(/Ya hay un lote PROPUESTO/.test(err), 'no arma otro lote del mismo período', err);
  const dic = await armarLote(B.manager, par.id, '2026-12', null);
  ok(dic.items.length === 1 && dic.items[0].cuotaId === vDic.q, 'diciembre solo trae la venta de diciembre (no repite cuotas en lote)', dic.items);

  console.log('\n[3] Observación → v2');
  const obsItem = items.find((i) => i.cuotaId === vNov2.q)!;
  await recibirObservado(B.manager, par, { uuid: lote.uuid, version: 1, items: [{ itemUuid: obsItem.itemUuid, motivo: 'no reconoce' }] });
  let l = await B.getRepository(RedLote).findOneByOrFail({ id: lote.id });
  ok(l.version === 2 && Number(l.total) === 50000 && l.estado === E.PROPUESTO && l.hash !== lote.hash, 'saca el ítem observado y re-propone v2', l);
  const env2 = await B.getRepository(RedEnvio).find({ where: { tipo: LOTE_PROPUESTO } as any, order: { id: 'ASC' } as any });
  ok(env2.length === 2 && JSON.parse((env2[1] as any).payload).version === 2, 'encola LOTE_PROPUESTO v2');
  await recibirObservado(B.manager, par, { uuid: lote.uuid, version: 1, items: [] });
  ok((await B.getRepository(RedLote).findOneByOrFail({ id: lote.id })).version === 2, 'observación de versión vieja se ignora');

  console.log('\n[4] Confirmación vieja y vigente');
  await recibirConfirmado(B.manager, par, { uuid: lote.uuid, version: 1, hash: lote.hash });
  l = await B.getRepository(RedLote).findOneByOrFail({ id: lote.id });
  const env3 = await B.getRepository(RedEnvio).count({ where: { tipo: LOTE_PROPUESTO } as any });
  ok(l.estado === E.PROPUESTO && env3 === 3, 'confirmación de v1 se ignora y se reenvía la vigente', { estado: l.estado, env3 });
  err = ''; try { await recibirConfirmado(B.manager, par, { uuid: lote.uuid, version: 2, hash: 'x' }); } catch (e: any) { err = e.message; }
  ok(/Hash/.test(err), 'confirmación con hash distinto: error', err);
  await recibirConfirmado(B.manager, par, { uuid: lote.uuid, version: 2, hash: l.hash });
  l = await B.getRepository(RedLote).findOneByOrFail({ id: lote.id });
  ok(l.estado === E.CONFIRMADO, 'confirmación vigente: CONFIRMADO', l.estado);
  const est = await convenioLoteEstado(B.manager, [lote.uuid, 'otro']);
  ok(est.length === 1 && est[0].estado === 'CONFIRMADO' && est[0].version === 2, 'convenioLoteEstado', est);

  console.log('\n[5] Empleadora recibe LOTE_PROPUESTO (misma base, rol EMPLEADORA)');
  const parAcreedora = { id: par.id, ruc: '80000002-2' } as any;
  const todos = await B.getRepository(RedEnvio).find({ where: { tipo: LOTE_PROPUESTO } as any, order: { id: 'ASC' } as any });
  const p1 = JSON.parse((todos[0] as any).payload);
  const p2 = JSON.parse((todos[1] as any).payload);
  err = ''; try { await recibirPropuesto(B.manager, parAcreedora, { ...p2, hash: 'f'.repeat(64) }); } catch (e: any) { err = e.message; }
  ok(/Hash/.test(err), 'hash adulterado: error permanente', err);
  err = ''; try { await recibirPropuesto(B.manager, parAcreedora, { ...p2, total: '1' }); } catch (e: any) { err = e.message; }
  ok(/Hash|total/.test(err), 'total adulterado: error permanente', err);
  await recibirPropuesto(B.manager, parAcreedora, p2);
  await recibirPropuesto(B.manager, parAcreedora, p1);
  const copia = await B.getRepository(RedLote).findOneByOrFail({ uuid: lote.uuid, rol: 'EMPLEADORA' } as any);
  ok(copia.version === 2 && Number(copia.total) === 50000 && copia.hash === p2.hash && copia.estado === E.PROPUESTO, 'guarda v2 e ignora la v1 que llega después', copia);

  console.log('\n[6] Aplicar (acreedora): cobro sin caja, deuda CONVENIO, LOTE_APLICADO');
  const saldoAntes = Number((await B.query(`SELECT saldo_actual AS s FROM clientes WHERE id = ${cliente}`))[0]?.s ?? 0);
  l = await aplicarLote(B.manager, lote.id, null);
  const it = (await B.query(`SELECT cuota_id, movimiento_cliente_id FROM red_lote_items WHERE lote_id = ${lote.id}`)) as any[];
  const qEst = (await B.query(`SELECT estado, monto_cobrado FROM cuentas_por_cobrar_cuotas WHERE id = ${it[0].cuota_id}`))[0];
  ok(l.estado === E.APLICADO && l.deudaUuid === deudaUuidLote(l.uuid, l.version), 'APLICADO con deuda uuid v3 (lote, versión)', l);
  ok(qEst.estado === 'COBRADO' && Number(qEst.monto_cobrado) === 50000 && it[0].movimiento_cliente_id != null, 'cuota cobrada y movimiento guardado', { qEst, it });
  const saldoDesp = Number((await B.query(`SELECT saldo_actual AS s FROM clientes WHERE id = ${cliente}`))[0]?.s ?? 0);
  ok(saldoAntes - saldoDesp === 50000, 'saldo del cliente baja 50000', { saldoAntes, saldoDesp });
  const deuda = await B.getRepository(RedDeuda).findOneBy({ uuid: l.deudaUuid! } as any);
  ok(!!deuda && deuda.tipo === 'CONVENIO' && Number(deuda.monto) === 50000 && deuda.rolPropio === 'ACREEDORA', 'deuda CONVENIO propuesta', deuda);
  const ap = await B.getRepository(RedEnvio).find({ where: { tipo: LOTE_APLICADO } as any });
  ok(ap.length === 1 && JSON.parse((ap[0] as any).payload).deudaUuid === l.deudaUuid, 'encola LOTE_APLICADO', ap.length);
  err = ''; try { await aplicarLote(B.manager, lote.id, null); } catch (e: any) { err = e.message; }
  ok(/solo se aplica/.test(err), 'aplicar dos veces: error', err);

  console.log('\n[7] Empleadora recibe LOTE_APLICADO');
  const conf = await revisarLote(B.manager, copia.id, [], null);
  const cItems = await B.query(`SELECT descuento_liquidacion AS d, estado_revision AS e FROM red_lote_items WHERE lote_id = ${copia.id}`);
  ok(conf.estado === E.CONFIRMADO && cItems.every((x: any) => (x.d === true || x.d === 1) && x.e === 'CONFIRMADO'), 'RRHH confirma: ítems con autorización de descuento', cItems);
  const envConf = await B.getRepository(RedEnvio).find({ where: { tipo: LOTE_CONFIRMADO } as any });
  ok(envConf.length === 1 && JSON.parse((envConf[0] as any).payload).hash === copia.hash, 'encola LOTE_CONFIRMADO con el hash', envConf.length);
  const pAp = JSON.parse((ap[0] as any).payload);
  await recibirAplicado(B.manager, parAcreedora, pAp);
  await recibirAplicado(B.manager, parAcreedora, pAp);
  const cAp = await B.getRepository(RedLote).findOneByOrFail({ id: copia.id });
  ok(cAp.estado === E.APLICADO && cAp.deudaUuid === l.deudaUuid, 'copia APLICADA con la deuda (idempotente)', cAp);

  console.log('\n[7b] Liquidación: CONSUMO_CONVENIO reservado y liberado');
  const res1 = await reservarConsumosConvenio(B.manager, 77, 9001);
  const res2 = await reservarConsumosConvenio(B.manager, 77, 9002);
  ok(res1.length === 1 && Number(res1[0].monto) === 50000 && res2.length === 0, 'entra una vez en la liquidación (no en otra)', { r1: res1.length, r2: res2.length });
  await liberarConsumosConvenio(B.manager, 9001);
  ok((await reservarConsumosConvenio(B.manager, 77, 9002)).length === 1, 'al anular/regenerar la liquidación queda libre de nuevo');
  await liberarConsumosConvenio(B.manager, 9002);

  console.log('\n[8] Anulación de un lote APLICADO');
  const lp = await pedirAnulacionLote(B.manager, lote.id, 'error de carga', null);
  ok(lp.estado === E.ANULACION_PEDIDA, 'acreedora: ANULACION_PEDIDA', lp.estado);
  const pAn = JSON.parse(((await B.getRepository(RedEnvio).find({ where: { tipo: LOTE_ANULACION_PEDIDA } as any }))[0] as any).payload);
  // Rechazo: un ítem en una liquidación no anulada.
  let liqId = 0;
  try {
    liqId = await ins(`INSERT INTO liquidaciones_sueldo (periodo, fecha_inicio, fecha_fin, estado, moneda_pago_id) VALUES (?, ?, ?, ?, ?)`, ['2026-12', '2026-12-01', '2026-12-31', 'BORRADOR', moneda]);
  } catch (e: any) { console.log('  (sin liquidación de prueba: ' + e.message + ')'); }
  if (liqId) {
    await reservarConsumosConvenio(B.manager, 77, liqId);
    await recibirAnulacionPedida(B.manager, parAcreedora, pAn);
    const rech = await B.getRepository(RedEnvio).find({ where: { tipo: LOTE_ANULACION_RECHAZADA } as any });
    ok(rech.length === 1 && /liquidación/.test(JSON.parse((rech[0] as any).payload).motivo), 'empleadora rechaza: ítem en liquidación no anulada', rech.length);
    await recibirAnulacionRechazada(B.manager, par, JSON.parse((rech[0] as any).payload));
    const lr = await B.getRepository(RedLote).findOneByOrFail({ id: lote.id });
    ok(lr.estado === E.APLICADO && /rechazada/.test(lr.motivo ?? ''), 'acreedora vuelve a APLICADO con el motivo', lr);
    await B.query(`UPDATE liquidaciones_sueldo SET estado = 'ANULADA' WHERE id = ${liqId}`);
    await pedirAnulacionLote(B.manager, lote.id, 'error de carga', null);
  }
  await recibirAnulacionPedida(B.manager, parAcreedora, pAn);
  const cAn = await B.getRepository(RedLote).findOneByOrFail({ id: copia.id });
  const envAn = await B.getRepository(RedEnvio).find({ where: { tipo: LOTE_ANULADO } as any });
  ok(cAn.estado === E.ANULADO && envAn.length === 1, 'empleadora anula su copia y la deuda, responde LOTE_ANULADO', cAn.estado);
  const dAn = await B.getRepository(RedDeuda).findOneBy({ uuid: l.deudaUuid! } as any);
  ok(dAn?.estado === 'ANULADO', 'deuda CONVENIO anulada', dAn?.estado);
  await recibirAnulado(B.manager, par, JSON.parse((envAn[0] as any).payload));
  await recibirAnulado(B.manager, par, JSON.parse((envAn[0] as any).payload));
  const lAn = await B.getRepository(RedLote).findOneByOrFail({ id: lote.id });
  const qR = (await B.query(`SELECT estado, monto_cobrado FROM cuentas_por_cobrar_cuotas WHERE id = ${it[0].cuota_id}`))[0];
  const saldoR = Number((await B.query(`SELECT saldo_actual AS s FROM clientes WHERE id = ${cliente}`))[0]?.s ?? 0);
  ok(lAn.estado === E.ANULADO && qR.estado === 'PENDIENTE' && Number(qR.monto_cobrado) === 0 && saldoR === saldoAntes,
    'acreedora: lote ANULADO, cuota reabierta y saldo repuesto (idempotente)', { e: lAn.estado, qR, saldoR });
  const armado = await armarLote(B.manager, par.id, '2026-11', null);
  ok(armado.items.some((x) => x.cuotaId === it[0].cuota_id), 'la cuota vuelve a entrar en un lote nuevo del período', armado.items.length);

  console.log('\n[9] Revalidación al aplicar y total 0 sin deuda');
  await proponerLote(B.manager, armado.lote.id, null);
  await recibirConfirmado(B.manager, par, { uuid: armado.lote.uuid, version: 1, hash: (await B.getRepository(RedLote).findOneByOrFail({ id: armado.lote.id })).hash });
  for (const x of armado.items) await B.query(`UPDATE cuentas_por_cobrar_cuotas SET monto_cobrado = 1000, estado = 'PARCIAL' WHERE id = ${x.cuotaId}`);
  let lv = await aplicarLote(B.manager, armado.lote.id, null);
  ok(lv.estado === E.PROPUESTO && lv.version === 2 && Number(lv.total) === 0, 'cobro posterior: saca los ítems y re-propone v2', lv);
  await recibirConfirmado(B.manager, par, { uuid: lv.uuid, version: 2, hash: lv.hash });
  const nAp = (await B.getRepository(RedEnvio).find({ where: { tipo: LOTE_APLICADO } as any })).length;
  lv = await aplicarLote(B.manager, armado.lote.id, null);
  const deudasConv = await B.getRepository(RedDeuda).count({ where: { tipo: 'CONVENIO' } as any });
  ok(lv.estado === E.APLICADO && lv.deudaUuid == null && deudasConv === 1, 'total 0: APLICADO sin deuda', { lv, deudasConv });
  const apUlt = await B.getRepository(RedEnvio).find({ where: { tipo: LOTE_APLICADO } as any, order: { id: 'DESC' } as any });
  ok(apUlt.length === nAp + 1 && JSON.parse((apUlt[0] as any).payload).deudaUuid === null, 'LOTE_APLICADO con deudaUuid null');

  await B.destroy();
  console.log(`\n[red-lote] ${passed} ok, ${failed} fallas`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
