import * as crypto from 'crypto';
import { DataSource } from 'typeorm';

/**
 * Sesiones del login en el nodo de la nube (PLAN-nube-fase0.md, 3.3 y punto 10 de la
 * auditoría del 24/12). En el local, el login guarda el refresh token en `refresh_tokens` y
 * una fila en `login_sessions`; en la nube eso no se puede: la copia es de solo lectura
 * (rol `nube_lectura`), se reemplaza cada 10 min y `refresh_tokens` viaja vacía. Acá los
 * refresh tokens (solo su hash sha256) van a `nube_bandeja.nube_sesion`, y la auditoría del
 * login a `nube_auditoria`. La copia solo se LEE (usuario y hash de la contraseña).
 *
 * La rotación es un único UPDATE ... RETURNING: dos renovaciones con el mismo token a la vez
 * dan una sola sesión nueva (la otra recibe 401), igual que un token robado y ya usado.
 */

const BYTES = 48;
export const DIAS_SESION_NUBE = 7;

const hash = (plain: string) => crypto.createHash('sha256').update(plain).digest('hex');

function ph(ds: DataSource, n: number): string {
  return ds.options.type === 'postgres' ? `$${n}` : '?';
}

export interface SesionNube {
  token: string;
  expiresAt: Date;
  usuarioId: number;
}

export async function emitirSesionNube(
  ds: DataSource,
  usuarioId: number,
  meta: { ip?: string; userAgent?: string } = {},
): Promise<SesionNube> {
  const token = crypto.randomBytes(BYTES).toString('base64url');
  const expiresAt = new Date(Date.now() + DIAS_SESION_NUBE * 24 * 3600 * 1000);
  await ds.query(
    `INSERT INTO "nube_sesion" ("token_hash","usuario_id","vence_en","ip","user_agent") VALUES (${ph(ds, 1)},${ph(ds, 2)},${ph(ds, 3)},${ph(ds, 4)},${ph(ds, 5)})`,
    [hash(token), usuarioId, expiresAt, (meta.ip ?? '').slice(0, 64), (meta.userAgent ?? '').slice(0, 300)],
  );
  return { token, expiresAt, usuarioId };
}

/** Revoca el token viejo y emite uno nuevo. null si no es válido (revocado, vencido o inexistente). */
export async function rotarSesionNube(
  ds: DataSource,
  plain: string,
  meta: { ip?: string; userAgent?: string } = {},
): Promise<SesionNube | null> {
  if (typeof plain !== 'string' || !plain || plain.length > 200) return null;
  const isPg = ds.options.type === 'postgres';
  const res = await ds.query(
    `UPDATE "nube_sesion" SET "revocado_en" = ${isPg ? 'now()' : "datetime('now')"}
     WHERE "token_hash" = ${ph(ds, 1)} AND "revocado_en" IS NULL AND "vence_en" > ${ph(ds, 2)}
     RETURNING "usuario_id"`,
    [hash(plain), new Date()],
  );
  const filas = isPg && Array.isArray(res?.[0]) ? res[0] : res;
  const usuarioId = Number(filas?.[0]?.usuario_id);
  if (!Number.isInteger(usuarioId) || usuarioId <= 0) return null;
  return emitirSesionNube(ds, usuarioId, meta);
}

export async function revocarSesionNube(ds: DataSource, plain: string): Promise<void> {
  if (typeof plain !== 'string' || !plain) return;
  const isPg = ds.options.type === 'postgres';
  await ds.query(
    `UPDATE "nube_sesion" SET "revocado_en" = ${isPg ? 'now()' : "datetime('now')"} WHERE "token_hash" = ${ph(ds, 1)} AND "revocado_en" IS NULL`,
    [hash(plain)],
  );
}

export async function revocarSesionesUsuarioNube(ds: DataSource, usuarioId: number): Promise<void> {
  const isPg = ds.options.type === 'postgres';
  await ds.query(
    `UPDATE "nube_sesion" SET "revocado_en" = ${isPg ? 'now()' : "datetime('now')"} WHERE "usuario_id" = ${ph(ds, 1)} AND "revocado_en" IS NULL`,
    [usuarioId],
  );
}

/**
 * Freno de fuerza bruta por usuario (además del límite por IP de server.ts): 5 fallos en
 * 15 min bloquean ese usuario 15 min en la nube. En memoria: un reinicio lo limpia.
 */
export class FrenoLogin {
  private fallos = new Map<string, number[]>();
  constructor(private max = 5, private ventanaMs = 15 * 60_000, private ahora = () => Date.now()) {}

  private clave(nickname: unknown): string {
    return String(nickname ?? '').trim().toLowerCase().slice(0, 60);
  }

  bloqueado(nickname: unknown): boolean {
    const t = this.ahora();
    const l = (this.fallos.get(this.clave(nickname)) ?? []).filter((x) => t - x < this.ventanaMs);
    this.fallos.set(this.clave(nickname), l);
    return l.length >= this.max;
  }

  fallo(nickname: unknown): void {
    const k = this.clave(nickname);
    const l = this.fallos.get(k) ?? [];
    l.push(this.ahora());
    this.fallos.set(k, l.slice(-this.max * 2));
    if (this.fallos.size > 5000) this.fallos.delete(this.fallos.keys().next().value as string);
  }

  exito(nickname: unknown): void {
    this.fallos.delete(this.clave(nickname));
  }
}
