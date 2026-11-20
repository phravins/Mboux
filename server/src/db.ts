/* The server's store: users, sessions, connected accounts and a cache of their mail, in one SQLite file.
   Uses node:sqlite (built into Node 22), so there is nothing native to compile. */
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export type SQLValue = null | number | bigint | string | Uint8Array;

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id       TEXT PRIMARY KEY,
  name     TEXT NOT NULL,
  created  INTEGER NOT NULL,
  state    TEXT NOT NULL DEFAULT '{}'          -- settings, profile, vips (JSON)
);

CREATE TABLE IF NOT EXISTS sessions (
  hash       TEXT PRIMARY KEY,                   -- sha256 of the token; the token itself is never stored
  id         TEXT NOT NULL,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created    INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  user_agent TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS accounts (
  id        TEXT PRIMARY KEY,
  user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email     TEXT NOT NULL UNIQUE,
  name      TEXT NOT NULL,
  provider  TEXT NOT NULL,
  config    TEXT NOT NULL,                       -- server settings (JSON)
  secret    TEXT NOT NULL,                       -- password or OAuth tokens, encrypted by vault.ts
  status    TEXT NOT NULL DEFAULT 'connecting',
  error     TEXT,
  color     TEXT NOT NULL,
  position  INTEGER NOT NULL DEFAULT 0,
  created   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS folders (
  account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  path        TEXT NOT NULL,
  local_id    TEXT NOT NULL,                     -- 'inbox', 'sent', … or 'f:<id>' for other folders
  name        TEXT NOT NULL,
  special     TEXT,
  uidvalidity TEXT,
  uidnext     INTEGER,
  modseq      TEXT,
  synced      INTEGER,
  PRIMARY KEY (account_id, path)
);
CREATE INDEX IF NOT EXISTS folders_local ON folders(local_id);

CREATE TABLE IF NOT EXISTS messages (
  id          TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  folder      TEXT NOT NULL,                     -- IMAP path
  uid         INTEGER,                           -- NULL until the server has it (a draft or sent copy being saved)
  msgid       TEXT,                              -- Message-ID header
  date        INTEGER NOT NULL,
  data        TEXT NOT NULL                      -- the Message the app shows (JSON, preview only)
);
CREATE UNIQUE INDEX IF NOT EXISTS messages_uid ON messages(account_id, folder, uid) WHERE uid IS NOT NULL;
CREATE INDEX IF NOT EXISTS messages_msgid ON messages(account_id, msgid);
CREATE INDEX IF NOT EXISTS messages_folder_date ON messages(account_id, folder, date);

CREATE TABLE IF NOT EXISTS bodies (
  id     TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  text   TEXT NOT NULL,
  html   TEXT,
  stored INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS outbox (
  id          TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  message_id  TEXT NOT NULL,                     -- local id of the sender's copy
  payload     TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  next_at     INTEGER NOT NULL,
  status      TEXT NOT NULL DEFAULT 'queued',
  error       TEXT,
  created     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS uploads (
  id       TEXT PRIMARY KEY,
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name     TEXT NOT NULL,
  mime     TEXT NOT NULL,
  size     INTEGER NOT NULL,
  file     TEXT NOT NULL,
  created  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS replied_to (               -- the vacation responder answers each sender once every few days
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  sender     TEXT NOT NULL,
  at         INTEGER NOT NULL,
  PRIMARY KEY (account_id, sender)
);
`;

export class DB {
  readonly sql: DatabaseSync;
  private cache = new Map<string, StatementSync>();

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.sql = new DatabaseSync(path.join(dir, 'mboux.db'));
    this.sql.exec(SCHEMA);
  }

  private stmt(q: string) {
    let s = this.cache.get(q);
    if (!s) {
      s = this.sql.prepare(q);
      this.cache.set(q, s);
    }
    return s;
  }

  get<T = Record<string, SQLValue>>(q: string, ...args: SQLValue[]): T | undefined {
    return this.stmt(q).get(...args) as T | undefined;
  }

  all<T = Record<string, SQLValue>>(q: string, ...args: SQLValue[]): T[] {
    return this.stmt(q).all(...args) as T[];
  }

  run(q: string, ...args: SQLValue[]) {
    return this.stmt(q).run(...args);
  }

  /* Runs fn inside one transaction (much faster for bulk writes, and all-or-nothing). */
  tx<T>(fn: () => T): T {
    if (this.sql.isTransaction) return fn();
    this.sql.exec('BEGIN');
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
}

export const newId = (bytes = 9) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
