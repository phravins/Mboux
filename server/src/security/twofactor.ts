/* Two-factor sign-in for a Mboux user: once on, signing in (with a password or with Google/Microsoft) also needs a
   code from an authenticator app, or one of the recovery codes. The secret is kept encrypted (vault.ts); recovery
   codes only as hashes. */
import crypto from 'node:crypto';
import type { DB } from '../db';
import { seal, open } from '../vault';
import { matchTotp, newRecoveryCodes, newTotpSecret, normaliseRecovery, otpauthUri, stepAt } from './totp';

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const MAX_FAILURES = 10;
const FAILURE_WINDOW = 15 * 60_000;

interface Row {
  totp: string | null;
  pending: string | null;
  last_step: number;
  recovery: string;
}

export class TwoFactor {
  /* Wrong codes per user, to stop guessing (on top of the per-address rate limit). */
  private failures = new Map<string, { n: number; since: number }>();

  constructor(private readonly db: DB) {
    db.sql.exec(`CREATE TABLE IF NOT EXISTS user_security (
      user_id   TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      totp      TEXT,
      pending   TEXT,
      last_step INTEGER NOT NULL DEFAULT 0,
      recovery  TEXT NOT NULL DEFAULT '[]'
    )`);
  }

  private row(userId: string): Row | undefined {
    return this.db.get<Row>('SELECT totp, pending, last_step, recovery FROM user_security WHERE user_id = ?', userId);
  }

  enabled(userId: string): boolean {
    return !!this.row(userId)?.totp;
  }

  status(userId: string) {
    const r = this.row(userId);
    return { enabled: !!r?.totp, recoveryCodesLeft: r?.totp ? (JSON.parse(r.recovery) as string[]).length : 0 };
  }

  /* Step 1 of turning it on: a new secret for the authenticator app. Not in force until confirm(). */
  begin(userId: string, account: string): { secret: string; uri: string } {
    const secret = newTotpSecret();
    this.db.run(
      'INSERT INTO user_security (user_id, pending) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET pending = excluded.pending',
      userId, seal({ totp: secret }),
    );
    return { secret, uri: otpauthUri('Mboux Mail', account, secret) };
  }

  /* Step 2: the first code from the app proves it was set up right. Returns the recovery codes (shown once). */
  confirm(userId: string, code: string): string[] | null {
    const r = this.row(userId);
    if (!r?.pending || this.lockedOut(userId)) return null;
    const secret = open(r.pending).totp!;
    const step = matchTotp(secret, code, 0);
    if (step === null) return this.failed(userId), null;
    const codes = newRecoveryCodes();
    this.db.run(
      'UPDATE user_security SET totp = ?, pending = NULL, last_step = ?, recovery = ? WHERE user_id = ?',
      r.pending, step, JSON.stringify(codes.map((c) => sha256(normaliseRecovery(c)))), userId,
    );
    this.failures.delete(userId);
    return codes;
  }

  /* A code at sign-in (or to change these settings): an authenticator code, or a recovery code (used up). */
  check(userId: string, code: string): boolean {
    const r = this.row(userId);
    if (!r?.totp) return true;
    if (!code || this.lockedOut(userId)) return false;
    const step = matchTotp(open(r.totp).totp!, code, r.last_step);
    if (step !== null) {
      // Only the newest code counts: two sign-ins can't use the same one.
      const ok = Number(this.db.run('UPDATE user_security SET last_step = ? WHERE user_id = ? AND last_step < ?', step, userId, step).changes) > 0;
      if (ok) this.failures.delete(userId);
      return ok;
    }
    const left = JSON.parse(r.recovery) as string[];
    const h = sha256(normaliseRecovery(code));
    if (normaliseRecovery(code).length === 8 && left.includes(h)) {
      this.db.run('UPDATE user_security SET recovery = ? WHERE user_id = ?', JSON.stringify(left.filter((x) => x !== h)), userId);
      this.failures.delete(userId);
      return true;
    }
    this.failed(userId);
    return false;
  }

  newRecoveryCodes(userId: string): string[] {
    const codes = newRecoveryCodes();
    this.db.run('UPDATE user_security SET recovery = ? WHERE user_id = ?', JSON.stringify(codes.map((c) => sha256(normaliseRecovery(c)))), userId);
    return codes;
  }

  disable(userId: string) {
    this.db.run('DELETE FROM user_security WHERE user_id = ?', userId);
    this.failures.delete(userId);
  }

  private lockedOut(userId: string) {
    const f = this.failures.get(userId);
    if (f && Date.now() - f.since > FAILURE_WINDOW) this.failures.delete(userId);
    return (this.failures.get(userId)?.n ?? 0) >= MAX_FAILURES;
  }

  private failed(userId: string) {
    const f = this.failures.get(userId);
    if (!f || Date.now() - f.since > FAILURE_WINDOW) this.failures.set(userId, { n: 1, since: Date.now() });
    else f.n++;
  }

  /* For tests and the clock: the current step. */
  static step = stepAt;
}
