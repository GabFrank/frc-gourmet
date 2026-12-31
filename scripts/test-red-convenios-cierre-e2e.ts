/**
 * Red de convenios, G4 v2 cierre del período y descuentos (#381): dos instalaciones de Gourmet (A y B) hablando por el receptor
 * real (`POST /graphql` con fastify.inject), con el mismo protocolo DEUDA_* que `DeudaEmpresaService` de FRC Comercial.
 * Cubre: propuesta y confirmación (CxC + cargo en A, CxP en B), reenvío, rechazo, anulación antes y después de
 * confirmar, hash alterado, confirmación con otros datos (descuadre) y su reversión, falta de proveedor (error y
 * reintento), moneda extranjera con cotización, duplicado con «forzar», saldo y payload igual al de Comercial.
 * RED_PG_B=<base>: la instalación B corre en Postgres.
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import Fastify, { FastifyInstance } from 'fastify';
import { DataSource } from 'typeorm';

import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerRedRoutes } from '../electron/server/red-routes';
import { emitirClaveEntrante, encolar, procesarBandeja, Transporte } from '../electron/services/red/red-convenios.service';
import {
  aplicarDeuda, confirmarDeuda, pedirAnulacionDeuda, payloadDeuda, proponerDeuda, rechazarDeuda, resolverDescuadreDeuda, saldoDeudas,
} from '../electron/services/red/red-deuda.service';
import { hashDeuda } from '../electron/services/red/contrato-hash';
import { RedEmpresaPar, RedEnvio } from '../src/app/database/entities/red/red-convenios.entity';
import { RedDeuda, RedDeudaEstado as E } from '../src/app/database/entities/red/red-deuda.entity';
import { Empresa } from '../src/app/database/entities/sistema/empresa.entity';
import { Persona } from '../src/app/database/entities/personas/persona.entity';
import { Cliente } from '../src/app/database/entities/personas/cliente.entity';
import { Proveedor } from '../src/app/database/entities/compras/proveedor.entity';
import { CuentaPorCobrar } from '../src/app/database/entities/financiero/cuenta-por-cobrar.entity';
import { CuentaPorPagar } from '../src/app/database/entities/financiero/cuenta-por-pagar.entity';
import { MovimientoCliente } from '../src/app/database/entities/financiero/movimiento-cliente.entity';
import { Usuario } from '../src/app/database/entities/personas/usuario.entity';
import { hashPassword } from '../electron/utils/password.utils';
import { clearPermissionCache } from '../electron/utils/auth.utils';
import { seedPermissions } from '../electron/handlers/permissions.handler';
import { seedSystemData } from '../electron/utils/seed-system';
import { handlerRegistry } from '../electron/utils/handler-registry';
import { registerRedConveniosHandlers } from '../electron/handlers/red-convenios.handler';
import { aplicarEstadoPagoCuota } from '../electron/handlers/cuentas-por-pagar.handler';
import { getCuotasCobrablesCliente } from '../electron/handlers/convenios.handler';
import { asegurarNoEsDeudaDeRed, MENSAJE_DEUDA_RED } from '../electron/services/red/red-deuda-guard';
import { CuentaPorPagarCuota } from '../src/app/database/entities/financiero/cuenta-por-pagar-cuota.entity';
import { CuentaPorCobrarCuota } from '../src/app/database/entities/financiero/cuenta-por-cobrar-cuota.entity';
import { cancelarSaldo, cerrarPeriodo, deudaUuid } from '../electron/services/red/red-cierre.service';
import { planificar, sincronizar, revertir, reintegros, avisarAprobacion } from '../electron/services/red/red-venta-descuentos';
import { anularVentaRed, corregirVentaRed } from '../electron/services/red/red-venta.service';
import { borradoresAutomaticos } from '../electron/services/red/red-convenios.worker';
import { ConfiguracionRrhh } from '../src/app/database/entities/rrhh/configuracion-rrhh.entity';
import { seedLiquidacionConceptos } from '../electron/handlers/liquidacion-sueldo.handler';
import { RedCierre, RedCierreAjuste, RedVenta, RedVentaDescuento } from '../src/app/database/entities/red/red-venta.entity';
import { randomUUID } from 'crypto';


let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}

const RECIBIR = 'mutation($uuid: String!, $tipo: String!, $payload: String!) { convenioRecibir(uuid: $uuid, tipo: $tipo, payload: $payload) }';
const RUC_A = '80000001-1';
const RUC_B = '80000002-2';

async function nuevaBase(nombre: string): Promise<DataSource> {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, `test-red-cierre-${nombre}.db`);
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const pg = nombre === 'b' ? process.env['RED_PG_B'] : undefined;
  const ds = pg
    ? new DataSource({ ...(getDataSourceOptions(tmpDir, { type: 'postgres', host: process.env['PGHOST'] || '127.0.0.1', database: pg, username: process.env['PGUSER'] || 'postgres', password: process.env['PGPASSWORD'] || '' } as any) as any), synchronize: false, migrationsRun: false })
    : new DataSource({ ...(getDataSourceOptions(tmpDir) as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  if (pg) { await ds.query('DROP SCHEMA public CASCADE'); await ds.query('CREATE SCHEMA public'); }
  await ds.runMigrations({ transaction: 'each' });
  return ds;
}

interface Lado { ds: DataSource; f: FastifyInstance; par: RedEmpresaPar; clienteId: number; proveedorId: number }

async function preparar(ds: DataSource, nombre: string, ruc: string, rucPar: string): Promise<Omit<Lado, 'f'>> {
  await ds.getRepository(Empresa).save(ds.getRepository(Empresa).create({ nombre, ruc, redConveniosHabilitada: true } as any));
  if ((await ds.query(`SELECT count(*) AS n FROM monedas`))[0].n == 0) {
    await ds.query(`INSERT INTO monedas (denominacion, simbolo, "countryCode", activo, principal, decimales) VALUES ('GUARANI','₲','PY',${ds.options.type === 'postgres' ? 'true' : 1},${ds.options.type === 'postgres' ? 'true' : 1},0)`);
    await ds.query(`INSERT INTO monedas (denominacion, simbolo, "countryCode", activo, principal, decimales) VALUES ('DOLAR','$','US',${ds.options.type === 'postgres' ? 'true' : 1},${ds.options.type === 'postgres' ? 'false' : 0},2)`);
  }
  const persona = await ds.getRepository(Persona).save(ds.getRepository(Persona).create({ nombre: `EMPRESA ${rucPar}` } as any) as any) as unknown as Persona;
  const cliente = await ds.getRepository(Cliente).save(ds.getRepository(Cliente).create({ persona: { id: persona.id }, credito: true } as any) as any) as unknown as Cliente;
  const prov = await ds.getRepository(Proveedor).save(ds.getRepository(Proveedor).create({ nombre: `EMPRESA ${rucPar}` } as any) as any) as unknown as Proveedor;
  const par = await ds.getRepository(RedEmpresaPar).save({ nombre: `PAR ${rucPar}`, ruc: rucPar, urlApi: 'https://x.test', activo: true, clienteId: cliente.id, proveedorId: prov.id });
  return { ds, par, clienteId: cliente.id, proveedorId: prov.id };
}

async function main() {
  const dsA = await nuevaBase('a');
  const dsB = await nuevaBase('b');
  await seedPermissions(dsA);
  await seedSystemData(dsA);
  const a0 = await preparar(dsA, 'VENDEDORA A', RUC_A, RUC_B);
  const b0 = await preparar(dsB, 'EMPLEADORA B', RUC_B, RUC_A);
  const A: Lado = { ...a0, f: Fastify() };
  const B: Lado = { ...b0, f: Fastify() };
  registerRedRoutes(A.f, A.ds);
  registerRedRoutes(B.f, B.ds);
  await A.f.ready(); await B.f.ready();
  const claveEnA = await emitirClaveEntrante(A.ds, A.par.id);
  const claveEnB = await emitirClaveEntrante(B.ds, B.par.id);
  const transporteHacia = (destino: Lado, clave: string): Transporte => async (_par, envio) => {
    const res = await destino.f.inject({ method: 'POST', url: '/graphql', headers: { 'x-convenio-token': clave },
      payload: { query: RECIBIR, variables: { uuid: envio.uuid, tipo: envio.tipo, payload: envio.payload } } });
    const body = res.json() as any;
    if (res.statusCode >= 300) throw new Error(`${res.statusCode}: ${JSON.stringify(body)}`);
    if (body.errors?.length) throw new Error(body.errors[0].message);
    return body.data.convenioRecibir;
  };
  const tA = transporteHacia(B, claveEnB);
  const tB = transporteHacia(A, claveEnA);
  const entregar = async () => {
    for (let i = 0; i < 6; i++) {
      await A.ds.query(`UPDATE red_envios SET proximo_intento = 0 WHERE estado = 'PENDIENTE'`);
      await B.ds.query(`UPDATE red_envios SET proximo_intento = 0 WHERE estado = 'PENDIENTE'`);
      const n = (await procesarBandeja(A.ds, tA)) + (await procesarBandeja(B.ds, tB));
      if (n === 0) break;
    }
  };
  const tx = <T>(l: Lado, fn: (m: any) => Promise<T>) => l.ds.transaction(fn);
  const errores = async (l: Lado) => (await l.ds.query(`SELECT tipo, ultimo_error FROM red_envios WHERE estado <> 'ENVIADO'`));

  /** Inserta la misma venta en las dos (vendedora A / empleadora B). */
  const venta = async (periodo: string, fecha: string, monto: number, estadoB = 'VIGENTE', funcionarioId: number | null = 7, parB = B.par.id) => {
    const uuid = randomUUID();
    const base: any = { uuid, version: 1, versionEmpleadora: 0, rucVendedora: RUC_A, rucEmpleadora: RUC_B, idRemotoFuncionario: '7',
      tipoDoc: 'CI', documentoCanonico: '123', nombre: 'X', ventaIdOrigen: String(Math.floor(Math.random() * 1e6)), numeroComprobante: null,
      sucursalId: null, fecha, periodo, fueraTermino: false, monedaIso: 'PYG', monto, montoOriginal: monto, huella: '0'.repeat(64), montoDescontado: 0 };
    await A.ds.getRepository(RedVenta).save({ ...base, rol: 'VENDEDORA', empresaParId: A.par.id, estado: 'VIGENTE' });
    await B.ds.getRepository(RedVenta).save({ ...base, rol: 'EMPLEADORA', empresaParId: parB, estado: estadoB, funcionarioId });
    return uuid;
  };
  const cierreA = (periodo: string) => A.ds.getRepository(RedCierre).findOne({ where: { rol: 'VENDEDORA', periodo, empresaParId: A.par.id } });
  const cierreB = (periodo: string) => B.ds.getRepository(RedCierre).findOne({ where: { rol: 'EMPLEADORA', periodo, empresaParId: B.par.id } });

  console.log('\n[1] Envío de venta pendiente en la bandeja frena el cierre');
  const v1 = await venta('2026-10', '2026-10-05T10:00:00-03:00', 100000);
  const v2 = await venta('2026-10', '2026-10-06T10:00:00-03:00', 50000);
  await tx(A, (m) => encolar(m, A.par.id, 'VENTA_CONVENIO', { fake: true }));
  let r = await tx(A, (m) => cerrarPeriodo(m, A.par.id, '2026-10'));
  ok(r.estado === 'PENDIENTE_ENTREGA' && !(await cierreA('2026-10')), 'no sale con VENTA_* sin entregar', r.estado);
  await A.ds.query(`DELETE FROM red_envios WHERE tipo = 'VENTA_CONVENIO'`);

  console.log('\n[2] Cierre → CONFIRMADO → una sola deuda CONVENIO');
  r = await tx(A, (m) => cerrarPeriodo(m, A.par.id, '2026-10'));
  ok(r.estado === 'EMITIDO' && r.cierre!.total === 150000 && r.cierre!.version === 1, 'cierre v1 por 150.000', r.cierre);
  // reemisión: llega otra venta del período antes de confirmar → v2; la respuesta a v1 se ignora
  const v3 = await venta('2026-10', '2026-10-07T10:00:00-03:00', 25000);
  r = await tx(A, (m) => cerrarPeriodo(m, A.par.id, '2026-10'));
  ok(r.estado === 'EMITIDO' && r.cierre!.version === 2 && r.cierre!.total === 175000, 'cambio antes de confirmar → v2', r.cierre);
  await entregar();
  const cA = await cierreA('2026-10'); const cB = await cierreB('2026-10');
  ok(cA?.estado === 'CONFIRMADO' && cA.version === 2 && cB?.estado === 'CONFIRMADO' && cB.version === 2, 'confirmado en las dos (v2; la respuesta a v1 se ignoró)', { cA, cB, eA: await errores(A), eB: await errores(B) });
  const du = deudaUuid(cA!.uuid, 2);
  const dA = await A.ds.getRepository(RedDeuda).find({ where: { tipo: 'CONVENIO' as any } });
  const dB = await B.ds.getRepository(RedDeuda).find({ where: { tipo: 'CONVENIO' as any } });
  ok(dA.length === 1 && dB.length === 1 && dA[0].uuid === du && dB[0].uuid === du && Number(dA[0].monto) === 175000, 'una deuda CONVENIO con uuid derivado en ambas', { dA, dB });
  const vB = await B.ds.getRepository(RedVenta).find({ where: { rol: 'EMPLEADORA', cierreUuid: cA!.uuid } });
  ok(vB.length === 3 && [v1, v2, v3].every((u) => vB.some((x) => x.uuid === u)), 'la empleadora marca cierreUuid en sus ventas');
  r = await tx(A, (m) => cerrarPeriodo(m, A.par.id, '2026-10'));
  ok(r.estado === 'YA_CONFIRMADO', 'cerrar otra vez no hace nada');

  console.log('\n[3] Descuadre por EN_RECLAMO local');
  const v4 = await venta('2026-11', '2026-11-03T10:00:00-03:00', 40000, 'EN_RECLAMO');
  await tx(A, (m) => cerrarPeriodo(m, A.par.id, '2026-11'));
  await entregar();
  const c11 = await cierreA('2026-11');
  ok(c11?.estado === 'DESCUADRE' && (c11.detalle ?? '').includes(v4), 'DESCUADRE con detalle', c11);
  // la vendedora la anula en su lado (simula el reclamo aceptado): el cierre se reemite sin ella
  await A.ds.getRepository(RedVenta).update({ uuid: v4, rol: 'VENDEDORA' }, { estado: 'ANULADA', version: 2 });
  await B.ds.getRepository(RedVenta).update({ uuid: v4, rol: 'EMPLEADORA' }, { estado: 'ANULADA', version: 2 });
  // ajuste negativo: venta de octubre (confirmada) anulada después → total negativo
  await A.ds.getRepository(RedCierreAjuste).save({ ajusteUuid: randomUUID(), rol: 'VENDEDORA', empresaParId: A.par.id, ventaUuid: v3, monto: -25000, cierreUuid: null });
  r = await tx(A, (m) => cerrarPeriodo(m, A.par.id, '2026-11'));
  await entregar();
  const c11b = await cierreA('2026-11');
  ok(r.estado === 'EMITIDO' && c11b?.estado === 'CONFIRMADO' && c11b.total === -25000, 'reemitido: CONFIRMADO con total negativo', c11b);
  ok((await A.ds.getRepository(RedDeuda).count({ where: { tipo: 'CONVENIO' as any } })) === 1, 'total negativo: sin deuda nueva');

  console.log('\n[4] Saldo negativo arrastrado al cierre siguiente');
  await venta('2026-12', '2026-12-02T10:00:00-03:00', 60000);
  r = await tx(A, (m) => cerrarPeriodo(m, A.par.id, '2026-12'));
  ok(r.cierre!.saldoAnterior === -25000 && r.cierre!.cierreAnteriorUuid === c11b!.uuid && r.cierre!.total === 35000, 'diciembre arrastra -25.000', r.cierre);
  await entregar();
  const c12 = await cierreA('2026-12');
  ok(c12?.estado === 'CONFIRMADO', 'empleadora valida el saldo anterior y confirma', { c12, b: await cierreB('2026-12') });
  ok((await B.ds.getRepository(RedCierre).findOneOrFail({ where: { uuid: c11b!.uuid, rol: 'EMPLEADORA' } })).absorbidoPor === c12!.uuid, 'empleadora marca absorbido');

  console.log('\n[5] cancelarSaldo');
  await A.ds.getRepository(RedCierre).save({ uuid: randomUUID(), version: 1, rol: 'VENDEDORA', empresaParId: A.par.id, rucVendedora: RUC_A, rucEmpleadora: RUC_B,
    periodo: '2026-09', total: -8000, saldoAnterior: 0, cierreAnteriorUuid: null, ventas: '[]', ajustes: '[]', huella: null, estado: 'CONFIRMADO', detalle: null, absorbidoPor: null, deudaUuid: null });
  const dSaldo = await tx(A, (m) => cancelarSaldo(m, A.par.id, '2026-09', null));
  const ds9 = await A.ds.getRepository(RedDeuda).findOneOrFail({ where: { uuid: dSaldo } });
  ok(ds9.tipo === 'PRESTAMO' && ds9.rolPropio === 'DEUDORA' && Number(ds9.monto) === 8000 && ds9.concepto === 'SALDO A FAVOR CIERRE CONVENIO 2026-09', 'deuda PRESTAMO a favor de la empleadora', ds9);
  ok((await cierreA('2026-09'))!.absorbidoPor === 'CANCELADO', 'absorbidoPor = CANCELADO');

  console.log('\n[6] planificar / sincronizar con tope y prioridad por fecha entre dos pares');
  const par2 = await B.ds.getRepository(RedEmpresaPar).save({ nombre: 'FARMACIA', ruc: '80000003-3', urlApi: 'https://y.test', activo: true });
  const w1 = await venta('2027-01', '2027-01-03T10:00:00-03:00', 30000, 'VIGENTE', 99);
  const w2 = await venta('2027-01', '2027-01-01T10:00:00-03:00', 20000, 'VIGENTE', 99, par2.id);
  const w3 = await venta('2027-01', '2027-01-05T10:00:00-03:00', 40000, 'VIGENTE', 99);
  // Crédito de la vendedora: la venta w1 tiene su CPC (30.000, una cuota) en A.
  const moneda = (await A.ds.query('SELECT id FROM monedas ORDER BY id LIMIT 1'))[0].id;
  const cpcA = await A.ds.getRepository(CuentaPorCobrar).save(A.ds.getRepository(CuentaPorCobrar).create({ cliente: { id: A.clienteId }, tipo: 'CREDITO_VENTA',
    descripcion: 'VENTA RED', montoTotal: 30000, montoCobrado: 0, cantidadCuotas: 1, fechaInicio: new Date(), moneda: { id: moneda }, estado: 'ACTIVO' } as any) as any) as any;
  const cuotaA = await A.ds.getRepository(CuentaPorCobrarCuota).save(A.ds.getRepository(CuentaPorCobrarCuota).create({ cuentaPorCobrar: { id: cpcA.id },
    numero: 1, fechaVencimiento: new Date(), monto: 30000, montoCobrado: 0, estado: 'PENDIENTE' } as any) as any) as any;
  await A.ds.getRepository(RedVenta).update({ uuid: w1, rol: 'VENDEDORA' }, { cpcId: cpcA.id, clienteId: A.clienteId });
  const cajaAntes = Number((await A.ds.query('SELECT (SELECT COUNT(*) FROM cajas_mayor_movimientos) + (SELECT COUNT(*) FROM movimientos_bancarios) AS n'))[0].n);
  const lineas = await planificar(B.ds.manager, 99, '2027-01', 60000);
  const lPar = lineas.find((l) => l.parId === B.par.id); const lF = lineas.find((l) => l.parId === par2.id);
  ok(lineas.length === 2 && lF?.monto === 20000 && lPar?.monto === 40000 && lF.descripcion === 'COMPRAS EN FARMACIA - 2027-01', 'tope 60.000: 20.000 Farmacia (más vieja) + 40.000 par', lineas);
  await tx(B, (m) => sincronizar(m, 501, 99, '2027-01', lineas.filter((l) => l.parId === B.par.id)));
  const desc = await B.ds.getRepository(RedVentaDescuento).find({ where: { rol: 'EMPLEADORA', liquidacionId: 501, vigente: true } });
  ok(desc.length === 2 && desc.find((d) => d.ventaUuid === w1)?.montoDescontado === 30000 && desc.find((d) => d.ventaUuid === w3)?.montoDescontado === 10000
    && desc.find((d) => d.ventaUuid === w3)?.remanente === 30000, 'reparto por venta: w1 entera, w3 parcial con remanente', desc);
  await B.ds.query(`DELETE FROM red_envios WHERE empresa_par_id = ${par2.id}`);
  await entregar();
  ok((await A.ds.getRepository(RedVentaDescuento).count({ where: { rol: 'VENDEDORA' } })) === 0, 'el borrador todavía no avisa a la vendedora');
  await tx(B, (m) => avisarAprobacion(m, 501)); // la liquidación se aprueba
  await entregar();
  const dV = await A.ds.getRepository(RedVentaDescuento).find({ where: { rol: 'VENDEDORA', vigente: true } });
  ok(dV.length === 2, 'al aprobar, la vendedora registra los DESCUENTO_APLICADO', { dV, e: await errores(B) });
  let cu = await A.ds.getRepository(CuentaPorCobrarCuota).findOneOrFail({ where: { id: cuotaA.id } });
  ok(Number(cu.montoCobrado) === 30000 && Number((await A.ds.query('SELECT (SELECT COUNT(*) FROM cajas_mayor_movimientos) + (SELECT COUNT(*) FROM movimientos_bancarios) AS n'))[0].n) === cajaAntes,
    'DESCUENTO_APLICADO cobra la cuota de la CPC (crédito repuesto) sin mover caja', cu);
  await tx(B, (m) => sincronizar(m, 501, 99, '2027-01', lineas.filter((l) => l.parId === B.par.id)));
  await tx(B, (m) => avisarAprobacion(m, 501));
  await entregar();
  ok((await A.ds.getRepository(RedVentaDescuento).count({ where: { rol: 'VENDEDORA', vigente: true } })) === 2
    && (await A.ds.getRepository(RedVentaDescuento).count({ where: { rol: 'VENDEDORA', vigente: false } })) === 2, 'rearmar: revierte los anteriores y aplica nuevos');
  await tx(B, (m) => revertir(m, 501, 'LIQUIDACION_ANULADA'));
  await entregar();
  ok((await A.ds.getRepository(RedVentaDescuento).count({ where: { rol: 'VENDEDORA', vigente: true } })) === 0, 'anular: DESCUENTO_REVERTIDO en la vendedora');
  cu = await A.ds.getRepository(CuentaPorCobrarCuota).findOneOrFail({ where: { id: cuotaA.id } });
  ok(Number(cu.montoCobrado) === 0 && Number((await A.ds.query('SELECT (SELECT COUNT(*) FROM cajas_mayor_movimientos) + (SELECT COUNT(*) FROM movimientos_bancarios) AS n'))[0].n) === cajaAntes,
    'DESCUENTO_REVERTIDO reabre la cuota, sin caja', cu);
  ok((await B.ds.getRepository(RedVenta).findOneOrFail({ where: { uuid: w1, rol: 'EMPLEADORA' } })).montoDescontado === 0, 'montoDescontado vuelve a 0');
  void w2;

  // Las ventas 2027-01 de [6] no entran en los cierres que siguen (w2 es de otro par en B).
  await A.ds.getRepository(RedVenta).update({ rol: 'VENDEDORA', periodo: '2027-01' }, { estado: 'ANULADA' });
  const LEJOS = 4102444800000;

  console.log('\n[7] Corrección en un cierre ENVIADO → tras entregar, se reemite version+1');
  const x1 = await venta('2027-02', '2027-02-03T10:00:00-03:00', 50000, 'VIGENTE', 77);
  r = await tx(A, (m) => cerrarPeriodo(m, A.par.id, '2027-02'));
  ok(r.estado === 'EMITIDO' && r.cierre!.version === 1 && r.cierre!.total === 50000, 'cierre 2027-02 v1 por 50.000', r);
  // El CIERRE v1 queda retenido en la bandeja; se corrige la venta mientras está ENVIADO.
  await A.ds.query(`UPDATE red_envios SET proximo_intento = ${LEJOS} WHERE estado = 'PENDIENTE' AND tipo = 'CIERRE_PERIODO'`);
  await tx(A, (m) => corregirVentaRed(m, x1, 40000, 'error de tipeo'));
  ok((await cierreA('2027-02'))!.version === 1, 'con VENTA_CORREGIDA sin entregar no se reemite todavía');
  await A.ds.query(`UPDATE red_envios SET proximo_intento = 0 WHERE estado = 'PENDIENTE' AND tipo <> 'CIERRE_PERIODO'`);
  await procesarBandeja(A.ds, tA);
  ok((await B.ds.getRepository(RedVenta).findOneOrFail({ where: { uuid: x1, rol: 'EMPLEADORA' } })).monto === 40000, 'la empleadora recibió la corrección', await errores(A));
  await tx(A, (m) => cerrarPeriodo(m, A.par.id, '2027-02'));
  const c2 = await cierreA('2027-02');
  ok(c2!.version === 2 && Number(c2!.total) === 40000, 'reemitido v2 por 40.000', c2);
  await entregar();
  const c2b = await cierreA('2027-02');
  ok(c2b!.estado === 'CONFIRMADO' && c2b!.version === 2 && (await cierreB('2027-02'))?.estado === 'CONFIRMADO', 'v2 CONFIRMADO en las dos', { c2b, b: await cierreB('2027-02'), eA: await errores(A), eB: await errores(B) });

  console.log('\n[8] Anulación en un cierre CONFIRMADO → ajuste negativo en el cierre siguiente');
  await tx(A, (m) => anularVentaRed(m, x1, 'venta cancelada'));
  const ajA = await A.ds.getRepository(RedCierreAjuste).find({ where: { rol: 'VENDEDORA', ventaUuid: x1 } });
  ok(ajA.length === 1 && Number(ajA[0].monto) === -40000 && ajA[0].cierreUuid == null, 'ajuste VENDEDORA -40.000 pendiente', ajA);
  await entregar();
  r = await tx(A, (m) => cerrarPeriodo(m, A.par.id, '2027-04'));
  const ajA2 = await A.ds.getRepository(RedCierreAjuste).findOneOrFail({ where: { id: ajA[0].id } });
  ok(r.estado === 'EMITIDO' && r.cierre!.total === -40000 && ajA2.cierreUuid === r.cierre!.uuid, 'el cierre 2027-04 lleva el ajuste (total -40.000)', { r, ajA2 });
  await entregar();

  console.log('\n[9] Anulación de una venta ya descontada → reintegro una sola vez');
  const y1 = await venta('2027-05', '2027-05-03T10:00:00-03:00', 30000, 'VIGENTE', 88);
  const lin88 = await planificar(B.ds.manager, 88, '2027-05', 1000000);
  await tx(B, (m) => sincronizar(m, 701, 88, '2027-05', lin88));
  await tx(B, (m) => avisarAprobacion(m, 701));
  await entregar();
  ok((await B.ds.getRepository(RedVenta).findOneOrFail({ where: { uuid: y1, rol: 'EMPLEADORA' } })).montoDescontado === 30000, 'descontada 30.000 en la liquidación 701');
  await tx(A, (m) => anularVentaRed(m, y1, 'devolución'));
  await entregar();
  let re = await reintegros(B.ds.manager, 88);
  ok(re.length === 1 && re[0].monto === 30000 && re[0].descripcion.startsWith('REINTEGRO COMPRAS EN'), 'reintegro 30.000 pendiente', { re, e: await errores(A) });
  ok((await reintegros(B.ds.manager, 88)).length === 1, 'consultar dos veces no lo duplica');
  await tx(B, (m) => sincronizar(m, 702, 88, '2027-06', [], true));
  ok((await reintegros(B.ds.manager, 88)).length === 0, 'tomado por la liquidación 702: no sale en otra');
  ok((await reintegros(B.ds.manager, 88, 702))[0]?.monto === 30000, 'la 702 lo sigue viendo al rearmar');
  await tx(B, (m) => sincronizar(m, 702, 88, '2027-06', [], true));
  ok((await reintegros(B.ds.manager, 88)).length === 0 && (await reintegros(B.ds.manager, 88, 703)).length === 0, 'rearmar la 702 no lo repite');
  ok((await B.ds.getRepository(RedCierreAjuste).count({ where: { rol: 'EMPLEADORA', ventaUuid: y1 } })) === 1, 'un solo ajuste EMPLEADORA');
  await tx(B, (m) => revertir(m, 702, 'LIQUIDACION_ANULADA'));
  re = await reintegros(B.ds.manager, 88);
  ok(re.length === 1 && re[0].monto === 30000, 'anular la 702 lo libera para la próxima', re);

  console.log('\n[10] Borradores automáticos');
  ok((await borradoresAutomaticos(B.ds, '2027-02')) === 0, 'flag apagado: no genera');
  const cfgR = B.ds.getRepository(ConfiguracionRrhh);
  await cfgR.save(cfgR.create({ clave: 'rrhh.liquidacion.auto.enabled', valor: 'true', activo: true } as any));
  ok((await borradoresAutomaticos(B.ds, '2027-02')) === 0, 'encendido pero falta el cierre CONFIRMADO de FARMACIA: no genera');

  console.log('\n[11] Apagado seguro: red apagada en la empleadora con un envío pendiente');
  const z1 = await venta('2027-07', '2027-07-03T10:00:00-03:00', 15000, 'VIGENTE', 77);
  await tx(A, (m) => corregirVentaRed(m, z1, 12000, 'ajuste de precio'));
  await B.ds.getRepository(Empresa).update({}, { redConveniosHabilitada: false } as any);
  await entregar();
  const pend = await A.ds.query(`SELECT COUNT(*) AS n FROM red_envios WHERE estado <> 'ENVIADO' AND tipo = 'VENTA_CORREGIDA'`);
  const estB = async () => (await B.ds.getRepository(RedVenta).find({ where: { rol: 'EMPLEADORA' }, order: { id: 'ASC' } })).map((v) => `${v.uuid}:${v.estado}:${v.monto}`).join('|');
  const antes = await estB();
  ok(Number(pend[0].n) === 1 && (await B.ds.getRepository(RedVenta).findOneOrFail({ where: { uuid: z1, rol: 'EMPLEADORA' } })).monto === 15000, 'apagada: el envío queda pendiente y nada cambia', pend);
  await B.ds.getRepository(Empresa).update({}, { redConveniosHabilitada: true } as any);
  await entregar(); await entregar();
  const zB = await B.ds.getRepository(RedVenta).findOneOrFail({ where: { uuid: z1, rol: 'EMPLEADORA' } });
  const env = await A.ds.query(`SELECT estado FROM red_envios WHERE tipo = 'VENTA_CORREGIDA' AND payload LIKE '%${z1}%'`);
  ok(zB.monto === 12000 && zB.estado === 'VIGENTE' && env.length === 1 && env[0].estado === 'ENVIADO', 'encendida: se entrega una sola vez', { zB, env });
  const despues = await estB();
  ok(antes.replace(`${z1}:VIGENTE:15000`, `${z1}:VIGENTE:12000`) === despues, 'ningún otro estado cambió');

  console.log('\n[12] Borradores automáticos con cierres CONFIRMADOS');
  {
    const EB = (f: string) => require(`../src/app/database/entities/${f}`);
    const { Funcionario } = EB('rrhh/funcionario.entity');
    const { Cargo } = EB('rrhh/cargo.entity');
    const { LiquidacionSueldo } = EB('rrhh/liquidacion-sueldo.entity');
    const { LiquidacionItem } = EB('rrhh/liquidacion-item.entity');
    const sv = (cls: any, d: any): Promise<any> => B.ds.getRepository(cls).save(B.ds.getRepository(cls).create(d));
    await seedLiquidacionConceptos(B.ds);
    const pyg = (await B.ds.query('SELECT id FROM monedas ORDER BY id LIMIT 1'))[0].id;
    const cargo = await sv(Cargo, { nombre: 'COCINA', activo: true });
    const per = await sv(Persona, { nombre: 'FUNC', apellido: 'RED', activo: true });
    const fn = await sv(Funcionario, { persona: per, cargo, fechaIngreso: '2026-01-01', salarioBase: 3000000, monedaSalario: { id: pyg }, activo: true, ipsActivo: false, esJornalero: false });
    await B.ds.getRepository(RedEmpresaPar).update({ id: par2.id }, { activo: false });
    await B.ds.getRepository(RedVenta).save({ uuid: randomUUID(), version: 1, versionEmpleadora: 0, rucVendedora: RUC_A, rucEmpleadora: RUC_B, idRemotoFuncionario: String(fn.id),
      tipoDoc: 'CI', documentoCanonico: '456', nombre: 'FUNC', ventaIdOrigen: '999001', numeroComprobante: null, sucursalId: null, fecha: '2027-02-10T10:00:00-03:00',
      periodo: '2027-02', fueraTermino: false, monedaIso: 'PYG', monto: 45000, montoOriginal: 45000, huella: '0'.repeat(64), montoDescontado: 0,
      rol: 'EMPLEADORA', empresaParId: B.par.id, estado: 'VIGENTE', funcionarioId: fn.id } as any);
    ok((await cierreB('2027-02'))?.estado === 'CONFIRMADO', 'cierre EMPLEADORA 2027-02 CONFIRMADO');
    const n1 = await borradoresAutomaticos(B.ds, '2027-02');
    const liqs = await B.ds.getRepository(LiquidacionSueldo).find({ where: { funcionario: { id: fn.id }, periodo: '2027-02' } as any });
    const items = liqs.length ? await B.ds.getRepository(LiquidacionItem).find({ where: { liquidacion: { id: liqs[0].id } } as any, relations: ['concepto'] }) : [];
    const it = items.find((i: any) => i.concepto?.codigo === 'CONVENIO_RED');
    ok(n1 === 1 && liqs.length === 1 && liqs[0].estado === 'BORRADOR' && Number(it?.monto) === 45000, 'genera un borrador con el renglón CONVENIO_RED', { n1, liqs: liqs.length, items: items.map((i: any) => [i.concepto?.codigo, i.monto]) });
    const n2 = await borradoresAutomaticos(B.ds, '2027-02');
    ok(n2 === 0 && (await B.ds.getRepository(LiquidacionSueldo).count({ where: { funcionario: { id: fn.id } } as any })) === 1, 'correrlo dos veces no duplica', n2);
  }

  await A.f.close(); await B.f.close();
  await dsA.destroy(); await dsB.destroy();
  console.log(`\n[red-cierre] ${passed} ok, ${failed} fallas`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
