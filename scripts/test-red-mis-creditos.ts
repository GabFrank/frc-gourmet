/**
 * PWA «Mis créditos» (#425): servicio misCreditosRed y canal 'red-mis-creditos' (identidad de sesión).
 * Ver docs/planes/PLAN-pwa-creditos-red.md.
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import { DataSource } from 'typeorm';
import { invokeHandlerWithContext } from '../electron/utils/handler-registry';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerRedVentaHandlers } from '../electron/handlers/red-venta.handler';
import { misCreditosRed, TOPE_COMPRAS } from '../electron/services/red/red-mis-creditos';
import { RedEmpresaPar } from '../src/app/database/entities/red/red-convenios.entity';
import { RedLimite, RedVenta } from '../src/app/database/entities/red/red-venta.entity';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}
async function rechaza(p: Promise<any>, codigo: string, name: string) {
  try { await p; ok(false, name, 'no lanzó'); } catch (e: any) { ok(e?.code === codigo, name, { code: e?.code, msg: e?.message }); }
}
const call = (canal: string, ...args: any[]) => invokeHandlerWithContext(canal, undefined, ...args);

async function main() {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, 'test-red-mis-creditos.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const ds = new DataSource({ ...(getDataSourceOptions(tmpDir) as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  await ds.runMigrations({ transaction: 'each' });

  const E = (p: string) => require(`../src/app/database/entities/${p}`);
  const { Usuario } = E('personas/usuario.entity');
  const { Permission } = E('personas/permission.entity');
  const { Role } = E('personas/role.entity');
  const { RolePermission } = E('personas/role-permission.entity');
  const { UsuarioRole } = E('personas/usuario-role.entity');
  const { Persona } = E('personas/persona.entity');
  const { Cargo } = E('rrhh/cargo.entity');
  const { Funcionario } = E('rrhh/funcionario.entity');
  const { Moneda } = E('financiero/moneda.entity');
  const save = <T>(cls: any, data: any): Promise<T> => ds.getRepository(cls).save(ds.getRepository(cls).create(data));
  const permisos = async (u: any, rol: string, codigos: string[]) => {
    const role: any = await save(Role, { descripcion: rol, activo: true });
    await save(UsuarioRole, { usuario: u, role });
    for (const codigo of codigos) {
      let perm: any = await ds.getRepository(Permission).findOne({ where: { codigo } });
      if (!perm) perm = await save(Permission, { codigo, descripcion: codigo, activo: true });
      await save(RolePermission, { role, permission: perm });
    }
  };

  const colab: any = await save(Usuario, { nickname: 'COLAB', password: 'x', activo: true });
  await permisos(colab, 'COLAB_TEST', ['RRHH_DR_MIS_DATOS']);
  const sinPermiso: any = await save(Usuario, { nickname: 'OTRO', password: 'x', activo: true });
  const sinFunc: any = await save(Usuario, { nickname: 'SINFUNC', password: 'x', activo: true });
  await permisos(sinFunc, 'COLAB_TEST2', ['RRHH_DR_MIS_DATOS']);

  const pyg: any = await save(Moneda, { denominacion: 'GUARANI', simbolo: 'Gs', principal: true, activo: true });
  const cargo: any = await save(Cargo, { nombre: 'MOZO', activo: true });
  const mkFunc = async (nombre: string, usuario?: any) => save<any>(Funcionario, {
    persona: await save(Persona, { nombre, apellido: 'TEST', activo: true }), cargo, fechaIngreso: '2024-01-01',
    salarioBase: 0, monedaSalario: pyg, activo: true, ipsActivo: false, esJornalero: false, usuario,
  });
  const fA: any = await mkFunc('ANA', colab);
  const fB: any = await mkFunc('BETO');

  const bodega = await ds.getRepository(RedEmpresaPar).save({ nombre: 'BODEGA', ruc: '80000002-2', urlApi: 'https://b.test', activo: true });
  const farmacia = await ds.getRepository(RedEmpresaPar).save({ nombre: 'FARMACIA', ruc: '80000003-3', urlApi: 'https://f.test', activo: true });
  const inactiva = await ds.getRepository(RedEmpresaPar).save({ nombre: 'INACTIVA', ruc: '80000004-4', urlApi: 'https://i.test', activo: false });

  let n = 0;
  const venta = (parId: number, funcionarioId: number | null, monto: number, estado: string, extra: any = {}) => ds.getRepository(RedVenta).save({
    uuid: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, rol: 'EMPLEADORA', empresaParId: parId, version: 1,
    rucVendedora: 'x', rucEmpleadora: 'y', idRemotoFuncionario: String(funcionarioId ?? 0), ventaIdOrigen: `V${n}`,
    numeroComprobante: String(1000 + n), fecha: `2026-12-${String(1 + (n % 28)).padStart(2, '0')}T12:00:00-03:00`, periodo: '2026-12',
    monto, montoOriginal: monto, estado, funcionarioId, montoDescontado: 0, ...extra,
  } as any);
  const limite = (parId: number, fid: number, lim: number, rol = 'EMPLEADORA') =>
    ds.getRepository(RedLimite).save({ empresaParId: parId, idRemotoFuncionario: String(fid), rol, limite: lim, vigenteDesde: '2026-12-01' } as any);

  console.log('[1] Sin nada');
  ok((await misCreditosRed(ds, fA.id)).length === 0, 'funcionario sin límite ni compras → []');
  ok((await misCreditosRed(ds, 0)).length === 0, 'id inválido → []');

  console.log('[2] Límite y estados');
  await limite(bodega.id, fA.id, 300000);
  await limite(bodega.id, fA.id, 999999, 'VENDEDORA'); // otro rol: no cuenta
  await limite(inactiva.id, fA.id, 500000);
  let r = await misCreditosRed(ds, fA.id);
  ok(r.length === 1 && r[0].empresa === 'BODEGA' && r[0].limite === 300000 && r[0].usado === 0 && r[0].disponible === 300000,
    'límite sin compras: disponible = límite; par inactivo excluido; rol VENDEDORA ignorado', r);

  await venta(bodega.id, fA.id, 50000, 'VIGENTE');
  await venta(bodega.id, fA.id, 20000, 'EN_RECLAMO');
  await venta(bodega.id, fA.id, 30000, 'PENDIENTE_VINCULO');
  await venta(bodega.id, fA.id, 70000, 'ANULADA');
  await venta(bodega.id, fA.id, 80000, 'NO_DESCONTAR');
  await venta(bodega.id, fA.id, 40000, 'VIGENTE', { montoDescontado: 15000 }); // parcial → 25.000
  await venta(bodega.id, fA.id, 10000, 'VIGENTE', { montoDescontado: 12000 }); // descontado > monto → 0, no se lista
  await venta(bodega.id, fA.id, 60000, 'VIGENTE', { rol: 'VENDEDORA', uuid: 'ffffffff-0000-4000-8000-000000000001' }); // otro rol
  await venta(bodega.id, fB.id, 90000, 'VIGENTE'); // otro funcionario
  await venta(inactiva.id, fA.id, 90000, 'VIGENTE'); // par inactivo
  r = await misCreditosRed(ds, fA.id);
  const b = r.find((c) => c.empresaParId === bodega.id)!;
  ok(r.length === 1 && b.usado === 125000, 'usado = VIGENTE + EN_RECLAMO + PENDIENTE_VINCULO + parcial (sin ANULADA, NO_DESCONTAR, otro rol/funcionario/par)', b);
  ok(b.disponible === 175000, 'disponible = límite − usado', b.disponible);
  ok(b.cantidadCompras === 4 && b.compras.length === 4, 'lista solo las abiertas con pendiente > 0', b.compras);
  ok(b.compras.some((c) => c.monto === 40000 && c.pendiente === 25000), 'descuento parcial: pendiente = monto − descontado');
  ok(b.compras.every((c, i, a) => i === 0 || a[i - 1].fecha >= c.fecha), 'más recientes primero');

  console.log('[3] Usado > límite y compras sin fila de límite');
  await venta(farmacia.id, fA.id, 120000, 'VIGENTE');
  r = await misCreditosRed(ds, fA.id);
  const f = r.find((c) => c.empresaParId === farmacia.id)!;
  ok(!!f && f.limite === 0 && f.usado === 120000 && f.disponible === 0, 'compras sin límite: límite 0, disponible 0', f);
  ok(r.map((c) => c.empresa).join(',') === 'BODEGA,FARMACIA', 'ordenado por empresa');
  await limite(farmacia.id, fA.id, 100000);
  const f1 = (await misCreditosRed(ds, fA.id)).find((c) => c.empresaParId === farmacia.id)!;
  ok(f1.limite === 100000 && f1.usado === 120000 && f1.disponible === 0, 'usado > límite: disponible 0 (nunca negativo)', f1);

  console.log('[4] Más compras que el tope de la lista');
  for (let i = 0; i < TOPE_COMPRAS + 5; i++) await venta(farmacia.id, fA.id, 1000, 'VIGENTE');
  r = await misCreditosRed(ds, fA.id);
  const f2 = r.find((c) => c.empresaParId === farmacia.id)!;
  ok(f2.compras.length === TOPE_COMPRAS && f2.cantidadCompras === TOPE_COMPRAS + 6, 'la lista se corta en el tope', { l: f2.compras.length, n: f2.cantidadCompras });
  ok(f2.usado === 120000 + (TOPE_COMPRAS + 5) * 1000, 'el usado suma TODAS las abiertas, no solo la lista', f2.usado);

  console.log('[5] Canal red-mis-creditos');
  let actual: any = colab;
  registerRedVentaHandlers(ds, () => actual);
  const porCanal: any[] = await call('red-mis-creditos');
  ok(porCanal.length === 2 && porCanal[0].usado === 125000, 'devuelve los créditos del funcionario de la sesión', porCanal.map((c) => c.usado));
  ok(!(await call('red-mis-creditos', fB.id)).some((c: any) => c.usado === 90000), 'ignora un id mandado por el cliente');
  actual = sinPermiso;
  await rechaza(call('red-mis-creditos'), 'FORBIDDEN', 'sin RRHH_DR_MIS_DATOS → FORBIDDEN');
  actual = sinFunc;
  await rechaza(call('red-mis-creditos'), 'SIN_FUNCIONARIO', 'usuario sin funcionario → SIN_FUNCIONARIO');
  actual = null;
  await rechaza(call('red-mis-creditos'), 'UNAUTHORIZED', 'sin sesión → rechazado');

  await ds.destroy();
  console.log(`\n[red-mis-creditos] ${passed} ok, ${failed} fallas`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
