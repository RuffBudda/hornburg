import { Hono } from 'hono';
import { type AppEnv, forwardToRoom, requireRoom, requireUser, sameOrigin } from './auth/core';
import { auth } from './auth/routes';
import type { Env, UploadMessage } from './env';
import { files } from './files/routes';
import { firms } from './firms/routes';
import { handleUploadBatch } from './pdf/queue';
import { errorResponse } from './room/api';

export { RoomDO } from './room/room-do';

const app = new Hono<AppEnv>().basePath('/api');

app.onError((err) => secure(errorResponse(err)));

const SECURITY_HEADERS: Record<string, string> = {
  // Nothing from the API may be kept by a browser or a shared cache.
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  // API responses are data. If a browser is ever tricked into showing one as a page, nothing in it may run.
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
};

function secure(response: Response): Response {
  const out = new Response(response.body, response);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(key)) out.headers.set(key, value);
  return out;
}

app.use(async (c, next) => {
  await next();
  const out = secure(c.res);
  c.res = undefined;
  c.res = out;
});
app.use(sameOrigin);

app.get('/health', (c) => c.json({ ok: true }));
app.route('/auth', auth);
app.route('/', firms);

// Uploads and document delivery are handled here, in the stateless Worker,
// so that stamping a PDF never holds up the rest of the room.
app.use('/rooms/:roomId/*', requireUser, requireRoom);
app.route('/rooms/:roomId', files);

// Everything else about a room is decided by the room itself.
app.all('/rooms/:roomId/*', (c) => forwardToRoom(c));

app.notFound((c) => c.json({ error: 'not_found' }, 404));

export default {
  fetch: app.fetch,
  queue: (batch: MessageBatch<UploadMessage>, env: Env) => handleUploadBatch(batch, env),
} satisfies ExportedHandler<Env, UploadMessage>;
