import { csvResponse } from '../util';
import type { RoomApp } from './api';
import type { RoomCore } from './core';

type Cell = string | number | null;

/** Admin-only reports, each available as JSON or, with ?format=csv, as a download. */
export function registerReports(app: RoomApp, core: RoomCore): void {
  const report = (
    path: string,
    filename: string,
    headings: string[],
    keys: string[],
    load: (query: (name: string) => string | undefined) => Record<string, Cell>[],
  ) => {
    app.get(path, (c) => {
      core.gate(c.get('actor'), 'admin');
      const rows = load((name) => c.req.query(name));
      if (c.req.query('format') !== 'csv') return c.json(rows);
      core.audit(c.get('actor'), 'report.export', undefined, { report: filename });
      return csvResponse(filename, [headings, ...rows.map((r) => keys.map((k) => r[k]))]);
    });
  };

  report(
    '/reports/activity',
    'activity-by-person.csv',
    ['Name', 'Email', 'Team', 'Sign-ins and actions', 'Pages viewed', 'Downloads', 'Originals', 'Questions', 'Last active'],
    ['name', 'email', 'teamName', 'actions', 'views', 'downloads', 'originals', 'questions', 'lastActiveAt'],
    () =>
      core.all(
        `SELECT m.user_id AS userId, m.name, m.email, t.name AS teamName,
                COUNT(a.seq) AS actions,
                COALESCE(SUM(a.action = 'document.view'), 0) AS views,
                COALESCE(SUM(a.action = 'document.download'), 0) AS downloads,
                COALESCE(SUM(a.action = 'document.original'), 0) AS originals,
                COALESCE(SUM(a.action = 'question.ask'), 0) AS questions,
                MAX(a.at) AS lastActiveAt
           FROM members m
           LEFT JOIN teams t ON t.id = m.team_id
           LEFT JOIN audit a ON a.user_id = m.user_id
          GROUP BY m.user_id ORDER BY lastActiveAt DESC`,
      ),
  );

  report(
    '/reports/documents',
    'document-activity.csv',
    ['Document', 'Pages viewed', 'Downloads', 'Originals', 'People', 'Last opened'],
    ['name', 'views', 'downloads', 'originals', 'people', 'lastAt'],
    () =>
      core.all(
        `SELECT n.id, n.name,
                COALESCE(SUM(a.action = 'document.view'), 0) AS views,
                COALESCE(SUM(a.action = 'document.download'), 0) AS downloads,
                COALESCE(SUM(a.action = 'document.original'), 0) AS originals,
                COUNT(DISTINCT a.user_id) AS people,
                MAX(a.at) AS lastAt
           FROM nodes n
           LEFT JOIN audit a ON a.target_id = n.id
                AND a.action IN ('document.view','document.download','document.original')
          WHERE n.kind = 'document'
          GROUP BY n.id ORDER BY views DESC, n.name`,
      ),
  );

  report(
    '/reports/qa',
    'qa-summary.csv',
    ['Team', 'Questions', 'Open', 'Answered', 'Closed'],
    ['teamName', 'total', 'open', 'answered', 'closed'],
    () =>
      core.all(
        `SELECT t.id AS teamId, t.name AS teamName,
                COUNT(q.id) AS total,
                COALESCE(SUM(q.status IN ('submitted','assigned','answered')), 0) AS open,
                COALESCE(SUM(q.status = 'disclosed'), 0) AS answered,
                COALESCE(SUM(q.status = 'closed'), 0) AS closed
           FROM teams t LEFT JOIN questions q ON q.team_id = t.id
          GROUP BY t.id ORDER BY t.name`,
      ),
  );

  report(
    '/audit',
    'audit-trail.csv',
    ['Number', 'When (UTC)', 'Name', 'Email', 'Action', 'Target', 'Detail', 'IP address'],
    ['seq', 'at', 'name', 'email', 'action', 'targetName', 'detail', 'ip'],
    (query) => {
      const format = query('format');
      const limit = format === 'csv' ? 100000 : Math.min(500, Math.max(1, Number(query('limit')) || 100));
      const before = Number(query('beforeSeq')) || Number.MAX_SAFE_INTEGER;
      const userId = query('userId') ?? null;
      const action = query('action') ?? null;
      return core.all(
        `SELECT a.seq, a.at, a.user_id AS userId, a.name, a.email, a.action,
                a.target_type AS targetType, a.target_id AS targetId,
                COALESCE(n.name, t.name, tm.name) AS targetName,
                a.detail_json AS detail, a.ip, a.user_agent AS userAgent
           FROM audit a
           LEFT JOIN nodes n ON n.id = a.target_id
           LEFT JOIN teams t ON t.id = a.target_id
           LEFT JOIN members tm ON tm.user_id = a.target_id
          WHERE a.seq < ?
            AND (? IS NULL OR a.user_id = ?)
            AND (? IS NULL OR a.action = ?)
          ORDER BY a.seq DESC LIMIT ?`,
        before,
        userId,
        userId,
        action,
        action,
        limit,
      );
    },
  );

  app.get('/reports/size', (c) => {
    core.gate(c.get('actor'), 'admin');
    const docs = core.first<{ c: number }>("SELECT COUNT(*) AS c FROM nodes WHERE kind = 'document'")!.c;
    const folders = core.first<{ c: number }>("SELECT COUNT(*) AS c FROM nodes WHERE kind = 'folder'")!.c;
    const stored = core.first<{ bytes: number | null; versions: number }>(
      'SELECT SUM(size_bytes) AS bytes, COUNT(*) AS versions FROM versions',
    )!;
    const pages = core.first<{ p: number | null }>(
      `SELECT SUM(page_count) AS p FROM versions v
        WHERE status = 'ready' AND n = (SELECT MAX(n) FROM versions w WHERE w.doc_id = v.doc_id AND w.status = 'ready')`,
    )!.p;
    return c.json({ documents: docs, folders, versions: stored.versions, bytes: stored.bytes ?? 0, pages: pages ?? 0 });
  });
}
