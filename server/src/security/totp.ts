/* One-time codes from an authenticator app: TOTP (RFC 6238) with HMAC-SHA1, 6 digits, 30 seconds, as Google
   Authenticator, Microsoft Authenticator, 1Password, Apple Passwords and the others expect. */
import crypto from 'node:crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const PERIOD = 30;

export function base32(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function fromBase32(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, '');
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('Not a base32 key.');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/* A new secret: 160 random bits, as RFC 4226 recommends. */
export const newTotpSecret = () => base32(crypto.randomBytes(20));

export const stepAt = (ms = Date.now()) => Math.floor(ms / 1000 / PERIOD);

export function totpAt(secret: string, step: number, digits = 6): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', fromBase32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 10 ** digits).padStart(digits, '0');
}

/* The time step a code belongs to, if it is right for now (or one step either side, for clocks a little out) and
   newer than `after` (the last one used, so a code is never accepted twice). */
export function matchTotp(secret: string, code: string, after: number, now = Date.now()): number | null {
  const c = String(code).replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const s = stepAt(now);
  for (const step of [s - 1, s, s + 1]) {
    if (step <= after) continue;
    if (crypto.timingSafeEqual(Buffer.from(totpAt(secret, step)), Buffer.from(c))) return step;
  }
  return null;
}

/* What authenticator apps read (from a QR code, or a link on a phone). */
export const otpauthUri = (issuer: string, account: string, secret: string) =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${PERIOD}`;

/* Recovery codes, for when the phone is lost: 10 of them, each "xxxx-xxxx", each usable once. */
const RC = 'abcdefghjkmnpqrstuvwxyz23456789';
export function newRecoveryCodes(n = 10): string[] {
  return Array.from({ length: n }, () => {
    let s = '';
    for (let i = 0; i < 8; i++) s += RC[crypto.randomInt(RC.length)];
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  });
}
export const normaliseRecovery = (code: string) => String(code).toLowerCase().replace(/[^a-z0-9]/g, '');
