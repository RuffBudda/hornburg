import type { Actor, Right, Role, RoomStatus } from '../env';
import { DEFAULT_WATERMARK, type WatermarkSettings } from '../pdf/stamp';
import { HttpError, now } from '../util';
import { indexNumbers } from './numbering';
import { resolveRight } from './rights';
import { ROOM_SCHEMA } from './schema';

export interface Who {
  role: Role;
  isAdmin: boolean;
  teamId: string | null;
}

export interface NodeRow {
  id: string;
  parent_id: string | null;
  kind: 'folder' | 'document';
  name: string;
  position: number;
  disabled: number;
  created_at: string;
}

export interface VersionInfo {
  n: number;
  pages: number | null;
  sizeBytes: number;
  status: 'processing' | 'ready' | 'failed';
  error: string | null;
  uploadedAt: string;
}

export interface TreeNode {
  id: string;
  parentId: string | null;
  kind: 'folder' | 'document';
  name: string;
  index: string;
  right: Right;
  disabled: boolean;
  version: VersionInfo | null;
}

type Row = Record<string, SqlStorageValue>;

/**
 * Everything a room knows and every rule it enforces. Lives inside the room's
 * Durable Object, so all of it runs single-threaded against that room's SQLite.
 */
export class RoomCore {
  constructor(
    private storage: DurableObjectStorage,
    readonly sql: SqlStorage = storage.sql,
  ) {
    for (const statement of ROOM_SCHEMA.split(';')) {
      if (statement.trim()) this.sql.exec(statement);
    }
    // Rooms created before access expiry existed gain the column here.
    if (!this.all<{ name: string }>("SELECT name FROM pragma_table_info('members')").some((c) => c.name === 'expires_at'))
      this.run('ALTER TABLE members ADD COLUMN expires_at TEXT');
  }

  all<T = Row>(query: string, ...args: unknown[]): T[] {
    return this.sql.exec(query, ...(args as SqlStorageValue[])).toArray() as T[];
  }

  first<T = Row>(query: string, ...args: unknown[]): T | null {
    return (this.all<T>(query, ...args)[0] ?? null) as T | null;
  }

  run(query: string, ...args: unknown[]): void {
    this.sql.exec(query, ...(args as SqlStorageValue[]));
  }

  tx<T>(fn: () => T): T {
    return this.storage.transactionSync(fn);
  }

  // ---- settings -----------------------------------------------------------

  setting(key: string): string | null {
    return this.first<{ value: string }>('SELECT value FROM settings WHERE key = ?', key)?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
  }

  status(): RoomStatus {
    return (this.setting('status') as RoomStatus | null) ?? 'active';
  }

  roomName(): string {
    return this.setting('name') ?? '';
  }

  watermark(): WatermarkSettings {
    const raw = this.setting('watermark');
    return raw ? (JSON.parse(raw) as WatermarkSettings) : DEFAULT_WATERMARK;
  }

  assertWritable(): void {
    if (this.status() !== 'active') throw new HttpError(409, 'room_not_active');
  }

  // ---- who is asking ------------------------------------------------------

  termsPending(userId: string, teamId: string | null): boolean {
    if (!teamId) return false;
    const team = this.first<{ terms_text: string | null; terms_version: number }>(
      'SELECT terms_text, terms_version FROM teams WHERE id = ?',
      teamId,
    );
    if (!team?.terms_text) return false;
    return !this.first(
      'SELECT 1 AS x FROM terms_accepted WHERE user_id = ? AND team_id = ? AND terms_version = ?',
      userId,
      teamId,
      team.terms_version,
    );
  }

  /**
   * The one place that decides whether a caller may act in this room.
   * Throws 403 for anyone who is not an enabled member with the needed role
   * or whose access has run out,
   * and 428 for a team member who has not yet accepted their team's terms.
   */
  gate(actor: Actor, need: 'admin' | 'member', opts: { allowPendingTerms?: boolean } = {}): Who {
    if (!this.setting('room_id')) throw new HttpError(404, 'not_found');
    const status = this.status();
    let member = this.first<{ team_id: string | null; role: Role; disabled: number; expires_at: string | null }>(
      'SELECT team_id, role, disabled, expires_at FROM members WHERE user_id = ?',
      actor.userId,
    );
    if (actor.firmAdmin) {
      // Admins of the owning firm administer every one of its rooms.
      if (!member) {
        this.run(
          "INSERT INTO members (user_id, team_id, role, email, name, added_at) VALUES (?, NULL, 'room_admin', ?, ?, ?)",
          actor.userId,
          actor.email,
          actor.name,
          now(),
        );
      }
      member = { team_id: null, role: 'room_admin', disabled: 0, expires_at: null };
    }
    if (!member || member.disabled) throw new HttpError(403, 'forbidden');
    if (member.expires_at && Date.parse(member.expires_at) <= Date.now()) throw new HttpError(403, 'access_expired');
    const isAdmin = member.role === 'room_admin';
    if (status === 'archived' && !actor.firmAdmin) throw new HttpError(403, 'room_archived');
    if (status === 'frozen' && !isAdmin) throw new HttpError(403, 'room_frozen');
    if (need === 'admin' && !isAdmin) throw new HttpError(403, 'forbidden');
    if (!isAdmin && !opts.allowPendingTerms && this.termsPending(actor.userId, member.team_id))
      throw new HttpError(428, 'terms_required');
    return { role: member.role, isAdmin, teamId: isAdmin ? null : member.team_id };
  }

  // ---- audit --------------------------------------------------------------

  /** Appends to the audit trail. Rows are never updated or deleted. */
  audit(actor: Actor, action: string, target?: { type: string; id: string }, detail: object = {}): void {
    this.run(
      `INSERT INTO audit (at, user_id, email, name, action, target_type, target_id, detail_json, ip, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      now(),
      actor.userId,
      actor.email,
      actor.name,
      action,
      target?.type ?? null,
      target?.id ?? null,
      JSON.stringify(detail),
      actor.ip,
      actor.userAgent,
    );
  }

  // ---- tree ---------------------------------------------------------------

  node(id: string): NodeRow | null {
    return this.first<NodeRow>('SELECT * FROM nodes WHERE id = ?', id);
  }

  requireNode(id: string, kind?: 'folder' | 'document'): NodeRow {
    const node = this.node(id);
    if (!node || (kind && node.kind !== kind)) throw new HttpError(404, 'not_found');
    return node;
  }

  siblings(parentId: string | null): NodeRow[] {
    return parentId === null
      ? this.all<NodeRow>('SELECT * FROM nodes WHERE parent_id IS NULL ORDER BY position')
      : this.all<NodeRow>('SELECT * FROM nodes WHERE parent_id = ? ORDER BY position', parentId);
  }

  /** Rewrites positions so they run 0..n-1 in the given order. */
  reposition(ids: string[]): void {
    ids.forEach((id, i) => this.run('UPDATE nodes SET position = ? WHERE id = ?', i, id));
  }

  insertNode(id: string, parentId: string | null, kind: 'folder' | 'document', name: string): void {
    if (parentId !== null) this.requireNode(parentId, 'folder');
    const position = this.siblings(parentId).length;
    this.run(
      'INSERT INTO nodes (id, parent_id, kind, name, position, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      id,
      parentId,
      kind,
      name,
      position,
      now(),
    );
  }

  teamGrants(teamId: string): Map<string, Right> {
    return new Map(
      this.all<{ node_id: string; right: Right }>('SELECT node_id, right FROM grants WHERE team_id = ?', teamId).map(
        (g) => [g.node_id, g.right],
      ),
    );
  }

  private versionsByDoc(): { latest: Map<string, VersionInfo>; ready: Map<string, VersionInfo> } {
    const latest = new Map<string, VersionInfo>();
    const ready = new Map<string, VersionInfo>();
    const rows = this.all<{
      doc_id: string;
      n: number;
      page_count: number | null;
      size_bytes: number;
      status: VersionInfo['status'];
      error: string | null;
      uploaded_at: string;
    }>('SELECT doc_id, n, page_count, size_bytes, status, error, uploaded_at FROM versions ORDER BY n');
    for (const r of rows) {
      const info: VersionInfo = {
        n: r.n,
        pages: r.page_count,
        sizeBytes: r.size_bytes,
        status: r.status,
        error: r.error,
        uploadedAt: r.uploaded_at,
      };
      latest.set(r.doc_id, info);
      if (r.status === 'ready') ready.set(r.doc_id, info);
    }
    return { latest, ready };
  }

  /**
   * The tree as one audience sees it. `teamId === null` is the admin view:
   * everything, with full rights. For a team: only nodes it has a right on,
   * that are enabled all the way up and (for documents) ready to read, plus
   * the folders needed to reach them.
   */
  tree(teamId: string | null, isAdmin: boolean): TreeNode[] {
    const rows = this.all<NodeRow>('SELECT * FROM nodes');
    const numbers = indexNumbers(rows.map((r) => ({ id: r.id, parentId: r.parent_id, position: r.position })));
    const { latest, ready } = this.versionsByDoc();
    const children = new Map<string | null, NodeRow[]>();
    for (const r of rows) {
      const list = children.get(r.parent_id) ?? [];
      list.push(r);
      children.set(r.parent_id, list);
    }
    const grants = isAdmin || !teamId ? new Map<string, Right>() : this.teamGrants(teamId);
    const out: TreeNode[] = [];

    const walk = (parentId: string | null, chain: string[]): boolean => {
      let anyVisible = false;
      const list = (children.get(parentId) ?? []).sort((a, b) => a.position - b.position);
      for (const r of list) {
        const here = [...chain, r.id];
        const node: TreeNode = {
          id: r.id,
          parentId: r.parent_id,
          kind: r.kind,
          name: r.name,
          index: numbers.get(r.id)!,
          right: isAdmin ? 'original' : resolveRight(here, grants),
          disabled: !!r.disabled,
          version: (isAdmin ? latest.get(r.id) : ready.get(r.id)) ?? null,
        };
        if (isAdmin) {
          out.push(node);
          walk(r.id, here);
          continue;
        }
        if (r.disabled) continue;
        const slot = out.length;
        out.push(node);
        const childVisible = r.kind === 'folder' ? walk(r.id, here) : false;
        const selfVisible = node.right !== 'none' && (r.kind === 'folder' || !!node.version);
        if (selfVisible || childVisible) {
          anyVisible = true;
        } else {
          out.splice(slot, 1);
        }
      }
      return anyVisible;
    };
    walk(null, []);
    return out;
  }

  /**
   * The right one team holds on one node, by walking up from the node.
   * `hidden` is true when the node or any ancestor is disabled.
   */
  rightOn(teamId: string | null, nodeId: string): { right: Right; hidden: boolean } {
    const chain: string[] = [];
    let hidden = false;
    let cursor: string | null = nodeId;
    for (let depth = 0; cursor && depth < 200; depth++) {
      const node: NodeRow | null = this.node(cursor);
      if (!node) return { right: 'none', hidden: true };
      if (node.disabled) hidden = true;
      chain.unshift(node.id);
      cursor = node.parent_id;
    }
    if (!teamId) return { right: 'none', hidden };
    return { right: resolveRight(chain, this.teamGrants(teamId)), hidden };
  }

  readyVersion(docId: string): { n: number; page_count: number; size_bytes: number } | null {
    return this.first(
      "SELECT n, page_count, size_bytes FROM versions WHERE doc_id = ? AND status = 'ready' ORDER BY n DESC LIMIT 1",
      docId,
    );
  }
}
