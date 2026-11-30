/* Settings for the mail server Mboux runs itself: Postfix (SMTP), Dovecot (IMAP, LMTP, Sieve), Rspamd (spam,
   DKIM) and ClamAV (viruses). Hosting is off unless MAIL_DOMAIN is set; Mboux then works only with the mailboxes
   people connect from elsewhere, as before. */
import path from 'node:path';
import type { ServerSettings } from '../accounts/providers';

export interface HostingConfig {
  /* The domain people get addresses at: name@domain. */
  domain: string;
  /* Hide My Address: random relay addresses that deliver to the person's own mailbox. */
  relayDomain: string;
  /* The server's public name: its MX record, and the IMAP and SMTP host people use in other apps. */
  hostname: string;
  /* Host names a custom domain's MX records may point at for it to count as set up. */
  mxHosts: string[];
  /* The directory: domains, mailboxes and aliases, in a SQLite file Postfix and Dovecot read. */
  directoryFile: string;
  /* DKIM private keys, one per domain, which Rspamd signs outgoing mail with. */
  dkimDir: string;
  dkimSelector: string;
  /* How Mboux itself reaches Dovecot and Postfix, on the private network between the containers. */
  imap: ServerSettings;
  smtp: ServerSettings;
  sieve: { host: string; port: number };
  /* What people type into other mail apps. */
  publicImap: Omit<ServerSettings, 'user'>;
  publicSmtp: Omit<ServerSettings, 'user'>;
  /* Default storage for a new mailbox, in bytes (0 means no limit). */
  quotaBytes: number;
  /* 'open': anyone can create an address on the sign-in page's API; 'closed': only the admin command can. */
  signup: 'open' | 'closed';
  /* Rspamd's controller, for spam statistics. */
  rspamdUrl: string;
}

function hostPort(v: string | undefined, host: string, port: number) {
  const [h, p] = String(v || '').split(':');
  return { host: (h || host).toLowerCase(), port: Number(p) || port };
}

const list = (v: string | undefined) =>
  String(v || '')
    .split(/[\s,]+/)
    .map((s) => s.trim().toLowerCase().replace(/\.$/, ''))
    .filter(Boolean);

let cached: HostingConfig | null | undefined;

export function hosting(): HostingConfig | null {
  if (cached !== undefined) return cached;
  const domain = String(process.env.MAIL_DOMAIN || '').trim().toLowerCase();
  if (!domain) return (cached = null);
  if (!/^(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/.test(domain)) throw new Error(`MAIL_DOMAIN "${domain}" is not a valid domain name.`);
  const hostname = String(process.env.MAIL_HOSTNAME || `mail.${domain}`).toLowerCase();
  const dataDir = process.env.MAIL_DATA_DIR || '/var/lib/mboux';
  const imap = hostPort(process.env.MAIL_IMAP, 'dovecot', 143);
  const smtp = hostPort(process.env.MAIL_SUBMISSION, 'postfix', 10587);
  return (cached = {
    domain,
    relayDomain: String(process.env.MAIL_RELAY_DOMAIN || `privaterelay.${domain}`).toLowerCase(),
    hostname,
    // The names the app shows on its custom-domain page are accepted too, so either set of DNS records works.
    mxHosts: [...new Set([hostname, ...list(process.env.MAIL_MX_HOSTS), `mx01.mail.${domain}`, `mx02.mail.${domain}`])],
    directoryFile: process.env.MAIL_DIRECTORY || path.join(dataDir, 'directory', 'directory.db'),
    dkimDir: process.env.MAIL_DKIM_DIR || path.join(dataDir, 'dkim'),
    dkimSelector: process.env.MAIL_DKIM_SELECTOR || 'sig1',
    // Inside the private network the containers talk in plain text; only Mboux's own address may log in this way.
    imap: { ...imap, security: 'none', user: '' },
    smtp: { ...smtp, security: 'none', user: '' },
    sieve: hostPort(process.env.MAIL_SIEVE, 'dovecot', 4190),
    publicImap: { host: hostname, port: 993, security: 'tls' },
    publicSmtp: { host: hostname, port: 465, security: 'tls' },
    quotaBytes: Math.max(0, Number(process.env.MAIL_QUOTA_MB ?? 5120)) * 1024 * 1024,
    signup: process.env.MAIL_SIGNUP === 'open' ? 'open' : 'closed',
    rspamdUrl: (process.env.RSPAMD_URL || 'http://rspamd:11334').replace(/\/$/, ''),
  });
}

/* For tests: read the environment again. */
export function resetHostingConfig() {
  cached = undefined;
}
