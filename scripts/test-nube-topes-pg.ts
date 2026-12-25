/**
 * Nube fase 0: topes diarios de los pedidos remotos de vale (aplicarPedidoVale) sobre
 * Postgres, que es lo que corre en producción. El test de SQLite (test-nube-pedidos-vale,
 * sección [E]) no ve lo propio de Postgres: SUM/COUNT que vuelven como texto, la columna
 * `aplicado_en` TIMESTAMP sin zona y la serialización de Date del driver `pg`.
 *
 * A) tope por funcionario/día: llega justo → APLICADO; se pasa → RECHAZADO
 * B) tope de pedidos por usuario/día
 * C) lo de AYER en hora de Asunción no cuenta, incluso a segundos de la medianoche
 *    (23:59:30 de ayer en Asunción ya es "hoy" en UTC); lo de hoy a las 00:00:30 sí
 * D) dos pedidos a la vez (Promise.all) que juntos pasan el tope: queda uno solo
 * E) lo mismo desde dos conexiones/procesos distintos (advisory locks en Postgres)
 *
 * Datos con prefijo propio por corrida (usuarios, roles, funcionarios): no choca con otra
 * cosa de la base. Corre las migraciones si faltan (en CI ya corrieron en el mismo job).
 *
 * Env: FRC_PG_HOST, FRC_PG_PORT, FRC_PG_DATABASE (default frc_gourmet_ci),
 *      FRC_PG_USERNAME, FRC_PG_PASSWORD.
 * Uso: npm run test:nube-topes-pg
 */
// El local corre con TZ=America/Asuncion (main.ts la pone desde app-settings). Antes de todo.
process.env.TZ = 'America/Asuncion';
import 'reflect-metadata';
import './_electron-mock';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { aplicarPedidoVale, PedidoRemotoVale, VERSION_ESQUEMA_PEDIDO } from '../electron/services/nube/pedidos-remotos.service';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra?: any): void {
  if (ok) { passed++; console.log(`  OK    ${name}`); }
  else { failed++; console.error(`  FALLA ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}

function opcionesPg(): any {
  const base: any = getDataSourceOptions('.tmp', {
    type: 'postgres',
    host: process.env['FRC_PG_HOST'] || 'localhost',
    port: process.env['FRC_PG_PORT'] ? Number(process.env['FRC_PG_PORT']) : 5432,
    database: process.env['FRC_PG_DATABASE'] || 'frc_gourmet_ci',
    username: process.env['FRC_PG_USERNAME'] || 'postgres',
    password: process.env['FRC_PG_PASSWORD'] || undefined,
  });
  return { ...base, synchronize: false, migrationsRun: false, logging: false };
}

async function main() {
  const ds = new DataSource(opcionesPg());
  await ds.initialize();
  const pendientes = await ds.showMigrations();
  if (pendientes) await ds.runMigrations({ transaction: 'each' });
  console.log(`[nube-topes-pg] Postgres OK (${(ds.options as any).database}), migraciones ${pendientes ? 'corridas' : 'ya al día'}. TZ proceso=${process.env.TZ}`);
  const [{ tz }] = await ds.query(`SELECT current_setting('TimeZone') AS tz`);
  console.log(`[nube-topes-pg] TimeZone del servidor: ${tz}`);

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
  const findOrSave = async (cls: any, where: any, data: any): Promise<any> =>
    (await ds.getRepository(cls).findOne({ where })) ?? save(cls, { ...where, ...data });

  const P = `TOPESPG_${Date.now().toString(36)}`;
  console.log(`[nube-topes-pg] Prefijo de datos: ${P}`);

  const permRemoto = await findOrSave(Permission, { codigo: 'PEDIDO_REMOTO_VALE' }, { descripcion: 'x', activo: true });
  const permVale = await findOrSave(Permission, { codigo: 'RRHH_VALE_CREAR' }, { descripcion: 'x', activo: true });
  const rol: any = await save(Role, { descripcion: `${P}_ROL`, activo: true });
  await save(RolePermission, { role: rol, permission: permRemoto });
  await save(RolePermission, { role: rol, permission: permVale });
  const mkUsuario = async (n: string) => {
    const u: any = await save(Usuario, { nickname: `${P}_${n}`, password: 'x', activo: true });
    await save(UsuarioRole, { usuario: u, role: rol });
    return u;
  };
  const moneda: any = (await ds.getRepository(Moneda).findOne({ where: { principal: true } }))
    ?? await save(Moneda, { denominacion: `${P}_GS`, simbolo: 'Gs', principal: false, activo: true });
  const cargo: any = await save(Cargo, { nombre: `${P}_MOZO`, activo: true });
  const mkFunc = async (nombre: string) => save<any>(Funcionario, {
    persona: await save(Persona, { nombre: `${P}_${nombre}`, apellido: 'TEST', activo: true }), cargo, fechaIngreso: '2024-01-01',
    salarioBase: 2500000, monedaSalario: moneda, activo: true, ipsActivo: false, esJornalero: false,
  });

  const pedido = (usuario: any, funcionario: any, monto: number): PedidoRemotoVale => ({
    uuid: randomUUID(), versionEsquema: VERSION_ESQUEMA_PEDIDO, pedidoPorUsuarioId: usuario.id,
    payload: { funcionarioId: funcionario.id, monedaId: moneda.id, monto, descripcion: P },
  });
  const valesDe = async (f: any) => Number((await ds.query(`SELECT COUNT(*) AS n FROM "vales" WHERE "funcionario_id" = $1`, [f.id]))[0].n);
  const motivo = (r: any) => String(r?.motivo ?? '');

  /** Un pedido remoto APLICADO "viejo", escrito como lo escribe el servicio (Date por parámetro). */
  const sembrarAplicado = async (usuario: any, funcionario: any, monto: number, en: Date) => {
    const v: any = await save(Vale, {
      funcionario, moneda, monto, fecha: en, descripcion: `${P} sembrado`, estado: 'SOLICITADO',
    });
    await ds.query(
      `INSERT INTO "pedido_remoto_aplicado" ("uuid","tipo","estado","vale_id","pedido_por_usuario_id","aplicado_en") VALUES ($1,'VALE','APLICADO',$2,$3,$4)`,
      [randomUUID(), v.id, usuario.id, en],
    );
  };

  const hoy = new Date();
  const hoy0 = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
  const ayer235930 = new Date(hoy0.getTime() - 30_000);
  const hoy000030 = new Date(hoy0.getTime() + 30_000);

  console.log('\n[A] Tope por funcionario/día');
  {
    const u = await mkUsuario('A');
    const f = await mkFunc('ANA');
    const topes = { montoMaximo: 1_000_000, maximoFuncionarioDia: 500_000, pedidosUsuarioDia: 100 };
    const a1 = await aplicarPedidoVale(ds, pedido(u, f, 200_000), topes);
    check('200.000 → APLICADO', a1.estado === 'APLICADO', a1);
    const a2 = await aplicarPedidoVale(ds, pedido(u, f, 300_000), topes);
    check('llega justo a 500.000 → APLICADO', a2.estado === 'APLICADO', a2);
    const a3 = await aplicarPedidoVale(ds, pedido(u, f, 1), topes);
    check('1 más pasa el tope → RECHAZADO (tope diario)', a3.estado === 'RECHAZADO' && /tope diario/.test(motivo(a3)), a3);
    check('el funcionario tiene 2 vales', (await valesDe(f)) === 2);
    const otro = await mkFunc('OTRO');
    const a4 = await aplicarPedidoVale(ds, pedido(u, otro, 500_000), topes);
    check('el tope es por funcionario: otro funcionario sí puede', a4.estado === 'APLICADO', a4);
  }

  console.log('\n[B] Tope de pedidos por usuario/día');
  {
    const u = await mkUsuario('B');
    const f = await mkFunc('BETO');
    const topes = { montoMaximo: 1_000_000, maximoFuncionarioDia: 10_000_000, pedidosUsuarioDia: 3 };
    const r = [];
    for (let i = 0; i < 3; i++) r.push(await aplicarPedidoVale(ds, pedido(u, f, 1000), topes));
    check('3 pedidos → APLICADOS', r.every((x) => x.estado === 'APLICADO'), r);
    const b4 = await aplicarPedidoVale(ds, pedido(u, f, 1000), topes);
    check('el 4.º → RECHAZADO (máximo de pedidos)', b4.estado === 'RECHAZADO' && /máximo de pedidos/.test(motivo(b4)), b4);
    const b5 = await aplicarPedidoVale(ds, pedido(await mkUsuario('B2'), f, 1000), topes);
    check('el tope es por usuario: otro usuario sí puede', b5.estado === 'APLICADO', b5);
  }

  console.log('\n[C] Lo de ayer (hora de Asunción) no cuenta, ni a segundos de la medianoche');
  {
    console.log(`  (hoy empieza ${hoy0.toISOString()} UTC; ayer 23:59:30 Asunción = ${ayer235930.toISOString()} UTC)`);
    const topes = { montoMaximo: 1_000_000, maximoFuncionarioDia: 500_000, pedidosUsuarioDia: 2 };
    const u = await mkUsuario('C');
    const f = await mkFunc('CARLA');
    await sembrarAplicado(u, f, 500_000, new Date(hoy0.getTime() - 12 * 3600_000));
    await sembrarAplicado(u, f, 500_000, ayer235930);
    await sembrarAplicado(u, f, 500_000, ayer235930);
    const c1 = await aplicarPedidoVale(ds, pedido(u, f, 500_000), topes);
    check('3 vales de ayer (uno a las 23:59:30) no cuentan para el funcionario ni el usuario → APLICADO', c1.estado === 'APLICADO', c1);

    const u2 = await mkUsuario('C2');
    const f2 = await mkFunc('CELIA');
    await sembrarAplicado(u2, f2, 400_000, hoy000030);
    const c2 = await aplicarPedidoVale(ds, pedido(u2, f2, 200_000), topes);
    check('un vale de hoy a las 00:00:30 sí cuenta → RECHAZADO (tope diario)', c2.estado === 'RECHAZADO' && /tope diario/.test(motivo(c2)), c2);
    const c3 = await aplicarPedidoVale(ds, pedido(u2, f2, 100_000), { ...topes, pedidosUsuarioDia: 3 });
    check('y con lo que entra justo → APLICADO', c3.estado === 'APLICADO', c3);
    // El máximo por usuario cuenta todos sus pedidos del día, también los rechazados.
    const c4 = await aplicarPedidoVale(ds, pedido(u2, await mkFunc('CORA'), 1000), { ...topes, pedidosUsuarioDia: 3 });
    check('el usuario ya tiene 3 de hoy (00:00:30, el rechazado y el aplicado) → RECHAZADO (máximo de pedidos)', c4.estado === 'RECHAZADO' && /máximo de pedidos/.test(motivo(c4)), c4);

    // El día no depende de la TimeZone de la sesión de Postgres (la columna es TIMESTAMP sin zona).
    const [{ guardado }] = await ds.query(`SELECT to_char("aplicado_en", 'YYYY-MM-DD HH24:MI:SS') AS guardado FROM "pedido_remoto_aplicado" WHERE "pedido_por_usuario_id" = $1 ORDER BY "aplicado_en" LIMIT 1`, [u2.id]);
    const esperado = `${hoy0.getFullYear()}-${String(hoy0.getMonth() + 1).padStart(2, '0')}-${String(hoy0.getDate()).padStart(2, '0')} 00:00:30`;
    check('aplicado_en queda en hora de Asunción', guardado === esperado, { guardado, esperado });
  }

  console.log('\n[D] Dos pedidos a la vez que juntos pasan el tope');
  {
    const topes = { montoMaximo: 1_000_000, maximoFuncionarioDia: 500_000, pedidosUsuarioDia: 100 };
    const u = await mkUsuario('D');
    const f = await mkFunc('DORA');
    const rs = await Promise.all([aplicarPedidoVale(ds, pedido(u, f, 300_000), topes), aplicarPedidoVale(ds, pedido(u, f, 300_000), topes)]);
    const ok = rs.filter((r) => r.estado === 'APLICADO').length;
    check('uno APLICADO y otro RECHAZADO', ok === 1 && rs.some((r) => r.estado === 'RECHAZADO' && /tope diario/.test(motivo(r))), rs);
    check('un solo vale para el funcionario', (await valesDe(f)) === 1);

    const u2 = await mkUsuario('D2');
    const f2 = await mkFunc('DANI');
    const rs2 = await Promise.all([0, 1, 2].map(() => aplicarPedidoVale(ds, pedido(u2, f2, 1000), { ...topes, pedidosUsuarioDia: 2 })));
    check('3 a la vez con máximo 2 por usuario → 2 APLICADOS', rs2.filter((r) => r.estado === 'APLICADO').length === 2, rs2);
  }

  console.log('\n[E] Dos conexiones distintas a la vez (dos procesos sobre la misma base)');
  {
    const ds2 = new DataSource(opcionesPg());
    await ds2.initialize();
    const topes = { montoMaximo: 1_000_000, maximoFuncionarioDia: 500_000, pedidosUsuarioDia: 100 };
    const u = await mkUsuario('E');
    const f = await mkFunc('EVA');
    // La cola del servicio es por proceso: se carga un módulo aparte para simular el otro proceso.
    const ruta = require.resolve('../electron/services/nube/pedidos-remotos.service');
    const propio = require.cache[ruta];
    delete require.cache[ruta];
    const otroProceso = require('../electron/services/nube/pedidos-remotos.service');
    require.cache[ruta] = propio;
    const rs = await Promise.all([
      aplicarPedidoVale(ds, pedido(u, f, 300_000), topes),
      otroProceso.aplicarPedidoVale(ds2, pedido(u, f, 300_000), topes),
    ]);
    const n = rs.filter((r: any) => r.estado === 'APLICADO').length;
    const vales = await valesDe(f);
    check('entre procesos también queda uno solo (advisory lock de los topes)', n === 1 && vales === 1, { n, vales });
    await ds2.destroy();
  }

  await ds.destroy();
  console.log(`\n[nube-topes-pg] Resultado: ${passed} OK, ${failed} FALLARON.`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
