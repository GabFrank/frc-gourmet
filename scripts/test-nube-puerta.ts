/**
 * Nube fase 0, punto 8 y pasada adversarial de la auditoría del 24/12: la puerta del nodo de
 * la nube (electron/server/nube-acceso.ts) y lo que NO corre en ese modo.
 *
 * A) JWT de Cloudflare Access: válido pasa; sin JWT, firma de otra llave, alg none/HS256,
 *    aud o iss distintos, vencido o futuro → 403. Llave desconocida → 403.
 * B) Persona vs service token: la persona no entra a /api/nube/pedidos/*; el service token
 *    solo entra ahí. Healthcheck interno sin JWT solo desde 127.0.0.1 y sin cabecera de Cloudflare.
 * C) Lista blanca de rutas: tienda pública, QR, device grant, recuperación de clave, red de
 *    convenios, SSE y subidas → 404 aunque el JWT sea válido. App web, login y RPC pasan.
 * D) Cabeceras de seguridad y CORS cerrado al dominio de la nube.
 * E) Sin NUBE_CF_ACCESS_EQUIPO / AUD: falla cerrada (503).
 * F) Estático: en modo nube no arrancan ventana, auto-updater, comandas, pagos online ni avisos.
 *
 * Uso: npm run test:nube-puerta
 */
import 'reflect-metadata';
import './_electron-mock';
import * as fs from 'fs';
import * as path from 'path';
import { createSign, generateKeyPairSync, createHmac, KeyObject } from 'crypto';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { ipDe, registrarPuertaNube, rutaPermitidaEnNube, verificarJwtAccess } from '../electron/server/nube-acceso';
import { claveRateLimit } from '../electron/server/rate-limit-key';

let passed = 0;
let failed = 0;
const check = (name: string, ok: boolean, extra?: any) => {
  if (ok) { passed++; console.log(`  ✓ ${name}`); } else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
};

const AUD = 'aud-de-prueba-123';
const EQUIPO = 'frc-prueba';
const ISS = `https://${EQUIPO}.cloudflareaccess.com`;
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const otra = generateKeyPairSync('rsa', { modulusLength: 2048 });

const b64 = (o: any) => Buffer.from(JSON.stringify(o)).toString('base64url');
function firmar(claims: any, opts: { key?: KeyObject; kid?: string; alg?: string } = {}): string {
  const cab = b64({ alg: opts.alg ?? 'RS256', kid: opts.kid ?? 'k1', typ: 'JWT' });
  const cuerpo = b64(claims);
  if (opts.alg === 'none') return `${cab}.${cuerpo}.`;
  if (opts.alg === 'HS256') return `${cab}.${cuerpo}.${createHmac('sha256', publicKey.export({ type: 'spki', format: 'pem' })).update(`${cab}.${cuerpo}`).digest('base64url')}`;
  const s = createSign('RSA-SHA256');
  s.update(`${cab}.${cuerpo}`);
  return `${cab}.${cuerpo}.${s.sign(opts.key ?? privateKey).toString('base64url')}`;
}
const ahora = () => Math.floor(Date.now() / 1000);
const persona = (extra: any = {}) => ({ aud: [AUD], iss: ISS, exp: ahora() + 600, iat: ahora(), email: 'gabriel@example.com', type: 'app', ...extra });
const servicio = () => ({ aud: [AUD], iss: ISS, exp: ahora() + 600, common_name: 'worker.access', type: 'app' });
const buscarLlave = async (kid: string) => (kid === 'k1' ? publicKey : null);

async function main() {
  console.log('A) JWT de Access');
  const v = (jwt: any) => verificarJwtAccess(jwt, { aud: AUD, iss: ISS, buscarLlave });
  check('válido pasa', (await v(firmar(persona()))).ok);
  check('sin JWT', !(await v(undefined)).ok);
  check('firmado con otra llave', !(await v(firmar(persona(), { key: otra.privateKey }))).ok);
  check('alg none', !(await v(firmar(persona(), { alg: 'none' }))).ok);
  check('HS256 con la llave pública como secreto', !(await v(firmar(persona(), { alg: 'HS256' }))).ok);
  check('aud distinto', !(await v(firmar(persona({ aud: ['otra-app'] })))).ok);
  check('iss distinto', !(await v(firmar(persona({ iss: 'https://otro.cloudflareaccess.com' })))).ok);
  check('vencido', !(await v(firmar(persona({ exp: ahora() - 3600 })))).ok);
  check('nbf en el futuro', !(await v(firmar(persona({ nbf: ahora() + 3600 })))).ok);
  check('kid desconocido', !(await v(firmar(persona(), { kid: 'k9' }))).ok);
  check('basura', !(await v('a.b.c')).ok);

  const app = Fastify();
  await app.register(cors, { origin: ['https://nube.frc-gourmet.com'], credentials: false });
  registrarPuertaNube(app, { aud: AUD, equipo: EQUIPO, buscarLlave });
  const ok = async () => ({ ok: true });
  for (const r of ['/api/nube/pedidos/pendientes', '/api/version', '/api/health', '/api/files/5', '/', '/rrhh/vales', '/main.js', '/pub/menu', '/api/qr-upload/x', '/api/kds/stream', '/api/files/by-url']) app.get(r, ok);
  for (const r of ['/api/auth/login', '/api/auth/refresh', '/api/auth/logout', '/api/rpc', '/api/nube/pedidos/abc/resultado', '/pub/rpc', '/pub/pagos/bancard', '/graphql',
    '/api/auth/device/start', '/api/auth/request-password-reset', '/api/auth/reset-password', '/api/qr-upload/x']) app.post(r, ok);
  await app.ready();
  const pedir = (method: any, url: string, jwt?: string, headers: any = {}) =>
    app.inject({ method, url, headers: { ...(jwt ? { 'cf-access-jwt-assertion': jwt } : {}), ...headers }, ...(method === 'POST' ? { payload: {} } : {}) });
  const P = firmar(persona());
  const S = firmar(servicio());

  console.log('B) persona, service token y healthcheck');
  check('persona → login', (await pedir('POST', '/api/auth/login', P)).statusCode === 200);
  check('persona → rpc', (await pedir('POST', '/api/rpc', P)).statusCode === 200);
  check('persona → rutas del worker: 403', (await pedir('GET', '/api/nube/pedidos/pendientes', P)).statusCode === 403);
  check('service token → pendientes', (await pedir('GET', '/api/nube/pedidos/pendientes', S)).statusCode === 200);
  check('service token → resultado', (await pedir('POST', '/api/nube/pedidos/abc/resultado', S)).statusCode === 200);
  check('service token → rpc: 403', (await pedir('POST', '/api/rpc', S)).statusCode === 403);
  check('service token → login: 403', (await pedir('POST', '/api/auth/login', S)).statusCode === 403);
  check('sin JWT → 403 (no basta con llegar por el túnel)', (await pedir('POST', '/api/auth/login')).statusCode === 403);
  check('sin JWT → app web 403', (await pedir('GET', '/')).statusCode === 403);
  const hc = await app.inject({ method: 'GET', url: '/api/health', remoteAddress: '127.0.0.1' });
  check('healthcheck interno sin JWT → 200', hc.statusCode === 200, hc.statusCode);
  const hcTunel = await app.inject({ method: 'GET', url: '/api/health', remoteAddress: '127.0.0.1', headers: { 'cf-connecting-ip': '1.2.3.4' } });
  check('health desde el túnel sin JWT → 403', hcTunel.statusCode === 403, hcTunel.statusCode);
  check('/api/version desde otra IP sin JWT → 403', (await app.inject({ method: 'GET', url: '/api/version', remoteAddress: '10.0.0.9' })).statusCode === 403);

  console.log('C) lista blanca de rutas (con JWT válido de persona)');
  for (const [m, u] of [['GET', '/pub/menu'], ['POST', '/pub/rpc'], ['POST', '/pub/pagos/bancard'], ['POST', '/graphql'], ['POST', '/api/auth/device/start'],
    ['POST', '/api/auth/request-password-reset'], ['POST', '/api/auth/reset-password'], ['GET', '/api/qr-upload/x'], ['POST', '/api/qr-upload/x'],
    ['GET', '/api/kds/stream'], ['GET', '/api/files/by-url']] as const) {
    const r = await pedir(m, u, P);
    check(`${m} ${u} → 404`, r.statusCode === 404, r.statusCode);
  }
  for (const [m, u] of [['GET', '/'], ['GET', '/rrhh/vales'], ['GET', '/main.js'], ['GET', '/api/files/5'], ['GET', '/api/version']] as const) {
    check(`${m} ${u} pasa`, (await pedir(m, u, P)).statusCode === 200);
  }
  check('rutaPermitidaEnNube: PUT/DELETE nunca', !rutaPermitidaEnNube('PUT', '/api/rpc') && !rutaPermitidaEnNube('DELETE', '/'));

  console.log('D) cabeceras y CORS');
  const r = await pedir('POST', '/api/rpc', P, { origin: 'https://nube.frc-gourmet.com' });
  check('nosniff, DENY, no-referrer, HSTS', r.headers['x-content-type-options'] === 'nosniff' && r.headers['x-frame-options'] === 'DENY'
    && r.headers['referrer-policy'] === 'no-referrer' && String(r.headers['strict-transport-security']).includes('max-age'));
  check('API sin caché', r.headers['cache-control'] === 'no-store');
  check('CORS: el dominio de la nube sí', r.headers['access-control-allow-origin'] === 'https://nube.frc-gourmet.com');
  const ajeno = await pedir('POST', '/api/rpc', P, { origin: 'https://malicioso.example' });
  check('CORS: otro sitio no', !ajeno.headers['access-control-allow-origin'] && !ajeno.headers['access-control-allow-credentials']);
  const rechazo = await pedir('GET', '/');
  check('cabeceras también en el 403', rechazo.headers['x-frame-options'] === 'DENY');

  console.log('E) falla cerrada sin configuración');
  const app2 = Fastify();
  registrarPuertaNube(app2, { aud: '', equipo: '', buscarLlave });
  app2.get('/', ok);
  await app2.ready();
  check('sin equipo/aud → 503', (await app2.inject({ method: 'GET', url: '/', headers: { 'cf-access-jwt-assertion': P } })).statusCode === 503);

  console.log('G) IP real del cliente y límite del login (auditoría 25/12)');
  // Aunque alguien prenda trustProxy, la IP de la nube nunca sale de X-Forwarded-For.
  const app3 = Fastify({ trustProxy: true });
  registrarPuertaNube(app3, { aud: AUD, equipo: EQUIPO, buscarLlave });
  await app3.register(rateLimit, { max: 3, timeWindow: '1 minute', keyGenerator: (req) => claveRateLimit(req as any, 'secreto-prueba') });
  app3.get('/api/health', ok);
  app3.get('/api/version', async (req) => ({ ip: ipDe(req as any) }));
  app3.post('/api/auth/login', ok);
  await app3.ready();
  const ip3 = async (headers: any) => { const rr = await app3.inject({ method: "GET", url: "/api/version", remoteAddress: "172.18.0.5", headers: { "cf-access-jwt-assertion": P, ...headers } }); if (rr.statusCode !== 200) console.log(rr.statusCode, rr.body); return JSON.parse(rr.body).ip; };
  check('con Access: la IP es Cf-Connecting-IP', (await ip3({ 'cf-connecting-ip': '181.120.1.2', 'x-forwarded-for': '9.9.9.9' })) === '181.120.1.2');
  check('X-Forwarded-For inventado no cambia la IP', (await ip3({ 'x-forwarded-for': '9.9.9.9' })) === '172.18.0.5');
  check('Cf-Connecting-IP que no es una IP se ignora', (await ip3({ 'cf-connecting-ip': 'x; drop' })) === '172.18.0.5');
  const login = (cf: string, xff: string) => app3.inject({ method: 'POST', url: '/api/auth/login', remoteAddress: '172.18.0.5', payload: {},
    headers: { 'cf-access-jwt-assertion': P, 'cf-connecting-ip': cf, 'x-forwarded-for': xff } });
  const codigos: number[] = [];
  for (let i = 0; i < 4; i++) codigos.push((await login('181.120.5.5', `10.0.0.${i}`)).statusCode);
  check('cambiar X-Forwarded-For no esquiva el límite del login (4.º → 429)', codigos.join() === '200,200,200,429', codigos);
  check('otra IP real tiene su propio límite', (await login('181.120.9.9', '10.0.0.1')).statusCode === 200);
  const hcXff = await app3.inject({ method: 'GET', url: '/api/health', remoteAddress: '10.0.0.9', headers: { 'x-forwarded-for': '127.0.0.1' } });
  check('healthcheck no se fuerza con X-Forwarded-For: 127.0.0.1 → 403', hcXff.statusCode === 403, hcXff.statusCode);
  const hcXff2 = await app3.inject({ method: 'GET', url: '/api/health', remoteAddress: '127.0.0.1', headers: { 'x-forwarded-for': '1.2.3.4' } });
  check('health local con X-Forwarded-For (vino reenviado) → 403', hcXff2.statusCode === 403, hcXff2.statusCode);

  console.log('F) en modo nube no arrancan procesos que escriben o mandan cosas');
  const leer = (f: string) => fs.readFileSync(path.resolve(__dirname, '..', f), 'utf8');
  const main = leer('main.ts');
  check('main.ts: sin ventana (ni splash, tray ni auto-updater) en modo nube', /if \(modoNubeLectura\(\)\) return;\s*\n\s*createWindow\(\);/.test(main));
  const server = leer('electron/server/server.ts');
  check('server.ts: pagos online y avisos de WhatsApp apagados en la nube', /if \(!modoNubeLectura\(\)\) \{\s*\n\s*iniciarJobPagosOnline[\s\S]{0,200}iniciarJobAvisosPedidos/.test(server));
  check('server.ts: trustProxy apagado en la nube', /trustProxy: boolean \| string = modoNubeLectura\(\)\s*\n\s*\? false/.test(server));
  check('server.ts: la puerta va antes que el límite de pedidos', server.indexOf('registrarPuertaNube(fastify)') > 0 && server.indexOf('registrarPuertaNube(fastify)') < server.indexOf('fastify.register(rateLimit'));
  check('entrypoint.sh: sin TRUST_PROXY', /unset TRUST_PROXY/.test(leer('deploy/nube/entrypoint.sh')) && !/TRUST_PROXY=\$\{TRUST_PROXY/.test(leer('deploy/nube/entrypoint.sh')));
  check('server.ts: la puerta va antes que las rutas', server.indexOf('registrarPuertaNube(fastify)') > 0 && server.indexOf('registrarPuertaNube(fastify)') < server.indexOf('registerAuthRoutes(fastify'));
  check('ventas.handler: el reintento de comandas no corre en la nube', /if \(!modoNubeLectura\(\)\) startRetryComandaWorker/.test(leer('electron/handlers/ventas.handler.ts')));

  await app.close();
  await app2.close();
  console.log(`\n${passed} OK, ${failed} fallaron`);
  if (failed) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
