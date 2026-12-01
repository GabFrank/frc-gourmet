/**
 * POS integrado de punta a punta contra la base migrada y el simulador de POS:
 * ABM con lista blanca, cobro asíncrono, lock por POS, línea de pago nacida del intento,
 * huérfanos, sin respuesta que bloquea la venta, recuperación, descarte, anulación y permisos.
 * SQLite por defecto; Postgres con POS_PG=<base> (se vacía).
 * Uso: npm run test:pos-integrado
 */
process.env.TZ = process.env.TZ || 'America/Asuncion';
process.env['FRC_POS_PERMITIR_LOOPBACK'] = '1';
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import { DataSource } from 'typeorm';
import { invokeHandler } from '../electron/utils/handler-registry';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { seedPermissions } from '../electron/handlers/permissions.handler';
import { seedSystemData } from '../electron/utils/seed-system';
import { clearPermissionCache } from '../electron/utils/auth.utils';
import { registerBankingHandlers } from '../electron/handlers/banking.handler';
import { registerVentasHandlers } from '../electron/handlers/ventas.handler';
import { registerComprasHandlers } from '../electron/handlers/compras.handler';
import { registerPosIntegradoHandlers } from '../electron/handlers/pos-integrado.handler';
import { registerCuentasPorCobrarHandlers } from '../electron/handlers/cuentas-por-cobrar.handler';
import { cancelarVentaCompletaEnTx } from '../electron/utils/venta-reversa.utils';
import {
  esperarEjecucion, recuperarAlArranque, setCobroPosDeps,
} from '../electron/services/pos-integrado/cobro-pos.service';
import { ctxDriverReal } from '../electron/services/pos-integrado/http';
import { crearSimuladorPos } from './pos-simulador';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}
async function lanza(fn: () => Promise<any>, re: RegExp, name: string) {
  try { await fn(); ok(false, name, 'no lanzó'); } catch (e: any) { ok(re.test(String(e?.message)), name, e?.message); }
}
const falla = (r: any, codigo: string, name: string) => ok(r?.ok === false && r?.codigo === codigo, name, r);

async function main() {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, 'test-pos-integrado.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const pgDb = process.env['POS_PG'];
  const ds = pgDb
    ? new DataSource({ ...(getDataSourceOptions(tmpDir, { type: 'postgres', host: process.env['PGHOST'] || '127.0.0.1', database: pgDb, username: process.env['PGUSER'] || 'postgres', password: process.env['PGPASSWORD'] || '' } as any) as any), synchronize: false, migrationsRun: false })
    : new DataSource({ ...(getDataSourceOptions(tmpDir) as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  if (pgDb) {
    await ds.query('DROP SCHEMA public CASCADE'); await ds.query('CREATE SCHEMA public');
    // Como main.ts: numeric como número.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    require('pg').types.setTypeParser(1700, parseFloat);
  }
  console.log(`[pos-integrado] ${pgDb ? 'postgres' : 'sqlite'}`);
  await ds.runMigrations({ transaction: 'each' });
  await seedPermissions(ds);
  await seedSystemData(ds);

  const E = (p: string) => require(`../src/app/database/entities/${p}`);
  const { Usuario } = E('personas/usuario.entity');
  const { Role } = E('personas/role.entity');
  const { RolePermission } = E('personas/role-permission.entity');
  const { Permission } = E('personas/permission.entity');
  const { UsuarioRole } = E('personas/usuario-role.entity');
  const { Moneda } = E('financiero/moneda.entity');
  const { CuentaBancaria } = E('financiero/cuenta-bancaria.entity');
  const { Dispositivo } = E('financiero/dispositivo.entity');
  const { Caja } = E('financiero/caja.entity');
  const { Conteo } = E('financiero/conteo.entity');
  const { FormasPago } = E('compras/forma-pago.entity');
  const { PagoDetalle } = E('compras/pago-detalle.entity');
  const { PdvConfig } = E('ventas/pdv-config.entity');
  const { PdvMesa } = E('ventas/pdv-mesa.entity');
  const { PosIntentoCobro } = E('financiero/pos-integrado/pos-intento-cobro.entity');
  const R = (ent: any) => ds.getRepository(ent);
  const save = (ent: any, data: any) => R(ent).save(R(ent).create(data as any) as any);

  // ── usuarios: el cobro, la supervisión y nada ──
  const conRol = async (nick: string, codigos: string[]) => {
    const u: any = await save(Usuario, { nickname: nick, password: 'x', activo: true });
    const rol: any = await save(Role, { descripcion: nick.toUpperCase(), activo: true });
    for (const c of codigos) {
      const p: any = await R(Permission).findOne({ where: { codigo: c } });
      if (!p) throw new Error(`permiso ${c} no sembrado`);
      await save(RolePermission, { role: rol, permission: p });
    }
    await save(UsuarioRole, { usuario: u, role: rol });
    return u;
  };
  const base = ['VENTAS_PDV', 'VENTAS_COBRAR', 'COMPRAS_GESTIONAR', 'BANCOS_VER'];
  const cajero: any = await conRol('cajero_pos', base);
  const supervisor: any = await conRol('supervisor_pos', [...base, 'BANCOS_GESTIONAR', 'POS_RESOLVER_COBROS', 'POS_ANULAR_COBROS']);
  const nadie: any = await conRol('nadie_pos', []);
  let actual: any = supervisor;
  const como = async <T>(u: any, fn: () => Promise<T>): Promise<T> => {
    const prev = actual; actual = u; clearPermissionCache();
    try { return await fn(); } finally { actual = prev; clearPermissionCache(); }
  };
  const getUser = () => actual;
  registerBankingHandlers(ds, getUser);
  registerVentasHandlers(ds, getUser);
  registerComprasHandlers(ds, getUser);
  registerPosIntegradoHandlers(ds, getUser);
  registerCuentasPorCobrarHandlers(ds, getUser);
  setCobroPosDeps({ ctx: { ...ctxDriverReal, dormir: (ms: number) => new Promise<void>((r) => setTimeout(r, Math.min(ms, 30))) } });

  // ── datos base ──
  await save(PdvConfig, { cantidad_mesas: 0, activo: true });
  let gs: any = await R(Moneda).findOne({ where: { principal: true } });
  if (!gs) gs = await save(Moneda, { denominacion: 'GUARANI', simbolo: 'Gs', principal: true, activo: true, decimales: 0 });
  const cuenta: any = await save(CuentaBancaria, { nombre: 'CONTI', banco: 'CONTI', numeroCuenta: '1', tipoCuenta: 'AHORRO', titular: 'T', saldo: 0, saldoReservado: 0, activo: true, moneda: gs });
  const terminal: any = await save(Dispositivo, { nombre: 'CAJA 1', activo: true });
  const conteo: any = await save(Conteo, { activo: true, tipo: 'APERTURA', fecha: new Date() });
  const caja: any = await save(Caja, { estado: 'ABIERTO', activo: true, fechaApertura: new Date(), conteoApertura: { id: conteo.id }, dispositivo: { id: terminal.id } });

  const sim = await crearSimuladorPos({ dialecto: 'feitian' });
  const simB = await crearSimuladorPos({ dialecto: 'bancard' });
  const cfg = { timeoutTarjetaMs: 900, timeoutQrMs: 900, timeoutOtrosMs: 900, timeoutConexionMs: 500, reintentoOcupadoMs: 300 };

  try {
    // ════════════════ ABM ════════════════
    console.log('ABM de la máquina (lista blanca + validación)');
    await lanza(() => invokeHandler('create-maquina-pos', { nombre: 'x', cuentaBancaria: { id: cuenta.id }, integracion: 'FEITIAN_DINELCO_V1', host: '8.8.8.8' }), /MAQUINA_POS_HOST/, 'host público rechazado');
    await lanza(() => invokeHandler('create-maquina-pos', { nombre: 'x', cuentaBancaria: { id: cuenta.id }, integracion: 'NO_EXISTE', host: '127.0.0.1' }), /MAQUINA_POS_INTEGRACION/, 'integración desconocida rechazada');
    await lanza(() => invokeHandler('create-maquina-pos', { nombre: 'x', cuentaBancaria: { id: cuenta.id }, integracion: 'FEITIAN_DINELCO_V1' }), /MAQUINA_POS_HOST/, 'integración sin host rechazada');
    await lanza(() => como(nadie, () => invokeHandler('create-maquina-pos', { nombre: 'x', cuentaBancaria: { id: cuenta.id } })), /permiso|FORBIDDEN|denegad/i, 'sin BANCOS_GESTIONAR no crea');
    const maq: any = await invokeHandler('create-maquina-pos', {
      nombre: 'dinelco caja 1', cuentaBancaria: { id: cuenta.id }, proveedor: 'bepsa', integracion: 'FEITIAN_DINELCO_V1',
      host: '127.0.0.1', puerto: sim.puerto, dispositivo: { id: terminal.id }, codigoBarra: 'pos 0001', codigoTerminal: '60309772',
      codigoComercio: '100471', config: { ...cfg, inventado: 'x' }, saldo: 999, id: 777, createdBy: { id: 1 },
    });
    ok(maq.nombre === 'DINELCO CAJA 1' && maq.codigoBarra === 'POS0001' && maq.integracion === 'FEITIAN_DINELCO_V1', 'crea normalizado (mayúsculas, código sin espacios)', maq);
    ok(maq.id !== 777 && !JSON.parse(maq.configJson).inventado && JSON.parse(maq.configJson).timeoutTarjetaMs === 900, 'campos ajenos y claves de config desconocidas descartados', maq.configJson);
    await invokeHandler('update-maquina-pos', maq.id, { nombre: 'dinelco caja uno' });
    const tras: any = await R(E('financiero/maquina-pos.entity').MaquinaPos).findOne({ where: { id: maq.id } });
    ok(tras.nombre === 'DINELCO CAJA UNO' && tras.host === '127.0.0.1' && tras.integracion === 'FEITIAN_DINELCO_V1' && tras.puerto === sim.puerto, 'update parcial no borra la integración', tras);
    await lanza(() => invokeHandler('update-maquina-pos', maq.id, { host: '169.254.169.254' }), /MAQUINA_POS_HOST/, 'update con host de metadatos rechazado');
    const maq2: any = await invokeHandler('create-maquina-pos', { nombre: 'manual', cuentaBancaria: { id: cuenta.id } });
    await lanza(() => invokeHandler('update-maquina-pos', maq2.id, { codigoBarra: 'POS0001' }), /DUPLICADO/, 'código de barras duplicado rechazado');
    const maqB: any = await invokeHandler('create-maquina-pos', { nombre: 'bancard', cuentaBancaria: { id: cuenta.id }, integracion: 'BANCARD_CAJAPOS_A2_V1', host: '127.0.0.1', puerto: simB.puerto, config: cfg });
    const maqB2: any = await invokeHandler('create-maquina-pos', { nombre: 'bancard 2', cuentaBancaria: { id: cuenta.id }, integracion: 'BANCARD_CAJAPOS_A2_V1', host: '127.0.0.1', puerto: simB.puerto, config: cfg });
    const maqSinManual: any = await invokeHandler('create-maquina-pos', { nombre: 'sin manual', cuentaBancaria: { id: cuenta.id }, integracion: 'FEITIAN_DINELCO_V1', host: '127.0.0.1', puerto: sim.puerto, permitirManualSiFalla: false });
    const tarjeta: any = await save(FormasPago, { nombre: 'TARJETA', activo: true, principal: false, movimentaCaja: false, maquinasPos: [{ id: maq.id }, { id: maq2.id }, { id: maqB.id }, { id: maqB2.id }, { id: maqSinManual.id }] });
    const efectivo: any = await save(FormasPago, { nombre: 'EFECTIVO POS TEST', activo: true, principal: false, movimentaCaja: true });

    console.log('Probar conexión y código de barras');
    ok((await invokeHandler('pos-probar-conexion', { maquinaPosId: maq.id }))?.conectado === true, 'eco a la máquina guardada');
    falla(await como(cajero, () => invokeHandler('pos-probar-conexion', { borrador: { integracion: 'FEITIAN_DINELCO_V1', host: '127.0.0.1', puerto: sim.puerto } })), 'FORBIDDEN', 'eco de un borrador sólo con BANCOS_GESTIONAR');
    const bor = await invokeHandler('pos-probar-conexion', { borrador: { integracion: 'FEITIAN_DINELCO_V1', host: '169.254.169.254' } });
    ok(bor?.ok === false && /169\.254|link-local/i.test(bor.mensaje), 'eco de borrador valida el host (SSRF)', bor);
    const porCodigo = await como(cajero, () => invokeHandler('get-maquina-pos-por-codigo', ' pos 0001 '));
    ok(porCodigo?.ok && porCodigo.maquina.id === maq.id, 'escaneo: encuentra por código normalizado');
    falla(await como(nadie, () => invokeHandler('get-maquina-pos-por-codigo', 'POS0001')), 'FORBIDDEN', 'escaneo exige permiso');
    falla(await como(nadie, () => invokeHandler('pos-drivers-list')), 'FORBIDDEN', 'lista de drivers exige permiso');

    // ── venta + pago ──
    const nuevaVenta = async (extra: any = {}) => {
      const v: any = await invokeHandler('createVenta', { estado: 'ABIERTA', caja: { id: caja.id }, ...extra });
      const p: any = await invokeHandler('createPago', { estado: 'ABIERTO', caja: { id: caja.id }, ventaId: v.id, activo: true });
      await invokeHandler('updateVenta', v.id, { pago: { id: p.id } });
      return { venta: v, pago: p };
    };
    const iniciar = (maquinaPosId: number, ventaId: number, monto: number, operacion = 'TARJETA_CONTADO', extra: any = {}) =>
      invokeHandler('pos-cobro-iniciar', { maquinaPosId, ventaId, monto, operacion, medioElegido: 'DEBITO', ...extra });
    const intento = async (token: string) => R(PosIntentoCobro).findOne({ where: { token } }) as Promise<any>;
    const esperar = async (token: string) => { const i = await intento(token); await esperarEjecucion(i.id); return intento(token); };
    const lineasDe = async (intentoId: number) => R(PagoDetalle).count({ where: { posIntentoId: intentoId } });

    // ════════════════ iniciar ════════════════
    console.log('Iniciar: validaciones y permisos');
    const v1 = await nuevaVenta();
    falla(await como(nadie, () => iniciar(maq.id, v1.venta.id, 1000)), 'FORBIDDEN', 'sin VENTAS_COBRAR no cobra');
    falla(await iniciar(maq.id, v1.venta.id, 0), 'POS_MONTO_INVALIDO', 'monto 0 rechazado');
    falla(await iniciar(maq.id, v1.venta.id, 1000.5), 'POS_MONTO_INVALIDO', 'monto con decimales rechazado');
    falla(await iniciar(maq.id, v1.venta.id, 1000, 'ADELANTO'), 'POS_OPERACION_NO_SOPORTADA', 'adelanto no se ofrece como cobro');
    falla(await iniciar(maqB.id, v1.venta.id, 1000, 'BILLETERA_PERSONAL', { parametros: { celular: '0981123456' } }), 'POS_OPERACION_NO_SOPORTADA', 'operación que el driver no soporta');
    falla(await iniciar(maq.id, v1.venta.id, 1000, 'TARJETA_CUOTAS', { parametros: { cuotas: 1 } }), 'POS_PARAMETRO_INVALIDO', 'cuotas = 1 rechazado');
    falla(await iniciar(maq2.id, v1.venta.id, 1000), 'POS_SIN_INTEGRACION', 'máquina manual no cobra por sistema');
    falla(await iniciar(maqB.id, v1.venta.id, 1000000000), 'POS_MONTO_INVALIDO', 'tope de 9 dígitos de Bancard');
    falla(await invokeHandler('pos-cobro-iniciar', { maquinaPosId: maq.id, monto: 1000, operacion: 'TARJETA_CONTADO' }), 'POS_SIN_VENTA', 'sin venta no hay cobro (no se crean comodines)');

    console.log('Cobro aprobado → línea de pago');
    const r1 = await como(cajero, () => iniciar(maq.id, v1.venta.id, 150000, 'TARJETA_CONTADO', { montoOrigen: 20, monedaOrigenId: 99, cotizacion: 7500 }));
    ok(r1?.ok && typeof r1.token === 'string' && r1.token.length === 36, 'iniciar devuelve el token en el acto', r1);
    const i1 = await esperar(r1.token);
    ok(i1.estado === 'APROBADO' && i1.lockMaquinaPosId == null, 'aprobado y lock liberado', i1);
    ok(i1.codigoAutorizacion && i1.numeroReferencia && i1.marca === 'VISA' && i1.medio === 'CREDITO', 'datos normalizados; medio del POS (VS) sobre el elegido', i1);
    ok(i1.ventaId === v1.venta.id && i1.cajaId === caja.id && i1.usuarioId === cajero.id, 'venta, caja y usuario del intento');
    ok(Number(i1.montoOrigen) === 20 && Number(i1.cotizacion) === 7500, 'moneda de origen y cotización guardadas');
    ok(String(i1.facturaNro).length === 13 && i1.respuestaCruda && !/Prueba\/Tarjeta/.test(i1.respuestaCruda), 'facturaNro de 13 y titular recortado en la respuesta guardada', i1.respuestaCruda);
    const est = await como(cajero, () => invokeHandler('pos-cobro-estado', r1.token));
    ok(est?.ok && est.intento.estado === 'APROBADO' && est.intento.respuestaCruda === undefined && est.intento.cuerpoPaso1 === undefined, 'estado sin respuesta cruda ni cuerpos');
    const logs = await R(E('financiero/pos-integrado/pos-intento-cobro-log.entity').PosIntentoCobroLog).count({ where: { intentoId: i1.id } });
    ok(logs === 2, 'log con los dos intercambios', logs);

    const linea: any = await como(cajero, () => invokeHandler('createPagoDetalle', { posIntentoId: i1.id, valor: 1, pago: { id: v1.pago.id }, formaPago: { id: tarjeta.id }, maquinaPosId: maq2.id }));
    ok(Number(linea.valor) === 150000 && linea.maquinaPosId === maq.id && linea.posIntentoId === i1.id && linea.medioPos === 'CREDITO', 'la línea nace del intento (ignora valor y máquina del cliente)', linea);
    ok(/^POS · VISA · \*\*\*\*1005 · AUT /.test(linea.observacion), 'observación legible', linea.observacion);
    ok(linea.moneda?.id === gs.id && i1.revisar === false, 'línea en la moneda de la cuenta; cotejo de terminal/comercio sin observaciones', { m: linea.moneda?.id, r: i1.revisar });
    const logTitular = await ds.query(`SELECT "respuesta" FROM "pos_intentos_cobro_log" WHERE "intento_id" = ${pgDb ? '$1' : '?'}`, [i1.id]);
    ok(logTitular.length === 2 && logTitular.every((x: any) => !/Prueba\/Tarjeta/.test(x.respuesta ?? '')), 'el log tampoco guarda el nombre del titular');
    const otra: any = await como(cajero, () => invokeHandler('createPagoDetalle', { posIntentoId: i1.id, pago: { id: v1.pago.id }, formaPago: { id: tarjeta.id } }));
    ok(otra.id === linea.id && (await lineasDe(i1.id)) === 1, 'idempotente: reintento devuelve la misma línea');
    ok((await intento(r1.token)).pagoDetalleId === linea.id, 'el intento apunta a la línea');
    const v2 = await nuevaVenta();
    await lanza(() => invokeHandler('createPagoDetalle', { posIntentoId: i1.id, pago: { id: v2.pago.id }, formaPago: { id: tarjeta.id } }), /POS_INTENTO_YA_USADO|POS_INTENTO_DE_OTRA_VENTA/, 'el mismo cobro no se usa en otra venta');

    console.log('Doble clic concurrente');
    const r2 = await iniciar(maq.id, v2.venta.id, 5000);
    const i2 = await esperar(r2.token);
    const dobles = await Promise.allSettled([1, 2, 3].map(() => invokeHandler('createPagoDetalle', { posIntentoId: i2.id, pago: { id: v2.pago.id }, formaPago: { id: tarjeta.id } })));
    const ids = new Set(dobles.filter((x) => x.status === 'fulfilled').map((x: any) => x.value.id));
    ok((await lineasDe(i2.id)) === 1 && ids.size <= 1, 'tres createPagoDetalle simultáneos → una sola línea', { n: await lineasDe(i2.id), dobles: dobles.map((d) => d.status) });
    await invokeHandler('createPagoDetalle', { posIntentoId: i2.id, pago: { id: v2.pago.id }, formaPago: { id: efectivo.id } }).catch(() => undefined);
    ok((await lineasDe(i2.id)) === 1, 'otra forma de pago no cuela una segunda línea');
    const v2b = await nuevaVenta();
    const r2b = await iniciar(maq.id, v2b.venta.id, 5000);
    const i2b = await esperar(r2b.token);
    await lanza(() => invokeHandler('createPagoDetalle', { posIntentoId: i2b.id, pago: { id: v2b.pago.id }, formaPago: { id: efectivo.id } }), /POS_FORMA_PAGO_INVALIDA/, 'forma de pago que no usa esa máquina rechazada');

    console.log('Línea manual en máquina integrada');
    await lanza(() => invokeHandler('createPagoDetalle', { valor: 1000, descripcion: 'X', pago: { id: v2.pago.id }, formaPago: { id: tarjeta.id }, maquinaPosId: maq.id, moneda: { id: gs.id } }), /POS_REQUIERE_COBRO_INTEGRADO/, 'sin intento ni carga manual: rechazada');
    const manualPayload = { valor: 1000, descripcion: 'X', pago: { id: v2.pago.id }, formaPago: { id: tarjeta.id }, maquinaPosId: maq.id, moneda: { id: gs.id }, cargaManualPos: true, posIntentoId: 0 };
    await lanza(() => invokeHandler('createPagoDetalle', manualPayload), /no respondió hace poco/, 'carga manual sin una falla reciente del POS: rechazada (no es un interruptor)');
    // Falla real del POS: la máquina apunta a un puerto cerrado y el eco queda en el log.
    await R(E('financiero/maquina-pos.entity').MaquinaPos).update({ id: maq.id }, { puerto: 1 });
    ok((await invokeHandler('pos-probar-conexion', { maquinaPosId: maq.id }))?.conectado === false, 'eco a un POS caído');
    await R(E('financiero/maquina-pos.entity').MaquinaPos).update({ id: maq.id }, { puerto: sim.puerto });
    const manual: any = await invokeHandler('createPagoDetalle', manualPayload);
    ok(/^CARGA MANUAL POS/.test(manual.observacion) && !manual.posIntentoId, 'con la falla registrada: carga manual permitida y marcada', manual);
    await lanza(() => invokeHandler('createPagoDetalle', { valor: 1000, descripcion: 'X', pago: { id: v2.pago.id }, formaPago: { id: tarjeta.id }, moneda: { id: gs.id } }), /Elegí la máquina POS/, 'forma con máquinas integradas sin elegir máquina: rechazada');
    const efectivoLinea: any = await invokeHandler('createPagoDetalle', { valor: 500, descripcion: 'X', pago: { id: v2.pago.id }, formaPago: { id: efectivo.id }, moneda: { id: gs.id } });
    await lanza(() => invokeHandler('updatePagoDetalle', efectivoLinea.id, { maquinaPosId: maqSinManual.id, medioPos: 'CREDITO', formaPago: { id: tarjeta.id } }), /POS_REQUIERE_COBRO_INTEGRADO/, 'una línea común no se pasa a una máquina integrada por update');
    await lanza(() => invokeHandler('createPagoDetalle', { valor: 1000, descripcion: 'X', pago: { id: v2.pago.id }, formaPago: { id: tarjeta.id }, maquinaPosId: maqSinManual.id, moneda: { id: gs.id }, cargaManualPos: true }), /POS_REQUIERE_COBRO_INTEGRADO/, 'máquina sin carga manual: rechazada');
    const enMaquinaManual: any = await invokeHandler('createPagoDetalle', { valor: 1000, descripcion: 'X', pago: { id: v2.pago.id }, formaPago: { id: tarjeta.id }, maquinaPosId: maq2.id, moneda: { id: gs.id } });
    ok(!!enMaquinaManual.id && !/CARGA MANUAL/.test(enMaquinaManual.observacion ?? ''), 'máquina sin integración: como siempre');

    console.log('Editar y borrar la línea con POS');
    await lanza(() => invokeHandler('updatePagoDetalle', linea.id, { valor: 1 }), /POS_LINEA_NO_EDITABLE/, 'no se edita el monto de un cobro con POS');
    await invokeHandler('updatePagoDetalle', linea.id, { observacion: 'nota', maquinaPosId: maq2.id, posIntentoId: null });
    const tras2: any = await R(PagoDetalle).findOne({ where: { id: linea.id } });
    ok(tras2.maquinaPosId === maq.id && tras2.posIntentoId === i1.id, 'update ignora máquina e intento');
    await lanza(() => como(cajero, () => invokeHandler('deletePagoDetalle', linea.id)), /POS_RESOLVER_COBROS/, 'el cajero no quita un cobro con POS');
    await lanza(() => como(cajero, () => invokeHandler('updatePagoDetalle', linea.id, { activo: false })), /POS_RESOLVER_COBROS/, 'ni lo desactiva');
    await invokeHandler('deletePagoDetalle', linea.id);
    const huerf = await intento(r1.token);
    ok(huerf.estado === 'APROBADO' && huerf.pagoDetalleId == null, 'borrar la línea deja el cobro huérfano');
    const pend = await como(cajero, () => invokeHandler('pos-cobros-pendientes-venta', v1.venta.id));
    ok(pend?.ok && pend.intentos.length === 1 && pend.intentos[0].token === r1.token, 'el huérfano aparece en los pendientes de la venta', pend);
    const relink: any = await invokeHandler('createPagoDetalle', { posIntentoId: i1.id, pago: { id: v1.pago.id }, formaPago: { id: tarjeta.id } });
    ok(!!relink.id && relink.id !== linea.id && (await lineasDe(i1.id)) === 1, 'se registra de nuevo en su venta');

    console.log('Reparación de un vínculo a medias');
    const envejecer = async (id: number) => ds.query(`UPDATE "pos_intentos_cobro" SET "updated_at" = ${pgDb ? '$1' : '?'} WHERE "id" = ${pgDb ? '$2' : '?'}`,
      [pgDb ? new Date(Date.now() - 3600_000) : new Date(Date.now() - 3600_000).toISOString().replace('T', ' ').slice(0, 19), id]);
    await R(PosIntentoCobro).update({ id: i1.id }, { pagoDetalleId: 0 });
    const rep: any = await invokeHandler('createPagoDetalle', { posIntentoId: i1.id, pago: { id: v1.pago.id }, formaPago: { id: tarjeta.id } });
    ok(rep.id === relink.id && (await intento(r1.token)).pagoDetalleId === relink.id, 'reclamo cortado con la línea guardada → se completa, sin segunda línea');
    const r3 = await iniciar(maq.id, v2.venta.id, 3000);
    const i3 = await esperar(r3.token);
    await R(PosIntentoCobro).update({ id: i3.id }, { pagoDetalleId: 0 });
    await lanza(() => invokeHandler('createPagoDetalle', { posIntentoId: i3.id, pago: { id: v2.pago.id }, formaPago: { id: tarjeta.id } }), /se está registrando/, 'un reclamo reciente se respeta (puede estar en curso)');
    const pend3 = await invokeHandler('pos-cobros-pendientes-venta', v2.venta.id);
    ok((await intento(r3.token)).pagoDetalleId === 0, 'consultar pendientes no pisa un reclamo en curso', pend3);
    await envejecer(i3.id);
    const rep2: any = await invokeHandler('createPagoDetalle', { posIntentoId: i3.id, pago: { id: v2.pago.id }, formaPago: { id: tarjeta.id } });
    ok(!!rep2.id && (await lineasDe(i3.id)) === 1, 'reclamo cortado sin línea → se libera y se crea');

    // ════════════════ lock ════════════════
    console.log('Lock por POS');
    const v3 = await nuevaVenta();
    sim.demoraMs = 400;
    const v3b = await nuevaVenta();
    const a = await iniciar(maq.id, v3.venta.id, 1000);
    const b = await iniciar(maq.id, v3b.venta.id, 1000);
    ok(a?.ok && b?.ok === false && b.codigo === 'POS_OCUPADO', 'segundo cobro en el mismo POS mientras el primero sigue → ocupado', b);
    const otroPos = await iniciar(maqB.id, v3.venta.id, 1000);
    ok(otroPos?.ok === false && otroPos.codigo === 'POS_COBRO_SIN_RESOLVER', 'misma venta con un cobro en curso: no se inicia otro', otroPos);
    await esperar(a.token);
    sim.demoraMs = 0;
    const c = await iniciar(maq.id, v3.venta.id, 1000);
    ok(c?.ok, 'terminado el primero, el POS queda libre', c);
    await esperar(c.token);

    // ════════════════ sin respuesta ════════════════
    console.log('Sin respuesta: bloquea la venta y retiene el POS');
    const mesa: any = await save(PdvMesa, { numero: 77, estado: 'OCUPADO', activo: true, reservado: false });
    const v4 = await nuevaVenta({ mesa: { id: mesa.id } });
    sim.proximos.paso2.push('colgar');
    const s = await iniciar(maq.id, v4.venta.id, 88000);
    const is = await esperar(s.token);
    ok(is.estado === 'SIN_RESPUESTA' && is.lockMaquinaPosId === maq.id, 'SIN_RESPUESTA retiene el lock', is);
    falla(await iniciar(maq.id, v3.venta.id, 1000), 'POS_OCUPADO', 'el POS no acepta otro cobro (pudo haber cobrado)');
    await lanza(() => invokeHandler('createPagoDetalle', { valor: 88000, descripcion: 'X', pago: { id: v4.pago.id }, formaPago: { id: efectivo.id }, moneda: { id: gs.id } }), /POS_COBRO_SIN_RESOLVER/, 'no se carga otro pago en esa venta');
    await lanza(() => invokeHandler('updateVenta', v4.venta.id, { estado: 'CONCLUIDA' }), /POS_COBRO_SIN_RESOLVER/, 'updateVenta → CONCLUIDA bloqueado (sin flag)');
    await lanza(() => invokeHandler('cerrarVentasAbiertasMesa', mesa.id, 'CONCLUIDA'), /POS_COBRO_SIN_RESOLVER/, 'cierre de mesa bloqueado');
    await lanza(() => invokeHandler('cobrar-venta-credito', { ventaId: v4.venta.id }), /POS_COBRO_SIN_RESOLVER/, 'cobro a crédito bloqueado');
    falla(await como(cajero, () => invokeHandler('pos-cobro-descartar', { token: s.token, observacion: 'no cobró nada' })), 'FORBIDDEN', 'el cajero no declara sin cobro');
    const cons = await como(cajero, () => invokeHandler('pos-cobro-consultar', s.token));
    ok(cons?.ok && cons.intento.estado === 'APROBADO' && cons.intento.codigoAutorizacion, 'consultar recupera el aprobado (reenvía el mismo body)', cons);
    ok((await intento(s.token)).lockMaquinaPosId == null, 'recuperado, libera el POS');
    await invokeHandler('createPagoDetalle', { posIntentoId: is.id, pago: { id: v4.pago.id }, formaPago: { id: tarjeta.id } });
    const fin = await invokeHandler('updateVenta', v4.venta.id, { estado: 'CONCLUIDA' });
    ok(fin?.estado === 'CONCLUIDA', 'resuelto, la venta se finaliza');

    console.log('Declarar sin cobro');
    const v5 = await nuevaVenta();
    sim.proximos.paso2.push('colgar');
    const d = await iniciar(maq.id, v5.venta.id, 4000);
    await esperar(d.token);
    falla(await invokeHandler('pos-cobro-descartar', { token: d.token, observacion: 'no' }), 'POS_OBSERVACION_REQUERIDA', 'observación obligatoria');
    // F20: el paso 1 puede haber cobrado, el eco no alcanza: hay que haberlo buscado en el reporte del POS.
    falla(await invokeHandler('pos-cobro-descartar', { token: d.token, observacion: 'el cliente no pagó' }), 'POS_VERIFICAR_EN_POS', 'sin verificar en el reporte del POS no se descarta');
    ok((await invokeHandler('pos-cobros-pendientes-venta', v5.venta.id)).intentos?.[0]?.verificarEnPos === true, 'la vista avisa a la UI que pide verificar en el POS');
    sim.proximos.eco.push('ocupado');
    falla(await invokeHandler('pos-cobro-descartar', { token: d.token, observacion: 'el cliente no pagó', verificadoEnPos: true }), 'POS_NO_CONFIRMA_LIBRE', 'con el POS ocupado no se descarta sin forzar');
    const des = await invokeHandler('pos-cobro-descartar', { token: d.token, observacion: 'el cliente no pagó', verificadoEnPos: true });
    ok(des?.ok && des.intento.estado === 'DESCARTADO' && (await intento(d.token)).lockMaquinaPosId == null, 'POS libre: descartado y lock liberado', des);
    ok((await intento(d.token)).resueltoPorId === supervisor.id && (await intento(d.token)).observacionResolucion === 'EL CLIENTE NO PAGÓ', 'queda quién y por qué');
    sim.proximos.paso2.push('colgar');
    const d2 = await iniciar(maq.id, v5.venta.id, 4100);
    await esperar(d2.token);
    sim.proximos.eco.push('colgar');
    const forz = await invokeHandler('pos-cobro-descartar', { token: d2.token, observacion: 'verificado en el aparato', forzar: true, verificadoEnPos: true });
    ok(forz?.ok && forz.intento.estado === 'DESCARTADO', 'forzar descarta aunque el POS no responda');

    console.log('Aprobado tardío después de descartar');
    const v6 = await nuevaVenta();
    sim.demoraMs = 700;
    const t = await iniciar(maq.id, v6.venta.id, 6000);
    const it = await intento(t.token);
    await new Promise((r) => setTimeout(r, 1000)); // paso 1 respondió; paso 2 en vuelo
    await R(PosIntentoCobro).update({ id: it.id }, { estado: 'DESCARTADO', lockMaquinaPosId: null });
    await esperarEjecucion(it.id);
    sim.demoraMs = 0;
    const tarde = await intento(t.token);
    ok(tarde.estado === 'APROBADO' && tarde.revisar && /DESPUÉS DE DECLARARLO/.test(tarde.motivoRevision ?? '') && tarde.pagoDetalleId == null, 'el aprobado tardío no se pierde: huérfano a revisar', tarde);

    // ════════════════ registrar con el comprobante ════════════════
    console.log('Registrar con el comprobante (el POS cobró y no lo confirmó)');
    const vK = await nuevaVenta();
    sim.proximos.paso2.push('sinRed');
    const k = await iniciar(maq.id, vK.venta.id, 25000);
    ok((await esperar(k.token)).estado === 'SIN_RESPUESTA', 'F20: 500 en el paso 2 → SIN_RESPUESTA');
    const comp = (extra: Record<string, any> = {}) => ({ token: k.token, codigoAutorizacion: '689792', numeroReferencia: '385000463019', ultimos4: '1931', montoTicket: 25000, observacion: 'ticket impreso aprobado', ...extra });
    falla(await como(cajero, () => invokeHandler('pos-cobro-registrar-comprobante', comp())), 'FORBIDDEN', 'el cajero no registra con el comprobante');
    falla(await invokeHandler('pos-cobro-registrar-comprobante', comp({ montoTicket: 24000 })), 'POS_COMPROBANTE_MONTO', 'el monto del ticket tiene que ser el del cobro');
    falla(await invokeHandler('pos-cobro-registrar-comprobante', comp({ ultimos4: '' })), 'POS_COMPROBANTE_INVALIDO', 'últimos 4 obligatorios');
    falla(await invokeHandler('pos-cobro-registrar-comprobante', comp({ codigoAutorizacion: '12' })), 'POS_COMPROBANTE_INVALIDO', 'autorización inválida');
    falla(await invokeHandler('pos-cobro-registrar-comprobante', comp({ observacion: 'x' })), 'POS_OBSERVACION_REQUERIDA', 'motivo obligatorio');
    const regK = await invokeHandler('pos-cobro-registrar-comprobante', comp({ codigoAutorizacion: ' 689792 ', numeroReferencia: '385000463019' }));
    const iK = await intento(k.token);
    ok(regK?.ok && iK.estado === 'APROBADO' && iK.pagoDetalleId == null && iK.lockMaquinaPosId == null, 'queda aprobado sin línea y libera el POS', iK);
    ok(iK.revisar && /DESDE EL COMPROBANTE/.test(iK.motivoRevision ?? '') && iK.resolucion === 'COMPROBANTE' && iK.resueltoPorId === supervisor.id
      && iK.codigoAutorizacion === '689792' && iK.panEnmascarado === '****1931' && iK.montoAprobado === 25000, 'a revisar, con quién lo cargó y los datos del ticket', iK);
    falla(await invokeHandler('pos-cobro-registrar-comprobante', comp()), 'POS_ESTADO_INVALIDO', 'un aprobado no se vuelve a registrar');
    falla(await invokeHandler('pos-cobro-anular', { token: k.token, observacion: 'prueba de anulación' }), 'POS_SIN_ANULACION', 'cargado desde el comprobante: no se anula por API');
    const lineaK = await invokeHandler('createPagoDetalle', { posIntentoId: iK.id, pago: { id: vK.pago.id }, formaPago: { id: tarjeta.id } });
    ok(!!lineaK?.id && (await lineasDe(iK.id)) === 1, 'después se registra en la venta como cualquier aprobado');

    // Mismo ticket en otro cobro (el F20 imprimió la boleta de la venta anterior): se frena salvo forzar.
    const vK2 = await nuevaVenta();
    sim.proximos.paso2.push('sinRed');
    const k2 = await iniciar(maq.id, vK2.venta.id, 25000);
    await esperar(k2.token);
    falla(await invokeHandler('pos-cobro-registrar-comprobante', comp({ token: k2.token, numeroReferencia: '0385000463019 ', codigoAutorizacion: '111111' })), 'POS_REFERENCIA_USADA', 'boleta ya usada (con ceros y espacios) → se frena');
    falla(await invokeHandler('pos-cobro-registrar-comprobante', comp({ token: k2.token, numeroReferencia: '999', codigoAutorizacion: '689792' })), 'POS_REFERENCIA_USADA', 'autorización ya usada → se frena');
    const forzK2 = await invokeHandler('pos-cobro-registrar-comprobante', comp({ token: k2.token, forzar: true }));
    const iK2 = await intento(k2.token);
    ok(forzK2?.ok && iK2.estado === 'APROBADO' && /YA ESTÁN EN OTRO COBRO/.test(iK2.motivoRevision ?? ''), 'forzando se registra, con el motivo a revisar', iK2.motivoRevision);

    // Venta que ya tiene otro aprobado + corrige un «sin cobro» declarado por error (DESCARTADO).
    sim.proximos.paso2.push('sinRed');
    const k3 = await iniciar(maq.id, vK.venta.id, 30000);
    await esperar(k3.token);
    await invokeHandler('pos-cobro-descartar', { token: k3.token, observacion: 'declarado por error', forzar: true, verificadoEnPos: true });
    ok((await intento(k3.token)).estado === 'DESCARTADO', 'declarado sin cobro');
    const c3 = { token: k3.token, codigoAutorizacion: '777001', numeroReferencia: '700001', ultimos4: '1931', montoTicket: 30000, observacion: 'el POS lo muestra aprobado' };
    falla(await invokeHandler('pos-cobro-registrar-comprobante', c3), 'POS_VENTA_YA_COBRADA', 'la venta ya tiene otro aprobado → se frena');
    const reg3 = await invokeHandler('pos-cobro-registrar-comprobante', { ...c3, forzar: true });
    ok(reg3?.ok && (await intento(k3.token)).estado === 'APROBADO', 'un DESCARTADO por error se corrige con el comprobante (forzando por la venta)');

    // Un RECHAZADO o SIN_COBRO también pudo cobrar (el POS es la verdad): se corrige igual.
    for (const [modo, esperado, monto] of [['rechazar400', 'RECHAZADO', 31000], ['colgar', 'SIN_COBRO', 32000]] as const) {
      const vX = await nuevaVenta();
      if (modo === 'colgar') {
        // Sin «paso 1 puede cobrar» (Bancard): paso 1 colgado → SIN_COBRO.
        simB.proximos.paso1.push('colgar');
        const x = await iniciar(maqB.id, vX.venta.id, monto);
        ok((await esperar(x.token)).estado === esperado, `Bancard paso 1 colgado → ${esperado}`);
        ok((await invokeHandler('pos-cobro-detalle', x.token))?.intento?.verificarEnPos === false, 'Bancard: la vista no pide verificar en el POS');
        const rx = await invokeHandler('pos-cobro-registrar-comprobante', { token: x.token, codigoAutorizacion: `B${monto}`, numeroReferencia: `B${monto}`, ultimos4: '4242', montoTicket: monto, observacion: 'el POS lo muestra aprobado' });
        ok(rx?.ok && rx.intento.estado === 'APROBADO', `desde ${esperado} se registra con el comprobante`);
      } else {
        sim.proximos.paso1.push(modo);
        const x = await iniciar(maq.id, vX.venta.id, monto);
        ok((await esperar(x.token)).estado === esperado, `paso 1 ${modo} → ${esperado}`);
        const rx = await invokeHandler('pos-cobro-registrar-comprobante', { token: x.token, codigoAutorizacion: `R${monto}`, numeroReferencia: `R${monto}`, ultimos4: '4242', montoTicket: monto, observacion: 'el POS lo muestra aprobado' });
        ok(rx?.ok && rx.intento.estado === 'APROBADO', `desde ${esperado} se registra con el comprobante`);
      }
    }

    // ════════════════ recuperación ════════════════
    console.log('Recuperación al arranque');
    const viejo = new Date(Date.now() - 60 * 60 * 1000);
    const fila = async (estado: string, operacion = 'TARJETA_CONTADO', antiguo = true, integracion = 'FEITIAN_DINELCO_V1') => {
      const r = await R(PosIntentoCobro).insert({
        token: `${integracion.slice(0, 2)}-${estado}-${operacion}-${antiguo}`.slice(0, 36), facturaNro: String(9000000000000 + Math.floor(Math.random() * 1e9)),
        maquinaPosId: 9000 + Math.floor(Math.random() * 1000), lockMaquinaPosId: null, integracion, operacion, estado, monto: 1000, revisar: false,
      } as any);
      const id = r.identifiers[0].id;
      if (antiguo) await ds.query(`UPDATE "pos_intentos_cobro" SET "updated_at" = ${pgDb ? '$1' : '?'} WHERE "id" = ${pgDb ? '$2' : '?'}`, [pgDb ? viejo : viejo.toISOString().replace('T', ' ').slice(0, 19), id]);
      return id;
    };
    const ids2 = {
      p2: await fila('ENVIADO_PASO2'), p1: await fila('ENVIADO_PASO1'), qr: await fila('ENVIADO_PASO1', 'QR'),
      esp: await fila('ESPERANDO_PASO2'), cre: await fila('CREADO'), reciente: await fila('ENVIADO_PASO2', 'TARJETA_CONTADO', false),
      bp1: await fila('ENVIADO_PASO1', 'TARJETA_CONTADO', true, 'BANCARD_CAJAPOS_A2_V1'), besp: await fila('ESPERANDO_PASO2', 'TARJETA_CONTADO', true, 'BANCARD_CAJAPOS_A2_V1'),
    };
    const n = await recuperarAlArranque(ds);
    const est2 = async (id: number) => ((await R(PosIntentoCobro).findOne({ where: { id } })) as any).estado;
    ok(n === 7, 'recupera los siete viejos', n);
    ok(await est2(ids2.p2) === 'SIN_RESPUESTA', 'paso 2 enviado → SIN_RESPUESTA');
    ok(await est2(ids2.p1) === 'SIN_RESPUESTA' && await est2(ids2.esp) === 'SIN_RESPUESTA', 'F20: paso 1 de tarjeta o esperando el 2 → SIN_RESPUESTA (el paso 1 pudo cobrar)');
    ok(await est2(ids2.bp1) === 'SIN_COBRO' && await est2(ids2.besp) === 'SIN_COBRO', 'POS que autoriza en el paso 2 (Bancard): paso 1 o esperando el 2 → SIN_COBRO');
    ok(await est2(ids2.qr) === 'SIN_RESPUESTA', 'QR enviado (un paso) → SIN_RESPUESTA');
    ok(await est2(ids2.cre) === 'ERROR', 'creado sin enviar → ERROR');
    ok(await est2(ids2.reciente) === 'ENVIADO_PASO2', 'uno reciente puede estar vivo en otro nodo: no se toca');

    // ════════════════ facturaNro Bancard ════════════════
    console.log('facturaNro de 10 dígitos en el mismo segundo');
    const vB = await nuevaVenta();
    const vB2 = await nuevaVenta();
    const [fb1, fb2] = await Promise.all([iniciar(maqB.id, vB.venta.id, 1000), iniciar(maqB2.id, vB2.venta.id, 1000)]);
    const [ib1, ib2] = [await esperar(fb1.token), await esperar(fb2.token)];
    ok(ib1.facturaNro !== ib2.facturaNro && ib1.facturaNro.length === 10 && ib2.facturaNro.length === 10, 'dos cobros simultáneos, dos números distintos de 10 dígitos', [ib1.facturaNro, ib2.facturaNro]);

    // ════════════════ cancelar venta y anular ════════════════
    console.log('Cancelar la venta deja el cobro para anular');
    await invokeHandler('createPagoDetalle', { posIntentoId: ib1.id, pago: { id: vB.pago.id }, formaPago: { id: tarjeta.id } });
    falla(await invokeHandler('pos-cobro-anular', { token: fb1.token, observacion: 'cliente arrepentido' }), 'POS_INTENTO_CON_LINEA', 'con línea activa no se anula');
    await ds.transaction((m) => cancelarVentaCompletaEnTx(m, ds, vB.venta.id, { usuarioId: supervisor.id, motivo: 'PRUEBA' }));
    const huerfB = await intento(fb1.token);
    ok(huerfB.pagoDetalleId == null, 'cancelar la venta desvincula el cobro');
    falla(await como(cajero, () => invokeHandler('pos-cobro-anular', { token: fb1.token, observacion: 'cliente arrepentido' })), 'FORBIDDEN', 'anular exige POS_ANULAR_COBROS');
    const an = await invokeHandler('pos-cobro-anular', { token: fb1.token, observacion: 'cliente arrepentido' });
    ok(an?.ok && an.intento.estado === 'ANULADO', 'Bancard anula por sistema', an);
    falla(await invokeHandler('pos-cobro-anular', { token: t.token, observacion: 'cliente arrepentido' }), 'POS_SIN_ANULACION', 'Dinelco no anula por sistema');
    const man = await invokeHandler('pos-cobro-anular', { token: t.token, observacion: 'pedida a bepsa', manual: true });
    ok(man?.ok && man.intento.estado === 'ANULACION_SOLICITADA', 'Dinelco: se registra la anulación pedida');

    console.log('Anular reserva el cobro (no se registra en una venta mientras el POS anula)');
    const vC = await nuevaVenta();
    const rC = await iniciar(maqB.id, vC.venta.id, 2222);
    await esperar(rC.token);
    simB.demoraMs = 600;
    const [anC, vinC] = await Promise.all([
      invokeHandler('pos-cobro-anular', { token: rC.token, observacion: 'cliente arrepentido' }),
      new Promise((r) => setTimeout(r, 150)).then(() => invokeHandler('pos-cobro-vincular', { token: rC.token, pagoId: vC.pago.id, formaPagoId: tarjeta.id })),
    ]);
    simB.demoraMs = 0;
    ok(anC?.ok && anC.intento.estado === 'ANULADO' && vinC?.ok === false && vinC.codigo === 'POS_INTENTO_ANULANDO', 'durante la anulación no se puede registrar', { anC, vinC });
    ok((await lineasDe((await intento(rC.token)).id)) === 0, 'y no quedó línea de un cobro anulado');

    console.log('Consulta Bancard: lo que encuentra por monto lo confirma un supervisor');
    const vD = await nuevaVenta();
    simB.proximos.paso2.push('colgar');
    const rD = await iniciar(maqB.id, vD.venta.id, 3333);
    await esperar(rD.token);
    const cD = await como(cajero, () => invokeHandler('pos-cobro-consultar', rD.token));
    ok(cD?.ok && cD.intento.estado === 'SIN_RESPUESTA' && !!cD.candidato, 'la consulta no lo da por aprobado: muestra el candidato', cD);
    falla(await como(cajero, () => invokeHandler('pos-cobro-consultar', rD.token, { confirmar: true })), 'FORBIDDEN', 'el cajero no confirma el candidato');
    const okD = await invokeHandler('pos-cobro-consultar', rD.token, { confirmar: true });
    ok(okD?.ok && okD.intento.estado === 'APROBADO' && okD.intento.revisar, 'el supervisor confirma: aprobado a revisar', okD);
    const vE = await nuevaVenta();
    simB.proximos.paso2.push('colgar');
    const rE = await iniciar(maqB.id, vE.venta.id, 3333);
    await esperar(rE.token);
    // Las dos ventas aprobadas por 3333 en el POS: la de D ya es de otro cobro, la otra es la de E.
    const cE = await invokeHandler('pos-cobro-consultar', rE.token);
    const refD = (await intento(rD.token)).numeroReferencia;
    ok(cE?.ok && cE.candidato && !cE.candidato.includes(`REF ${refD}`), 'la consulta no ofrece una boleta que ya es de otro cobro', { cE, refD });
    await invokeHandler('pos-cobro-descartar', { token: rE.token, observacion: 'prueba de consulta', forzar: true, verificadoEnPos: true });

    console.log('Vincular un huérfano a otra venta');
    const v7 = await nuevaVenta();
    falla(await como(cajero, () => invokeHandler('pos-cobro-vincular', { token: fb2.token, pagoId: v7.pago.id, formaPagoId: tarjeta.id, otraVenta: true })), 'FORBIDDEN', 'a otra venta sólo con POS_RESOLVER_COBROS');
    falla(await como(cajero, () => invokeHandler('pos-cobro-vincular', { token: fb2.token, pagoId: v7.pago.id, formaPagoId: tarjeta.id })), 'POS_INTENTO_DE_OTRA_VENTA', 'sin el flag, otra venta se rechaza');
    const vin = await invokeHandler('pos-cobro-vincular', { token: fb2.token, pagoId: v7.pago.id, formaPagoId: tarjeta.id, otraVenta: true });
    const iv = await intento(fb2.token);
    ok(vin?.ok && iv.ventaId === v7.venta.id && iv.resolucion === 'VINCULADO', 'vinculado a la otra venta', iv);

    console.log('Permisos de cada canal (usuario sin permisos)');
    const sinPermiso: Array<[string, any[]]> = [
      ['pos-cobro-estado', [r1.token]], ['pos-cobro-cancelar', [r1.token]], ['pos-cobro-consultar', [r1.token]],
      ['pos-cobros-pendientes-venta', [v1.venta.id]], ['pos-cobros-pendientes-caja', [caja.id]], ['pos-cobro-detalle', [r1.token]],
      ['pos-probar-conexion', [{ maquinaPosId: maq.id }]], ['pos-cobro-iniciar', [{ maquinaPosId: maq.id, ventaId: v1.venta.id, monto: 1, operacion: 'TARJETA_CONTADO' }]],
      ['pos-cobro-vincular', [{ token: r1.token, pagoId: v1.pago.id, formaPagoId: tarjeta.id }]], ['pos-cobro-descartar', [{ token: r1.token, observacion: 'xxxxxx' }]], ['pos-cobro-registrar-comprobante', [{ token: r1.token, codigoAutorizacion: '123456', numeroReferencia: '1', ultimos4: '1234', montoTicket: 1, observacion: 'xxxxxx' }]],
      ['pos-cobro-anular', [{ token: r1.token, observacion: 'xxxxxx' }]], ['pos-cobros-list', [{}]], ['pos-drivers-list', []], ['get-maquina-pos-por-codigo', ['POS0001']],
    ];
    for (const [canal, args] of sinPermiso) falla(await como(nadie, () => invokeHandler(canal, ...args)), 'FORBIDDEN', `${canal} exige permiso`);
    await lanza(() => como(nadie, () => invokeHandler('update-maquina-pos', maq.id, { nombre: 'x' })), /PERMISO|FORBIDDEN/i, 'update-maquina-pos exige permiso');
    await lanza(() => como(nadie, () => invokeHandler('delete-maquina-pos', maq.id)), /PERMISO|FORBIDDEN/i, 'delete-maquina-pos exige permiso');
    await lanza(() => invokeHandler('update-maquina-pos', maq.id, { puerto: 70000 }), /MAQUINA_POS_PUERTO/, 'puerto fuera de rango');
    await lanza(() => invokeHandler('update-maquina-pos', maq.id, { puerto: 0 }), /MAQUINA_POS_PUERTO/, 'puerto 0');

    console.log('Estados inválidos');
    falla(await invokeHandler('pos-cobro-consultar', r1.token), 'POS_ESTADO_INVALIDO', 'no se consulta un aprobado');
    const vR = await nuevaVenta();
    sim.proximos.paso1.push('rechazar400'); // rechazo explícito antes de leer la tarjeta
    const rR = await iniciar(maq.id, vR.venta.id, 1234);
    const iR = await esperar(rR.token);
    ok(iR.estado === 'RECHAZADO' && iR.lockMaquinaPosId == null, 'rechazado libera el POS');
    falla(await invokeHandler('pos-cobro-anular', { token: rR.token, observacion: 'no corresponde', manual: true }), 'POS_ESTADO_INVALIDO', 'no se anula un rechazado');
    await lanza(() => invokeHandler('createPagoDetalle', { posIntentoId: iR.id, pago: { id: vR.pago.id }, formaPago: { id: tarjeta.id } }), /POS_INTENTO_NO_APROBADO/, 'un rechazado no genera línea');
    falla(await invokeHandler('pos-cobro-anular', { token: t.token, observacion: 'no' }), 'POS_OBSERVACION_REQUERIDA', 'anular exige motivo');
    const cancelado = await invokeHandler('pos-cobro-cancelar', rR.token);
    ok(cancelado?.ok && cancelado.intento.estado === 'RECHAZADO', 'cancelar un cobro ya terminado no lo cambia');
    const idC = (await R(PosIntentoCobro).insert({ token: 'cancelar-creado-0000000000000000000', facturaNro: '1999999999999', maquinaPosId: maq2.id, lockMaquinaPosId: maq2.id,
      integracion: 'FEITIAN_DINELCO_V1', operacion: 'TARJETA_CONTADO', estado: 'CREADO', monto: 1, revisar: false } as any)).identifiers[0].id;
    const canc = await invokeHandler('pos-cobro-cancelar', 'cancelar-creado-0000000000000000000');
    ok(canc?.ok && canc.intento.estado === 'CANCELADO' && (await R(PosIntentoCobro).findOne({ where: { id: idC } }) as any).lockMaquinaPosId == null, 'cancelar antes de enviar: CANCELADO y POS libre');

    console.log('Host validado al enviar');
    const vH = await nuevaVenta();
    await R(E('financiero/maquina-pos.entity').MaquinaPos).update({ id: maq.id }, { host: '169.254.169.254' });
    falla(await iniciar(maq.id, vH.venta.id, 1000), 'POS_HOST_INVALIDO', 'host cambiado en la base: se rechaza al enviar');
    await R(E('financiero/maquina-pos.entity').MaquinaPos).update({ id: maq.id }, { host: '127.0.0.1' });
    delete process.env['FRC_POS_PERMITIR_LOOPBACK'];
    falla(await iniciar(maq.id, vH.venta.id, 1000), 'POS_HOST_INVALIDO', 'loopback sólo con la app sin empaquetar o el flag');
    process.env['FRC_POS_PERMITIR_LOOPBACK'] = '1';

    console.log('Caja de la venta, no del payload; caja cerrada');
    const conteo2: any = await save(Conteo, { activo: true, tipo: 'APERTURA', fecha: new Date() });
    const term2: any = await save(Dispositivo, { nombre: 'CAJA 2', activo: true });
    const caja2: any = await save(Caja, { estado: 'ABIERTO', activo: true, fechaApertura: new Date(), conteoApertura: { id: conteo2.id }, dispositivo: { id: term2.id } });
    const rS = await iniciar(maq.id, vH.venta.id, 1000, 'TARJETA_CONTADO', { cajaId: caja2.id });
    ok((await esperar(rS.token)).cajaId === caja.id, 'el cajaId del payload se ignora: manda la venta');
    const v2c: any = await invokeHandler('createVenta', { estado: 'ABIERTA', caja: { id: caja2.id } });
    await R(Caja).update({ id: caja2.id }, { estado: 'CERRADO', fechaCierre: new Date() } as any);
    const rCerr = await iniciar(maq.id, v2c.id, 1000);
    ok(rCerr?.ok === false && /CAJA|cerrad/i.test(`${rCerr.codigo} ${rCerr.mensaje}`), 'caja de la venta cerrada: no se cobra', rCerr);

    console.log('Cotejo de terminal');
    await R(E('financiero/maquina-pos.entity').MaquinaPos).update({ id: maq.id }, { codigoTerminal: '11111111' });
    const vT = await nuevaVenta();
    const iT = await esperar((await iniciar(maq.id, vT.venta.id, 4321)).token);
    ok(iT.estado === 'APROBADO' && iT.revisar && /TERMINAL INFORMADA/.test(iT.motivoRevision ?? ''), 'terminal distinta: se registra igual, a revisar', iT.motivoRevision);
    await R(E('financiero/maquina-pos.entity').MaquinaPos).update({ id: maq.id }, { codigoTerminal: '60309772' });

    console.log('Otras formas de soltar la línea');
    const lT: any = await invokeHandler('createPagoDetalle', { posIntentoId: iT.id, pago: { id: vT.pago.id }, formaPago: { id: tarjeta.id } });
    await invokeHandler('updatePagoDetalle', lT.id, { activo: false });
    ok((await intento(iT.token)).pagoDetalleId == null && (await R(PagoDetalle).findOne({ where: { id: lT.id } }) as any).posIntentoId == null, 'desactivar la línea libera el cobro');
    const lT2: any = await invokeHandler('createPagoDetalle', { posIntentoId: iT.id, pago: { id: vT.pago.id }, formaPago: { id: tarjeta.id } });
    await ds.query(`UPDATE "ventas" SET "pago_id" = NULL WHERE "id" = ${pgDb ? '$1' : '?'}`, [vT.venta.id]);
    await invokeHandler('deletePago', vT.pago.id);
    ok((await intento(iT.token)).pagoDetalleId == null && !(await R(PagoDetalle).findOne({ where: { id: lT2.id } })), 'borrar el pago libera el cobro');
    let dupl = false;
    try {
      await R(PagoDetalle).save([R(PagoDetalle).create({ valor: 1, descripcion: 'A', pago: { id: v1.pago.id }, posIntentoId: 999999 } as any), R(PagoDetalle).create({ valor: 1, descripcion: 'B', pago: { id: v1.pago.id }, posIntentoId: 999999 } as any)] as any);
    } catch { dupl = true; }
    ok(dupl, 'la base no admite dos líneas con el mismo cobro');

    console.log('El ejecutor no deja cobros colgados');
    const vX = await nuevaVenta();
    setCobroPosDeps({ ctx: { ...ctxDriverReal, http: async () => { throw new Error('falla interna'); }, dormir: async () => undefined } });
    const iX = await esperar((await iniciar(maq2.id === maq.id ? maq.id : maqSinManual.id, vX.venta.id, 1000)).token);
    setCobroPosDeps({ ctx: { ...ctxDriverReal, dormir: (ms: number) => new Promise<void>((r) => setTimeout(r, Math.min(ms, 30))) } });
    ok(iX.estado === 'SIN_RESPUESTA', 'una excepción en medio del cobro: SIN_RESPUESTA (conservador), no queda «en curso»', iX.estado);
    await invokeHandler('pos-cobro-descartar', { token: iX.token, observacion: 'falla interna de prueba', forzar: true, verificadoEnPos: true });
    const vY = await nuevaVenta();
    sim.demoraMs = 600;
    const rY = await iniciar(maq.id, vY.venta.id, 1000);
    await new Promise((r) => setTimeout(r, 100));
    await recuperarAlArranque(ds, 0);
    const enVuelo = await intento(rY.token);
    ok(['ENVIADO_PASO1', 'ESPERANDO_PASO2', 'ENVIADO_PASO2'].includes(enVuelo.estado), 'la recuperación no toca un cobro vivo en este proceso', enVuelo.estado);
    ok((await esperar(rY.token)).estado === 'APROBADO', '…que termina aprobado');
    sim.demoraMs = 0;

    console.log('Consulta Bancard ambigua');
    const vAmb = await nuevaVenta();
    simB.aprobadas.push({ facturaNro: '1', monto: 4444, boleta: '77001', autorizacion: '770001' }, { facturaNro: '2', monto: 4444, boleta: '77002', autorizacion: '770002' });
    simB.proximos.paso2.push('colgar');
    const rAmb = await iniciar(maqB.id, vAmb.venta.id, 4444);
    ok(rAmb?.ok, 'el POS Bancard está libre', rAmb);
    await esperar(rAmb.token);
    const cAmb = await invokeHandler('pos-cobro-consultar', rAmb.token);
    ok(cAmb?.ok && cAmb.intento.estado === 'SIN_RESPUESTA' && !cAmb.candidato && /ventas aprobadas por ese monto/i.test(cAmb.intento.mensaje ?? ''), 'varias coincidencias: no elige ninguna', cAmb?.intento?.mensaje);
    await invokeHandler('pos-cobro-descartar', { token: rAmb.token, observacion: 'prueba ambigua', forzar: true, verificadoEnPos: true });

    console.log('Lo que sale por canales abiertos');
    const formas: any[] = await como(nadie, () => invokeHandler('getFormasPago'));
    const mq = formas.flatMap((f: any) => f.maquinasPos || []).find((m: any) => m.id === maq.id);
    ok(mq && mq.integracion && mq.host === undefined && mq.codigoComercio === undefined && mq.configJson === undefined && (mq.dispositivo === null || Object.keys(mq.dispositivo).join() === 'id'),
      'getFormasPago no publica la red del POS ni el dispositivo entero', mq);
    const pc = await como(cajero, () => invokeHandler('pos-cobros-pendientes-caja', caja.id));
    ok(pc?.ok && pc.intentos.length > 0 && pc.intentos.every((x: any) => x.token === undefined), 'pendientes de la caja: sin tokens', pc?.intentos?.length);

    console.log('Listado');
    const lista = await invokeHandler('pos-cobros-list', { soloHuerfanos: true });
    ok(lista?.ok && lista.intentos.every((x: any) => (x.estado === 'APROBADO' && !x.pagoDetalleId) || x.estado === 'SIN_RESPUESTA'), 'filtro de huérfanos', lista?.intentos?.map((x: any) => x.estado));
    falla(await como(nadie, () => invokeHandler('pos-cobros-list', {})), 'FORBIDDEN', 'el listado exige BANCOS_VER');
    const det = await invokeHandler('pos-cobro-detalle', r1.token);
    ok(det?.ok && det.log.length >= 2 && det.intento.maquinaNombre === 'DINELCO CAJA UNO', 'detalle con log');
  } finally {
    await sim.cerrar();
    await simB.cerrar();
    await ds.destroy();
  }
  console.log(`\n${passed} ok, ${failed} fallas`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
