# Glossary

Plain-language meanings of the technical words used in this repository and in the guide.

| Word | What it means here |
|---|---|
| **API** | The set of requests the screens can make to the back end, such as "list this room's folders". Hornburg's is documented in docs/api.md. |
| **Archive (a room)** | To close a room for good. People outside the firm lose access; firm admins can still read it. |
| **Archive (the file)** | One zip file holding every original document in a room, the document index and the logbook. |
| **Audit trail (logbook)** | The list of everything anyone did in a room, with the time and internet address. It cannot be edited from inside Hornburg. |
| **Authenticator app** | A phone app, such as Google Authenticator or 1Password, that shows a new six-digit code every 30 seconds for two-step sign-in. |
| **Automated test** | A small program that checks one rule still holds, for example that a team sees nothing until it is given a right. Hornburg has 55. |
| **Back end** | The part of the software that runs on Cloudflare and enforces the rules. The code is in src/. |
| **Backup** | A second copy kept somewhere else in case the first is lost. Hornburg has no backup routine of its own yet. |
| **Bandwidth** | The amount of data sent over the internet. Many providers charge for it; see Egress. |
| **Binding** | The setting that lets the Worker use a Cloudflare service, such as the database or the bucket. Listed in wrangler.jsonc. |
| **Bootstrap token** | A secret value asked for once, when the first firm is created, so a stranger cannot claim a new installation. |
| **Browser** | The program used to visit websites, such as Chrome, Safari or Edge. Hornburg needs nothing else installed. |
| **Bucket** | Cloudflare's word for a place that stores files. Hornburg has one, called the vault in this guide. |
| **Bulk download** | Downloading a whole folder as one zip file. Each document in it is stamped for the person downloading. |
| **CI (continuous integration)** | Running the automated tests on GitHub every time the code changes. Written for Hornburg but not yet switched on. |
| **Cloudflare** | The company whose worldwide network Hornburg runs on. The firm pays Cloudflare directly. |
| **Code** | The written instructions that make up the software. |
| **Command line (terminal)** | A window where instructions are typed instead of clicked. Deploying Hornburg uses it. |
| **Commit** | One recorded change to the code, with who made it and when. |
| **Content Security Policy** | A rule the site sends to the browser saying what it may load. Hornburg's forbids anything from other websites. |
| **Cookie** | A small value the browser keeps to show that someone is signed in. Hornburg's cannot be read by scripts on the page. |
| **CPU time** | How long Cloudflare's computers spend working on a request. Stamping pages is what uses it. |
| **CSV** | A plain spreadsheet file that Excel can open. Reports and logs export in this format. |
| **D1** | Cloudflare's database service. Hornburg uses it for the short shared records: firms, people, sessions and the list of rooms. |
| **Data room** | A secure online place where a seller shares confidential documents with possible buyers during a deal. |
| **Database** | An organised store of records, such as the list of people or the logbook. |
| **Dependabot** | A GitHub feature that proposes updates when a piece of software Hornburg relies on has a newer or safer version. |
| **Dependency** | Software written by others that Hornburg relies on, such as the library that edits PDFs. |
| **Deploy** | To publish the software to Cloudflare so people can use it. |
| **Document index** | The numbered list of folders and documents in a room, such as 2.1 and 2.2. |
| **Durable Object** | Cloudflare's name for a small private program with its own database. Hornburg starts one for each room. |
| **Egress** | The charge some providers make for data leaving their storage, in other words for downloads. Cloudflare R2 does not charge it. |
| **Encryption** | Scrambling information so that only someone with the key can read it. "At rest" means while stored; "in transit" means while travelling over the internet. |
| **Erase (a room)** | To delete an archived room permanently: its files, its records and its logbook. |
| **Freeze (a room)** | To pause outside access to a room without closing it. A firm admin can reopen it. |
| **Front end** | The screens people see in their browser. The code is in web/. |
| **Git** | The tool that records every change to the code. |
| **GitHub** | The website that stores the code and its history. Hornburg is at github.com/RuffBudda/hornburg. |
| **Hash (of a password)** | A scrambled form of a password that cannot be turned back into the password. Hornburg stores only this, made with a method called scrypt. |
| **Hono** | The software library Hornburg's back end uses to receive requests and send answers. |
| **HTTPS (TLS)** | The encrypted connection between a browser and a website, shown by the padlock in the address bar. |
| **Invite link** | A one-time web address, valid for 7 days, that lets a new person choose their password. |
| **IP address** | The number that identifies where a person connected from. It appears in the watermark and the logbook. |
| **ISO 27001** | An international standard for how a company manages information security, checked by an outside auditor. |
| **Lockout** | Blocking sign-in for 15 minutes after five wrong passwords or codes in a row. |
| **Migration** | A file that creates or changes database tables. Hornburg's are in migrations/. |
| **Node.js and npm** | Free tools a developer installs to build and test Hornburg on their own computer. |
| **PDF** | The document format Hornburg accepts. It looks the same on every device. |
| **pdf-lib** | The software library that cuts PDFs into pages and prints the watermark on them. |
| **pdf.js** | The software library that shows a PDF page inside the browser. |
| **Penetration test** | Hiring specialists to try to break in and report what they find. |
| **Queue** | A waiting line for work to be done shortly. New uploads wait in one to be checked and cut into pages. |
| **R2** | Cloudflare's file storage service, where the documents are kept. It has no egress charge. |
| **React** | The software library used to build Hornburg's screens. |
| **Redaction** | Blacking out part of a document so it cannot be read. Hornburg does not do this. |
| **Repository (repo)** | The folder of code and its full history, kept on GitHub. |
| **Request** | One message from a browser to the back end, such as "show me page 4". Cloudflare counts these for billing. |
| **Reset link** | A one-time web address a firm admin creates so someone can choose a new password. It also clears two-step sign-in. |
| **Right** | What a team may do with a folder or document: nothing, view, download, or original. |
| **Roll back** | To return to the previous version of the software, or of a database, after a mistake. |
| **RoomDO** | The name in the code for the Durable Object that runs one room. |
| **Secret** | A value, such as the bootstrap token, stored by Cloudflare so that it never appears in the code. |
| **Server and serverless** | A server is a computer that runs software around the clock. Serverless means Cloudflare runs the software only when a request arrives, so there is no machine to look after. |
| **Session** | The period during which someone stays signed in. Hornburg ends it after inactivity, and always within a day. |
| **SOC 2** | A report by an independent auditor on how well a company protects its customers' data. |
| **SQL and SQLite** | SQL is the language used to ask a database questions. SQLite is the small database engine each room uses. |
| **SSO (single sign-on)** | Signing in with a company account, such as Microsoft, instead of a separate password. Hornburg does not have it. |
| **Static assets** | The fixed files that make up the screens, served as they are. |
| **Team** | A group of outside people who share the same rights, such as one bidder. |
| **Two-step sign-in** | Signing in with a password and then a six-digit code from a phone app. Also called two-factor authentication, 2FA or TOTP. |
| **TypeScript** | The programming language Hornburg is written in. |
| **Vite** | The tool that packages the screens into files a browser can load. |
| **Watermark** | Text printed faintly across a page. Here it names the reader. |
| **Worker** | Cloudflare's name for a program that runs on its network only when someone makes a request. Hornburg is one. |
| **Workers Paid plan** | Cloudflare's $5-a-month plan, which Hornburg needs. |
| **wrangler** | Cloudflare's command-line tool for creating services and deploying. Its settings file is wrangler.jsonc. |
| **Zip** | One file that bundles many files together. |
