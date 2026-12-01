# Changelog

What changed in each release of Mboux. Versions follow [semantic versioning](https://semver.org): a new **major**
version may need you to do something when you upgrade (always written below, and in [UPGRADING.md](UPGRADING.md));
**minor** versions add features, **patch** versions fix things. Database upgrades are automatic in every case.

## Unreleased

## 2.0.0 - 2026-12-01

The first release with Mboux's own mail server, ready to self-host.

### Added
- **Real mail.** Mboux is a working IMAP/SMTP client for Google, Microsoft, iCloud, Yahoo and any other provider,
  with several accounts, a unified Inbox, two-way sync of read state, flags, moves and folders, drafts, an outbox
  with retries, and attachments.
- **Your own mail server** (`compose.yaml`): Postfix, Dovecot, Rspamd and ClamAV. People get addresses at your
  domain. Aliases, Hide My Address relays, custom domains, blocked senders, rules, forwarding and the auto-reply run
  on the server itself, for every mail app. Spam lands in Junk and viruses are refused.
- **Automatic HTTPS and mail certificates** from Let's Encrypt (Caddy), and the server's own DNS resolver (Unbound)
  for spam blocklists.
- **Security:** two-factor sign-in with an authenticator app and recovery codes. App passwords for phones and mail
  apps. Custom domains proved by a TXT record.
- **Fast search:** a full-text index of downloaded mail in Mboux, and of every mailbox on Dovecot, including the
  text inside PDF and office attachments.
- **Releases and upgrades:** versioned images on GitHub Packages (`ghcr.io/phravins/mboux*`) for amd64 and arm64.
  Databases are upgraded automatically, with a copy saved first. Backups with
  `docker compose run --rm backup create`, and restores with `… restore`.
- The version is in `GET /api/health` and `npm run mail -- version`.
