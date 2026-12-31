/**
 * Namespace público `/pub/*` — superficie para la WEB APP DE PEDIDOS ONLINE.
 *
 * Fase 0 del plan `.claude/skills/frc-gourmet-expert/domains/pedidos-online.md`.
 *
 * REGLA NO NEGOCIABLE: el cliente final NUNCA habla con `/api/rpc` (que puede
 * invocar cualquiera de los ~700 handlers con un JWT de staff). Este namespace
 * expone únicamente una **whitelist explícita** de operaciones cliente-safe,
 * autenticadas (cuando aplica) con el **JWT de cliente** (`customer-jwt.utils`,
 * secret + audiencia propios).
 *
 * Cómo se agregan operaciones (en fases siguientes): cada módulo público llama
 * `registerPublicOperation('menu.get', { channel: 'get-menu-online', requiresAuth: false })`
 * y queda disponible vía `POST /pub/rpc { op: 'menu.get', params: [...] }`.
 * NUNCA se acepta un channel arbitrario por nombre — solo claves de la whitelist.
 */
import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { clientIpDe } from '../utils/client-ip.util';
import { invokeHandlerWithContext } from '../utils/handler-registry';
import { verifyCustomerToken, VerifiedCustomer } from '../utils/customer-jwt.utils';
import { DataSource } from 'typeorm';
import { withRequestUser } from '../utils/auth.utils';
import { getUsuarioSistemaOnline } from '../utils/usuario-sistema.utils';

/** Una operación pública mapea una clave estable → un channel IPC existente. */
export interface PublicOperation {
  /** channel IPC subyacente a invocar (debe estar en el handlerRegistry). */
  channel: string;
  /** si true, exige JWT de cliente válido en Authorization: Bearer. */
  requiresAuth: boolean;
  /**
   * si true (y requiresAuth false): resuelve el cliente si viene token, pero NO
   * rechaza si falta. Para ops que admiten invitado y cliente (ej. pedido MESA_QR).
   */
  optionalAuth?: boolean;
  /** descripción corta para auditar la whitelist. */
  description?: string;
}

/**
 * Whitelist de operaciones públicas. Arranca vacía en Fase 0 (la máquina está,
 * los endpoints de menú/pedido/cuenta se registran en Fases 1-5). Se llena vía
 * `registerPublicOperation`, no editando un channel suelto en cada llamada.
 */
const PUBLIC_OPERATIONS = new Map<string, PublicOperation>();

export function registerPublicOperation(op: string, def: PublicOperation): void {
  if (PUBLIC_OPERATIONS.has(op)) {
    console.warn(`[pub] operación pública '${op}' ya registrada; se sobrescribe.`);
  }
  PUBLIC_OPERATIONS.set(op, def);
}

export function listPublicOperations(): string[] {
  return Array.from(PUBLIC_OPERATIONS.keys()).sort();
}

/** Extrae y verifica el JWT de cliente. Devuelve null si falta/es inválido. */
async function resolveCustomer(request: FastifyRequest): Promise<VerifiedCustomer | null> {
  const auth = request.headers['authorization'] || '';
  const m = /^Bearer\s+(.+)$/i.exec(String(auth));
  if (!m) return null;
  try {
    return await verifyCustomerToken(m[1]);
  } catch {
    return null;
  }
}

/**
 * #357 punto 3: corre la operación pública a nombre del usuario «Sistema / Online»
 * (sin roles, inactivo). Así lo que crea un comensal o un cliente online no queda
 * a nombre del operador de la consola ni hereda sus permisos. Fail-closed: si el
 * usuario no se puede resolver, 503 (nunca correr con la consola de fondo).
 */
async function comoSistemaOnline<T>(
  dataSource: DataSource | undefined,
  op: string | undefined,
  reply: FastifyReply,
  fn: () => Promise<T>,
): Promise<T | { error: string }> {
  // Operación desconocida: no hace falta usuario (fn responde 403).
  if (!dataSource || !op || !PUBLIC_OPERATIONS.has(op)) return fn();
  let sistema;
  try {
    sistema = await getUsuarioSistemaOnline(dataSource);
  } catch (err) {
    console.error('[pub] no se pudo resolver el usuario Sistema / Online:', err);
    reply.code(503);
    return { error: 'servicio_no_disponible' };
  }
  return withRequestUser(sistema, fn);
}

/** #343: topes de cuerpo de la superficie pública (el global de 50 MB es para el staff). */
export const BODY_LIMIT_PUB_RPC = 1024 * 1024;
export const BODY_LIMIT_AVISO_PAGO = 256 * 1024;

export function registerPublicRoutes(fastify: FastifyInstance, dataSource?: DataSource): void {
  // ---- Health público (sin auth) — ping del namespace de pedidos online.
  fastify.get('/pub/health', async () => ({
    ok: true,
    scope: 'public-ordering',
    operations: PUBLIC_OPERATIONS.size,
    timestamp: new Date().toISOString(),
  }));

  // ---- Aviso de un proveedor de pago (webhook, PLAN-tienda-pagos-proveedores §4). El proveedor
  // postea su propio formato a una URL fija que se carga en su portal. Sin JWT: la autenticidad la
  // prueba la firma del aviso, que verifica el proveedor (`procesarAviso`). Solo proveedores
  // conocidos (letras), y con el mismo tope que el RPC público.
  fastify.post<{ Params: { proveedor: string } }>(
    '/pub/pagos/:proveedor/aviso',
    { bodyLimit: BODY_LIMIT_AVISO_PAGO, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const proveedor = String(request.params.proveedor || '').toUpperCase();
      if (!/^[A-Z]{2,20}(-\d{1,9})?$/.test(proveedor)) {
        reply.code(404);
        return { status: 'error' };
      }
      try {
        const ipInfo = clientIpDe(request);
        const ctx = { userId: null, deviceId: null, customerId: null, clientIp: ipInfo.ip, viaTunel: ipInfo.viaTunel };
        // #357.3: el aviso corre a nombre de «Sistema / Online», no de la consola. Fail-closed:
        // sin ese usuario, 503 (el proveedor reintenta y el job consulta el pago igual).
        let sistema;
        try {
          sistema = dataSource ? await getUsuarioSistemaOnline(dataSource) : null;
        } catch (err) {
          console.error('[pub] aviso de pago sin usuario Sistema / Online:', err);
        }
        if (!sistema) {
          reply.code(503);
          return { status: 'error' };
        }
        const r: any = await withRequestUser(sistema, () =>
          invokeHandlerWithContext('pub-pago-aviso', ctx, proveedor, request.body ?? null));
        reply.code(Number(r?.http) || 200);
        return r?.respuesta ?? { status: 'error' };
      } catch (err: any) {
        console.error(`[pub] aviso de pago (${proveedor}) falló:`, err);
        reply.code(500);
        return { status: 'error' };
      }
    },
  );

  // ---- RPC público acotado por whitelist.
  fastify.post<{ Body: { op: string; params?: any[] } }>(
    '/pub/rpc',
    {
      // #343: el global es 50 MB (uploads del staff); un pedido o un login no pasa de unos KB.
      bodyLimit: BODY_LIMIT_PUB_RPC,
      // Rate limit más estricto que el global (300/min) para la superficie pública.
      config: {
        rateLimit: {
          max: 120,
          timeWindow: '1 minute',
        },
      },
      schema: {
        body: {
          type: 'object',
          required: ['op'],
          properties: {
            op: { type: 'string', minLength: 1 },
            params: { type: 'array' },
          },
        },
      },
    },
    async (request: FastifyRequest<{ Body: { op: string; params?: any[] } }>, reply: FastifyReply) => comoSistemaOnline(dataSource, request.body?.op, reply, async () => {
      const { op, params } = request.body;

      const def = PUBLIC_OPERATIONS.get(op);
      if (!def) {
        reply.code(403);
        return { error: 'operacion_no_publica' };
      }

      let customer: VerifiedCustomer | null = null;
      if (def.requiresAuth) {
        customer = await resolveCustomer(request);
        if (!customer) {
          reply.code(401);
          return { error: 'cliente_no_autenticado' };
        }
      } else if (def.optionalAuth) {
        // Resuelve el cliente si viene token, pero NO rechaza si falta (el handler
        // decide según el canal — ej. MESA_QR admite invitado).
        customer = await resolveCustomer(request);
      }

      try {
        // El contexto NO lleva userId de staff: las operaciones públicas usan
        // handlers que no exigen permisos de staff. El cliente autenticado se
        // propaga como `customerId` para que el handler sepa a quién atiende.
        const ipInfo = clientIpDe(request);
        const ctx = { userId: null, deviceId: null, customerId: customer?.sub ?? null, clientIp: ipInfo.ip, viaTunel: ipInfo.viaTunel };
        const result = await invokeHandlerWithContext(def.channel, ctx, ...(params || []));
        return { result };
      } catch (err: any) {
        const msg = err?.message || String(err);
        if (/no registrado/.test(msg)) {
          reply.code(404);
          return { error: 'operacion_no_disponible' };
        }
        // No filtrar el mensaje interno (posible SQL/stack) al cliente público.
        console.error(`[pub] op '${op}' (channel '${def.channel}') falló:`, err);
        reply.code(500);
        return { error: 'error_interno' };
      }
    }),
  );
}
