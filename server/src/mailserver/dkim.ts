/* DKIM keys, one per domain. Rspamd signs outgoing mail with them (rspamd/local.d/dkim_signing.conf reads
   <dir>/<domain>.<selector>.key), and the public half goes in the domain's DNS so receivers can check it. */
import crypto from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface DkimRecord {
  /* DNS name, e.g. sig1._domainkey.example.com */
  name: string;
  /* TXT value. It is longer than 255 characters, so DNS needs it split into several strings, which most providers do for you. */
  value: string;
}

const keyFile = (dir: string, domain: string, selector: string) => path.join(dir, `${domain.toLowerCase()}.${selector}.key`);

/* Makes the domain's key if it has none yet, and returns its DNS record. */
export function ensureDkimKey(dir: string, domain: string, selector: string): DkimRecord {
  mkdirSync(dir, { recursive: true });
  const file = keyFile(dir, domain, selector);
  if (!existsSync(file)) {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const tmp = `${file}.${process.pid}.tmp`;
    // Readable by Rspamd's group only.
    writeFileSync(tmp, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o640 });
    renameSync(tmp, file);
  }
  return dkimRecord(dir, domain, selector)!;
}

export function dkimRecord(dir: string, domain: string, selector: string): DkimRecord | null {
  const file = keyFile(dir, domain, selector);
  if (!existsSync(file)) return null;
  const pub = crypto.createPublicKey(readFileSync(file, 'utf8')).export({ type: 'spki', format: 'der' }).toString('base64');
  return { name: `${selector}._domainkey.${domain.toLowerCase()}`, value: `v=DKIM1; k=rsa; p=${pub}` };
}
