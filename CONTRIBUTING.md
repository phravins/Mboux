<p align="center">
  <img src="docs/assets/logo.svg" width="80" height="80" alt="Mboux Mail logo">
</p>

<h1 align="center">Contributing to Mboux</h1>

Thanks for wanting to help with Mboux! Bug reports, ideas, documentation fixes and code are all welcome.

> [!NOTE]
> Mboux is **in active development**, working towards its first stable self-hosted release. Some parts are still changing quickly, so for anything bigger than a small fix, please [open an issue](https://github.com/phravins/Mboux/issues) first. That way we can agree on the approach before you spend time on it.

## 📋 Contents

- [Ways to help](#-ways-to-help)
- [Setting up](#%EF%B8%8F-setting-up)
- [Project layout](#-project-layout)
- [Making a change](#%EF%B8%8F-making-a-change)
- [Tests](#-tests)
- [Pull requests](#-pull-requests)
- [Reporting bugs](#-reporting-bugs)
- [Reporting security issues](#-reporting-security-issues)

## 💡 Ways to help

- **Try it with your provider.** Connect an iCloud, Yahoo, Fastmail, Zoho or self-hosted account and tell us what works and what doesn't. Different IMAP servers behave differently, and real-world reports are very valuable.
- **Report bugs** with clear steps to reproduce them.
- **Improve the docs:** the README, setup guides for providers, or comments that explain *why* code does something.
- **Pick up an issue.** Issues labelled `good first issue` are a good place to start.

## 🛠️ Setting up

You need:

- **Node.js 22.13 or newer** (for the built-in `node:sqlite`)
- **npm**
- **Docker**, to run the local test mail server and the end-to-end tests

```sh
git clone https://github.com/<your-username>/Mboux.git
cd Mboux
npm install
```

### Run in development mode

```sh
npm run build:server && npm start     # terminal 1: API server on :8787
npx vite                              # terminal 2: app on http://localhost:5173 (hot reload)
```

Vite forwards `/api` to the server. Changes in `src/` reload in the browser automatically. After changing anything in `server/`, stop terminal 1 and run `npm run build:server && npm start` again.

### Use a local test mail server

Please don't develop against your personal mailbox. Run GreenMail, a throwaway IMAP/SMTP server, instead:

```sh
docker run -d --name mboux-greenmail -p 3025:3025 -p 3143:3143 \
  -e GREENMAIL_OPTS="-Dgreenmail.setup.test.all -Dgreenmail.hostname=0.0.0.0 \
  -Dgreenmail.users=alice:pw@test.example,bob:pw@test.example -Dgreenmail.users.login=email" \
  greenmail/standalone:2.1.3
```

To sign in to Mboux with it:

1. Choose **Other Mail** and enter `alice@test.example` with password `pw`.
2. Choose **Edit server settings manually**.
3. Set IMAP to `127.0.0.1:3143` and SMTP to `127.0.0.1:3025`, both with security **None**.

`bob@test.example` is there so you can send mail back and forth. GreenMail keeps mail in memory only, so restarting the container gives you an empty mailbox.

### Work on the UI without a server

Open `http://localhost:5173/#demo`. Demo mode uses sample mail kept in the browser, which is handy for layout and styling work.

## 📁 Project layout

```text
Mboux/
├─ src/                    React web app (Vite)
│  ├─ App.tsx              Routing between landing page, sign-in, mail and demo
│  ├─ api.ts               Talks to the server: REST and Server-Sent Events
│  ├─ auth/                Sign-in screens and the saved session
│  ├─ landing/             Landing page
│  ├─ mail/                The mail app: list, reader, compose, sidebar, settings
│  │  ├─ types.ts          Shared types: Message, Folder, MailState, Action
│  │  ├─ reducer.ts        Every change to the mail state goes through here
│  │  └─ seed.ts           Sample mail for demo mode
│  └─ styles/              CSS
├─ server/
│  ├─ src/
│  │  ├─ index.ts          HTTP routes and server start-up
│  │  ├─ auth/             Google and Microsoft OAuth
│  │  ├─ accounts/         Provider presets, auto-discovery, connection checks
│  │  ├─ sync/             Per-account IMAP worker (IDLE, polling) and MIME parsing
│  │  ├─ mail/             Applies UI actions over IMAP and keeps the cache
│  │  ├─ send/             Builds MIME messages and runs the SMTP outbox
│  │  ├─ mailserver/       Hosting mail: the directory Postfix and Dovecot read, password hashes, Sieve
│  │  │                    filters, ManageSieve, DKIM keys, and the admin command (cli.ts)
│  │  ├─ db.ts             SQLite schema and queries
│  │  └─ vault.ts          Encryption for saved passwords and tokens
│  └─ test/
│     ├─ unit.mjs          Unit tests (node --test)
│     ├─ smoke.mjs         End-to-end test against GreenMail
│     └─ mailserver.mjs    End-to-end test of the hosted mail server (mailserver.env)
├─ mailserver/             Docker images and configs: Postfix, Dovecot, Rspamd, ClamAV (see its README)
├─ compose.yaml            The app and its mail server, together
└─ docs/                   Logo and README screenshots
```

**How data flows:** the UI dispatches small `Action`s (for example "mark read" or "move"). They're applied locally through `reducer.ts`, and sent in batches to `POST /api/actions`. The server turns them into IMAP commands and broadcasts the results over `/api/events` (SSE), so every open tab ends up in the same state. Changes that come from the mail server (new mail, flags set in another app) arrive as the same kinds of actions.

## ✏️ Making a change

1. **Create a branch** from `main`, for example `fix/yahoo-folder-names` or `feat/search-on-server`.
2. **Keep the change focused.** One fix or feature per pull request is much easier to review.
3. **Follow the existing style:**
   - TypeScript in strict mode. Avoid `any`, and use the types in `src/mail/types.ts`.
   - Match the formatting of the surrounding code (2-space indent, single quotes, semicolons).
   - Prefer small, clear functions. Add a comment when the *why* isn't obvious, especially for IMAP quirks of a particular provider.
   - New UI should work in both light and dark themes and from the keyboard.
4. **Type-check** both halves of the project:

   ```sh
   npx tsc --noEmit        # web app
   npx tsc -p server       # server
   ```

5. **Never commit secrets or personal data.** That includes `.env` files, `server/data/` (it holds the mail cache, sessions and `secret.key`), real email addresses, passwords, tokens and OAuth client secrets. Use `test.example` addresses in tests and examples.

### A few rules for server code

- **Secrets stay on the server.** Passwords, refresh tokens and access tokens must never be sent to the browser or written to logs.
- **The mail server is the source of truth.** If an IMAP command fails, broadcast a corrective action so the UI goes back to what the server really holds.
- **Be kind to providers.** Don't add tight polling loops. Use IDLE where possible and back off on errors.
- **Database changes are new upgrade steps.** To change a table in `mboux.db` or the mail directory, add the next
  step to `MIGRATIONS` in `server/src/db.ts` (or `DIRECTORY_MIGRATIONS` in `server/src/mailserver/directory.ts`).
  Never edit a released step: servers that already ran it won't run it again. Each step runs once, in a
  transaction (see `server/src/migrate.ts`).

## 🧪 Tests

Run these before you open a pull request:

```sh
npm run build          # type-checks and builds everything
npm run test:unit      # fast unit tests
npm run test:server    # end-to-end against GreenMail (needs Docker)
```

GitHub Actions runs these, and `npm run test:mailserver` (the hosted mail server end to end), on every pull request.

`test:server` starts its own GreenMail container (`mboux-smoke-greenmail`, ports 3143 and 3025) unless one is already listening, and removes it afterwards. Set `SMOKE_KEEP=1` to leave it running so you can inspect the mailbox after a failure.

When you fix a bug, please add a test that would have caught it. Parsing and mapping logic belongs in `unit.mjs`. Behaviour that involves a real IMAP/SMTP conversation belongs in `smoke.mjs`.

## 🔀 Pull requests

- Write a clear title, such as *"Fix: Yahoo Sent folder not detected"*.
- In the description, say **what** changed, **why**, and **how you tested it**. Mention which mail provider(s) you tried it with.
- For UI changes, include a screenshot or a short screen recording (light and dark if the change affects both).
- Make sure `npm run build` and the tests pass.
- Link the issue it fixes, for example `Fixes #42`.
- Add a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md) for anything people running Mboux would notice. It becomes the next release's notes.

Commit messages should be short and in the imperative mood: *"Add Load More to search results"*, not *"Added…"*. Explain the reason in the body if it isn't obvious.

## 🐞 Reporting bugs

[Open an issue](https://github.com/phravins/Mboux/issues/new) and include:

- what you did, what you expected, and what happened instead;
- your mail provider (Gmail, iCloud, Yahoo, Fastmail, self-hosted Dovecot…);
- your browser, operating system and Node.js version (`node -v`);
- any errors from the browser console or the server log.

> [!WARNING]
> Remove email addresses, message contents, passwords and tokens from anything you paste. If you turned on `IMAP_DEBUG=1`, the log contains message contents, so check it carefully before you share it.

## 🔐 Reporting security issues

**Please don't open a public issue for a security problem.** Report it privately through GitHub's [security advisories](https://github.com/phravins/Mboux/security/advisories/new) instead. Include the steps to reproduce it and the impact you see. We'll reply as soon as we can and credit you in the fix if you'd like.

## 📄 License

By contributing, you agree that your contributions are released under the project's [MIT License](LICENSE).
