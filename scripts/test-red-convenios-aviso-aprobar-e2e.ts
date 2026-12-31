/**
 * Red de convenios, G4 v2 (#381): DESCUENTO_APLICADO sale al APROBAR la liquidación, no al generar el borrador
 * (como Comercial #790). Corre los handlers reales de liquidación en la empleadora (B) y aplica lo encolado en una
 * vendedora (A) con los receptores reales `recibirDescuentoAplicado` / `recibirDescuentoRevertido`.
 * Cubre: borrador sin aviso, rearmar en silencio, aprobar avisa, volver a borrador revierte y deja copia sin avisar,
 * re-aprobar avisa con uuid nuevo, pagar no repite, anular revierte solo lo avisado, pago consolidado de una
 * aprobada sin aviso, NO_DESCONTAR avisa en el momento y el automático se frena con la aprobación automática.
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';

import { invokeHandlerWithContext } from '../electron/utils/handler-registry';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerLiquidacionSueldoHandlers, seedLiquidacionConceptos } from '../electron/handlers/liquidacion-sueldo.handler';
import { getAdapter } from '../electron/handlers/pago-consolidado-adapters';
import { PagoConcepto } from '../src/app/database/entities/financiero/pago-consolidado-enums';
import {
  avisarAprobacion, noDescontarReponer, recibirDescuentoAplicado, recibirDescuentoRevertido,
} from '../electron/services/red/red-venta-descuentos';
import { borradoresAutomaticos } from '../electron/services/red/red-convenios.worker';
import { RedEmpresaPar, RedEnvio } from '../src/app/database/entities/red/red-convenios.entity';
import { RedVenta, RedVentaDescuento } from '../src/app/database/entities/red/red-venta.entity';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}

const RUC_A = '80000001-1';
const RUC_B = '80000002-2';

async function base(nombre: string): Promise<DataSource> {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, `test-red-aviso-aprobar-${nombre}.db`);
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const ds = new DataSource({ ...(getDataSourceOptions(tmpDir) as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  await ds.runMigrations({ transaction: 'each' });
  return ds;
}

async function main() {
  const B = await base('b'); // empleadora
  const A = await base('a'); // vendedora

  const E = (p: string) => require(`../src/app/database/entities/${p}`);
  const { Usuario } = E('personas/usuario.entity');
  const { Permission } = E('personas/permission.entity');
  const { Role } = E('personas/role.entity');
  const { RolePermission } = E('personas/role-permission.entity');
  const { UsuarioRole } = E('personas/usuario-role.entity');
  const { Persona } = E('personas/persona.entity');
  const { Cargo } = E('rrhh/cargo.entity');
  const { Funcionario } = E('rrhh/funcionario.entity');
  const { LiquidacionSueldo } = E('rrhh/liquidacion-sueldo.entity');
  const { ConfiguracionRrhh } = E('rrhh/configuracion-rrhh.entity');
  const { Moneda } = E('financiero/moneda.entity');
  const { CajaMayor } = E('financiero/caja-mayor.entity');
  const { FormasPago } = E('compras/forma-pago.entity');

  const save = <T = any>(ds: DataSource, cls: any, data: any): Promise<T> => ds.getRepository(cls).save(ds.getRepository(cls).create(data)) as any;
  const call = (ch: string, ...args: any[]) => invokeHandlerWithContext(ch, undefined, ...args);

  const admin: any = await save(B, Usuario, { nickname: 'admin', password: 'x', activo: true });
  const role: any = await save(B, Role, { descripcion: 'ADMIN', activo: true });
  await save(B, UsuarioRole, { usuario: admin, role });
  for (const codigo of ['RRHH_LIQUIDACION_GENERAR', 'RRHH_LIQUIDACION_APROBAR', 'RRHH_LIQUIDACION_PAGAR']) {
    const perm: any = await save(B, Permission, { codigo, descripcion: codigo, activo: true });
    await save(B, RolePermission, { role, permission: perm });
  }
  await seedLiquidacionConceptos(B);
  registerLiquidacionSueldoHandlers(B, () => admin);

  const pyg: any = await save(B, Moneda, { denominacion: 'GUARANI', simbolo: 'Gs', principal: true, activo: true });
  const cargo: any = await save(B, Cargo, { nombre: 'COCINA', activo: true });
  const caja: any = await save(B, CajaMayor, { nombre: 'CAJA CENTRAL', estado: 'ABIERTA', fechaApertura: new Date(), activo: true });
  const formaPago: any = await save(B, FormasPago, { nombre: 'EFECTIVO', movimentaCaja: true, activo: true });
  const pagoCaja = { fuente: 'CAJA_MAYOR', cajaMayorId: caja.id, monedaId: pyg.id, formaPagoId: formaPago.id };

  const parB = await B.getRepository(RedEmpresaPar).save({ nombre: 'VENDEDORA A', ruc: RUC_A, urlApi: 'https://a.test', activo: true });
  const parA = await A.getRepository(RedEmpresaPar).save({ nombre: 'EMPLEADORA B', ruc: RUC_B, urlApi: 'https://b.test', activo: true });

  const nuevoFunc = async (nombre: string) => {
    const persona: any = await save(B, Persona, { nombre, apellido: 'RED', activo: true });
    return save(B, Funcionario, { persona, cargo, fechaIngreso: '2026-01-01', salarioBase: 3000000, monedaSalario: pyg, activo: true, ipsActivo: false, esJornalero: false });
  };
  /** La misma venta en las dos: VENDEDORA en A, EMPLEADORA en B. */
  const venta = async (funcionarioId: number, periodo: string, monto: number) => {
    const uuid = randomUUID();
    const b: any = { uuid, version: 1, versionEmpleadora: 0, rucVendedora: RUC_A, rucEmpleadora: RUC_B, idRemotoFuncionario: String(funcionarioId),
      tipoDoc: 'CI', documentoCanonico: String(funcionarioId), nombre: 'X', ventaIdOrigen: String(Math.floor(Math.random() * 1e6)), numeroComprobante: null,
      sucursalId: null, fecha: `${periodo}-05T10:00:00-03:00`, periodo, fueraTermino: false, monedaIso: 'PYG', monto, montoOriginal: monto, huella: '0'.repeat(64), montoDescontado: 0 };
    await A.getRepository(RedVenta).save({ ...b, rol: 'VENDEDORA', empresaParId: parA.id, estado: 'VIGENTE' });
    await B.getRepository(RedVenta).save({ ...b, rol: 'EMPLEADORA', empresaParId: parB.id, estado: 'VIGENTE', funcionarioId });
    return uuid;
  };

  // Bandeja de B: lo encolado, y "entrega" a A con los receptores reales (en orden, una sola vez cada uno).
  const envios = async (tipo: string) => (await B.getRepository(RedEnvio).find({ where: { tipo }, order: { id: 'ASC' } })).map((e) => JSON.parse(e.payload));
  let entregados = 0;
  const entregar = async () => {
    const l = await B.getRepository(RedEnvio).find({ order: { id: 'ASC' } });
    for (const e of l.slice(entregados)) {
      const p = JSON.parse(e.payload);
      await A.transaction(async (m) => {
        if (e.tipo === 'DESCUENTO_APLICADO') await recibirDescuentoAplicado(m, parA, p);
        if (e.tipo === 'DESCUENTO_REVERTIDO') await recibirDescuentoRevertido(m, parA, p);
      });
    }
    entregados = l.length;
  };
  const descB = (liqId: number) => B.getRepository(RedVentaDescuento).find({ where: { rol: 'EMPLEADORA', liquidacionId: liqId }, order: { id: 'ASC' } });
  const vigentesA = (ventaUuid: string) => A.getRepository(RedVentaDescuento).count({ where: { rol: 'VENDEDORA', ventaUuid, vigente: true } });
  const montoB = async (uuid: string) => (await B.getRepository(RedVenta).findOneOrFail({ where: { uuid, rol: 'EMPLEADORA' } })).montoDescontado;
  const montoA = async (uuid: string) => (await A.getRepository(RedVenta).findOneOrFail({ where: { uuid, rol: 'VENDEDORA' } })).montoDescontado;

  console.log('\n[1] Generar el borrador no avisa a la vendedora');
  const f1: any = await nuevoFunc('UNO');
  const v1 = await venta(f1.id, '2027-01', 45000);
  const liq = await call('generar-liquidacion-borrador', { funcionarioId: f1.id, periodo: '2027-01', monedaPagoId: pyg.id });
  let d = await descB(liq.id);
  ok(d.length === 1 && d[0].vigente && !d[0].avisado && d[0].montoDescontado === 45000, 'descuento vigente sin avisar', d);
  ok((await envios('DESCUENTO_APLICADO')).length === 0, 'no encola DESCUENTO_APLICADO');
  ok(await montoB(v1) === 45000, 'la empleadora ya lo cuenta como descontado');
  await call('generar-liquidacion-borrador', { funcionarioId: f1.id, periodo: '2027-01', monedaPagoId: pyg.id });
  d = await descB(liq.id);
  ok(d.filter((x) => x.vigente).length === 1 && (await envios('DESCUENTO_APLICADO')).length === 0 && (await envios('DESCUENTO_REVERTIDO')).length === 0,
    'regenerar el borrador rearma en silencio (sin APLICADO ni REVERTIDO)', d);
  ok(await montoB(v1) === 45000, 'regenerar no duplica montoDescontado');

  console.log('\n[2] Aprobar encola DESCUENTO_APLICADO');
  await call('aprobar-liquidacion-sueldo', liq.id);
  const vig1 = (await descB(liq.id)).filter((x) => x.vigente);
  let ap = await envios('DESCUENTO_APLICADO');
  ok(ap.length === 1 && vig1.length === 1 && ap[0].descuentoUuid === vig1[0].descuentoUuid && vig1[0].avisado, 'un APLICADO con el uuid del descuento, marcado avisado', { ap, vig1 });
  ok(ap[0].ventaUuid === v1 && ap[0].montoDescontado === '45000' && ap[0].remanente === '0' && ap[0].descontadoAlFuncionario === true
    && ap[0].liquidacionRef === `LIQUIDACION:${liq.id}` && ap[0].periodo === '2027-01', 'payload igual al de antes', ap[0]);
  ok((await avisarAprobacion(B.manager, liq.id)) === 0 && (await envios('DESCUENTO_APLICADO')).length === 1, 'avisarAprobacion es idempotente');
  await entregar();
  ok(await vigentesA(v1) === 1 && await montoA(v1) === 45000, 'la vendedora repone el crédito');

  console.log('\n[3] Volver a BORRADOR encola DESCUENTO_REVERTIDO y deja una copia sin avisar');
  await call('volver-borrador-liquidacion-sueldo', liq.id);
  d = await descB(liq.id);
  const viejo = d.find((x) => x.descuentoUuid === vig1[0].descuentoUuid)!;
  const copia = d.filter((x) => x.vigente);
  const rv = await envios('DESCUENTO_REVERTIDO');
  ok(rv.length === 1 && rv[0].descuentoUuid === viejo.descuentoUuid && rv[0].motivo === 'VUELTA_A_BORRADOR', 'REVERTIDO del avisado con motivo VUELTA_A_BORRADOR', rv);
  ok(!viejo.vigente && viejo.motivoReversion === 'VUELTA_A_BORRADOR', 'el avisado queda no vigente', viejo);
  ok(copia.length === 1 && !copia[0].avisado && copia[0].descuentoUuid !== viejo.descuentoUuid && copia[0].montoDescontado === viejo.montoDescontado
    && copia[0].remanente === viejo.remanente && copia[0].ventaUuid === viejo.ventaUuid && copia[0].periodo === viejo.periodo
    && copia[0].liquidacionRef === viejo.liquidacionRef && copia[0].descontadoAlFuncionario === viejo.descontadoAlFuncionario,
  'copia idéntica vigente, sin avisar, con uuid nuevo', copia);
  ok(await montoB(v1) === 45000, 'montoDescontado de la empleadora sin cambio (el borrador sigue descontando)');
  await entregar();
  ok(await vigentesA(v1) === 0 && await montoA(v1) === 0, 'la vendedora deshace el descuento');

  console.log('\n[4] Re-aprobar encola APLICADO con uuid nuevo');
  await call('aprobar-liquidacion-sueldo', liq.id);
  ap = await envios('DESCUENTO_APLICADO');
  ok(ap.length === 2 && ap[1].descuentoUuid === copia[0].descuentoUuid && ap[1].descuentoUuid !== ap[0].descuentoUuid, 'segundo APLICADO con el uuid de la copia', ap);
  await entregar();
  ok(await vigentesA(v1) === 1 && await montoA(v1) === 45000, 'la vendedora no lo descarta por idempotencia');

  console.log('\n[5] Pagar no repite el aviso');
  await call('pagar-liquidacion-sueldo', liq.id, pagoCaja);
  ok((await envios('DESCUENTO_APLICADO')).length === 2, 'sin APLICADO nuevo al pagar');

  console.log('\n[6] Anular revierte solo lo avisado');
  await call('anular-liquidacion-sueldo', liq.id, 'prueba');
  const rv2 = await envios('DESCUENTO_REVERTIDO');
  ok(rv2.length === 2 && rv2[1].descuentoUuid === copia[0].descuentoUuid && rv2[1].motivo === 'LIQUIDACION_ANULADA', 'REVERTIDO de la copia avisada', rv2);
  ok(await montoB(v1) === 0 && (await descB(liq.id)).every((x) => !x.vigente), 'empleadora: nada vigente y montoDescontado 0');
  await entregar();
  ok(await vigentesA(v1) === 0 && await montoA(v1) === 0, 'la vendedora deshace el descuento');

  const f2: any = await nuevoFunc('DOS');
  const v2 = await venta(f2.id, '2027-01', 30000);
  const liq2 = await call('generar-liquidacion-borrador', { funcionarioId: f2.id, periodo: '2027-01', monedaPagoId: pyg.id });
  const antesAp = (await envios('DESCUENTO_APLICADO')).length, antesRv = (await envios('DESCUENTO_REVERTIDO')).length;
  await call('anular-liquidacion-sueldo', liq2.id, 'nunca aprobada');
  ok((await envios('DESCUENTO_APLICADO')).length === antesAp && (await envios('DESCUENTO_REVERTIDO')).length === antesRv,
    'anular un borrador nunca aprobado: sin mensajes');
  ok(await montoB(v2) === 0 && (await descB(liq2.id)).every((x) => !x.vigente), 'igual se desactiva y montoDescontado vuelve a 0');

  console.log('\n[7] Pago consolidado de una aprobada sin aviso (aprobada antes del cambio)');
  const f3: any = await nuevoFunc('TRES');
  const v3 = await venta(f3.id, '2027-01', 20000);
  const liq3 = await call('generar-liquidacion-borrador', { funcionarioId: f3.id, periodo: '2027-01', monedaPagoId: pyg.id });
  await B.getRepository(LiquidacionSueldo).update({ id: liq3.id }, { estado: 'APROBADA' } as any);
  const qr = B.createQueryRunner();
  await qr.connect(); await qr.startTransaction();
  await getAdapter(PagoConcepto.LIQUIDACION_SUELDO).aplicar(qr, liq3.id, 0, { dataSource: B, currentUser: admin, userId: admin.id });
  await qr.commitTransaction(); await qr.release();
  const ap3 = (await envios('DESCUENTO_APLICADO')).filter((p) => p.ventaUuid === v3);
  ok(ap3.length === 1 && (await descB(liq3.id)).filter((x) => x.vigente).every((x) => x.avisado), 'el pago consolidado avisa lo pendiente', ap3);
  ok((await B.getRepository(LiquidacionSueldo).findOneOrFail({ where: { id: liq3.id } }) as any).estado === 'PAGADA', 'queda PAGADA');
  ok((await avisarAprobacion(B.manager, liq3.id)) === 0, 'no repite');

  console.log('\n[8] NO_DESCONTAR (sin liquidación) avisa en el momento');
  const f4: any = await nuevoFunc('CUATRO');
  const v4 = await venta(f4.id, '2027-01', 15000);
  await B.transaction(async (m) => noDescontarReponer(m, await m.getRepository(RedVenta).findOneOrFail({ where: { uuid: v4, rol: 'EMPLEADORA' } })));
  const d4 = await B.getRepository(RedVentaDescuento).find({ where: { rol: 'EMPLEADORA', ventaUuid: v4 } });
  const ap4 = (await envios('DESCUENTO_APLICADO')).filter((p) => p.ventaUuid === v4);
  ok(d4.length === 1 && d4[0].avisado && d4[0].liquidacionId == null && ap4.length === 1 && ap4[0].descontadoAlFuncionario === false, 'APLICADO al instante y avisado', { d4, ap4 });

  console.log('\n[9] Borradores automáticos con la aprobación automática encendida');
  await B.getRepository(RedEmpresaPar).update({ id: parB.id }, { activo: false }); // sin pares activos: no espera cierres
  const f5: any = await nuevoFunc('CINCO');
  await venta(f5.id, '2027-03', 10000);
  const cfg = B.getRepository(ConfiguracionRrhh);
  await cfg.save(cfg.create({ clave: 'rrhh.liquidacion.auto.enabled', valor: 'true', activo: true } as any));
  await cfg.save(cfg.create({ clave: 'rrhh.liquidacion.auto.aprobar.enabled', valor: 'true', activo: true } as any));
  ok((await borradoresAutomaticos(B, '2027-03')) === 0, 'con auto.aprobar encendido no corre');
  await cfg.update({ clave: 'rrhh.liquidacion.auto.aprobar.enabled' } as any, { valor: 'false' } as any);
  ok((await borradoresAutomaticos(B, '2027-03')) === 1, 'con auto.aprobar apagado genera el borrador');

  await A.destroy(); await B.destroy();
  console.log(`\n[red-aviso-aprobar] ${passed} ok, ${failed} fallas`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
