/* Backing up and restoring a Mboux server. With Docker (see the "backup" service in compose.yaml):

     docker compose run --rm backup create [--without-mail] [--keep N]
     docker compose run --rm backup list
     docker compose run --rm backup verify <file>
     docker compose stop && docker compose run --rm backup restore <file> && docker compose up -d

   A backup is one .tar.gz file holding:
     data/mboux.db         Mboux's database (accounts, settings, the mail cache), as a consistent snapshot
     data/secret.key       the key Mboux's saved passwords are encrypted with (unless MBOUX_SECRET is used)
     data/uploads/         attachments waiting to be sent
     directory/            the mail directory (mailboxes, addresses, password hashes, app passwords), a snapshot
     dkim/                 the DKIM signing keys
     vmail/                every mailbox's mail, folders and filters (the search indexes are left out: Dovecot
                           rebuilds them)
     redis/dump.rdb        what Rspamd has learned about spam
     manifest.json         what's inside, made by which version, and checksums
   The databases are copied with SQLite's VACUUM INTO, so a backup can be made while everything runs. */
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline/promises';
import { DatabaseSync } from 'node:sqlite';
import { VERSION } from '../version';
import { MIGRATIONS } from '../db';
import { DIRECTORY_MIGRATIONS } from '../mailserver/directory';

const FORMAT = 1;
const NAME = /^mboux-backup-.+\.tar\.gz$/;

const mailData = process.env.MAIL_DATA_DIR || '/var/lib/mboux';
const P = {
  backups: process.env.BACKUP_DIR || '/backups',
  data: process.env.DATA_DIR || '/data',
  directoryFile: process.env.MAIL_DIRECTORY || path.join(mailData, 'directory', 'directory.db'),
  dkim: process.env.MAIL_DKIM_DIR || path.join(mailData, 'dkim'),
  vmail: process.env.VMAIL_DIR || '/var/vmail',
  redis: process.env.REDIS_DIR || '/redis',
};
/* Services that must be stopped before a restore (host:port on the Compose network). */
const RUNNING_CHECK = (process.env.BACKUP_STOPPED_CHECK ?? 'mboux:8787 dovecot:24 postfix:25 redis:6379').split(/\s+/).filter(Boolean);

interface Manifest {
  format: number;
  mboux: string;
  created: string;
  databases: Record<string, number>;
  parts: string[];
  secretKey: boolean;
  checksums: Record<string, string>;
}

class Fail extends Error {}
const fail = (msg: string): never => {
  throw new Fail(msg);
};
const exists = (p: string) => fs.existsSync(p);
const rel = (abs: string) => path.resolve(abs).replace(/^\/+/, '');
// GNU tar's --transform takes a sed expression: escape what a basic regular expression treats specially.
const bre = (s: string) => s.replace(/[.[\]*^$\\]/g, '\\$&');
const sha256File = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const human = (n: number) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.ceil(n / 1e3)} KB`);

/* A consistent copy of a live SQLite database, owned and protected like the original. */
function snapshot(src: string, dest: string): number {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const db = new DatabaseSync(src);
  try {
    db.exec('PRAGMA busy_timeout = 10000');
    db.prepare('VACUUM INTO ?').run(dest);
    const v = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    keepOwner(src, dest);
    return Number(v);
  } finally {
    db.close();
    // Opening it as root may have created its -wal and -shm files; Mboux, not root, must be able to open them.
    for (const f of [`${src}-wal`, `${src}-shm`]) if (exists(f)) keepOwner(src, f);
  }
}
function keepOwner(src: string, dest: string) {
  const st = fs.statSync(src);
  fs.chmodSync(dest, st.mode & 0o7777);
  if (process.getuid?.() === 0) fs.chownSync(dest, st.uid, st.gid);
}

function tar(args: string[], what: string) {
  const r = spawnSync('tar', args, { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
  // 1: files changed while they were read (new mail arriving): normal for a backup of a running server.
  if (r.status !== 0 && !(r.status === 1 && args[0] === '-czf'))
    fail(`${what} failed (tar exit ${r.status}): ${(r.stderr || r.error?.message || '').trim().slice(0, 500)}`);
}

function readManifest(file: string): Manifest {
  const r = spawnSync('tar', ['-xzOf', file, '--occurrence=1', 'manifest.json'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) fail(`${path.basename(file)} isn't a Mboux backup (no manifest.json in it).`);
  const m = JSON.parse(r.stdout) as Manifest;
  if (m.format !== FORMAT) fail(`${path.basename(file)} is in backup format ${m.format}; this version of Mboux reads format ${FORMAT}.`);
  return m;
}

function backupFile(arg: string | undefined): string {
  if (!arg) fail('Name the backup file (see: list).');
  const file = arg!.includes('/') ? path.resolve(arg!) : path.join(P.backups, arg!);
  if (!exists(file)) fail(`There is no ${file}.`);
  return file;
}

/* ---------- create ---------- */
function create(opts: { withoutMail: boolean; keep: number | null }) {
  fs.mkdirSync(P.backups, { recursive: true });
  const stamp = new Date().toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-');
  const name = `mboux-backup-${VERSION}-${stamp}.tar.gz`;
  const staging = fs.mkdtempSync(path.join(P.backups, '.staging-'));
  const partial = path.join(P.backups, `.${name}.partial`);
  try {
    const m: Manifest = { format: FORMAT, mboux: VERSION, created: new Date().toISOString(), databases: {}, parts: [], secretKey: false, checksums: {} };
    const members: string[] = [];
    const transforms: string[] = [`s,^${bre(rel(staging))}/,,S`];

    const dbFile = path.join(P.data, 'mboux.db');
    if (exists(dbFile)) {
      m.databases['mboux.db'] = snapshot(dbFile, path.join(staging, 'data', 'mboux.db'));
      m.checksums['data/mboux.db'] = sha256File(path.join(staging, 'data', 'mboux.db'));
      m.parts.push('data');
    }
    const key = path.join(P.data, 'secret.key');
    if (exists(key)) {
      fs.mkdirSync(path.join(staging, 'data'), { recursive: true });
      fs.copyFileSync(key, path.join(staging, 'data', 'secret.key'));
      keepOwner(key, path.join(staging, 'data', 'secret.key'));
      m.checksums['data/secret.key'] = sha256File(key);
      m.secretKey = true;
    }
    if (exists(path.join(staging, 'data'))) {
      members.push(`${rel(staging)}/data`);
      if (!m.parts.includes('data')) m.parts.unshift('data');
    }
    if (exists(path.join(P.data, 'uploads'))) {
      members.push(`${rel(P.data)}/uploads`);
      if (rel(P.data) !== 'data') transforms.push(`s,^${bre(rel(P.data))}/uploads,data/uploads,S`);
    }
    if (exists(P.directoryFile)) {
      m.databases['directory.db'] = snapshot(P.directoryFile, path.join(staging, 'directory', 'directory.db'));
      m.checksums['directory/directory.db'] = sha256File(path.join(staging, 'directory', 'directory.db'));
      m.parts.push('directory');
      members.push(`${rel(staging)}/directory`);
    }
    for (const [part, dir] of [['dkim', P.dkim], ['vmail', P.vmail]] as const) {
      if (part === 'vmail' && opts.withoutMail) continue;
      if (!exists(dir) || !fs.readdirSync(dir).length) continue;
      m.parts.push(part);
      members.push(rel(dir));
      if (rel(dir) !== part) transforms.push(`s,^${bre(rel(dir))},${part},S`);
    }
    if (exists(path.join(P.redis, 'dump.rdb'))) {
      m.parts.push('redis');
      members.push(`${rel(P.redis)}/dump.rdb`);
      if (rel(P.redis) !== 'redis') transforms.push(`s,^${bre(rel(P.redis))},redis,S`);
    }
    if (!m.parts.length) fail('Found nothing to back up. Is this running with the volumes of a Mboux server (see compose.yaml)?');
    fs.writeFileSync(path.join(staging, 'manifest.json'), JSON.stringify(m, null, 2));

    tar(
      [
        '-czf', partial, '--numeric-owner', '--warning=no-file-changed', '--warning=no-file-removed', '--warning=no-file-shrank',
        '--exclude=xapian-indexes', '-C', '/', ...transforms.map((t) => `--transform=${t}`),
        `${rel(staging)}/manifest.json`, ...members,
      ],
      'Writing the backup',
    );
    fs.chmodSync(partial, 0o600); // it holds password hashes, keys and everyone's mail
    fs.renameSync(partial, path.join(P.backups, name));
    const size = fs.statSync(path.join(P.backups, name)).size;
    console.log(`Backed up ${m.parts.join(', ')} to ${name} (${human(size)}).`);
    if (!m.secretKey) console.log('No secret.key: Mboux uses MBOUX_SECRET. Keep that value safe too: the backup needs it.');
    if (opts.keep) prune(opts.keep);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
    fs.rmSync(partial, { force: true });
  }
}

function backups(): { name: string; file: string; mtime: number; size: number }[] {
  if (!exists(P.backups)) return [];
  return fs
    .readdirSync(P.backups)
    .filter((n) => NAME.test(n))
    .map((name) => {
      const file = path.join(P.backups, name);
      const st = fs.statSync(file);
      return { name, file, mtime: st.mtimeMs, size: st.size };
    })
    .sort((a, b) => b.mtime - a.mtime);
}

function prune(keep: number) {
  for (const b of backups().slice(keep)) {
    fs.rmSync(b.file, { force: true });
    console.log(`Removed the older ${b.name}.`);
  }
}

/* ---------- list and verify ---------- */
function list() {
  const all = backups();
  if (!all.length) return console.log(`No backups in ${P.backups} yet. Make one with: create`);
  for (const b of all) {
    let about = '';
    try {
      const m = readManifest(b.file);
      about = `Mboux ${m.mboux}, ${m.parts.join(', ')}`;
    } catch (e) {
      about = `unreadable: ${(e as Error).message}`;
    }
    console.log(`${b.name}  ${human(b.size)}  ${about}`);
  }
}

async function verify(file: string): Promise<Manifest> {
  const m = readManifest(file);
  // Reading every member checks the whole file (gzip has a checksum of its own); then the snapshots' checksums.
  tar(['-tzf', file], 'Reading the backup');
  for (const [member, want] of Object.entries(m.checksums)) {
    const got = await new Promise<string>((resolve, reject) => {
      const h = crypto.createHash('sha256');
      const p = spawn('tar', ['-xzOf', file, '--occurrence=1', member]);
      p.stdout.on('data', (d) => h.update(d));
      p.on('error', reject);
      p.on('close', (code) => (code === 0 ? resolve(h.digest('hex')) : reject(new Fail(`${member} is missing from the backup.`))));
    });
    if (got !== want) fail(`${member} in ${path.basename(file)} is damaged (its checksum doesn't match).`);
  }
  return m;
}

/* ---------- restore ---------- */
function reachable(target: string): Promise<boolean> {
  const [host, port] = target.split(':');
  return new Promise((resolve) => {
    const s = net.connect({ host, port: Number(port), timeout: 1500 });
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('timeout', () => (s.destroy(), resolve(false)));
    s.once('error', () => resolve(false));
  });
}

/* Empties dir (the folder itself stays: it may be a volume) and copies src's contents in, owners and modes kept. */
function replaceContents(src: string, dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  for (const e of fs.readdirSync(dir)) fs.rmSync(path.join(dir, e), { recursive: true, force: true });
  const r = spawnSync('cp', ['-a', `${src}/.`, `${dir}/`], { stdio: ['ignore', 'inherit', 'pipe'], encoding: 'utf8' });
  if (r.status !== 0) fail(`Copying into ${dir} failed: ${(r.stderr || '').trim()}`);
}
function replaceFile(src: string, dest: string, extra: string[] = []) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  for (const f of [dest, ...extra]) fs.rmSync(f, { force: true });
  const r = spawnSync('cp', ['-a', src, dest], { stdio: ['ignore', 'inherit', 'pipe'], encoding: 'utf8' });
  if (r.status !== 0) fail(`Copying ${dest} failed: ${(r.stderr || '').trim()}`);
}

async function restore(file: string, yes: boolean) {
  const m = readManifest(file);
  const known: Record<string, number> = { 'mboux.db': MIGRATIONS.length, 'directory.db': DIRECTORY_MIGRATIONS.length };
  for (const [db, v] of Object.entries(m.databases))
    if (v > (known[db] ?? 0)) fail(`This backup was made by Mboux ${m.mboux}, whose ${db} is newer than this version (${VERSION}) can read. Restore it with Mboux ${m.mboux} or later.`);

  const running: string[] = [];
  for (const t of RUNNING_CHECK) if (await reachable(t)) running.push(t.split(':')[0]);
  if (running.length) fail(`Stop Mboux first, so nothing changes while the backup is put back: docker compose stop (still running: ${running.join(', ')}).`);

  console.log(`${path.basename(file)}: Mboux ${m.mboux}, made ${m.created}, with ${m.parts.join(', ')}.`);
  console.log(`This replaces the current ${m.parts.join(', ')} with what's in the backup.`);
  if (!yes) {
    if (!process.stdin.isTTY) fail('Add --yes to confirm (there is no terminal to ask on).');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question('Type "restore" to go ahead: ');
    rl.close();
    if (answer.trim() !== 'restore') fail('Nothing was changed.');
  }

  console.log('Checking the backup…');
  await verify(file);
  const staging = fs.mkdtempSync(path.join(P.backups, '.restore-'));
  try {
    tar(['-xzf', file, '-C', staging, '--numeric-owner'], 'Unpacking the backup');
    for (const [member, want] of Object.entries(m.checksums))
      if (sha256File(path.join(staging, member)) !== want) fail(`${member} didn't unpack intact; nothing was changed.`);

    // Everything is unpacked and checked: only now is anything replaced.
    if (m.parts.includes('data')) {
      const db = path.join(P.data, 'mboux.db');
      if (exists(path.join(staging, 'data', 'mboux.db'))) replaceFile(path.join(staging, 'data', 'mboux.db'), db, [`${db}-wal`, `${db}-shm`]);
      if (exists(path.join(staging, 'data', 'secret.key'))) replaceFile(path.join(staging, 'data', 'secret.key'), path.join(P.data, 'secret.key'));
      if (exists(path.join(staging, 'data', 'uploads'))) replaceContents(path.join(staging, 'data', 'uploads'), path.join(P.data, 'uploads'));
    }
    if (m.parts.includes('directory'))
      replaceFile(path.join(staging, 'directory', 'directory.db'), P.directoryFile, [`${P.directoryFile}-journal`]);
    if (m.parts.includes('dkim')) replaceContents(path.join(staging, 'dkim'), P.dkim);
    if (m.parts.includes('vmail')) replaceContents(path.join(staging, 'vmail'), P.vmail);
    if (m.parts.includes('redis')) replaceFile(path.join(staging, 'redis', 'dump.rdb'), path.join(P.redis, 'dump.rdb'));
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  console.log(`Restored ${m.parts.join(', ')}. Start Mboux again: docker compose up -d`);
  if (m.mboux !== VERSION) console.log(`The backup is from Mboux ${m.mboux}: its databases are upgraded when Mboux ${VERSION} starts.`);
  if (m.parts.includes('vmail')) console.log('Dovecot rebuilds the search indexes in the background after it starts.');
  if (!m.secretKey) console.log('The backup has no secret.key: set MBOUX_SECRET to the value it was made with.');
}

/* ---------- command line ---------- */
const USAGE = `Mboux backups (in ${P.backups})

  create [--without-mail] [--keep N]   Back up everything (while it runs). --keep deletes all but the N newest.
  list                                 The backups, newest first.
  verify <file>                        Check a backup is complete and undamaged.
  restore <file> [--yes]               Put a backup back. Stop Mboux first (docker compose stop).
`;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const has = (f: string) => rest.includes(`--${f}`);
  const arg = rest.find((a) => !a.startsWith('--') && !/^\d+$/.test(a));
  switch (cmd) {
    case 'create': {
      const i = rest.indexOf('--keep');
      const keep = i >= 0 ? Number(rest[i + 1]) : null;
      if (keep !== null && !(Number.isInteger(keep) && keep > 0)) fail('--keep takes a number of backups, 1 or more.');
      return create({ withoutMail: has('without-mail'), keep });
    }
    case 'list':
      return list();
    case 'verify': {
      const file = backupFile(arg);
      const m = await verify(file);
      return console.log(`${path.basename(file)} is complete and undamaged: Mboux ${m.mboux}, ${m.parts.join(', ')}.`);
    }
    case 'restore':
      return restore(backupFile(arg), has('yes'));
    case undefined:
    case 'help':
    case '--help':
      return console.log(USAGE);
    default:
      fail(`Unknown command "${cmd}".\n\n${USAGE}`);
  }
}

main().catch((e) => {
  console.error(e instanceof Fail ? e.message : e);
  process.exit(1);
});
