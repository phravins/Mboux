/* The admin command for the mail server Mboux hosts. Run it where the Mboux server runs, with the same environment:
     docker compose exec mboux node server/dist/server/src/mailserver/cli.js help
   It changes the directory Postfix and Dovecot read, so changes apply straight away. */
import crypto from 'node:crypto';
import { hosting } from './config';
import { openDirectory, dnsRecords } from './hosted';
import { DirectoryError } from './directory';

const USAGE = `Mboux Mail server admin

  add <address> [--name "Full Name"] [--quota MB] [--password-stdin]
      Create a mailbox. Without --password-stdin, a random password is made and printed.
  passwd <address> [--password-stdin]      Set a new password (random unless read from stdin).
  list                                     Every mailbox, with its extra addresses.
  quota <address> <MB>                     Change the storage limit (0 means none).
  disable <address> | enable <address>     Stop or allow signing in and receiving mail (the mail is kept).
  remove <address>                         Take the mailbox and its addresses out of the directory.
                                           Its stored mail stays in the vmail volume.
  postmaster <address>                     Send postmaster@, abuse@ and the other role addresses there.
  domains                                  The domains this server receives mail for.
  domain-remove <domain>                   Free a custom domain (for example one claimed but never set up),
                                           with its addresses. Its owner can add it again.
  dns [domain]                             The DNS records to publish (the server's own domains by default).
`;

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

const randomPassword = () => crypto.randomBytes(15).toString('base64url');
const mb = (bytes: number) => (bytes ? `${Math.round(bytes / 1024 / 1024)} MB` : 'no limit');

async function main() {
  const cfg = hosting();
  if (!cfg) fail('MAIL_DOMAIN is not set, so this Mboux server hosts no mail.');
  const args = process.argv.slice(2);
  const cmd = args[0];
  const flag = (name: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const has = (name: string) => args.includes(`--${name}`);
  const pos = args.slice(1).filter((a, i, all) => !a.startsWith('--') && !(i > 0 && /^--(name|quota)$/.test(all[i - 1])));
  const full = (a: string | undefined) => {
    if (!a) fail(USAGE);
    return (a.includes('@') ? a : `${a}@${cfg.domain}`).toLowerCase();
  };

  const dir = openDirectory(cfg, { quiet: true });
  try {
    switch (cmd) {
      case 'add': {
        const address = full(pos[0]);
        const password = has('password-stdin') ? await readStdin() : randomPassword();
        const quota = flag('quota') !== undefined ? Number(flag('quota')) * 1024 * 1024 : cfg.quotaBytes;
        if (!Number.isFinite(quota)) fail('--quota is a number of MB.');
        const m = dir.createMailbox({ address, password, name: flag('name'), quota, allowReserved: true });
        console.log(`Created ${m.address} (${mb(m.quota)}).`);
        if (m.address === process.env.MAIL_POSTMASTER?.trim().toLowerCase())
          for (const d of [cfg.domain, cfg.relayDomain]) dir.setRoleAddresses(d, m.address);
        if (!has('password-stdin')) console.log(`Password: ${password}`);
        console.log(`Sign in to Mboux with it, or use IMAP ${cfg.hostname}:993 (TLS) and SMTP ${cfg.hostname}:465 (TLS) in any mail app.`);
        break;
      }
      case 'passwd': {
        const address = full(pos[0]);
        const password = has('password-stdin') ? await readStdin() : randomPassword();
        dir.setPassword(address, password);
        console.log(`New password set for ${address}.`);
        if (!has('password-stdin')) console.log(`Password: ${password}`);
        console.log('If the mailbox is connected in Mboux, sign in to it again there (Settings → Accounts → Update Password).');
        break;
      }
      case 'list': {
        const all = dir.mailboxes();
        if (!all.length) console.log(`No mailboxes yet. Create one with: add you@${cfg.domain}`);
        for (const m of all) {
          console.log(`${m.address}${m.active ? '' : '  (disabled)'}  ${m.name ? `"${m.name}"  ` : ''}${mb(m.quota)}`);
          for (const a of dir.aliasesOf(m.address)) console.log(`    ${a.kind.padEnd(6)} ${a.address}${a.active ? '' : '  (paused)'}`);
        }
        break;
      }
      case 'quota': {
        const address = full(pos[0]);
        const n = Number(pos[1]);
        if (!dir.mailbox(address)) fail(`There is no mailbox ${address}.`);
        if (!Number.isFinite(n) || n < 0) fail('Give the limit in MB, or 0 for none.');
        dir.setQuota(address, n * 1024 * 1024);
        console.log(`${address}: ${mb(n * 1024 * 1024)}.`);
        break;
      }
      case 'disable':
      case 'enable': {
        const address = full(pos[0]);
        if (!dir.mailbox(address)) fail(`There is no mailbox ${address}.`);
        dir.setActive(address, cmd === 'enable');
        console.log(`${address} is ${cmd}d.`);
        break;
      }
      case 'remove': {
        const address = full(pos[0]);
        if (!dir.mailbox(address)) fail(`There is no mailbox ${address}.`);
        dir.deleteMailbox(address);
        console.log(`Removed ${address} from the directory. Its mail is still in the vmail volume, under ${address.split('@')[1]}/${address.split('@')[0]}.`);
        break;
      }
      case 'postmaster': {
        const address = full(pos[0]);
        for (const d of [cfg.domain, cfg.relayDomain]) dir.setRoleAddresses(d, address);
        console.log(`postmaster@, abuse@ and the other role addresses of ${cfg.domain} and ${cfg.relayDomain} now go to ${address}.`);
        console.log('Set MAIL_POSTMASTER to the same address so it stays that way.');
        break;
      }
      case 'domains':
        for (const d of dir.domains()) console.log(`${d.name.padEnd(40)} ${d.kind.padEnd(8)} ${d.active ? 'receiving mail' : 'waiting for DNS'}${d.owner ? `  (${d.owner})` : ''}`);
        break;
      case 'domain-remove': {
        const name = String(pos[0] || '').toLowerCase();
        const d = name ? dir.domain(name) : null;
        if (!d) fail(`${name || '(none given)'} isn't a domain of this server.`);
        if (d.kind !== 'custom') fail(`${name} is one of the server's own domains (MAIL_DOMAIN / MAIL_RELAY_DOMAIN).`);
        dir.releaseDomains(d.owner!, undefined, name);
        console.log(`Removed ${name}${d.owner ? ` (it belonged to ${d.owner})` : ''}.`);
        break;
      }
      case 'dns': {
        const domains = pos[0] ? [pos[0].toLowerCase()] : [cfg.domain, cfg.relayDomain];
        console.log(`Also: an A (and AAAA) record for ${cfg.hostname} pointing at this server, and a matching reverse DNS (PTR) record.\n`);
        for (const d of domains) {
          if (!dir.domain(d)) fail(`${d} isn't a domain of this server.`);
          console.log(`; ${d}`);
          for (const r of dnsRecords(cfg, dir, d)) console.log(`${r.name}.\tIN\t${r.type}\t${r.type === 'TXT' ? JSON.stringify(r.value) : r.value}\t; ${r.purpose}`);
          console.log('');
        }
        break;
      }
      case undefined:
      case 'help':
      case '--help':
        console.log(USAGE);
        break;
      default:
        fail(`Unknown command "${cmd}".\n\n${USAGE}`);
    }
  } catch (e) {
    if (e instanceof DirectoryError) fail(e.message);
    throw e;
  } finally {
    dir.close();
  }
}

void main();
