import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, apiUrl, processingError, readable, withQuery } from './api';
import { useRoom } from './room-context';
import type { Grant, Right, Team, TreeNode, Version } from './types';
import { Actions, bytes, CsvButton, date, ErrorText, Field, Form, label, Loading, Modal, NameDialog, Notice, Pill, RowMenu, Table, useAction, useData, value } from './ui';
import { droppedFiles, selectedFiles, type UploadEntry, validatePdf } from './uploads';

type NodeDialog = { kind: 'rename' | 'move' | 'permissions' | 'history' | 'replace'; node: TreeNode } | { kind: 'folder' };
type UploadRow = { id: string; name: string; progress: number; state: 'Waiting' | 'Uploading' | 'Queued' | 'Created' | 'Failed'; error?: string; document?: { id: string; n: number } };

function splitTree(nodes: TreeNode[]) {
  const groups = new Map<string | null, TreeNode[]>();
  for (const node of nodes) {
    const group = groups.get(node.parentId) ?? [];
    group.push(node);
    groups.set(node.parentId, group);
  }
  return groups;
}

export function Documents() {
  const { base, admin, writable } = useRoom();
  const [viewAs, setViewAs] = useState('');
  const teams = useData<Team[]>(admin ? base + '/teams' : null);
  const [folder, setFolder] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [searchText, setSearchText] = useState('');
  const [query, setQuery] = useState('');
  const [drawer, setDrawer] = useState(false);
  const [dialog, setDialog] = useState<NodeDialog>();
  const [over, setOver] = useState(false);
  const [uploads, setUploads] = useState<UploadRow[]>([]);
  const controller = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const directoryInput = useRef<HTMLInputElement>(null);
  const action = useAction();
  const uploadAction = useAction();
  const tree = useData<TreeNode[]>(withQuery(base + '/tree', { viewAs }));
  const search = useData<TreeNode[]>(query ? withQuery(base + '/search', { q: query, viewAs }) : null);
  const nodes = useMemo(() => tree.data ?? [], [tree.data]);
  const groups = useMemo(() => splitTree(nodes), [nodes]);
  const current = nodes.find((node) => node.id === folder);
  const rows = query ? search.data ?? [] : groups.get(current?.id ?? null) ?? [];
  const manage = admin && !viewAs;
  const canEdit = manage && writable;
  const busy = action.busy || uploadAction.busy;
  const processing = manage && nodes.some((node) => node.version?.status === 'processing');

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(searchText.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  useEffect(() => {
    if (!processing) return;
    const timer = window.setInterval(() => {
      tree.refresh();
      if (query) search.refresh();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [processing, tree.refresh, search.refresh, query]);

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => { directoryInput.current?.setAttribute('webkitdirectory', ''); }, [canEdit]);

  const refresh = useCallback(() => {
    tree.refresh();
    search.refresh();
  }, [tree.refresh, search.refresh]);

  function openFolder(id: string | null) {
    setFolder(id);
    setDrawer(false);
    setSearchText('');
    setQuery('');
    if (id) {
      setExpanded((previous) => {
        const next = new Set(previous);
        for (let node = nodes.find((entry) => entry.id === id); node; node = nodes.find((entry) => entry.id === node?.parentId)) {
          next.add(node.id);
        }
        return next;
      });
    }
  }

  function upload(read: () => Promise<UploadEntry[]>) {
    if (!canEdit || controller.current || action.busy) return;
    const transaction = new AbortController();
    controller.current = transaction;
    const signal = transaction.signal;
    void uploadAction.run(async () => {
      try {
        const entries = await read();
        if (signal.aborted) return;
        const jobs = entries.map((entry) => ({ ...entry, id: crypto.randomUUID() }));
        const update = (id: string, fields: Partial<UploadRow>) => {
          if (!signal.aborted) setUploads((previous) => previous.map((row) => row.id === id ? { ...row, ...fields } : row));
        };
        setUploads(jobs.map((job) => ({ id: job.id, name: job.segments.join('/'), progress: 0, state: 'Waiting' })));
        const folders = new Map<string | null, Map<string, string>>();
        function remember(parent: string | null, name: string, id: string) {
          const children = folders.get(parent) ?? new Map<string, string>();
          if (!children.has(name)) children.set(name, id);
          folders.set(parent, children);
        }
        for (const node of nodes) {
          if (node.kind === 'folder') remember(node.parentId, node.name, node.id);
        }
        for (const job of jobs) {
          if (signal.aborted) return;
          try {
            if (job.error) {
              update(job.id, { state: 'Failed', error: job.error });
              continue;
            }
            if (job.file) await validatePdf(job.file);
            let parentId = current?.id ?? null;
            const segments = job.file ? job.segments.slice(0, -1) : job.segments;
            for (const name of segments) {
              if (signal.aborted) return;
              let id = folders.get(parentId)?.get(name);
              if (!id) {
                id = (await api.send<{ id: string }>(base + '/folders', 'POST', { name, parentId })).id;
                remember(parentId, name, id);
              }
              parentId = id;
            }
            if (job.file) {
              update(job.id, { state: 'Uploading' });
              const name = job.segments.at(-1) ?? job.file.name;
              const uploaded = await api.upload(withQuery(base + '/documents', { name, parentId: parentId ?? undefined }), job.file,
                (progress) => update(job.id, { progress }), signal);
              update(job.id, { state: 'Queued', progress: 100, document: uploaded });
            } else {
              update(job.id, { state: 'Created', progress: 100 });
            }
            if (!signal.aborted) refresh();
          } catch (error) {
            update(job.id, { state: 'Failed', error: readable(error) });
            if (!signal.aborted) refresh();
          }
        }
      } finally {
        controller.current = null;
      }
    });
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    setOver(false);
    upload(() => droppedFiles(event.dataTransfer));
  }

  function chooseFiles(files: FileList | null) {
    if (files?.length) {
      const entries = selectedFiles(files);
      upload(() => Promise.resolve(entries));
    }
  }

  function foldersAt(id: string | null) {
    return (groups.get(id) ?? []).filter((node) => node.kind === 'folder');
  }

  function treeList(id: string | null) {
    const folders = foldersAt(id);
    if (!folders.length) return null;
    return <ul className="folder-list">{folders.map((node) => {
      const open = expanded.has(node.id);
      const hasChildren = foldersAt(node.id).length > 0;
      return <li key={node.id}>
        <div className={'folder-line' + (folder === node.id ? ' selected' : '')}>
          {hasChildren ? <button className="tree-toggle" aria-label={(open ? 'Collapse ' : 'Expand ') + node.name} aria-expanded={open} onClick={() => setExpanded((previous) => {
            const next = new Set(previous);
            if (next.has(node.id)) next.delete(node.id); else next.add(node.id);
            return next;
          })}>{open ? '▾' : '▸'}</button> : <span className="tree-indent" />}
          <button className="folder-button" aria-current={folder === node.id ? 'location' : undefined} onClick={() => openFolder(node.id)}>
            <span className="folder-glyph" aria-hidden="true" /> <span>{node.index} {node.name}</span>
          </button>
        </div>
        {open && treeList(node.id)}
      </li>;
    })}</ul>;
  }
  function treeContent() {
    return <>
      <button className={'folder-button root-folder' + (!current ? ' selected' : '')} aria-current={!current ? 'location' : undefined} onClick={() => openFolder(null)}>
        <span className="folder-glyph" aria-hidden="true" /> All documents
      </button>
      {treeList(null)}
    </>;
  }

  const close = () => setDialog(undefined);
  const viewTeam = teams.data?.find((team) => team.id === viewAs);
  const statusColumn = manage ? ['Status', 'Actions'] : [];
  const currentActions = current && manage && <NodeActions node={current} editable={canEdit} disabled={busy} open={setDialog} mutate={mutate} />;

  function mutate(node: TreeNode, operation: 'toggle' | 'retry') {
    void action.run(async () => {
      const path = operation === 'retry' ? '/documents/' + node.id + '/versions/' + node.version?.n + '/retry' :
        '/nodes/' + node.id + (node.disabled ? '/enable' : '/disable');
      await api.send(base + path, 'POST');
      refresh();
    });
  }

  return <section>
    <div className="page-heading"><h1>Documents</h1><Actions>
      {admin && <label className="inline-field">View as <select value={viewAs} disabled={busy || !teams.data} onChange={(event) => {
        setViewAs(event.target.value);
        setFolder(null);
        setExpanded(new Set());
      }}><option value="">Administrator</option>{teams.data?.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}</select></label>}
      {!viewAs && nodes.some((node) => node.kind === 'document' && (node.right === 'download' || node.right === 'original') && node.version?.status === 'ready') &&
        <a className="button" download href={apiUrl(withQuery(base + '/bulk.zip', { folderId: folder ?? '' }))}>{folder ? 'Download folder' : 'Download all'}</a>}
      {!viewAs && <CsvButton path={base + '/index.csv'} filename="document-index.csv">Export index</CsvButton>}
    </Actions></div>
    <ErrorText error={teams.error || action.error || uploadAction.error} />
    {viewAs && <Notice>Viewing the document index as {viewTeam?.name ?? 'the selected team'}. To open documents, return to Administrator.</Notice>}
    <div className="document-layout">
      <nav className="folder-panel panel" aria-label="Document folders"><h2>Folders</h2>{treeContent()}</nav>
      <div className="document-main">
        <div className="document-toolbar">
          <button className="folder-drawer-button" onClick={() => setDrawer(true)}>Folders</button>
          <div className="search-field"><input type="search" aria-label="Search documents" placeholder="Search by name or index" value={searchText} onChange={(event) => setSearchText(event.target.value)} /></div>
          {manage && <Actions>
            <button disabled={!canEdit || busy} onClick={() => setDialog({ kind: 'folder' })}>New folder</button>
            <button disabled={!canEdit || busy} onClick={() => directoryInput.current?.click()}>Upload folder</button>
            <button className="primary" disabled={!canEdit || busy} onClick={() => fileInput.current?.click()}>Upload PDFs</button>
          </Actions>}
          {canEdit && <>
            <input ref={fileInput} type="file" accept=".pdf,application/pdf" multiple hidden onChange={(event) => { chooseFiles(event.currentTarget.files); event.currentTarget.value = ''; }} />
            <input ref={directoryInput} type="file" multiple hidden onChange={(event) => { chooseFiles(event.currentTarget.files); event.currentTarget.value = ''; }} />
          </>}
        </div>
        {uploads.length > 0 && <section aria-label="Upload progress" className="upload-list panel">
          <div className="section-heading"><h2>Uploads</h2><button disabled={busy} onClick={() => setUploads([])}>Clear</button></div>
          <ul>{uploads.map((item) => {
            const version = nodes.find((node) => node.id === item.document?.id)?.version;
            const uploaded = version?.n === item.document?.n ? version : null;
            const state = uploaded ? label(uploaded.status) : item.state;
            const error = uploaded?.status === 'failed' ? processingError(uploaded.error) : item.error;
            return <li key={item.id}><span>{item.name}</span>
              <span aria-live="polite">{item.state === 'Uploading' ? <progress max={100} value={item.progress} aria-label={'Uploading ' + item.name} /> : state}</span>
              {error && <span className="error-text" role="status">{error}</span>}
            </li>;
          })}</ul>
        </section>}
        <div className={'index-panel' + (over ? ' drag-over' : '')}
          onDragOver={canEdit ? (event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setOver(true); } } : undefined}
          onDragLeave={canEdit ? (event) => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setOver(false); } : undefined}
          onDrop={canEdit ? drop : undefined}>
          <div className="index-heading"><div>
            {current && !query && <button className="text-button breadcrumb" onClick={() => openFolder(current.parentId)}>← {nodes.find((item) => item.id === current.parentId)?.name ?? 'All documents'}</button>}
            <h2>{query ? 'Search results' : current?.name ?? 'Document index'}</h2>
          </div>{!query && currentActions}</div>
          {(!tree.data || (query && !search.data)) ? <Loading error={tree.error || search.error} /> :
            <>
            <ErrorText error={tree.error || search.error} />
            <Table name="Document index" headings={['Index', 'Name', 'Pages', 'Uploaded', ...statusColumn]}>
              {rows.map((node) => <tr key={node.id}>
                <td className="numeric">{node.index}</td>
                <td><div className="node-name">
                  <span className={node.kind === 'folder' ? 'folder-glyph' : 'file-glyph'} aria-hidden="true" />
                  {node.kind === 'folder' ? <button className="text-button row-name" onClick={() => openFolder(node.id)}>{node.name}</button> :
                    viewAs || !node.version ? <span>{node.name}</span> : <Link className="row-name" to={base + '/documents/' + node.id}>{node.name}</Link>}
                </div></td>
                <td>{node.version?.pages ?? '—'}</td><td>{date(node.version?.uploadedAt)}</td>
                {manage && <><td><NodeStatus node={node} /></td><td><NodeActions node={node} editable={canEdit} disabled={busy} open={setDialog} mutate={mutate} /></td></>}
              </tr>)}
              {!rows.length && <tr><td className="empty" colSpan={4 + statusColumn.length}>{query ? 'No matches.' : 'This folder is empty.'}</td></tr>}
            </Table></>}
          {canEdit && <div className="drop-hint">{over ? 'Drop to upload here' : 'Drop PDFs or folders here to upload.'}</div>}
        </div>
      </div>
    </div>
    {drawer && <Modal title="Folders" close={() => setDrawer(false)} className="folder-drawer">{treeContent()}</Modal>}
    {dialog?.kind === 'folder' && <NameDialog title="New folder" button="Create folder" max={255} close={close} save={async (name) => {
      await api.send(base + '/folders', 'POST', { name, parentId: current?.id ?? null });
      refresh();
    }} />}
    {dialog?.kind === 'rename' && <NameDialog title={'Rename ' + dialog.node.kind} button="Save name" initial={dialog.node.name} max={255} close={close} save={async (name) => {
      await api.send(base + '/nodes/' + dialog.node.id, 'PATCH', { name });
      refresh();
    }} />}
    {dialog?.kind === 'move' && <MoveDialog node={dialog.node} nodes={nodes} close={close} refresh={refresh} />}
    {dialog?.kind === 'permissions' && <Permissions node={dialog.node} nodes={nodes} teams={teams.data ?? []} close={close} />}
    {dialog?.kind === 'history' && <History node={dialog.node} close={close} refresh={refresh} />}
    {dialog?.kind === 'replace' && <Replace node={dialog.node} close={close} refresh={refresh} />}
  </section>;
}

function NodeStatus({ node }: { node: TreeNode }) {
  return <div className="node-status">
    {node.disabled && <Pill value="disabled" />}
    {node.version && <Pill value={node.version.status} />}
    {!node.disabled && !node.version && <Pill value="enabled" />}
    {node.version?.status === 'failed' && <small className="error-text">{processingError(node.version.error)}</small>}
  </div>;
}

function NodeActions({ node, editable, disabled, open, mutate }: {
  node: TreeNode;
  editable: boolean;
  disabled: boolean;
  open: (dialog: NodeDialog) => void;
  mutate: (node: TreeNode, operation: 'toggle' | 'retry') => void;
}) {
  const items: { text: string; run: () => void; readonly?: boolean }[] = [
    { text: 'Permissions', run: () => open({ kind: 'permissions', node }), readonly: true },
    { text: 'Rename', run: () => open({ kind: 'rename', node }) },
    { text: 'Move', run: () => open({ kind: 'move', node }) },
    { text: node.disabled ? 'Enable' : 'Disable', run: () => mutate(node, 'toggle') },
  ];
  if (node.kind === 'document') items.push(
    { text: 'Version history', run: () => open({ kind: 'history', node }), readonly: true },
    { text: 'Replace PDF', run: () => open({ kind: 'replace', node }) },
  );
  return <div className="row-actions">
    {node.version?.status === 'failed' && <button disabled={!editable || disabled} onClick={() => mutate(node, 'retry')}>Retry</button>}
    <RowMenu name={node.name} items={items.map((item) => ({ ...item, disabled: !item.readonly && (!editable || disabled) }))} />
  </div>;
}

function MoveDialog({ node, nodes, close, refresh }: { node: TreeNode; nodes: TreeNode[]; close: () => void; refresh: () => void }) {
  const { base, writable } = useRoom();
  const action = useAction();
  const [parentId, setParentId] = useState(node.parentId ?? '');
  const siblings = nodes.filter((item) => item.parentId === (parentId || null) && item.id !== node.id);
  const initial = nodes.filter((item) => item.parentId === node.parentId).findIndex((item) => item.id === node.id);
  return <Modal title={'Move ' + node.name} close={close}>
    <Form submit={(data) => void action.run(async () => {
      await api.send(base + '/nodes/' + node.id + '/move', 'POST', { parentId: parentId || null, position: Number(value(data, 'position')) });
      refresh();
      close();
    })}>
      <Field name="Destination folder"><select value={parentId} onChange={(event) => setParentId(event.target.value)}>
        <option value="">All documents</option>
        {nodes.filter((candidate) => candidate.kind === 'folder' && candidate.id !== node.id && !candidate.index.startsWith(node.index + '.')).map((candidate) =>
          <option key={candidate.id} value={candidate.id}>{candidate.index} {candidate.name}</option>)}
      </select></Field>
      <Field name="Position"><select key={parentId} name="position" defaultValue={parentId === (node.parentId ?? '') && initial >= 0 ? initial : siblings.length}>
        {siblings.map((sibling, index) => <option key={sibling.id} value={index}>Before {sibling.index} {sibling.name}</option>)}
        <option value={siblings.length}>At the end</option>
      </select></Field>
      <ErrorText error={action.error} /><Actions><button type="button" onClick={close}>Cancel</button><button className="primary" disabled={!writable || action.busy}>Move</button></Actions>
    </Form>
  </Modal>;
}

function Permissions({ node, nodes, teams, close }: { node: TreeNode; nodes: TreeNode[]; teams: Team[]; close: () => void }) {
  const { base, writable } = useRoom();
  const grants = useData<Grant[]>(base + '/grants');
  const [changes, setChanges] = useState<Record<string, Right | null>>({});
  const action = useAction();
  const chain: TreeNode[] = [];
  for (let parent = nodes.find((item) => item.id === node.parentId); parent; parent = nodes.find((item) => item.id === parent?.parentId)) {
    chain.push(parent);
  }
  return <Modal title={'Permissions · ' + node.name} close={close}>
    <ErrorText error={action.error || grants.error} />
    {grants.data ? <Table name="Team permissions" headings={['Team', 'Access', 'Inherited access']}>
      {teams.map((team) => {
        const explicit = team.id in changes ? changes[team.id] : grants.data?.find((grant) => grant.teamId === team.id && grant.nodeId === node.id)?.right;
        const inherited = chain.map((parent) => grants.data?.find((grant) => grant.teamId === team.id && grant.nodeId === parent.id)?.right).find((right) => right !== undefined) ?? 'none';
        return <tr key={team.id}>
          <td>{team.name}</td><td><select aria-label={'Access for ' + team.name} disabled={!writable || action.busy} value={explicit ?? 'inherit'} onChange={(event) => {
            const selected = event.target.value as Right | 'inherit';
            const right = selected === 'inherit' ? null : selected;
            void action.run(async () => {
              await api.send(base + '/grants', 'PUT', { teamId: team.id, nodeId: node.id, right });
              setChanges((previous) => ({ ...previous, [team.id]: right }));
            });
          }}><option value="inherit">Inherit</option><option value="none">None</option><option value="view">View</option><option value="download">Download</option><option value="original">Original</option></select></td>
          <td className="muted">{explicit == null ? label(inherited) : '—'}</td>
        </tr>;
      })}
      {!teams.length && <tr><td className="empty" colSpan={3}>Add a team in People to set its access.</td></tr>}
    </Table> : !grants.error && <Loading />}
    <Actions><button onClick={close}>Done</button></Actions>
  </Modal>;
}

function History({ node, close, refresh }: { node: TreeNode; close: () => void; refresh: () => void }) {
  const { base, writable } = useRoom();
  const path = base + '/documents/' + node.id + '/versions';
  const history = useData<(Version & { uploadedByName: string | null })[]>(path);
  const action = useAction();
  const processing = history.data?.some((version) => version.status === 'processing');
  useEffect(() => {
    if (!processing) return;
    const timer = window.setInterval(() => {
      history.refresh();
      refresh();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [history.refresh, processing, refresh]);
  return <Modal title={'Version history · ' + node.name} close={close} className="wide-dialog">
    <ErrorText error={action.error || history.error} />
    {history.data ? <Table name="Version history" headings={['Version', 'Uploaded', 'Uploaded by', 'Pages', 'Size', 'Status']}>
      {history.data.map((version) => <tr key={version.n}>
        <td>{version.n}</td><td>{date(version.uploadedAt, true)}</td><td>{version.uploadedByName ?? '—'}</td><td>{version.pages ?? '—'}</td><td>{bytes(version.sizeBytes)}</td>
        <td><div className="node-status"><Pill value={version.status} />{version.status === 'failed' && <>
          <small className="error-text">{processingError(version.error)}</small>
          <button disabled={!writable || action.busy} onClick={() => void action.run(async () => {
            await api.send(path + '/' + version.n + '/retry', 'POST');
            history.refresh();
            refresh();
          })}>Retry</button>
        </>}</div></td>
      </tr>)}
    </Table> : !history.error && <Loading />}
    <Actions><button onClick={close}>Done</button></Actions>
  </Modal>;
}

function Replace({ node, close, refresh }: { node: TreeNode; close: () => void; refresh: () => void }) {
  const { base, writable } = useRoom();
  const action = useAction();
  const [percent, setPercent] = useState<number>();
  const controller = useRef<AbortController>(null);
  useEffect(() => () => controller.current?.abort(), []);
  return <Modal title={'Replace PDF · ' + node.name} close={close}>
    <Form submit={(data) => void action.run(async () => {
      const file = data.get('file');
      if (!(file instanceof File)) return;
      await validatePdf(file);
      const request = new AbortController();
      controller.current = request;
      setPercent(0);
      try {
        await api.upload(base + '/documents/' + node.id + '/versions', file, setPercent, request.signal);
        refresh();
        close();
      } finally { setPercent(undefined); }
    })}>
      <p>Upload a new version. The current version stays available while the replacement is processed.</p>
      <Field name="PDF file (up to 50 MB)"><input type="file" name="file" accept=".pdf,application/pdf" required /></Field>
      {percent !== undefined && <progress max={100} value={percent} aria-label="Uploading replacement" />}
      <ErrorText error={action.error} /><Actions><button type="button" onClick={close}>Cancel</button><button className="primary" disabled={!writable || action.busy}>Upload replacement</button></Actions>
    </Form>
  </Modal>;
}
