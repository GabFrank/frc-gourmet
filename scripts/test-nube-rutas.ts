/**
 * Nube fase 0: nodo de la nube (electron/server/nube-routes.ts), con SQLite.
 * A) token de dispositivo: sin token, mal formado, corto o distinto → 401
 * B) pendientes → TOMADO; resultado APLICADO → queda en la bandeja; resultado inválido → 400
 * C) RPC nube-* sin usuario → NO AUTENTICADO; nube-estado devuelve hora y alerta
 * D) puntero copia_activa: cambia a la otra copia y el mismo DataSource ve sus datos
 *
 * Uso: npm run test:nube-rutas
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import Fastify from 'fastify';
import { DataSource } from 'typeorm';
import { asegurarEsquemaBandeja, crearPedidoVale, listarAuditoria, listarPedidos, ponerBandejaAbierta } from '../electron/services/nube/bandeja.service';
import {
  crearHandlersNube, estadoNube, registerNubeRoutes, resultadoValido, seguirCopiaActiva, tokenDispositivoValido, usarBandeja,
} from '../electron/server/nube-routes';

let passed = 0;
let failed = 0;
const check = (name: string, ok: boolean, extra?: any) => {
  if (ok) { passed++; console.log(`  ✓ ${name}`); } else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
};

const TOKEN = 'a'.repeat(40);

async function main() {
  const tmp = path.resolve(__dirname, '../.tmp/nube-rutas');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  process.env['NUBE_TOKEN_DISPOSITIVO'] = TOKEN;

  const b = new DataSource({ type: 'sqlite', database: path.join(tmp, 'bandeja.db') });
  await b.initialize();
  await asegurarEsquemaBandeja(b);
  usarBandeja(b);

  console.log('A) token de dispositivo');
  check('sin cabecera', !tokenDispositivoValido(undefined));
  check('sin Bearer', !tokenDispositivoValido(TOKEN));
  check('distinto', !tokenDispositivoValido(`Bearer ${'b'.repeat(40)}`));
  check('esperado corto rechaza todo', !tokenDispositivoValido('Bearer corto', 'corto'));
  check('correcto', tokenDispositivoValido(`Bearer ${TOKEN}`));

  const app = Fastify();
  registerNubeRoutes(app);
  app.post('/api/auth/login', async (req: any, reply) => (req.body?.password === 'ok' ? { accessToken: 't' } : reply.code(401).send({ error: 'no' })));
  await app.ready();
  const auth = { authorization: `Bearer ${TOKEN}` };

  console.log('B) rutas del worker');
  let r = await app.inject({ method: 'GET', url: '/api/nube/pedidos/pendientes' });
  check('pendientes sin token → 401', r.statusCode === 401, r.statusCode);
  await ponerBandejaAbierta(b, true);
  const uuid = await crearPedidoVale(b, 7, { funcionarioId: 3, monedaId: 1, monto: 50_000 });
  r = await app.inject({ method: 'GET', url: '/api/nube/pedidos/pendientes', headers: auth });
  const pedidos = r.json().pedidos;
  check('pendientes trae el pedido', r.statusCode === 200 && pedidos.length === 1 && pedidos[0].uuid === uuid, r.body);
  check('queda TOMADO', (await listarPedidos(b))[0].estado === 'TOMADO');
  r = await app.inject({ method: 'POST', url: `/api/nube/pedidos/${uuid}/resultado`, headers: auth, payload: { estado: 'APLICADO' } });
  check('resultado sin valeId → 400', r.statusCode === 400, r.statusCode);
  r = await app.inject({ method: 'POST', url: '/api/nube/pedidos/no-uuid/resultado', headers: auth, payload: { estado: 'APLICADO', valeId: 9 } });
  check('uuid inválido → 400', r.statusCode === 400, r.statusCode);
  r = await app.inject({ method: 'POST', url: `/api/nube/pedidos/${uuid}/resultado`, payload: { estado: 'APLICADO', valeId: 9 } });
  check('resultado sin token → 401', r.statusCode === 401, r.statusCode);
  r = await app.inject({ method: 'POST', url: `/api/nube/pedidos/${uuid}/resultado`, headers: auth, payload: { estado: 'APLICADO', valeId: 9 } });
  const fila = (await listarPedidos(b))[0];
  check('resultado APLICADO guardado', r.statusCode === 200 && fila.estado === 'APLICADO' && Number(fila.vale_id) === 9, fila);
  check('motivo se recorta a 500', (resultadoValido({ estado: 'RECHAZADO', motivo: 'x'.repeat(900) }) as any).motivo.length === 500);

  console.log('E) auditoría (nube_auditoria)');
  await app.inject({ method: 'POST', url: '/api/auth/login', payload: { nickname: 'gabriel', password: 'mal' } });
  await app.inject({ method: 'POST', url: '/api/auth/login', payload: { nickname: 'gabriel', password: 'ok' } });
  const aud: any[] = await listarAuditoria(b);
  const ev = aud.map((a) => a.evento);
  check('registra BANDEJA_ABIERTA, PEDIDO_VALE y RESULTADO_APLICADO', ['BANDEJA_ABIERTA', 'PEDIDO_VALE', 'RESULTADO_APLICADO'].every((e) => ev.includes(e)), ev);
  check('registra LOGIN_FALLIDO y LOGIN_OK sin guardar la clave', ev.includes('LOGIN_FALLIDO') && ev.includes('LOGIN_OK') && !aud.some((a) => String(a.detalle).includes('mal')), aud.filter((a) => a.evento.startsWith('LOGIN')));

  console.log('C) RPC nube-*');
  const h = crearHandlersNube(b, () => null, () => b);
  for (const canal of ['nube-pedido-vale-crear', 'nube-pedidos-listar', 'nube-bandeja-abrir', 'nube-auditoria-listar'] as const) {
    let msg = '';
    try { await (h as any)[canal](null, { funcionarioId: 1, monedaId: 1, monto: 1 }); } catch (e: any) { msg = e.message; }
    check(`${canal} sin usuario → NO AUTENTICADO`, msg === 'NO AUTENTICADO', msg);
  }
  await b.query(`INSERT INTO "nube_estado" ("clave","valor") VALUES ('copia_hora','2026-12-24 19:20'),('alerta','copia más nueva')`);
  const est = await estadoNube(b);
  check('nube-estado', est.copiaHora === '2026-12-24 19:20' && est.alerta === 'copia más nueva' && est.bandejaAbierta === true, est);

  console.log('D) puntero de copia A/B');
  process.chdir(tmp);
  for (const [nombre, n] of [['copia_a', 1], ['copia_b', 2]] as const) {
    const d = new DataSource({ type: 'sqlite', database: nombre });
    await d.initialize();
    await d.query(`CREATE TABLE ventas (id integer)`);
    for (let i = 0; i < n; i++) await d.query(`INSERT INTO ventas VALUES (${i})`);
    await d.destroy();
  }
  const copia = new DataSource({ type: 'sqlite', database: 'copia_a' });
  await copia.initialize();
  check('sin puntero sigue en copia_a', (await seguirCopiaActiva(copia, b)) === 'copia_a');
  await b.query(`INSERT INTO "nube_estado" ("clave","valor") VALUES ('copia_activa','copia_b')`);
  const enUso = await seguirCopiaActiva(copia, b);
  const cuenta = Number((await copia.query(`SELECT count(*) AS c FROM ventas`))[0].c);
  check('cambia a copia_b y el mismo DataSource ve sus datos', enUso === 'copia_b' && cuenta === 2, { enUso, cuenta });
  await b.query(`UPDATE "nube_estado" SET "valor" = '../otra' WHERE "clave" = 'copia_activa'`);
  check('puntero desconocido se ignora', (await seguirCopiaActiva(copia, b)) === 'copia_b');

  await app.close();
  await copia.destroy();
  await b.destroy();
  console.log(`\n${passed} OK, ${failed} fallaron`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
