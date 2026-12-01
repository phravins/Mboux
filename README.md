<p align="center">
  <img src="docs/assets/logo.svg" width="120" height="120" alt="Mboux Mail logo">
</p>

<h1 align="center">Mboux Mail</h1>

<p align="center">
  <b>A fast, good-looking web mail client for the mailboxes you already have.</b><br>
  Google · Microsoft · iCloud · Yahoo · any IMAP/SMTP server
</p>

<p align="center">
  <img alt="Status: in development" src="https://img.shields.io/badge/status-in%20development-orange">
  <a href="https://github.com/phravins/Mboux/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/phravins/Mboux/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Node.js 22.13+" src="https://img.shields.io/badge/node-%E2%89%A5%2022.13-339933?logo=node.js&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white">
  <img alt="React 18" src="https://img.shields.io/badge/React-18-61dafb?logo=react&logoColor=black">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

<p align="center">
  <a href="#-run-it-locally">Run locally</a> ·
  <a href="#-screenshots">Screenshots</a> ·
  <a href="#-connecting-accounts">Connecting accounts</a> ·
  <a href="#-your-own-mail-server">Own mail server</a> ·
  <a href="#%EF%B8%8F-configuration">Configuration</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

> [!IMPORTANT]
> **🚧 Mboux is under active development.**
> It already reads, syncs and sends real mail, but things may still change or break between commits.
> **A stable self-hosted release is coming soon.** Until then, please try it out, but keep backups of anything important and [report what you find](https://github.com/phravins/Mboux/issues).

<p align="center">
  <img src="docs/screenshots/inbox.png" alt="The Mboux inbox, connected to a real IMAP account, with a message and its PDF attachment open" width="100%">
</p>

## ✨ What is Mboux?

Mboux is a mail client that runs in your browser and talks to your **real** mail servers. There's no new address and no separate Mboux password: you sign in with the mail account you already have, and your mail stays with your provider.

- **Real IMAP sync.** INBOX updates live through IMAP IDLE. Other folders are checked on a timer.
- **Two-way.** Reading, flags (with Apple Mail colours), moves, deletes, folders and drafts are all written back to the server, so your phone and other apps stay in step.
- **Real sending over SMTP**, through the account itself. Mail goes through an outbox that survives a restart and retries after 1, 5 and 30 minutes. Replies keep `In-Reply-To` and `References`, so threads stay together in everyone's client.
- **Several accounts, one inbox.** Add as many accounts as you like and choose which one to send from.
- **Attachments** both ways, with inline images in HTML mail.
- **Private by default.** HTML mail is shown in a sandboxed frame, and remote images are blocked until you allow them. Passwords and tokens are encrypted on disk and never reach the browser.
- **Light and dark themes**, keyboard shortcuts, smart replies, rules, VIPs, search and Mail Cleanup.
- **Self-hosted.** One small Node.js server with a built-in SQLite cache. No external database and no native modules.
- **Or be the mail provider.** With the included Postfix, Dovecot, Rspamd and ClamAV setup, people get addresses at your domain, with real aliases, private relay addresses, custom domains, server-side filters, spam and virus protection. See [Your own mail server](#-your-own-mail-server).

## 📸 Screenshots

Every screenshot below is the real app, connected to a real IMAP/SMTP server running on a laptop.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/signin.png" alt="Sign-in screen with Google, Microsoft, iCloud, Yahoo and Other Mail"></td>
    <td width="50%"><img src="docs/screenshots/manual-setup.png" alt="Manual IMAP and SMTP server settings form"></td>
  </tr>
  <tr>
    <td align="center"><b>Sign in</b> with the mail account you already have</td>
    <td align="center"><b>Any provider:</b> settings are found for you, or enter them yourself</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/compose.png" alt="Compose window replying to a message"></td>
    <td width="50%"><img src="docs/screenshots/accounts.png" alt="Settings showing a connected mail account"></td>
  </tr>
  <tr>
    <td align="center"><b>Write and reply,</b> sent over your own SMTP server</td>
    <td align="center"><b>Manage accounts:</b> connection status, add or remove</td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/inbox-dark.png" alt="Dark theme showing an HTML newsletter"></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><b>Dark mode,</b> with HTML mail shown safely in a sandbox</td>
  </tr>
</table>

## 🚀 Run it locally

### Requirements

- **Node.js 22.13 or newer.** The server uses the built-in `node:sqlite`, which needs no flag from 22.13. Check with `node -v`. Use **22.16 or newer** for fast search: from that version Node's SQLite has full-text search. Older versions search by reading through the cache instead (the Docker image uses 22.23).
- **npm**, which comes with Node.js.
- **Docker** (optional). Only needed for the local test mail server and the end-to-end tests.

### 1. Install and start

```sh
git clone https://github.com/phravins/Mboux.git
cd Mboux
npm install
npm run build      # type-check, then build the web app and the server
npm start          # → http://localhost:8787
```

Open <http://localhost:8787> and sign in with one of your mail accounts. See [Connecting accounts](#-connecting-accounts) for what each provider needs.

### 2. Just want to look around?

You don't need a mail account to look around. Open <http://localhost:8787/#demo>, or choose **Look around with sample mail instead** on the sign-in screen. Demo mode uses sample mail kept in your browser and never contacts a mail server.

### 3. Try it with a local test mail server

To try real sync and sending without touching your own mailbox, run [GreenMail](https://greenmail-mail-test.github.io/greenmail/), a throwaway IMAP/SMTP server, in Docker:

```sh
docker run -d --name mboux-greenmail -p 3025:3025 -p 3143:3143 \
  -e GREENMAIL_OPTS="-Dgreenmail.setup.test.all -Dgreenmail.hostname=0.0.0.0 \
  -Dgreenmail.users=alice:pw@test.example,bob:pw@test.example -Dgreenmail.users.login=email" \
  greenmail/standalone:2.1.3
```

Then sign in to Mboux:

1. Choose **Other Mail** and enter `alice@test.example`, password `pw`.
2. Choose **Edit server settings manually** and enter:

   | | Server | Port | Security |
   |---|---|---|---|
   | IMAP | `127.0.0.1` | `3143` | None |
   | SMTP | `127.0.0.1` | `3025` | None |

3. Send a message to `bob@test.example`, then sign in as Bob in a private window to see it arrive.

When you're done, remove the server with `docker rm -f mboux-greenmail`.

> GreenMail keeps everything in memory, and "None" security sends passwords in plain text. Use it only on your own machine, for testing.

### 4. Development mode (hot reload)

Run the API server and the Vite dev server side by side. Vite forwards `/api` to the server.

```sh
npm run build:server && npm start     # terminal 1: API on :8787
npx vite                              # terminal 2: app on http://localhost:5173
```

Run `npm run build:server && npm start` again after changing anything in `server/`. Changes in `src/` reload in the browser on their own.

## 📬 Connecting accounts

| Provider | Sign-in | What you need |
|---|---|---|
| **iCloud** | App-specific password | Create one at account.apple.com → Sign-In and Security → App-Specific Passwords |
| **Yahoo** | App password | Yahoo account security → Generate app password |
| **Other** | Password | Nothing else. Mboux looks up the server settings automatically: autoconfig, then the Thunderbird ISPDB, then DNS SRV and MX records, then common host names. If that fails, choose **Edit manually** and enter the IMAP and SMTP settings yourself |
| **Google** | OAuth | An OAuth app of your own ([setup below](#google)) |
| **Microsoft** | OAuth | An app registration of your own ([setup below](#microsoft-outlookcom-hotmail-microsoft-365)) |

- Mboux checks the login with both the IMAP and the SMTP server before it saves an account.
- If an "Other" address uses Google Workspace or Microsoft 365, Mboux spots this from its MX records and offers that provider's sign-in instead.
- The Google and Microsoft buttons show **Not set up** until their client ID and secret are configured.

### Google

1. In Google Cloud Console, create a project.
2. On the OAuth consent screen, set the user type to **External** and add the scopes `openid`, `email`, `profile` and `https://mail.google.com/`.
3. Add every person who will sign in as a **test user**.
4. Under Credentials, create an **OAuth client ID** of type *Web application*. Set its redirect URI to `${PUBLIC_URL}/api/oauth/google/callback`, for example `http://localhost:5173/api/oauth/google/callback` in development.
5. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

> [!NOTE]
> **Testing mode:** while the consent screen is in *Testing*, Google ends refresh tokens after **7 days**. When that happens, Mboux shows a "Sign in again" banner for the account. To avoid it, publish the app to *In production*. It stays unverified and works for up to 100 users, and users see an "unverified app" warning once.

Gmail saves sent mail itself, so Mboux doesn't add its own copy to Sent. Archive maps to `[Gmail]/All Mail`.

### Microsoft (Outlook.com, Hotmail, Microsoft 365)

1. In Microsoft Entra admin center, go to **App registrations** and choose **New registration**.
2. Under supported account types, choose *Accounts in any organizational directory and personal Microsoft accounts*.
3. Add a **Web** redirect URI: `${PUBLIC_URL}/api/oauth/microsoft/callback`.
4. Under **Certificates & secrets**, create a client secret.
5. Under **API permissions**, add these delegated permissions: `offline_access`, `openid`, `email`, `profile`, `IMAP.AccessAsUser.All` and `SMTP.Send` (all under *Office 365 Exchange Online* / Microsoft Graph).
6. Set `MS_CLIENT_ID` and `MS_CLIENT_SECRET`. Set `MS_TENANT` too if you want to limit sign-in to one tenant.

Some Microsoft 365 tenants have SMTP AUTH turned off. An admin can turn it back on for each mailbox under *Mail → Manage email apps → Authenticated SMTP*.

## 📮 Your own mail server

Mboux can also host mail itself. [`compose.yaml`](compose.yaml) runs the app together with **Postfix** (SMTP),
**Dovecot** (IMAP, storage, Sieve filters), **Rspamd** (spam filtering, DKIM signing) and **ClamAV** (viruses), with
**Caddy** for HTTPS and Let's Encrypt certificates and **Unbound** as the server's own DNS resolver:

```sh
git checkout v2.0.0                # a release (see Releases); main is where development happens
cp .env.example .env               # MAIL_DOMAIN, MAIL_HOSTNAME, PUBLIC_URL, MBOUX_SECRET
docker compose pull                # that release's images (or build them here: docker compose up -d --build)
docker compose up -d
docker compose exec mboux npm run mail -- add you@example.com --name "Your Name"
```

Then sign in with that address through **Mboux Mail** (or let people create their own with `MAIL_SIGNUP=open`). The app's aliases, Hide My Address, custom domain, blocked
senders, rules, forwarding and auto-reply now work on the server itself, for every mail app. Spam lands in Junk,
viruses are refused, and moving mail in or out of Junk trains the spam filter. Each phone or mail app can have
its own revocable **app password**, and a custom domain is only switched on once its owner proves it with a TXT record.
**[mailserver/README.md](mailserver/README.md)** covers DNS records, certificates, ports, settings and backups.

## ⚙️ Configuration

Set these as environment variables, for example in a `.env` file loaded by your process manager. `.env` files are gitignored.

```sh
PORT=8787 PUBLIC_URL=https://mail.example.com MBOUX_SECRET=change-me npm start
```

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8787` | HTTP port |
| `HOST` | `0.0.0.0` | Address to listen on |
| `PUBLIC_URL` | `http://localhost:$PORT` | The address people open Mboux at. OAuth redirect URIs are built from it. Use `http://localhost:5173` with the Vite dev server |
| `DATA_DIR` | `server/data` | SQLite database, uploads and `secret.key` |
| `MBOUX_SECRET` | *(generated)* | Key for encrypting saved passwords and refresh tokens. If it isn't set, Mboux creates `DATA_DIR/secret.key` on first run. **If you lose it, every account must be connected again** |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | | Turns on Google sign-in |
| `MS_CLIENT_ID` / `MS_CLIENT_SECRET` | | Turns on Microsoft sign-in |
| `MS_TENANT` | `common` | Microsoft tenant: `common`, `consumers`, `organizations` or a tenant ID |
| `SYNC_INBOX` | `500` | Newest INBOX messages fetched on the first sync. **Load Older Messages** fetches more |
| `SYNC_OTHER` | `200` | The same, for every other folder |
| `SYNC_PREFETCH` | `100` | Newest INBOX messages downloaded in full on the first sync, so previews show real text |
| `SYNC_POLL_SECONDS` | `240` | How often folders other than INBOX are checked |
| `MBOUX_FULLTEXT` | `yes` | `no` turns off the search index and searches by reading through the cache. Only for trouble-shooting |
| `IMAP_DEBUG` | | Set to `1` to log IMAP traffic to the console. Login secrets are masked, but message contents are logged, so use it only while debugging |
| `TRUSTED_PROXIES` | | Addresses of proxies in front of Mboux (comma-separated). From those, the client's address is taken from `X-Forwarded-For`, so rate limits see each person. `compose.yaml` sets it to Caddy's |
| `MAIL_DOMAIN` | | Turns on hosting mail at this domain, with the mail server in `compose.yaml`. Its other settings are in [mailserver/README.md](mailserver/README.md#settings) |

## 🏗️ How it works

```text
Browser (React + Vite)
   │  REST + Server-Sent Events  (/api/actions, /api/events)
Node.js server (TypeScript)
   ├─ auth/       sign-in, sessions, Google and Microsoft OAuth
   ├─ accounts/   provider presets, server auto-discovery, connection checks
   ├─ sync/       one worker per account: IMAP IDLE, polling, MIME parsing
   ├─ mail/       turns UI actions into IMAP commands, keeps the cache
   ├─ send/       outbox → SMTP (nodemailer) → copy to Sent
   ├─ mailserver/ hosting mail: the directory Postfix and Dovecot read, Sieve filters, DKIM keys, admin command
   ├─ vault.ts    AES-256-GCM encryption for saved secrets
   └─ db.ts       SQLite cache (built-in node:sqlite), with a full-text search index (FTS5)
        │
   Your mail servers: Gmail, Outlook, iCloud, Yahoo, any IMAP/SMTP host,
   or Mboux's own: Postfix + Dovecot + Rspamd + ClamAV (mailserver/)
```

The browser never talks to a mail server directly. It sends small actions such as "mark read" or "move to Archive" to the Mboux server, which applies them over IMAP and streams every change back over SSE, so all your open tabs stay in sync.

**Search** works at two levels:
- **As you type,** the search bar asks the Mboux server's full-text index of everything it has downloaded: subjects, people, whole message bodies and attachment names. It matches the start of words and ignores case and accents.
- **Search on Server** asks the mail servers themselves, for older mail Mboux hasn't downloaded. Mboux's own mail server answers from Dovecot's search index, which also covers the text inside PDFs and office documents.

## 🔒 Security

- Account passwords and OAuth refresh tokens are encrypted at rest with AES-256-GCM. They are never sent to the browser and never written to logs. Access tokens are kept in memory only.
- Session tokens are stored as hashes.
- **Two-factor sign-in** (Settings → Security): a code from an authenticator app, with 10 single-use recovery codes. It is asked for whenever someone signs in, with a password or with Google or Microsoft. For a mailbox on Mboux's own mail server it also stops the mailbox password working in other mail apps, which then use app passwords.
- HTML mail is shown in a sandboxed frame with a strict Content Security Policy. Remote images load only if you turn that on in settings.
- Run Mboux behind HTTPS (for example a reverse proxy such as Caddy or nginx) whenever it's reachable from anywhere other than your own machine. Back up `DATA_DIR`, and keep it private.

Found a security problem? Please report it privately; see [CONTRIBUTING.md](CONTRIBUTING.md#-reporting-security-issues).

## 🧪 Tests

```sh
npm run test:unit      # discovery parsing, presets, folder mapping, flag colours, encryption
npm run test:server    # end-to-end against GreenMail (starts it with Docker on ports 3143/3025)
npm run test:mailserver  # end-to-end against the whole Postfix/Dovecot/Rspamd/ClamAV stack in Docker
```

GitHub Actions runs all of them on every pull request.

The end-to-end test:

- connects an account and receives mail live;
- changes flags, folders and moves;
- sends a reply with an attachment and checks threading, the Sent copy and `\Answered`;
- saves drafts, including sending a draft written in another app together with its attachments;
- restarts the server and checks that the cache and the session survive.

## 📦 Releases and upgrades

Each release is a git tag (`v2.0.0`). Its images, for amd64 and arm64, are on GitHub Packages:
`ghcr.io/phravins/mboux`, and `mboux-postfix`, `mboux-dovecot`, `mboux-rspamd`, `mboux-clamav`, `mboux-caddy` and
`mboux-unbound` for the mail server. [CHANGELOG.md](CHANGELOG.md) says what changed in each release.
[UPGRADING.md](UPGRADING.md) covers how to upgrade, what happens by itself, and how to go back.
- **Upgrades.** Databases are upgraded when Mboux starts. A copy of each is saved first, and a database from a newer
  version is never touched.
- **Backups.** `docker compose run --rm backup create` makes a backup while everything runs.
  `… restore <file>` puts one back; see [mailserver/README.md](mailserver/README.md#backups).

## 🗺️ Roadmap

- [x] Real IMAP/SMTP mail for Google, Microsoft, iCloud, Yahoo and any other provider
- [x] Several accounts with a unified inbox
- [x] Two-way sync of read state, flags, moves, folders and drafts
- [x] Outbox with retries, attachments and threading headers
- [x] **Stable self-hosted release** with versioned builds and upgrade notes
- [x] Docker image and `docker compose` setup, with a mail server of its own (Postfix, Dovecot, Rspamd, ClamAV)
- [x] Server-side rules and vacation responder (Sieve), for mailboxes on Mboux's own server
- [x] Full-text search on the server for large mailboxes

## 🤝 Contributing

Contributions are welcome: bug reports, ideas, docs and code. Read **[CONTRIBUTING.md](CONTRIBUTING.md)** to get set up.

## 📄 License

Mboux is released under the [MIT License](LICENSE).
