# Security

## Reporting a problem

Please do not open a public issue for a security problem. Use
**Security → Report a vulnerability** on this repository, which sends a private
report to the maintainers. Include what you did, what happened, and what you
expected. You should get a reply within five working days.

## What Hornburg does

- Every page and download is stamped with the reader's name, email, time and IP address.
- Rights per team on every folder and document; a new team sees nothing.
- Passwords of 12 characters or more, stored as scrypt hashes. Five wrong attempts lock the account for 15 minutes.
- Optional two-step sign-in with an authenticator app, which a room can make compulsory. Off by default; set `TWO_STEP` to `"on"` in `wrangler.jsonc`.
- Access end dates per person, and instant disabling.
- Sessions end after inactivity and in any case a day after sign-in.
- Uploads must be real PDFs; files carrying JavaScript, launch actions or attachments are refused.
- A full audit trail per room and a firm-wide log of sign-ins and account changes.
- Strict browser security headers; no third-party scripts.

The readiness review against SOC 2 is in [docs/soc2-readiness.md](docs/soc2-readiness.md).
It lists what is still missing. This is a pilot build and has not had an
independent penetration test.
