import { Hono } from 'hono';
import type { Actor, Right, Role } from '../env';
import { DEFAULT_WATERMARK, type WatermarkSettings } from '../pdf/stamp';
import { HttpError, cleanName, csvResponse, decodeActor, newId, now } from '../util';
import type { RoomCore, TreeNode } from './core';
import { registerQa } from './qa';
import { registerReports } from './reports';
import { isRight } from './rights';

export const ACTOR_HEADER = 'x-hb-actor';

export type RoomApp = Hono<{ Variables: { actor: Actor } }>;

export function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) return Response.json({ error: err.code }, { status: err.status });
  if (err instanceof SyntaxError) return Response.json({ error: 'invalid_json' }, { status: 400 });
  console.error(err);
  return Response.json({ error: 'internal_error' }, { status: 500 });
}

function optionalLimit(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 100000) throw new HttpError(422, 'invalid_limit');
  return n;
}

export function buildRoomApp(core: RoomCore): RoomApp {
  const app: RoomApp = new Hono<{ Variables: { actor: Actor } }>().basePath('/api/rooms/:roomId');
  app.onError((err) => errorResponse(err));

  app.use(async (c, next) => {
    const header = c.req.header(ACTOR_HEADER);
    if (!header) throw new HttpError(401, 'not_signed_in');
    c.set('actor', decodeActor<Actor>(header));
    await next();
  });

  /** Every change goes through here: rule check, change and audit row in one transaction. */
  const change = <T>(actor: Actor, need: 'admin' | 'member', fn: (who: ReturnType<RoomCore['gate']>) => T): T =>
    core.tx(() => {
      const who = core.gate(actor, need);
      core.assertWritable();
      return fn(who);
    });

  // ---- me and terms -------------------------------------------------------

  app.get('/me', (c) => {
    const actor = c.get('actor');
    const who = core.gate(actor, 'member', { allowPendingTerms: true });
    const team = who.teamId
      ? core.first<{ name: string; terms_text: string | null }>('SELECT name, terms_text FROM teams WHERE id = ?', who.teamId)
      : null;
    return c.json({
      userId: actor.userId,
      role: who.role,
      teamId: who.teamId,
      teamName: team?.name ?? null,
      termsPending: !who.isAdmin && core.termsPending(actor.userId, who.teamId),
      termsText: team?.terms_text ?? null,
      room: { id: core.setting('room_id'), name: core.roomName(), status: core.status() },
      qaPaused: core.setting('qa_paused') === '1',
    });
  });

  app.post('/terms/accept', (c) => {
    const actor = c.get('actor');
    core.tx(() => {
      const who = core.gate(actor, 'member', { allowPendingTerms: true });
      core.assertWritable();
      if (!who.teamId) return;
      const team = core.first<{ terms_version: number; terms_text: string | null }>(
        'SELECT terms_version, terms_text FROM teams WHERE id = ?',
        who.teamId,
      );
      if (!team?.terms_text) return;
      core.run(
        'INSERT OR IGNORE INTO terms_accepted (user_id, team_id, terms_version, accepted_at) VALUES (?, ?, ?, ?)',
        actor.userId,
        who.teamId,
        team.terms_version,
        now(),
      );
      core.audit(actor, 'terms.accept', { type: 'team', id: who.teamId }, { version: team.terms_version });
    });
    return c.json({ ok: true });
  });

  // ---- teams --------------------------------------------------------------

  app.get('/teams', (c) => {
    core.gate(c.get('actor'), 'admin');
    return c.json(
      core.all(
        `SELECT t.id, t.name, t.terms_text AS termsText, t.qa_daily_limit AS qaDailyLimit,
                t.qa_total_limit AS qaTotalLimit,
                (SELECT COUNT(*) FROM members m WHERE m.team_id = t.id) AS memberCount
           FROM teams t ORDER BY t.created_at`,
      ),
    );
  });

  app.post('/teams', async (c) => {
    const body = await c.req.json<{ name?: string }>();
    const name = cleanName(body.name, 120);
    const id = change(c.get('actor'), 'admin', () => {
      const teamId = newId();
      core.run('INSERT INTO teams (id, name, created_at) VALUES (?, ?, ?)', teamId, name, now());
      core.audit(c.get('actor'), 'team.create', { type: 'team', id: teamId }, { name });
      return teamId;
    });
    return c.json({ id }, 201);
  });

  app.patch('/teams/:teamId', async (c) => {
    const body = await c.req.json<{
      name?: string;
      termsText?: string | null;
      qaDailyLimit?: number | null;
      qaTotalLimit?: number | null;
    }>();
    const teamId = c.req.param('teamId');
    change(c.get('actor'), 'admin', () => {
      const team = core.first<{ terms_text: string | null }>('SELECT terms_text FROM teams WHERE id = ?', teamId);
      if (!team) throw new HttpError(404, 'not_found');
      const changed: string[] = [];
      if (body.name !== undefined) {
        core.run('UPDATE teams SET name = ? WHERE id = ?', cleanName(body.name, 120), teamId);
        changed.push('name');
      }
      if (body.termsText !== undefined) {
        const text = typeof body.termsText === 'string' && body.termsText.trim() ? body.termsText.slice(0, 50000) : null;
        if (text !== team.terms_text) {
          // A new version means everyone on the team must accept again.
          core.run('UPDATE teams SET terms_text = ?, terms_version = terms_version + 1 WHERE id = ?', text, teamId);
          changed.push('terms');
        }
      }
      if (body.qaDailyLimit !== undefined) {
        core.run('UPDATE teams SET qa_daily_limit = ? WHERE id = ?', optionalLimit(body.qaDailyLimit), teamId);
        changed.push('qaDailyLimit');
      }
      if (body.qaTotalLimit !== undefined) {
        core.run('UPDATE teams SET qa_total_limit = ? WHERE id = ?', optionalLimit(body.qaTotalLimit), teamId);
        changed.push('qaTotalLimit');
      }
      core.audit(c.get('actor'), 'team.update', { type: 'team', id: teamId }, { changed });
    });
    return c.json({ ok: true });
  });

  // ---- members ------------------------------------------------------------

  app.get('/members', (c) => {
    core.gate(c.get('actor'), 'admin');
    return c.json(
      core
        .all<Record<string, unknown>>(
          `SELECT m.user_id AS userId, m.email, m.name, m.role, m.team_id AS teamId, t.name AS teamName,
                  m.disabled, m.added_at AS addedAt, m.expires_at AS expiresAt,
                  (SELECT MAX(at) FROM audit a WHERE a.user_id = m.user_id) AS lastActiveAt
             FROM members m LEFT JOIN teams t ON t.id = m.team_id ORDER BY m.added_at`,
        )
        .map((m) => ({ ...m, disabled: !!m.disabled })),
    );
  });

  app.patch('/members/:userId', async (c) => {
    const body = await c.req.json<{ teamId?: string | null; role?: Role; expiresAt?: string | null }>();
    const userId = c.req.param('userId');
    change(c.get('actor'), 'admin', () => {
      const member = core.first<{ role: Role; team_id: string | null; expires_at: string | null }>(
        'SELECT role, team_id, expires_at FROM members WHERE user_id = ?',
        userId,
      );
      if (!member) throw new HttpError(404, 'not_found');
      const role = body.role ?? member.role;
      if (role !== 'room_admin' && role !== 'member') throw new HttpError(422, 'invalid_role');
      if (userId === c.get('actor').userId && role !== 'room_admin') throw new HttpError(409, 'cannot_demote_self');
      let teamId = body.teamId === undefined ? member.team_id : body.teamId;
      if (role === 'room_admin') teamId = null;
      if (teamId && !core.first('SELECT 1 AS x FROM teams WHERE id = ?', teamId)) throw new HttpError(422, 'unknown_team');
      if (role === 'member' && !teamId) throw new HttpError(422, 'team_required');
      let expiresAt = member.expires_at;
      if (body.expiresAt !== undefined) {
        if (body.expiresAt === null || body.expiresAt === '') {
          expiresAt = null;
        } else {
          const at = typeof body.expiresAt === 'string' ? Date.parse(body.expiresAt) : NaN;
          if (Number.isNaN(at)) throw new HttpError(422, 'invalid_date');
          expiresAt = new Date(at).toISOString();
        }
        // An admin who expired their own access could not undo it.
        if (expiresAt && userId === c.get('actor').userId) throw new HttpError(409, 'cannot_expire_self');
      }
      core.run('UPDATE members SET role = ?, team_id = ?, expires_at = ? WHERE user_id = ?', role, teamId, expiresAt, userId);
      core.audit(c.get('actor'), 'member.update', { type: 'user', id: userId }, { role, teamId, expiresAt });
    });
    return c.json({ ok: true });
  });

  for (const verb of ['disable', 'enable'] as const) {
    app.post(`/members/:userId/${verb}`, (c) => {
      const userId = c.req.param('userId');
      change(c.get('actor'), 'admin', () => {
        if (userId === c.get('actor').userId) throw new HttpError(409, 'cannot_disable_self');
        if (!core.first('SELECT 1 AS x FROM members WHERE user_id = ?', userId)) throw new HttpError(404, 'not_found');
        core.run('UPDATE members SET disabled = ? WHERE user_id = ?', verb === 'disable' ? 1 : 0, userId);
        core.audit(c.get('actor'), `member.${verb}`, { type: 'user', id: userId });
      });
      return c.json({ ok: true });
    });
  }

  // ---- tree ---------------------------------------------------------------

  const treeFor = (actor: Actor, viewAs?: string): TreeNode[] => {
    const who = core.gate(actor, 'member');
    if (viewAs) {
      if (!who.isAdmin) throw new HttpError(403, 'forbidden');
      if (!core.first('SELECT 1 AS x FROM teams WHERE id = ?', viewAs)) throw new HttpError(404, 'not_found');
      return core.tree(viewAs, false);
    }
    return core.tree(who.teamId, who.isAdmin);
  };

  app.get('/tree', (c) => c.json(treeFor(c.get('actor'), c.req.query('viewAs') || undefined)));

  app.post('/folders', async (c) => {
    const body = await c.req.json<{ parentId?: string | null; name?: string }>();
    const name = cleanName(body.name);
    const id = change(c.get('actor'), 'admin', () => {
      const folderId = newId();
      core.insertNode(folderId, body.parentId ?? null, 'folder', name);
      core.audit(c.get('actor'), 'folder.create', { type: 'folder', id: folderId }, { name, parentId: body.parentId ?? null });
      return folderId;
    });
    return c.json({ id }, 201);
  });

  app.patch('/nodes/:id', async (c) => {
    const body = await c.req.json<{ name?: string }>();
    const name = cleanName(body.name);
    change(c.get('actor'), 'admin', () => {
      const node = core.requireNode(c.req.param('id'));
      core.run('UPDATE nodes SET name = ? WHERE id = ?', name, node.id);
      core.audit(c.get('actor'), 'node.rename', { type: node.kind, id: node.id }, { from: node.name, to: name });
    });
    return c.json({ ok: true });
  });

  app.post('/nodes/:id/move', async (c) => {
    const body = await c.req.json<{ parentId?: string | null; position?: number }>();
    const target = body.parentId ?? null;
    change(c.get('actor'), 'admin', () => {
      const node = core.requireNode(c.req.param('id'));
      if (target !== null) {
        core.requireNode(target, 'folder');
        // A folder cannot be moved into itself or anything beneath it.
        for (let cursor: string | null = target, depth = 0; cursor && depth < 200; depth++) {
          if (cursor === node.id) throw new HttpError(409, 'cannot_move_into_itself');
          cursor = core.node(cursor)?.parent_id ?? null;
        }
      }
      const oldParent = node.parent_id;
      const destination = core.siblings(target).filter((s) => s.id !== node.id).map((s) => s.id);
      const wanted = Number.isInteger(body.position) ? (body.position as number) : destination.length;
      destination.splice(Math.max(0, Math.min(wanted, destination.length)), 0, node.id);
      core.run('UPDATE nodes SET parent_id = ? WHERE id = ?', target, node.id);
      core.reposition(destination);
      if (oldParent !== target) core.reposition(core.siblings(oldParent).map((s) => s.id));
      core.audit(c.get('actor'), 'node.move', { type: node.kind, id: node.id }, { from: oldParent, to: target, position: wanted });
    });
    return c.json({ ok: true });
  });

  for (const verb of ['disable', 'enable'] as const) {
    app.post(`/nodes/:id/${verb}`, (c) => {
      change(c.get('actor'), 'admin', () => {
        const node = core.requireNode(c.req.param('id'));
        core.run('UPDATE nodes SET disabled = ? WHERE id = ?', verb === 'disable' ? 1 : 0, node.id);
        core.audit(c.get('actor'), `node.${verb}`, { type: node.kind, id: node.id }, { name: node.name });
      });
      return c.json({ ok: true });
    });
  }

  // ---- rights -------------------------------------------------------------

  app.get('/grants', (c) => {
    core.gate(c.get('actor'), 'admin');
    const teamId = c.req.query('teamId');
    return c.json(
      teamId
        ? core.all('SELECT team_id AS teamId, node_id AS nodeId, right FROM grants WHERE team_id = ?', teamId)
        : core.all('SELECT team_id AS teamId, node_id AS nodeId, right FROM grants'),
    );
  });

  app.put('/grants', async (c) => {
    const body = await c.req.json<{ teamId?: string; nodeId?: string; right?: Right | null }>();
    change(c.get('actor'), 'admin', () => {
      if (!body.teamId || !core.first('SELECT 1 AS x FROM teams WHERE id = ?', body.teamId))
        throw new HttpError(422, 'unknown_team');
      const node = core.requireNode(String(body.nodeId));
      if (body.right === null || body.right === undefined) {
        // Removing the grant makes the node inherit from its parent again.
        core.run('DELETE FROM grants WHERE team_id = ? AND node_id = ?', body.teamId, node.id);
      } else {
        if (!isRight(body.right)) throw new HttpError(422, 'invalid_right');
        core.run(
          'INSERT INTO grants (team_id, node_id, right) VALUES (?, ?, ?) ON CONFLICT(team_id, node_id) DO UPDATE SET right = excluded.right',
          body.teamId,
          node.id,
          body.right,
        );
      }
      core.audit(c.get('actor'), 'grant.set', { type: node.kind, id: node.id }, { teamId: body.teamId, right: body.right ?? 'inherit' });
    });
    return c.json({ ok: true });
  });

  // ---- watermark ----------------------------------------------------------

  app.get('/watermark', (c) => {
    core.gate(c.get('actor'), 'admin');
    return c.json(core.watermark());
  });

  app.put('/watermark', async (c) => {
    const body = await c.req.json<Partial<WatermarkSettings>>();
    const template = typeof body.template === 'string' && body.template.trim() ? body.template.trim().slice(0, 300) : DEFAULT_WATERMARK.template;
    const opacity = Math.min(0.6, Math.max(0.05, Number(body.opacity ?? DEFAULT_WATERMARK.opacity) || DEFAULT_WATERMARK.opacity));
    const color = (Array.isArray(body.color) && body.color.length === 3 ? body.color : DEFAULT_WATERMARK.color).map((v) =>
      Math.min(1, Math.max(0, Number(v) || 0)),
    );
    const settings: WatermarkSettings = { template, opacity, color };
    change(c.get('actor'), 'admin', () => {
      core.setSetting('watermark', JSON.stringify(settings));
      core.audit(c.get('actor'), 'watermark.set', undefined, settings);
    });
    return c.json(settings);
  });

  // ---- browse -------------------------------------------------------------

  app.get('/search', (c) => {
    const q = (c.req.query('q') ?? '').trim().toLowerCase();
    if (!q) return c.json([]);
    const tree = treeFor(c.get('actor'), c.req.query('viewAs') || undefined);
    return c.json(
      tree.filter((n) => n.name.toLowerCase().includes(q) || n.index === q || n.index.startsWith(`${q}.`)),
    );
  });

  app.get('/index.csv', (c) => {
    const actor = c.get('actor');
    const tree = treeFor(actor);
    core.audit(actor, 'index.export');
    return csvResponse('document-index.csv', [
      ['Index', 'Name', 'Type', 'Pages', 'Uploaded'],
      ...tree.map((n) => [n.index, n.name, n.kind === 'folder' ? 'Folder' : 'Document', n.version?.pages ?? '', n.version?.uploadedAt ?? '']),
    ]);
  });

  app.get('/documents/:id', (c) => {
    const who = core.gate(c.get('actor'), 'member');
    const node = core.node(c.req.param('id'));
    if (!node || node.kind !== 'document') throw new HttpError(404, 'not_found');
    const version = core.readyVersion(node.id);
    let right: Right = 'original';
    if (!who.isAdmin) {
      const found = core.rightOn(who.teamId, node.id);
      if (found.hidden || found.right === 'none' || !version) throw new HttpError(404, 'not_found');
      right = found.right;
    }
    return c.json({ id: node.id, name: node.name, right, n: version?.n ?? null, pages: version?.page_count ?? null });
  });

  app.get('/documents/:id/versions', (c) => {
    core.gate(c.get('actor'), 'admin');
    const node = core.requireNode(c.req.param('id'), 'document');
    return c.json(
      core.all(
        `SELECT v.n, v.size_bytes AS sizeBytes, v.page_count AS pages, v.status, v.error,
                v.uploaded_at AS uploadedAt, m.name AS uploadedByName
           FROM versions v LEFT JOIN members m ON m.user_id = v.uploaded_by
          WHERE v.doc_id = ? ORDER BY v.n DESC`,
        node.id,
      ),
    );
  });

  registerQa(app, core);
  registerReports(app, core);
  return app;
}
