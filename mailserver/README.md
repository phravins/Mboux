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
| Sign in with `name@MAIL_DOMAIN` ("Other Mail") | Found automatically. Mboux connects straight to Dovecot and Postfix on the private network. Other apps use `MAIL_HOSTNAME`, IMAP 993 and SMTP 465 (both TLS). |
| **Aliases** | Extra addresses at `MAIL_DOMAIN` that deliver to the mailbox and can be sent from. One switched off refuses mail. An alias someone else has is taken back out of the profile, with a notice. |
| **Hide My Address** | Addresses at `MAIL_RELAY_DOMAIN` that deliver to the mailbox. Paused ones refuse mail. Like in the app, they need a plan other than Free. |
| **Custom Email Domain** | Receives mail once its MX record points at `MAIL_HOSTNAME` (checked when the person presses *Check Records*). It gets its own DKIM key, and its addresses deliver to the mailbox. If DNS isn't right yet, the profile goes back to *Waiting for DNS records* with a notice saying what's wrong. |
| **Blocked senders, Rules, Forwarding, Auto-reply** | One Sieve script per mailbox (`server/src/mailserver/sieve.ts`), uploaded over ManageSieve whenever they change. It runs at delivery, so it works even when nobody has Mboux open. The auto-reply answers each sender at most once every 4 days, and never mailing lists or automatic mail (RFC 5230). |
| **Move to Junk / Not Junk** | Teaches Rspamd's Bayes filter that a message is spam or not (Dovecot IMAPSieve, `dovecot/sieve/report-*.sieve`). Works the same from phones and other mail apps. |
| **Storage** | A per-mailbox limit (`MAIL_QUOTA_MB`), enforced by Dovecot, and checked by Postfix before it accepts mail for a full mailbox. |
| Spam | Scored by Rspamd: 15 or more is refused, 6 or more goes to **Junk**, 4 or more is greylisted. |
| Viruses | Refused. If ClamAV can't be reached, senders are asked to try again later: nothing gets in unscanned. |

## Running it

You need a server (or VPS) with a public IPv4 address where **outgoing port 25 is open** (many cloud providers
block it by default; ask them to open it), Docker with Compose, about **3 GB of RAM** (ClamAV alone uses around
1.5 GB), and a domain whose DNS you control.

```sh
git clone https://github.com/phravins/Mboux.git && cd Mboux
cp .env.example .env              # set MAIL_DOMAIN, MAIL_HOSTNAME, PUBLIC_URL and MBOUX_SECRET
docker compose up -d --build
docker compose exec mboux npm run mail -- add you@example.com --name "Your Name"
```

The last command prints a password. Open Mboux, choose **Other Mail**, and sign in with that address and password.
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

A custom domain someone adds needs an **MX** record pointing at `MAIL_HOSTNAME`, plus the SPF and DKIM records for
that domain (`GET /api/mailserver` lists them, with the domain's own DKIM key). The app's page shows MX hosts
`mx01.mail.MAIL_DOMAIN` and `mx02.mail.MAIL_DOMAIN`. Create those as names for your server too, or tell people to use
`MAIL_HOSTNAME`: both count.

### TLS certificate

Postfix and Dovecot share the certificate in the `tls` volume: `fullchain.pem` and `privkey.pem`. Until you put a real
one there, a self-signed certificate is made so everything can start. Other servers still deliver to it, but mail
apps will warn. With Let's Encrypt, for example:

```sh
certbot certonly --standalone -d mail.example.com
docker run --rm -v mboux_tls:/tls -v /etc/letsencrypt:/le:ro alpine sh -c \
  'cp -L /le/live/mail.example.com/fullchain.pem /le/live/mail.example.com/privkey.pem /tls/'
docker compose restart postfix dovecot
```

Repeat the copy after each renewal (a certbot `--deploy-hook` can do it).

### Ports

| Port | Open to | Used for |
|---|---|---|
| 25 | everyone | mail from other servers |
| 465, 587 | everyone | sending from mail apps (TLS, sign-in required) |
| 993 | everyone | IMAP (TLS) |
| 8787 | your HTTPS reverse proxy | the Mboux web app |

Everything else (IMAP 143, ManageSieve 4190, Postfix's 10587 and 10025, Dovecot's SASL and LMTP, Rspamd, ClamAV and
Redis) stays on the private Docker network and is never published. Plain-text sign-in is allowed only on those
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

`add`, `passwd`, `list`, `quota`, `disable`/`enable`, `remove`, `postmaster`, `domains`, `domain-remove` and `dns`.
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
| `MAIL_SIGNUP` | `closed` | `open` lets anyone create an address with `POST /api/signup`; `closed` leaves it to the admin command |
| `MAIL_POSTMASTER` | | Mailbox for `postmaster@`, `abuse@`, … |
| `MAIL_DKIM_SELECTOR` | `sig1` | DKIM selector |
| `MAIL_MX_HOSTS` | | More host names a custom domain's MX may point at |
| `MAIL_DNS_CHECKS` | `yes` | `no` turns off checks that need DNS (custom domains are then switched on without looking). Only for test machines without DNS |
| `RSPAMD_PASSWORD` | random | Password for Rspamd's web interface (the stock `q1` is always replaced) |
| `RSPAMD_DNS` | | The resolver Rspamd uses. Run your own (for example unbound): most blocklists refuse queries from public resolvers |
| `POSTFIX_RELAYHOST` | | Send outgoing mail through a smarthost, if your provider blocks port 25 |
| `CLAMAV_TEST_SIGNATURES` | | `1` uses only the EICAR test signature, for test machines that can't download signatures. **Never in production.** |

## API

Everything the app already uses works the same for hosted mailboxes. These were added for hosting:

| Route | Does |
|---|---|
| `GET /api/health` | Now also has `mail: { domain, relayDomain, hostname, signup }` when hosting is on |
| `POST /api/signup` `{ email, password, name }` | Creates `email@MAIL_DOMAIN` (when `MAIL_SIGNUP=open`) and signs in, like `/api/connect` |
| `GET /api/mailserver` | Storage used and allowed, the extra addresses, and the custom domain with its DNS records |
| `POST /api/mailserver/password` `{ current, password }` | Changes the mailbox password |
| `POST /api/mailserver/domain/check` | Checks the custom domain's DNS again now |

## Backups

Mail is in the `vmail` volume, and the directory and DKIM keys are in `directory` and `dkim`. Mboux's own data,
including `secret.key` if `MBOUX_SECRET` isn't set, is in `mboux-data`. Back up all four. `tls` and the others can be
recreated.

## Testing

```sh
npm run test:unit         # includes the password hashing, Sieve, directory and hosting logic
npm run test:mailserver   # builds and starts the whole stack in Docker (project "mboux-test", ports 2525, 2465,
                          # 2587, 2993, 8797), and checks real SMTP and IMAP end to end. It needs no internet.
```

The end-to-end test signs in and sends through Mboux. It checks DKIM and ARC signatures, spam refused and filed in
Junk, a virus refused, no open relay, aliases, relays and a custom domain, every kind of filter, the auto-reply,
sender checks, Junk teaching Rspamd, storage, password changes, and that mail is deferred while ClamAV is down.

## Known limits

- The app has the names `mboux.example` and `privaterelay.mboux.example` built in (`src/mail/Profile.tsx`), so
  aliases and Hide My Address addresses made in it end in those. On a server with another `MAIL_DOMAIN` they are
  refused with a notice until the app takes the names from `/api/health` (which already reports them). That is a
  small change in the app, not on the server. Everything else works with any domain.

- Plans aren't billed, so the plan in the profile is what the app says. It decides whether Hide My Address works,
  not the storage limit, which the admin sets.
- A custom domain is checked only by its MX record. On a server where strangers can sign up, someone could
  claim a domain whose owner hasn't added it yet. The admin can free it with `domain-remove`.
- Folders the app empties after 7 or 30 days (Bin, Junk) are still emptied by the app, not by the server.
