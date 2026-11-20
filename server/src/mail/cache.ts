/* The local copy of each account's folders and messages. The mail server is the truth; this is what the app shows. */
import { DB, newId } from '../db';
import type { Message } from '../../../src/mail/types';

export interface FolderRow {
  accountId: string;
  path: string;
  /* 'inbox', 'sent', … for the special folders, or 'f:<id>' for the others. */
  localId: string;
  name: string;
  special: string | null;
  uidvalidity: string | null;
  uidnext: number | null;
  modseq: string | null;
  synced: number | null;
}

export interface MessageRow {
  id: string;
  accountId: string;
  path: string;
  uid: number | null;
  msgid: string | null;
  message: Message;
  /* Only on rows just downloaded with their body: whether it looks like list or machine mail. */
  automated?: boolean;
}

const toFolder = (r: any): FolderRow => ({
  accountId: r.account_id,
  path: r.path,
  localId: r.local_id,
  name: r.name,
  special: r.special,
  uidvalidity: r.uidvalidity,
  uidnext: r.uidnext,
  modseq: r.modseq,
  synced: r.synced,
});

const toMessage = (r: any): MessageRow => ({
  id: r.id,
  accountId: r.account_id,
  path: r.folder,
  uid: r.uid,
  msgid: r.msgid,
  message: JSON.parse(r.data),
});

export class MailCache {
  constructor(private readonly db: DB) {}

  /* ---------- folders ---------- */
  folders(accountId: string): FolderRow[] {
    return this.db.all('SELECT * FROM folders WHERE account_id = ? ORDER BY path', accountId).map(toFolder);
  }

  folder(accountId: string, path: string): FolderRow | null {
    const r = this.db.get('SELECT * FROM folders WHERE account_id = ? AND path = ?', accountId, path);
    return r ? toFolder(r) : null;
  }

  folderByLocal(accountId: string, localId: string): FolderRow | null {
    const r = this.db.get('SELECT * FROM folders WHERE account_id = ? AND local_id = ?', accountId, localId);
    return r ? toFolder(r) : null;
  }

  /* A custom folder id is unique across accounts, so it alone says which account it belongs to. */
  folderByLocalAny(localId: string): FolderRow | null {
    const r = this.db.get('SELECT * FROM folders WHERE local_id = ?', localId);
    return r ? toFolder(r) : null;
  }

  addFolder(accountId: string, path: string, name: string, special: string | null, localId?: string): FolderRow {
    const had = this.folder(accountId, path);
    const id = localId ?? special ?? (had && !had.special ? had.localId : `f:${newId(6)}`);
    if (had && had.localId === id && had.name === name && had.special === special) return had;
    this.db.tx(() => {
      this.db.run(
        'INSERT INTO folders (account_id, path, local_id, name, special) VALUES (?, ?, ?, ?, ?) ON CONFLICT (account_id, path) DO UPDATE SET name = excluded.name, special = excluded.special, local_id = excluded.local_id',
        accountId, path, id, name, special,
      );
      // Keep the cached messages pointing at the folder's id.
      if (had && had.localId !== id)
        for (const r of this.db.all<{ id: string; data: string }>('SELECT id, data FROM messages WHERE account_id = ? AND folder = ?', accountId, path)) {
          const m = JSON.parse(r.data);
          m.folder = id;
          this.db.run('UPDATE messages SET data = ? WHERE id = ?', JSON.stringify(m), r.id);
        }
    });
    return this.folder(accountId, path)!;
  }

  renameFolder(accountId: string, oldPath: string, newPath: string, name: string) {
    this.db.tx(() => {
      this.db.run('UPDATE folders SET path = ?, name = ? WHERE account_id = ? AND path = ?', newPath, name, accountId, oldPath);
      this.db.run('UPDATE messages SET folder = ? WHERE account_id = ? AND folder = ?', newPath, accountId, oldPath);
    });
  }

  removeFolder(accountId: string, path: string) {
    this.db.tx(() => {
      this.db.run('DELETE FROM messages WHERE account_id = ? AND folder = ?', accountId, path);
      this.db.run('DELETE FROM folders WHERE account_id = ? AND path = ?', accountId, path);
    });
  }

  setFolderSync(accountId: string, path: string, s: { uidvalidity?: string | null; uidnext?: number | null; modseq?: string | null }) {
    const f = this.folder(accountId, path);
    if (!f) return;
    this.db.run(
      'UPDATE folders SET uidvalidity = ?, uidnext = ?, modseq = ?, synced = ? WHERE account_id = ? AND path = ?',
      s.uidvalidity !== undefined ? s.uidvalidity : f.uidvalidity,
      s.uidnext !== undefined ? s.uidnext : f.uidnext,
      s.modseq !== undefined ? s.modseq : f.modseq,
      Date.now(),
      accountId,
      path,
    );
  }

  /* ---------- messages ---------- */
  message(id: string): MessageRow | null {
    const r = this.db.get('SELECT * FROM messages WHERE id = ?', id);
    return r ? toMessage(r) : null;
  }

  byUid(accountId: string, path: string, uid: number): MessageRow | null {
    const r = this.db.get('SELECT * FROM messages WHERE account_id = ? AND folder = ? AND uid = ?', accountId, path, uid);
    return r ? toMessage(r) : null;
  }

  /* A copy the app made itself (a sent message or draft) that the server hasn't given a UID yet. */
  pendingByMsgid(accountId: string, path: string, msgid: string): MessageRow | null {
    const r = this.db.get('SELECT * FROM messages WHERE account_id = ? AND folder = ? AND msgid = ? AND uid IS NULL', accountId, path, msgid);
    return r ? toMessage(r) : null;
  }

  uids(accountId: string, path: string): Map<number, string> {
    const out = new Map<number, string>();
    for (const r of this.db.all<{ uid: number; id: string }>('SELECT uid, id FROM messages WHERE account_id = ? AND folder = ? AND uid IS NOT NULL', accountId, path))
      out.set(r.uid, r.id);
    return out;
  }

  oldestUid(accountId: string, path: string): number | null {
    return this.db.get<{ u: number | null }>('SELECT MIN(uid) AS u FROM messages WHERE account_id = ? AND folder = ?', accountId, path)?.u ?? null;
  }

  put(row: { id: string; accountId: string; path: string; uid: number | null; msgid: string | null; message: Message }) {
    const m = row.message;
    this.db.run(
      'INSERT INTO messages (id, account_id, folder, uid, msgid, date, data) VALUES (?, ?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT (id) DO UPDATE SET folder = excluded.folder, uid = excluded.uid, msgid = excluded.msgid, date = excluded.date, data = excluded.data',
      row.id, row.accountId, row.path, row.uid, row.msgid, m.date, JSON.stringify(m),
    );
  }

  patch(id: string, patch: Partial<Message>, where?: { path?: string; uid?: number | null }) {
    const r = this.message(id);
    if (!r) return null;
    const message = { ...r.message, ...patch };
    this.put({ ...r, path: where?.path ?? r.path, uid: where && 'uid' in where ? (where.uid ?? null) : r.uid, message });
    return message;
  }

  remove(ids: string[]) {
    this.db.tx(() => {
      for (const id of ids) this.db.run('DELETE FROM messages WHERE id = ?', id);
    });
  }

  clearFolder(accountId: string, path: string) {
    this.db.run('DELETE FROM messages WHERE account_id = ? AND folder = ?', accountId, path);
  }

  allOf(accountId: string): Message[] {
    return this.db.all<{ data: string }>('SELECT data FROM messages WHERE account_id = ? ORDER BY date DESC', accountId).map((r) => JSON.parse(r.data));
  }

  search(accountIds: string[], q: string, limit = 200): Message[] {
    if (!accountIds.length) return [];
    const like = `%${q.replace(/[%_\\]/g, (c) => '\\' + c)}%`;
    const marks = accountIds.map(() => '?').join(',');
    return this.db
      .all<{ data: string }>(
        `SELECT m.data FROM messages m LEFT JOIN bodies b ON b.id = m.id WHERE m.account_id IN (${marks}) AND (m.data LIKE ? ESCAPE '\\' OR b.text LIKE ? ESCAPE '\\') ORDER BY m.date DESC LIMIT ?`,
        ...accountIds, like, like, limit,
      )
      .map((r) => JSON.parse(r.data));
  }

  /* ---------- full message bodies ---------- */
  body(id: string): { text: string; html: string | null } | null {
    return this.db.get<{ text: string; html: string | null }>('SELECT text, html FROM bodies WHERE id = ?', id) ?? null;
  }

  setBody(id: string, text: string, html: string | null) {
    this.db.run(
      'INSERT INTO bodies (id, text, html, stored) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET text = excluded.text, html = excluded.html, stored = excluded.stored',
      id, text, html, Date.now(),
    );
  }
}
