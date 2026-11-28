import { DurableObject } from 'cloudflare:workers';
import type { Actor, Env, Right, Role, RoomStatus } from '../env';
import { type WatermarkSettings, renderWatermarkText } from '../pdf/stamp';
import { HttpError, cleanName, newId, now, toCsv } from '../util';
import { buildRoomApp, errorResponse, type RoomApp } from './api';
import { RoomCore, type Who } from './core';
import { atLeast } from './rights';

export type Rpc<T> = { ok: true; value: T } | { ok: false; status: number; code: string };

export interface Delivery {
  roomId: string;
  n: number;
  pageCount: number;
  docName: string;
  text: string;
  settings: WatermarkSettings;
}

export interface ZipEntry {
  docId: string;
  n: number;
  /** Where the file sits inside the zip, e.g. "2 Financials/2.1 Accounts.pdf". */
  path: string;
}

export interface BulkDownload extends Omit<Delivery, 'n' | 'pageCount' | 'docName'> {
  zipName: string;
  files: ZipEntry[];
}

export interface RoomArchive {
  roomId: string;
  zipName: string;
  files: ZipEntry[];
  indexCsv: string;
  auditCsv: string;
}

const MAX_BULK_FILES = 200;
const MAX_BULK_BYTES = 500 * 1024 * 1024;
const MAX_ARCHIVE_FILES = 5000;
// Zip files without the 64-bit extension stop at 4 GB; stay well inside it.
const MAX_ARCHIVE_BYTES = 3 * 1024 * 1024 * 1024;

/** A name that is safe as one folder or file name inside a zip on any computer. */
function zipSegment(text: string): string {
  let out = '';
  for (const ch of text) out += ch.codePointAt(0)! < 32 || '/\\:*?"<>|'.includes(ch) ? '_' : ch;
  return out.replace(/^\.+/, '_').trim().slice(0, 150) || '_';
}

const NEEDED: Record<'view' | 'download' | 'original', Right> = {
  view: 'view',
  download: 'download',
  original: 'original',
};

/**
 * One instance per data room. It owns the room's SQLite database, so every
 * rule about who may see or change what is decided here, one request at a time.
 */
export class RoomDO extends DurableObject<Env> {
  private core: RoomCore;
  private app: RoomApp;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.core = new RoomCore(ctx.storage);
    this.app = buildRoomApp(this.core);
  }

  async fetch(request: Request): Promise<Response> {
    try {
      return await this.app.fetch(request);
    } catch (err) {
      return errorResponse(err);
    }
  }

  /** Runs a change in one transaction and carries any refusal back as data. */
  private call<T>(fn: () => T): Rpc<T> {
    try {
      return { ok: true, value: this.core.tx(fn) };
    } catch (err) {
      if (err instanceof HttpError) return { ok: false, status: err.status, code: err.code };
      throw err;
    }
  }

  init(actor: Actor, room: { roomId: string; name: string }): Rpc<true> {
    return this.call(() => {
      const core = this.core;
      if (core.setting('room_id')) throw new HttpError(409, 'already_initialised');
      core.setSetting('room_id', room.roomId);
      core.setSetting('name', room.name);
      core.setSetting('status', 'active');
      core.run(
        "INSERT INTO members (user_id, team_id, role, email, name, added_at) VALUES (?, NULL, 'room_admin', ?, ?, ?)",
        actor.userId,
        actor.email,
        actor.name,
        now(),
      );
      core.audit(actor, 'room.create', undefined, { name: room.name });
      return true as const;
    });
  }

  check(actor: Actor, need: 'admin' | 'member'): Rpc<Who> {
    return this.call(() => this.core.gate(actor, need));
  }

  rename(actor: Actor, name: string): Rpc<true> {
    return this.call(() => {
      this.core.gate(actor, 'admin');
      this.core.assertWritable();
      this.core.setSetting('name', name);
      this.core.audit(actor, 'room.rename', undefined, { name });
      return true as const;
    });
  }

  setStatus(actor: Actor, status: RoomStatus): Rpc<true> {
    return this.call(() => {
      const core = this.core;
      core.gate(actor, 'admin');
      if (!actor.firmAdmin) throw new HttpError(403, 'forbidden');
      const from = core.status();
      const allowed: Record<RoomStatus, RoomStatus[]> = {
        active: ['frozen', 'archived'],
        frozen: ['active', 'archived'],
        archived: [],
      };
      if (!allowed[from].includes(status)) throw new HttpError(409, 'invalid_transition');
      core.setSetting('status', status);
      core.audit(actor, `room.${status === 'active' ? 'reopen' : status === 'frozen' ? 'freeze' : 'archive'}`, undefined, { from });
      return true as const;
    });
  }

  addMember(
    actor: Actor,
    m: { userId: string; email: string; name: string; role: Role; teamId: string | null },
  ): Rpc<true> {
    return this.call(() => {
      const core = this.core;
      core.gate(actor, 'admin');
      core.assertWritable();
      if (m.role !== 'room_admin' && m.role !== 'member') throw new HttpError(422, 'invalid_role');
      const teamId = m.role === 'room_admin' ? null : m.teamId;
      if (m.role === 'member' && !teamId) throw new HttpError(422, 'team_required');
      if (teamId && !core.first('SELECT 1 AS x FROM teams WHERE id = ?', teamId)) throw new HttpError(422, 'unknown_team');
      if (core.first('SELECT 1 AS x FROM members WHERE user_id = ?', m.userId)) throw new HttpError(409, 'already_member');
      core.run(
        'INSERT INTO members (user_id, team_id, role, email, name, added_at) VALUES (?, ?, ?, ?, ?, ?)',
        m.userId,
        teamId,
        m.role,
        m.email,
        m.name,
        now(),
      );
      core.audit(actor, 'member.add', { type: 'user', id: m.userId }, { email: m.email, role: m.role, teamId });
      return true as const;
    });
  }

  /** Records a room setting that is stored centrally, so the change still shows in this room's audit trail. */
  noteSetting(actor: Actor, key: string, value: string | number | boolean): Rpc<true> {
    return this.call(() => {
      this.core.gate(actor, 'admin');
      this.core.assertWritable();
      this.core.audit(actor, 'room.setting', undefined, { [key]: value });
      return true as const;
    });
  }

  /** Records that an admin issued a link, so impersonation by link is traceable. */
  noteLink(actor: Actor, userId: string, kind: 'invite' | 'reset'): Rpc<true> {
    return this.call(() => {
      this.core.gate(actor, 'admin');
      this.core.audit(actor, `link.${kind}`, { type: 'user', id: userId });
      return true as const;
    });
  }

  // ---- uploads ------------------------------------------------------------

  beginUpload(actor: Actor, parentId: string | null, name: string, sizeBytes: number): Rpc<{ docId: string; n: number }> {
    return this.call(() => {
      const core = this.core;
      core.gate(actor, 'admin');
      core.assertWritable();
      const docId = newId();
      const clean = cleanName(name);
      core.insertNode(docId, parentId, 'document', clean);
      core.run(
        "INSERT INTO versions (doc_id, n, size_bytes, status, uploaded_by, uploaded_at) VALUES (?, 1, ?, 'processing', ?, ?)",
        docId,
        sizeBytes,
        actor.userId,
        now(),
      );
      core.audit(actor, 'document.upload', { type: 'document', id: docId }, { name: clean, sizeBytes });
      return { docId, n: 1 };
    });
  }

  beginReplace(actor: Actor, docId: string, sizeBytes: number): Rpc<{ docId: string; n: number }> {
    return this.call(() => {
      const core = this.core;
      core.gate(actor, 'admin');
      core.assertWritable();
      core.requireNode(docId, 'document');
      const n = (core.first<{ m: number | null }>('SELECT MAX(n) AS m FROM versions WHERE doc_id = ?', docId)!.m ?? 0) + 1;
      core.run(
        "INSERT INTO versions (doc_id, n, size_bytes, status, uploaded_by, uploaded_at) VALUES (?, ?, ?, 'processing', ?, ?)",
        docId,
        n,
        sizeBytes,
        actor.userId,
        now(),
      );
      core.audit(actor, 'document.replace', { type: 'document', id: docId }, { version: n, sizeBytes });
      return { docId, n };
    });
  }

  /** Called by the upload processor, not by a person. */
  finishProcessing(docId: string, n: number, result: { pageCount: number } | { error: string }): void {
    // An upload can finish processing after its room was erased.
    if (!this.core.setting('room_id')) return;
    if ('pageCount' in result) {
      this.core.run(
        "UPDATE versions SET status = 'ready', page_count = ?, error = NULL WHERE doc_id = ? AND n = ?",
        result.pageCount,
        docId,
        n,
      );
    } else {
      this.core.run("UPDATE versions SET status = 'failed', error = ? WHERE doc_id = ? AND n = ?", result.error, docId, n);
    }
  }

  retryProcessing(actor: Actor, docId: string, n: number): Rpc<{ docId: string; n: number }> {
    return this.call(() => {
      const core = this.core;
      core.gate(actor, 'admin');
      core.assertWritable();
      const version = core.first<{ status: string }>('SELECT status FROM versions WHERE doc_id = ? AND n = ?', docId, n);
      if (!version) throw new HttpError(404, 'not_found');
      if (version.status === 'ready') throw new HttpError(409, 'already_ready');
      core.run("UPDATE versions SET status = 'processing', error = NULL WHERE doc_id = ? AND n = ?", docId, n);
      core.audit(actor, 'document.retry', { type: 'document', id: docId }, { version: n });
      return { docId, n };
    });
  }

  // ---- delivery -----------------------------------------------------------

  /**
   * Decides whether this person may take this document this way, records
   * that they did, and returns the watermark text that must be stamped on it.
   * Nothing leaves the room's storage without passing through here.
   */
  authorizeDelivery(actor: Actor, docId: string, mode: 'view' | 'download' | 'original', page?: number): Rpc<Delivery> {
    return this.call(() => {
      const core = this.core;
      const who = core.gate(actor, 'member');
      const node = core.node(docId);
      if (!node || node.kind !== 'document') throw new HttpError(404, 'not_found');
      if (!who.isAdmin) {
        const found = core.rightOn(who.teamId, docId);
        if (found.hidden || found.right === 'none') throw new HttpError(404, 'not_found');
        if (!atLeast(found.right, NEEDED[mode])) throw new HttpError(403, 'forbidden');
      }
      const version = core.readyVersion(docId);
      if (!version) throw new HttpError(404, 'not_found');
      if (mode === 'view' && (!Number.isInteger(page) || page! < 1 || page! > version.page_count))
        throw new HttpError(404, 'not_found');
      core.audit(
        actor,
        `document.${mode}`,
        { type: 'document', id: docId },
        mode === 'view' ? { version: version.n, page } : { version: version.n },
      );
      const settings = core.watermark();
      return {
        roomId: core.setting('room_id')!,
        n: version.n,
        pageCount: version.page_count,
        docName: node.name,
        settings,
        text: renderWatermarkText(settings, {
          name: actor.name,
          email: actor.email,
          ip: actor.ip,
          room: core.roomName(),
          at: new Date(),
        }),
      };
    });
  }

  // ---- many documents at once ---------------------------------------------

  /** The ready documents under a folder (or the whole room), with their place in a zip. */
  private zipEntries(teamId: string | null, isAdmin: boolean, folderId: string | null, need: Right) {
    const core = this.core;
    const tree = core.tree(teamId, isAdmin);
    const byId = new Map(tree.map((node) => [node.id, node]));
    if (folderId !== null && byId.get(folderId)?.kind !== 'folder') throw new HttpError(404, 'not_found');
    const files: ZipEntry[] = [];
    let bytes = 0;
    for (const node of tree) {
      if (node.kind !== 'document' || !atLeast(node.right, need)) continue;
      const segments = [`${node.index} ${/\.pdf$/i.test(node.name) ? node.name : `${node.name}.pdf`}`];
      let inside = folderId === null;
      for (let up = node.parentId; up; up = byId.get(up)?.parentId ?? null) {
        const folder = byId.get(up);
        if (!folder) break;
        segments.unshift(`${folder.index} ${folder.name}`);
        if (up === folderId) inside = true;
      }
      if (!inside) continue;
      const version = core.readyVersion(node.id);
      if (!version) continue;
      bytes += version.size_bytes;
      files.push({ docId: node.id, n: version.n, path: segments.map(zipSegment).join('/') });
    }
    return { files, bytes };
  }

  /**
   * Everything under a folder that this person may download, each to be
   * stamped for them. Every document is written to the audit trail.
   */
  authorizeBulk(actor: Actor, folderId: string | null): Rpc<BulkDownload> {
    return this.call(() => {
      const core = this.core;
      const who = core.gate(actor, 'member');
      const { files, bytes } = this.zipEntries(who.teamId, who.isAdmin, folderId, 'download');
      if (!files.length) throw new HttpError(404, 'nothing_to_download');
      if (files.length > MAX_BULK_FILES || bytes > MAX_BULK_BYTES) throw new HttpError(413, 'too_much_to_download');
      for (const file of files)
        core.audit(actor, 'document.download', { type: 'document', id: file.docId }, { version: file.n, bulk: true });
      const settings = core.watermark();
      const folder = folderId ? core.node(folderId)?.name : null;
      return {
        roomId: core.setting('room_id')!,
        zipName: `${zipSegment(folder ?? core.roomName())}.zip`,
        files,
        settings,
        text: renderWatermarkText(settings, { name: actor.name, email: actor.email, ip: actor.ip, room: core.roomName(), at: new Date() }),
      };
    });
  }

  /** The whole room for the firm's records: every original, the index and the audit trail. */
  archiveManifest(actor: Actor): Rpc<RoomArchive> {
    return this.call(() => {
      const core = this.core;
      core.gate(actor, 'admin');
      if (!actor.firmAdmin) throw new HttpError(403, 'forbidden');
      const { files, bytes } = this.zipEntries(null, true, null, 'original');
      if (files.length > MAX_ARCHIVE_FILES || bytes > MAX_ARCHIVE_BYTES) throw new HttpError(413, 'archive_too_large');
      core.audit(actor, 'room.archive_download', undefined, { documents: files.length, bytes });
      const tree = core.tree(null, true);
      const audit = core.all<Record<string, string | number | null>>(
        'SELECT seq, at, name, email, action, target_type, target_id, detail_json, ip FROM audit ORDER BY seq',
      );
      return {
        roomId: core.setting('room_id')!,
        zipName: `${zipSegment(core.roomName())} archive.zip`,
        files: files.map((file) => ({ ...file, path: `documents/${file.path}` })),
        indexCsv: toCsv([
          ['Index', 'Name', 'Type', 'Pages', 'Uploaded'],
          ...tree.map((n) => [n.index, n.name, n.kind === 'folder' ? 'Folder' : 'Document', n.version?.pages ?? '', n.version?.uploadedAt ?? '']),
        ]),
        auditCsv: toCsv([
          ['Number', 'When (UTC)', 'Name', 'Email', 'Action', 'Target type', 'Target', 'Detail', 'IP address'],
          ...audit.map((a) => [a.seq, a.at, a.name, a.email, a.action, a.target_type, a.target_id, a.detail_json, a.ip]),
        ]),
      };
    });
  }

  // ---- erasing ------------------------------------------------------------

  /**
   * Erasing is for a deal that is over: only a firm admin, only an archived
   * room, and only after typing the room's name.
   */
  eraseCheck(actor: Actor, confirmName: unknown): Rpc<{ roomId: string; name: string }> {
    return this.call(() => {
      const core = this.core;
      core.gate(actor, 'admin');
      if (!actor.firmAdmin) throw new HttpError(403, 'forbidden');
      if (core.status() !== 'archived') throw new HttpError(409, 'archive_first');
      if (typeof confirmName !== 'string' || confirmName.trim() !== core.roomName()) throw new HttpError(422, 'name_does_not_match');
      return { roomId: core.setting('room_id')!, name: core.roomName() };
    });
  }

  /** Wipes this room's database. The caller has already deleted its files. */
  async eraseNow(actor: Actor): Promise<Rpc<true>> {
    const allowed = this.call(() => {
      this.core.gate(actor, 'admin');
      if (!actor.firmAdmin || this.core.status() !== 'archived') throw new HttpError(403, 'forbidden');
      return true as const;
    });
    if (allowed.ok) {
      await this.ctx.storage.deleteAll();
      // Start again empty, so anything that still reaches this room finds nothing rather than failing.
      this.core = new RoomCore(this.ctx.storage);
      this.app = buildRoomApp(this.core);
    }
    return allowed;
  }
}
