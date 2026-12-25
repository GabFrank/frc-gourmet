/**
 * Nube fase 0 (PLAN-nube-fase0.md, 3.6 y sección 8): aplicar pedidos remotos de vale
 * en el local. SQLite con todas las migraciones.
 *
 * A) pedido válido → 1 vale SOLICITADO con la marca de pedido remoto
 * B) el mismo pedido otra vez → APLICADO con el mismo vale, sin crear otro
 * C) dos intentos a la vez del mismo uuid → un solo vale
 * D) rechazos: sin permiso, usuario inactivo, funcionario inactivo, monto sobre tope,
 *    versión de esquema desconocida, payload inválido; el rechazo también es idempotente
 * E) topes diarios: por funcionario y por usuario
 * F) el handler create-vale sigue igual (SOLICITADO)
 *
 * Uso: npm run test:nube-pedidos-vale
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { invokeHandlerWithContext } from '../electron/utils/handler-registry';
import { registerValesHandlers } from '../electron/handlers/vales.handler';
import { aplicarPedidoVale, PedidoRemotoVale, VERSION_ESQUEMA_PEDIDO } from '../electron/services/nube/pedidos-remotos.service';
import { esperaTrasFallos, pasadaPedidosRemotos, validarUrlNube } from '../electron/services/nube/pedidos-remotos.worker';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra?: any): void {
  if (ok) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}

async function main() {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, 'test-nube-pedidos-vale.db');
  if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const ds = new DataSource({ ...(getDataSourceOptions(tmpDir) as any), database: dbFile, synchronize: false, migrationsRun: false });
  await ds.initialize();
  await ds.runMigrations({ transaction: 'each' });
  console.log('[nube-pedidos-vale] Migraciones OK.');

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
  const { Moneda } = E('financiero/moneda.entity');
  const save = <T>(cls: any, data: any): Promise<T> => ds.getRepository(cls).save(ds.getRepository(cls).create(data));

  const roleCon: any = await save(Role, { descripcion: 'RRHH', activo: true });
  const roleSin: any = await save(Role, { descripcion: 'SOLO_VALES', activo: true });
  const permRemoto: any = await save(Permission, { codigo: 'PEDIDO_REMOTO_VALE', descripcion: 'x', activo: true });
  const permVale: any = await save(Permission, { codigo: 'RRHH_VALE_CREAR', descripcion: 'x', activo: true });
  await save(RolePermission, { role: roleCon, permission: permRemoto });
  await save(RolePermission, { role: roleCon, permission: permVale });
  await save(RolePermission, { role: roleSin, permission: permVale });

  const gabriel: any = await save(Usuario, { nickname: 'gabriel', password: 'x', activo: true });
  await save(UsuarioRole, { usuario: gabriel, role: roleCon });
  const sinPermiso: any = await save(Usuario, { nickname: 'caja', password: 'x', activo: true });
  await save(UsuarioRole, { usuario: sinPermiso, role: roleSin });
  const inactivo: any = await save(Usuario, { nickname: 'baja', password: 'x', activo: false });
  await save(UsuarioRole, { usuario: inactivo, role: roleCon });

  const pyg: any = await save(Moneda, { denominacion: 'GUARANI', simbolo: 'Gs', principal: true, activo: true });
  const cargo: any = await save(Cargo, { nombre: 'MOZO', activo: true });
  const mkFunc = async (nombre: string, activo = true) => save<any>(Funcionario, {
    persona: await save(Persona, { nombre, apellido: 'TEST', activo: true }), cargo, fechaIngreso: '2024-01-01',
    salarioBase: 2500000, monedaSalario: pyg, activo, ipsActivo: false, esJornalero: false,
  });
  const ana = await mkFunc('ANA');
  const beto = await mkFunc('BETO');
  const baja = await mkFunc('BAJA', false);

  const pedido = (over: Partial<PedidoRemotoVale> = {}, payload: any = {}): PedidoRemotoVale => ({
    uuid: randomUUID(), versionEsquema: VERSION_ESQUEMA_PEDIDO, pedidoPorUsuarioId: gabriel.id,
    payload: { funcionarioId: ana.id, monedaId: pyg.id, monto: 200000, descripcion: 'Adelanto', ...payload }, ...over,
  });
  const contarVales = () => ds.getRepository(Vale).count();

  console.log('\n[A] Pedido válido');
  const pA = pedido();
  const rA = await aplicarPedidoVale(ds, pA);
  check('APLICADO', rA.estado === 'APLICADO', rA);
  const valeA: any = rA.estado === 'APLICADO' ? await ds.getRepository(Vale).findOne({ where: { id: rA.valeId }, relations: ['funcionario'] }) : null;
  check('vale SOLICITADO', valeA?.estado === 'SOLICITADO', valeA?.estado);
  check('vale de Ana por 200.000', valeA?.funcionario?.id === ana.id && Number(valeA?.monto) === 200000);
  check('marca de pedido remoto', /pedido remoto por gabriel/.test(valeA?.descripcion ?? ''), valeA?.descripcion);

  console.log('\n[B] Reintento del mismo pedido');
  const antes = await contarVales();
  const rB = await aplicarPedidoVale(ds, pA);
  check('devuelve APLICADO con el mismo vale', rB.estado === 'APLICADO' && rA.estado === 'APLICADO' && rB.valeId === rA.valeId && rB.yaAplicado, rB);
  check('no crea otro vale', (await contarVales()) === antes);

  console.log('\n[C] Dos intentos a la vez');
  const pC = pedido({}, { funcionarioId: beto.id, monto: 100000 });
  const antesC = await contarVales();
  const [c1, c2] = await Promise.all([aplicarPedidoVale(ds, pC), aplicarPedidoVale(ds, pC)]);
  check('los dos responden APLICADO', c1.estado === 'APLICADO' && c2.estado === 'APLICADO', [c1, c2]);
  check('un solo vale nuevo', (await contarVales()) === antesC + 1);

  console.log('\n[D] Rechazos');
  const antesD = await contarVales();
  const casos: [string, PedidoRemotoVale][] = [
    ['sin permiso PEDIDO_REMOTO_VALE', pedido({ pedidoPorUsuarioId: sinPermiso.id })],
    ['usuario inactivo', pedido({ pedidoPorUsuarioId: inactivo.id })],
    ['funcionario inactivo', pedido({}, { funcionarioId: baja.id })],
    ['monto sobre el tope por vale', pedido({}, { monto: 1_500_000 })],
    ['versión de esquema desconocida', pedido({ versionEsquema: 99 })],
    ['monto negativo', pedido({}, { monto: -5 })],
    ['funcionario no numérico', pedido({}, { funcionarioId: 'x' })],
  ];
  for (const [nombre, p] of casos) {
    const r = await aplicarPedidoVale(ds, p);
    check(`${nombre} → RECHAZADO`, r.estado === 'RECHAZADO', r);
  }
  check('ningún vale creado por los rechazos', (await contarVales()) === antesD);
  const pRech = casos[0][1];
  const rRech = await aplicarPedidoVale(ds, pRech);
  check('el rechazo repetido devuelve lo guardado', rRech.estado === 'RECHAZADO' && rRech.yaAplicado, rRech);
  const sinUuid = await aplicarPedidoVale(ds, { ...pedido(), uuid: 'no-es-uuid' });
  check('pedido sin uuid válido → RECHAZADO', sinUuid.estado === 'RECHAZADO', sinUuid);

  console.log('\n[E] Topes diarios');
  const topes = { montoMaximo: 1_000_000, maximoFuncionarioDia: 500_000, pedidosUsuarioDia: 100 };
  // Ana ya tiene 200.000 hoy.
  const e1 = await aplicarPedidoVale(ds, pedido({}, { monto: 300000 }), topes);
  check('Ana llega a 500.000 → APLICADO', e1.estado === 'APLICADO', e1);
  const e2 = await aplicarPedidoVale(ds, pedido({}, { monto: 1000 }), topes);
  check('Ana pasaría 500.000 → RECHAZADO', e2.estado === 'RECHAZADO' && /tope diario/.test((e2 as any).motivo), e2);
  const e3 = await aplicarPedidoVale(ds, pedido({}, { funcionarioId: beto.id, monto: 1000 }), { ...topes, pedidosUsuarioDia: 3 });
  check('el usuario llegó a su máximo de pedidos → RECHAZADO', e3.estado === 'RECHAZADO' && /máximo de pedidos/.test((e3 as any).motivo), e3);

  console.log('\n[F] create-vale sin cambios');
  registerValesHandlers(ds, () => gabriel);
  const vF: any = await invokeHandlerWithContext('create-vale', undefined, { funcionarioId: beto.id, monedaId: pyg.id, monto: 50000, fecha: '2026-12-24', descripcion: 'directo' });
  check('create-vale crea SOLICITADO', vF?.estado === 'SOLICITADO' && Number(vF?.monto) === 50000, vF?.estado);
  check('create-vale no queda registrado como pedido remoto', (await ds.query(`SELECT COUNT(*) AS n FROM pedido_remoto_aplicado WHERE vale_id = ?`, [vF.id]))[0].n == 0);

  console.log('\n[G] Pasada del worker con informe que falla');
  // Otro usuario: gabriel ya pasó su máximo de pedidos del día en las pruebas anteriores.
  const david: any = await save(Usuario, { nickname: 'david', password: 'x', activo: true });
  await save(UsuarioRole, { usuario: david, role: roleCon });
  const pG = pedido({ pedidoPorUsuarioId: david.id }, { funcionarioId: beto.id, monto: 10000 });
  let fallarInforme = true;
  const informados: any[] = [];
  const transporte = {
    pendientes: async () => [pG],
    informar: async (uuid: string, r: any) => {
      if (fallarInforme) { fallarInforme = false; throw new Error('corte de red'); }
      informados.push({ uuid, r });
    },
  };
  const antesG = await contarVales();
  const g1 = await pasadaPedidosRemotos(ds, transporte);
  check('primera pasada: aplica y el informe falla', g1.aplicados === 1 && g1.errores === 1, g1);
  const g2 = await pasadaPedidosRemotos(ds, transporte);
  check('reintento: informa APLICADO', g2.aplicados === 1 && informados.length === 1 && informados[0].r.estado === 'APLICADO', g2);
  check('un solo vale entre las dos pasadas', (await contarVales()) === antesG + 1);
  const t409 = { pendientes: async () => [pG], informar: async () => { throw Object.assign(new Error('HTTP 409'), { status: 409 }); } };
  const g3 = await pasadaPedidosRemotos(ds, t409);
  check('409 de la nube: conflicto, no error ni vale nuevo', g3.conflictos === 1 && g3.errores === 0 && (await contarVales()) === antesG + 1, g3);
  check('backoff del worker: 0, 30 s, 1 min… tope 10 min', esperaTrasFallos(0) === 0 && esperaTrasFallos(1) === 30_000 && esperaTrasFallos(2) === 60_000 && esperaTrasFallos(20) === 600_000);
  check('validarUrlNube exige https', (() => { try { validarUrlNube('http://x'); return false; } catch { return true; } })());

  await ds.destroy();
  console.log(`\n[nube-pedidos-vale] Resultado: ${passed} OK, ${failed} FALLARON.`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
