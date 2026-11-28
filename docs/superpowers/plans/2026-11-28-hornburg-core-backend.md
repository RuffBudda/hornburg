# Hornburg Core Backend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A deployable Cloudflare Worker API where an admin can create a room, add teams and people, load PDFs into a numbered folder tree, set rights, and where every PDF a team member receives is watermarked and every action is audited.

**Architecture:** One Worker (Hono) authenticates against a central D1 database and forwards room requests to a per-room Durable Object that owns that room's SQLite data and enforces all rules. PDFs live in R2; a queue consumer splits each upload into single-page PDFs, and the Worker stamps pages with the viewer's details on the way out.

**Tech Stack:** TypeScript, Hono, Cloudflare Workers, D1, Durable Objects (SQLite storage), R2, Queues, pdf-lib with @pdf-lib/fontkit, Vitest with @cloudflare/vitest-pool-workers.

**Spec:** `docs/superpowers/specs/2026-11-28-hornburg-data-room-design.md`

This is plan 1 of 4. Later plans, each written when its turn comes: (2) Q&A, (3) reports and room lifecycle, (4) the React web app. Plan 1 is tested entirely through its HTTP API.

## Global Constraints

- Cloudflare only: Workers, R2, D1, Durable Objects, Queues. No container, no outside service, no email.
- No AI feature of any kind.
- PDF only. Maximum 50 MB per file (`52_428_800` bytes).
- No route returns R2 bytes without passing the stamp step or the `original` right check. If stamping fails the request fails; never fall back to unstamped bytes.
- Every state-changing action and every view or download writes an audit row in the same Durable Object transaction as the action.
- Teams never learn of other teams' existence, members or activity.
- Passwords: minimum 12 characters, salted scrypt. Five failed sign-ins lock the account for 15 minutes.
- Invite and reset links: single use, valid 7 days.
- Rights, in increasing order: `none`, `view`, `download`, `original`.
- All timestamps are UTC, stored as ISO 8601 strings.
- Cloudflare configuration syntax changes; check the current Cloudflare docs for `wrangler.jsonc`, Durable Object SQLite migrations and the Vitest pool before writing config, rather than relying on memory.
- Do not commit unless the user has asked for commits; the commit steps below apply only once they have.

## Review Focus

1. A file named `.pdf` that is not a PDF, is encrypted, or is truncated: rejected with HTTP 422 and a plain message; nothing is stored as viewable. (Task 6)
2. A viewer whose name has characters outside Latin-1 (for example Arabic or Chinese): stamping must not throw; unsupported characters become `?` and the email is always legible. (Task 7)
3. PDF pages that are rotated or unusually sized (landscape, A0, rotation 90/270): the watermark is on the visible page area and reads in the page's visual orientation. (Task 7)
4. A person disabled while signed in: their very next request returns 401. (Task 4)
5. Moving a folder into itself or one of its descendants: rejected with 409, tree unchanged. (Task 5)

---

## File Structure

```
package.json, tsconfig.json, wrangler.jsonc, vitest.config.ts
migrations/0001_init.sql          central D1 schema
src/index.ts                      Hono app; exports default {fetch, queue} and RoomDO
src/env.ts                        Env bindings type, shared types (Right, Actor)
src/auth/password.ts              hash and verify
src/auth/links.ts                 invite and reset links
src/auth/sessions.ts              create, read, destroy, lockout
src/auth/routes.ts                /auth/*
src/auth/middleware.ts            requireUser, requireFirmAdmin, requireRoom
src/firms/routes.ts               rooms and people at firm level
src/room/room-do.ts               RoomDO class: RPC surface only, delegates below
src/room/schema.ts                room SQLite schema, applied in constructor
src/room/audit.ts                 appendAudit
src/room/teams.ts                 teams, members, terms
src/room/rights.ts                pure rights resolution
src/room/numbering.ts             pure index numbering
src/room/tree.ts                  folders and documents in SQLite
src/room/routes.ts                /rooms/:roomId/*
src/pdf/split.ts                  validate and split
src/pdf/stamp.ts                  watermark
src/pdf/queue.ts                  queue consumer
src/assets/NotoSans-Regular.ttf   watermark font (SIL Open Font License)
test/*.test.ts                    one file per task
```

Bindings (names fixed): `DB` (D1), `ROOM` (Durable Object namespace, class `RoomDO`), `FILES` (R2), `UPLOADS` (Queue producer and consumer, queue name `hornburg-uploads`).

Shared types in `src/env.ts`:

```ts
export type Right = 'none' | 'view' | 'download' | 'original';
export type Role = 'room_admin' | 'member';
export interface Actor { userId: string; email: string; name: string; ip: string; userAgent: string; }
```

---

### Task 1: Scaffold and test harness

**Files:**
- Create: `package.json`, `tsconfig.json`, `wrangler.jsonc`, `vitest.config.ts`, `src/index.ts`, `src/env.ts`, `test/health.test.ts`
- Modify: `.gitignore` (create; ignore `node_modules`, `.wrangler`, `.dev.vars`)

**Interfaces:**
- Produces: `app` (Hono instance, `Hono<{ Bindings: Env; Variables: { user?: SessionUser } }>`), `Env`, `Right`, `Role`, `Actor`; an empty exported `class RoomDO extends DurableObject<Env>`; `npm test` runs Vitest in the Workers pool with D1 migrations applied before tests.

- [ ] **Step 1: Write the failing test**

```ts
import { SELF } from 'cloudflare:test';
it('GET /health returns ok', async () => {
  const res = await SELF.fetch('https://x/health');
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
});
```

- [ ] **Step 2: Run `npm test`. Expected: FAIL (no project yet).**
- [ ] **Step 3: Create the project.** `nodejs_compat` flag on; all four bindings declared; Durable Object migration declaring `RoomDO` as a SQLite class; Vitest pool configured to read `wrangler.jsonc` and apply `migrations/` to `DB` (add an empty `migrations/0001_init.sql` placeholder comment). Scripts: `test`, `dev`, `typecheck` (`tsc --noEmit`).
- [ ] **Step 4: Run `npm test` and `npm run typecheck`. Expected: both pass.**
- [ ] **Step 5: Commit** `chore: scaffold worker, bindings and test harness`

---

### Task 2: Accounts, passwords, links and sessions

**Files:**
- Create: `migrations/0001_init.sql`, `src/auth/password.ts`, `src/auth/links.ts`, `src/auth/sessions.ts`, `src/auth/routes.ts`, `src/auth/middleware.ts`, `test/auth.test.ts`
- Modify: `src/index.ts` (mount `/auth`)

**Interfaces:**
- Produces:
  - D1 tables: `firms(id, name, created_at)`; `users(id, firm_id NULL, email UNIQUE COLLATE NOCASE, name, password_hash NULL, is_firm_admin INTEGER, disabled INTEGER, failed_attempts INTEGER, locked_until NULL, created_at)`; `sessions(id, user_id, created_at, last_seen_at)`; `links(token_hash PRIMARY KEY, user_id, kind CHECK IN ('invite','reset'), expires_at, used_at NULL)`; `rooms(id, firm_id, name, status DEFAULT 'active', idle_timeout_minutes DEFAULT 60, created_at)`; `room_members(room_id, user_id, PRIMARY KEY(room_id,user_id))`.
  - `hashPassword(plain: string): Promise<string>`; `verifyPassword(plain: string, stored: string): Promise<boolean>`. Format `scrypt$N$r$p$saltB64$hashB64`, N=16384, r=8, p=1, via `node:crypto`. If scrypt is unavailable in the Workers runtime, use PBKDF2-SHA256 at 100,000 iterations with prefix `pbkdf2$` and say so in the report.
  - `createLink(db, userId, kind): Promise<string>` returns the raw token (32 random bytes, base64url); only its SHA-256 is stored. `redeemLink(db, token, kind): Promise<string | null>` returns the user id and marks it used.
  - `interface SessionUser { id; email; name; firmId: string | null; isFirmAdmin: boolean }`.
  - Middleware `requireUser` (sets `c.var.user`, 401 otherwise) and `requireFirmAdmin` (403 otherwise). Cookie `hb_session`, HttpOnly, Secure, SameSite=Lax.
  - Routes: `POST /auth/set-password {token, password}`; `POST /auth/sign-in {email, password}`; `POST /auth/sign-out`; `GET /auth/me`.
  - A bootstrap path for the first firm admin: `POST /auth/bootstrap {firmName, email, name}` works only while `firms` is empty and returns `{inviteToken}`.

- [ ] **Step 1: Write the failing tests** in `test/auth.test.ts`:
  - `bootstrap creates firm and admin once`: first call 201 with `inviteToken`; second call 409.
  - `set-password rejects short passwords`: 11 characters returns 422.
  - `invite link is single use`: second `set-password` with the same token returns 410.
  - `expired link is refused`: set `expires_at` in the past, expect 410.
  - `sign-in sets cookie and /auth/me returns the user`.
  - `wrong password five times locks for 15 minutes`: sixth attempt with the correct password returns 423; after moving `locked_until` into the past, sign-in succeeds and `failed_attempts` is 0.
  - `sign-in errors do not reveal whether the email exists`: unknown email and wrong password both return 401 with identical bodies.
  - `disabled user cannot sign in`: 401.
  - `hash is not the password and verifies`: `verifyPassword` true for the right password, false otherwise; two hashes of the same password differ.
- [ ] **Step 2: Run `npm test -- auth`. Expected: FAIL.**
- [ ] **Step 3: Write the migration and implement the modules and routes above.** `requireUser` rejects when `users.disabled = 1` and updates `last_seen_at`.
- [ ] **Step 4: Run `npm test -- auth` and `npm run typecheck`. Expected: PASS.**
- [ ] **Step 5: Commit** `feat: accounts, passwords, invite links and sessions`

---

### Task 3: Rooms, people and the room gate

**Files:**
- Create: `src/firms/routes.ts`, `test/firms.test.ts`
- Modify: `src/auth/middleware.ts` (add `requireRoom`), `src/index.ts`

**Interfaces:**
- Consumes: `requireUser`, `requireFirmAdmin`, `createLink`, `SessionUser`.
- Produces:
  - `POST /rooms {name}` (firm admin) returns `{id}`; `GET /rooms` lists rooms the caller is a member of (firm admins: all rooms of their firm).
  - `POST /people {email, name}` (firm admin) creates a user with no password and returns `{userId, inviteToken}`; if the email exists, returns the existing `userId` and no token.
  - `POST /people/:userId/reset-link` (firm admin) returns `{resetToken}`; only for users in the admin's firm or in one of its rooms.
  - `POST /people/:userId/disable` and `/enable` (firm admin); disabling deletes that user's sessions.
  - `requireRoom`: loads `rooms` row for `:roomId`; 404 unless the caller is in `room_members` or is a firm admin of the room's firm; enforces `idle_timeout_minutes` against the session's previous `last_seen_at` (401 when exceeded); sets `c.var.room = { id, firmId, status }` and `c.var.stub` (the `RoomDO` stub from `env.ROOM.idFromName(roomId)`).
  - `function actorOf(c): Actor` reading `CF-Connecting-IP` and `User-Agent`.

- [ ] **Step 1: Write the failing tests:**
  - `non-admin cannot create a room`: 403.
  - `room is invisible to another firm`: second firm's admin gets 404 on `GET /rooms/:id/ping` and does not see it in `GET /rooms`.
  - `non-member of same firm gets 404`.
  - `adding an existing email returns the same user and no token`.
  - `disable ends live sessions`: sign in, disable, then `GET /auth/me` returns 401.
  - `idle timeout`: set `last_seen_at` 61 minutes back, room request returns 401.
- [ ] **Step 2: Run `npm test -- firms`. Expected: FAIL.**
- [ ] **Step 3: Implement.** Add `GET /rooms/:roomId/ping` behind `requireRoom` returning `{ok:true}` for the tests.
- [ ] **Step 4: Run tests and typecheck. Expected: PASS.**
- [ ] **Step 5: Commit** `feat: rooms, people and room access gate`

---

### Task 4: Room object, audit trail, teams and terms

**Files:**
- Create: `src/room/room-do.ts`, `src/room/schema.ts`, `src/room/audit.ts`, `src/room/teams.ts`, `src/room/routes.ts`, `test/teams.test.ts`
- Modify: `src/index.ts` (export real `RoomDO`, mount `/rooms/:roomId`)

**Interfaces:**
- Consumes: `requireRoom`, `actorOf`, `Actor`, `Role`.
- Produces:
  - Room SQLite tables: `teams(id, name, terms_text NULL, created_at)`; `members(user_id PRIMARY KEY, team_id NULL, role, email, name, disabled INTEGER)`; `terms_accepted(user_id, team_id, terms_hash, accepted_at)`; `audit(seq INTEGER PRIMARY KEY AUTOINCREMENT, at, user_id, email, action, target_type NULL, target_id NULL, detail_json, ip, user_agent)`; `settings(key PRIMARY KEY, value)`.
  - `appendAudit(sql, actor: Actor, action: string, target?: {type: string; id: string}, detail?: object): void`. No update or delete statement on `audit` exists anywhere in the codebase.
  - `RoomDO` RPC methods, each taking `actor: Actor` first and running inside `ctx.storage.transactionSync`: `init(actor, firstAdmin: {userId,email,name})`, `createTeam(actor, name)`, `setTerms(actor, teamId, text)`, `addMember(actor, m: {userId,email,name,role: Role,teamId: string|null})`, `setMemberDisabled(actor, userId, disabled)`, `acceptTerms(actor)`, `whoAmI(actor): {role, teamId, termsPending: boolean}`, `listAudit(actor, {afterSeq?, limit?})`.
  - Every RPC method first calls a private `gate(actor, need: 'admin' | 'member')`, which throws `Forbidden` if the actor is not a member, is disabled, or lacks the role; for `'member'` on non-admins it also throws `TermsRequired` while terms are pending. Routes map `Forbidden` to 403 and `TermsRequired` to 428.
  - Routes under `/rooms/:roomId`: `POST /teams`, `PUT /teams/:id/terms`, `POST /members`, `POST /members/:userId/disable|enable`, `POST /terms/accept`, `GET /me`, `GET /audit` (admin only). `POST /members` also inserts into D1 `room_members`.
  - Creating a room (Task 3 route) now calls `init` so the creator is the first room admin.

- [ ] **Step 1: Write the failing tests:**
  - `room creator is room admin`.
  - `member of team A cannot list teams or members`: 403, and `GET /me` returns only their own team id.
  - `terms gate`: team has terms; member's request to any member route returns 428; after `POST /terms/accept` it succeeds; changing the terms text makes it 428 again.
  - `disabled in room is refused at once`: live session, admin disables, next request 403. (Review Focus 4: also assert the firm-level disable from Task 3 yields 401 on a room route.)
  - `every action is audited`: after create team, add member, accept terms, disable member, `GET /audit` lists exactly those four actions with the right `email` and a non-empty `ip`.
  - `audit is admin only`: member gets 403.
  - `rooms are separate`: a team created in room 1 is absent from room 2.
- [ ] **Step 2: Run `npm test -- teams`. Expected: FAIL.**
- [ ] **Step 3: Implement.** Schema applied idempotently in the `RoomDO` constructor inside `ctx.blockConcurrencyWhile`.
- [ ] **Step 4: Run tests and typecheck. Expected: PASS.**
- [ ] **Step 5: Commit** `feat: room object with audit trail, teams and terms`

---

### Task 5: Folder tree, index numbering and rights

**Files:**
- Create: `src/room/rights.ts`, `src/room/numbering.ts`, `src/room/tree.ts`, `test/rights.test.ts`, `test/numbering.test.ts`, `test/tree.test.ts`
- Modify: `src/room/schema.ts`, `src/room/room-do.ts`, `src/room/routes.ts`

**Interfaces:**
- Consumes: `gate`, `appendAudit`, `Right`.
- Produces:
  - Tables: `nodes(id PRIMARY KEY, parent_id NULL, kind CHECK IN ('folder','document'), name, position INTEGER, disabled INTEGER DEFAULT 0, created_at)`; `grants(team_id, node_id, right, PRIMARY KEY(team_id,node_id))`.
  - `resolveRight(ancestorsRootFirst: string[], grants: Map<string, Right>): Right`: the grant on the nearest node in the chain (the node itself last) wins; no grant anywhere gives `'none'`.
  - `atLeast(have: Right, need: Right): boolean`.
  - `indexNumbers(nodes: {id: string; parentId: string | null; position: number}[]): Map<string, string>`: siblings ordered by `position`, numbered from 1, joined with `.` (`"1"`, `"1.1"`, `"1.1.3"`). Folders and documents share one sequence within a parent.
  - RPC: `createFolder(actor, parentId|null, name)`, `renameNode(actor, id, name)`, `moveNode(actor, id, newParentId|null, position)`, `setNodeDisabled(actor, id, disabled)`, `setGrant(actor, teamId, nodeId, right)`, `listTree(actor, viewAsTeamId?: string): TreeNode[]` where `TreeNode = {id, parentId, kind, name, index, right: Right, disabled}`, and a private `rightFor(actor, nodeId): Right` used by later tasks.
  - `listTree` for a member returns only nodes with right above `none` that are not disabled and have no disabled ancestor; `index` values are the true numbers (gaps are allowed for members). Admins get everything with `right: 'original'`. `viewAsTeamId` is admin only and returns exactly what that team would get.
  - Routes: `POST /folders`, `PATCH /nodes/:id`, `POST /nodes/:id/move`, `POST /nodes/:id/disable|enable`, `PUT /grants`, `GET /tree?viewAs=`.

- [ ] **Step 1: Write the failing pure tests:**

```ts
it('nearest grant wins', () => {
  const g = new Map<string, Right>([['root','view'],['sub','none'],['doc','download']]);
  expect(resolveRight(['root'], g)).toBe('view');
  expect(resolveRight(['root','sub'], g)).toBe('none');
  expect(resolveRight(['root','sub','doc'], g)).toBe('download');
  expect(resolveRight(['other'], g)).toBe('none');
});
it('atLeast orders rights', () => {
  expect(atLeast('download','view')).toBe(true);
  expect(atLeast('view','download')).toBe(false);
  expect(atLeast('original','original')).toBe(true);
});
it('numbers siblings by position', () => {
  const m = indexNumbers([
    {id:'a',parentId:null,position:0},{id:'b',parentId:null,position:1},
    {id:'c',parentId:'a',position:0},{id:'d',parentId:'c',position:2},
  ]);
  expect([m.get('a'),m.get('b'),m.get('c'),m.get('d')]).toEqual(['1','2','1.1','1.1.1']);
});
```

- [ ] **Step 2: Write the failing tree tests:**
  - `new nodes are admin only`: member's `GET /tree` is empty until a grant exists.
  - `grant on folder shows its children; override hides one`.
  - `disabled folder hides its subtree from members, not admins`.
  - `move renumbers`: moving `2` to first position makes it `1` and the old `1` becomes `2`.
  - `move into own descendant is refused`: 409 and `GET /tree` unchanged. (Review Focus 5)
  - `viewAs equals the member's own view`: deep-equal the admin's `?viewAs=teamA` result with team A member's result.
  - `member cannot use viewAs or set grants`: 403.
  - `each change is audited` with action names `folder.create`, `node.rename`, `node.move`, `node.disable`, `grant.set`.
- [ ] **Step 3: Run `npm test -- rights numbering tree`. Expected: FAIL.**
- [ ] **Step 4: Implement.** `moveNode` rewrites `position` of siblings in both old and new parents to stay contiguous.
- [ ] **Step 5: Run tests and typecheck. Expected: PASS.**
- [ ] **Step 6: Commit** `feat: folder tree, index numbering and team rights`

---

### Task 6: Upload, validation and page splitting

**Files:**
- Create: `src/pdf/split.ts`, `src/pdf/queue.ts`, `test/upload.test.ts`, `test/fixtures.ts`
- Modify: `src/room/schema.ts`, `src/room/room-do.ts`, `src/room/routes.ts`, `src/index.ts` (export `queue`)

**Interfaces:**
- Consumes: `gate`, `appendAudit`, `nodes` table, `FILES`, `UPLOADS`.
- Produces:
  - Table `versions(doc_id, n INTEGER, size_bytes, page_count NULL, status CHECK IN ('processing','ready','failed'), error NULL, uploaded_by, uploaded_at, PRIMARY KEY(doc_id,n))`.
  - R2 keys: `rooms/{roomId}/docs/{docId}/v{n}/original.pdf` and `rooms/{roomId}/docs/{docId}/v{n}/pages/{page}.pdf` (pages from 1). Export `originalKey(roomId, docId, n)` and `pageKey(roomId, docId, n, page)` from `src/pdf/split.ts`.
  - `splitPdf(bytes: Uint8Array): Promise<Uint8Array[]>` throws `PdfRejected(reason: 'not_pdf' | 'encrypted' | 'damaged' | 'empty')`.
  - Queue message `{roomId: string; docId: string; n: number}`; `handleUploadBatch(batch, env)`.
  - RPC: `beginUpload(actor, parentId|null, name, sizeBytes): {docId, n}` (admin; creates the node and version `processing`), `beginReplace(actor, docId, sizeBytes): {docId, n}`, `finishProcessing(roomId-internal, docId, n, result: {pageCount} | {error})`, `retryProcessing(actor, docId, n)`, `currentVersion(docId): {n, pageCount, status} | null`.
  - Routes: `POST /documents?parentId=&name=` with the PDF as the raw body; `POST /documents/:docId/versions` (replace); `POST /documents/:docId/versions/:n/retry`.
  - `test/fixtures.ts`: `makePdf(pages: number, opts?: {rotate?: 0|90|270; size?: [number, number]}): Promise<Uint8Array>` built with pdf-lib, each page containing the text `PAGE <n>`.
  - Members' `listTree` omits documents whose current version is not `ready`.

- [ ] **Step 1: Write the failing tests:**
  - `upload then process makes a ready 3-page document`: after posting a 3-page PDF and running the queue handler, version status is `ready`, `page_count` 3, and R2 holds `original.pdf` plus pages 1 to 3, each a valid one-page PDF.
  - `not a PDF is refused`: body `hello` with name `x.pdf` returns 422 `{"error":"not_pdf"}`; no node is created and R2 is unchanged. (Review Focus 1: check the `%PDF-` header synchronously in the route.)
  - `encrypted PDF fails processing`: version becomes `failed` with error `encrypted`; members do not see the document. (Review Focus 1)
  - `truncated PDF fails processing` with error `damaged`. (Review Focus 1)
  - `over 50 MB is refused` with 413, decided from `Content-Length` and enforced while streaming.
  - `member cannot upload`: 403.
  - `replace adds version 2 and keeps version 1 in R2`.
  - `retry re-queues a failed version`.
  - `upload and replace are audited` as `document.upload` and `document.replace`.
- [ ] **Step 2: Run `npm test -- upload`. Expected: FAIL.**
- [ ] **Step 3: Implement.** The route streams the body to R2 at `originalKey`, then enqueues. The consumer reads the original, calls `splitPdf`, writes pages, then calls `finishProcessing`; on `PdfRejected` it records the reason and acknowledges the message; on any other error it lets the message retry.
- [ ] **Step 4: Run tests and typecheck. Expected: PASS.**
- [ ] **Step 5: Commit** `feat: PDF upload, validation and page splitting`

---

### Task 7: Watermark and the three ways out

**Files:**
- Create: `src/pdf/stamp.ts`, `src/assets/NotoSans-Regular.ttf`, `test/stamp.test.ts`, `test/delivery.test.ts`
- Modify: `src/room/room-do.ts`, `src/room/routes.ts`, `wrangler.jsonc` (bundle the font as binary data)

**Interfaces:**
- Consumes: `rightFor`, `atLeast`, `currentVersion`, `pageKey`, `originalKey`, `appendAudit`, `makePdf`.
- Produces:
  - `interface WatermarkSettings { template: string; opacity: number; color: [number, number, number] }`. Default `{ template: '{name} · {email} · {datetime} UTC · {ip}', opacity: 0.18, color: [0.5, 0.5, 0.5] }`. Placeholders: `{name}`, `{email}`, `{datetime}` (`YYYY-MM-DD HH:mm`), `{ip}`, `{room}`.
  - `renderWatermarkText(settings, ctx: {name; email; ip; room; at: Date}): string`.
  - `stampPdf(bytes: Uint8Array, text: string, settings: WatermarkSettings, font: Uint8Array): Promise<Uint8Array>`: on every page, the text repeated diagonally (45 degrees in the page's visual orientation) to cover the visible area, plus one footer line at 8 pt at the bottom of the visible page. Characters the font cannot encode are replaced with `?` before drawing.
  - RPC: `getWatermark(actor)`, `setWatermark(actor, settings)` (admin; opacity clamped to 0.05–0.6), and `authorizeDelivery(actor, docId, mode: 'view' | 'download' | 'original', page?: number): {n, pageCount, text, settings, docName}`, which checks the right, checks the page is in range, writes the audit row (`document.view`, `document.download`, `document.original`) and returns the already-rendered watermark text. Admins are stamped too for `view` and `download`.
  - Routes: `GET /documents/:docId/pages/:page` (needs `view`); `GET /documents/:docId/download` (needs `download`); `GET /documents/:docId/original` (needs `original`); `GET|PUT /watermark`. All responses `Cache-Control: no-store`; `view` responses `Content-Disposition: inline`.
  - These three handlers are the only code in the repository that reads from `FILES` and writes to a response.

- [ ] **Step 1: Write the failing stamp tests:**
  - `text is rendered from the template`: exact string for a fixed date.
  - `every page carries the viewer's email`: stamp a 3-page fixture, extract text per page with pdf.js (or pdf-lib content stream decode), expect each page to contain `ada@example.com` and still contain `PAGE <n>`.
  - `non-Latin name does not throw`: name `علي 王`, expect success and the email present. (Review Focus 2)
  - `rotated and oversized pages`: for rotate 90, rotate 270 and size `[2384, 3370]`, the footer text's drawn position lies inside the page's media box, and the watermark draw count grows with page area. (Review Focus 3)
  - `damaged input throws`, and the route test below proves no bytes are returned.
- [ ] **Step 2: Write the failing delivery tests:**
  - `member with view gets a stamped page`: body contains member's email; audit has `document.view` with `detail.page`.
  - `two members get different bytes for the same page`.
  - `view right cannot download`: 403. `download right cannot get original`: 403. `none gets 404`.
  - `download is the whole document, stamped on every page`.
  - `original is byte-identical to the upload` and audited as `document.original`.
  - `disabled document and processing document return 404 to members`.
  - `page out of range returns 404`.
  - `stamp failure returns 500 and no PDF bytes`: stub `stampPdf` to throw; response body must not start with `%PDF`.
  - `no-store on all three routes`.
  - `no other code path serves files`: a test that scans `src/` and fails if `FILES.get` appears outside `src/room/routes.ts` and `src/pdf/queue.ts`.
- [ ] **Step 3: Run `npm test -- stamp delivery`. Expected: FAIL.**
- [ ] **Step 4: Implement.** Download loads the per-page files in order and merges after stamping each, so memory use is bounded by page size rather than held twice.
- [ ] **Step 5: Run the full suite and typecheck. Expected: PASS.**
- [ ] **Step 6: Commit** `feat: per-viewer PDF watermark on view and download`

---

### Task 8: Search, index export and version history

**Files:**
- Create: `test/browse.test.ts`
- Modify: `src/room/tree.ts`, `src/room/room-do.ts`, `src/room/routes.ts`

**Interfaces:**
- Consumes: `listTree`, `gate`, `versions` table.
- Produces:
  - RPC `search(actor, q: string): TreeNode[]`: case-insensitive match on name or exact prefix match on index number, filtered exactly as `listTree`.
  - RPC `listVersions(actor, docId)`: admin only.
  - Routes: `GET /search?q=`; `GET /index.csv` (columns `Index,Name,Type,Pages,Uploaded`; respects the caller's view; values starting with `=`, `+`, `-` or `@` are prefixed with `'`); `GET /documents/:docId/versions`.

- [ ] **Step 1: Write the failing tests:**
  - `search never returns what the tree hides`: a document team A cannot see is absent from A's search for its exact name.
  - `search by index prefix`: `1.2` returns `1.2` and `1.2.1`, not `11.2`.
  - `index.csv matches the tree for a member` row for row.
  - `csv neutralises formula names`: a document named `=SUM(A1)` is exported as `'=SUM(A1)`.
  - `versions are admin only`: member 403.
  - `index export is audited` as `index.export`.
- [ ] **Step 2: Run `npm test -- browse`. Expected: FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the full suite and typecheck. Expected: PASS.**
- [ ] **Step 5: Commit** `feat: search, index export and version history`

---

## Done when

- `npm test` and `npm run typecheck` pass.
- `npx wrangler deploy --dry-run` succeeds.
- Walking the API by hand with `wrangler dev`: bootstrap, set password, create room, team, member, folder, upload a PDF, grant `view`, and fetch page 1 as the member shows a PDF with that member's details across it.
