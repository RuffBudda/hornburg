# Hornburg data room: pilot design

Date: 2026-11-28. Status: awaiting approval.

## Intent

Hornburg is a virtual data room for a single private equity firm that uses
Ansarada today. The pilot has to show the firm it can run a deal in Hornburg
instead. Later it becomes a product several firms use, so the pilot must not
need a rewrite to get there.

Feature behaviour is modelled on Ansarada's Deals product, taken from its
public help centre (146 articles). Hornburg is its own product: its own code,
name and look. Nothing is copied from Ansarada's code or branding.

## Goals

- Run a deal end to end: build a room, load documents, invite bidders,
  control what each team sees, answer their questions, report on activity.
- Every PDF that leaves a room carries a watermark naming the person who
  took it. This is the most important feature.
- Run entirely on Cloudflare, with no server to manage, at the lowest cost
  (target: about $5 a month for the pilot).
- Scale by adding rooms and firms without changing the design.

## Non-goals (pilot)

- Any AI feature (sorting, redaction, translation, engagement scores, assistant).
- Word, Excel, PowerPoint or image files. PDF only.
- Sending email of any kind: invites, notifications, password resets.
- Workflow, Procure, redaction, self-service sign-up, billing.
- Mobile apps. The web app must work on a phone browser, no more.

## Anti-goals

- An unwatermarked PDF reaching anyone not explicitly granted originals.
- One firm, or one room's bidder team, seeing another's data.
- An activity that is not in the audit trail.

## Constraints

- Cloudflare only: Workers, R2, D1, Durable Objects, Queues.
- A Worker has about 128 MB of memory. This caps PDF size (see Limits).
- No Ansarada login is available; behaviour comes from public documentation.

## Approaches considered

**Hosting.** (1) Cloudflare only, about $5 a month. (2) DigitalOcean droplet
with Spaces, about $11 to $17, with a server to patch and a single point of
failure. (3) Droplet, R2 and managed Postgres, about $21 to $27. Chosen:
Cloudflare, on cost, scaling and having no server. The cost was document
conversion, which dropping Office files removes.

**Data layout.** (A) One shared D1 database with every row tagged by firm:
fastest, but D1 caps at 10 GB and the audit trail fills it, and isolation
depends on every query filtering correctly. (B) A central D1 for firms,
people and logins, plus one Durable Object with its own SQLite database per
room. (C) One D1 per firm: Workers bind D1 at deploy time, so adding a firm
is awkward. Chosen: B. Rooms are isolated by construction, capacity grows
with the number of rooms, and freezing or deleting a room is one operation.

**Watermark.** (1) An overlay drawn by the viewer in the browser: easy, and
defeated by reading the network traffic. (2) Stamped into the PDF by the
Worker before any bytes leave. Chosen: 2.

## Design

### Parts

- **Web app.** React single-page app, served as static assets by the Worker.
- **API Worker.** TypeScript with Hono. Authenticates, checks the caller's
  firm and room membership, then forwards to the room.
- **Central D1.** `firms`, `users`, `sessions`, `invite_links`, `rooms`
  (id, firm, name, status), `room_members` (user, room). Enough to sign in
  and list a person's rooms. No deal content.
- **Room Durable Object.** One per room, SQLite storage. Holds folders,
  documents, versions, teams, permissions, terms acceptance, Q&A and the
  audit trail. All rule checks for a room happen here.
- **R2.** One bucket. Keys: `rooms/{roomId}/docs/{docId}/v{n}/original.pdf`
  and `.../pages/{n}.pdf`. Never public; only the Worker reads it.
- **Queue.** Upload processing: validate the PDF, split it into pages.

### People, teams and rights

- Roles: firm admin (creates rooms), room admin, team member.
- A room has teams (for example one per bidder). A person is in one team per
  room.
- Each team has a right on each folder or document, inherited down the tree
  unless overridden: **none**, **view** (watermarked, in the viewer),
  **download** (watermarked PDF), **original** (unstamped file).
- Room admins have "view as": see the room exactly as a chosen team does.
- Teams never see other teams' existence, members or questions.
- People can be disabled; a disabled person's sessions end immediately.
- Each team can have terms of access that a person accepts once before
  entering the room. Acceptance is recorded.

### Documents

- Folder tree with automatic index numbers (1, 1.1, 1.1.3) that renumber on
  move. Drag-and-drop bulk upload keeps folder structure.
- Replacing a document adds a version; old versions stay for admins.
- Folders and documents can be disabled (hidden from teams) without deleting.
- Search by name and index number. Index exportable as CSV.
- New documents start visible to admins only until rights are set.

### Watermark

- Text per viewer: name, email, date and time (UTC), IP address. Repeated
  diagonally across each page, plus a footer line. Room admins set the
  template, opacity and colour per room.
- At upload the queue consumer splits the PDF into single-page PDFs in R2.
- **View:** the viewer (pdf.js) requests one page at a time; the Worker
  stamps that page with pdf-lib and returns it with no-store headers.
- **Download:** the Worker stamps the whole document and streams it.
- **Print:** from the stamped download only.
- **Original:** only for teams with the original right. Logged separately.
- There is no route that returns R2 bytes without passing the stamp step or
  the original-right check.
- Known limit: the watermark is a layer inside the PDF. Someone skilled with
  PDF editing tools can remove it. Turning each page into an image would
  close that gap and is not feasible in a Worker; it is a later option.

### Q&A

- One-way: bidder teams ask, the firm answers.
- A question has a subject, optional document reference and a status: draft,
  submitted, assigned, answered (pending approval), disclosed, closed.
- Admins assign questions, approve answers, and disclose an answer to the
  asking team or to all teams. Follow-up questions link to the parent.
- Per-team submission limits (per day and in total). Q&A can be paused.
- Export to CSV.

### Audit and reports

- Append-only table in the room's Durable Object: who, what, which document
  and version, when, IP, user agent. Written in the same transaction as the
  action it records.
- Events: sign-in, terms accepted, page viewed, download, original download,
  upload, replace, move, rename, rights changed, person invited, disabled or
  enabled, question events, room frozen or archived.
- Reports, on screen and as CSV: activity by person, views by document,
  downloads, room size, Q&A summary.

### Room lifecycle

Active, frozen (read-only for admins, closed to teams), archived (closed to
everyone but firm admins). Reopening is allowed from frozen.

### Sign-in

Email address and password. Hornburg sends no email in the pilot.

- An admin adds a person and gets a one-time invite link (valid 7 days) to
  pass on themselves. The person opens it and sets their own password.
- Password reset works the same way: an admin issues a one-time reset link.
- Passwords: 12 characters minimum, stored as salted scrypt hashes.
- Five failed attempts lock the account for 15 minutes; attempts are audited.
- Sessions are HttpOnly cookies with an idle timeout set per room.
- With no email, there are no notifications: people see new documents and
  Q&A activity when they sign in.

### Limits

- PDF only, 50 MB per file for the pilot, because splitting and whole-file
  stamping load the file into Worker memory. Uploads go through the Worker.
- Encrypted or damaged PDFs are rejected at upload with a clear message.

### Errors

- A failed split marks the document "processing failed" for admins; teams
  never see it. Retry is one click.
- If stamping fails, the request fails. Nothing unstamped is ever returned
  as a fallback.

### Testing

- Unit tests for rights inheritance, index numbering and Q&A state changes.
- Integration tests with Cloudflare's Workers test pool against real D1,
  Durable Object and R2 emulation: one test per anti-goal (no unstamped
  bytes, no cross-team or cross-firm read, every action audited).
- A stamped PDF is parsed in tests to confirm the viewer's text is present.

## Calls made by the builder, not yet agreed

- Invite and reset links are handed out by an admin, since nothing is emailed.
- Password rules: 12 characters, lockout after five failures.
- 50 MB file cap.
- Stack: TypeScript, Hono, React with Vite, pdf-lib, pdf.js.
- One person belongs to one team per room.
- CSV for exports, not Excel.

## Left to the builder

Table schemas, API routes, screen layout, queue retry settings.
