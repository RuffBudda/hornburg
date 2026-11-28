<img src="assets/logo.svg" width="260" alt="Hornburg">

# Hornburg

![Runs on Cloudflare Workers](https://img.shields.io/badge/runs%20on-Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white)
![Hono](https://img.shields.io/badge/API-Hono-E36002?logo=hono&logoColor=white)
![No server](https://img.shields.io/badge/servers-none-1d6b3a)
![Status: pilot](https://img.shields.io/badge/status-pilot-79378b)
![SOC 2: not certified](https://img.shields.io/badge/SOC%202-not%20certified-8a90a2)
[![Last commit](https://img.shields.io/github/last-commit/RuffBudda/hornburg)](https://github.com/RuffBudda/hornburg/commits/main)

A virtual data room that runs entirely on Cloudflare: Workers, R2, D1,
Durable Objects and Queues. No server, no container, no email, no AI.

Every PDF a team member opens or downloads is stamped with their name, email,
the time and their IP address before it leaves Cloudflare.

The name comes from the Hornburg, the stone fortress at Helm's Deep in
Tolkien's *The Lord of the Rings*, said never to have fallen while it was
defended. A burg is a walled stronghold: a place where valuables are kept and
only trusted people are let in. That is the job this does for deal documents.

- **Plain-language guide (PDF):** [how it is built, what it costs, how it is secured, how to deploy it](docs/Hornburg-how-it-is-built.pdf)
- SOC 2 readiness review: [docs/soc2-readiness.md](docs/soc2-readiness.md)
- Security policy: [SECURITY.md](SECURITY.md)
- API reference: [docs/api.md](docs/api.md)
- Glossary of technical words: [docs/glossary.md](docs/glossary.md)
- Design: [docs/superpowers/specs/2026-11-28-hornburg-data-room-design.md](docs/superpowers/specs/2026-11-28-hornburg-data-room-design.md)

## Security

- Per-reader watermark on every page and every download.
- Rights per team on each folder and document: none, view, download, original.
- Two-step sign-in with any authenticator app. A room can require it. **Off by default**: set `TWO_STEP` to `"on"` in `wrangler.jsonc` and deploy.
- Access end dates per person; disabling a person takes effect at once.
- Passwords of 12+ characters, scrypt-hashed; lock after five failures.
- Sessions end after inactivity and at most a day after sign-in.
- PDFs carrying scripts, launch actions or attachments are refused.
- Audit trail per room, plus a firm-wide log of sign-ins and account changes.
- Strict browser security headers, no third-party scripts.

Hornburg is not SOC 2 certified. The readiness review lists what is missing.

## How it is put together

| Part | Where | What it holds |
|---|---|---|
| Web app | `web/` (React, built to `web/dist`) | Served as static files by the Worker |
| API Worker | `src/index.ts` | Sign-in, room access, uploads, watermarking |
| Central database (D1) | `migrations/` | Firms, people, sessions, the list of rooms |
| Room object (Durable Object) | `src/room/` | One per room: folders, rights, Q&A, audit trail |
| Files (R2) | `src/files/`, `src/pdf/` | Originals and single-page copies |
| Queue | `src/pdf/queue.ts` | Checks each upload and splits it into pages |

## Run it locally

```sh
npm install
npm run build:web
npx wrangler d1 migrations apply hornburg --local
npm run dev
```

Open http://localhost:8787. The first visit asks you to create the firm and
its first admin.

```sh
npm test          # API tests, run inside the Workers runtime
npm run typecheck
```

## Deploy to Cloudflare

Needs the Workers Paid plan (about $5 a month): stamping a PDF needs more CPU
time than the free plan allows, and Durable Objects with Queues are part of it.

```sh
npx wrangler login
npx wrangler d1 create hornburg            # put the printed database_id into wrangler.jsonc
npx wrangler r2 bucket create hornburg-files
npx wrangler queues create hornburg-uploads
npx wrangler secret put BOOTSTRAP_TOKEN     # any long random value
npx wrangler d1 migrations apply hornburg --remote
npm run build:web
npx wrangler deploy
```

`BOOTSTRAP_TOKEN` stops a stranger from claiming a fresh deployment: creating
the first firm requires it. Without the secret, whoever reaches the site first
becomes its admin.

## Limits in this pilot

- PDF only, up to 50 MB per file.
- The watermark is a layer inside the PDF. It survives download and cannot be
  avoided by reading network traffic, but someone skilled with PDF editing
  tools can remove it.
- No email. Invite and password reset links are shown to an admin to pass on.
- No single sign-on, no antivirus engine, no independent penetration test yet.
- No search inside document text, no redaction.
- One firm is created through the first-run screen. Adding further firms is a
  database insert for now.
