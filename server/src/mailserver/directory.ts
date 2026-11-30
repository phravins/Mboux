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

const SCHEMA = `
PRAGMA journal_mode = DELETE;
PRAGMA foreign_keys = ON;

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
  created: number;
}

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

export class Directory {
  readonly sql: DatabaseSync;

  constructor(readonly file: string) {
    mkdirSync(path.dirname(file), { recursive: true });
    const fresh = !existsSync(file);
    this.sql = new DatabaseSync(file);
    this.sql.exec('PRAGMA busy_timeout = 5000;');
    this.sql.exec(SCHEMA);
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

  /* Someone adds their own domain. It receives nothing until setDomainActive(…, true) after a DNS check. */
  claimDomain(name: string, owner: string): DomainRow {
    const d = name.toLowerCase();
    const had = this.domain(d);
    if (had && (had.kind !== 'custom' || had.owner?.toLowerCase() !== owner.toLowerCase()))
      throw new DirectoryError(`${d} is already used by another account on this server.`);
    if (!had)
      this.run(
        'INSERT INTO domains (name, kind, owner, active, token, created) VALUES (?, ?, ?, 0, ?, ?)',
        d, 'custom', owner.toLowerCase(), crypto.randomBytes(12).toString('hex'), Date.now(),
      );
    return this.domain(d)!;
  }

  setDomainActive(name: string, active: boolean) {
    this.run('UPDATE domains SET active = ?, checked = ? WHERE name = ?', active ? 1 : 0, Date.now(), name.toLowerCase());
  }

  /* Removes a person's custom domains (all of them, all but `keep`, or only `only`) and the addresses at them. */
  releaseDomains(owner: string, keep?: string, only?: string) {
    this.tx(() => {
      for (const d of this.all<{ name: string }>("SELECT name FROM domains WHERE kind = 'custom' AND owner = ?", owner.toLowerCase())) {
        if (keep && d.name === keep.toLowerCase()) continue;
        if (only && d.name !== only.toLowerCase()) continue;
        this.run("DELETE FROM aliases WHERE kind = 'domain' AND address LIKE ? ESCAPE '\\'", `%@${likeEscape(d.name)}`);
        this.run('DELETE FROM domains WHERE name = ?', d.name);
      }
    });
  }

  ownedDomain(owner: string): DomainRow | null {
    return this.get<DomainRow>("SELECT name, kind, owner, active, token, checked FROM domains WHERE kind = 'custom' AND owner = ? LIMIT 1", owner.toLowerCase()) ?? null;
  }

  /* ---------- mailboxes ---------- */
  mailbox(address: string): MailboxRow | null {
    return this.get<MailboxRow>('SELECT address, local, domain, name, quota, active, created FROM mailboxes WHERE address = ?', address.toLowerCase()) ?? null;
  }

  mailboxes(): MailboxRow[] {
    return this.all<MailboxRow>('SELECT address, local, domain, name, quota, active, created FROM mailboxes ORDER BY address');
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
