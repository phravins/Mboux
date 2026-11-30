/* Keeps account passwords and OAuth tokens encrypted at rest (AES-256-GCM).
   The key comes from MBOUX_SECRET, or from DATA_DIR/secret.key, which is created on first run. */
import crypto from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface Secret {
  password?: string;
  refreshToken?: string;
  /* A two-factor secret (security/twofactor.ts). */
  totp?: string;
}

let key: Buffer | null = null;

export function initVault(dataDir: string) {
  const fromEnv = process.env.MBOUX_SECRET;
  if (fromEnv) {
    key = crypto.createHash('sha256').update(fromEnv).digest();
    return;
  }
  const file = path.join(dataDir, 'secret.key');
  if (!existsSync(file)) {
    writeFileSync(file, crypto.randomBytes(32).toString('base64'), { mode: 0o600 });
    console.warn(`MBOUX_SECRET is not set; created ${file}. Keep it safe: without it, saved account passwords cannot be read.`);
  }
  key = crypto.createHash('sha256').update(readFileSync(file, 'utf8').trim()).digest();
}

function k() {
  if (!key) throw new Error('vault not initialised');
  return key;
}

export function seal(secret: Secret): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', k(), iv);
  const body = Buffer.concat([c.update(JSON.stringify(secret), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), body.toString('base64')].join('.');
}

export function open(sealed: string): Secret {
  const [v, iv, tag, body] = sealed.split('.');
  if (v !== 'v1') throw new Error('Unknown secret format.');
  const d = crypto.createDecipheriv('aes-256-gcm', k(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(body, 'base64')), d.final()]).toString('utf8')) as Secret;
}

/* A short signature, for links that must work without a sign-in token (pictures inside an HTML message). */
export function sign(text: string): string {
  return crypto.createHmac('sha256', k()).update(`link:${text}`).digest('base64url').slice(0, 32);
}

export function signedOk(text: string, sig: string): boolean {
  const want = Buffer.from(sign(text));
  const got = Buffer.from(String(sig));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}
