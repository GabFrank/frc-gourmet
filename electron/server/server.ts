/**
 * Servidor HTTP Fastify embebido en Electron main.
 *
 * F3 (cliente/servidor): cuando `app-settings.mode === 'server'`, esta
 * funcion arranca un Fastify en `app-settings.network.port` (default 7070).
 *
 * Endpoints expuestos:
 *   GET  /api/version     → schema/app version + driver
 *   GET  /api/health      → ping rápido
 *   POST /api/auth/login  → JWT (delega al login handler IPC)            ← F3.2
 *   POST /api/rpc         → invoca handlerRegistry.get(method)            ← F3.2
 *   GET  /api/files/:id   → stream binario para imagenes/adjuntos        ← F3.3
 *
 * El servidor se arranca despues de los `register*Handlers` para que el
 * handlerRegistry ya este poblado al servir requests.
 */
import { iniciarJobPagosOnline, detenerJobPagosOnline } from '../services/pagos-online/pagos-online.service';
import { detenerJobAvisosPedidos, iniciarJobAvisosPedidos } from '../services/avisos-pedido.service';
import { materializarTrasPago } from '../handlers/pedidos-online-pedidos.handler';
import Fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { existsSync, readFileSync, mkdirSync } from 'fs';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { handlerRegistryCount } from '../utils/handler-registry';
import { registerSpecialRoutes } from './special-routes';
import { registerRpcRoute } from './rpc-router';
import { registerAuthRoutes } from './auth-routes';
import { registerDeviceAuthRoutes } from './device-auth-routes';
import { registerFileRoutes } from './file-routes';
import { registerKdsSseRoutes } from './kds-sse-routes';
import { registerMusicaSseRoutes } from './musica-sse-routes';
import { registerMesaSseRoutes } from './mesa-sse-routes';
import { registerPublicRoutes } from './public-routes';
import { registerRedRoutes } from './red-routes';
import { registerNubeRoutes } from './nube-routes';
import { modoNubeLectura } from './nube-lectura';
import { registrarPuertaNube } from './nube-acceso';
import { registerQrUploadRoutes } from './qr-upload-routes';
import { registerAuthPlugin } from './auth-middleware';
import { claveRateLimit } from './rate-limit-key';
import { getJwtSecret } from '../utils/jwt-secret.utils';

export interface ServerOptions {
  port: number;
  host?: string;        // '0.0.0.0' default — escucha en todas las interfaces LAN
  appVersion: string;
  schemaVersion: string;
  driver: 'sqlite' | 'postgres';
  dataSource: DataSource;
  /**
   * F2 (mobile PWA): carpeta con el bundle Angular de `projects/mobile`
   * (`dist/mobile`). Si existe, se sirve estáticamente en `/` para que los
   * dispositivos remotos abran la PWA desde el mismo server (same-origin con
   * la API). Si no se pasa o no existe, no se sirve nada estático.
   */
  staticRoot?: string;
  /**
   * Storefront de pedidos online (`dist/storefront`). Si existe, se sirve en
   * `/tienda/` (la web pública del cliente), separado del bundle mobile (`/`).
   * Debe buildearse con `--base-href /tienda/`.
   */
  storefrontRoot?: string;
  /**
   * Frontend desktop servido como web (`dist/frc-gourmet-web`). Es el mismo
   * bundle Angular del desktop, buildeado con `--base-href /admin/` y un shim
   * HTTP en vez del preload de Electron. Si existe, se sirve en `/admin/` para
   * abrir el panel administrativo completo desde un browser (misma sesión y
   * `/api/*` que la PWA). Debe buildearse con `--configuration web`.
   */
  adminRoot?: string;
  /**
   * HTTPS directo en LAN. Si `certPath`/`keyPath` existen, se abre un segundo
   * listener HTTPS en `httpsPort` (default 7443) con el mismo set de rutas, para
   * que los dispositivos del local peguen directo al server (sin pasar por el
   * túnel) con cert válido. El HTTP en `port` se mantiene (lo usa el túnel).
   */
  httpsPort?: number;
  certPath?: string;
  keyPath?: string;
  /** URL LAN-directa que la PWA prueba al arrancar (se expone en /api/client-config). */
  lanUrl?: string;
}

const instances: FastifyInstance[] = [];

/** Crea una instancia Fastify (HTTP o HTTPS) y registra TODAS las rutas. */
async function buildInstance(
  opts: ServerOptions,
  https: { key: Buffer; cert: Buffer } | null,
): Promise<FastifyInstance> {
  // trustProxy: habilita leer el IP real del cliente vía X-Forwarded-For cuando el
  // server está detrás de un reverse proxy (necesario para la validación de red de
  // MESA_QR). ⚠️ SOLO habilitar si el server es alcanzable ÚNICAMENTE a través del
  // proxy de confianza — si no, un cliente directo podría spoofear X-Forwarded-For.
  // Config por env TRUST_PROXY: 'true'/'1' (confía en todos), o IP/CIDR/lista del
  // proxy. Sin setear → false (usa el IP del socket).
  const tpEnv = (process.env['TRUST_PROXY'] || '').trim();
  // Nube fase 0: nunca se confía en X-Forwarded-For (se puede inventar y esquivar el límite del
  // login); la IP real sale de Cf-Connecting-IP después de la puerta de Access (ipClienteNube).
  if (modoNubeLectura() && tpEnv) console.warn('[nube] TRUST_PROXY se ignora en la nube');
  const trustProxy: boolean | string = modoNubeLectura()
    ? false
    : tpEnv === '' ? false : (tpEnv === 'true' || tpEnv === '1') ? true : tpEnv;

  const fastify = Fastify({
    logger: {
      level: process.env['NODE_ENV'] === 'development' ? 'info' : 'warn',
    },
    bodyLimit: 50 * 1024 * 1024, // 50MB para uploads de imagenes/adjuntos
    trustProxy,
    ...(https ? { https } : {}),
  });

  // CORS — permitir cualquier origen en LAN (clientes desktop con app://, browsers, PWAs).
  // Necesario también para que la PWA cargada desde el dominio (túnel) pueda
  // pegarle al listener HTTPS de LAN (otro origen) cuando detecta la red local.
  // Nube fase 0: en el nodo de la nube solo su propio dominio (NUBE_ORIGEN). Con `origin: true`
  // y credenciales, cualquier sitio podría usar la cookie de Cloudflare Access del navegador.
  await fastify.register(cors, modoNubeLectura()
    ? { origin: (process.env['NUBE_ORIGEN'] || 'https://nube.frc-gourmet.com').split(','), credentials: false }
    : { origin: true, credentials: true });

  // Rate limiting diferenciado — F1+F2+F3 (2026-09)
  // F1: allowList exceptúa rutas no sensibles (assets, health, deep-links SPA)
  // F2: max como función aplica límites por superficie:
  //     - /api/auth/*: 30 req/min (anti-brute-force)
  //     - /pub/*: 200 req/min (storefront público)
  //     - /api/rpc: 600 req/min (staff autenticado)
  //     - resto: 300 req/min (default actual)
  // F3: keyGenerator separa buckets: device_id/user para staff, IP para anónimos
  // #343: el keyGenerator verifica la firma del token con el mismo secreto del plugin JWT.
  const jwtSecret = await getJwtSecret();
  // Nube fase 0: Cloudflare Access (JWT) + lista blanca de rutas + cabeceras, antes que toda ruta
  // y antes que el límite de pedidos, para que el límite cuente por la IP real (ipNube).
  if (modoNubeLectura()) registrarPuertaNube(fastify);
  await fastify.register(rateLimit, {
    max: (request) => {
      const path = request.url.split('?')[0];
      if (path.startsWith('/api/auth/')) return 30;   // Estricto: login protegido
      if (path.startsWith('/pub/')) return 200;       // Medio: storefront público
      if (path === '/api/rpc') return 600;            // Generoso: staff autenticado
      return 300; // Default resto
    },
    timeWindow: '1 minute',
    allowList: (request) => {
      const path = request.url.split('?')[0];
      // Health checks y version
      const specialPaths = ['/api/version', '/api/health', '/api/client-config'];
      if (specialPaths.includes(path)) return true;
      // Assets públicos: modelos IA, imágenes de producto
      if (path.startsWith('/face-models/')) return true;
      if (path.startsWith('/pub/producto-image/')) return true;
      // Assets estáticos SPA: .js, .css, .html, .ico, .woff, etc.
      if (/\.(js|css|html|ico|png|jpg|jpeg|gif|svg|woff2?|ttf|eot|map|json)$/i.test(path)) return true;
      // Deep-links SPA GET (enmienda auditoría): no son llamadas sensibles, son navegación
      // del router Angular servida como fallback al index.html del SPA
      if (request.method === 'GET' && !path.startsWith('/api/')) return true;
      // NUNCA exceptuar /api/rpc (enmienda auditoría)
      return false;
    },
    keyGenerator: (request) => claveRateLimit(request as any, jwtSecret),
  });

  // JWT plugin (decora fastify.authenticate)
  await registerAuthPlugin(fastify);

  // Endpoints sin auth (version, health)
  registerSpecialRoutes(fastify, {
    appVersion: opts.appVersion,
    schemaVersion: opts.schemaVersion,
    driver: opts.driver,
  });

  // Config pública para el cliente (sin auth): la PWA la lee al arrancar para
  // saber qué URL LAN-directa probar (LAN-first con fallback al origen/túnel).
  fastify.get('/api/client-config', async () => ({ lanUrl: opts.lanUrl || null }));

  // Nube fase 0: rutas del worker del local (token de dispositivo) y hooks del login de la
  // nube (freno por usuario y auditoría). Antes de las rutas de auth. Solo en el nodo de la nube.
  if (modoNubeLectura()) registerNubeRoutes(fastify);

  // Auth (login + refresh, no requieren JWT previo)
  registerAuthRoutes(fastify, opts.dataSource);

  // Login por QR (device grant): vincular TV KDS / desktop escaneando con el PWA
  registerDeviceAuthRoutes(fastify, opts.dataSource);

  // RPC (requiere JWT — el middleware se aplica via onRequest hook).
  registerRpcRoute(fastify, opts.dataSource);

  // Files (requiere JWT)
  registerFileRoutes(fastify, opts.dataSource);

  // Subida por QR (sin JWT — el token de sesión es la credencial).
  registerQrUploadRoutes(fastify);

  // SSE streams: auth por token efímero en query (EventSource no manda headers)
  registerKdsSseRoutes(fastify);           // KDS cocina
  registerMusicaSseRoutes(fastify);        // Música ambiental
  registerMesaSseRoutes(fastify);          // Mesas y comandas PdV

  // Pedidos online: namespace público `/pub/*` con whitelist + JWT de cliente.
  // Separado de `/api/rpc` (staff). Se registra ANTES del static/SPA fallback
  // para que sus rutas explícitas matcheen primero.
  registerPublicRoutes(fastify, opts.dataSource);

  // Red de convenios entre empresas (#381): receptor `POST /graphql` con clave técnica por empresa par.
  // Con la red apagada responde 404 y no hace nada.
  registerRedRoutes(fastify, opts.dataSource);


  // Imágenes de producto públicas para la carta online (`app://producto-images/X`
  // → `/pub/producto-image/X`). Sólo fotos de menú (no sensible). @fastify/static
  // bloquea path-traversal. decorateReply:false para no chocar con otros statics.
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { app } = require('electron');
    const productoImagesDir = path.join(app.getPath('userData'), 'producto-images');
    if (existsSync(productoImagesDir)) {
      await fastify.register(fastifyStatic, {
        root: productoImagesDir,
        prefix: '/pub/producto-image/',
        decorateReply: false,
        wildcard: false,
      });
    }
  } catch {
    // Sin electron (tests) o sin dir: se omite el serving de imágenes.
  }

  // Modelos de reconocimiento facial (@vladmandic/human) en `/face-models/`.
  // Público (no sensible): la PWA y el enrollment desktop los cargan desde acá.
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { app } = require('electron');
    const faceModelsDir = path.join(app.getPath('userData'), 'face-models');
    if (!existsSync(faceModelsDir)) mkdirSync(faceModelsDir, { recursive: true });
    await fastify.register(fastifyStatic, {
      root: faceModelsDir,
      prefix: '/face-models/',
      decorateReply: false,
      wildcard: false,
    });
  } catch {
    // Sin electron (tests): se omite.
  }

  // Storefront de pedidos online en `/tienda/` (web pública del cliente).
  // Se registra ANTES del static de mobile (`/`) para que su prefijo matchee.
  const storefrontIndex =
    opts.storefrontRoot && existsSync(opts.storefrontRoot)
      ? path.join(opts.storefrontRoot, 'index.html')
      : null;
  if (opts.storefrontRoot && storefrontIndex && existsSync(storefrontIndex)) {
    await fastify.register(fastifyStatic, {
      root: opts.storefrontRoot,
      prefix: '/tienda/',
      decorateReply: false, // el static de mobile ya decora reply.sendFile
      wildcard: false,
      index: ['index.html'],
    });
  }

  // Panel administrativo desktop servido como web en `/admin/` (bundle
  // `dist/frc-gourmet-web`, base-href `/admin/`). Se registra ANTES del static de
  // mobile (`/`) para que su prefijo matchee primero.
  const adminIndex =
    opts.adminRoot && existsSync(opts.adminRoot)
      ? path.join(opts.adminRoot, 'index.html')
      : null;
  if (opts.adminRoot && adminIndex && existsSync(adminIndex)) {
    await fastify.register(fastifyStatic, {
      root: opts.adminRoot,
      prefix: '/admin/',
      decorateReply: false, // el static de mobile ya decora reply.sendFile
      wildcard: false,
      index: ['index.html'],
    });
  }

  // F2 (mobile PWA): servir el bundle estático de projects/mobile en `/`.
  if (opts.staticRoot && existsSync(opts.staticRoot)) {
    await fastify.register(fastifyStatic, {
      root: opts.staticRoot,
      prefix: '/',
      wildcard: false,
      index: ['index.html'],
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        } else {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    });
    fastify.setNotFoundHandler((request, reply) => {
      if (request.method === 'GET' && !request.url.startsWith('/api')) {
        reply.header('Cache-Control', 'no-cache, no-store, must-revalidate');
        // Deep-links del storefront → su propio index (SPA fallback).
        if (storefrontIndex && request.url.startsWith('/tienda')) {
          return reply.type('text/html').send(readFileSync(storefrontIndex));
        }
        // Deep-links del panel admin desktop-web → su propio index (SPA fallback).
        if (adminIndex && request.url.startsWith('/admin')) {
          return reply.type('text/html').send(readFileSync(adminIndex));
        }
        return (reply as any).sendFile('index.html');
      }
      reply.code(404);
      return { error: 'not_found' };
    });
  }

  return fastify;
}

export async function startServer(opts: ServerOptions): Promise<FastifyInstance> {
  if (instances.length) {
    console.log('[server] Ya estaba arrancado, ignorando startServer.');
    return instances[0];
  }

  const host = opts.host || '0.0.0.0';

  // Listener HTTP (siempre) — lo usa el túnel Cloudflare y el acceso LAN HTTP.
  const httpFastify = await buildInstance(opts, null);
  await httpFastify.listen({ port: opts.port, host });
  instances.push(httpFastify);
  console.log(`[server] Fastify escuchando en http://${host}:${opts.port}`);

  // Pago online de la tienda (PLAN-tienda-online F4): el job de confirmación vive en el
  // mismo proceso que atiende la tienda. Corre aunque el pago esté apagado (pagos en curso).
  // Nube fase 0: en el nodo de la nube NO corren (confirmaría pagos y mandaría avisos de
  // WhatsApp duplicados desde una copia vieja). Lo prueba test:nube-puerta.
  if (!modoNubeLectura()) {
    iniciarJobPagosOnline(opts.dataSource, (id) => materializarTrasPago(opts.dataSource, id));
    // Avisos del pedido al cliente por WhatsApp (PLAN-tienda-avisos-whatsapp).
    iniciarJobAvisosPedidos(opts.dataSource);
  }

  // Listener HTTPS (opcional) — LAN-directo con cert válido (latencia baja).
  if (opts.certPath && opts.keyPath && existsSync(opts.certPath) && existsSync(opts.keyPath)) {
    try {
      const httpsPort = opts.httpsPort || 7443;
      const httpsFastify = await buildInstance(opts, {
        key: readFileSync(opts.keyPath),
        cert: readFileSync(opts.certPath),
      });
      await httpsFastify.listen({ port: httpsPort, host });
      instances.push(httpsFastify);
      console.log(`[server] Fastify HTTPS (LAN directo) escuchando en https://${host}:${httpsPort}`);
    } catch (e) {
      console.error('[server] No se pudo abrir el listener HTTPS (cert inválido?):', e);
    }
  } else if (opts.certPath || opts.keyPath) {
    console.warn('[server] HTTPS configurado pero falta el cert/key en disco; se sirve solo HTTP.');
  }

  console.log(`[server] handlerRegistry: ${handlerRegistryCount()} channels disponibles via /api/rpc`);
  return instances[0];
}

export async function stopServer(): Promise<void> {
  detenerJobPagosOnline();
  detenerJobAvisosPedidos();
  if (!instances.length) return;
  await Promise.all(instances.map((i) => i.close()));
  instances.length = 0;
  console.log('[server] Detenido.');
}

export function getServerInstance(): FastifyInstance | null {
  return instances[0] || null;
}
