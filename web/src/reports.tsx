import { useEffect, useState } from 'react';
import { api, saveFile, withQuery } from './api';
import { useRoom } from './room-context';
import type { Member } from './types';
import { bytes, CsvButton, date, ErrorText, Loading, Table, useAction, useData } from './ui';

type ReportName = 'activity' | 'documents' | 'qa' | 'size' | 'audit';
const reports: Record<ReportName, string> = {
  activity: 'Activity by person', documents: 'Activity by document', qa: 'Q&A summary', size: 'Room size', audit: 'Audit trail',
};

interface Activity {
  userId: string; name: string; email: string; teamName: string | null; actions: number; views: number;
  downloads: number; originals: number; questions: number; lastActiveAt: string | null;
}
interface DocActivity {
  id: string; name: string; views: number; downloads: number; originals: number; people: number; lastAt: string | null;
}
interface QaSummary {
  teamId: string; teamName: string; total: number; open: number; answered: number; closed: number;
}
interface Size {
  documents: number; folders: number; versions: number; bytes: number; pages: number;
}
interface AuditRow {
  seq: number; at: string; userId: string; name: string; email: string; action: string;
  targetType: string | null; targetName: string | null; ip: string | null;
}

const auditNames: Record<string, string> = {
  'room.create': 'Created room', 'room.rename': 'Renamed room', 'room.freeze': 'Froze room', 'room.reopen': 'Reopened room', 'room.archive': 'Archived room',
  'team.create': 'Created team', 'team.update': 'Updated team', 'member.add': 'Added person', 'member.update': 'Updated person',
  'member.disable': 'Disabled person', 'member.enable': 'Enabled person',
  'link.invite': 'Issued invite link', 'link.reset': 'Issued password reset link', 'terms.accept': 'Accepted terms',
  'folder.create': 'Created folder', 'node.rename': 'Renamed item', 'node.move': 'Moved item',
  'node.disable': 'Disabled item', 'node.enable': 'Enabled item', 'grant.set': 'Changed access', 'watermark.set': 'Updated watermark',
  'document.upload': 'Uploaded document', 'document.replace': 'Replaced document', 'document.retry': 'Retried processing',
  'document.view': 'Viewed document page', 'document.download': 'Downloaded watermarked PDF', 'document.original': 'Downloaded original PDF',
  'index.export': 'Exported document index', 'question.ask': 'Asked question', 'question.assign': 'Assigned question',
  'question.answer': 'Saved answer', 'question.disclose': 'Disclosed answer', 'question.close': 'Closed question',
  'qa.settings': 'Updated Q&A settings', 'qa.export': 'Exported Q&A', 'report.export': 'Exported report',
};

function auditLabel(action: string) {
  return auditNames[action] ?? action.replace(/[_.]/g, ' ').replace(/^./, (letter) => letter.toUpperCase());
}

export function Reports() {
  const [report, setReport] = useState<ReportName>('activity');
  const { base } = useRoom();
  return <section>
    <div className="page-heading"><h1>Reports</h1></div>
    <div className="report-tabs" aria-label="Reports">{(Object.keys(reports) as ReportName[]).map((key) =>
      <button key={key} aria-pressed={report === key} onClick={() => setReport(key)}>{reports[key]}</button>)}</div>
    {report === 'size' ? <RoomSize /> : report === 'audit' ? <Audit /> :
      <section className="panel">
        <div className="section-heading"><h2>{reports[report]}</h2><CsvButton path={withQuery(base + '/reports/' + report, { format: 'csv' })} filename={report + '-report.csv'} /></div>
        {report === 'activity' ? <ActivityTable /> : report === 'documents' ? <DocumentTable /> : <QaTable />}
      </section>}
  </section>;
}

function EmptyRow({ columns }: { columns: number }) {
  return <tr><td className="empty" colSpan={columns}>No results.</td></tr>;
}

function ActivityTable() {
  const { base } = useRoom();
  const report = useData<Activity[]>(base + '/reports/activity');
  if (!report.data) return <Loading error={report.error} />;
  return <Table name="Activity by person" headings={['Name', 'Email', 'Team', 'Actions', 'Pages viewed', 'Downloads', 'Originals', 'Questions', 'Last active']}>
    {report.data.map((row) => <tr key={row.userId}><td className="row-name">{row.name}</td><td>{row.email}</td><td>{row.teamName ?? '—'}</td>
      <td>{row.actions}</td><td>{row.views}</td><td>{row.downloads}</td><td>{row.originals}</td><td>{row.questions}</td><td>{date(row.lastActiveAt, true)}</td></tr>)}
    {!report.data.length && <EmptyRow columns={9} />}
  </Table>;
}

function DocumentTable() {
  const { base } = useRoom();
  const report = useData<DocActivity[]>(base + '/reports/documents');
  if (!report.data) return <Loading error={report.error} />;
  return <Table name="Activity by document" headings={['Document', 'Pages viewed', 'Downloads', 'Originals', 'People', 'Last opened']}>
    {report.data.map((row) => <tr key={row.id}><td className="row-name">{row.name}</td><td>{row.views}</td><td>{row.downloads}</td>
      <td>{row.originals}</td><td>{row.people}</td><td>{date(row.lastAt, true)}</td></tr>)}
    {!report.data.length && <EmptyRow columns={6} />}
  </Table>;
}

function QaTable() {
  const { base } = useRoom();
  const report = useData<QaSummary[]>(base + '/reports/qa');
  if (!report.data) return <Loading error={report.error} />;
  return <Table name="Q&A summary" headings={['Team', 'Questions', 'Open', 'Answered', 'Closed']}>
    {report.data.map((row) => <tr key={row.teamId}><td className="row-name">{row.teamName ?? '—'}</td>
      <td>{row.total}</td><td>{row.open}</td><td>{row.answered}</td><td>{row.closed}</td></tr>)}
    {!report.data.length && <EmptyRow columns={5} />}
  </Table>;
}

function RoomSize() {
  const { base } = useRoom();
  const report = useData<Size>(base + '/reports/size');
  const action = useAction();
  const size = report.data;
  if (!size) return <section className="panel"><div className="section-heading"><h2>Room size</h2></div><Loading error={report.error} /></section>;
  const rows: [string, number, string?][] = [
    ['Documents', size.documents], ['Folders', size.folders], ['Versions', size.versions], ['Pages', size.pages], ['Storage bytes', size.bytes, bytes(size.bytes)],
  ];
  return <section className="panel">
    <div className="section-heading"><h2>Room size</h2>
      <button disabled={action.busy} onClick={() => void action.run(async () => {
        const csv = ['Metric,Total', ...rows.map(([name, amount]) => name + ',' + amount)].join('\r\n');
        saveFile(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'room-size.csv');
      })}>Export CSV</button>
    </div>
    <ErrorText error={action.error} />
    <dl className="metric-grid">{rows.map(([name, amount, display]) => <div key={name}><dt>{name === 'Storage bytes' ? 'Storage used' : name}</dt>
      <dd>{display ?? amount.toLocaleString()}</dd></div>)}</dl>
  </section>;
}

const auditLimit = 50;

function Audit() {
  const { base } = useRoom();
  const members = useData<Member[]>(base + '/members');
  const [userId, setUserId] = useState('');
  const [action, setAction] = useState('');
  const [actors, setActors] = useState<Record<string, string>>({});
  const path = withQuery(base + '/audit', { userId, action });
  return <section className="panel">
    <div className="section-heading"><h2>Audit trail</h2><CsvButton key={path} path={withQuery(base + '/audit', { userId, action, format: 'csv' })} filename="audit-trail.csv" /></div>
    <div className="filter-bar">
      <label className="inline-field">Person <select value={userId} onChange={(event) => setUserId(event.target.value)}>
        <option value="">Everyone</option>
        {Object.entries({ ...Object.fromEntries(members.data?.map((member) => [member.userId, member.name]) ?? []), ...actors }).sort(([, first], [, second]) => first.localeCompare(second))
          .map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <label className="inline-field">Action <select value={action} onChange={(event) => setAction(event.target.value)}>
        <option value="">All actions</option>
        {Object.entries(auditNames).sort(([, first], [, second]) => first.localeCompare(second)).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select></label>
    </div>
    <ErrorText error={members.error} />
    <AuditTable key={path} base={base} userId={userId} action={action} setActors={setActors} />
  </section>;
}

function AuditTable({ base, userId, action, setActors }: {
  base: string; userId: string; action: string; setActors: React.Dispatch<React.SetStateAction<Record<string, string>>>;
}) {
  const first = useData<AuditRow[]>(withQuery(base + '/audit', { limit: auditLimit, userId, action }));
  const more = useAction();
  const [extra, setExtra] = useState<AuditRow[][]>([]);
  const cursor = (extra.at(-1) ?? first.data)?.at(-1)?.seq;
  const hasMore = (extra.at(-1) ?? first.data)?.length === auditLimit;
  const rows = [...(first.data ?? []), ...extra.flat()];
  useEffect(() => {
    if (!first.data?.length && !extra.length) return;
    const known = [...(first.data ?? []), ...extra.flat()].map((row) => [row.userId, row.name || row.email]);
    setActors((previous) => ({ ...previous, ...Object.fromEntries(known) }));
  }, [first.data, extra, setActors]);

  if (!first.data) return <Loading error={first.error} />;
  return <>
    <Table name="Audit trail" headings={['No.', 'When', 'Person', 'Action', 'Target', 'IP address']}>
      {rows.map((row) => <tr key={row.seq}><td className="numeric">{row.seq}</td><td>{date(row.at, true)}</td>
        <td>{row.name || row.email || '—'}</td><td>{auditLabel(row.action)}</td><td>{row.targetName ?? row.targetType ?? '—'}</td><td>{row.ip ?? '—'}</td></tr>)}
      {!rows.length && <EmptyRow columns={6} />}
    </Table>
    <ErrorText error={more.error} />
    {hasMore && <div className="table-footer"><button disabled={more.busy} onClick={() => void more.run(async () => {
      const page = await api.get<AuditRow[]>(withQuery(base + '/audit', { limit: auditLimit, userId, action, beforeSeq: cursor }));
      setExtra((previous) => [...previous, page]);
    })}>Load more</button></div>}
  </>;
}
