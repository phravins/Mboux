/* Password hashes Dovecot can check: SHA-512 crypt ($6$), as specified by Ulrich Drepper
   (https://www.akkadia.org/drepper/SHA-crypt.txt). Node has no crypt(3), so it's done here with node:crypto.
   Stored as "{SHA512-CRYPT}$6$rounds=N$salt$hash", Dovecot's own format. */
import crypto from 'node:crypto';

const ITOA64 = './0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const DEFAULT_ROUNDS = 5000;
export const ROUNDS = 50_000;

const sha512 = (...parts: Buffer[]) => {
  const h = crypto.createHash('sha512');
  for (const p of parts) h.update(p);
  return h.digest();
};

/* A buffer made of `src` repeated until it is `len` bytes long. */
function repeatTo(src: Buffer, len: number) {
  const out = Buffer.alloc(len);
  for (let i = 0; i < len; i += src.length) src.copy(out, i, 0, Math.min(src.length, len - i));
  return out;
}

function encode(c: Buffer) {
  let out = '';
  const b64 = (b2: number, b1: number, b0: number, n: number) => {
    let w = (b2 << 16) | (b1 << 8) | b0;
    for (let i = 0; i < n; i++, w >>= 6) out += ITOA64[w & 0x3f];
  };
  // The spec's byte order: 21 groups of three, rotating, then the last byte on its own.
  for (let k = 0; k < 21; k++) {
    const g = [k, k + 21, k + 42];
    const r = k % 3;
    const [x, y, z] = [g[r], g[(r + 1) % 3], g[(r + 2) % 3]];
    b64(c[x], c[y], c[z], 4);
  }
  b64(0, 0, c[63], 2);
  return out;
}

export function sha512Crypt(password: string, salt: string, rounds = DEFAULT_ROUNDS, showRounds = rounds !== DEFAULT_ROUNDS): string {
  const key = Buffer.from(password, 'utf8');
  const s = Buffer.from(salt.slice(0, 16), 'utf8');
  const n = Math.min(999_999_999, Math.max(1000, Math.floor(rounds)));

  const b = sha512(key, s, key);
  const a = crypto.createHash('sha512').update(key).update(s);
  let i = key.length;
  for (; i > 64; i -= 64) a.update(b);
  a.update(b.subarray(0, i));
  for (i = key.length; i > 0; i >>= 1) a.update(i & 1 ? b : key);
  let c = a.digest();

  const dp = crypto.createHash('sha512');
  for (i = 0; i < key.length; i++) dp.update(key);
  const p = repeatTo(dp.digest(), key.length);

  const ds = crypto.createHash('sha512');
  for (i = 0; i < 16 + c[0]; i++) ds.update(s);
  const sb = repeatTo(ds.digest(), s.length);

  for (let r = 0; r < n; r++) {
    const h = crypto.createHash('sha512');
    h.update(r & 1 ? p : c);
    if (r % 3) h.update(sb);
    if (r % 7) h.update(p);
    h.update(r & 1 ? c : p);
    c = h.digest();
  }
  return `$6$${showRounds ? `rounds=${n}$` : ''}${s.toString('utf8')}$${encode(c)}`;
}

function randomSalt(len = 16) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (const x of bytes) out += ITOA64[x & 0x3f];
  return out;
}

/* A new hash for a password, in the form Dovecot reads from the directory. */
export function hashPassword(password: string, rounds = ROUNDS): string {
  return `{SHA512-CRYPT}${sha512Crypt(password, randomSalt(), rounds, true)}`;
}

/* Checks a password against a stored "{SHA512-CRYPT}$6$…" hash. */
export function verifyPassword(password: string, stored: string): boolean {
  const h = stored.replace(/^\{SHA512-CRYPT\}/, '');
  const m = h.match(/^\$6\$(?:rounds=(\d+)\$)?([^$]{0,16})\$[./0-9A-Za-z]{86}$/);
  if (!m) return false;
  const again = sha512Crypt(password, m[2], m[1] ? Number(m[1]) : DEFAULT_ROUNDS, !!m[1]);
  const x = Buffer.from(again);
  const y = Buffer.from(h);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
