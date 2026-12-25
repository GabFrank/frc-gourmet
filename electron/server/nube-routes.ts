/**
 * Nodo de la nube (PLAN-nube-fase0.md, 3.2 y 3.6). Solo en FRC_MODO=cloud-readonly.
 *
 * - DataSource `bandeja` aparte, a la base `nube_bandeja` (NUBE_BANDEJA_URL). La copia del
 *   local es el DataSource principal, de solo lectura.
 * - Cada 30 s relee `nube_estado.copia_activa`; si el job de copia activó la otra base
 *   (copia_a / copia_b), el DataSource principal se reconecta a ella. Es el mismo objeto,
 *   así los handlers que lo tienen guardado siguen andando.
 * - Rutas del worker del local: GET /api/nube/pedidos/pendientes y
 *   POST /api/nube/pedidos/:uuid/resultado, con el token de dispositivo de la nube
 *   (NUBE_TOKEN_DISPOSITIVO) y no con el JWT de un usuario.
 * - RPC `nube-*` (pasan la lista blanca de nube-lectura.ts): crear y listar pedidos de vale,
 *   estado de la copia y abrir o cerrar la bandeja.
 */
import { createHash, timingSafeEqual } from 'crypto';
import { FastifyInstance } from 'fastify';
import { DataSource } from 'typeorm';
import { Usuario } from '../../src/app/database/entities/personas/usuario.entity';
import { ensurePermission } from '../utils/auth.utils';
import {
  asegurarEsquemaBandeja, auditar, bandejaAbierta, crearPedidoVale, listarAuditoria, listarPedidos, ponerBandejaAbierta,
  registrarResultado, tomarPendientes,
} from '../services/nube/bandeja.service';
import { PERMISO_PEDIDO_REMOTO, ResultadoPedido } from '../services/nube/pedidos-remotos.service';
import { FrenoLogin } from '../services/nube/sesiones-nube';
import { ipDe } from './nube-acceso';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COPIAS = new Set(['copia_a', 'copia_b']);

let bandejaDs: DataSource | null = null;
export const frenoLogin = new FrenoLogin();

export function usarBandeja(ds: DataSource | null): void {
  bandejaDs = ds;
}

export function bandeja(): DataSource {
  if (!bandejaDs?.isInitialized) throw new Error('La bandeja de la nube no está disponible');
  return bandejaDs;
}

/** Abre la base `nube_bandeja` y crea sus tablas si faltan. */
export async function iniciarBandeja(url = process.env['NUBE_BANDEJA_URL']): Promise<DataSource> {
  if (!url) throw new Error('Falta NUBE_BANDEJA_URL');
  const ds = new DataSource({ type: 'postgres', url, entities: [], synchronize: false, migrationsRun: false, extra: { max: 4 } });
  await ds.initialize();
  await asegurarEsquemaBandeja(ds);
  usarBandeja(ds);
  return ds;
}

/** Compara el token sin cortar en el primer byte distinto. Sin token esperado, rechaza todo. */
export function tokenDispositivoValido(cabecera: unknown, esperado = process.env['NUBE_TOKEN_DISPOSITIVO']): boolean {
  if (!esperado || esperado.length < 32 || typeof cabecera !== 'string') return false;
  const m = /^Bearer\s+(.+)$/.exec(cabecera.trim());
  if (!m) return false;
  const a = createHash('sha256').update(m[1]).digest();
  const b = createHash('sha256').update(esperado).digest();
  return timingSafeEqual(a, b);
}

/** Valida lo que manda el worker del local antes de tocar la bandeja. */
export function resultadoValido(body: any): ResultadoPedido | null {
  if (!body || typeof body !== 'object') return null;
  if (body.estado === 'APLICADO' && Number.isInteger(body.valeId) && body.valeId > 0) {
    return { estado: 'APLICADO', valeId: body.valeId, yaAplicado: !!body.yaAplicado };
  }
  if (body.estado === 'RECHAZADO' && typeof body.motivo === 'string') {
    return { estado: 'RECHAZADO', motivo: body.motivo.slice(0, 500), yaAplicado: !!body.yaAplicado };
  }
  return null;
}

export function registerNubeRoutes(fastify: FastifyInstance): void {
  const opciones = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };

  // Freno por usuario: 5 fallos en 15 min bloquean ese usuario (además del límite por IP).
  fastify.addHook('preHandler', async (request, reply) => {
    if (request.method !== 'POST' || request.url.split('?')[0] !== '/api/auth/login') return;
    if (frenoLogin.bloqueado((request.body as any)?.nickname)) {
      return reply.code(429).send({ error: 'DEMASIADOS INTENTOS: ESPERE 15 MINUTOS' });
    }
  });

  // Auditoría de cada intento de login en la nube (plan 3.3). Solo el usuario y el email de
  // Access, nunca la clave.
  fastify.addHook('onResponse', async (request, reply) => {
    if (request.method !== 'POST' || request.url.split('?')[0] !== '/api/auth/login') return;
    const nickname = String((request.body as any)?.nickname ?? '').slice(0, 60);
    if (reply.statusCode === 401) frenoLogin.fallo(nickname);
    else if (reply.statusCode < 400) frenoLogin.exito(nickname);
    if (!bandejaDs?.isInitialized) return;
    const email = (request as any).accesoNube?.email ?? null;
    await auditar(bandejaDs, reply.statusCode < 400 ? 'LOGIN_OK' : 'LOGIN_FALLIDO', null, { nickname, email, ip: ipDe(request as any), status: reply.statusCode });
  });

  fastify.get('/api/nube/pedidos/pendientes', opciones, async (request, reply) => {
    if (!tokenDispositivoValido(request.headers.authorization)) return reply.code(401).send({ error: 'Token inválido' });
    try {
      return reply.send({ pedidos: await tomarPendientes(bandeja()) });
    } catch (e: any) {
      return reply.code(503).send({ error: e?.message ?? 'Bandeja no disponible' });
    }
  });

  fastify.post<{ Params: { uuid: string } }>('/api/nube/pedidos/:uuid/resultado', { ...opciones, bodyLimit: 16 * 1024 }, async (request, reply) => {
    if (!tokenDispositivoValido(request.headers.authorization)) return reply.code(401).send({ error: 'Token inválido' });
    if (!UUID.test(request.params.uuid)) return reply.code(400).send({ error: 'uuid inválido' });
    const r = resultadoValido(request.body);
    if (!r) return reply.code(400).send({ error: 'Resultado inválido' });
    try {
      if (!(await registrarResultado(bandeja(), request.params.uuid, r))) {
        return reply.code(409).send({ error: 'el resultado choca con lo registrado' });
      }
      return reply.send({ ok: true });
    } catch (e: any) {
      return reply.code(503).send({ error: e?.message ?? 'Bandeja no disponible' });
    }
  });
}

/** Si el puntero cambió a la otra copia, reconecta el DataSource principal. Devuelve la copia en uso. */
export async function seguirCopiaActiva(copia: DataSource, bandejaDs: DataSource): Promise<string | null> {
  const rows = await bandejaDs.query(`SELECT "valor" FROM "nube_estado" WHERE "clave" = 'copia_activa'`);
  const nueva = rows[0]?.valor ?? null;
  const actual = (copia.options as any).database ?? null;
  if (!nueva || !COPIAS.has(nueva) || nueva === actual) return actual;
  // pg Pool.end() espera a que vuelvan las conexiones en uso. Lo que llegue en el medio
  // falla con «no inicializado» y el frontend lo reintenta; dura menos de un segundo.
  if (copia.isInitialized) await copia.destroy();
  copia.setOptions({ database: nueva } as any);
  await copia.initialize();
  console.log(`[nube] copia activa: ${nueva}`);
  return nueva;
}

/**
 * La última migración que conoce esta imagen (el número del final del nombre de la clase). Se
 * anota en nube_estado.migracion_imagen al arrancar: copiar.sh no activa una copia más nueva.
 */
export function ultimaMigracionImagen(copia: DataSource): number {
  let max = 0;
  for (const m of copia.migrations ?? []) {
    const n = Number(/(\d{13})$/.exec(String((m as any).name ?? m.constructor?.name ?? ''))?.[1] ?? 0);
    if (n > max) max = n;
  }
  return max;
}

export async function anotarVersionImagen(copia: DataSource, b: DataSource): Promise<number> {
  const ts = ultimaMigracionImagen(copia);
  if (ts > 0) {
    await b.query(
      `INSERT INTO "nube_estado" ("clave","valor") VALUES ('migracion_imagen', $1) ON CONFLICT ("clave") DO UPDATE SET "valor" = excluded."valor"`,
      [String(ts)],
    );
  }
  return ts;
}

let timerCopia: NodeJS.Timeout | null = null;

export function startSeguirCopia(copia: DataSource, intervaloMs = 30_000): void {
  if (timerCopia) return;
  const pasada = () => seguirCopiaActiva(copia, bandeja()).catch((e) => console.error('[nube] puntero de copia:', e?.message ?? e));
  void pasada();
  timerCopia = setInterval(pasada, intervaloMs);
}

/** Lo que muestra la barra de la app nube: hora de la copia y si quedó desactualizada. */
export async function estadoNube(b: DataSource): Promise<{ copiaHora: string | null; copiaActiva: string | null; alerta: string | null; bandejaAbierta: boolean }> {
  const rows: { clave: string; valor: string }[] = await b.query(
    `SELECT "clave", "valor" FROM "nube_estado" WHERE "clave" IN ('copia_hora','copia_activa','alerta')`,
  );
  const v = (k: string) => rows.find((r) => r.clave === k)?.valor ?? null;
  return { copiaHora: v('copia_hora'), copiaActiva: v('copia_activa'), alerta: v('alerta'), bandejaAbierta: await bandejaAbierta(b) };
}

/**
 * Handlers RPC del nodo nube. Los permisos se leen en la copia (la nube no los cambia);
 * el local los vuelve a verificar con datos vivos al aplicar el pedido.
 */
export function crearHandlersNube(copia: DataSource, getCurrentUser: () => Usuario | null, getBandeja: () => DataSource = bandeja) {
  return {
    'nube-estado': async () => estadoNube(getBandeja()),
    'nube-pedido-vale-crear': async (_e: any, payload: any) => {
      const u = await ensurePermission(copia, getCurrentUser, PERMISO_PEDIDO_REMOTO);
      const p = payload ?? {};
      const limpio = {
        funcionarioId: Number(p.funcionarioId),
        monedaId: Number(p.monedaId),
        monto: Number(p.monto),
        ...(p.fecha ? { fecha: String(p.fecha) } : {}),
        ...(p.descripcion ? { descripcion: String(p.descripcion).slice(0, 500) } : {}),
        ...(p.motivoId ? { motivoId: Number(p.motivoId) } : {}),
      };
      if (!Number.isInteger(limpio.funcionarioId) || limpio.funcionarioId <= 0) throw new Error('Elegí el funcionario');
      if (!Number.isInteger(limpio.monedaId) || limpio.monedaId <= 0) throw new Error('Elegí la moneda');
      if (!Number.isFinite(limpio.monto) || limpio.monto <= 0) throw new Error('El monto tiene que ser mayor a cero');
      return { uuid: await crearPedidoVale(getBandeja(), u.id, limpio) };
    },
    'nube-pedidos-listar': async () => {
      const u = await ensurePermission(copia, getCurrentUser, [PERMISO_PEDIDO_REMOTO, 'RRHH_VALE_CREAR']);
      return listarPedidos(getBandeja(), u.id);
    },
    'nube-auditoria-listar': async () => {
      await ensurePermission(copia, getCurrentUser, 'EMPRESA_CONFIGURAR');
      return listarAuditoria(getBandeja());
    },
    'nube-bandeja-abrir': async (_e: any, abierta: boolean) => {
      await ensurePermission(copia, getCurrentUser, 'EMPRESA_CONFIGURAR');
      return ponerBandejaAbierta(getBandeja(), abierta === true);
    },
  };
}

export function registrarHandlersNube(copia: DataSource, getCurrentUser: () => Usuario | null): void {
  const { ipcMain } = require('electron');
  for (const [canal, fn] of Object.entries(crearHandlersNube(copia, getCurrentUser))) ipcMain.handle(canal, fn);
}
