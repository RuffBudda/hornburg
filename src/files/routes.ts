import { Zip, ZipPassThrough } from 'fflate';
import { Hono } from 'hono';
import font from '../assets/NotoSans-Regular.ttf';
import { type AppEnv, unwrap } from '../auth/core';
import { logEvent } from '../auth/events';
import { MAX_PDF_BYTES } from '../env';
import { looksLikePdf, originalKey, pageKey } from '../pdf/split';
import { stampPdf } from '../pdf/stamp';
import { HttpError, cleanName } from '../util';

/**
 * Uploads and the three ways a document can leave a room. These handlers and
 * the upload processor are the only code that touches the file bucket.
 */
export const files = new Hono<AppEnv>();

async function readPdfBody(request: Request): Promise<Uint8Array> {
  const declared = Number(request.headers.get('Content-Length') ?? 0);
  if (declared > MAX_PDF_BYTES) throw new HttpError(413, 'file_too_large');
  if (!request.body) throw new HttpError(422, 'not_pdf');
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    // The declared length can lie, so the limit is enforced on what actually arrives.
    if (total > MAX_PDF_BYTES) {
      await reader.cancel();
      throw new HttpError(413, 'file_too_large');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (!looksLikePdf(bytes)) throw new HttpError(422, 'not_pdf');
  return bytes;
}

async function storeAndQueue(env: AppEnv['Bindings'], roomId: string, docId: string, n: number, bytes: Uint8Array) {
  const stub = env.ROOM.get(env.ROOM.idFromName(roomId));
  try {
    await env.FILES.put(originalKey(roomId, docId, n), bytes, { httpMetadata: { contentType: 'application/pdf' } });
    await env.UPLOADS.send({ roomId, docId, n });
  } catch (err) {
    await stub.finishProcessing(docId, n, { error: 'storage_failed' });
    throw err;
  }
}

files.post('/documents', async (c) => {
  const name = cleanName(c.req.query('name'));
  const parentId = c.req.query('parentId') || null;
  const bytes = await readPdfBody(c.req.raw);
  const room = c.get('room');
  const { docId, n } = unwrap(await c.get('stub').beginUpload(c.get('actor'), parentId, name, bytes.byteLength));
  await storeAndQueue(c.env, room.id, docId, n, bytes);
  return c.json({ id: docId, n }, 201);
});

files.post('/documents/:docId/versions', async (c) => {
  const bytes = await readPdfBody(c.req.raw);
  const room = c.get('room');
  const { docId, n } = unwrap(await c.get('stub').beginReplace(c.get('actor'), c.req.param('docId'), bytes.byteLength));
  await storeAndQueue(c.env, room.id, docId, n, bytes);
  return c.json({ id: docId, n }, 201);
});

files.post('/documents/:docId/versions/:n/retry', async (c) => {
  const room = c.get('room');
  const { docId, n } = unwrap(
    await c.get('stub').retryProcessing(c.get('actor'), c.req.param('docId'), Number(c.req.param('n'))),
  );
  await c.env.UPLOADS.send({ roomId: room.id, docId, n });
  return c.json({ ok: true });
});

function pdfHeaders(name: string, disposition: 'inline' | 'attachment'): HeadersInit {
  const filename = /\.pdf$/i.test(name) ? name : `${name}.pdf`;
  return {
    'Content-Type': 'application/pdf',
    'Content-Disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
}

/** One page, stamped for this viewer. */
files.get('/documents/:docId/pages/:page', async (c) => {
  const docId = c.req.param('docId');
  const page = Number(c.req.param('page'));
  const d = unwrap(await c.get('stub').authorizeDelivery(c.get('actor'), docId, 'view', page));
  const object = await c.env.FILES.get(pageKey(d.roomId, docId, d.n, page));
  if (!object) throw new HttpError(404, 'not_found');
  const stamped = await stampPdf(new Uint8Array(await object.arrayBuffer()), d.text, d.settings, font);
  return new Response(stamped, { headers: pdfHeaders(d.docName, 'inline') });
});

/** The whole document, stamped for this viewer. */
files.get('/documents/:docId/download', async (c) => {
  const docId = c.req.param('docId');
  const d = unwrap(await c.get('stub').authorizeDelivery(c.get('actor'), docId, 'download'));
  const object = await c.env.FILES.get(originalKey(d.roomId, docId, d.n));
  if (!object) throw new HttpError(404, 'not_found');
  const stamped = await stampPdf(new Uint8Array(await object.arrayBuffer()), d.text, d.settings, font);
  return new Response(stamped, { headers: pdfHeaders(d.docName, 'attachment') });
});

/** The file exactly as uploaded. Only for teams granted the original right. */
files.get('/documents/:docId/original', async (c) => {
  const docId = c.req.param('docId');
  const d = unwrap(await c.get('stub').authorizeDelivery(c.get('actor'), docId, 'original'));
  const object = await c.env.FILES.get(originalKey(d.roomId, docId, d.n));
  if (!object) throw new HttpError(404, 'not_found');
  return new Response(object.body, { headers: pdfHeaders(d.docName, 'attachment') });
});

// ---- many documents at once -------------------------------------------------

type ZipSource = { path: string; bytes: () => Promise<Uint8Array | ReadableStream<Uint8Array> | null> };

/**
 * Builds a zip while it downloads, one file at a time, so a large room never
 * has to fit in memory. PDFs are already compressed, so files are stored as is.
 */
function zipResponse(c: { executionCtx: { waitUntil(promise: Promise<unknown>): void } }, filename: string, sources: ZipSource[]): Response {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  let flushed: Promise<void> = Promise.resolve();
  const zip = new Zip((err, chunk, final) => {
    flushed = flushed.then(async () => {
      if (err) throw err;
      await writer.write(chunk);
      if (final) await writer.close();
    });
  });
  const build = (async () => {
    try {
      for (const source of sources) {
        const data = await source.bytes();
        if (!data) continue;
        const entry = new ZipPassThrough(source.path);
        zip.add(entry);
        if (data instanceof Uint8Array) {
          entry.push(data, true);
        } else {
          const reader = data.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            entry.push(value, false);
            await flushed;
          }
          entry.push(new Uint8Array(0), true);
        }
        await flushed;
      }
      zip.end();
      await flushed;
    } catch (err) {
      console.error('zip failed', err);
      await writer.abort(err).catch(() => undefined);
    }
  })();
  c.executionCtx.waitUntil(build);
  return new Response(readable, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/** A folder, or with no folderId the whole room, as a zip of copies stamped for this person. */
files.get('/bulk.zip', async (c) => {
  const d = unwrap(await c.get('stub').authorizeBulk(c.get('actor'), c.req.query('folderId') || null));
  return zipResponse(
    c,
    d.zipName,
    d.files.map((file) => ({
      path: file.path,
      bytes: async () => {
        const object = await c.env.FILES.get(originalKey(d.roomId, file.docId, file.n));
        return object ? stampPdf(new Uint8Array(await object.arrayBuffer()), d.text, d.settings, font) : null;
      },
    })),
  );
});

/** Every original, the index and the audit trail, for the firm to keep when a deal closes. */
files.get('/archive.zip', async (c) => {
  const d = unwrap(await c.get('stub').archiveManifest(c.get('actor')));
  const text = (value: string) => async () => new TextEncoder().encode(value);
  return zipResponse(c, d.zipName, [
    { path: 'document-index.csv', bytes: text(d.indexCsv) },
    { path: 'audit-trail.csv', bytes: text(d.auditCsv) },
    ...d.files.map((file) => ({
      path: file.path,
      bytes: async () => (await c.env.FILES.get(originalKey(d.roomId, file.docId, file.n)))?.body ?? null,
    })),
  ]);
});

/** Permanently deletes an archived room: its files, its records and its audit trail. */
files.post('/erase', async (c) => {
  const actor = c.get('actor');
  const stub = c.get('stub');
  const { confirm } = await c.req.json<{ confirm?: string }>();
  const room = unwrap(await stub.eraseCheck(actor, confirm));
  let filesDeleted = 0;
  for (;;) {
    const page = await c.env.FILES.list({ prefix: `rooms/${room.roomId}/`, limit: 500 });
    if (!page.objects.length) break;
    await c.env.FILES.delete(page.objects.map((object) => object.key));
    filesDeleted += page.objects.length;
  }
  unwrap(await stub.eraseNow(actor));
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM room_members WHERE room_id = ?').bind(room.roomId),
    c.env.DB.prepare('DELETE FROM rooms WHERE id = ?').bind(room.roomId),
  ]);
  const user = c.get('user');
  // The room's own audit trail is gone, so the firm's log keeps the record that it was erased.
  await logEvent(c, 'room_erased', { id: user.id, email: user.email, firmId: user.logFirmId }, `${room.name} (${room.roomId}), ${filesDeleted} files`);
  return c.json({ erased: true, roomId: room.roomId, name: room.name, filesDeleted, erasedAt: new Date().toISOString() });
});
