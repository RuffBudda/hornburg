import { HttpError, cleanName, csvResponse, newId, now } from '../util';
import type { RoomApp } from './api';
import type { RoomCore, Who } from './core';

interface QuestionRow {
  id: string;
  seq: number;
  team_id: string;
  asked_by: string;
  asked_by_name: string;
  subject: string;
  body: string;
  doc_id: string | null;
  parent_id: string | null;
  status: 'submitted' | 'assigned' | 'answered' | 'disclosed' | 'closed';
  assigned_to: string | null;
  answer: string | null;
  answered_by: string | null;
  answered_at: string | null;
  disclosure: 'team' | 'all' | null;
  created_at: string;
  updated_at: string;
}

function body(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new HttpError(422, 'invalid_text');
  return value.trim();
}

/**
 * One-way Q&A: teams ask, the firm answers. A team sees its own questions,
 * and other teams' questions only once an answer was disclosed to everyone,
 * with the asking team's identity removed.
 */
export function registerQa(app: RoomApp, core: RoomCore): void {
  const names = () => {
    const teams = new Map(core.all<{ id: string; name: string }>('SELECT id, name FROM teams').map((t) => [t.id, t.name]));
    const people = new Map(
      core.all<{ user_id: string; name: string }>('SELECT user_id, name FROM members').map((m) => [m.user_id, m.name]),
    );
    const docs = new Map(
      core.all<{ id: string; name: string }>("SELECT id, name FROM nodes WHERE kind = 'document'").map((d) => [d.id, d.name]),
    );
    return { teams, people, docs };
  };

  const visible = (who: Who): QuestionRow[] =>
    who.isAdmin
      ? core.all<QuestionRow>('SELECT * FROM questions ORDER BY seq DESC')
      : core.all<QuestionRow>(
          `SELECT * FROM questions
            WHERE team_id = ? OR (disclosure = 'all' AND status IN ('disclosed','closed'))
            ORDER BY seq DESC`,
          who.teamId,
        );

  const present = (q: QuestionRow, who: Who, n: ReturnType<typeof names>) => {
    const released = q.disclosure !== null && (q.status === 'disclosed' || q.status === 'closed');
    if (who.isAdmin) {
      return {
        id: q.id,
        seq: q.seq,
        subject: q.subject,
        body: q.body,
        docId: q.doc_id,
        docName: q.doc_id ? (n.docs.get(q.doc_id) ?? null) : null,
        parentId: q.parent_id,
        status: q.status,
        teamId: q.team_id,
        teamName: n.teams.get(q.team_id) ?? null,
        askedByName: q.asked_by_name,
        assignedTo: q.assigned_to,
        assignedToName: q.assigned_to ? (n.people.get(q.assigned_to) ?? null) : null,
        answer: q.answer,
        answeredAt: q.answered_at,
        disclosure: q.disclosure,
        mine: false,
        createdAt: q.created_at,
      };
    }
    const mine = q.team_id === who.teamId;
    // Teams do not see the firm's internal steps, only open, answered or closed.
    const status = q.status === 'closed' ? 'closed' : released ? 'answered' : 'open';
    return {
      id: q.id,
      seq: q.seq,
      subject: q.subject,
      body: q.body,
      docId: mine ? q.doc_id : null,
      docName: mine && q.doc_id ? (n.docs.get(q.doc_id) ?? null) : null,
      parentId: mine ? q.parent_id : null,
      status,
      askedByName: mine ? q.asked_by_name : null,
      answer: released ? q.answer : null,
      answeredAt: released ? q.answered_at : null,
      mine,
      createdAt: q.created_at,
    };
  };

  const requireQuestion = (id: string): QuestionRow => {
    const q = core.first<QuestionRow>('SELECT * FROM questions WHERE id = ?', id);
    if (!q) throw new HttpError(404, 'not_found');
    return q;
  };

  app.get('/qa', (c) => {
    const who = core.gate(c.get('actor'), 'member');
    const n = names();
    const team = who.teamId
      ? core.first<{ qa_daily_limit: number | null; qa_total_limit: number | null }>(
          'SELECT qa_daily_limit, qa_total_limit FROM teams WHERE id = ?',
          who.teamId,
        )
      : null;
    return c.json({
      paused: core.setting('qa_paused') === '1',
      subjects: JSON.parse(core.setting('qa_subjects') ?? '[]') as string[],
      limits: team ? { daily: team.qa_daily_limit, total: team.qa_total_limit } : null,
      questions: visible(who).map((q) => present(q, who, n)),
    });
  });

  app.put('/qa/settings', async (c) => {
    const input = await c.req.json<{ paused?: boolean; subjects?: string[] }>();
    core.tx(() => {
      core.gate(c.get('actor'), 'admin');
      core.assertWritable();
      if (input.paused !== undefined) core.setSetting('qa_paused', input.paused ? '1' : '0');
      if (input.subjects !== undefined) {
        if (!Array.isArray(input.subjects)) throw new HttpError(422, 'invalid_subjects');
        core.setSetting('qa_subjects', JSON.stringify(input.subjects.slice(0, 50).map((s) => cleanName(s, 120))));
      }
      core.audit(c.get('actor'), 'qa.settings', undefined, input);
    });
    return c.json({ ok: true });
  });

  app.post('/qa', async (c) => {
    const input = await c.req.json<{ subject?: string; body?: string; docId?: string | null; parentId?: string | null }>();
    const subject = cleanName(input.subject, 200);
    const text = body(input.body, 10000);
    const actor = c.get('actor');
    const id = core.tx(() => {
      const who = core.gate(actor, 'member');
      core.assertWritable();
      if (who.isAdmin || !who.teamId) throw new HttpError(403, 'only_teams_ask');
      if (core.setting('qa_paused') === '1') throw new HttpError(409, 'qa_paused');
      const team = core.first<{ qa_daily_limit: number | null; qa_total_limit: number | null }>(
        'SELECT qa_daily_limit, qa_total_limit FROM teams WHERE id = ?',
        who.teamId,
      )!;
      const total = core.first<{ c: number }>('SELECT COUNT(*) AS c FROM questions WHERE team_id = ?', who.teamId)!.c;
      const today = core.first<{ c: number }>(
        'SELECT COUNT(*) AS c FROM questions WHERE team_id = ? AND created_at >= ?',
        who.teamId,
        `${now().slice(0, 10)}T00:00:00.000Z`,
      )!.c;
      if (team.qa_total_limit !== null && total >= team.qa_total_limit) throw new HttpError(409, 'question_limit_reached');
      if (team.qa_daily_limit !== null && today >= team.qa_daily_limit) throw new HttpError(409, 'daily_limit_reached');
      if (input.docId) {
        // A question may only point at a document the team can actually see.
        const found = core.rightOn(who.teamId, input.docId);
        if (found.hidden || found.right === 'none') throw new HttpError(422, 'unknown_document');
      }
      if (input.parentId) {
        const parent = core.first<{ team_id: string }>('SELECT team_id FROM questions WHERE id = ?', input.parentId);
        if (!parent || parent.team_id !== who.teamId) throw new HttpError(422, 'unknown_question');
      }
      const questionId = newId();
      const seq = (core.first<{ m: number | null }>('SELECT MAX(seq) AS m FROM questions')!.m ?? 0) + 1;
      core.run(
        `INSERT INTO questions (id, seq, team_id, asked_by, asked_by_name, subject, body, doc_id, parent_id, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?, ?)`,
        questionId,
        seq,
        who.teamId,
        actor.userId,
        actor.name,
        subject,
        text,
        input.docId ?? null,
        input.parentId ?? null,
        now(),
        now(),
      );
      core.audit(actor, 'question.ask', { type: 'question', id: questionId }, { seq, subject });
      return questionId;
    });
    return c.json({ id }, 201);
  });

  app.post('/qa/:id/assign', async (c) => {
    const input = await c.req.json<{ userId?: string | null }>();
    core.tx(() => {
      core.gate(c.get('actor'), 'admin');
      core.assertWritable();
      const q = requireQuestion(c.req.param('id'));
      if (q.status === 'disclosed' || q.status === 'closed') throw new HttpError(409, 'already_answered');
      if (input.userId) {
        const assignee = core.first<{ role: string }>('SELECT role FROM members WHERE user_id = ?', input.userId);
        if (assignee?.role !== 'room_admin') throw new HttpError(422, 'unknown_assignee');
      }
      core.run(
        "UPDATE questions SET assigned_to = ?, status = CASE WHEN status = 'submitted' AND ? IS NOT NULL THEN 'assigned' ELSE status END, updated_at = ? WHERE id = ?",
        input.userId ?? null,
        input.userId ?? null,
        now(),
        q.id,
      );
      core.audit(c.get('actor'), 'question.assign', { type: 'question', id: q.id }, { to: input.userId ?? null });
    });
    return c.json({ ok: true });
  });

  app.post('/qa/:id/answer', async (c) => {
    const input = await c.req.json<{ body?: string }>();
    const text = body(input.body, 20000);
    core.tx(() => {
      core.gate(c.get('actor'), 'admin');
      core.assertWritable();
      const q = requireQuestion(c.req.param('id'));
      if (q.status === 'disclosed' || q.status === 'closed') throw new HttpError(409, 'already_disclosed');
      core.run(
        "UPDATE questions SET answer = ?, answered_by = ?, answered_at = ?, status = 'answered', updated_at = ? WHERE id = ?",
        text,
        c.get('actor').userId,
        now(),
        now(),
        q.id,
      );
      core.audit(c.get('actor'), 'question.answer', { type: 'question', id: q.id });
    });
    return c.json({ ok: true });
  });

  /** Approves the drafted answer and releases it to the asking team or to every team. */
  app.post('/qa/:id/disclose', async (c) => {
    const input = await c.req.json<{ scope?: 'team' | 'all' }>();
    if (input.scope !== 'team' && input.scope !== 'all') throw new HttpError(422, 'invalid_scope');
    core.tx(() => {
      core.gate(c.get('actor'), 'admin');
      core.assertWritable();
      const q = requireQuestion(c.req.param('id'));
      if (!q.answer) throw new HttpError(409, 'no_answer');
      if (q.status === 'closed') throw new HttpError(409, 'closed');
      core.run("UPDATE questions SET disclosure = ?, status = 'disclosed', updated_at = ? WHERE id = ?", input.scope, now(), q.id);
      core.audit(c.get('actor'), 'question.disclose', { type: 'question', id: q.id }, { scope: input.scope });
    });
    return c.json({ ok: true });
  });

  app.post('/qa/:id/close', (c) => {
    core.tx(() => {
      core.gate(c.get('actor'), 'admin');
      core.assertWritable();
      const q = requireQuestion(c.req.param('id'));
      core.run("UPDATE questions SET status = 'closed', updated_at = ? WHERE id = ?", now(), q.id);
      core.audit(c.get('actor'), 'question.close', { type: 'question', id: q.id });
    });
    return c.json({ ok: true });
  });

  app.get('/qa.csv', (c) => {
    const who = core.gate(c.get('actor'), 'member');
    const n = names();
    const rows = visible(who)
      .map((q) => present(q, who, n))
      .reverse();
    core.audit(c.get('actor'), 'qa.export');
    return csvResponse('questions.csv', [
      ['Number', 'Subject', 'Question', 'Status', 'Team', 'Asked by', 'Asked', 'Answer', 'Answered'],
      ...rows.map((q) => [
        q.seq,
        q.subject,
        q.body,
        q.status,
        'teamName' in q ? q.teamName : q.mine ? 'Your team' : 'Another team',
        q.askedByName ?? '',
        q.createdAt,
        q.answer ?? '',
        q.answeredAt ?? '',
      ]),
    ]);
  });
}
