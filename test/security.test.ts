import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import worker from '../src/index';
import { beforeAll, describe, expect, it } from 'vitest';
import { totpCode, totpStep } from '../src/auth/totp';
import { Client, PASSWORD, addDocument, makePdf, newFirm, newMember, newRoom, newTeam } from './helpers';

const codeNow = (secret: string, offset = 0) => totpCode(secret, totpStep(Date.now()) + offset);

async function enableTwoStep(client: Client): Promise<string> {
  const { secret, uri } = (await (await client.post('/api/auth/two-step/setup')).json()) as { secret: string; uri: string };
  expect(uri).toContain(`secret=${secret}`);
  const res = await client.post('/api/auth/two-step/enable', { code: await codeNow(secret) });
  expect(res.status).toBe(200);
  return secret;
}

describe('security controls', () => {
  let admin: Client;
  let adminEmail: string;
  let roomId: string;
  let team: string;
  let alice: Awaited<ReturnType<typeof newMember>>;
  let docId: string;

  beforeAll(async () => {
    ({ admin, email: adminEmail } = await newFirm());
    roomId = await newRoom(admin);
    team = await newTeam(admin, roomId, 'Bidder A');
    alice = await newMember(admin, roomId, team, 'Alice');
    docId = await addDocument(admin, roomId, 'Plan.pdf', await makePdf(1));
    await admin.send('PUT', `/api/rooms/${roomId}/grants`, { teamId: team, nodeId: docId, right: 'view' });
  });

  it('sends security headers on API responses, including errors', async () => {
    for (const res of [await admin.get('/api/auth/me'), await new Client().get('/api/auth/me'), await admin.get(`/api/rooms/${roomId}/tree`)]) {
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(res.headers.get('X-Frame-Options')).toBe('DENY');
      expect(res.headers.get('Strict-Transport-Security')).toContain('max-age=');
      expect(res.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    }
  });

  it('ends access on the expiry date and restores it when the date is cleared', async () => {
    const path = `/api/rooms/${roomId}/members/${alice.userId}`;
    expect((await alice.client.get(`/api/rooms/${roomId}/documents/${docId}/pages/1`)).status).toBe(200);
    expect((await admin.send('PATCH', path, { expiresAt: 'soon' })).status).toBe(422);
    expect((await admin.send('PATCH', path, { expiresAt: new Date(Date.now() - 1000).toISOString() })).status).toBe(200);
    const blocked = await alice.client.get(`/api/rooms/${roomId}/documents/${docId}/pages/1`);
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toEqual({ error: 'access_expired' });
    expect((await alice.client.get(`/api/rooms/${roomId}/tree`)).status).toBe(403);
    expect((await alice.client.get(`/api/rooms/${roomId}/me`)).status).toBe(403);

    await admin.send('PATCH', path, { expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    expect((await alice.client.get(`/api/rooms/${roomId}/tree`)).status).toBe(200);
    const members = await admin.json(`/api/rooms/${roomId}/members`);
    expect(members.find((m: any) => m.userId === alice.userId).expiresAt).toMatch(/^20/);
    await admin.send('PATCH', path, { expiresAt: null });
    expect((await admin.json(`/api/rooms/${roomId}/members`)).find((m: any) => m.userId === alice.userId).expiresAt).toBeNull();
  });

  it('will not let an admin expire their own access', async () => {
    const me = await admin.json('/api/auth/me');
    const res = await admin.send('PATCH', `/api/rooms/${roomId}/members/${me.id}`, { expiresAt: new Date(Date.now() + 1000).toISOString() });
    expect(res.status).toBe(409);
  });

  it('refuses an upload that carries a script', async () => {
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.load(await makePdf(1));
    doc.addJavaScript('boot', 'app.alert(1)');
    const id = await addDocument(admin, roomId, 'Scripted.pdf', await doc.save());
    const node = (await admin.json(`/api/rooms/${roomId}/tree`)).find((n: any) => n.id === id);
    expect(node.version).toMatchObject({ status: 'failed', error: 'active_content' });
  });

  describe('two-step sign-in', () => {
    let secret: string;

    it('is off until a code from the app confirms setup', async () => {
      expect((await alice.client.json('/api/auth/me')).twoStep).toBe(false);
      await alice.client.post('/api/auth/two-step/setup');
      expect((await alice.client.post('/api/auth/two-step/enable', { code: '000000' })).status).toBe(422);
      expect((await alice.client.json('/api/auth/me')).twoStep).toBe(false);
      // A password alone still signs in while setup is unconfirmed.
      expect((await new Client().signIn(alice.email)).status).toBe(200);
    });

    it('signs other sessions out when it is turned on', async () => {
      const other = new Client();
      await other.signIn(alice.email);
      secret = await enableTwoStep(alice.client);
      expect((await alice.client.json('/api/auth/me')).twoStep).toBe(true);
      expect((await other.get('/api/auth/me')).status).toBe(401);
    });

    it('then needs the password and a fresh code', async () => {
      const client = new Client();
      const first = await client.signIn(alice.email);
      expect(first.status).toBe(401);
      expect(await first.json()).toEqual({ error: 'two_step_required' });
      expect(client.cookie).toBe('');

      const wrong = await client.post('/api/auth/sign-in', { email: alice.email, password: PASSWORD, code: '000000' });
      expect(wrong.status).toBe(401);
      expect(await wrong.json()).toEqual({ error: 'invalid_code' });

      // The code used to turn it on has been spent.
      const spent = await client.post('/api/auth/sign-in', { email: alice.email, password: PASSWORD, code: await codeNow(secret) });
      expect(spent.status).toBe(401);

      const good = await client.post('/api/auth/sign-in', { email: alice.email, password: PASSWORD, code: await codeNow(secret, 1) });
      expect(good.status).toBe(200);
      expect((await client.get('/api/auth/me')).status).toBe(200);
    });

    it('never asks for a code when the password is wrong', async () => {
      const res = await new Client().post('/api/auth/sign-in', { email: alice.email, password: 'not the password!!' });
      expect(await res.json()).toEqual({ error: 'invalid_credentials' });
    });

    it('lets a room demand it, and keeps out everyone without it', async () => {
      const bob = await newMember(admin, roomId, team, 'Bob');
      // The admin has not turned it on, so may not demand it of others yet.
      const early = await admin.send('PATCH', `/api/rooms/${roomId}`, { requireTwoStep: true });
      expect(early.status).toBe(409);
      expect(await early.json()).toEqual({ error: 'enable_two_step_first' });

      await enableTwoStep(admin);
      expect((await admin.send('PATCH', `/api/rooms/${roomId}`, { requireTwoStep: true })).status).toBe(200);
      expect((await admin.json('/api/rooms')).find((r: any) => r.id === roomId).requireTwoStep).toBe(true);

      const blocked = await bob.client.get(`/api/rooms/${roomId}/tree`);
      expect(blocked.status).toBe(403);
      expect(await blocked.json()).toEqual({ error: 'two_step_required' });
      expect((await bob.client.get(`/api/rooms/${roomId}/documents/${docId}/pages/1`)).status).toBe(403);
      // Bob still sees the room listed, so the app can tell him what to do.
      expect((await bob.client.json('/api/rooms')).map((r: any) => r.id)).toContain(roomId);
      expect((await alice.client.get(`/api/rooms/${roomId}/tree`)).status).toBe(200);

      await enableTwoStep(bob.client);
      expect((await bob.client.get(`/api/rooms/${roomId}/tree`)).status).toBe(200);
      const audit = await admin.get(`/api/rooms/${roomId}/audit?format=csv`);
      expect(await audit.text()).toContain('room.setting');
    });

    it('needs the password and a code to turn off', async () => {
      const res = await alice.client.post('/api/auth/two-step/disable', { password: PASSWORD, code: '000000' });
      expect(res.status).toBe(403);
      expect((await alice.client.post('/api/auth/two-step/disable', { password: 'wrong wrong wrong', code: await codeNow(secret, 1) })).status).toBe(403);
      expect((await alice.client.json('/api/auth/me')).twoStep).toBe(true);
    });

    it('is cleared by a reset link, which is the way back in after losing a phone', async () => {
      const { resetToken } = (await (await admin.post(`/api/rooms/${roomId}/people/${alice.userId}/reset-link`)).json()) as { resetToken: string };
      const client = new Client();
      await client.setPassword(resetToken);
      expect((await client.json('/api/auth/me')).twoStep).toBe(false);
      expect((await new Client().signIn(alice.email)).status).toBe(200);
    });
  });

  describe('security log', () => {
    it('records sign-ins, failures and account changes for the firm admin', async () => {
      await new Client().post('/api/auth/sign-in', { email: alice.email, password: 'definitely wrong pw' });
      const events = await admin.json('/api/security-events');
      const seen = new Set(events.map((e: any) => `${e.email} ${e.event}`));
      expect(seen).toContain(`${alice.email} sign_in`);
      expect(seen).toContain(`${alice.email} sign_in_failed`);
      expect(seen).toContain(`${alice.email} two_step_enabled`);
      expect(seen).toContain(`${alice.email} two_step_failed`);
      expect(seen).toContain(`${alice.email} password_set`);
      expect(seen).toContain(`${alice.email} link_issued`);
      expect(seen).toContain(`${adminEmail} two_step_enabled`);
      expect(events[0].ip).toBe('203.0.113.7');
      const csv = await admin.get('/api/security-events?format=csv');
      expect(csv.headers.get('Content-Type')).toContain('text/csv');
      expect(await csv.text()).toContain('sign_in_failed');
    });

    it('is closed to everyone but firm admins, and to other firms', async () => {
      const guest = new Client();
      await guest.signIn(alice.email);
      expect((await guest.get('/api/security-events')).status).toBe(403);
      const other = await newFirm('Rival');
      const theirs = await other.admin.json('/api/security-events');
      expect(theirs.some((e: any) => e.email === alice.email)).toBe(false);
    });

    it('never stores a password or a code', async () => {
      const { results } = await env.DB.prepare('SELECT detail FROM security_events').all<{ detail: string | null }>();
      expect(results.some((r) => r.detail?.includes(PASSWORD))).toBe(false);
    });
  });

  it('can be switched off for a whole deployment', async () => {
    // Bob has two-step sign-in on, and the room demands it. With the switch off, neither applies.
    const call = async (path: string, init: RequestInit = {}) => {
      const ctx = createExecutionContext();
      const res = await worker.fetch(new Request(`https://hornburg.test${path}`, init), { ...env, TWO_STEP: 'off' } as any, ctx);
      await waitOnExecutionContext(ctx);
      return res;
    };
    expect(await (await call('/api/auth/status')).json()).toMatchObject({ twoStep: false });
    const signIn = await call('/api/auth/sign-in', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: adminEmail, password: PASSWORD }),
    });
    expect(signIn.status).toBe(200);
    const cookie = signIn.headers.get('Set-Cookie')!.split(';')[0];
    const me = (await (await call('/api/auth/me', { headers: { Cookie: cookie } })).json()) as { twoStep: boolean };
    expect(me.twoStep).toBe(false);
    expect((await call('/api/auth/two-step/setup', { method: 'POST', headers: { Cookie: cookie } })).status).toBe(404);
    expect((await call(`/api/rooms/${roomId}/tree`, { headers: { Cookie: cookie } })).status).toBe(200);
  });

  it('ends a session a day after sign-in, however active', async () => {
    const other = await newFirm('Other');
    expect((await other.admin.get('/api/auth/me')).status).toBe(200);
    const me = await other.admin.json('/api/auth/me');
    const t = new Date(Date.now() - 25 * 3_600_000).toISOString();
    await env.DB.prepare('UPDATE sessions SET created_at = ? WHERE user_id = ?').bind(t, me.id).run();
    expect((await other.admin.get('/api/auth/me')).status).toBe(401);
  });
});

describe('many documents at once', () => {
  let admin: Client;
  let roomId: string;
  let team: string;
  let alice: Awaited<ReturnType<typeof newMember>>;
  let open: Uint8Array;
  let folderId: string;

  const unzip = async (res: Response) => {
    const { unzipSync } = await import('fflate');
    return unzipSync(new Uint8Array(await res.arrayBuffer()));
  };

  beforeAll(async () => {
    ({ admin } = await newFirm('Zip'));
    roomId = await newRoom(admin, 'Project Slate');
    team = await newTeam(admin, roomId, 'Bidder A');
    alice = await newMember(admin, roomId, team, 'Alice');
    folderId = ((await (await admin.post(`/api/rooms/${roomId}/folders`, { name: 'Financials' })).json()) as { id: string }).id;
    const secretFolder = ((await (await admin.post(`/api/rooms/${roomId}/folders`, { name: 'Board: papers' })).json()) as { id: string }).id;
    open = await makePdf(2);
    await addDocument(admin, roomId, 'Accounts.pdf', open, folderId);
    const viewOnly = await addDocument(admin, roomId, 'Forecast.pdf', await makePdf(1), folderId);
    await addDocument(admin, roomId, 'Minutes.pdf', await makePdf(1), secretFolder);
    await admin.send('PUT', `/api/rooms/${roomId}/grants`, { teamId: team, nodeId: folderId, right: 'download' });
    await admin.send('PUT', `/api/rooms/${roomId}/grants`, { teamId: team, nodeId: viewOnly, right: 'view' });
  });

  it('gives a team a zip of only what it may download, each copy stamped', async () => {
    const res = await alice.client.get(`/api/rooms/${roomId}/bulk.zip`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/zip');
    const files = await unzip(res);
    expect(Object.keys(files)).toEqual(['1 Financials/1.1 Accounts.pdf']);
    const stamped = files['1 Financials/1.1 Accounts.pdf'];
    expect(new TextDecoder('latin1').decode(stamped.subarray(0, 5))).toBe('%PDF-');
    expect(stamped.byteLength).not.toBe(open.byteLength);
    const audit = await (await admin.get(`/api/rooms/${roomId}/audit?format=csv`)).text();
    expect(audit).toContain('document.download');
  });

  it('refuses when there is nothing the person may download', async () => {
    const other = await newMember(admin, roomId, await newTeam(admin, roomId, 'Bidder B'), 'Bob');
    expect((await other.client.get(`/api/rooms/${roomId}/bulk.zip`)).status).toBe(404);
    expect((await other.client.get(`/api/rooms/${roomId}/bulk.zip?folderId=${folderId}`)).status).toBe(404);
  });

  it('gives the firm admin an archive of originals, index and audit trail', async () => {
    expect((await alice.client.get(`/api/rooms/${roomId}/archive.zip`)).status).toBe(403);
    const files = await unzip(await admin.get(`/api/rooms/${roomId}/archive.zip`));
    expect(Object.keys(files).sort()).toEqual([
      'audit-trail.csv',
      'document-index.csv',
      'documents/1 Financials/1.1 Accounts.pdf',
      'documents/1 Financials/1.2 Forecast.pdf',
      'documents/2 Board_ papers/2.1 Minutes.pdf',
    ]);
    expect([...files['documents/1 Financials/1.1 Accounts.pdf']]).toEqual([...open]);
    expect(new TextDecoder().decode(files['audit-trail.csv'])).toContain('document.upload');
  });

  it('erases only an archived room, only for a firm admin who types its name', async () => {
    expect((await alice.client.post(`/api/rooms/${roomId}/erase`, { confirm: 'Project Slate' })).status).toBe(403);
    const early = await admin.post(`/api/rooms/${roomId}/erase`, { confirm: 'Project Slate' });
    expect(await early.json()).toEqual({ error: 'archive_first' });
    await admin.post(`/api/rooms/${roomId}/status`, { status: 'archived' });
    expect((await admin.post(`/api/rooms/${roomId}/erase`, { confirm: 'project slate' })).status).toBe(422);
    expect((await env.FILES.list({ prefix: `rooms/${roomId}/` })).objects.length).toBeGreaterThan(0);

    const res = await admin.post(`/api/rooms/${roomId}/erase`, { confirm: 'Project Slate' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ erased: true, name: 'Project Slate' });
    expect((await env.FILES.list({ prefix: `rooms/${roomId}/` })).objects).toEqual([]);
    expect((await admin.get(`/api/rooms/${roomId}/tree`)).status).toBe(404);
    expect((await admin.json('/api/rooms')).some((r: any) => r.id === roomId)).toBe(false);
    const log = await admin.json('/api/security-events');
    expect(log.some((e: any) => e.event === 'room_erased' && e.detail.includes('Project Slate'))).toBe(true);
  });
});
