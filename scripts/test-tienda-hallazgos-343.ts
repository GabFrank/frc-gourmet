/**
 * #343 — hallazgos de la auditoría de la tienda online (tanda 1), las piezas sin base:
 * clave del rate limit con firma verificada, fetch a uPay sin seguir redirecciones,
 * checkoutUrl validada en el servidor, poda de los topes en memoria y validadores.
 *
 * Uso: npm run test:tienda-hallazgos-343
 */
import 'reflect-metadata';
import './_electron-mock';
import * as jwt from 'jsonwebtoken';
import { claveRateLimit } from '../electron/server/rate-limit-key';
import { UpayCheckoutProvider } from '../electron/services/pagos-online/upay-checkout.provider';
import { esUrlDelProveedor } from '../electron/services/pagos-online/pagos-online.service';
import { esIdValido, esCoordenadaValida } from '../electron/handlers/pedidos-online-pedidos.handler';
import {
  podarTopes, reiniciarLimitesTienda, reservarIntentoLogin, otpIpPermitido, loginBloqueado, LOGIN_BLOQUEO_MS,
} from '../electron/utils/tienda-limites';

let passed = 0;
let failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); } else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}

async function main() {
  console.log('\n[343] === B: clave del rate limit ===');
  const SECRETO = 'secreto-del-servidor';
  const req = (token: string | null, url = '/api/rpc') => ({ url, ip: '10.0.0.9', headers: token ? { authorization: `Bearer ${token}` } : {} });
  const bueno = jwt.sign({ id: 7, device_id: 3 }, SECRETO);
  ok(claveRateLimit(req(bueno), SECRETO) === 'device:3', 'token firmado → bucket de la terminal');
  const sinDevice = jwt.sign({ id: 7 }, SECRETO);
  ok(claveRateLimit(req(sinDevice), SECRETO) === 'user:7', 'token firmado sin terminal → bucket del usuario');
  const vencido = jwt.sign({ id: 7, device_id: 3, exp: Math.floor(Date.now() / 1000) - 60 }, SECRETO);
  ok(claveRateLimit(req(vencido), SECRETO) === 'device:3', 'token vencido pero nuestro → sigue en su bucket');
  const inventado = jwt.sign({ id: 7, device_id: 999 }, 'otro-secreto');
  ok(claveRateLimit(req(inventado), SECRETO) === '10.0.0.9', 'token con otra firma → bucket por IP (antes abría uno nuevo)');
  const sinFirma = Buffer.from('{"alg":"none"}').toString('base64url') + '.' + Buffer.from('{"device_id":5}').toString('base64url') + '.';
  ok(claveRateLimit(req(sinFirma), SECRETO) === '10.0.0.9', 'token alg=none → bucket por IP');
  ok(claveRateLimit(req(null), SECRETO) === '10.0.0.9', 'sin token → IP');
  ok(claveRateLimit(req(bueno, '/pub/rpc'), SECRETO).startsWith('pub:'), '/pub sigue por IP real');

  console.log('\n[343] === G: fetch a uPay no sigue redirecciones ===');
  let initVisto: any = null;
  const fetchFalso = async (_url: string, init?: any) => {
    initVisto = init;
    return { status: 201, text: async () => JSON.stringify({ sessionId: 's1', checkoutUrl: 'https://checkout.upay.com/s1' }) };
  };
  const prov = new UpayCheckoutProvider({ baseUrl: 'https://api.upay.com', apiKey: 'k', merchantId: 'M' } as any, fetchFalso as any);
  await prov.crearSesion({ referencia: 'R-1', idempotencyKey: 'k-1', monto: 1000, successUrl: 'https://t/ok', failureUrl: 'https://t/no', items: [] }).catch(() => null);
  ok(initVisto?.redirect === 'error', 'la llamada a uPay va con redirect: error', initVisto && { redirect: initVisto.redirect });

  console.log('\n[343] === H: checkoutUrl del proveedor ===');
  const hosts = ['upay.com', 'upay.com.py'];
  ok(esUrlDelProveedor('https://checkout.online-payments.upay.com/abc', hosts), 'subdominio del proveedor → vale');
  ok(esUrlDelProveedor('https://upay.com.py/x', hosts), 'host exacto → vale');
  ok(!esUrlDelProveedor('http://checkout.upay.com/abc', hosts), 'http → no');
  ok(!esUrlDelProveedor('https://upay.com.evil.net/abc', hosts), 'host que solo empieza igual → no');
  ok(!esUrlDelProveedor('https://evilupay.com/abc', hosts), 'host que termina igual sin punto → no');
  ok(!esUrlDelProveedor('javascript:alert(1)', hosts), 'javascript: → no');
  ok(!esUrlDelProveedor('https://checkout.upay.com/abc', []), 'proveedor sin hosts → no');

  console.log('\n[343] === C/E: validadores ===');
  ok(esIdValido(5) && esIdValido('12'), 'ids numéricos (número o texto) → valen');
  ok(!esIdValido({ $gt: 0 }) && !esIdValido('1 OR 1=1') && !esIdValido(0) && !esIdValido(-1) && !esIdValido(1.5) && !esIdValido('') && !esIdValido(null) && !esIdValido([1]),
    'objeto, texto, 0, negativo, decimal, vacío, null y array → no');
  ok(esCoordenadaValida(-25.3, -57.6), 'punto de Asunción → vale');
  ok(!esCoordenadaValida(NaN, -57.6) && !esCoordenadaValida(-25.3, Infinity) && !esCoordenadaValida(-91, 0) && !esCoordenadaValida(0, 181) && !esCoordenadaValida('-25', -57),
    'NaN, Infinity, fuera de rango y texto → no');

  console.log('\n[343] === K: poda de los topes en memoria ===');
  reiniciarLimitesTienda();
  const t0 = Date.now();
  for (let i = 0; i < 50; i++) otpIpPermitido(`200.1.1.${i}`, t0);
  for (let i = 0; i < 20; i++) reservarIntentoLogin(1000 + i, `200.2.2.${i}`, t0);
  const antes = podarTopes(t0);
  ok(antes > 0, 'con actividad reciente quedan claves', antes);
  // Pasada la ventana más larga (24 h de OTP por día) no queda nada.
  const despues = podarTopes(t0 + 25 * 60 * 60_000);
  ok(despues === 0, 'pasadas las ventanas, la poda deja 0 claves', despues);
  // Un bloqueo vigente no se poda.
  reiniciarLimitesTienda();
  for (let i = 0; i < 5; i++) reservarIntentoLogin(77, '200.3.3.3', t0);
  podarTopes(t0 + 60_000);
  ok(loginBloqueado(77, '200.3.3.3', t0 + 60_000) === 'cuenta_bloqueada', 'la poda no levanta un bloqueo vigente');
  podarTopes(t0 + LOGIN_BLOQUEO_MS + 60_000);
  ok(loginBloqueado(77, '200.3.3.3', t0 + LOGIN_BLOQUEO_MS + 60_000) === null, 'vencido el bloqueo, la cuenta vuelve a poder intentar');
  reiniciarLimitesTienda();

  console.log(`\n[343] RESULTADO: ${passed} passed, ${failed} failed.`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error('[343] FATAL:', e); process.exit(1); });
