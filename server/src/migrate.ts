/* Upgrading a database made by an earlier version of Mboux, safely.

   Each database keeps the number of the last upgrade applied to it in SQLite's user_version. At start, the upgrades
   it hasn't had yet run in order, each in its own transaction with that number: one that fails is undone completely
   and Mboux doesn't start, rather than running on a half-changed database. Before the first of them, a copy of the
   database is saved next to it (name.before-vN.bak), so going back to the previous version is possible.
   A database that a newer Mboux has already upgraded is refused: this version can't know what changed. */
import type { DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';

export interface Migration {
  /* 1, 2, 3, … with no gaps. Never change one that has been released: add the next. */
  version: number;
  /* What it does, for the log. */
  name: string;
  up(sql: DatabaseSync): void;
}

export class MigrationError extends Error {}

/* Upgrade backups kept per database: the newest ones; older ones are deleted. */
const KEEP_BACKUPS = 2;

export function migrate(sql: DatabaseSync, file: string, migrations: Migration[], opts: { quiet?: boolean } = {}): void {
  migrations.forEach((m, i) => {
    if (m.version !== i + 1) throw new Error(`Migrations must be numbered 1, 2, 3…: found ${m.version} at position ${i + 1}`);
  });
  const latest = migrations.length;
  const name = path.basename(file);
  const version = () => Number((sql.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  const now = version();
  if (now > latest)
    throw new MigrationError(
      `${name} was upgraded by a newer version of Mboux (database version ${now}; this version knows up to ${latest}). ` +
        `Run that newer version, or put back the copy saved before that upgrade (${name}.before-v<number>.bak next to it).`,
    );
  if (now === latest) return;

  // A brand-new database has nothing to save.
  const hasTables = !!sql.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1").get();
  if (hasTables && file !== ':memory:') {
    const backup = `${file}.before-v${latest}.bak`;
    rmSync(backup, { force: true });
    sql.prepare('VACUUM INTO ?').run(backup);
    chmodSync(backup, 0o600); // the same secrets as the database itself
    if (!opts.quiet) console.log(`Upgrading ${name} from database version ${now} to ${latest}. A copy of it as it was is in ${backup}.`);
    pruneBackups(file);
  }

  for (const m of migrations.slice(now)) {
    sql.exec('BEGIN IMMEDIATE');
    try {
      // Another process (the admin command, say) may have done it a moment ago.
      if (version() >= m.version) {
        sql.exec('COMMIT');
        continue;
      }
      m.up(sql);
      sql.exec(`PRAGMA user_version = ${m.version}`);
      sql.exec('COMMIT');
    } catch (e) {
      sql.exec('ROLLBACK');
      throw new MigrationError(
        `Upgrading ${name} failed at step ${m.version} ("${m.name}"): ${(e as Error).message}. Nothing of that step was kept, and ${name} is at database version ${version()}.`,
      );
    }
  }
}

function pruneBackups(file: string) {
  const dir = path.dirname(file);
  const base = path.basename(file);
  const re = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.before-v(\\d+)\\.bak$`);
  const found = readdirSync(dir)
    .map((f) => ({ f, v: Number(re.exec(f)?.[1] ?? NaN) }))
    .filter((x) => Number.isFinite(x.v))
    .sort((a, b) => b.v - a.v);
  for (const old of found.slice(KEEP_BACKUPS)) {
    const p = path.join(dir, old.f);
    if (existsSync(p)) rmSync(p, { force: true });
  }
}
