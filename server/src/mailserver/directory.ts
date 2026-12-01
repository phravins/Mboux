/* The mail directory: which domains this server receives mail for, the mailboxes on it, and the extra addresses
   (aliases, Hide My Address relays, custom-domain addresses) that deliver to those mailboxes.

   It is a SQLite file of its own, separate from Mboux's cache, because Postfix and Dovecot read it directly
   (see mailserver/postfix/sqlite/*.cf and mailserver/dovecot/dovecot-sql.conf.ext). Keep column names in step
   with those queries. It uses a rollback journal rather than WAL so that the mail servers, which only read it,
   never need write access to the folder. */
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { hashPassword, verifyPassword } from './crypt';
import { migrate, type Migration } from '../migrate';

const PRAGMAS = `
PRAGMA journal_mode = DELETE;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
`;

/* The tables as Mboux 2.0.0 made them: upgrade step 1 (see MIGRATIONS). A change is a new step, not an edit here. */
const SCHEMA_V1 = `

CREATE TABLE IF NOT EXISTS domains (
  name     TEXT PRIMARY KEY COLLATE NOCASE,
  kind     TEXT NOT NULL,                      -- 'primary' (addresses), 'relay' (Hide My Address), 'custom' (someone's own)
  owner    TEXT COLLATE NOCASE,                -- custom domains: the mailbox that added it
  active   INTEGER NOT NULL DEFAULT 1,         -- custom domains: 1 once their DNS points here
  token    TEXT,                               -- custom domains: proves ownership in a TXT record
  checked  INTEGER,
  created  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mailboxes (
  address  TEXT PRIMARY KEY COLLATE NOCASE,
  local    TEXT NOT NULL COLLATE NOCASE,
  domain   TEXT NOT NULL COLLATE NOCASE REFERENCES domains(name),
  password TEXT NOT NULL,                      -- {SHA512-CRYPT}$6$…, checked by Dovecot
  name     TEXT NOT NULL DEFAULT '',
  quota    INTEGER NOT NULL DEFAULT 0,         -- bytes; 0 means no limit
  active   INTEGER NOT NULL DEFAULT 1,
  created  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS aliases (
  address  TEXT PRIMARY KEY COLLATE NOCASE,
  mailbox  TEXT NOT NULL COLLATE NOCASE REFERENCES mailboxes(address) ON DELETE CASCADE,
  kind     TEXT NOT NULL,                      -- 'alias', 'relay', 'domain' or 'system' (postmaster@ and friends)
  active   INTEGER NOT NULL DEFAULT 1,         -- 0: mail to it is refused (a paused relay address)
  created  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS aliases_mailbox ON aliases(mailbox);

-- App passwords: one per mail app, revocable on its own. Only hashes are kept: SHA-256 of the password as shown
-- (with dashes) and without the dashes, which Dovecot compares with %{sha256:password} (dovecot-sql-app.conf.ext).
-- They are random (about 75 bits), so a fast hash is enough.
CREATE TABLE IF NOT EXISTS app_passwords (
  id         TEXT PRIMARY KEY,
  mailbox    TEXT NOT NULL COLLATE NOCASE REFERENCES mailboxes(address) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'app',      -- 'app' (made by the person) or 'mboux' (Mboux's own connection)
  hash       TEXT NOT NULL UNIQUE,
  hash_plain TEXT NOT NULL UNIQUE,
  created    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS app_passwords_mailbox ON app_passwords(mailbox);

-- Custom domains someone has added but not proved yet. Each claim has its own token for the TXT record, so whoever
-- really controls the domain's DNS can prove it, however many others claimed it first.
CREATE TABLE IF NOT EXISTS domain_claims (
  name     TEXT NOT NULL COLLATE NOCASE,
  owner    TEXT NOT NULL COLLATE NOCASE,
  token    TEXT NOT NULL,
  checked  INTEGER,
  created  INTEGER NOT NULL,
  PRIMARY KEY (name, owner)
);
`;

export type DomainKind = 'primary' | 'relay' | 'custom';
export type AliasKind = 'alias' | 'relay' | 'domain' | 'system';

export interface DomainRow {
  name: string;
  kind: DomainKind;
  owner: string | null;
  active: number;
  token: string | null;
  checked: number | null;
}

export interface MailboxRow {
  address: string;
  local: string;
  domain: string;
  name: string;
  quota: number;
  active: number;
  /* 1: two-factor sign-in is on, so mail apps need an app password; the mailbox password works only in Mboux. */
  mfa: number;
  created: number;
}

export interface AppPasswordRow {
  id: string;
  mailbox: string;
  name: string;
  kind: 'app' | 'mboux';
  created: number;
}

const sha256 = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const APP_LETTERS = 'abcdefghijklmnopqrstuvwxyz';
/* An app password: 16 random letters, shown as xxxx-xxxx-xxxx-xxxx (about 75 bits). */
function newAppPassword() {
  let s = '';
  for (let i = 0; i < 16; i++) s += APP_LETTERS[crypto.randomInt(APP_LETTERS.length)];
  return s.match(/.{4}/g)!.join('-');
}
const MAILBOX_COLUMNS = 'address, local, domain, name, quota, active, mfa, created';

export interface AliasRow {
  address: string;
  mailbox: string;
  kind: AliasKind;
  active: number;
}

/* Addresses nobody can take: RFC 2142 role accounts and names that look official. */
export const RESERVED = new Set([
  'postmaster', 'abuse', 'hostmaster', 'webmaster', 'security', 'admin', 'administrator', 'root', 'mailer-daemon',
  'noreply', 'no-reply', 'support', 'help', 'info', 'mboux', 'privacy', 'billing', 'dmarc', 'tls-reports',
]);

/* A local part people may choose: letters, digits, dots, hyphens and underscores (no "+", which is for tags). */
export function validLocal(local: string) {
  return /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/.test(local) && !local.includes('..');
}

export function splitAddress(address: string): { local: string; domain: string } | null {
  const a = String(address).trim().toLowerCase();
  const at = a.lastIndexOf('@');
  if (at < 1) return null;
  const local = a.slice(0, at);
  const domain = a.slice(at + 1);
  if (!validLocal(local) || !/^(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/.test(domain)) return null;
  return { local, domain };
}

export class DirectoryError extends Error {}

/* Upgrades of the directory, in order (see migrate.ts). Step 1 also brings directories made before versioning up
   to date: they may lack the two-factor column, and kept unproved custom domains as inactive rows in "domains",
   which are claims now. */
export const DIRECTORY_MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'tables of Mboux 2.0.0',
    up(sql) {
      sql.exec(SCHEMA_V1);
      const cols = (sql.prepare('PRAGMA table_info(mailboxes)').all() as { name: string }[]).map((c) => c.name);
      if (!cols.includes('mfa')) sql.exec('ALTER TABLE mailboxes ADD COLUMN mfa INTEGER NOT NULL DEFAULT 0');
      const pending = sql
        .prepare("SELECT name, owner, token, created FROM domains WHERE kind = 'custom' AND active = 0")
        .all() as { name: string; owner: string; token: string | null; created: number }[];
      for (const d of pending) {
        sql
          .prepare('INSERT OR IGNORE INTO domain_claims (name, owner, token, created) VALUES (?, ?, ?, ?)')
          .run(d.name, d.owner, d.token || crypto.randomBytes(12).toString('hex'), d.created);
        sql.prepare('DELETE FROM domains WHERE name = ?').run(d.name);
      }
    },
  },
];

export class Directory {
  readonly sql: DatabaseSync;

  constructor(readonly file: string, opts: { quiet?: boolean } = {}) {
    mkdirSync(path.dirname(file), { recursive: true });
    const fresh = !existsSync(file);
    this.sql = new DatabaseSync(file);
    this.sql.exec(PRAGMAS);
    migrate(this.sql, file, DIRECTORY_MIGRATIONS, { quiet: opts.quiet });
    // Readable by the group the mail servers run in, and nobody else: it holds password hashes.
    if (fresh) chmodSync(file, 0o640);
  }

  private get<T>(q: string, ...args: (string | number | null)[]): T | undefined {
    return this.sql.prepare(q).get(...args) as T | undefined;
  }

  private all<T>(q: string, ...args: (string | number | null)[]): T[] {
    return this.sql.prepare(q).all(...args) as T[];
  }

  private run(q: string, ...args: (string | number | null)[]) {
    return this.sql.prepare(q).run(...args);
  }

  tx<T>(fn: () => T): T {
    if (this.sql.isTransaction) return fn();
    this.sql.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      this.sql.exec('COMMIT');
      return r;
    } catch (e) {
      this.sql.exec('ROLLBACK');
      throw e;
    }
  }

  close() {
    this.sql.close();
  }

  /* ---------- domains ---------- */
  domain(name: string): DomainRow | null {
    return this.get<DomainRow>('SELECT name, kind, owner, active, token, checked FROM domains WHERE name = ?', name.toLowerCase()) ?? null;
  }

  domains(): DomainRow[] {
    return this.all<DomainRow>('SELECT name, kind, owner, active, token, checked FROM domains ORDER BY kind, name');
  }

  /* The server's own domains, created on start-up. */
  ensureDomain(name: string, kind: 'primary' | 'relay') {
    const d = name.toLowerCase();
    const had = this.domain(d);
    if (had && had.kind !== kind) throw new DirectoryError(`${d} is already in use as a ${had.kind} domain.`);
    if (!had) this.run('INSERT INTO domains (name, kind, active, created) VALUES (?, ?, 1, ?)', d, kind, Date.now());
  }

  /* Whether mail for this domain is received here. */
  receives(domain: string): boolean {
    return !!this.get('SELECT 1 FROM domains WHERE name = ? AND active = 1', domain.toLowerCase());
  }

  /* Someone adds their own domain: a claim, which receives nothing until the domain's DNS proves it is theirs
     (activateDomain). Others may claim it too until then; a domain already proved by someone else can't be. */
  claimDomain(name: string, owner: string): DomainRow {
    const d = name.toLowerCase();
    const o = owner.toLowerCase();
    const had = this.domain(d);
    if (had && had.kind === 'custom' && had.owner?.toLowerCase() === o) return had;
    if (had) throw new DirectoryError(`${d} is already used by another account on this server.`);
    this.run('INSERT OR IGNORE INTO domain_claims (name, owner, token, created) VALUES (?, ?, ?, ?)', d, o, crypto.randomBytes(12).toString('hex'), Date.now());
    return this.claim(d, o)!;
  }

  /* A claim not proved yet, shaped like a domain row (active 0). */
  claim(name: string, owner: string): DomainRow | null {
    return (
      this.get<DomainRow>(
        "SELECT name, 'custom' AS kind, owner, 0 AS active, token, checked FROM domain_claims WHERE name = ? AND owner = ?",
        name.toLowerCase(), owner.toLowerCase(),
      ) ?? null
    );
  }

  claims(): DomainRow[] {
    return this.all<DomainRow>("SELECT name, 'custom' AS kind, owner, 0 AS active, token, checked FROM domain_claims ORDER BY name, created");
  }

  /* The domain's DNS proved the claim: it now receives mail, for this owner only. Other claims, and addresses
     others had added at it, are dropped. */
  activateDomain(name: string, owner: string): DomainRow {
    const d = name.toLowerCase();
    const o = owner.toLowerCase();
    return this.tx(() => {
      const had = this.domain(d);
      if (had && (had.kind !== 'custom' || had.owner?.toLowerCase() !== o)) throw new DirectoryError(`${d} is already used by another account on this server.`);
      const token = this.claim(d, o)?.token ?? had?.token ?? crypto.randomBytes(12).toString('hex');
      if (had) this.run('UPDATE domains SET active = 1, token = ?, checked = ? WHERE name = ?', token, Date.now(), d);
      else this.run("INSERT INTO domains (name, kind, owner, active, token, checked, created) VALUES (?, 'custom', ?, 1, ?, ?, ?)", d, o, token, Date.now(), Date.now());
      this.run('DELETE FROM domain_claims WHERE name = ?', d);
      this.run("DELETE FROM aliases WHERE kind = 'domain' AND mailbox != ? AND address LIKE ? ESCAPE '\\'", o, `%@${likeEscape(d)}`);
      return this.domain(d)!;
    });
  }

  /* A DNS check of a claim was made (and failed). */
  markClaimChecked(name: string, owner: string) {
    this.run('UPDATE domain_claims SET checked = ? WHERE name = ? AND owner = ?', Date.now(), name.toLowerCase(), owner.toLowerCase());
  }

  /* Removes a person's custom domains and claims (all of them, all but `keep`, or only `only`), with their addresses there. */
  releaseDomains(owner: string, keep?: string, only?: string) {
    const o = owner.toLowerCase();
    const skip = (n: string) => (keep && n === keep.toLowerCase()) || (only && n !== only.toLowerCase());
    this.tx(() => {
      for (const d of this.all<{ name: string }>("SELECT name FROM domains WHERE kind = 'custom' AND owner = ?", o)) {
        if (skip(d.name)) continue;
        this.run("DELETE FROM aliases WHERE kind = 'domain' AND address LIKE ? ESCAPE '\\'", `%@${likeEscape(d.name)}`);
        this.run('DELETE FROM domains WHERE name = ?', d.name);
      }
      for (const c of this.all<{ name: string }>('SELECT name FROM domain_claims WHERE owner = ?', o)) {
        if (skip(c.name)) continue;
        this.run("DELETE FROM aliases WHERE kind = 'domain' AND mailbox = ? AND address LIKE ? ESCAPE '\\'", o, `%@${likeEscape(c.name)}`);
        this.run('DELETE FROM domain_claims WHERE name = ? AND owner = ?', c.name, o);
      }
    });
  }

  /* Admin: frees a custom domain entirely, whoever has or claims it. */
  removeDomain(name: string) {
    const d = name.toLowerCase();
    const had = this.domain(d);
    if (had && had.kind !== 'custom') throw new DirectoryError(`${d} is one of the server's own domains.`);
    this.tx(() => {
      this.run("DELETE FROM aliases WHERE kind = 'domain' AND address LIKE ? ESCAPE '\\'", `%@${likeEscape(d)}`);
      this.run('DELETE FROM domains WHERE name = ?', d);
      this.run('DELETE FROM domain_claims WHERE name = ?', d);
    });
  }

  /* The person's custom domain: the one proved, or else their newest claim. */
  ownedDomain(owner: string): DomainRow | null {
    const o = owner.toLowerCase();
    return (
      this.get<DomainRow>("SELECT name, kind, owner, active, token, checked FROM domains WHERE kind = 'custom' AND owner = ? LIMIT 1", o) ??
      this.get<DomainRow>("SELECT name, 'custom' AS kind, owner, 0 AS active, token, checked FROM domain_claims WHERE owner = ? ORDER BY created DESC LIMIT 1", o) ??
      null
    );
  }

  /* ---------- mailboxes ---------- */
  mailbox(address: string): MailboxRow | null {
    return this.get<MailboxRow>(`SELECT ${MAILBOX_COLUMNS} FROM mailboxes WHERE address = ?`, address.toLowerCase()) ?? null;
  }

  mailboxes(): MailboxRow[] {
    return this.all<MailboxRow>(`SELECT ${MAILBOX_COLUMNS} FROM mailboxes ORDER BY address`);
  }

  /* Whether an address is free to give to someone (no mailbox or alias has it, and it isn't reserved). */
  taken(address: string): boolean {
    const a = address.toLowerCase();
    return !!this.get('SELECT 1 FROM mailboxes WHERE address = ? UNION ALL SELECT 1 FROM aliases WHERE address = ?', a, a);
  }

  createMailbox(o: { address: string; password: string; name?: string; quota: number; allowReserved?: boolean }): MailboxRow {
    const parts = splitAddress(o.address);
    if (!parts) throw new DirectoryError('Choose an address made of letters, numbers, dots, hyphens or underscores.');
    const d = this.domain(parts.domain);
    if (!d || d.kind !== 'primary') throw new DirectoryError(`This server doesn't give out addresses at ${parts.domain}.`);
    if (!o.allowReserved && RESERVED.has(parts.local)) throw new DirectoryError(`${parts.local}@${parts.domain} is reserved.`);
    if (o.password.length < 8) throw new DirectoryError('Choose a password of at least 8 characters.');
    const address = `${parts.local}@${parts.domain}`;
    return this.tx(() => {
      if (this.taken(address)) throw new DirectoryError(`${address} is already taken.`);
      this.run(
        'INSERT INTO mailboxes (address, local, domain, password, name, quota, active, created) VALUES (?, ?, ?, ?, ?, ?, 1, ?)',
        address, parts.local, parts.domain, hashPassword(o.password), String(o.name ?? '').slice(0, 80), Math.max(0, Math.floor(o.quota)), Date.now(),
      );
      return this.mailbox(address)!;
    });
  }

  checkPassword(address: string, password: string): boolean {
    const r = this.get<{ password: string }>('SELECT password FROM mailboxes WHERE address = ? AND active = 1', address.toLowerCase());
    return !!r && verifyPassword(password, r.password);
  }

  setPassword(address: string, password: string) {
    if (password.length < 8) throw new DirectoryError('Choose a password of at least 8 characters.');
    const r = this.run('UPDATE mailboxes SET password = ? WHERE address = ?', hashPassword(password), address.toLowerCase());
    if (!Number(r.changes)) throw new DirectoryError(`There is no mailbox ${address}.`);
  }

  setQuota(address: string, bytes: number) {
    this.run('UPDATE mailboxes SET quota = ? WHERE address = ?', Math.max(0, Math.floor(bytes)), address.toLowerCase());
  }

  setName(address: string, name: string) {
    this.run('UPDATE mailboxes SET name = ? WHERE address = ?', name.slice(0, 80), address.toLowerCase());
  }

  /* An inactive mailbox can't sign in or receive mail; its messages stay on disk. */
  setActive(address: string, active: boolean) {
    this.run('UPDATE mailboxes SET active = ? WHERE address = ?', active ? 1 : 0, address.toLowerCase());
  }

  /* Removes the mailbox from the directory, with its extra addresses and domains. Its stored mail stays on disk. */
  deleteMailbox(address: string) {
    const a = address.toLowerCase();
    this.releaseDomains(a);
    this.tx(() => {
      this.run('DELETE FROM aliases WHERE mailbox = ?', a);
      this.run('DELETE FROM mailboxes WHERE address = ?', a);
    });
  }

  /* Two-factor sign-in on or off: when on, the mailbox password no longer works in mail apps (Dovecot's first passdb). */
  setMfa(address: string, on: boolean) {
    this.run('UPDATE mailboxes SET mfa = ? WHERE address = ?', on ? 1 : 0, address.toLowerCase());
  }

  /* ---------- app passwords ---------- */
  /* Makes one. The password itself is returned here only, once. */
  createAppPassword(mailbox: string, name: string, kind: 'app' | 'mboux' = 'app'): AppPasswordRow & { password: string } {
    const m = mailbox.toLowerCase();
    if (!this.mailbox(m)) throw new DirectoryError(`There is no mailbox ${mailbox}.`);
    const label = String(name).trim().slice(0, 60) || (kind === 'mboux' ? 'Mboux' : 'Mail app');
    if (kind === 'app' && this.appPasswords(m, 'app').length >= 50) throw new DirectoryError('You can have up to 50 app passwords. Revoke one you no longer use first.');
    const password = newAppPassword();
    const id = crypto.randomBytes(9).toString('base64url');
    const created = Date.now();
    this.run(
      'INSERT INTO app_passwords (id, mailbox, name, kind, hash, hash_plain, created) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, m, label, kind, sha256(password), sha256(password.replace(/-/g, '')), created,
    );
    return { id, mailbox: m, name: label, kind, created, password };
  }

  appPasswords(mailbox: string, kind?: 'app' | 'mboux'): AppPasswordRow[] {
    const m = mailbox.toLowerCase();
    return kind
      ? this.all<AppPasswordRow>('SELECT id, mailbox, name, kind, created FROM app_passwords WHERE mailbox = ? AND kind = ? ORDER BY created', m, kind)
      : this.all<AppPasswordRow>('SELECT id, mailbox, name, kind, created FROM app_passwords WHERE mailbox = ? ORDER BY created', m);
  }

  revokeAppPassword(mailbox: string, id: string): boolean {
    return Number(this.run('DELETE FROM app_passwords WHERE mailbox = ? AND id = ?', mailbox.toLowerCase(), id).changes) > 0;
  }

  revokeAppPasswords(mailbox: string, kind: 'app' | 'mboux'): number {
    return Number(this.run('DELETE FROM app_passwords WHERE mailbox = ? AND kind = ?', mailbox.toLowerCase(), kind).changes);
  }

  /* Whether `password` is one of the mailbox's app passwords (typed with or without its dashes). */
  checkAppPassword(mailbox: string, password: string): boolean {
    const h = sha256(password);
    return !!this.get('SELECT 1 FROM app_passwords WHERE mailbox = ? AND (hash = ? OR hash_plain = ?)', mailbox.toLowerCase(), h, h);
  }

  /* ---------- extra addresses ---------- */
  aliasesOf(mailbox: string, kind?: AliasKind): AliasRow[] {
    return kind
      ? this.all<AliasRow>('SELECT address, mailbox, kind, active FROM aliases WHERE mailbox = ? AND kind = ? ORDER BY address', mailbox.toLowerCase(), kind)
      : this.all<AliasRow>('SELECT address, mailbox, kind, active FROM aliases WHERE mailbox = ? ORDER BY kind, address', mailbox.toLowerCase());
  }

  /* Makes a mailbox's addresses of one kind exactly `wanted`. Addresses someone else has are left out and returned. */
  syncAliases(mailbox: string, kind: Exclude<AliasKind, 'system'>, wanted: { address: string; active: boolean }[]): { taken: string[]; invalid: string[] } {
    const owner = mailbox.toLowerCase();
    const taken: string[] = [];
    const invalid: string[] = [];
    this.tx(() => {
      const want = new Map<string, boolean>();
      for (const w of wanted) {
        const parts = splitAddress(w.address);
        if (!parts || RESERVED.has(parts.local)) {
          invalid.push(w.address);
          continue;
        }
        want.set(`${parts.local}@${parts.domain}`, !!w.active);
      }
      for (const r of this.aliasesOf(owner, kind)) if (!want.has(r.address)) this.run('DELETE FROM aliases WHERE address = ?', r.address);
      for (const [address, active] of want) {
        const r = this.get<{ mailbox: string; kind: string }>('SELECT mailbox, kind FROM aliases WHERE address = ?', address);
        if (r && (r.mailbox !== owner || r.kind !== kind)) {
          taken.push(address);
          continue;
        }
        if (!r && this.mailbox(address)) {
          taken.push(address);
          continue;
        }
        if (r) this.run('UPDATE aliases SET active = ? WHERE address = ?', active ? 1 : 0, address);
        else this.run('INSERT INTO aliases (address, mailbox, kind, active, created) VALUES (?, ?, ?, ?, ?)', address, owner, kind, active ? 1 : 0, Date.now());
      }
    });
    return { taken, invalid };
  }

  /* postmaster@, abuse@ and the other role addresses of a domain go to one mailbox (RFC 2142, RFC 5321 §4.5.1). */
  setRoleAddresses(domain: string, mailbox: string) {
    const to = mailbox.toLowerCase();
    if (!this.mailbox(to)) throw new DirectoryError(`There is no mailbox ${mailbox}.`);
    this.tx(() => {
      for (const role of ['postmaster', 'abuse', 'hostmaster', 'webmaster', 'security', 'dmarc', 'tls-reports']) {
        const a = `${role}@${domain.toLowerCase()}`;
        if (this.mailbox(a)) continue;
        this.run(
          "INSERT INTO aliases (address, mailbox, kind, active, created) VALUES (?, ?, 'system', 1, ?) ON CONFLICT (address) DO UPDATE SET mailbox = excluded.mailbox, kind = 'system', active = 1",
          a, to, Date.now(),
        );
      }
    });
  }

  /* The mailbox that receives mail sent to `address` (itself, or the one an alias points at), and may send as it.
     Like Postfix's queries, an address at a domain that isn't switched on (an unverified custom domain) has none. */
  ownerOf(address: string): string | null {
    const a = address.toLowerCase();
    if (this.get('SELECT 1 FROM mailboxes WHERE address = ? AND active = 1', a)) return a;
    return (
      this.get<{ mailbox: string }>(
        "SELECT a.mailbox FROM aliases a JOIN domains d ON d.name = substr(a.address, instr(a.address, '@') + 1) WHERE a.address = ? AND a.active = 1 AND d.active = 1",
        a,
      )?.mailbox ?? null
    );
  }

  /* Every address a mailbox receives at and may send from. */
  addressesOf(mailbox: string): string[] {
    const a = mailbox.toLowerCase();
    return [
      a,
      ...this.all<{ address: string }>(
        "SELECT a.address FROM aliases a JOIN domains d ON d.name = substr(a.address, instr(a.address, '@') + 1) WHERE a.mailbox = ? AND a.active = 1 AND a.kind != 'system' AND d.active = 1 ORDER BY a.address",
        a,
      ).map((r) => r.address),
    ];
  }
}

const likeEscape = (s: string) => s.replace(/[%_\\]/g, (c) => '\\' + c);
