import { FastifyInstance } from 'fastify';
import { DataSource } from 'typeorm';
import { Usuario } from '../../src/app/database/entities/personas/usuario.entity';
import { LoginSession } from '../../src/app/database/entities/auth/login-session.entity';
import { Dispositivo } from '../../src/app/database/entities/financiero/dispositivo.entity';
import { verifyPassword } from '../utils/password.utils';
import {
  issueRefreshToken,
  rotateRefreshToken,
  revokeRefreshToken,
  revokeAllForUser,
} from '../utils/refresh-token.utils';
import { invokeHandler } from '../utils/handler-registry';
import { modoNubeLectura, PERMISO_NUBE_ACCESO } from './nube-lectura';
import { getUserPermissionCodes } from '../utils/auth.utils';
import { bandeja } from './nube-routes';
import { ipDe } from './nube-acceso';
import { emitirSesionNube, revocarSesionNube, revocarSesionesUsuarioNube, rotarSesionNube } from '../services/nube/sesiones-nube';

interface LoginBody {
  nickname: string;
  password: string;
  deviceInfo?: { userAgent?: string; browser?: string; os?: string };
  /**
   * F5 paso 3: id del Dispositivo asignado a este cliente. El server lo
   * valida contra la tabla `dispositivos` y lo firma en el JWT para que
   * los handlers de creacion (venta/compra/conteo/comanda) lo persistan.
   * Opcional para compat con clientes pre-F5; si viene invalido se ignora.
   */
  deviceId?: number;
}

/**
 * Endpoints de auth. NO requieren JWT previo. Producen y rotan los tokens.
 *
 * - POST /api/auth/login    → usuario+password → access JWT + refresh
 * - POST /api/auth/refresh  → rotacion de refresh
 * - POST /api/auth/logout   → revoca refresh
 */
export function registerAuthRoutes(fastify: FastifyInstance, dataSource: DataSource): void {
  // ============== LOGIN ==============
  fastify.post<{ Body: LoginBody }>('/api/auth/login', {
    schema: {
      body: {
        type: 'object',
        required: ['nickname', 'password'],
        properties: {
          nickname: { type: 'string', minLength: 1 },
          password: { type: 'string', minLength: 1 },
          deviceInfo: { type: 'object', additionalProperties: true },
          deviceId: { type: 'integer', minimum: 1 },
        },
      },
    },
  }, async (request, reply) => {
    const { nickname, password, deviceInfo, deviceId } = request.body;
    const userRepo = dataSource.getRepository(Usuario);
    const sessionRepo = dataSource.getRepository(LoginSession);

    // `Usuario.password` es `select: false`: el hash se pide explícito.
    const usuario = await userRepo
      .createQueryBuilder('usuario')
      .addSelect('usuario.password')
      .leftJoinAndSelect('usuario.persona', 'persona')
      .where('LOWER(usuario.nickname) = LOWER(:nickname)', { nickname })
      .getOne();

    if (!usuario || !usuario.activo) {
      reply.code(401);
      return { error: 'usuario_no_encontrado_o_inactivo' };
    }

    const passwordValid = await verifyPassword(password, usuario.password);
    if (!passwordValid) {
      reply.code(401);
      return { error: 'password_incorrecto' };
    }

    // F5 paso 3: si el cliente envio deviceId, validar que el Dispositivo
    // exista; si no existe, ignoramos silenciosamente (la columna FK queda
    // null y no se firma en el JWT).
    let resolvedDeviceId: number | null = null;
    if (typeof deviceId === 'number') {
      const dispRepo = dataSource.getRepository(Dispositivo);
      const exists = await dispRepo.findOne({ where: { id: deviceId } });
      if (exists && exists.activo) {
        resolvedDeviceId = exists.id;
      } else {
        console.warn(`[auth/login] deviceId=${deviceId} no encontrado o inactivo; se ignora.`);
      }
    }

    // Generar access token via @fastify/jwt (15min default). Incluye device_id
    // para que /api/rpc lo lea y lo propague al handler de creacion.
    const accessToken = await reply.jwtSign({
      id: usuario.id,
      nickname: usuario.nickname,
      device_id: resolvedDeviceId,
    });

    // Generar refresh token (30d default)
    const ip = ipDe(request as any);
    const userAgent = request.headers['user-agent'] || deviceInfo?.userAgent || '';
    // Nube fase 0: la copia es de solo lectura. La sesión va a la bandeja de la nube y la
    // auditoría del login a nube_auditoria (nube-routes.ts); no se escribe nada en la copia.
    if (modoNubeLectura()) {
      if (!(await getUserPermissionCodes(dataSource, usuario.id)).has(PERMISO_NUBE_ACCESO)) {
        reply.code(403);
        return { error: 'sin_acceso_a_la_nube' };
      }
      const sesion = await emitirSesionNube(bandeja(), usuario.id, { ip, userAgent });
      return {
        success: true,
        usuario: { id: usuario.id, nickname: usuario.nickname, persona: usuario.persona, mustChangePassword: usuario.mustChangePassword === true },
        accessToken,
        refreshToken: sesion.token,
        refreshTokenExpiresAt: sesion.expiresAt.toISOString(),
        sessionId: null,
      };
    }

    const refresh = await issueRefreshToken(dataSource, usuario, { ip, userAgent });

    // Crear LoginSession (para audit)
    const session = sessionRepo.create({
      usuario,
      ip_address: ip,
      user_agent: userAgent,
      device_info: JSON.stringify(deviceInfo || {}),
      login_time: new Date(),
      is_active: true,
      last_activity_time: new Date(),
      browser: deviceInfo?.browser || 'HTTP',
      os: deviceInfo?.os || 'Unknown',
    });
    const savedSession = await sessionRepo.save(session);

    return {
      success: true,
      usuario: {
        id: usuario.id,
        nickname: usuario.nickname,
        persona: usuario.persona,
        // P0-3: el cliente HTTP (PWA mobile, web /admin, desktop mode=client)
        // necesita esta bandera para forzar el cambio de la contraseña temporal
        // — el guard de la PWA y el diálogo bloqueante del login la leen del
        // usuario devuelto acá. Sin ella el usuario entraba normal pero DESPUÉS
        // todo handler con `ensurePermission` fallaba con FORBIDDEN
        // ('DEBE CAMBIAR SU CONTRASEÑA ANTES DE CONTINUAR'), porque el
        // rpc-router sí carga el Usuario completo desde la BD.
        mustChangePassword: usuario.mustChangePassword === true,
      },
      accessToken,
      refreshToken: refresh.token,
      refreshTokenExpiresAt: refresh.expiresAt.toISOString(),
      sessionId: savedSession.id,
    };
  });

  // ============== REFRESH ==============
  fastify.post<{ Body: { refreshToken: string; deviceId?: number } }>('/api/auth/refresh', {
    schema: {
      body: {
        type: 'object',
        required: ['refreshToken'],
        properties: {
          refreshToken: { type: 'string', minLength: 1 },
          // F5 paso 3: el cliente reenvia su deviceId asi el JWT nuevo lo
          // incluye y los handlers de creacion siguen recibiendo el device.
          deviceId: { type: 'integer', minimum: 1 },
        },
      },
    },
  }, async (request, reply) => {
    const { refreshToken, deviceId } = request.body;
    const ip = ipDe(request as any);
    const userAgent = request.headers['user-agent'] || '';
    if (modoNubeLectura()) {
      const sesion = await rotarSesionNube(bandeja(), refreshToken, { ip, userAgent });
      const u = sesion ? await dataSource.getRepository(Usuario).findOne({ where: { id: sesion.usuarioId } }) : null;
      const conAcceso = !!u && (await getUserPermissionCodes(dataSource, u.id)).has(PERMISO_NUBE_ACCESO);
      if (!sesion || !u || !u.activo || !conAcceso) {
        if (sesion) await revocarSesionesUsuarioNube(bandeja(), sesion.usuarioId);
        reply.code(401);
        return { error: 'refresh_invalido_o_expirado' };
      }
      const accessNube = await reply.jwtSign({ id: u.id, nickname: u.nickname, device_id: null });
      return { accessToken: accessNube, refreshToken: sesion.token, refreshTokenExpiresAt: sesion.expiresAt.toISOString() };
    }
    const rotated = await rotateRefreshToken(dataSource, refreshToken, { ip, userAgent });
    if (!rotated) {
      reply.code(401);
      return { error: 'refresh_invalido_o_expirado' };
    }
    // Hidratar el usuario para el access token nuevo
    const refreshRepo = dataSource.getRepository(
      require('../../src/app/database/entities/auth/refresh-token.entity').RefreshToken,
    );
    const fresh = await refreshRepo.findOne({
      where: { id: rotated.refreshTokenId },
      relations: ['usuario'],
    });
    if (!fresh || !fresh.usuario) {
      reply.code(500);
      return { error: 'refresh_rotado_pero_sin_usuario' };
    }
    const usuario = fresh.usuario;
    // #357: un usuario desactivado no renueva. Se revocan sus refresh tokens y
    // el cliente vuelve al login (sin esto, /api/rpc le da 401 en cada llamada
    // y la sesión queda rota en vez de cerrarse).
    if (!usuario.activo) {
      await revokeAllForUser(dataSource, usuario.id);
      reply.code(401);
      return { error: 'refresh_invalido_o_expirado' };
    }

    // Re-validar el deviceId que vino del cliente (mismo flujo que /login).
    let resolvedDeviceId: number | null = null;
    if (typeof deviceId === 'number') {
      const dispRepo = dataSource.getRepository(Dispositivo);
      const exists = await dispRepo.findOne({ where: { id: deviceId } });
      if (exists && exists.activo) resolvedDeviceId = exists.id;
    }

    const accessToken = await reply.jwtSign({
      id: usuario.id,
      nickname: usuario.nickname,
      device_id: resolvedDeviceId,
    });
    return {
      accessToken,
      refreshToken: rotated.token,
      refreshTokenExpiresAt: rotated.expiresAt.toISOString(),
    };
  });

  // ============== LOGOUT ==============
  fastify.post<{ Body: { refreshToken?: string } }>('/api/auth/logout', async (request) => {
    const t = request.body?.refreshToken;
    if (t && modoNubeLectura()) await revocarSesionNube(bandeja(), t);
    else if (t) await revokeRefreshToken(dataSource, t);
    return { success: true };
  });

  // ============== RECUPERACION DE CONTRASENHA (pre-login, sin JWT) ==============
  // Delegan a los handlers IPC ya registrados, para que el flujo funcione tambien
  // en mode=client (donde el renderer no puede usar /api/rpc sin estar logueado).
  fastify.post<{ Body: { nickname: string } }>('/api/auth/reset-channels', async (request) => {
    return invokeHandler('get-reset-channels', { nickname: request.body?.nickname });
  });

  fastify.post<{ Body: { nickname: string; canal: string } }>('/api/auth/request-password-reset', async (request) => {
    return invokeHandler('request-password-reset', {
      nickname: request.body?.nickname,
      canal: request.body?.canal,
    });
  });

  fastify.post<{ Body: { nickname: string; codigo: string; newPassword: string } }>('/api/auth/reset-password', async (request) => {
    return invokeHandler('reset-password-with-code', {
      nickname: request.body?.nickname,
      codigo: request.body?.codigo,
      newPassword: request.body?.newPassword,
    });
  });
}
