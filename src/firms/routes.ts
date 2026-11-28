import { Hono } from 'hono';
import { type AppEnv, createLink, requireFirmAdmin, requireRoom, requireUser, unwrap } from '../auth/core';
import { logEvent } from '../auth/events';
import { cleanEmail } from '../auth/routes';
import { type Role, type RoomStatus, twoStepOn } from '../env';
import { HttpError, cleanName, csvResponse, newId, now } from '../util';

export const firms = new Hono<AppEnv>();

interface UserRow {
  id: string;
  firm_id: string | null;
  email: string;
  name: string;
  password_hash: string | null;
  is_firm_admin: number;
  disabled: number;
  created_by_firm?: string | null;
}

const subject = (u: UserRow) => ({ id: u.id, email: u.email, firmId: u.firm_id ?? u.created_by_firm ?? null });

/**
 * Whoever holds a person's invite or reset link can sign in as them. A firm
 * may therefore only issue one for its own staff, or for a guest who belongs
 * to no other firm's room. Otherwise one firm could read another firm's rooms.
 */
async function firmMayIssueLinkFor(db: D1Database, firmId: string, user: UserRow): Promise<boolean> {
  if (user.firm_id) return user.firm_id === firmId;
  const elsewhere = await db
    .prepare(
      'SELECT COUNT(*) AS c FROM room_members m JOIN rooms r ON r.id = m.room_id WHERE m.user_id = ? AND r.firm_id != ?',
    )
    .bind(user.id, firmId)
    .first<{ c: number }>();
  return !elsewhere?.c;
}

// ---- rooms ---------------------------------------------------------------

firms.get('/rooms', requireUser, async (c) => {
  const user = c.get('user');
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.name, r.status, r.created_at AS createdAt, r.idle_timeout_minutes AS idleTimeoutMinutes,
            r.require_two_step AS requireTwoStep
       FROM rooms r
      WHERE (r.firm_id = ?1 AND ?2 = 1)
         OR (r.status != 'archived' AND EXISTS (SELECT 1 FROM room_members m WHERE m.room_id = r.id AND m.user_id = ?3))
      ORDER BY r.created_at DESC`,
  )
    .bind(user.firmId, user.isFirmAdmin ? 1 : 0, user.id)
    .all<Record<string, unknown>>();
  return c.json(results.map((r) => ({ ...r, requireTwoStep: twoStepOn(c.env) && !!r.requireTwoStep })));
});

firms.post('/rooms', requireUser, requireFirmAdmin, async (c) => {
  const user = c.get('user');
  const name = cleanName((await c.req.json<{ name?: string }>()).name, 200);
  const id = newId();
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO rooms (id, firm_id, name, created_at) VALUES (?, ?, ?, ?)').bind(id, user.firmId, name, now()),
    c.env.DB.prepare('INSERT INTO room_members (room_id, user_id) VALUES (?, ?)').bind(id, user.id),
  ]);
  const stub = c.env.ROOM.get(c.env.ROOM.idFromName(id));
  unwrap(
    await stub.init(
      {
        userId: user.id,
        email: user.email,
        name: user.name,
        ip: c.req.header('CF-Connecting-IP') ?? 'unknown',
        userAgent: (c.req.header('User-Agent') ?? '').slice(0, 300),
        firmAdmin: true,
      },
      { roomId: id, name },
    ),
  );
  return c.json({ id }, 201);
});

firms.patch('/rooms/:roomId', requireUser, requireRoom, async (c) => {
  const body = await c.req.json<{ name?: string; idleTimeoutMinutes?: number; requireTwoStep?: boolean }>();
  const room = c.get('room');
  unwrap(await c.get('stub').check(c.get('actor'), 'admin'));
  if (body.name !== undefined) {
    const name = cleanName(body.name, 200);
    unwrap(await c.get('stub').rename(c.get('actor'), name));
    await c.env.DB.prepare('UPDATE rooms SET name = ? WHERE id = ?').bind(name, room.id).run();
  }
  if (body.idleTimeoutMinutes !== undefined) {
    const minutes = Number(body.idleTimeoutMinutes);
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 720) throw new HttpError(422, 'invalid_timeout');
    unwrap(await c.get('stub').noteSetting(c.get('actor'), 'idleTimeoutMinutes', minutes));
    await c.env.DB.prepare('UPDATE rooms SET idle_timeout_minutes = ? WHERE id = ?').bind(minutes, room.id).run();
  }
  if (body.requireTwoStep !== undefined) {
    if (typeof body.requireTwoStep !== 'boolean') throw new HttpError(422, 'invalid_setting');
    if (!twoStepOn(c.env)) throw new HttpError(409, 'two_step_off');
    // Otherwise the admin would lock themselves out of the room with this very change.
    if (body.requireTwoStep && !c.get('user').twoStep) throw new HttpError(409, 'enable_two_step_first');
    unwrap(await c.get('stub').noteSetting(c.get('actor'), 'requireTwoStep', body.requireTwoStep));
    await c.env.DB.prepare('UPDATE rooms SET require_two_step = ? WHERE id = ?').bind(body.requireTwoStep ? 1 : 0, room.id).run();
  }
  return c.json({ ok: true });
});

/** Freeze, reopen or archive. Only an admin of the owning firm may do this. */
firms.post('/rooms/:roomId/status', requireUser, requireRoom, async (c) => {
  const { status } = await c.req.json<{ status?: RoomStatus }>();
  if (status !== 'active' && status !== 'frozen' && status !== 'archived') throw new HttpError(422, 'invalid_status');
  unwrap(await c.get('stub').setStatus(c.get('actor'), status));
  await c.env.DB.prepare('UPDATE rooms SET status = ? WHERE id = ?').bind(status, c.get('room').id).run();
  return c.json({ ok: true });
});

// ---- people in a room ----------------------------------------------------

firms.post('/rooms/:roomId/people', requireUser, requireRoom, async (c) => {
  const body = await c.req.json<{ email?: string; name?: string; role?: Role; teamId?: string | null }>();
  const email = cleanEmail(body.email);
  const role: Role = body.role === 'room_admin' ? 'room_admin' : 'member';
  const room = c.get('room');
  const actor = c.get('actor');
  const stub = c.get('stub');
  // Prove the caller administers this room before anything is created.
  unwrap(await stub.check(actor, 'admin'));

  let user = await c.env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<UserRow>();
  const existed = !!user;
  if (!user) {
    const id = newId();
    const name = cleanName(body.name, 120);
    await c.env.DB.prepare(
      'INSERT INTO users (id, firm_id, email, name, created_by_firm, created_at) VALUES (?, NULL, ?, ?, ?, ?)',
    )
      .bind(id, email, name, room.firmId, now())
      .run();
    user = { id, firm_id: null, email, name, password_hash: null, is_firm_admin: 0, disabled: 0, created_by_firm: room.firmId };
    await logEvent(c, 'person_added', subject(user), `guest, by ${actor.email}`);
  }
  unwrap(await stub.addMember(actor, { userId: user.id, email: user.email, name: user.name, role, teamId: body.teamId ?? null }));
  await c.env.DB.prepare('INSERT OR IGNORE INTO room_members (room_id, user_id) VALUES (?, ?)').bind(room.id, user.id).run();

  let inviteToken: string | null = null;
  const guestOrOwnAdmin = !user.firm_id || actor.firmAdmin;
  if (!user.password_hash && guestOrOwnAdmin && (await firmMayIssueLinkFor(c.env.DB, room.firmId, user))) {
    inviteToken = await createLink(c.env.DB, user.id, 'invite');
    await stub.noteLink(actor, user.id, 'invite');
    await logEvent(c, 'link_issued', subject(user), `invite, by ${actor.email}`);
  }
  return c.json({ userId: user.id, existed, inviteToken }, 201);
});

/** A fresh invite link for someone who has not set a password yet. */
firms.post('/rooms/:roomId/people/:userId/invite-link', requireUser, requireRoom, async (c) => {
  const room = c.get('room');
  const actor = c.get('actor');
  unwrap(await c.get('stub').check(actor, 'admin'));
  const user = await c.env.DB.prepare(
    'SELECT u.* FROM users u JOIN room_members m ON m.user_id = u.id WHERE u.id = ? AND m.room_id = ?',
  )
    .bind(c.req.param('userId'), room.id)
    .first<UserRow>();
  if (!user) throw new HttpError(404, 'not_found');
  if (user.password_hash) throw new HttpError(409, 'already_has_password');
  if ((user.firm_id && !actor.firmAdmin) || !(await firmMayIssueLinkFor(c.env.DB, room.firmId, user)))
    throw new HttpError(409, 'account_shared_with_another_firm');
  const inviteToken = await createLink(c.env.DB, user.id, 'invite');
  await c.get('stub').noteLink(actor, user.id, 'invite');
  await logEvent(c, 'link_issued', subject(user), `invite, by ${actor.email}`);
  return c.json({ inviteToken });
});

/** A password reset link. Firm admins only, because the link signs in as that person. */
firms.post('/rooms/:roomId/people/:userId/reset-link', requireUser, requireRoom, async (c) => {
  const room = c.get('room');
  const actor = c.get('actor');
  if (!actor.firmAdmin) throw new HttpError(403, 'forbidden');
  const user = await c.env.DB.prepare(
    'SELECT u.* FROM users u JOIN room_members m ON m.user_id = u.id WHERE u.id = ? AND m.room_id = ?',
  )
    .bind(c.req.param('userId'), room.id)
    .first<UserRow>();
  if (!user) throw new HttpError(404, 'not_found');
  if (!(await firmMayIssueLinkFor(c.env.DB, room.firmId, user)))
    throw new HttpError(409, 'account_shared_with_another_firm');
  const resetToken = await createLink(c.env.DB, user.id, 'reset');
  await c.get('stub').noteLink(actor, user.id, 'reset');
  await logEvent(c, 'link_issued', subject(user), `reset, by ${actor.email}`);
  return c.json({ resetToken });
});

// ---- the firm's own staff ------------------------------------------------

firms.get('/people', requireUser, requireFirmAdmin, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, email, name, is_firm_admin AS isFirmAdmin, disabled,
            password_hash IS NOT NULL AS hasPassword, created_at AS createdAt
       FROM users WHERE firm_id = ? ORDER BY created_at`,
  )
    .bind(c.get('user').firmId)
    .all<Record<string, unknown>>();
  return c.json(results.map((u) => ({ ...u, isFirmAdmin: !!u.isFirmAdmin, disabled: !!u.disabled, hasPassword: !!u.hasPassword })));
});

firms.post('/people', requireUser, requireFirmAdmin, async (c) => {
  const body = await c.req.json<{ email?: string; name?: string; isFirmAdmin?: boolean }>();
  const email = cleanEmail(body.email);
  const name = cleanName(body.name, 120);
  const firmId = c.get('user').firmId!;
  const existing = await c.env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
  if (existing) throw new HttpError(409, 'email_in_use');
  const id = newId();
  await c.env.DB.prepare(
    'INSERT INTO users (id, firm_id, email, name, is_firm_admin, created_by_firm, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(id, firmId, email, name, body.isFirmAdmin ? 1 : 0, firmId, now())
    .run();
  const by = c.get('user').email;
  await logEvent(c, 'person_added', { id, email, firmId }, `${body.isFirmAdmin ? 'firm admin' : 'staff'}, by ${by}`);
  await logEvent(c, 'link_issued', { id, email, firmId }, `invite, by ${by}`);
  return c.json({ userId: id, inviteToken: await createLink(c.env.DB, id, 'invite') }, 201);
});

const ownStaff = async (c: { env: AppEnv['Bindings'] }, firmId: string, userId: string): Promise<UserRow> => {
  const user = await c.env.DB.prepare('SELECT * FROM users WHERE id = ? AND firm_id = ?').bind(userId, firmId).first<UserRow>();
  if (!user) throw new HttpError(404, 'not_found');
  return user;
};

firms.post('/people/:userId/link', requireUser, requireFirmAdmin, async (c) => {
  const user = await ownStaff(c, c.get('user').firmId!, c.req.param('userId'));
  const kind = user.password_hash ? 'reset' : 'invite';
  await logEvent(c, 'link_issued', subject(user), `${kind}, by ${c.get('user').email}`);
  return c.json({ kind, token: await createLink(c.env.DB, user.id, kind) });
});

for (const verb of ['disable', 'enable'] as const) {
  firms.post(`/people/:userId/${verb}`, requireUser, requireFirmAdmin, async (c) => {
    const me = c.get('user');
    const user = await ownStaff(c, me.firmId!, c.req.param('userId'));
    if (user.id === me.id) throw new HttpError(409, 'cannot_disable_self');
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE users SET disabled = ? WHERE id = ?').bind(verb === 'disable' ? 1 : 0, user.id),
      // Disabling takes effect at once: every live session ends.
      c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND ?2 = 1').bind(user.id, verb === 'disable' ? 1 : 0),
    ]);
    await logEvent(c, verb === 'disable' ? 'person_disabled' : 'person_enabled', subject(user), `by ${me.email}`);
    return c.json({ ok: true });
  });
}

// ---- security log ---------------------------------------------------------

/** Sign-ins, failures and account changes for this firm's staff and the guests it invited. */
firms.get('/security-events', requireUser, requireFirmAdmin, async (c) => {
  const csv = c.req.query('format') === 'csv';
  const { results } = await c.env.DB.prepare(
    `SELECT id, at, email, event, detail, ip, user_agent AS userAgent
       FROM security_events WHERE firm_id = ? ORDER BY id DESC LIMIT ?`,
  )
    .bind(c.get('user').firmId, csv ? 50000 : 500)
    .all<{ id: number; at: string; email: string; event: string; detail: string | null; ip: string; userAgent: string }>();
  if (!csv) return c.json(results);
  return csvResponse('security-log.csv', [
    ['Time (UTC)', 'Person', 'Event', 'Detail', 'IP address', 'Browser'],
    ...results.map((r) => [r.at, r.email, r.event, r.detail, r.ip, r.userAgent]),
  ]);
});

