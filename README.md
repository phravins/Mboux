# Mboux Mail

Mboux is a web mail client for your existing mailboxes: Google, Microsoft, iCloud, Yahoo, or any IMAP/SMTP provider. You sign in with a mail account; there's no separate Mboux password. You can add several accounts, and their mail is shown in one unified inbox.

- **Incoming:** IMAP. INBOX gets live updates through IDLE, and the other folders are checked on a timer.
- **Outgoing:** SMTP through the account itself. Sends go through an outbox that survives a restart and retries after 1, 5 and 30 minutes.
- **Two-way sync:** being read, flags (with Apple Mail colours), moves, deletes, folders and drafts are all written back to the mail server.

## Quick start

Requirements: Node.js 22.5 or newer (the server uses the built-in `node:sqlite`).

```sh
npm install
npm run build          # type-check, build the web app and the server
npm start              # http://localhost:8787
```

While developing, run the server and Vite side by side. Vite forwards `/api` to the server:

```sh
npm run build:server && npm start     # terminal 1
npx vite                              # terminal 2 → http://localhost:5173
```

To try the interface with sample mail and no server, open `/#demo` or choose **Look around with sample mail instead** on the sign-in screen. Demo mail stays in your browser.

## Connecting accounts

| Provider | Sign-in | What you need |
|---|---|---|
| iCloud | App-specific password | Create one at account.apple.com → Sign-In and Security → App-Specific Passwords |
| Yahoo | App password | Yahoo account security → Generate app password |
| Other | Password | Mboux looks up the server settings automatically: autoconfig, then the Thunderbird ISPDB, then DNS SRV and MX records, then common host names. If that fails, choose **Edit manually** and enter the IMAP and SMTP settings yourself |
| Google | OAuth | An OAuth app of your own (see below) |
| Microsoft | OAuth | An app registration of your own (see below) |

Mboux checks the login with both the IMAP and the SMTP server before it saves an account.

If an "Other" address uses Google Workspace or Microsoft 365, Mboux spots this from its MX records and offers that provider's sign-in instead.

The Google and Microsoft buttons are switched off until their client ID and secret are set.

### Google

1. In Google Cloud Console, create a project.
2. On the OAuth consent screen, set the user type to **External** and add the scopes `openid`, `email`, `profile` and `https://mail.google.com/`.
3. Add every person who will sign in as a **test user**.
4. Under Credentials, create an **OAuth client ID** of type *Web application*. Set its redirect URI to `${PUBLIC_URL}/api/oauth/google/callback`, for example `http://localhost:5173/api/oauth/google/callback` in development.
5. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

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

## Configuration

Set these as environment variables, for example in a `.env` file loaded by your process manager. `.env` files are gitignored.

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
| `IMAP_DEBUG` | | Set to `1` to log IMAP traffic to the console. Login secrets are masked, but message contents are logged, so use it only while debugging |

## Security notes

- Account passwords and OAuth refresh tokens are encrypted at rest with AES-256-GCM. They are never sent to the browser and never written to logs. Access tokens are kept in memory only.
- Session tokens are stored as hashes.
- HTML mail is shown in a sandboxed frame with a strict Content Security Policy. Remote images load only if you turn that on in settings.
- Run Mboux behind HTTPS (for example a reverse proxy such as Caddy or nginx) whenever it's reachable from anywhere other than your own machine. Back up `DATA_DIR`, and keep it private.

## Tests

```sh
npm run test:unit      # discovery parsing, presets, folder mapping, flag colours, encryption
npm run test:server    # end-to-end against GreenMail (starts it with Docker on ports 3143/3025)
```

The end-to-end test connects an account, receives mail live, and changes flags, folders and moves. It also sends a reply with an attachment and checks threading, the Sent copy and \Answered. It saves drafts, including sending a draft written in another app together with its attachments. Finally, it restarts the server and checks that the cache and the session survive.
