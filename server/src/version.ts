/* Mboux's version: the "version" in package.json, which is the one place it is set (scripts/release.mjs changes it).
   package.json sits four folders up from this file, both in the repository (server/dist/server/src/) and in the
   Docker image (/app). */
import { readFileSync } from 'node:fs';
import path from 'node:path';

function read(): string {
  try {
    const pkg = JSON.parse(readFileSync(path.join(__dirname, '../../../../package.json'), 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

export const VERSION = read();
