/**
 * Prueba REAL G4 v2 (#381) sobre una copia de Don Franco (g4v2_real, nunca producción).
 * Cobro a crédito por el handler real `cobrar-venta-credito` con la red de convenios:
 *  (a) cliente común igual que antes; (b) vinculado sin contacto → se vende igual con aviso «Sin conexión…»;
 *  (c) con contacto reciente → CPC + red_ventas VENDEDORA VIGENTE + VENTA_CONVENIO en bandeja;
 *  (d) la caja no se movió; (e) red apagada → crédito normal sin red_ventas.
 * Uso: G4V2_DB=g4v2_real npx ts-node --transpile-only --project tsconfig.typeorm.json scripts/prueba-real-g4v2.ts
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { invokeHandler } from '../electron/utils/handler-registry';
import { registerCuentasPorCobrarHandlers } from '../electron/handlers/cuentas-por-cobrar.handler';
import { RedEmpresaPar, RedEnvio } from '../src/app/database/entities/red/red-convenios.entity';
import { RedVinculo, RedVinculoEstado } from '../src/app/database/entities/red/red-vinculo.entity';
import { RedVenta } from '../src/app/database/entities/red/red-venta.entity';
import { Persona } from '../src/app/database/entities/personas/persona.entity';
import { Cliente } from '../src/app/database/entities/personas/cliente.entity';
import { Usuario } from '../src/app/database/entities/personas/usuario.entity';
import { Venta } from '../src/app/database/entities/ventas/venta.entity';
import { Caja } from '../src/app/database/entities/financiero/caja.entity';
import { Conteo } from '../src/app/database/entities/financiero/conteo.entity';
import { Dispositivo } from '../src/app/database/entities/financiero/dispositivo.entity';
import { Moneda } from '../src/app/database/entities/financiero/moneda.entity';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}
const err = async (fn: () => Promise<unknown>) => { try { await fn(); return ''; } catch (e: any) { return e?.message || String(e); } };

async function main() {
  const db = process.env['G4V2_DB'] || 'g4v2_real';
  if (!/^g4v2/.test(db)) throw new Error('Solo contra una copia g4v2_*');
  const tmpDir = path.resolve(__dirname, '../.tmp');
  const ds = new DataSource({ ...(getDataSourceOptions(tmpDir, { type: 'postgres', host: '127.0.0.1', database: db, username: 'postgres', password: '' } as any) as any), synchronize: false, migrationsRun: false, logging: false });
  await ds.initialize();
  console.log(`[0] Base ${db}`);
  const mig = await ds.runMigrations({ transaction: 'each' });
  console.log(`  migraciones aplicadas: ${mig.length}${mig.length ? ' → ' + mig.map((x) => x.name).join(', ') : ''}`);

  const admin = await ds.getRepository(Usuario).findOneOrFail({ where: { id: 1 } });
  registerCuentasPorCobrarHandlers(ds, () => admin as any);
  const gs = await ds.getRepository(Moneda).findOneOrFail({ where: { principal: true } as any });

  console.log('\n[1] Red encendida, par de prueba y cliente vinculado');
  await ds.query(`UPDATE empresa SET red_convenios_habilitada = true`);
  const par = await ds.getRepository(RedEmpresaPar).save({ nombre: 'EMPRESA PRUEBA G4V2', ruc: '80099999-1', urlApi: 'https://invalida.g4v2.test', activo: true } as any) as any;
  const nuevoCliente = async (nombre: string, doc: string) => {
    const p = await ds.getRepository(Persona).save(ds.getRepository(Persona).create({ nombre, documento: doc, tipoDocumento: 'CI', tipoPersona: 'FISICA', activo: true } as any) as any) as any;
    return ds.getRepository(Cliente).save(ds.getRepository(Cliente).create({ persona: { id: p.id }, activo: true, credito: true, limite_credito: 1000000, saldoActual: 0 } as any) as any) as any;
  };
  const cliComun = await nuevoCliente('CLIENTE COMUN G4V2', '9100001');
  const cliVin = await nuevoCliente('FUNCIONARIO VINCULADO G4V2', '9100002');
  await ds.getRepository(RedVinculo).insert({ empresaParId: par.id, tipoDoc: 'CI', documentoCanonico: '9100002', idRemoto: '777', nombre: 'FUNCIONARIO VINCULADO G4V2', version: 1, clienteId: cliVin.id, estado: RedVinculoEstado.VINCULADO } as any);
  console.log(`  par #${par.id} · cliente común #${cliComun.id} · vinculado #${cliVin.id} (límite 1.000.000)`);

  console.log('\n[2] Abrir caja');
  const disp = await ds.getRepository(Dispositivo).save({ nombre: 'TERMINAL PRUEBA G4V2', activo: true } as any) as any;
  const conteo = await ds.getRepository(Conteo).save({ activo: true, tipo: 'APERTURA', fecha: new Date() } as any) as any;
  const caja = await ds.getRepository(Caja).save({ estado: 'ABIERTO', activo: true, fechaApertura: new Date(), conteoApertura: { id: conteo.id }, dispositivo: { id: disp.id } } as any) as any;
  console.log(`  caja #${caja.id} ABIERTO`);
  const fotoCaja = async () => {
    const [r] = await ds.query(`
      SELECT
        COALESCE(SUM(CASE WHEN fp.movimenta_caja THEN pd.valor ELSE 0 END),0)::numeric AS efectivo_caja,
        COALESCE(SUM(CASE WHEN NOT fp.movimenta_caja THEN pd.valor ELSE 0 END),0)::numeric AS no_mueve,
        COUNT(*) FILTER (WHERE fp.movimenta_caja)::int AS lineas_caja
      FROM pagos_detalles pd JOIN pagos p ON p.id = pd.pago_id LEFT JOIN formas_pago fp ON fp.id = pd.forma_pago_id
      WHERE p.caja_id = $1 AND pd.activo`, [caja.id]);
    const otros: any = {};
    for (const t of ['gastos_caja', 'retiros_caja']) {
      try { otros[t] = Number((await ds.query(`SELECT COUNT(*) n FROM ${t} WHERE caja_id = $1`, [caja.id]))[0].n); } catch { otros[t] = 'n/a'; }
    }
    return { efectivo_caja: Number(r.efectivo_caja), lineas_caja: r.lineas_caja, credito_no_mueve: Number(r.no_mueve), ...otros };
  };
  const antes = await fotoCaja();
  console.log('  foto caja antes', JSON.stringify(antes));

  const nuevaVenta = async (clienteId: number) => ds.getRepository(Venta).save({ estado: 'ABIERTA', caja: { id: caja.id }, cliente: { id: clienteId } } as any) as any;
  const cobrar = (ventaId: number, clienteId: number, monto: number) => invokeHandler('cobrar-venta-credito', {
    ventaId, clienteId, montoTotal: monto, monedaId: gs.id, cantidadCuotas: 1, frecuenciaDias: 30,
  });
  const redVentas = async () => ds.getRepository(RedVenta).count();

  console.log('\n[a] Cliente común a crédito (igual que antes)');
  const rv0 = await redVentas();
  const va = await nuevaVenta(cliComun.id);
  const ra: any = await cobrar(va.id, cliComun.id, 50000).catch((e) => ({ error: e?.message }));
  console.log('  resp', JSON.stringify(ra));
  ok(ra?.success === true && !!ra.cpcId, 'venta común cobrada a crédito con CPC', ra);
  ok((await redVentas()) === rv0, 'no crea red_ventas');

  console.log('\n[b] Vinculado SIN contacto reciente → vende igual con aviso (decisión 29/12/2026)');
  const vb = await nuevaVenta(cliVin.id);
  const rb: any = await cobrar(vb.id, cliVin.id, 80000).catch((e) => ({ error: e?.message }));
  console.log('  resp', JSON.stringify(rb));
  ok(rb?.success === true && !!rb.cpcId && /^Sin conexión con EMPRESA PRUEBA G4V2/.test(String(rb.avisoRed)), 'cobrada a crédito con aviso «Sin conexión…»', rb);
  const vbDb = await ds.getRepository(Venta).findOneOrFail({ where: { id: vb.id } });
  ok(vbDb.estado === 'CONCLUIDA', 'la venta quedó CONCLUIDA', vbDb.estado);

  console.log('\n[c] Con contacto reciente (envío PING ENVIADO hace instantes) → se cobra sin aviso');
  await ds.getRepository(RedEnvio).insert({ uuid: crypto.randomUUID(), empresaParId: par.id, tipo: 'PING', payload: '{}', estado: 'ENVIADO' as any, intentos: 1, proximoIntento: 0, enviadoEn: Date.now() } as any);
  const vc = await nuevaVenta(cliVin.id);
  const rc: any = await cobrar(vc.id, cliVin.id, 80000).catch((e) => ({ error: e?.message }));
  console.log('  resp', JSON.stringify(rc));
  ok(rc?.success === true && !!rc.cpcId && rc.avisoRed == null, 'cobrada a crédito sin aviso, nace la CPC', rc);
  const cpcC = await ds.query(`SELECT id, estado, monto_total, tipo FROM cuentas_por_cobrar WHERE venta_id = $1`, [vc.id]);
  console.log('  cpc', JSON.stringify(cpcC));
  const rvC = await ds.query(`SELECT id, uuid, rol, estado, monto, periodo, version, huella, empresa_par_id FROM red_ventas ORDER BY id DESC LIMIT 2`);
  console.log('  red_ventas', JSON.stringify(rvC));
  ok(rvC.length === 2 && rvC.every((r: any) => r.rol === 'VENDEDORA' && r.estado === 'VIGENTE' && Number(r.monto) === 80000), 'red_ventas: las dos (offline y online) VENDEDORA VIGENTE por 80.000', rvC);
  const envC = await ds.query(`SELECT id, tipo, estado, payload FROM red_envios WHERE empresa_par_id = $1 AND tipo = 'VENTA_CONVENIO'`, [par.id]);
  console.log('  bandeja', JSON.stringify(envC.map((e: any) => ({ ...e, payload: JSON.parse(e.payload) }))));
  const uuidsEnv = envC.map((e: any) => JSON.parse(e.payload).ventaUuid).sort();
  ok(envC.length === 2 && envC.every((e: any) => e.estado === 'PENDIENTE') && JSON.stringify(uuidsEnv) === JSON.stringify(rvC.map((r: any) => r.uuid).sort()), 'dos VENTA_CONVENIO PENDIENTE en la bandeja con sus uuid (la offline sale al volver la conexión)', envC);
  const cliVinDb = await ds.getRepository(Cliente).findOneOrFail({ where: { id: cliVin.id } });
  ok(Number(cliVinDb.saldoActual) === 160000, 'saldo del vinculado 160.000 (suma la venta offline)', cliVinDb.saldoActual);

  console.log('\n[d] La caja no se movió por las ventas a crédito');
  const despues = await fotoCaja();
  console.log('  foto caja después', JSON.stringify(despues));
  ok(despues.efectivo_caja === antes.efectivo_caja && despues.lineas_caja === antes.lineas_caja, 'arqueo (formas que mueven caja) sin cambios', [antes, despues]);
  ok(despues.gastos_caja === antes.gastos_caja && despues.retiros_caja === antes.retiros_caja, 'sin gastos ni retiros nuevos');
  ok(despues.credito_no_mueve === 210000, 'las tres ventas quedan en CREDITO (no mueve caja): 210.000', despues.credito_no_mueve);

  console.log('\n[e] Red apagada → crédito del vinculado como siempre, sin red_ventas');
  await ds.query(`UPDATE empresa SET red_convenios_habilitada = false`);
  await ds.query(`UPDATE red_envios SET enviado_en = 0 WHERE empresa_par_id = $1`, [par.id]); // sin contacto: igual tiene que pasar
  const rv1 = await redVentas();
  const ve = await nuevaVenta(cliVin.id);
  const re: any = await cobrar(ve.id, cliVin.id, 30000).catch((e) => ({ error: e?.message }));
  console.log('  resp', JSON.stringify(re));
  ok(re?.success === true && !!re.cpcId, 'cobrada a crédito con la red apagada', re);
  ok((await redVentas()) === rv1, 'no crea red_ventas');
  ok((await ds.query(`SELECT COUNT(*)::int n FROM red_envios WHERE tipo='VENTA_CONVENIO'`))[0].n === 2, 'no encola VENTA_CONVENIO (siguen las 2 de antes)');
  const fin = await fotoCaja();
  ok(fin.efectivo_caja === antes.efectivo_caja, 'la caja sigue sin moverse', fin);
  // Dejar la red encendida para las capturas (la venta de (c) queda en Emitidas).
  await ds.query(`UPDATE empresa SET red_convenios_habilitada = true`);

  await ds.destroy();
  console.log(`\n[prueba-real-g4v2] ${passed} ok, ${failed} fallas`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
