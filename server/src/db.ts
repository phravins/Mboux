/* The server's store: users, sessions, connected accounts and a cache of their mail, in one SQLite file.
   Uses node:sqlite (built into Node 22), so there is nothing native to compile. */
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { migrate, type Migration } from './migrate';

export type SQLValue = null | number | bigint | string | Uint8Array;

const PRAGMAS = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
`;

/* The tables as Mboux 2.0.0 made them: the first upgrade step. Databases from before versioning already have them
   ("IF NOT EXISTS"). A change to the tables is a new step in MIGRATIONS, never an edit here. */
const SCHEMA_V1 = `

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

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS replied_to (               -- the vacation responder answers each sender once every few days
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  sender     TEXT NOT NULL,
  at         INTEGER NOT NULL,
  PRIMARY KEY (account_id, sender)
);
`;

/* Upgrades of mboux.db, in order (see migrate.ts). */
export const MIGRATIONS: Migration[] = [{ version: 1, name: 'tables of Mboux 2.0.0', up: (sql) => sql.exec(SCHEMA_V1) }];

/* ---------- the search index ----------
   A full-text index (SQLite FTS5) of every cached message: subject, sender, recipients, the whole body once it has
   been downloaded (the preview until then) and attachment names. Triggers keep it up to date on every change, so no
   code that writes messages has to remember it. It is "contentless": it holds only the index, not another copy of
   the text, and its rowids are the messages' rowids. Words match from their start, ignoring case and accents.
   FTS5 is in Node's SQLite from Node 22.16; on older versions search falls back to a plain scan (MailCache.search). */
const SEARCH_INDEX_VERSION = '1';
const INDEXED = 'subject, sender, recipients, body, attachments';
const SEARCH_SCHEMA = `
CREATE VIRTUAL TABLE message_index USING fts5(${INDEXED},
  content = '', contentless_delete = 1, tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3');

CREATE VIEW IF NOT EXISTS message_search_rows AS
SELECT m.rowid AS rid, m.id AS id,
  coalesce(json_extract(m.data, '$.subject'), '') AS subject,
  coalesce(json_extract(m.data, '$.from.name'), '') || ' ' || coalesce(json_extract(m.data, '$.from.email'), '') AS sender,
  (SELECT coalesce(group_concat(coalesce(json_extract(p.value, '$.name'), '') || ' ' || coalesce(json_extract(p.value, '$.email'), ''), ' '), '')
     FROM (SELECT value FROM json_each(m.data, '$.to') UNION ALL SELECT value FROM json_each(m.data, '$.cc')
           UNION ALL SELECT value FROM json_each(m.data, '$.bcc')) p) AS recipients,
  coalesce(b.text, json_extract(m.data, '$.body'), '') AS body,
  (SELECT coalesce(group_concat(json_extract(a.value, '$.name'), ' '), '') FROM json_each(m.data, '$.attachments') a) AS attachments
FROM messages m LEFT JOIN bodies b ON b.id = m.id;
`;
// Delete, then insert: an "INSERT OR REPLACE" here would not replace when the statement that fired the trigger is an
// upsert (how messages and bodies are saved), and the old words would stay findable.
const REINDEX = (id: string) =>
  `DELETE FROM message_index WHERE rowid = (SELECT rowid FROM messages WHERE id = ${id}); ` +
  `INSERT INTO message_index (rowid, ${INDEXED}) SELECT rid, ${INDEXED} FROM message_search_rows WHERE id = ${id};`;
const CHANGED = ['subject', 'from', 'to', 'cc', 'bcc', 'body', 'attachments']
  .map((k) => `json_extract(OLD.data, '$.${k}') IS NOT json_extract(NEW.data, '$.${k}')`)
  .join(' OR ');
const SEARCH_TRIGGERS: Record<string, string> = {
  message_index_insert: `AFTER INSERT ON messages BEGIN ${REINDEX('NEW.id')} END`,
  // Flags and folder moves change the row too; only what's indexed needs the index updated.
  message_index_update: `AFTER UPDATE OF data ON messages WHEN ${CHANGED} BEGIN ${REINDEX('NEW.id')} END`,
  message_index_delete: `AFTER DELETE ON messages BEGIN DELETE FROM message_index WHERE rowid = OLD.rowid; END`,
  message_index_body_insert: `AFTER INSERT ON bodies BEGIN ${REINDEX('NEW.id')} END`,
  message_index_body_update: `AFTER UPDATE OF text ON bodies BEGIN ${REINDEX('NEW.id')} END`,
  message_index_body_delete: `AFTER DELETE ON bodies BEGIN ${REINDEX('OLD.id')} END`,
};

export class DB {
  readonly sql: DatabaseSync;
  private cache = new Map<string, StatementSync>();
  /* Whether the full-text search index is in use (false on Node versions whose SQLite lacks FTS5). */
  readonly fullText: boolean;

  constructor(dir: string, opts: { fullText?: boolean; quiet?: boolean } = {}) {
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'mboux.db');
    this.sql = new DatabaseSync(file);
    this.sql.exec(PRAGMAS);
    migrate(this.sql, file, MIGRATIONS, { quiet: opts.quiet });
    this.fullText = this.setUpSearch(opts.fullText ?? process.env.MBOUX_FULLTEXT !== 'no');
  }

  private setUpSearch(wanted: boolean): boolean {
    let available = false;
    if (wanted)
      try {
        this.sql.exec('CREATE VIRTUAL TABLE temp.fts5_probe USING fts5(x); DROP TABLE temp.fts5_probe;');
        available = true;
      } catch {
        console.warn(`Search uses a slower method: this Node.js (${process.version}) has no SQLite full-text search. Node 22.16 or newer has it.`);
      }
    if (!available) {
      // Without the index, nothing may write to it. Forgetting its version rebuilds it when a newer Node runs again.
      this.tx(() => {
        for (const name of Object.keys(SEARCH_TRIGGERS)) this.sql.exec(`DROP TRIGGER IF EXISTS ${name}`);
        this.run("DELETE FROM meta WHERE key = 'search_index'");
      });
      return false;
    }
    const built = this.get<{ value: string }>("SELECT value FROM meta WHERE key = 'search_index'")?.value === SEARCH_INDEX_VERSION;
    this.tx(() => {
      if (!built) {
        // First start with search (or a new index layout): build it from the cached mail, in one go.
        for (const name of Object.keys(SEARCH_TRIGGERS)) this.sql.exec(`DROP TRIGGER IF EXISTS ${name}`);
        this.sql.exec('DROP VIEW IF EXISTS message_search_rows; DROP TABLE IF EXISTS message_index;');
        this.sql.exec(SEARCH_SCHEMA);
        this.sql.exec(`INSERT INTO message_index (rowid, ${INDEXED}) SELECT rid, ${INDEXED} FROM message_search_rows`);
        this.run("INSERT INTO meta (key, value) VALUES ('search_index', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", SEARCH_INDEX_VERSION);
      }
      for (const [name, body] of Object.entries(SEARCH_TRIGGERS)) this.sql.exec(`CREATE TRIGGER IF NOT EXISTS ${name} ${body}`);
    });
    return true;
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
