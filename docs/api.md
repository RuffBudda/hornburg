# Hornburg HTTP API

All routes are under `/api`. JSON in, JSON out, unless noted. Authentication is
a session cookie (`hb_session`, HttpOnly) set by sign-in; send requests with
`credentials: 'same-origin'`. Errors are `{ "error": "<code>" }` with a status.

Status codes used everywhere: 401 not signed in or session timed out (go to
sign-in), 403 not allowed, 404 not found or not visible to you, 409 conflict
(code says why), 422 invalid input, 428 `terms_required` (show the terms
screen), 423 `locked` (account locked for 15 minutes).

Rights, in increasing order: `none`, `view`, `download`, `original`.
Room roles: `room_admin`, `member`. Room status: `active`, `frozen`, `archived`.

## Accounts

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/auth/status` | | `{setUp, twoStep}`; `setUp` false means no firm exists yet; `twoStep` false means two-step sign-in is switched off for this deployment (`TWO_STEP` in `wrangler.jsonc`), its routes return 404 `two_step_off` and nobody is asked for a code |
| POST | `/auth/bootstrap` | `{firmName, email, name, token?}` | 201 `{firmId, userId, inviteToken}`; 409 `already_set_up` |
| POST | `/auth/set-password` | `{token, password}` | `{ok}` and signs in; 410 `link_invalid`; 422 `password_too_short` (min 12) |
| POST | `/auth/sign-in` | `{email, password, code?}` | `{ok}`; 401 `invalid_credentials`; 401 `two_step_required` (password was right, ask for the 6-digit code and send all three again); 401 `invalid_code`; 423 `locked` |
| POST | `/auth/sign-out` | | `{ok}` |
| GET | `/auth/me` | | `{id, email, name, firmId, isFirmAdmin, twoStep, firmName}` |
| POST | `/auth/change-password` | `{current, password}` | `{ok}`; 403 `wrong_password` |
| POST | `/auth/two-step/setup` | | `{secret, uri}`; `uri` is an `otpauth://` address to show as a QR code, `secret` is for typing in by hand. 409 `already_enabled` |
| POST | `/auth/two-step/enable` | `{code}` | `{ok}`; 422 `invalid_code`; 409 `setup_not_started`. Signs out the person's other sessions. |
| POST | `/auth/two-step/disable` | `{password, code}` | `{ok}`; 403 `wrong_password` or `invalid_code`; 409 `not_enabled` |

Two-step sign-in uses a standard authenticator app (6 digits, 30 seconds). A
code works once. Setting a password through an invite or reset link turns
two-step sign-in off, which is the way back in for someone who lost their phone.
Sessions end after 12 hours idle, after the room's own idle time-out, and in
any case 24 hours after sign-in.

Invite and reset links are not emailed. The API returns a token; the UI shows
the admin a link `{origin}/set-password?token=<token>` to copy and pass on.

## Firm level

| Method | Path | Who | Body | Returns |
|---|---|---|---|---|
| GET | `/rooms` | anyone | | `[{id, name, status, createdAt, idleTimeoutMinutes, requireTwoStep}]` rooms you can enter |
| POST | `/rooms` | firm admin | `{name}` | 201 `{id}` |
| PATCH | `/rooms/:roomId` | room admin | `{name?, idleTimeoutMinutes?, requireTwoStep?}` (5 to 720) | `{ok}`; 409 `enable_two_step_first` when the admin asking has not turned two-step sign-in on themselves |
| POST | `/rooms/:roomId/status` | firm admin | `{status}` | `{ok}`; 409 `invalid_transition`. active↔frozen, either→archived, archived is final |
| GET | `/people` | firm admin | | `[{id, email, name, isFirmAdmin, disabled, hasPassword, createdAt}]` firm staff |
| POST | `/people` | firm admin | `{email, name, isFirmAdmin?}` | 201 `{userId, inviteToken}`; 409 `email_in_use` |
| POST | `/people/:userId/link` | firm admin | | `{kind: 'invite'|'reset', token}` |
| POST | `/people/:userId/disable` `/enable` | firm admin | | `{ok}` |
| GET | `/security-events` | firm admin | | Latest 500 of `[{id, at, email, event, detail, ip, userAgent}]`, newest first. `?format=csv` downloads up to 50,000. |

Security events: `sign_in`, `sign_in_failed`, `sign_in_locked`, `two_step_failed`,
`two_step_enabled`, `two_step_disabled`, `password_set`, `password_changed`,
`link_issued`, `person_added`, `person_disabled`, `person_enabled`.

When a room has `requireTwoStep`, every request under `/rooms/:roomId/` from a
person without two-step sign-in returns 403 `two_step_required`. A person whose
access date has passed gets 403 `access_expired`.

## Inside a room: `/rooms/:roomId/...`

### Me, terms

| Method | Path | Returns |
|---|---|---|
| GET | `/me` | `{userId, role, teamId, teamName, termsPending, termsText, room: {id, name, status}, qaPaused}`. Works while terms are pending. |
| POST | `/terms/accept` | `{ok}` |

### Teams and people (room admin)

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/teams` | | `[{id, name, termsText, qaDailyLimit, qaTotalLimit, memberCount}]` |
| POST | `/teams` | `{name}` | 201 `{id}` |
| PATCH | `/teams/:teamId` | `{name?, termsText?, qaDailyLimit?, qaTotalLimit?}` (null clears) | `{ok}`. Changing terms makes the team accept again. |
| GET | `/members` | | `[{userId, email, name, role, teamId, teamName, disabled, addedAt, expiresAt, lastActiveAt}]` |
| POST | `/people` | `{email, name, role, teamId}` (teamId required for `member`) | 201 `{userId, existed, inviteToken}`; inviteToken is null when the person already has an account. 409 `already_member` |
| POST | `/people/:userId/invite-link` | | `{inviteToken}`; 409 `already_has_password` or `account_shared_with_another_firm` |
| POST | `/people/:userId/reset-link` | | firm admin only. `{resetToken}`; 409 `account_shared_with_another_firm` |
| PATCH | `/members/:userId` | `{teamId?, role?, expiresAt?}` | `{ok}`. `expiresAt` is an ISO date-time after which the person is refused (403 `access_expired`); null clears it. 409 `cannot_expire_self` |
| POST | `/members/:userId/disable` `/enable` | | `{ok}` |

### Documents

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/tree` | member | Flat list in display order: `[{id, parentId, kind: 'folder'|'document', name, index, right, disabled, version}]`. `version` is `{n, pages, sizeBytes, status: 'processing'|'ready'|'failed', error, uploadedAt}` or null. Admins see everything with `right: 'original'`; members see only what they may open. |
| GET | `/tree?viewAs=<teamId>` | admin | The tree exactly as that team sees it |
| GET | `/search?q=` | member | Same shape as tree, filtered by name or index number |
| GET | `/index.csv` | member | CSV download of the visible index |
| POST | `/folders` | admin | `{name, parentId?}` → 201 `{id}` |
| PATCH | `/nodes/:id` | admin | `{name}` |
| POST | `/nodes/:id/move` | admin | `{parentId, position}`; position is 0-based among the new siblings. 409 `cannot_move_into_itself` |
| POST | `/nodes/:id/disable` `/enable` | admin | Hides from all teams without deleting |
| POST | `/documents?name=&parentId=` | admin | Raw PDF bytes as the request body (`Content-Type: application/pdf`). 201 `{id, n}`. 413 `file_too_large` (50 MB), 422 `not_pdf`. The document is `processing` until split, usually a second or two; poll `/tree`. |
| POST | `/documents/:docId/versions` | admin | Raw PDF body. Replaces the document with a new version. |
| POST | `/documents/:docId/versions/:n/retry` | admin | Retry a `failed` version |
| GET | `/documents/:docId` | member | `{id, name, right, n, pages}` |
| GET | `/documents/:docId/versions` | admin | `[{n, sizeBytes, pages, status, error, uploadedAt, uploadedByName}]` |
| GET | `/documents/:docId/pages/:page` | view | **PDF bytes**: one page, watermarked for the caller. Pages from 1. Never cached. |
| GET | `/documents/:docId/download` | download | **PDF bytes**: whole document, watermarked, as an attachment |
| GET | `/documents/:docId/original` | original | **PDF bytes**: the file as uploaded |

`failed` version errors: `encrypted`, `damaged`, `empty`, `not_pdf`, `active_content` (the PDF carries JavaScript, a launch action or attached files),
`processing_failed`, `storage_failed`.

### Rights (room admin)

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/grants?teamId=` | | `[{teamId, nodeId, right}]`; explicit grants only |
| PUT | `/grants` | `{teamId, nodeId, right}`; `right: null` removes the grant so the node inherits | `{ok}` |

A node with no grant inherits from the nearest ancestor that has one; with
none anywhere the right is `none`.

### Watermark (room admin)

| Method | Path | Body |
|---|---|---|
| GET | `/watermark` | → `{template, opacity, color: [r,g,b]}` each colour 0 to 1 |
| PUT | `/watermark` | same shape. Template placeholders: `{name} {email} {datetime} {ip} {room}`. Opacity 0.05 to 0.6. |

### Q&A

| Method | Path | Who | Body | Returns |
|---|---|---|---|---|
| GET | `/qa` | member | | `{paused, subjects: string[], limits: {daily, total} | null, questions: [...]}` |
| POST | `/qa` | team member | `{subject, body, docId?, parentId?}` | 201 `{id}`; 409 `qa_paused`, `daily_limit_reached`, `question_limit_reached`; 403 `only_teams_ask` for admins |
| POST | `/qa/:id/assign` | admin | `{userId}` (a room admin) or null | |
| POST | `/qa/:id/answer` | admin | `{body}`; drafts or edits the answer | 409 `already_disclosed` |
| POST | `/qa/:id/disclose` | admin | `{scope: 'team' | 'all'}`; releases the answer | 409 `no_answer` |
| POST | `/qa/:id/close` | admin | | |
| PUT | `/qa/settings` | admin | `{paused?, subjects?}` | |
| GET | `/qa.csv` | member | | CSV |

Question as an admin sees it: `{id, seq, subject, body, docId, docName,
parentId, status: 'submitted'|'assigned'|'answered'|'disclosed'|'closed',
teamId, teamName, askedByName, assignedTo, assignedToName, answer, answeredAt,
disclosure: 'team'|'all'|null, createdAt}`.

Question as a team member sees it: `{id, seq, subject, body, docId, docName,
parentId, status: 'open'|'answered'|'closed', askedByName, answer, answeredAt,
mine, createdAt}`. `mine: false` means it came from another team and was
disclosed to everyone; the asker is hidden.

### Reports (room admin). Add `?format=csv` to download.

| Path | Rows |
|---|---|
| `/reports/activity` | `{userId, name, email, teamName, actions, views, downloads, originals, questions, lastActiveAt}` |
| `/reports/documents` | `{id, name, views, downloads, originals, people, lastAt}` |
| `/reports/qa` | `{teamId, teamName, total, open, answered, closed}` |
| `/reports/size` | one object `{documents, folders, versions, bytes, pages}` (no CSV) |
| `/audit?limit=&beforeSeq=&userId=&action=` | `{seq, at, userId, name, email, action, targetType, targetId, targetName, detail (JSON string), ip, userAgent}` newest first, page with `beforeSeq` |

Audit actions: `room.create room.rename room.freeze room.reopen room.archive
team.create team.update member.add member.update member.disable member.enable
link.invite link.reset terms.accept folder.create node.rename node.move
node.disable node.enable grant.set watermark.set document.upload
document.replace document.retry document.view document.download
document.original index.export question.ask question.assign question.answer
question.disclose question.close qa.settings qa.export report.export`.

### Room states

- `frozen`: team members get 403 `room_frozen` on everything; admins can read
  but every change returns 409 `room_not_active`.
- `archived`: only admins of the owning firm can enter, read-only.

### Many documents at once

| Method | Path | Who | Returns |
|---|---|---|---|
| GET | `/bulk.zip?folderId=` | member | A zip of every document under the folder (or the whole room) that the caller may download, each stamped for them. 404 `nothing_to_download`; 413 `too_much_to_download` (over 200 documents or 500 MB) |
| GET | `/archive.zip` | firm admin | A zip of every original, `document-index.csv` and `audit-trail.csv`. 413 `archive_too_large` (over 5,000 documents or 3 GB) |
| POST | `/erase` `{confirm}` | firm admin | Permanently deletes an archived room. `confirm` must equal the room name. `{erased, roomId, name, filesDeleted, erasedAt}`; 409 `archive_first`; 422 `name_does_not_match` |
