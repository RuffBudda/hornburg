import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { originalKey, pageKey } from '../src/pdf/split';
import { Client, addDocument, makePdf, newFirm, newMember, newRoom, newTeam, processUploads } from './helpers';

const isPdf = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes.subarray(0, 5)) === '%PDF-';
const body = async (res: Response) => new Uint8Array(await res.arrayBuffer());

describe('a deal from start to finish', () => {
  let admin: Client;
  let roomId: string;
  let teamA: string;
  let teamB: string;
  let alice: Awaited<ReturnType<typeof newMember>>;
  let bob: Awaited<ReturnType<typeof newMember>>;
  let folderId: string;
  let docId: string;
  let original: Uint8Array;

  beforeAll(async () => {
    ({ admin } = await newFirm());
    roomId = await newRoom(admin);
    teamA = await newTeam(admin, roomId, 'Bidder A');
    teamB = await newTeam(admin, roomId, 'Bidder B');
    alice = await newMember(admin, roomId, teamA, 'Alice');
    bob = await newMember(admin, roomId, teamB, 'Bob');
    const folder = await admin.post(`/api/rooms/${roomId}/folders`, { name: 'Financials' });
    folderId = ((await folder.json()) as { id: string }).id;
    original = await makePdf(3);
    docId = await addDocument(admin, roomId, 'Accounts 2025.pdf', original, folderId);
  });

  it('splits an upload into pages', async () => {
    expect(await env.FILES.head(originalKey(roomId, docId, 1))).not.toBeNull();
    for (const page of [1, 2, 3]) expect(await env.FILES.head(pageKey(roomId, docId, 1, page))).not.toBeNull();
    const tree = await admin.json(`/api/rooms/${roomId}/tree`);
    const doc = tree.find((n: any) => n.id === docId);
    expect(doc.index).toBe('1.1');
    expect(doc.version).toMatchObject({ n: 1, pages: 3, status: 'ready' });
  });

  it('shows a team nothing until it is granted a right', async () => {
    expect(await alice.client.json(`/api/rooms/${roomId}/tree`)).toEqual([]);
    expect((await alice.client.get(`/api/rooms/${roomId}/documents/${docId}/pages/1`)).status).toBe(404);
  });

  it('serves a stamped page to a team with the view right, and nothing more', async () => {
    await admin.send('PUT', `/api/rooms/${roomId}/grants`, { teamId: teamA, nodeId: folderId, right: 'view' });
    const tree = await alice.client.json(`/api/rooms/${roomId}/tree`);
    expect(tree.map((n: any) => [n.index, n.name, n.right])).toEqual([
      ['1', 'Financials', 'view'],
      ['1.1', 'Accounts 2025.pdf', 'view'],
    ]);

    const page = await alice.client.get(`/api/rooms/${roomId}/documents/${docId}/pages/1`);
    expect(page.status).toBe(200);
    expect(page.headers.get('Cache-Control')).toBe('no-store');
    const stamped = await body(page);
    expect(isPdf(stamped)).toBe(true);
    const stored = new Uint8Array(await (await env.FILES.get(pageKey(roomId, docId, 1, 1)))!.arrayBuffer());
    expect(stamped.byteLength).toBeGreaterThan(stored.byteLength);

    expect((await alice.client.get(`/api/rooms/${roomId}/documents/${docId}/download`)).status).toBe(403);
    expect((await alice.client.get(`/api/rooms/${roomId}/documents/${docId}/original`)).status).toBe(403);
    expect((await alice.client.get(`/api/rooms/${roomId}/documents/${docId}/pages/4`)).status).toBe(404);
    // The other team still sees nothing at all.
    expect(await bob.client.json(`/api/rooms/${roomId}/tree`)).toEqual([]);
    expect((await bob.client.get(`/api/rooms/${roomId}/documents/${docId}/pages/1`)).status).toBe(404);
  });

  it('gives the original only to a team with the original right', async () => {
    await admin.send('PUT', `/api/rooms/${roomId}/grants`, { teamId: teamB, nodeId: docId, right: 'download' });
    const download = await bob.client.get(`/api/rooms/${roomId}/documents/${docId}/download`);
    expect(download.status).toBe(200);
    const stamped = await body(download);
    expect(isPdf(stamped)).toBe(true);
    expect(stamped).not.toEqual(original);
    expect((await bob.client.get(`/api/rooms/${roomId}/documents/${docId}/original`)).status).toBe(403);

    await admin.send('PUT', `/api/rooms/${roomId}/grants`, { teamId: teamB, nodeId: docId, right: 'original' });
    const raw = await bob.client.get(`/api/rooms/${roomId}/documents/${docId}/original`);
    expect(await body(raw)).toEqual(original);
  });

  it('lets an admin see the room exactly as a team does', async () => {
    const asA = await admin.json(`/api/rooms/${roomId}/tree?viewAs=${teamA}`);
    expect(asA).toEqual(await alice.client.json(`/api/rooms/${roomId}/tree`));
    expect((await alice.client.get(`/api/rooms/${roomId}/tree?viewAs=${teamB}`)).status).toBe(403);
  });

  it('keeps teams and admin tools away from team members', async () => {
    for (const path of ['teams', 'members', 'audit', 'grants', 'watermark', 'reports/activity']) {
      expect((await alice.client.get(`/api/rooms/${roomId}/${path}`)).status, path).toBe(403);
    }
    expect((await alice.client.post(`/api/rooms/${roomId}/folders`, { name: 'x' })).status).toBe(403);
    expect((await alice.client.upload(roomId, 'x.pdf', original)).status).toBe(403);
    const grant = await alice.client.send('PUT', `/api/rooms/${roomId}/grants`, { teamId: teamA, nodeId: docId, right: 'original' });
    expect(grant.status).toBe(403);
  });

  it('records every view and download in the audit trail', async () => {
    const audit = await admin.json(`/api/rooms/${roomId}/audit?limit=500`);
    const actions = audit.map((a: any) => a.action);
    for (const action of ['room.create', 'team.create', 'member.add', 'folder.create', 'document.upload', 'grant.set', 'document.view', 'document.download', 'document.original'])
      expect(actions, action).toContain(action);
    const view = audit.find((a: any) => a.action === 'document.view');
    expect(view).toMatchObject({ email: alice.email, ip: '203.0.113.7', targetId: docId });
  });

  it('refuses files that are not usable PDFs', async () => {
    const notPdf = await admin.upload(roomId, 'fake.pdf', new TextEncoder().encode('hello'));
    expect(notPdf.status).toBe(422);
    expect(await notPdf.json()).toEqual({ error: 'not_pdf' });

    const broken = new TextEncoder().encode('%PDF-1.7\nthis is not really a pdf');
    const res = await admin.upload(roomId, 'broken.pdf', broken);
    expect(res.status).toBe(201);
    const { id, n } = (await res.json()) as { id: string; n: number };
    await processUploads([{ roomId, docId: id, n }]);
    const tree = await admin.json(`/api/rooms/${roomId}/tree`);
    expect(tree.find((x: any) => x.id === id).version.status).toBe('failed');
    await admin.send('PUT', `/api/rooms/${roomId}/grants`, { teamId: teamA, nodeId: id, right: 'view' });
    const seen = await alice.client.json(`/api/rooms/${roomId}/tree`);
    expect(seen.find((x: any) => x.id === id)).toBeUndefined();
  });

  it('hides a disabled folder and refuses a move into itself', async () => {
    const sub = await admin.post(`/api/rooms/${roomId}/folders`, { name: 'Sub', parentId: folderId });
    const subId = ((await sub.json()) as { id: string }).id;
    const move = await admin.post(`/api/rooms/${roomId}/nodes/${folderId}/move`, { parentId: subId });
    expect(move.status).toBe(409);

    await admin.post(`/api/rooms/${roomId}/nodes/${folderId}/disable`);
    expect(await alice.client.json(`/api/rooms/${roomId}/tree`)).toEqual([]);
    expect((await alice.client.get(`/api/rooms/${roomId}/documents/${docId}/pages/1`)).status).toBe(404);
    await admin.post(`/api/rooms/${roomId}/nodes/${folderId}/enable`);
    expect((await alice.client.get(`/api/rooms/${roomId}/documents/${docId}/pages/1`)).status).toBe(200);
  });

  it('runs a question from asked to disclosed without leaking it to another team', async () => {
    const asked = await alice.client.post(`/api/rooms/${roomId}/qa`, { subject: 'Revenue', body: 'What drove Q3?', docId });
    expect(asked.status).toBe(201);
    const { id } = (await asked.json()) as { id: string };
    expect((await bob.client.json(`/api/rooms/${roomId}/qa`)).questions).toEqual([]);
    expect((await admin.post(`/api/rooms/${roomId}/qa`, { subject: 's', body: 'b' })).status).toBe(403);

    await admin.post(`/api/rooms/${roomId}/qa/${id}/answer`, { body: 'A new contract.' });
    let mine = (await alice.client.json(`/api/rooms/${roomId}/qa`)).questions[0];
    expect(mine).toMatchObject({ status: 'open', answer: null });

    await admin.post(`/api/rooms/${roomId}/qa/${id}/disclose`, { scope: 'team' });
    mine = (await alice.client.json(`/api/rooms/${roomId}/qa`)).questions[0];
    expect(mine).toMatchObject({ status: 'answered', answer: 'A new contract.', mine: true });
    expect((await bob.client.json(`/api/rooms/${roomId}/qa`)).questions).toEqual([]);

    await admin.post(`/api/rooms/${roomId}/qa/${id}/disclose`, { scope: 'all' });
    const theirs = (await bob.client.json(`/api/rooms/${roomId}/qa`)).questions[0];
    expect(theirs).toMatchObject({ answer: 'A new contract.', mine: false, askedByName: null, docId: null });
  });

  it('requires terms to be accepted before anything else', async () => {
    await admin.send('PATCH', `/api/rooms/${roomId}/teams/${teamA}`, { termsText: 'Keep it confidential.' });
    expect((await alice.client.get(`/api/rooms/${roomId}/tree`)).status).toBe(428);
    expect((await alice.client.get(`/api/rooms/${roomId}/documents/${docId}/pages/1`)).status).toBe(428);
    expect((await alice.client.json(`/api/rooms/${roomId}/me`)).termsPending).toBe(true);
    await alice.client.post(`/api/rooms/${roomId}/terms/accept`);
    expect((await alice.client.get(`/api/rooms/${roomId}/tree`)).status).toBe(200);
  });

  it('shuts a disabled person out at once', async () => {
    await admin.post(`/api/rooms/${roomId}/members/${bob.userId}/disable`);
    expect((await bob.client.get(`/api/rooms/${roomId}/tree`)).status).toBe(403);
    expect((await bob.client.get(`/api/rooms/${roomId}/documents/${docId}/original`)).status).toBe(403);
    await admin.post(`/api/rooms/${roomId}/members/${bob.userId}/enable`);
  });

  it('closes a frozen room to teams and to changes', async () => {
    await admin.post(`/api/rooms/${roomId}/status`, { status: 'frozen' });
    expect((await alice.client.get(`/api/rooms/${roomId}/tree`)).status).toBe(403);
    expect((await admin.get(`/api/rooms/${roomId}/tree`)).status).toBe(200);
    expect((await admin.post(`/api/rooms/${roomId}/folders`, { name: 'late' })).status).toBe(409);
    await admin.post(`/api/rooms/${roomId}/status`, { status: 'active' });
    expect((await alice.client.get(`/api/rooms/${roomId}/tree`)).status).toBe(200);
  });
});

describe('separation between firms', () => {
  it('makes one firm’s room invisible to another firm', async () => {
    const one = await newFirm();
    const two = await newFirm();
    const roomId = await newRoom(one.admin, 'Secret deal');
    expect((await two.admin.get(`/api/rooms/${roomId}/tree`)).status).toBe(404);
    expect((await two.admin.get(`/api/rooms/${roomId}/me`)).status).toBe(404);
    expect((await two.admin.json('/api/rooms')).map((r: any) => r.id)).not.toContain(roomId);
    expect((await new Client().get(`/api/rooms/${roomId}/tree`)).status).toBe(401);
  });

  it('will not hand one firm a link into an account another firm also uses', async () => {
    const one = await newFirm();
    const two = await newFirm();
    const roomOne = await newRoom(one.admin);
    const roomTwo = await newRoom(two.admin);
    const teamOne = await newTeam(one.admin, roomOne, 'T');
    const teamTwo = await newTeam(two.admin, roomTwo, 'T');
    const shared = await newMember(one.admin, roomOne, teamOne, 'Shared');
    const added = await two.admin.post(`/api/rooms/${roomTwo}/people`, { email: shared.email, name: 'Shared', teamId: teamTwo });
    expect(added.status).toBe(201);
    expect(((await added.json()) as any).inviteToken).toBeNull();
    for (const [admin, room] of [[one.admin, roomOne], [two.admin, roomTwo]] as const) {
      const reset = await admin.post(`/api/rooms/${room}/people/${shared.userId}/reset-link`);
      expect(reset.status).toBe(409);
    }
  });
});

describe('signing in', () => {
  it('locks an account after five wrong passwords', async () => {
    const { email } = await newFirm();
    const client = new Client();
    for (let i = 0; i < 5; i++) expect((await client.signIn(email, 'wrong password!!')).status).toBe(401);
    expect((await client.signIn(email)).status).toBe(423);
    await env.DB.prepare('UPDATE users SET locked_until = ? WHERE email = ?').bind('2000-01-01T00:00:00.000Z', email).run();
    expect((await client.signIn(email)).status).toBe(200);
  });

  it('gives the same answer for an unknown email and a wrong password', async () => {
    const { email } = await newFirm();
    const a = await new Client().signIn('nobody@nowhere.example', 'whatever it is');
    const b = await new Client().signIn(email, 'whatever it is');
    expect([a.status, await a.text()]).toEqual([b.status, await b.text()]);
  });

  it('accepts an invite link once and rejects short passwords', async () => {
    const { admin } = await newFirm();
    const res = await admin.post('/api/people', { email: `staff${Date.now()}@firm.example`, name: 'Staff' });
    const { inviteToken } = (await res.json()) as { inviteToken: string };
    const client = new Client();
    expect((await client.post('/api/auth/set-password', { token: inviteToken, password: 'short' })).status).toBe(422);
    expect((await client.post('/api/auth/set-password', { token: inviteToken, password: 'long enough password' })).status).toBe(200);
    expect((await new Client().post('/api/auth/set-password', { token: inviteToken, password: 'long enough password' })).status).toBe(410);
  });
});
