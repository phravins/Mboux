/* Mailboxes Mboux hosts itself. To the rest of the server a hosted mailbox is an ordinary IMAP/SMTP account
   (sync/worker.ts and send/outbox.ts don't know the difference); this module adds what being the provider means:

   - creating addresses (sign-up and the admin command) in the directory Postfix and Dovecot read;
   - turning the profile's extra addresses into real ones: aliases, Hide My Address relays, a custom domain;
   - turning blocked senders, rules, forwarding and the auto-reply into a Sieve script that Dovecot runs at
     delivery, instead of the app filtering mail after it arrives (as it must for mailboxes elsewhere).

   The mail server is the truth: when the app asks for something the server can't do (an alias someone else has,
   a domain whose DNS doesn't point here yet), the profile is put back and the person is told why. */
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import type { Store, Account } from '../store';
import type { MailCache } from '../mail/cache';
import type { AccountConfig } from '../accounts/providers';
import type { Discovery } from '../accounts/discover';
import { broadcast, notice } from '../events';
import { Directory, DirectoryError, splitAddress, type MailboxRow } from './directory';
import { ensureDkimKey, dkimRecord } from './dkim';
import { buildSieve, SCRIPT_NAME } from './sieve';
import { putActiveScript } from './managesieve';
import type { HostingConfig } from './config';
import type { Profile } from '../../../src/mail/types';

/* The DNS lookups a custom domain's check needs (node:dns/promises; tests pass their own). */
export interface Resolver {
  resolveMx(name: string): Promise<{ exchange: string; priority: number }[]>;
  resolveTxt(name: string): Promise<string[][]>;
}

/* The TXT record that proves a custom domain belongs to the person who added it. */
export const verificationName = (domain: string) => `_mboux.${domain.toLowerCase()}`;
export const verificationValue = (token: string) => `mboux-verification=${token}`;

export const MAX_ALIASES = 10; // the app's limit too (SettingsModal.tsx)
const MAX_RELAYS = 100;
const SYSTEM_IDS = new Set(['inbox', 'drafts', 'sent', 'junk', 'trash', 'archive']);
const DEFAULT_PATHS: Record<string, string> = { inbox: 'INBOX', drafts: 'Drafts', sent: 'Sent', junk: 'Junk', trash: 'Trash', archive: 'Archive' };

export interface DnsRecord {
  type: 'MX' | 'TXT' | 'SRV' | 'A' | 'CNAME';
  name: string;
  value: string;
  /* What it's for, in a few words. */
  purpose: string;
}

const domainOf = (address: string) => address.slice(address.lastIndexOf('@') + 1).toLowerCase();
const plural = (xs: string[]) => (xs.length === 1 ? `${xs[0]} is` : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]} are`);

export class HostedMail {
  readonly dir: Directory;
  private timers = new Map<string, NodeJS.Timeout>();
  private chains = new Map<string, Promise<void>>();
  /* The last script uploaded for each account, so an unchanged one isn't sent again. */
  private uploaded = new Map<string, string>();
  /* Whether a Mboux user has two-factor sign-in on (security/twofactor.ts), set by the server. */
  twoFactorOf: (userId: string) => boolean = () => false;

  private readonly dnsChecks: boolean;
  private readonly resolver: Resolver;

  constructor(
    readonly cfg: HostingConfig,
    private readonly store: Store,
    private readonly cache: MailCache,
    o: { dnsChecks?: boolean; resolver?: Resolver } = {},
  ) {
    this.dnsChecks = o.dnsChecks ?? process.env.MAIL_DNS_CHECKS !== 'no';
    this.resolver = o.resolver ?? dns;
    this.dir = openDirectory(cfg);
  }

  close() {
    for (const t of this.timers.values()) clearTimeout(t);
    this.dir.close();
  }

  /* ---------- which addresses live here ---------- */
  /* An address people can sign in with here: at the server's domain, or at an active custom domain. */
  hostsAddress(email: string): boolean {
    const d = this.dir.domain(domainOf(email));
    return !!d && (d.kind === 'primary' || (d.kind === 'custom' && !!d.active)) && !!this.dir.mailbox(email);
  }

  hostsDomain(domain: string): boolean {
    const d = this.dir.domain(domain);
    return !!d && (d.kind === 'primary' || (d.kind === 'custom' && !!d.active));
  }

  /* How Mboux connects to a hosted mailbox: straight to Dovecot and Postfix on the private network. */
  accountConfig(email: string): AccountConfig {
    return {
      imap: { ...this.cfg.imap, user: email.toLowerCase() },
      smtp: { ...this.cfg.smtp, user: email.toLowerCase() },
      auth: 'password',
      // Postfix doesn't file sent mail; the outbox appends the copy to Sent over IMAP.
      savesSentCopy: false,
      hosted: true,
    };
  }

  /* What /api/discover says for a hosted address: the settings to use in other mail apps. */
  discovery(email: string): Discovery | null {
    if (!this.hostsDomain(domainOf(email))) return null;
    const user = email.toLowerCase();
    return {
      provider: 'other',
      config: { imap: { ...this.cfg.publicImap, user }, smtp: { ...this.cfg.publicSmtp, user }, auth: 'password', savesSentCopy: false },
      source: 'hosted',
    };
  }

  /* ---------- how Mboux itself signs in ---------- */
  /* Mboux's own app password for a hosted mailbox: what it signs in to Dovecot and Postfix with. The mailbox password
     itself is never kept, and Mboux keeps working when two-factor sign-in stops that password working in mail apps.
     A new one is made each time the person signs in; the one before stops working. */
  connectSecret(email: string): string {
    this.dir.revokeAppPasswords(email, 'mboux');
    return this.dir.createAppPassword(email, 'Mboux', 'mboux').password;
  }

  /* Hosted accounts connected before app passwords existed kept the mailbox password: give them their own. */
  migrateSecrets() {
    for (const a of this.store.allAccounts()) {
      if (!a.config.hosted || !this.dir.mailbox(a.email)) continue;
      const pw = this.store.secret(a.id).password || '';
      if (this.dir.checkAppPassword(a.email, pw) || !this.dir.checkPassword(a.email, pw)) continue;
      this.store.setSecret(a.id, { ...this.store.secret(a.id), password: this.connectSecret(a.email) });
    }
  }

  /* Two-factor sign-in on or off for the person: their mailboxes here follow (mail apps then need app passwords). */
  setMfa(userId: string, on: boolean) {
    for (const a of this.hostedAccounts(userId)) this.dir.setMfa(a.email, on);
  }

  /* ---------- new addresses ---------- */
  createMailbox(o: { address: string; password: string; name?: string; quotaBytes?: number; allowReserved?: boolean }): MailboxRow {
    const address = o.address.includes('@') ? o.address : `${o.address}@${this.cfg.domain}`;
    return this.dir.createMailbox({ address, password: o.password, name: o.name, quota: o.quotaBytes ?? this.cfg.quotaBytes, allowReserved: o.allowReserved });
  }

  /* ---------- keeping the server in step with the app ---------- */
  /* Called after a change to the profile, settings or folders; runs shortly after the last of a burst. */
  schedule(userId: string, delay = 800) {
    const t = this.timers.get(userId);
    if (t) clearTimeout(t);
    this.timers.set(
      userId,
      setTimeout(() => {
        this.timers.delete(userId);
        void this.sync(userId);
      }, delay).unref(),
    );
  }

  /* Every user with a hosted mailbox, once at start-up (for example to upload Sieve scripts after an upgrade). */
  syncAll() {
    const users = new Set(this.store.allAccounts().filter((a) => a.config.hosted).map((a) => a.userId));
    for (const u of users) this.schedule(u, 3000);
  }

  /* One sync at a time per user. */
  sync(userId: string): Promise<void> {
    const next = (this.chains.get(userId) ?? Promise.resolve()).then(() => this.syncNow(userId)).catch((e) => console.warn('Hosted mail:', (e as Error).message));
    this.chains.set(userId, next);
    return next;
  }

  /* The user's hosted accounts, the first one being where aliases, relays and the custom domain deliver to. */
  hostedAccounts(userId: string): Account[] {
    return this.store.accountsOf(userId).filter((a) => a.config.hosted && this.dir.mailbox(a.email));
  }

  private async syncNow(userId: string) {
    const accounts = this.hostedAccounts(userId);
    if (!accounts.length) return;
    const primary = accounts[0].email;
    // A mailbox connected after two-factor sign-in was turned on follows it too.
    const mfa = this.twoFactorOf(userId);
    for (const a of accounts) if (!!this.dir.mailbox(a.email)?.mfa !== mfa) this.dir.setMfa(a.email, mfa);
    const pf = this.store.userState(userId).profile;
    const notes: string[] = [];
    // What to take back out of the profile, applied to the newest copy of it at the end.
    const drop = { aliases: new Set<string>(), hidden: new Set<string>(), domainAddresses: new Set<string>() };
    let domainFix: Profile['domain'] | undefined;

    // 1. Aliases: name@<MAIL_DOMAIN>, delivered to the first hosted mailbox. A switched-off alias refuses mail.
    const aliasList = pf.aliases.map((a) => ({ address: a.address.trim().toLowerCase(), active: !!a.enabled }));
    const wrongDomain = aliasList.filter((a) => domainOf(a.address) !== this.cfg.domain);
    const overLimit = aliasList.filter((a) => domainOf(a.address) === this.cfg.domain).slice(MAX_ALIASES);
    const r1 = this.dir.syncAliases(primary, 'alias', aliasList.filter((a) => domainOf(a.address) === this.cfg.domain).slice(0, MAX_ALIASES));
    for (const a of [...wrongDomain.map((x) => x.address), ...overLimit.map((x) => x.address), ...r1.taken, ...r1.invalid]) drop.aliases.add(a);
    if (r1.taken.length) notes.push(`${plural(r1.taken)} already taken. Choose another alias.`);
    if (r1.invalid.length) notes.push(`${plural(r1.invalid)} not an address this server can give out.`);
    if (wrongDomain.length) notes.push(`Aliases on this server end in @${this.cfg.domain}.`);
    if (overLimit.length) notes.push(`You can have up to ${MAX_ALIASES} aliases.`);

    // 2. Hide My Address: random relay addresses. They need a paid plan in the app, so they work only on one.
    const paid = pf.plan !== 'free';
    const relays = pf.hidden.map((h) => ({ address: h.address.trim().toLowerCase(), active: !!h.active && paid }));
    const okRelays = relays.filter((h) => domainOf(h.address) === this.cfg.relayDomain).slice(0, MAX_RELAYS);
    const r2 = this.dir.syncAliases(primary, 'relay', okRelays);
    for (const h of relays) if (!okRelays.includes(h)) drop.hidden.add(h.address);
    for (const a of [...r2.taken, ...r2.invalid]) drop.hidden.add(a);
    if (r2.taken.length) notes.push(`${plural(r2.taken)} already in use. Create a new address instead.`);

    // 3. A custom domain.
    domainFix = await this.syncDomain(primary, pf.domain, notes, drop.domainAddresses);

    // 4. Filters, for every hosted mailbox of this person.
    for (const a of accounts) {
      try {
        await this.uploadSieve(userId, a);
      } catch (e) {
        notes.push(`Couldn't update your filters on the mail server: ${(e as Error).message}`);
      }
    }

    // Put back what couldn't be done, on the profile as it is now.
    const total = drop.aliases.size + drop.hidden.size + drop.domainAddresses.size;
    if (total || domainFix !== undefined) {
      const s = this.store.userState(userId);
      const patch: Partial<Profile> = {};
      if (drop.aliases.size) patch.aliases = s.profile.aliases.filter((a) => !drop.aliases.has(a.address.trim().toLowerCase()));
      if (drop.hidden.size) patch.hidden = s.profile.hidden.filter((h) => !drop.hidden.has(h.address.trim().toLowerCase()));
      // Only the verified flag is put right, on the domain as the profile has it now, so addresses added
      // meanwhile are kept.
      let d = domainFix === undefined ? s.profile.domain : domainFix === null ? null : s.profile.domain?.name.toLowerCase() === domainFix.name ? { ...s.profile.domain, verified: domainFix.verified } : s.profile.domain;
      if (d && drop.domainAddresses.size) d = { ...d, addresses: d.addresses.filter((x) => !drop.domainAddresses.has(x.toLowerCase())) };
      if (domainFix !== undefined || drop.domainAddresses.size) patch.domain = d;
      s.profile = { ...s.profile, ...patch };
      this.store.saveUserState(userId, s);
      broadcast(userId, [{ type: 'profile', patch }]);
    }
    for (const n of notes) notice(userId, n);
  }

  /* Returns the domain as the profile should show it, if that differs from what the app sent. */
  private async syncDomain(owner: string, d: Profile['domain'], notes: string[], dropAddresses: Set<string>): Promise<Profile['domain'] | undefined> {
    if (!d) {
      this.dir.releaseDomains(owner);
      this.dir.syncAliases(owner, 'domain', []);
      return undefined;
    }
    const name = d.name.trim().toLowerCase();
    if (!this.isCustomDomainName(name)) {
      notes.push(`${name} can't be used as a custom domain here.`);
      return null;
    }
    this.dir.releaseDomains(owner, name);
    let row;
    try {
      row = this.claimDomain(name, owner);
    } catch (e) {
      if (!(e instanceof DirectoryError)) throw e;
      notes.push(e.message);
      return null;
    }
    let fix: Profile['domain'] | undefined;
    let active = !!row.active;
    if (!active && d.verified) {
      // "Check Records" in the app: look at the domain's DNS for real.
      const r = await this.checkDomain(name, owner);
      active = r.ok;
      if (!r.ok) {
        notes.push(r.why);
        fix = { ...d, name, verified: false };
      }
    } else if (active && !d.verified) fix = { ...d, name, verified: true };

    // Addresses at the domain exist only once it is proved, so a claim can't hold anyone else's address.
    if (!active) {
      this.dir.syncAliases(owner, 'domain', []);
      return fix;
    }
    const want = (fix ?? d).addresses.map((a) => a.trim().toLowerCase());
    const wrong = want.filter((a) => domainOf(a) !== name);
    const r = this.dir.syncAliases(owner, 'domain', want.filter((a) => domainOf(a) === name).map((address) => ({ address, active: true })));
    for (const a of [...wrong, ...r.taken, ...r.invalid]) dropAddresses.add(a);
    if (r.taken.length) notes.push(`${plural(r.taken)} already used by another account.`);
    return fix;
  }

  /* Claims a custom domain for a mailbox, and makes its DKIM key now, so the DNS records to publish include it
     from the start. Nothing is signed with it until the domain is verified (Postfix won't let anyone send as it). */
  claimDomain(name: string, owner: string) {
    const row = this.dir.claimDomain(name, owner);
    ensureDkimKey(this.cfg.dkimDir, row.name, this.cfg.dkimSelector);
    return row;
  }

  /* A domain someone may bring: a valid name that isn't (under) one of the server's own. */
  isCustomDomainName(name: string) {
    return /^(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/.test(name) && name !== this.cfg.domain && name !== this.cfg.relayDomain && !name.endsWith(`.${this.cfg.domain}`);
  }

  /* Whether a custom domain's mail comes here; if so, it is switched on (and gets a DKIM key). */
  /* Proves a claimed domain from its DNS: its MX record points here, and the TXT record holds this person's own token
     (so whoever controls the domain gets it, not whoever claimed it first). Then it receives mail. */
  async checkDomain(name: string, owner: string): Promise<{ ok: true } | { ok: false; why: string }> {
    const d = name.toLowerCase();
    const row = this.dir.domain(d)?.owner === owner.toLowerCase() ? this.dir.domain(d) : this.dir.claim(d, owner);
    if (!row?.token) return { ok: false, why: `Add ${d} as your custom domain first.` };
    let r: { ok: true } | { ok: false; why: string } = { ok: true };
    if (this.dnsChecks) {
      const mx = await this.resolver.resolveMx(d).catch(() => [] as { exchange: string }[]);
      const hosts = mx.map((m) => m.exchange.toLowerCase().replace(/\.$/, '')).filter(Boolean);
      const txt = (await this.resolver.resolveTxt(verificationName(d)).catch(() => [] as string[][])).map((parts) => parts.join(''));
      const want = verificationValue(row.token);
      const problems: string[] = [];
      if (!hosts.length) problems.push(`it has no MX record yet: add one pointing at ${this.cfg.hostname}`);
      else if (!hosts.some((h) => this.cfg.mxHosts.includes(h))) problems.push(`its MX records point at ${hosts.join(', ')}, not at ${this.cfg.hostname}`);
      if (!txt.includes(want)) problems.push(`the TXT record ${verificationName(d)} doesn't say "${want}" yet`);
      if (problems.length) r = { ok: false, why: `${d} isn't ready: ${problems.join(', and ')}. DNS changes can take a while to show.` };
    }
    if (!r.ok) {
      this.dir.markClaimChecked(d, owner);
      return r;
    }
    try {
      this.dir.activateDomain(d, owner);
    } catch (e) {
      if (e instanceof DirectoryError) return { ok: false, why: e.message };
      throw e;
    }
    ensureDkimKey(this.cfg.dkimDir, d, this.cfg.dkimSelector);
    return r;
  }

  /* ---------- Sieve ---------- */
  private folderPath(accountId: string, id: string): string | null {
    if (SYSTEM_IDS.has(id)) return this.cache.folderByLocal(accountId, id)?.path ?? DEFAULT_PATHS[id];
    const f = this.cache.folderByLocalAny(id);
    return f && f.accountId === accountId ? f.path : null;
  }

  private async uploadSieve(userId: string, a: Account) {
    const { profile: pf, settings } = this.store.userState(userId);
    const script = buildSieve({
      blocked: pf.blocked,
      rules: pf.rules,
      forwarding: pf.forwarding,
      vacation: { enabled: settings.autoReply, text: settings.autoReplyText },
      addresses: this.dir.addressesOf(a.email),
      folder: (id) => this.folderPath(a.id, id),
    });
    const hash = crypto.createHash('sha256').update(script).digest('hex');
    if (this.uploaded.get(a.id) === hash) return;
    await putActiveScript({
      host: this.cfg.sieve.host,
      port: this.cfg.sieve.port,
      user: a.config.imap.user || a.email,
      password: this.store.secret(a.id).password || '',
      name: SCRIPT_NAME,
      script,
    });
    this.uploaded.set(a.id, hash);
  }

  forget(accountId: string) {
    this.uploaded.delete(accountId);
  }

  /* ---------- DNS records to publish ---------- */
  records(domain: string, owner?: string): DnsRecord[] {
    return dnsRecords(this.cfg, this.dir, domain, owner);
  }

  /* What the signed-in person's hosted mail looks like on the server. */
  async overview(userId: string, quota: (a: Account) => Promise<{ used: number; limit: number | null } | null>) {
    const accounts = this.hostedAccounts(userId);
    return {
      domain: this.cfg.domain,
      relayDomain: this.cfg.relayDomain,
      hostname: this.cfg.hostname,
      signup: this.cfg.signup,
      imap: this.cfg.publicImap,
      smtp: this.cfg.publicSmtp,
      mailboxes: await Promise.all(
        accounts.map(async (a) => {
          const m = this.dir.mailbox(a.email)!;
          const custom = this.dir.ownedDomain(a.email);
          return {
            accountId: a.id,
            address: m.address,
            name: m.name,
            quota: await quota(a).catch(() => null),
            // An address at a domain that isn't verified yet can't be used (receive or send) until it is.
            addresses: this.dir
              .aliasesOf(a.email)
              .filter((x) => x.kind !== 'system')
              .map((x) => ({ address: x.address, kind: x.kind, active: !!x.active && this.dir.receives(x.address.slice(x.address.indexOf('@') + 1)) })),
            customDomain: custom ? { name: custom.name, active: !!custom.active, checked: custom.checked, records: this.records(custom.name, a.email) } : null,
            appPasswords: this.dir.appPasswords(a.email, 'app').map((x) => ({ id: x.id, name: x.name, created: x.created })),
            twoFactor: !!m.mfa,
          };
        }),
      ),
    };
  }
}

/* Opens the directory and makes sure the server's own domains, their DKIM keys and role addresses are there. */
export function openDirectory(cfg: HostingConfig, o: { quiet?: boolean } = {}): Directory {
  const dir = new Directory(cfg.directoryFile, { quiet: o.quiet });
  dir.ensureDomain(cfg.domain, 'primary');
  dir.ensureDomain(cfg.relayDomain, 'relay');
  for (const d of [cfg.domain, cfg.relayDomain, ...dir.domains().filter((x) => x.kind === 'custom' && x.active).map((x) => x.name)])
    ensureDkimKey(cfg.dkimDir, d, cfg.dkimSelector);
  const pm = process.env.MAIL_POSTMASTER?.trim().toLowerCase();
  if (pm) {
    try {
      for (const d of [cfg.domain, cfg.relayDomain]) dir.setRoleAddresses(d, pm);
    } catch (e) {
      if (!o.quiet) console.warn(`MAIL_POSTMASTER: ${(e as Error).message} Create it with the admin command, then restart.`);
    }
  }
  return dir;
}

/* The DNS records a domain needs for mail to and from this server to work and be trusted. */
export function dnsRecords(cfg: HostingConfig, dir: Directory, domain: string, owner?: string): DnsRecord[] {
  const d = domain.toLowerCase();
  const row = dir.domain(d) ?? (owner ? dir.claim(d, owner) : null);
  const dkim = dkimRecord(cfg.dkimDir, d, cfg.dkimSelector);
  const own = row?.kind === 'primary' || row?.kind === 'relay';
  const out: DnsRecord[] = [
    { type: 'MX', name: d, value: `10 ${cfg.hostname}.`, purpose: 'Delivers mail for the domain to this server' },
    own
      ? { type: 'TXT', name: d, value: 'v=spf1 mx -all', purpose: 'SPF: only this server sends mail for the domain' }
      : { type: 'TXT', name: d, value: `v=spf1 include:${cfg.domain} ~all`, purpose: 'SPF: this server may send mail for the domain' },
    ...(dkim ? [{ type: 'TXT' as const, name: dkim.name, value: dkim.value, purpose: 'DKIM: the key outgoing mail is signed with' }] : []),
    { type: 'TXT', name: `_dmarc.${d}`, value: `v=DMARC1; p=quarantine; rua=mailto:dmarc@${cfg.domain}`, purpose: 'DMARC: what receivers do with mail that fails SPF and DKIM' },
  ];
  // A custom domain: the record that proves it belongs to this person (their own token).
  if (row?.kind === 'custom' && row.token && (!owner || row.owner?.toLowerCase() === owner.toLowerCase()))
    out.unshift({ type: 'TXT', name: verificationName(d), value: verificationValue(row.token), purpose: 'Proves the domain is yours' });
  if (row?.kind === 'primary')
    out.push(
      { type: 'SRV', name: `_imaps._tcp.${d}`, value: `0 1 993 ${cfg.hostname}.`, purpose: 'Lets mail apps find the IMAP server (RFC 6186)' },
      { type: 'SRV', name: `_submissions._tcp.${d}`, value: `0 1 465 ${cfg.hostname}.`, purpose: 'Lets mail apps find the SMTP server (RFC 8314)' },
    );
  return out;
}

/* For the sign-up form: is this a local part (or address at the hosted domain) that could be created? */
export function addressFor(cfg: HostingConfig, input: string): string | null {
  const v = input.trim().toLowerCase();
  const full = v.includes('@') ? v : `${v}@${cfg.domain}`;
  const p = splitAddress(full);
  return p && p.domain === cfg.domain ? `${p.local}@${p.domain}` : null;
}
