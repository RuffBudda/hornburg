import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { type Actor, type Env, type RoomStatus, type SessionUser, twoStepOn } from '../env';
import type { RoomDO } from '../room/room-do';
import { HttpError, encodeActor, now, randomToken, sha256Hex } from '../util';

export type AppEnv = {
  Bindings: Env;
  Variables: {
    user: SessionUser;
    sessionId: string;
    prevSeen: string;
    room: { id: string; firmId: string; name: string; status: RoomStatus };
    stub: DurableObjectStub<RoomDO>;
    actor: Actor;
  };
};

export const COOKIE = 'hb_session';
const LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_MAX_IDLE_MS = 12 * 60 * 60 * 1000;
// However active, a session ends a day after sign-in.
const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export async function createLink(db: D1Database, userId: string, kind: 'invite' | 'reset'): Promise<string> {
  const token = randomToken();
  // A new link replaces any earlier unused link of the same kind.
  await db.batch([
    db.prepare('DELETE FROM links WHERE user_id = ? AND kind = ? AND used_at IS NULL').bind(userId, kind),
    db
      .prepare('INSERT INTO links (token_hash, user_id, kind, expires_at) VALUES (?, ?, ?, ?)')
      .bind(await sha256Hex(token), userId, kind, new Date(Date.now() + LINK_TTL_MS).toISOString()),
  ]);
  return token;
}

/** Marks the link used and returns its owner, or null if it is unknown, expired or already used. */
export async function redeemLink(db: D1Database, token: string): Promise<{ userId: string; kind: string } | null> {
  const row = await db
    .prepare(
      'UPDATE links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING user_id, kind',
    )
    .bind(now(), await sha256Hex(token), now())
    .first<{ user_id: string; kind: string }>();
  return row ? { userId: row.user_id, kind: row.kind } : null;
}

export async function startSession(c: Context<AppEnv>, userId: string): Promise<void> {
  const token = randomToken();
  const t = now();
  await c.env.DB.prepare('INSERT INTO sessions (id, user_id, created_at, last_seen_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256Hex(token), userId, t, t)
    .run();
  setCookie(c, COOKIE, token, { httpOnly: true, secure: true, sameSite: 'Lax', path: '/' });
}

export async function endSession(c: Context<AppEnv>): Promise<void> {
  const token = getCookie(c, COOKIE);
  if (token) await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256Hex(token)).run();
  deleteCookie(c, COOKIE, { path: '/' });
}

/** Rejects state-changing requests that a browser sent from another site. */
export const sameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
    const origin = c.req.header('Origin');
    if (origin && new URL(origin).host !== new URL(c.req.url).host) throw new HttpError(403, 'cross_origin');
  }
  await next();
};

export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = getCookie(c, COOKIE);
  if (!token) throw new HttpError(401, 'not_signed_in');
  const sessionId = await sha256Hex(token);
  const row = await c.env.DB.prepare(
    `SELECT s.last_seen_at, s.created_at, u.id, u.email, u.name, u.firm_id, u.is_firm_admin, u.disabled,
            u.totp_enabled_at, u.created_by_firm
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`,
  )
    .bind(sessionId)
    .first<{
      last_seen_at: string;
      created_at: string;
      totp_enabled_at: string | null;
      created_by_firm: string | null;
      id: string;
      email: string;
      name: string;
      firm_id: string | null;
      is_firm_admin: number;
      disabled: number;
    }>();
  const idle = row ? Date.now() - Date.parse(row.last_seen_at) : 0;
  const age = row ? Date.now() - Date.parse(row.created_at) : 0;
  if (!row || row.disabled || idle > SESSION_MAX_IDLE_MS || age > SESSION_MAX_AGE_MS) {
    if (row) await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(sessionId).run();
    throw new HttpError(401, 'not_signed_in');
  }
  c.set('user', {
    id: row.id,
    email: row.email,
    name: row.name,
    firmId: row.firm_id,
    isFirmAdmin: !!row.is_firm_admin,
    twoStep: twoStepOn(c.env) && !!row.totp_enabled_at,
    logFirmId: row.firm_id ?? row.created_by_firm,
  });
  c.set('sessionId', sessionId);
  c.set('prevSeen', row.last_seen_at);
  await next();
  // Touch at most once a minute so reading a document is not a database write per page.
  if (idle > 60_000) {
    c.executionCtx.waitUntil(
      c.env.DB.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').bind(now(), sessionId).run(),
    );
  }
};

export const requireFirmAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('user');
  if (!user.isFirmAdmin || !user.firmId) throw new HttpError(403, 'forbidden');
  await next();
};

/**
 * Loads the room, proves the caller may reach it, applies the room's idle
 * timeout and prepares the actor that the room object will trust.
 */
export const requireRoom: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('user');
  const roomId = c.req.param('roomId')!;
  const room = await c.env.DB.prepare(
    `SELECT r.id, r.firm_id, r.name, r.status, r.idle_timeout_minutes, r.require_two_step,
            (SELECT 1 FROM room_members m WHERE m.room_id = r.id AND m.user_id = ?) AS is_member
       FROM rooms r WHERE r.id = ?`,
  )
    .bind(user.id, roomId)
    .first<{
      id: string;
      firm_id: string;
      name: string;
      status: RoomStatus;
      idle_timeout_minutes: number;
      require_two_step: number;
      is_member: number | null;
    }>();
  const firmAdmin = !!room && user.isFirmAdmin && user.firmId === room.firm_id;
  // 404, not 403: a room the caller cannot reach must look like it does not exist.
  if (!room || (!room.is_member && !firmAdmin)) throw new HttpError(404, 'not_found');
  if (Date.now() - Date.parse(c.get('prevSeen')) > room.idle_timeout_minutes * 60_000) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(c.get('sessionId')).run();
    throw new HttpError(401, 'session_timed_out');
  }
  // Applies to everyone, the firm's own admins included.
  if (twoStepOn(c.env) && room.require_two_step && !user.twoStep) throw new HttpError(403, 'two_step_required');
  c.set('room', { id: room.id, firmId: room.firm_id, name: room.name, status: room.status });
  c.set('stub', c.env.ROOM.get(c.env.ROOM.idFromName(room.id)));
  c.set('actor', {
    userId: user.id,
    email: user.email,
    name: user.name,
    ip: c.req.header('CF-Connecting-IP') ?? 'unknown',
    userAgent: (c.req.header('User-Agent') ?? '').slice(0, 300),
    firmAdmin,
  });
  await next();
};

export const ACTOR_HEADER = 'x-hb-actor';

/** Passes the request to the room object with the actor it should trust. */
export function forwardToRoom(c: Context<AppEnv>): Promise<Response> {
  const headers = new Headers(c.req.raw.headers);
  headers.set(ACTOR_HEADER, encodeActor(c.get('actor')));
  headers.delete('cookie');
  return c.get('stub').fetch(new Request(c.req.raw, { headers }));
}

export type RpcResult<T> = { ok: true; value: T } | { ok: false; status: number; code: string };

/** Errors do not keep their status across the room object boundary, so results are wrapped. */
export function unwrap<T>(result: RpcResult<T>): T {
  if (!result.ok) throw new HttpError(result.status, result.code);
  return result.value;
}
