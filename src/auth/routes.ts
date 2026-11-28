import { Hono } from 'hono';
import { twoStepOn } from '../env';
import { HttpError, cleanName, newId, now } from '../util';
import { type AppEnv, createLink, endSession, redeemLink, requireUser, startSession } from './core';
import { type Subject, logEvent } from './events';
import { DUMMY_HASH, hashPassword, verifyPassword } from './password';
import { matchTotp, newTotpSecret, totpUri } from './totp';

const MIN_PASSWORD = 12;
const MAX_PASSWORD = 200;
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60 * 1000;

export function cleanEmail(value: unknown): string {
  if (typeof value !== 'string') throw new HttpError(422, 'invalid_email');
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(422, 'invalid_email');
  return email;
}

function checkPassword(value: unknown): string {
  if (typeof value !== 'string' || value.length < MIN_PASSWORD) throw new HttpError(422, 'password_too_short');
  if (value.length > MAX_PASSWORD) throw new HttpError(422, 'password_too_long');
  return value;
}

interface AccountRow {
  id: string;
  email: string;
  firm_id: string | null;
  created_by_firm: string | null;
  password_hash: string | null;
  disabled: number;
  failed_attempts: number;
  locked_until: string | null;
  totp_secret: string | null;
  totp_enabled_at: string | null;
  totp_last_step: number;
}

const ACCOUNT_COLUMNS =
  'id, email, firm_id, created_by_firm, password_hash, disabled, failed_attempts, locked_until, totp_secret, totp_enabled_at, totp_last_step';

const subject = (u: { id: string; email: string; firm_id: string | null; created_by_firm: string | null }): Subject => ({
  id: u.id,
  email: u.email,
  firmId: u.firm_id ?? u.created_by_firm,
});

/** Counts a wrong password or wrong code. The fifth in a row locks the account for 15 minutes. */
async function countFailure(db: D1Database, user: AccountRow): Promise<boolean> {
  const failures = user.failed_attempts + 1;
  const lock = failures >= MAX_FAILURES;
  await db
    .prepare('UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?')
    .bind(lock ? 0 : failures, lock ? new Date(Date.now() + LOCK_MS).toISOString() : null, user.id)
    .run();
  return lock;
}

/** Accepts a code once: the stored step only ever moves forward. */
async function acceptCode(db: D1Database, user: AccountRow, code: unknown): Promise<boolean> {
  if (!user.totp_secret) return false;
  const step = await matchTotp(user.totp_secret, code, user.totp_last_step);
  if (step === null) return false;
  const claimed = await db
    .prepare('UPDATE users SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?')
    .bind(step, user.id, step)
    .run();
  return claimed.meta.changes === 1;
}

export const auth = new Hono<AppEnv>();

/** Creates the first firm and its admin. Works only while no firm exists. */
auth.post('/bootstrap', async (c) => {
  const body = await c.req.json<{ firmName?: string; email?: string; name?: string; token?: string }>();
  if (c.env.BOOTSTRAP_TOKEN && body.token !== c.env.BOOTSTRAP_TOKEN) throw new HttpError(403, 'forbidden');
  const firmName = cleanName(body.firmName);
  const email = cleanEmail(body.email);
  const name = cleanName(body.name);
  const firmId = newId();
  const userId = newId();
  // The WHERE NOT EXISTS makes "only once" hold even for two simultaneous calls.
  const [firm] = await c.env.DB.batch([
    c.env.DB.prepare(
      'INSERT INTO firms (id, name, created_at) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM firms)',
    ).bind(firmId, firmName, now()),
    c.env.DB.prepare(
      `INSERT INTO users (id, firm_id, email, name, is_firm_admin, created_by_firm, created_at)
       SELECT ?, ?, ?, ?, 1, ?, ? WHERE EXISTS (SELECT 1 FROM firms WHERE id = ?)`,
    ).bind(userId, firmId, email, name, firmId, now(), firmId),
  ]);
  if (!firm.meta.changes) throw new HttpError(409, 'already_set_up');
  await logEvent(c, 'person_added', { id: userId, email, firmId }, 'first admin');
  return c.json({ firmId, userId, inviteToken: await createLink(c.env.DB, userId, 'invite') }, 201);
});

auth.get('/status', async (c) => {
  const row = await c.env.DB.prepare('SELECT 1 AS x FROM firms LIMIT 1').first();
  return c.json({ setUp: !!row, twoStep: twoStepOn(c.env) });
});

auth.post('/set-password', async (c) => {
  const body = await c.req.json<{ token?: string; password?: string }>();
  const password = checkPassword(body.password);
  if (typeof body.token !== 'string') throw new HttpError(410, 'link_invalid');
  const link = await redeemLink(c.env.DB, body.token);
  if (!link) throw new HttpError(410, 'link_invalid');
  await c.env.DB.batch([
    // A link is a full reset: it also clears two-step sign-in, which is how
    // someone who has lost their phone gets back in.
    c.env.DB.prepare(
      `UPDATE users SET password_hash = ?, failed_attempts = 0, locked_until = NULL,
              totp_secret = NULL, totp_enabled_at = NULL, totp_last_step = 0 WHERE id = ?`,
    ).bind(await hashPassword(password), link.userId),
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(link.userId),
    c.env.DB.prepare('DELETE FROM links WHERE user_id = ? AND used_at IS NULL').bind(link.userId),
  ]);
  const user = await c.env.DB.prepare('SELECT id, email, firm_id, created_by_firm, disabled FROM users WHERE id = ?')
    .bind(link.userId)
    .first<{ id: string; email: string; firm_id: string | null; created_by_firm: string | null; disabled: number }>();
  if (user) await logEvent(c, 'password_set', subject(user), link.kind);
  if (user && !user.disabled) await startSession(c, link.userId);
  return c.json({ ok: true });
});

auth.post('/sign-in', async (c) => {
  const body = await c.req.json<{ email?: string; password?: string; code?: string }>();
  const bad = new HttpError(401, 'invalid_credentials');
  if (typeof body.email !== 'string' || typeof body.password !== 'string') throw bad;
  const email = body.email.trim();
  const user = await c.env.DB.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM users WHERE email = ?`).bind(email).first<AccountRow>();
  if (!user || !user.password_hash || user.disabled) {
    await verifyPassword(body.password, DUMMY_HASH);
    await logEvent(c, 'sign_in_failed', user ? subject(user) : { id: null, email, firmId: null }, user ? 'not active' : 'unknown email');
    throw bad;
  }
  if (user.locked_until && Date.parse(user.locked_until) > Date.now()) {
    await logEvent(c, 'sign_in_failed', subject(user), 'locked');
    throw new HttpError(423, 'locked');
  }
  if (!(await verifyPassword(body.password, user.password_hash))) {
    const locked = await countFailure(c.env.DB, user);
    await logEvent(c, locked ? 'sign_in_locked' : 'sign_in_failed', subject(user), 'wrong password');
    throw bad;
  }
  const needsCode = twoStepOn(c.env) && !!user.totp_enabled_at;
  if (needsCode) {
    // Asking for the code is not a failure; sending a wrong one is.
    if (body.code === undefined || body.code === '') throw new HttpError(401, 'two_step_required');
    if (!(await acceptCode(c.env.DB, user, body.code))) {
      const locked = await countFailure(c.env.DB, user);
      await logEvent(c, locked ? 'sign_in_locked' : 'two_step_failed', subject(user), 'wrong code');
      throw new HttpError(401, 'invalid_code');
    }
  }
  await c.env.DB.prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?')
    .bind(user.id)
    .run();
  await startSession(c, user.id);
  await logEvent(c, 'sign_in', subject(user), needsCode ? 'password and code' : 'password');
  return c.json({ ok: true });
});

auth.post('/sign-out', async (c) => {
  await endSession(c);
  return c.json({ ok: true });
});

auth.get('/me', requireUser, async (c) => {
  const { logFirmId: _hidden, ...user } = c.get('user');
  const firm = user.firmId
    ? await c.env.DB.prepare('SELECT name FROM firms WHERE id = ?').bind(user.firmId).first<{ name: string }>()
    : null;
  return c.json({ ...user, firmName: firm?.name ?? null });
});

auth.post('/change-password', requireUser, async (c) => {
  const body = await c.req.json<{ current?: string; password?: string }>();
  const password = checkPassword(body.password);
  const user = c.get('user');
  const row = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ?')
    .bind(user.id)
    .first<{ password_hash: string | null }>();
  if (!row?.password_hash || typeof body.current !== 'string' || !(await verifyPassword(body.current, row.password_hash)))
    throw new HttpError(403, 'wrong_password');
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(password), user.id),
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(user.id, c.get('sessionId')),
  ]);
  await logEvent(c, 'password_changed', { id: user.id, email: user.email, firmId: user.logFirmId });
  return c.json({ ok: true });
});

// ---- two-step sign-in ------------------------------------------------------

// The whole feature can be switched off for a deployment (TWO_STEP in wrangler.jsonc).
auth.use('/two-step/*', async (c, next) => {
  if (!twoStepOn(c.env)) throw new HttpError(404, 'two_step_off');
  await next();
});

/** Starts setup: returns a new secret to put in an authenticator app. Not active until confirmed. */
auth.post('/two-step/setup', requireUser, async (c) => {
  const user = c.get('user');
  if (user.twoStep) throw new HttpError(409, 'already_enabled');
  const secret = newTotpSecret();
  await c.env.DB.prepare('UPDATE users SET totp_secret = ?, totp_last_step = 0 WHERE id = ? AND totp_enabled_at IS NULL')
    .bind(secret, user.id)
    .run();
  return c.json({ secret, uri: totpUri(secret, user.email) });
});

/** Confirms setup with a code from the app, which proves the secret was saved correctly. */
auth.post('/two-step/enable', requireUser, async (c) => {
  const user = c.get('user');
  const { code } = await c.req.json<{ code?: string }>();
  const row = await c.env.DB.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM users WHERE id = ?`).bind(user.id).first<AccountRow>();
  if (!row) throw new HttpError(401, 'not_signed_in');
  if (row.totp_enabled_at) throw new HttpError(409, 'already_enabled');
  if (!row.totp_secret) throw new HttpError(409, 'setup_not_started');
  if (!(await acceptCode(c.env.DB, row, code))) throw new HttpError(422, 'invalid_code');
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE users SET totp_enabled_at = ? WHERE id = ?').bind(now(), user.id),
    // Anyone else signed in as this person got in with the password alone.
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(user.id, c.get('sessionId')),
  ]);
  await logEvent(c, 'two_step_enabled', { id: user.id, email: user.email, firmId: user.logFirmId });
  return c.json({ ok: true });
});

/** Turning it off needs the password and a current code, so a borrowed session cannot do it. */
auth.post('/two-step/disable', requireUser, async (c) => {
  const user = c.get('user');
  const body = await c.req.json<{ password?: string; code?: string }>();
  const row = await c.env.DB.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM users WHERE id = ?`).bind(user.id).first<AccountRow>();
  if (!row?.totp_enabled_at) throw new HttpError(409, 'not_enabled');
  if (row.locked_until && Date.parse(row.locked_until) > Date.now()) throw new HttpError(423, 'locked');
  const passwordOk =
    typeof body.password === 'string' && !!row.password_hash && (await verifyPassword(body.password, row.password_hash));
  if (!passwordOk || !(await acceptCode(c.env.DB, row, body.code))) {
    await countFailure(c.env.DB, row);
    throw new HttpError(403, passwordOk ? 'invalid_code' : 'wrong_password');
  }
  await c.env.DB.prepare(
    'UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_step = 0, failed_attempts = 0 WHERE id = ?',
  )
    .bind(user.id)
    .run();
  await logEvent(c, 'two_step_disabled', { id: user.id, email: user.email, firmId: user.logFirmId });
  return c.json({ ok: true });
});
