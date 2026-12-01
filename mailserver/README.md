# Mboux's own mail server

Besides connecting the mailboxes people already have (Gmail, iCloud, any IMAP/SMTP host), Mboux can **be** the mail
provider: people get `name@your-domain` addresses, and the extra addresses, custom domains, filters and auto-reply
that the app offers become real. It is built from the standard open-source mail stack:

| Service | Does |
|---|---|
| **Postfix** | SMTP. Receives mail for the hosted domains (port 25) and sends mail for people who sign in (465, 587). |
| **Dovecot** | Stores the mailboxes and serves them over IMAP (993). Checks passwords for IMAP and for Postfix. Runs each person's Sieve filters at delivery, and enforces storage limits. |
| **Rspamd** | Postfix's milter. Scores spam, signs outgoing mail with DKIM and ARC, learns from what people move in and out of Junk. |
| **ClamAV** | Scans every message for viruses, asked by Rspamd. |
| **Redis** | Rspamd's statistics. |
| **Caddy** | HTTPS for the web app, and the TLS certificate for Postfix and Dovecot, from Let's Encrypt, renewed by itself. |
| **Unbound** | The server's own DNS resolver, for Rspamd's blocklist, SPF, DKIM and DMARC checks and for Postfix. |

```text
            port 25                 465 / 587                    993
               │                        │                          │
      ┌────────▼────────────────────────▼────────┐   SASL    ┌─────▼──────────────────┐
      │                 Postfix                  │◄─────────►│        Dovecot         │
      │  incoming mail · sending for sign-ins    │   LMTP    │ IMAP · Sieve · quotas  │
      │  sender checks · no open relay           │──────────►│ mailboxes in "vmail"   │
      └──────┬─────────────────────▲─────────────┘           └───▲─────────┬──────────┘
             │ milter              │ :10025 (auto-replies,       │ :143    │ moves to/from Junk
      ┌──────▼──────┐              │  forwards from Sieve)       │ :4190   │ (IMAPSieve)
      │   Rspamd    │──► ClamAV    │                             │         ▼
      │ spam · DKIM │──► Redis     │                       ┌─────┴─────────────┐
      └─────────────┘   ◄──────────┼───────────────────────┤ Rspamd controller │
                                   │                       └───────────────────┘
      ┌────────────────────────────┴───────────────────────────┐
      │ Mboux (Node.js): the web app, and the mail directory   │
      │ (domains, mailboxes, aliases) Postfix and Dovecot read │
      └────────────────────────────────────────────────────────┘
```

The mail servers don't depend on Mboux to work: mail keeps arriving and phones keep syncing while it restarts.
Mboux writes the **directory** (`server/src/mailserver/directory.ts`), a small SQLite file that Postfix
(`postfix/sqlite/*.cf`) and Dovecot (`dovecot/dovecot-sql.conf.ext`) read for every lookup, so changes apply at once.

## What the app's features become

| In the app | On the server |
|---|---|
| **Mboux Mail** on the sign-in page (or "Other Mail") | Sign in with `name@MAIL_DOMAIN`, or create an address there when `MAIL_SIGNUP=open`. Found automatically. Mboux connects straight to Dovecot and Postfix on the private network. Other apps use `MAIL_HOSTNAME`, IMAP 993 and SMTP 465 (both TLS). |
| **Aliases** | Extra addresses at `MAIL_DOMAIN` that deliver to the mailbox and can be sent from. One switched off refuses mail. An alias someone else has is taken back out of the profile, with a notice. |
| **Hide My Address** | Addresses at `MAIL_RELAY_DOMAIN` that deliver to the mailbox. Paused ones refuse mail. Like in the app, they need a plan other than Free. |
| **Custom Email Domain** | Receives mail once its MX record points at `MAIL_HOSTNAME` **and** a TXT record at `_mboux.<domain>` holds the person's own `mboux-verification=…` value, which proves the domain is theirs (checked when they press *Check Records*). Until then it is only *claimed*: several people may claim the same domain, and whoever proves it first gets it. It gets its own DKIM key, and its addresses deliver to the mailbox. If DNS isn't right yet, the profile goes back to *Waiting for DNS records* with a notice saying what's wrong. |
| **App passwords** (account page, Mboux Mail accounts) | A separate password for each mail app or device (16 letters, shown once), checked by Dovecot for IMAP and for Postfix's SMTP sign-in. Each can be revoked on its own; changing the mailbox password revokes them all. Mboux itself signs in with an app password of its own, made afresh at each sign-in, so it never keeps the mailbox password. |
| **Two-factor sign-in** (Security) | A code from an authenticator app (TOTP, RFC 6238), asked for when signing in to Mboux, plus 10 single-use recovery codes. While it's on, the mailbox password no longer works in other mail apps: they need an app password, so a stolen password alone gets nobody in. |
| **Blocked senders, Rules, Forwarding, Auto-reply** | One Sieve script per mailbox (`server/src/mailserver/sieve.ts`), uploaded over ManageSieve whenever they change. It runs at delivery, so it works even when nobody has Mboux open. The auto-reply answers each sender at most once every 4 days, and never mailing lists or automatic mail (RFC 5230). |
| **Move to Junk / Not Junk** | Teaches Rspamd's Bayes filter that a message is spam or not (Dovecot IMAPSieve, `dovecot/sieve/report-*.sieve`). Works the same from phones and other mail apps. |
| **Search on Server** | Answered from each mailbox's search index (Dovecot's [Xapian](https://github.com/grosjo/fts-xapian) plugin) instead of reading every message, for Mboux and for every other mail app. New mail is indexed as it arrives. Words are found from any 2 letters of them on, ignoring accents. The index also covers the **text inside attachments**: PDFs, Word, Excel and PowerPoint files (old and new formats), OpenDocument and RTF (`dovecot/fts-decode.sh`). Junk and Bin are indexed only if someone searches there. |
| **Storage** | A per-mailbox limit (`MAIL_QUOTA_MB`), enforced by Dovecot, and checked by Postfix before it accepts mail for a full mailbox. |
| Spam | Scored by Rspamd: 15 or more is refused, 6 or more goes to **Junk**, 4 or more is greylisted. |
| Viruses | Refused. If ClamAV can't be reached, senders are asked to try again later: nothing gets in unscanned. |

## Running it

You need a server (or VPS) with a public IPv4 address where **outgoing port 25 is open** (many cloud providers
block it by default; ask them to open it), ports 80 and 443 free for Caddy, Docker with Compose, about **3 GB of
RAM** (ClamAV alone uses around 1.5 GB), and a domain whose DNS you control. Point `MAIL_HOSTNAME` (and the host in
`PUBLIC_URL`, if it's a different one) at the server before the first start, so Caddy can get the certificates.

```sh
git clone https://github.com/phravins/Mboux.git && cd Mboux
git checkout v2.0.0               # the release to run (git tag --list 'v*' shows them all)
cp .env.example .env              # set MAIL_DOMAIN, MAIL_HOSTNAME, PUBLIC_URL (https://…) and MBOUX_SECRET
docker compose pull               # the release's images, from GitHub Packages
docker compose up -d
docker compose exec mboux npm run mail -- add you@example.com --name "Your Name"
```

To build the images on the server instead of pulling them, use `docker compose up -d --build`. That also works
for an unreleased checkout. To move to a newer release later, see [UPGRADING.md](../UPGRADING.md).

The last command prints a password. Open `PUBLIC_URL`, choose **Mboux Mail**, and sign in with that address and password.
Your account page then shows the real storage used, your extra addresses, and a custom domain's DNS records, and you
can change the password there.
The first start downloads ClamAV's virus signatures (a few hundred MB). Until that's done, incoming mail is
politely deferred, and other servers retry it later.

### DNS

Print the records with:

```sh
docker compose exec mboux npm run mail -- dns
```

For `MAIL_DOMAIN` (and `MAIL_RELAY_DOMAIN`, if people use Hide My Address) that is:

| Type | Name | Value |
|---|---|---|
| A (and AAAA) | `MAIL_HOSTNAME` | your server's address |
| PTR (reverse DNS, set at your hosting provider) | your server's address | `MAIL_HOSTNAME` |
| MX | `MAIL_DOMAIN` | `10 MAIL_HOSTNAME.` |
| TXT | `MAIL_DOMAIN` | `v=spf1 mx -all` |
| TXT | `sig1._domainkey.MAIL_DOMAIN` | the DKIM key the command prints |
| TXT | `_dmarc.MAIL_DOMAIN` | `v=DMARC1; p=quarantine; rua=mailto:dmarc@MAIL_DOMAIN` |
| SRV | `_imaps._tcp` and `_submissions._tcp` | so mail apps find the servers by themselves |

Without SPF, DKIM, DMARC and matching reverse DNS, Gmail and Outlook will put your mail in spam or refuse it.

A custom domain someone adds needs an **MX** record pointing at `MAIL_HOSTNAME`, a **TXT** record at `_mboux.<domain>`
with their verification value, plus the SPF and DKIM records for that domain (`GET /api/mailserver` lists them all,
with the domain's own DKIM key). The app's page shows MX hosts
`mx01.mail.MAIL_DOMAIN` and `mx02.mail.MAIL_DOMAIN`. Create those as names for your server too, or tell people to use
`MAIL_HOSTNAME`: both count.

### TLS certificates

Nothing to do by hand. The `caddy` service gets certificates from Let's Encrypt and renews them by itself:

- one for the host in `PUBLIC_URL`, which it serves the web app on over HTTPS (port 80 sends people there);
- one for `MAIL_HOSTNAME`, which Postfix (465, 587, 25) and Dovecot (993) use. They check for a new one every
  `TLS_CHECK_SECONDS` (10 minutes) and reload without dropping anyone.

Until the first certificate arrives (usually within a minute of starting, once DNS points at the server), Postfix and
Dovecot use a self-signed one, so mail apps warn briefly. If Caddy can't get one, `docker compose logs caddy` says
why: most often the host name doesn't point at this server yet, or ports 80 and 443 aren't reachable.

**Your own certificate instead:** put `fullchain.pem` and `privkey.pem` in the `tls` volume and restart Postfix and
Dovecot. A certificate you put there is never replaced. To go back to Caddy's, delete both files and restart them.
If ports 80 and 443 are taken by a web server of your own, set `HTTP_PORT`/`HTTPS_PORT` to others (Let's Encrypt
then can't reach Caddy, so use your own certificate), or remove the `caddy` service.

### Ports

| Port | Open to | Used for |
|---|---|---|
| 25 | everyone | mail from other servers |
| 465, 587 | everyone | sending from mail apps (TLS, sign-in required) |
| 993 | everyone | IMAP (TLS) |
| 80, 443 | everyone | the web app over HTTPS (Caddy); 80 also answers Let's Encrypt's checks |
| 8787 | this machine only | the web app in plain HTTP, for an SSH tunnel or a proxy of your own (`MBOUX_HTTP_BIND`) |

Everything else (IMAP 143, ManageSieve 4190, Postfix's 10587 and 10025, Dovecot's SASL and LMTP, Rspamd, ClamAV,
Redis and Unbound) stays on the private Docker network and is never published. Unbound answers only that network, so
it is not an open resolver. Plain-text sign-in is allowed only on those
private ports, and Postfix's 10587 and 10025 only accept the Mboux and Dovecot containers by address.

> [!IMPORTANT]
> Postfix and Rspamd judge mail partly by the address it comes from. Make sure Docker shows them the real address
> of whoever connects. With Docker's normal IPv4 port forwarding it does. If connections from outside appear to come
> from the Docker network's gateway (172.31.25.1), for example over IPv6 without `ip6tables`, run Postfix with
> `network_mode: host` or put a proxy that keeps the address in front of it.

### The admin command

```sh
docker compose exec mboux npm run mail -- help
```

`add`, `passwd`, `list`, `quota`, `disable`/`enable`, `remove`, `postmaster`, `domains`, `domain-remove`, `dns`,
`app-passwords` (names and dates, never the passwords), `revoke-app-passwords` (for a lost or stolen device),
`reset-2fa` (for someone who lost both their phone and their recovery codes) and `version`.
Passwords are stored as `SHA512-CRYPT` hashes, never in plain text. `MAIL_POSTMASTER` names the mailbox that
receives `postmaster@`, `abuse@` and the other role addresses. Create that mailbox first.

## Settings

Set in `.env` (see `.env.example`). The ones that matter most:

| Variable | Default | Purpose |
|---|---|---|
| `MAIL_DOMAIN` | | The domain people get addresses at. Hosting is off when this is empty. |
| `MAIL_HOSTNAME` | `mail.MAIL_DOMAIN` | The server's public name: MX, IMAP and SMTP host, certificate name |
| `MAIL_RELAY_DOMAIN` | `privaterelay.MAIL_DOMAIN` | Hide My Address domain |
| `MAIL_QUOTA_MB` | `5120` | Storage for new mailboxes (0 means no limit) |
| `MAIL_SIGNUP` | `closed` | `open` lets anyone create an address on the sign-in page (*Create a Mboux address*); `closed` leaves it to the admin command |
| `MAIL_POSTMASTER` | | Mailbox for `postmaster@`, `abuse@`, … |
| `MAIL_DKIM_SELECTOR` | `sig1` | DKIM selector |
| `MAIL_MX_HOSTS` | | More host names a custom domain's MX may point at |
| `MAIL_DNS_CHECKS` | `yes` | `no` turns off checks that need DNS (custom domains are then switched on without looking). Only for test machines without DNS |
| `RSPAMD_PASSWORD` | random | Password for Rspamd's web interface (the stock `q1` is always replaced) |
| `ACME_EMAIL` | | Your address for Let's Encrypt (optional) |
| `TLS_CHECK_SECONDS` | `600` | How often Postfix and Dovecot look for a renewed certificate |
| `HTTP_PORT` / `HTTPS_PORT` | `80` / `443` | Where Caddy listens |
| `MBOUX_HTTP_BIND` | `127.0.0.1` | The address the app's plain-HTTP port 8787 is published on. Leave it, unless a proxy elsewhere needs it |
| `RSPAMD_DNS` | the stack's Unbound | The resolver Rspamd uses. Most blocklists refuse queries that come through public resolvers, so the stack runs its own. `system` uses the container's resolver |
| `POSTFIX_RELAYHOST` | | Send outgoing mail through a smarthost, if your provider blocks port 25 |
| `CLAMAV_TEST_SIGNATURES` | | `1` uses only the EICAR test signature, for test machines that can't download signatures. **Never in production.** |

## API

Everything the app already uses works the same for hosted mailboxes. These were added for hosting:

| Route | Does |
|---|---|
| `GET /api/health` | Now also has `mail: { domain, relayDomain, hostname, signup }` when hosting is on |
| `POST /api/signup` `{ email, password, name }` | Creates `email@MAIL_DOMAIN` (when `MAIL_SIGNUP=open`) and signs in, like `/api/connect` |
| `GET /api/mailserver` | Storage used and allowed, the extra addresses, and the custom domain with its DNS records |
| `GET /api/search?server=1&q=…&field=all\|from\|to\|subject` | Search on Server: for a mailbox here, answered from Dovecot's index. Needs at least 2 letters (`400` otherwise) |
| `POST /api/mailserver/password` `{ current, password }` | Changes the mailbox password, and revokes its app passwords (`revokedAppPasswords` says how many) |
| `POST /api/mailserver/domain/check` | Checks the custom domain's DNS (MX and the `_mboux` TXT record) again now |
| `POST /api/mailserver/app-passwords` `{ name, mailbox? }` | Makes an app password. The answer is the only time it is shown, with the IMAP and SMTP settings |
| `DELETE /api/mailserver/app-passwords/:id` | Revokes one |

Two-factor sign-in works for every account, hosted or not:

| Route | Does |
|---|---|
| `GET /api/security` | `{ twoFactor: { enabled, recoveryCodesLeft } }` |
| `POST /api/security/2fa/setup` | A new key for the authenticator app: `{ secret, uri }` (an `otpauth://` link) |
| `POST /api/security/2fa/enable` `{ code }` | Turns it on with a code from the app, and returns 10 recovery codes |
| `POST /api/security/2fa/disable` `{ code }` | Turns it off (a code from the app or a recovery code) |
| `POST /api/security/recovery-codes` `{ code }` | Replaces the recovery codes |

With it on, `POST /api/connect` and `POST /api/signin-code` answer `401 { needCode: true }` until the request also
has `code` (`otp` for a sign-in code). After 10 wrong codes in 15 minutes, no code is taken for that account until
the 15 minutes are up; a sign-in code from Google or Microsoft is dropped after 5 wrong ones.

### Search index

Each mailbox's index is kept next to its mail, in `Maildir/xapian-indexes` in the `vmail` volume, and is usually
a fraction of the mail's size. Mail that was already stored when you upgrade, or that you restore from a backup,
is indexed in the background whenever Dovecot starts. To rebuild one mailbox's index from scratch:

```sh
docker compose exec dovecot doveadm fts rescan -u you@example.com
docker compose exec dovecot doveadm index -u you@example.com -q '*'
```

## Backups

```sh
docker compose run --rm backup create             # while everything runs; writes ./backups/mboux-backup-….tar.gz
docker compose run --rm backup list
docker compose run --rm backup verify <file>      # complete and undamaged?
```

A backup is one file, readable only by its owner. It holds:
- Mboux's database and its `secret.key`, the mail directory, the DKIM keys and uploads waiting to be sent.
- Every mailbox's mail, folders and filters.
- What Rspamd has learned about spam.

The databases are copied as consistent snapshots, so nothing needs to stop. The search indexes are left out:
Dovecot rebuilds them. The certificates are left out too: Caddy gets them again. If you put a certificate of your
own in the `tls` volume, keep a copy of it. If you set `MBOUX_SECRET`, keep that value with your backups: the
saved account passwords can't be read without it.

`create --keep 7` deletes all but the seven newest. `BACKUP_PATH` in `.env` chooses the folder. To make one every
night, add a line like this to the server's crontab:

```cron
30 3 * * * cd /path/to/Mboux && docker compose run --rm -T backup create --keep 7
```

Copy them somewhere else too: a backup on the same disk doesn't survive that disk.

**Putting one back** replaces the current data with the backup's, so stop Mboux first (`restore` checks):

```sh
docker compose stop
docker compose run --rm backup restore mboux-backup-2.0.0-2026-12-01T03-30-00Z.tar.gz
docker compose up -d
```

It checks the whole backup before it changes anything, and asks you to confirm (`--yes` skips the question).
A backup from an older Mboux is upgraded when Mboux starts. One from a newer Mboux is refused.

## Testing

```sh
npm run test:unit         # includes the password hashing, Sieve, directory and hosting logic
npm run test:mailserver   # builds and starts the whole stack in Docker (project "mboux-test", ports 2525, 2465,
                          # 2587, 2993, 2080, 2443, 8797), and checks real SMTP and IMAP end to end. No internet needed.
```

The end-to-end test signs in and sends through Mboux. It checks DKIM and ARC signatures, spam refused and filed in
Junk, a virus refused, no open relay, aliases, relays and a custom domain (and that an unverified one can't be used),
every kind of filter, the auto-reply, sender checks, Junk teaching Rspamd, storage, password changes, app passwords
over IMAP and SMTP (and revoking them), two-factor sign-in (the mailbox password refused in mail apps while it's on,
codes used once, recovery codes), search (words inside a PDF and a Word attachment, from 2 letters on, by sender
or subject, and Mboux's own index of downloaded mail), and that mail is deferred while ClamAV is down. For TLS it runs Pebble, Let's Encrypt's test ACME server, in place of Let's Encrypt:
Caddy gets a certificate from it, Postfix and Dovecot switch to it, and the app is served over HTTPS. It also checks
that Unbound answers.

GitHub Actions (`.github/workflows/ci.yml`) runs the build, the unit tests and both end-to-end tests on every pull
request.

## Known limits

- Plans aren't billed, so the plan in the profile is what the app says. It decides whether Hide My Address works,
  not the storage limit, which the admin sets.
- Recovery from a lost authenticator app *and* lost recovery codes is by the admin (`reset-2fa`), after checking
  who is asking.
- Folders the app empties after 7 or 30 days (Bin, Junk) are still emptied by the app, not by the server.
