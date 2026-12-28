# SOC 2 readiness review

Reviewed 28 November 2026 against the AICPA Trust Services Criteria (2017, with
the 2022 points of focus). Scope: the Hornburg code in this repository and the
Cloudflare services it runs on.

## Read this first

**Hornburg is not SOC 2 compliant, and no software can be on its own.** SOC 2
is a report that an independent audit firm writes about a *company*: its
people, policies and day-to-day evidence, as well as its software. A Type I
report covers one date. A Type II report covers three to twelve months of
operating evidence, and is the one buyers ask for.

This review answers a narrower question: if the firm running Hornburg went for
SOC 2, what does the product already cover, what does Cloudflare cover, and
what is missing?

**Result.** The product covers most of the technical controls an auditor looks
for in access, logging and encryption. Nine product gaps remain (listed below).
None of the company-side work has been started, and that is the larger part of
a SOC 2 audit.

Each line below is marked:

- **Built**: the product does this, and an automated test checks it.
- **Cloudflare**: inherited from Cloudflare, which holds its own SOC 2 Type II and ISO 27001 reports. An auditor will ask for a copy of Cloudflare's report.
- **Company**: something the firm must do; no code can.
- **Gap**: missing from the product today.

## Security (the common criteria, required for every SOC 2)

| Criteria | What the auditor wants | Status | Evidence or what is missing |
|---|---|---|---|
| CC1 Control environment | Named owner for security, code of conduct, background checks | Company | Nothing exists yet |
| CC2 Communication | Security policy staff have read; a way to report problems | Company, partly built | `SECURITY.md` gives outsiders a private reporting route. Internal policies do not exist |
| CC3 Risk assessment | A written risk register, reviewed yearly | Company | The gap list in this file is a starting point |
| CC4 Monitoring | Regular checks that controls still work | Company, partly built | 55 tests, run by hand. **Gap:** nothing runs them automatically when the code changes. Nobody reviews the logs on a schedule yet |
| CC5 Control activities | Controls matched to risks | Company | Follows from CC3 |
| CC6.1 Logical access | Sign-in, strong passwords, encryption | Built | 12-character minimum, scrypt hashes, lock after 5 failures, optional two-step sign-in that a room can make compulsory. `src/auth/`. **Two-step sign-in is switched off in the shipped configuration** (`TWO_STEP` in `wrangler.jsonc`); an auditor will expect it on |
| CC6.1 Encryption at rest | Stored data encrypted | Cloudflare | R2, D1 and Durable Objects encrypt with AES-256 |
| CC6.2 Granting access | New users approved before they get in | Built | Only an admin can add a person. Invite links are single use and last 7 days. A new team sees nothing until granted |
| CC6.3 Changing and removing access | Least privilege; fast removal | Built | Rights per team per folder. Disable takes effect at once and ends sessions. Access end dates per person |
| CC6.3 Access reviews | Periodic review of who has access | Company | The members list and security log export to CSV to support it |
| CC6.4 Physical access | Data centre security | Cloudflare | |
| CC6.6 Boundary protection | Protection from outside threats | Built, with a gap | Same-origin check, HttpOnly Secure cookies, strict Content-Security-Policy, no third-party scripts. **Gap:** no rate limit per IP address |
| CC6.7 Data in transit | Encryption between user and service | Cloudflare, built | TLS on every connection; the app sends HSTS |
| CC6.8 Malicious software | Uploads checked | Partly built | Uploads must parse as PDF; files with JavaScript, launch actions or attachments are refused. **Gap:** no antivirus engine |
| CC7.1 Vulnerability detection | Scanning and patching | Partly built | `npm audit` finds dependencies with known serious flaws; it and dependency updates are run by hand. **Gap:** no automatic scanning or update proposals, no penetration test |
| CC7.2 Anomaly monitoring | Logs collected and watched | Partly built | Audit trail per room; firm-wide log of sign-ins, failures, lockouts and account changes. **Gap:** nothing raises an alert |
| CC7.3 to CC7.5 Incident response | A written plan, tested | Company | Nothing exists yet |
| CC8.1 Change management | Changes reviewed, tested, approved | Partly built | Git history; tests are run by hand. **Gap:** no automatic checks on changes (CI is written but switched off). **Company:** turn on branch protection and require a second reviewer |
| CC9.1 Business continuity | Risk mitigation, recovery | Gap | See Availability |
| CC9.2 Vendor management | Suppliers assessed | Company | One supplier, Cloudflare. File their SOC 2 report yearly |

## Availability

| Criteria | Status | Detail |
|---|---|---|
| A1.1 Capacity | Cloudflare | Scales on demand. No server to size |
| A1.2 Backups and recovery | Cloudflare, with a gap | D1 and Durable Objects can be rolled back to any minute in the last 30 days. R2 stores each file redundantly. **Gap:** deleted or overwritten files in R2 are not recoverable; there is no second copy outside Cloudflare |
| A1.3 Recovery testing | Gap | A restore has never been rehearsed |

## Confidentiality

| Criteria | Status | Detail |
|---|---|---|
| C1.1 Identify and protect confidential data | Built | Every file is confidential by default. One private database per room. No direct links to stored files. Per-reader watermark on every page and download. Tests prove one firm cannot reach another's room |
| C1.2 Disposal | Built | A firm admin can erase an archived room after typing its name: files, records and audit trail are deleted, and the erasure is written to the firm's security log. A full archive can be downloaded first |

## Processing integrity

| Criteria | Status | Detail |
|---|---|---|
| PI1 Complete and accurate processing | Built | Originals are kept byte for byte (tested). Failed uploads are shown as failed, never silently dropped. Each change and its audit row are written in one transaction |

## Privacy

Only needed if the firm chooses to include it. Hornburg stores names, email
addresses, IP addresses and browser details of everyone who signs in.

| Area | Status | Detail |
|---|---|---|
| Notice and consent | Partly built | Each team can be made to accept terms before entry. No privacy notice text is supplied |
| Retention and erasure | Gap | No retention period and no tool to erase one person's data |
| Where data is stored | Gap | Not pinned to a region. Cloudflare can pin R2, D1 and Durable Objects to the EU; the deploy steps do not do it yet |

## The nine product gaps, in the order I would close them

1. **Independent penetration test.** Nothing replaces it, and buyers ask for the report.
2. **Rate limit per IP address.** One Cloudflare WAF rule on `/api/auth/*`. No code needed, but it needs a custom domain.
3. **Alerts on the security log.** For example, a message to an admin when an account locks.
4. **Second copy of the files.** Turn on R2 bucket versioning or copy nightly to a second bucket, then rehearse a restore.
5. **Single sign-on** with the firm's own identity provider (Microsoft Entra ID, Okta, Google).
6. **Antivirus scan of uploads.** Needs an outside scanning service; Workers cannot run one.
7. **Encrypt the two-step secrets** with a key held as a Worker secret. Today they rely on Cloudflare's encryption at rest, so anyone with access to the D1 database could read them.
8. **Region pinning and a retention period** for personal data.
9. **Automatic checks on every change.** The tests and the scan for flawed dependencies are run by hand. A CI workflow is written but switched off; turning it on closes this.

Two smaller points an auditor would raise:

- A firm admin can issue a reset link for a person and then sign in as them. It is logged in the security log and the room's audit trail, but it is possible.
- The audit trail cannot be edited through the product, but someone with the firm's Cloudflare account could change the database directly. Keep that account to two named people with hardware-key sign-in.

## What the firm must do itself

Roughly in order, for a Type II report:

1. Name a person responsible for security.
2. Write the core policies: information security, access control, incident response, change management, vendor management, business continuity, acceptable use.
3. Keep a risk register and review it once a year.
4. Protect the Cloudflare and GitHub accounts: hardware keys, two named admins, branch protection, required review.
5. Train staff on security when they join and yearly after.
6. Review who has access to each room every quarter, and keep the evidence.
7. Run the incident response plan once as a rehearsal.
8. Choose an audit firm. Most start with a readiness assessment, then Type I, then a Type II covering at least three months.

A compliance tool such as Vanta or Drata collects much of this evidence
automatically, and typically costs more per year than Hornburg costs to run.

## How this compares with what Ansarada publishes

From Ansarada's public website, help centre and terms, checked on 28 November
2026. Features not confirmed on their own pages are left out.

| Ansarada states | Hornburg |
|---|---|
| ISO 27001 certified, covered by a SOC 2 attestation | Not certified. Runs on Cloudflare, which is |
| TLS 1.2 or higher in transit, AES-256 at rest | Same, provided by Cloudflare |
| Watermarks on PDFs | Built: name, email, time and IP on every page and download |
| Controls over who can view, print and save | Built: none, view, download, original per team. Printing from the viewer is switched off; this deters, it cannot prevent a screenshot |
| Document expiry | Built as an access end date per person |
| Authenticator-based multi-factor sign-in | Built: any authenticator app; a room can require it |
| Single sign-on (Microsoft Entra ID) | Not built |
| Remote self-destruct of downloaded files | Not built. It needs a locked-down file format and reader. Access can be ended at once, and every download carries the reader's name |
| Secure Office for Word, Excel, PowerPoint | Not applicable: Hornburg accepts PDF only |
| Anti-malware scanning of uploads | Partly: PDFs with scripts, launch actions or attachments are refused. No antivirus engine |
| Third-party penetration test every six months | Not done |
| Audit trail and reports | Built, with CSV export |
| Data residency options | Available from Cloudflare, not yet switched on |
