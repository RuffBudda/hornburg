import { SELF, createExecutionContext, createMessageBatch, env, getQueueResult, waitOnExecutionContext } from 'cloudflare:test';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import worker from '../src/index';
import type { UploadMessage } from '../src/env';

export const BASE = 'https://hornburg.test';
export const PASSWORD = 'correct horse battery';

/** A signed-in (or anonymous) client that keeps its own cookie. */
export class Client {
  cookie = '';

  async fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.cookie) headers.set('Cookie', this.cookie);
    headers.set('CF-Connecting-IP', '203.0.113.7');
    const res = await SELF.fetch(BASE + path, { ...init, headers, redirect: 'manual' });
    const set = res.headers.get('Set-Cookie');
    if (set) this.cookie = set.split(';')[0];
    return res;
  }

  get(path: string) {
    return this.fetch(path);
  }

  send(method: string, path: string, body?: unknown) {
    return this.fetch(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  post(path: string, body?: unknown) {
    return this.send('POST', path, body ?? {});
  }

  async json<T = any>(path: string): Promise<T> {
    const res = await this.get(path);
    if (!res.ok) throw new Error(`${path} -> ${res.status} ${await res.text()}`);
    return res.json() as Promise<T>;
  }

  async setPassword(token: string, password = PASSWORD) {
    const res = await this.post('/api/auth/set-password', { token, password });
    if (!res.ok) throw new Error(`set-password -> ${res.status}`);
  }

  async signIn(email: string, password = PASSWORD) {
    return this.post('/api/auth/sign-in', { email, password });
  }

  async upload(roomId: string, name: string, bytes: Uint8Array, parentId?: string) {
    const q = new URLSearchParams({ name });
    if (parentId) q.set('parentId', parentId);
    return this.fetch(`/api/rooms/${roomId}/documents?${q}`, { method: 'POST', body: bytes });
  }
}

let seq = 0;

/** A fresh firm with a signed-in firm admin. Bootstrap only works once, so later firms are inserted directly. */
export async function newFirm(label = 'Firm'): Promise<{ admin: Client; firmId: string; email: string }> {
  seq++;
  const email = `admin${seq}@firm${seq}.example`;
  const admin = new Client();
  const count = await env.DB.prepare('SELECT COUNT(*) AS c FROM firms').first<{ c: number }>();
  if (!count?.c) {
    const res = await admin.post('/api/auth/bootstrap', { firmName: `${label} ${seq}`, email, name: `Admin ${seq}` });
    const body = (await res.json()) as { firmId: string; inviteToken: string };
    await admin.setPassword(body.inviteToken);
    return { admin, firmId: body.firmId, email };
  }
  const firmId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const t = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO firms (id, name, created_at) VALUES (?, ?, ?)').bind(firmId, `${label} ${seq}`, t),
    env.DB.prepare(
      'INSERT INTO users (id, firm_id, email, name, is_firm_admin, created_by_firm, created_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
    ).bind(userId, firmId, email, `Admin ${seq}`, firmId, t),
  ]);
  const { createLink } = await import('../src/auth/core');
  await admin.setPassword(await createLink(env.DB, userId, 'invite'));
  return { admin, firmId, email };
}

export async function newRoom(admin: Client, name = 'Project Granite'): Promise<string> {
  const res = await admin.post('/api/rooms', { name });
  if (res.status !== 201) throw new Error(`create room -> ${res.status} ${await res.text()}`);
  return ((await res.json()) as { id: string }).id;
}

export async function newTeam(admin: Client, roomId: string, name: string): Promise<string> {
  const res = await admin.post(`/api/rooms/${roomId}/teams`, { name });
  return ((await res.json()) as { id: string }).id;
}

/** Adds a person to a team and returns them signed in. */
export async function newMember(
  admin: Client,
  roomId: string,
  teamId: string | null,
  name: string,
  role: 'member' | 'room_admin' = 'member',
): Promise<{ client: Client; userId: string; email: string }> {
  seq++;
  const email = `${name.toLowerCase().replace(/[^a-z]/g, '')}${seq}@bidder.example`;
  const res = await admin.post(`/api/rooms/${roomId}/people`, { email, name, role, teamId });
  if (res.status !== 201) throw new Error(`add person -> ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { userId: string; inviteToken: string };
  const client = new Client();
  await client.setPassword(body.inviteToken);
  return { client, userId: body.userId, email };
}

export async function makePdf(
  pages: number,
  opts: { rotate?: 0 | 90 | 180 | 270; size?: [number, number] } = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i++) {
    const page = doc.addPage(opts.size ?? [595, 842]);
    page.drawText(`PAGE ${i}`, { x: 50, y: 700, size: 24, font });
    if (opts.rotate) page.setRotation(degrees(opts.rotate));
  }
  return doc.save({ useObjectStreams: false });
}

/** Runs the upload processor on everything queued, as the queue would. */
export async function processUploads(messages: UploadMessage[]): Promise<void> {
  const batch = createMessageBatch<UploadMessage>(
    'hornburg-uploads',
    messages.map((body, i) => ({ id: String(i), timestamp: new Date(), body, attempts: 1 })),
  );
  const ctx = createExecutionContext();
  await worker.queue(batch, env as any);
  await waitOnExecutionContext(ctx);
  await getQueueResult(batch, ctx);
}

/** Uploads a PDF as the admin and processes it, returning the document id. */
export async function addDocument(
  admin: Client,
  roomId: string,
  name: string,
  bytes: Uint8Array,
  parentId?: string,
): Promise<string> {
  const res = await admin.upload(roomId, name, bytes, parentId);
  if (res.status !== 201) throw new Error(`upload -> ${res.status} ${await res.text()}`);
  const { id, n } = (await res.json()) as { id: string; n: number };
  await processUploads([{ roomId, docId: id, n }]);
  return id;
}
