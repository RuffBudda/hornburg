import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from './api';
import { useRoom } from './room-context';
import type { Member, QaData, Question, Team, TreeNode } from './types';
import { Actions, CsvButton, date, ErrorText, Field, Form, label, Loading, Modal, Notice, Pill, Table, useAction, useData, value } from './ui';

export function Questions() {
  const { base, admin, writable } = useRoom();
  const qa = useData<QaData>(base + '/qa');
  const teams = useData<Team[]>(admin ? base + '/teams' : null);
  const members = useData<Member[]>(admin ? base + '/members' : null);
  const action = useAction();
  const [status, setStatus] = useState('');
  const [team, setTeam] = useState('');
  const [selected, setSelected] = useState('');
  const [settings, setSettings] = useState(false);
  const [asking, setAsking] = useState(false);
  const question = qa.data?.questions.find((item) => item.id === selected);
  const rows = qa.data?.questions.filter((item) => (!status || item.status === status) && (!team || item.teamId === team)) ?? [];
  const own = qa.data?.questions.filter((item) => item.mine) ?? [];
  const limits = qa.data?.limits;
  const utcDay = new Date().toISOString().slice(0, 10);
  const today = own.filter((item) => item.createdAt.slice(0, 10) === utcDay).length;
  const dailyRemaining = limits?.daily == null ? null : Math.max(0, limits.daily - today);
  const totalRemaining = limits?.total == null ? null : Math.max(0, limits.total - own.length);

  return <section>
    <div className="page-heading"><h1>Q&amp;A</h1><Actions>
      <CsvButton path={base + '/qa.csv'} filename="questions.csv" />
      {admin ? <>
        <button disabled={!writable || !qa.data} onClick={() => setSettings(true)}>Edit subjects</button>
        <button disabled={action.busy || !writable || !qa.data} onClick={() => void action.run(async () => {
          await api.send(base + '/qa/settings', 'PUT', { paused: !qa.data?.paused });
          qa.refresh();
        })}>{qa.data?.paused ? 'Resume Q&A' : 'Pause Q&A'}</button>
      </> : <button className="primary" disabled={!writable || !qa.data || qa.data.paused || dailyRemaining === 0 || totalRemaining === 0}
        onClick={() => setAsking(true)}>Ask question</button>}
    </Actions></div>
    {qa.data?.paused && <Notice kind="warning">Q&amp;A is paused. Teams cannot submit new questions.</Notice>}
    {!admin && qa.data && <p className="limits">Questions remaining for your team <strong>{dailyRemaining ?? 'Unlimited'}</strong> today (UTC) <span aria-hidden="true">·</span> <strong>{totalRemaining ?? 'Unlimited'}</strong> overall</p>}
    <ErrorText error={action.error || qa.error || teams.error || members.error} />
    {qa.data ? <div className={'qa-layout' + (question ? ' has-detail' : '')}>
      <div className="panel qa-index">
        {admin && <div className="filter-bar">
          <label className="inline-field">Status <select value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">All statuses</option>{['submitted', 'assigned', 'answered', 'disclosed', 'closed'].map((value) => <option key={value} value={value}>{label(value)}</option>)}
          </select></label>
          <label className="inline-field">Team <select value={team} onChange={(event) => setTeam(event.target.value)}>
            <option value="">All teams</option>{teams.data?.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
          </select></label>
        </div>}
        <Table name="Questions" headings={['No.', 'Subject', admin ? 'Team' : 'Audience', 'Status', 'Asked']}>
          {rows.map((item) => <tr key={item.id} className={item.id === selected ? 'selected' : undefined}>
            <td className="numeric">{item.seq}</td><td><button className="text-button row-name" onClick={() => setSelected(item.id)} aria-pressed={selected === item.id}>{item.subject}</button></td>
            <td>{admin ? item.teamName ?? '—' : item.mine ? 'Your team' : 'All teams'}</td>
            <td><Pill value={item.status} /></td><td>{date(item.createdAt)}</td>
          </tr>)}
          {!rows.length && <tr><td className="empty" colSpan={5}>No questions to show.</td></tr>}
        </Table>
      </div>
      {question && <QuestionDetail key={question.id} question={question} questions={qa.data.questions}
        admins={members.data?.filter((member) => member.role === 'room_admin' && !member.disabled) ?? []}
        close={() => setSelected('')} refresh={qa.refresh} select={setSelected} />}
    </div> : !qa.error && <Loading />}
    {asking && qa.data && <AskDialog subjects={qa.data.subjects} own={own} close={() => setAsking(false)} saved={(id) => { qa.refresh(); setSelected(id); }} />}
    {settings && qa.data && <SubjectsDialog subjects={qa.data.subjects} close={() => setSettings(false)} refresh={qa.refresh} />}
  </section>;
}

function AskDialog({ subjects, own, close, saved }: { subjects: string[]; own: Question[]; close: () => void; saved: (id: string) => void }) {
  const { base, writable } = useRoom();
  const tree = useData<TreeNode[]>(base + '/tree');
  const action = useAction();
  const [subject, setSubject] = useState('');
  const [custom, setCustom] = useState(!subjects.length);
  return <Modal title="Ask a question" close={close}>
    <Form submit={(data) => void action.run(async () => {
      const result = await api.send<{ id: string }>(base + '/qa', 'POST', {
        subject: custom ? value(data, 'customSubject') : subject, body: value(data, 'body'),
        docId: value(data, 'document') || undefined, parentId: value(data, 'followup') || undefined,
      });
      saved(result.id);
      close();
    })}>
      {subjects.length > 0 && <Field name="Subject"><select required autoFocus value={custom ? 'custom' : subject ? 'subject-' + subject : ''} onChange={(event) => {
        setCustom(event.target.value === 'custom');
        setSubject(event.target.value.slice(8));
      }}>
        <option value="">Select a subject</option>{[...new Set(subjects)].map((option) => <option key={option} value={'subject-' + option}>{option}</option>)}
        <option value="custom">Other subject</option>
      </select></Field>}
      {custom && <Field name={subjects.length ? 'Other subject' : 'Subject'}><input name="customSubject" required maxLength={200} autoFocus={!subjects.length} /></Field>}
      <Field name="Question"><textarea name="body" required rows={5} maxLength={10000} /></Field>
      <Field name="Related document (optional)"><select name="document" disabled={!tree.data}><option value="">None</option>
        {tree.data?.filter((node) => node.kind === 'document').map((node) => <option key={node.id} value={node.id}>{node.index} {node.name}</option>)}
      </select></Field>
      <Field name="Follow up to (optional)"><select name="followup"><option value="">None</option>
        {own.map((item) => <option key={item.id} value={item.id}>#{item.seq} {item.subject}</option>)}
      </select></Field>
      <ErrorText error={action.error || tree.error} />
      <Actions><button type="button" onClick={close}>Cancel</button><button className="primary" disabled={action.busy || !writable}>Submit question</button></Actions>
    </Form>
  </Modal>;
}

function QuestionDetail({ question: q, questions, admins, close, refresh, select }: {
  question: Question; questions: Question[]; admins: Member[]; close: () => void; refresh: () => void; select: (id: string) => void;
}) {
  const { base, admin, writable } = useRoom();
  const action = useAction();
  const mutable = q.status !== 'closed' && q.status !== 'disclosed';
  const parent = questions.find((item) => item.id === q.parentId);
  const path = base + '/qa/' + q.id;
  const mayEdit = writable && mutable;
  function change(operation: string, body?: object) {
    void action.run(async () => {
      await api.send(path + '/' + operation, 'POST', body);
      refresh();
    });
  }
  return <aside className="panel question-detail" aria-label="Question details">
    <div className="section-heading"><Pill value={q.status} /><button className="icon-button" aria-label="Close question details" onClick={close}>×</button></div>
    <div className="question-content">
      <h2>#{q.seq} {q.subject}</h2>
      <p className="muted">{[q.askedByName, admin ? q.teamName : q.mine ? 'Your team' : 'Disclosed to all teams', date(q.createdAt, true)].filter(Boolean).join(' · ')}</p>
      {q.docId && q.docName && <p>Document <Link to={base + '/documents/' + q.docId}>{q.docName}</Link></p>}
      {parent && <p>Follow-up to <button className="text-button" onClick={() => select(parent.id)}>#{parent.seq} {parent.subject}</button></p>}
      <p className="pre-wrap">{q.body}</p>
      {admin && <section className="question-admin">
        <Form submit={(data) => change('assign', { userId: value(data, 'assignee') || null })}>
          <Field name="Assigned to"><select name="assignee" key={q.assignedTo ?? ''} defaultValue={q.assignedTo ?? ''} disabled={!mayEdit || action.busy}>
            <option value="">Unassigned</option>{q.assignedTo && !admins.some((member) => member.userId === q.assignedTo) &&
              <option value={q.assignedTo}>{q.assignedToName ?? 'Unavailable'}</option>}
            {admins.map((member) => <option key={member.userId} value={member.userId}>{member.name}</option>)}
          </select></Field>
          <Actions><button disabled={!mayEdit || action.busy}>Save assignment</button></Actions>
        </Form>
        {mutable && <Form submit={(data) => change('answer', { body: value(data, 'answer') })}>
          <Field name="Answer draft"><textarea name="answer" key={q.answeredAt ?? ''} rows={4} maxLength={20000} defaultValue={q.answer ?? ''} required readOnly={!writable} /></Field>
          <Actions><button className="primary" disabled={!writable || action.busy}>Save answer</button></Actions>
        </Form>}
        {q.disclosure && <p className="muted">Disclosed to {q.disclosure === 'team' ? 'the asking team' : 'all teams'}</p>}
        {q.status !== 'closed' && <Actions>
          <button disabled={!writable || action.busy || !q.answer || q.disclosure === 'team'} onClick={() => change('disclose', { scope: 'team' })}>Disclose to team</button>
          <button disabled={!writable || action.busy || !q.answer || q.disclosure === 'all'} onClick={() => change('disclose', { scope: 'all' })}>Disclose to all</button>
          <button disabled={!writable || action.busy} onClick={() => change('close')}>Close question</button>
        </Actions>}
        <ErrorText error={action.error} />
      </section>}
      {q.answer && (!admin || !mutable) && <div className="question-answer"><h3>Answer</h3><p className="pre-wrap">{q.answer}</p>
        <p className="muted">{date(q.answeredAt, true)}</p></div>}
      {!admin && !q.answer && <p className="muted">No answer has been shared.</p>}
    </div>
  </aside>;
}

function SubjectsDialog({ subjects, close, refresh }: { subjects: string[]; close: () => void; refresh: () => void }) {
  const { base, writable } = useRoom();
  const action = useAction();
  const [error, setError] = useState('');
  return <Modal title="Edit Q&A subjects" close={close}>
    <Form submit={(data) => {
      const lines = [...new Set(value(data, 'subjects').split('\n').map((line) => line.trim()).filter(Boolean))];
      if (lines.length > 50 || lines.some((line) => line.length > 120)) {
        setError('Enter up to 50 subjects, with up to 120 characters each.');
        return;
      }
      setError('');
      void action.run(async () => {
        await api.send(base + '/qa/settings', 'PUT', { subjects: lines });
        refresh();
        close();
      });
    }}>
      <Field name="Subjects (one per line)"><textarea name="subjects" defaultValue={subjects.join('\n')} rows={8} autoFocus /></Field>
      <ErrorText error={error || action.error} /><Actions><button type="button" onClick={close}>Cancel</button><button className="primary" disabled={!writable || action.busy}>Save subjects</button></Actions>
    </Form>
  </Modal>;
}
