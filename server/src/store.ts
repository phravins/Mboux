/* Users, sessions, connected accounts and each user's app settings. */
import { DB, newId, sha256 } from './db';
import { HttpError } from './http';
import { seal, open, type Secret } from './vault';
import { accountColor, type AccountConfig } from './accounts/providers';
import { defaultProfile, defaultSettings } from '../../src/mail/seed';
import type { AccountStatus, AccountSummary, Person, Profile, Provider, Settings } from '../../src/mail/types';

export interface Account {
  id: string;
  userId: string;
  email: string;
  name: string;
  provider: Provider;
  config: AccountConfig;
  status: AccountStatus;
  error: string | null;
  color: string;
  position: number;
}

export interface UserState {
  settings: Settings;
  profile: Profile;
  vips: string[];
}

interface AccountRow {
  id: string;
  user_id: string;
  email: string;
  name: string;
  provider: string;
  config: string;
  status: string;
  error: string | null;
  color: string;
  position: number;
}

const toAccount = (r: AccountRow): Account => ({
  id: r.id,
  userId: r.user_id,
  email: r.email,
  name: r.name,
  provider: r.provider as Provider,
  config: JSON.parse(r.config),
  status: r.status as AccountStatus,
  error: r.error,
  color: r.color,
  position: r.position,
});

export const summary = (a: Account): AccountSummary => ({
  id: a.id,
  email: a.email,
  name: a.name,
  provider: a.provider,
  status: a.status,
  ...(a.error ? { error: a.error } : {}),
  color: a.color,
});

export class Store {
  constructor(readonly db: DB) {}

  /* ---------- accounts ---------- */
  account(id: string): Account | null {
    const r = this.db.get<AccountRow>('SELECT * FROM accounts WHERE id = ?', id);
    return r ? toAccount(r) : null;
  }

  accountByEmail(email: string): Account | null {
    const r = this.db.get<AccountRow>('SELECT * FROM accounts WHERE email = ?', email.toLowerCase());
    return r ? toAccount(r) : null;
  }

  accountsOf(userId: string): Account[] {
    return this.db.all<AccountRow>('SELECT * FROM accounts WHERE user_id = ? ORDER BY position, created', userId).map(toAccount);
  }

  allAccounts(): Account[] {
    return this.db.all<AccountRow>('SELECT * FROM accounts ORDER BY created').map(toAccount);
  }

  secret(accountId: string): Secret {
    const r = this.db.get<{ secret: string }>('SELECT secret FROM accounts WHERE id = ?', accountId);
    return r ? open(r.secret) : {};
  }

  setSecret(accountId: string, s: Secret) {
    this.db.run('UPDATE accounts SET secret = ? WHERE id = ?', seal(s), accountId);
  }

  addAccount(userId: string, a: { email: string; name: string; provider: Provider; config: AccountConfig; secret: Secret }): Account {
    const n = this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM accounts WHERE user_id = ?', userId)?.n ?? 0;
    const id = newId(8);
    this.db.run(
      'INSERT INTO accounts (id, user_id, email, name, provider, config, secret, status, color, position, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, userId, a.email.toLowerCase(), a.name, a.provider, JSON.stringify(a.config), seal(a.secret), 'connecting', accountColor(n), n, Date.now(),
    );
    return this.account(id)!;
  }

  updateAccount(id: string, patch: { name?: string; config?: AccountConfig; secret?: Secret }) {
    if (patch.name !== undefined) this.db.run('UPDATE accounts SET name = ? WHERE id = ?', patch.name.slice(0, 80), id);
    if (patch.config) this.db.run('UPDATE accounts SET config = ? WHERE id = ?', JSON.stringify(patch.config), id);
    if (patch.secret) this.setSecret(id, patch.secret);
  }

  setStatus(id: string, status: AccountStatus, error: string | null = null) {
    this.db.run('UPDATE accounts SET status = ?, error = ? WHERE id = ?', status, error, id);
  }

  removeAccount(id: string) {
    this.db.run('DELETE FROM accounts WHERE id = ?', id);
  }

  /* ---------- users ---------- */
  createUser(name: string): string {
    const id = newId(8);
    this.db.run('INSERT INTO users (id, name, created, state) VALUES (?, ?, ?, ?)', id, name.slice(0, 80), Date.now(), '{}');
    return id;
  }

  deleteUserIfEmpty(userId: string) {
    const left = this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM accounts WHERE user_id = ?', userId)?.n ?? 0;
    if (!left) this.db.run('DELETE FROM users WHERE id = ?', userId);
  }

  /* Who the user is, as the app shows them: their first account's address and their name. */
  person(userId: string): Person {
    const u = this.db.get<{ name: string }>('SELECT name FROM users WHERE id = ?', userId);
    const first = this.accountsOf(userId)[0];
    return { email: first?.email ?? '', name: u?.name || first?.name || '' };
  }

  userState(userId: string): UserState {
    const me = this.person(userId);
    const raw = this.db.get<{ state: string }>('SELECT state FROM users WHERE id = ?', userId)?.state ?? '{}';
    const s = JSON.parse(raw) as Partial<UserState>;
    return {
      settings: { ...defaultSettings(), ...(s.settings ?? {}) },
      profile: { ...defaultProfile(me), ...(s.profile ?? {}) },
      vips: s.vips ?? [],
    };
  }

  saveUserState(userId: string, s: UserState) {
    this.db.run('UPDATE users SET state = ? WHERE id = ?', JSON.stringify(s), userId);
    const full = `${s.profile.firstName} ${s.profile.lastName}`.trim();
    if (full) this.db.run('UPDATE users SET name = ? WHERE id = ?', full.slice(0, 80), userId);
  }

  /* ---------- sessions ---------- */
  createSession(userId: string, userAgent: string) {
    const token = newId(32);
    this.db.run(
      'INSERT INTO sessions (hash, id, user_id, created, last_seen, user_agent) VALUES (?, ?, ?, ?, ?, ?)',
      sha256(token), newId(8), userId, Date.now(), Date.now(), userAgent.slice(0, 300),
    );
    return token;
  }

  userFor(token: string | undefined): string | null {
    if (!token) return null;
    const h = sha256(token);
    const s = this.db.get<{ user_id: string; last_seen: number }>('SELECT user_id, last_seen FROM sessions WHERE hash = ?', h);
    if (!s) return null;
    if (Date.now() - s.last_seen > 60_000) this.db.run('UPDATE sessions SET last_seen = ? WHERE hash = ?', Date.now(), h);
    return s.user_id;
  }

  endSession(token: string) {
    this.db.run('DELETE FROM sessions WHERE hash = ?', sha256(token));
  }

  listSessions(token: string) {
    const h = sha256(token);
    const mine = this.db.get<{ user_id: string }>('SELECT user_id FROM sessions WHERE hash = ?', h);
    if (!mine) throw new HttpError(401, 'Please sign in again.');
    return this.db
      .all<{ hash: string; id: string; user_agent: string; created: number; last_seen: number }>('SELECT * FROM sessions WHERE user_id = ? ORDER BY last_seen DESC', mine.user_id)
      .map((r) => ({ id: r.id, current: r.hash === h, userAgent: r.user_agent, created: r.created, lastSeen: r.last_seen }))
      .sort((a, b) => Number(b.current) - Number(a.current));
  }

  endSessions(token: string, id: string | null) {
    const h = sha256(token);
    const mine = this.db.get<{ user_id: string }>('SELECT user_id FROM sessions WHERE hash = ?', h);
    if (!mine) throw new HttpError(401, 'Please sign in again.');
    const r = id
      ? this.db.run('DELETE FROM sessions WHERE user_id = ? AND hash != ? AND id = ?', mine.user_id, h, id)
      : this.db.run('DELETE FROM sessions WHERE user_id = ? AND hash != ?', mine.user_id, h);
    return Number(r.changes);
  }

  stats() {
    const n = (q: string) => this.db.get<{ n: number }>(q)?.n ?? 0;
    return { users: n('SELECT COUNT(*) AS n FROM users'), accounts: n('SELECT COUNT(*) AS n FROM accounts'), cachedMessages: n('SELECT COUNT(*) AS n FROM messages') };
  }
}
