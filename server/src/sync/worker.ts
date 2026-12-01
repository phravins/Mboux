/* One worker per connected account: keeps an IMAP connection open, mirrors the account's folders and
   messages into the cache, tells the app about every change, and carries out the app's changes on the server. */
import type { FetchMessageObject, ImapFlow, ListResponse, MailboxObject, SearchObject } from 'imapflow';
import { newId } from '../db';
import type { Store, Account } from '../store';
import type { MailCache, FolderRow, MessageRow, SearchField } from '../mail/cache';
import { imapClient, credsFor, AuthProblem, explain } from '../accounts/connection';
import { toMessage, parseSource, snippetOf, colorKeywords, type ParsedBody } from './mime';
import type { Action } from '../../../src/mail/reducer';
import type { FlagColor, Folder, Message } from '../../../src/mail/types';

export interface WorkerHost {
  store: Store;
  cache: MailCache;
  /* Tells the user's open windows about changes. */
  emit(userId: string, actions: Action[]): void;
  /* The account's status changed (connecting, online, error, …). */
  statusChanged(userId: string): void;
  /* New mail arrived in the Inbox (after the first sync), for rules and the vacation responder. */
  arrived(account: Account, rows: MessageRow[]): void;
}

const N_FIRST_INBOX = Number(process.env.SYNC_INBOX || 500);
const N_FIRST_OTHER = Number(process.env.SYNC_OTHER || 200);
const N_PREFETCH = Number(process.env.SYNC_PREFETCH || 100);
const PREFETCH_MAX_SIZE = 512 * 1024;
const POLL_MS = Number(process.env.SYNC_POLL_SECONDS || 240) * 1000;
const FULL_RESYNC_MS = 15 * 60_000;
const BACKOFF = [5_000, 15_000, 60_000, 5 * 60_000];

export const SYSTEM_FOLDERS = ['inbox', 'drafts', 'sent', 'junk', 'trash', 'archive'] as const;
type SystemId = (typeof SYSTEM_FOLDERS)[number];

const SPECIAL: Record<string, SystemId> = {
  '\\Inbox': 'inbox',
  '\\Sent': 'sent',
  '\\Drafts': 'drafts',
  '\\Junk': 'junk',
  '\\Trash': 'trash',
  '\\Archive': 'archive',
  '\\All': 'archive',
};
/* Names used when a system folder has to be created. */
const DEFAULT_NAMES: Record<SystemId, string> = {
  inbox: 'INBOX',
  drafts: 'Drafts',
  sent: 'Sent',
  junk: 'Junk',
  trash: 'Trash',
  archive: 'Archive',
};
const QUERY = { uid: true, flags: true, envelope: true, bodyStructure: true, internalDate: true, size: true } as const;

export class AccountWorker {
  private client: ImapFlow | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private stopped = false;
  private failures = 0;
  private timer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private lastFull = 0;
  private syncAgain = false;
  private syncingInbox = false;
  private canColor = true;
  /* Messages this worker is moving or deleting itself, so the server's notices about them are expected. */
  private leaving = new Set<string>();
  private hasCondstore = false;

  constructor(private readonly host: WorkerHost, readonly accountId: string) {}

  private get account(): Account {
    const a = this.host.store.account(this.accountId);
    if (!a) throw new Error('This account was removed.');
    return a;
  }

  /* ---------- the work queue: one thing at a time per account ---------- */
  run<T>(fn: (c: ImapFlow) => Promise<T>, o: { retry?: boolean } = {}): Promise<T> {
    const next = this.chain.then(async () => {
      try {
        return await fn(await this.connected());
      } catch (e) {
        // The connection dropped under us: connect again and try once more (not for APPEND, which could duplicate).
        if ((e as { code?: string }).code !== 'NoConnection' || o.retry === false || this.stopped) throw e;
        if (this.client && !this.client.usable) this.client = null;
        return fn(await this.connected());
      }
    });
    this.chain = next.catch(() => undefined);
    return next;
  }

  private setStatus(status: Account['status'], error: string | null = null) {
    const a = this.host.store.account(this.accountId);
    if (!a || (a.status === status && a.error === error)) return;
    this.host.store.setStatus(this.accountId, status, error);
    this.host.statusChanged(a.userId);
  }

  /* ---------- connecting ---------- */
  start() {
    this.stopped = false;
    void this.run(async () => this.fullSync()).catch(() => undefined);
    this.pollTimer = setInterval(() => void this.poll(), POLL_MS);
    this.pollTimer.unref();
  }

  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.pollTimer) clearInterval(this.pollTimer);
    const c = this.client;
    this.client = null;
    if (c) await c.logout().catch(() => c.close());
  }

  private async connected(): Promise<ImapFlow> {
    if (this.stopped) throw new Error('This account is no longer connected.');
    if (this.client?.usable) return this.client;
    const a = this.account;
    this.setStatus(this.failures ? 'connecting' : a.status === 'online' ? 'syncing' : 'connecting');
    let c: ImapFlow;
    try {
      const creds = await credsFor(a, this.host.store.secret(a.id), (refreshToken) =>
        this.host.store.setSecret(a.id, { ...this.host.store.secret(a.id), refreshToken }),
      );
      c = imapClient(a.config.imap, creds);
      c.on('error', () => undefined);
      await c.connect();
    } catch (e) {
      const err = e instanceof AuthProblem ? e : explain(e, 'incoming', a.config.imap.host);
      this.failed(err);
      throw err;
    }
    this.failures = 0;
    this.client = c;
    this.canColor = true;
    this.hasCondstore = c.enabled.has('CONDSTORE') || c.enabled.has('QRESYNC') || !!c.capabilities.get('CONDSTORE');
    c.on('exists', (d) => d.path === 'INBOX' && this.inboxChanged());
    c.on('expunge', (d) => this.expunged(d.path, d.uid));
    c.on('flags', (d) => this.flagsChanged(d.path, d.uid, d.flags));
    c.on('close', () => {
      if (this.client === c) this.client = null;
      if (!this.stopped) this.reconnectLater();
    });
    return c;
  }

  private failed(e: Error) {
    this.failures++;
    const reauth = e instanceof AuthProblem;
    this.setStatus(reauth ? (this.account.config.auth === 'oauth' ? 'reauth' : 'error') : 'error', e.message);
    if (!this.stopped) this.reconnectLater(reauth ? 15 * 60_000 : undefined);
  }

  private reconnectLater(delay?: number) {
    if (this.timer) return;
    const wait = delay ?? BACKOFF[Math.min(this.failures, BACKOFF.length - 1)];
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run(async () => this.fullSync()).catch(() => undefined);
    }, wait);
    this.timer.unref();
  }

  /* Called by the manager after the person signs in again. */
  retryNow() {
    this.failures = 0;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    void this.run(async () => this.fullSync()).catch(() => undefined);
  }

  /* ---------- folders ---------- */
  private async syncFolderList(c: ImapFlow) {
    const a = this.account;
    const list = await c.list();
    const seen = new Set<string>();
    const taken = new Set<string>();
    const added: Folder[] = [];
    const renamed: { id: string; name: string }[] = [];
    // Special folders first, so a second "Sent" (say) becomes an ordinary folder.
    const sorted = [...list].sort((x, y) => Number(!!y.specialUse) - Number(!!x.specialUse));
    for (const l of sorted) {
      if (l.flags.has('\\Noselect') || l.flags.has('\\NonExistent')) continue;
      seen.add(l.path);
      const special = specialOf(l);
      const sys = special && !taken.has(special) ? special : null;
      if (sys) taken.add(sys);
      const had = this.host.cache.folder(a.id, l.path);
      const name = l.path === 'INBOX' ? 'Inbox' : displayName(l);
      const f = this.host.cache.addFolder(a.id, l.path, name, sys);
      if (!sys) {
        if (!had || had.special) added.push(clientFolder(f));
        else if (had.name !== name) renamed.push({ id: f.localId, name });
      }
    }
    const gone: FolderRow[] = this.host.cache.folders(a.id).filter((f) => !seen.has(f.path));
    const actions: Action[] = [];
    for (const f of gone) {
      const ids = [...this.host.cache.uids(a.id, f.path).values()];
      this.host.cache.removeFolder(a.id, f.path);
      if (ids.length) actions.push({ type: 'destroy', ids });
      if (!f.special) actions.push({ type: 'deleteFolder', id: f.localId });
    }
    for (const f of added) actions.push({ type: 'addFolder', folder: f });
    for (const r of renamed) actions.push({ type: 'renameFolder', ...r });
    this.emit(actions);
  }

  /* The folder that holds a system box, created on the server if it's missing. */
  async ensureSystemFolder(c: ImapFlow, id: SystemId): Promise<FolderRow> {
    const a = this.account;
    const have = this.host.cache.folderByLocal(a.id, id);
    if (have) return have;
    const name = DEFAULT_NAMES[id];
    const r = await c.mailboxCreate(name).catch(async (e) => {
      // It may exist already under that name without the special-use marker.
      const l = (await c.list()).find((x) => x.path.toLowerCase() === name.toLowerCase());
      if (l) return { path: l.path, created: false };
      throw e;
    });
    return this.host.cache.addFolder(a.id, r.path, id === 'inbox' ? 'Inbox' : name, id);
  }

  /* ---------- syncing ---------- */
  private async fullSync() {
    const c = await this.connected();
    this.setStatus('syncing');
    await this.syncFolderList(c);
    const folders = this.host.cache.folders(this.accountId);
    // Inbox first, then the rest.
    folders.sort((x, y) => Number(y.path === 'INBOX') - Number(x.path === 'INBOX'));
    for (const f of folders) {
      try {
        await this.syncFolder(c, f.path);
      } catch (e) {
        if (!c.usable) throw e;
        console.warn(`Couldn't sync a folder of account ${this.accountId}: ${(e as Error).message}`);
      }
    }
    this.lastFull = Date.now();
    await c.mailboxOpen('INBOX').catch(() => undefined); // IDLE here between jobs
    this.setStatus('online');
  }

  private async poll() {
    if (this.stopped || !this.client?.usable) return;
    await this.run(async (c) => {
      if (Date.now() - this.lastFull > FULL_RESYNC_MS) return this.fullSync();
      // INBOX is normally kept current by IDLE; this catches servers (or moments) where IDLE said nothing.
      const inbox = this.host.cache.folder(this.accountId, 'INBOX');
      const selected = c.mailbox && c.mailbox.path === 'INBOX';
      if (selected) await c.noop().catch(() => undefined);
      // The selected INBOX's uidNext can be out of date (see syncFolder), so then it's simply looked at again.
      const next = selected ? null : (await c.status('INBOX', { uidNext: true }).catch(() => null))?.uidNext;
      if (inbox && (selected || (next && next !== inbox.uidnext))) await this.syncFolder(c, 'INBOX');
      for (const f of this.host.cache.folders(this.accountId)) {
        if (f.path === 'INBOX') continue;
        const st = await c.status(f.path, { uidNext: true, uidValidity: true, highestModseq: true }).catch(() => null);
        if (!st) continue;
        const changed =
          String(st.uidValidity ?? '') !== String(f.uidvalidity ?? '') ||
          (st.uidNext ?? 0) !== (f.uidnext ?? 0) ||
          (st.highestModseq !== undefined && String(st.highestModseq) !== String(f.modseq ?? ''));
        // Without CONDSTORE a flag changed elsewhere doesn't show in STATUS, so look at the folder anyway.
        if (changed || !this.hasCondstore) await this.syncFolder(c, f.path);
      }
      await c.mailboxOpen('INBOX').catch(() => undefined);
    }).catch(() => undefined);
  }

  private inboxChanged() {
    if (this.syncingInbox) {
      this.syncAgain = true;
      return;
    }
    this.syncingInbox = true;
    void this.run(async (c) => {
      do {
        this.syncAgain = false;
        await this.syncFolder(c, 'INBOX');
      } while (this.syncAgain);
    })
      .catch(() => undefined)
      .finally(() => (this.syncingInbox = false));
  }

  private expunged(path: string, uid?: number) {
    if (uid && this.leaving.has(`${path}:${uid}`)) return;
    if (uid) {
      const r = this.host.cache.byUid(this.accountId, path, uid);
      if (r) {
        this.host.cache.remove([r.id]);
        this.emit([{ type: 'destroy', ids: [r.id] }]);
      }
      return;
    }
    if (path === 'INBOX') this.inboxChanged();
  }

  private flagsChanged(path: string, uid: number | undefined, flags: Set<string>) {
    if (!uid) return path === 'INBOX' ? this.inboxChanged() : undefined;
    const r = this.host.cache.byUid(this.accountId, path, uid);
    if (r) this.applyFlags(r, flags);
  }

  private applyFlags(r: MessageRow, flags: Set<string>): Action | null {
    const probe = toMessage({ seq: 0, uid: r.uid ?? 0, flags } as FetchMessageObject, { id: r.id, accountId: r.accountId, folder: r.message.folder });
    const patch: Partial<Message> = {};
    if (probe.read !== r.message.read) patch.read = probe.read;
    if (probe.flag !== r.message.flag && !(probe.flag === 'red' && r.message.flag && !this.canColor)) patch.flag = probe.flag;
    if (!!probe.replied !== !!r.message.replied) patch.replied = !!probe.replied;
    if (!Object.keys(patch).length) return null;
    this.host.cache.patch(r.id, patch);
    const a: Action = { type: 'mark', id: r.id, patch };
    this.emit([a]);
    return a;
  }

  /* Brings one folder up to date: new messages, changed flags, and messages deleted elsewhere. */
  async syncFolder(c: ImapFlow, path: string) {
    const a = this.account;
    const cache = this.host.cache;
    let f = cache.folder(a.id, path);
    if (!f) return;
    const lock = await c.getMailboxLock(path);
    const upserts: Message[] = [];
    const destroyed: string[] = [];
    const fresh: MessageRow[] = [];
    try {
      const mb = c.mailbox as MailboxObject;
      if (mb.permanentFlags && !mb.permanentFlags.has('\\*') && !mb.permanentFlags.has('$MailFlagBit0')) this.canColor = false;
      const uidvalidity = String(mb.uidValidity);
      if (f.uidvalidity && f.uidvalidity !== uidvalidity) {
        // The server renumbered the folder: start it again.
        destroyed.push(...cache.uids(a.id, path).values());
        cache.clearFolder(a.id, path);
        f = { ...f, uidnext: null, modseq: null, synced: null };
      }
      const known = cache.uids(a.id, path);
      const first = !f.synced || !known.size;

      // 1. New messages.
      let range: string | null = null;
      let byUid = true;
      if (first) {
        const n = path === 'INBOX' ? N_FIRST_INBOX : N_FIRST_OTHER;
        if (mb.exists > 0) {
          range = `${Math.max(1, mb.exists - n + 1)}:*`;
          byUid = false;
        }
      } else if (mb.uidNext > (f.uidnext ?? 0) || mb.exists > 0) {
        // Not uidNext alone: while a folder stays selected (INBOX does, for IDLE), many servers, Dovecot among them,
        // announce new mail with a bare "* n EXISTS", and imapflow's uidNext only moves once it sees a new UID.
        // When nothing is new, this fetches just the newest message's envelope, which the filter below skips.
        range = `${f.uidnext ?? 1}:*`;
      }
      let seenUid = 0;
      if (range) {
        const got: FetchMessageObject[] = [];
        for await (const m of c.fetch(range, QUERY, { uid: byUid })) {
          seenUid = Math.max(seenUid, m.uid);
          if (!known.has(m.uid) && (first || m.uid >= (f.uidnext ?? 0))) got.push(m);
        }
        got.sort((x, y) => y.uid - x.uid);
        const prefetch = first ? (path === 'INBOX' ? N_PREFETCH : 20) : 50;
        let i = 0;
        for (const m of got) {
          const body = i++ < prefetch && (m.size ?? 0) < PREFETCH_MAX_SIZE ? await this.download(c, m.uid) : null;
          const row = this.store(f, m, body);
          upserts.push(row.message);
          if (!first) fresh.push(row);
        }
      }

      // 2. Flags changed elsewhere, and 3. messages deleted elsewhere.
      if (!first && known.size) {
        const min = Math.min(...known.keys());
        const changedSince = this.hasCondstore && f.modseq && mb.highestModseq ? BigInt(f.modseq) : undefined;
        if (!changedSince || String(mb.highestModseq) !== f.modseq)
          for await (const m of c.fetch(`${min}:*`, { uid: true, flags: true }, { uid: true, ...(changedSince ? { changedSince } : {}) })) {
            const id = known.get(m.uid);
            const r = id ? cache.message(id) : null;
            if (r && m.flags) {
              const act = this.applyFlagsQuiet(r, m.flags);
              if (act) upserts.push(act);
            }
          }
        const present = new Set((await c.search({ uid: `${min}:*` }, { uid: true })) || []);
        for (const [uid, id] of known) if (!present.has(uid)) destroyed.push(id);
        if (destroyed.length) cache.remove(destroyed);
      }

      cache.setFolderSync(a.id, path, {
        uidvalidity,
        uidnext: Math.max(mb.uidNext || 0, seenUid + 1, f.uidnext ?? 0),
        modseq: mb.highestModseq !== undefined ? String(mb.highestModseq) : null,
      });
    } finally {
      lock.release();
    }
    const actions: Action[] = [];
    if (destroyed.length) actions.push({ type: 'destroy', ids: destroyed });
    for (const m of upserts.reverse()) actions.push({ type: 'upsert', message: m });
    this.emit(actions);
    if (fresh.length && f.special === 'inbox') this.host.arrived(a, fresh);
  }

  /* Like applyFlags, but returns the updated message instead of telling the app (the caller batches). */
  private applyFlagsQuiet(r: MessageRow, flags: Set<string>): Message | null {
    const probe = toMessage({ seq: 0, uid: r.uid ?? 0, flags } as FetchMessageObject, { id: r.id, accountId: r.accountId, folder: r.message.folder });
    const keepColor = probe.flag === 'red' && r.message.flag && !this.canColor;
    const next = { ...r.message, read: probe.read, flag: keepColor ? r.message.flag : probe.flag, replied: !!probe.replied || undefined };
    if (next.read === r.message.read && next.flag === r.message.flag && !!next.replied === !!r.message.replied) return null;
    return this.host.cache.patch(r.id, { read: next.read, flag: next.flag, replied: next.replied });
  }

  /* Saves a fetched message, matching it to a copy the app already has (a sent message or draft) by Message-ID. */
  private store(f: FolderRow, m: FetchMessageObject, body: ParsedBody | null): MessageRow {
    const cache = this.host.cache;
    const msgid = m.envelope?.messageId || null;
    const pending = msgid ? cache.pendingByMsgid(f.accountId, f.path, msgid) : null;
    const id = pending?.id ?? newId(9);
    const message = toMessage(m, { id, accountId: f.accountId, folder: f.localId, snippet: body ? snippetOf(body.text || htmlText(body.html)) : pending?.message.body });
    if (body?.references.length) message.references = body.references;
    if (pending?.message.delivery) message.delivery = pending.message.delivery;
    const row: MessageRow = { id, accountId: f.accountId, path: f.path, uid: m.uid, msgid, message };
    cache.put(row);
    if (body) cache.setBody(id, body.text, body.html);
    return body ? { ...row, automated: body.automated } : row;
  }

  private async download(c: ImapFlow, uid: number): Promise<ParsedBody | null> {
    try {
      const m = await c.fetchOne(String(uid), { source: true }, { uid: true });
      return m && m.source ? await parseSource(m.source) : null;
    } catch {
      return null;
    }
  }

  /* ---------- reading on demand ---------- */
  async content(r: MessageRow): Promise<{ text: string; html: string | null }> {
    const have = this.host.cache.body(r.id);
    if (have) return have;
    if (r.uid == null) return { text: r.message.body, html: r.message.html ?? null };
    return this.run(async (c) => {
      const lock = await c.getMailboxLock(r.path);
      try {
        const b = await this.download(c, r.uid!);
        if (!b) throw new Error("Couldn't download this message from the mail server. It may have been deleted.");
        this.host.cache.setBody(r.id, b.text, b.html);
        const snippet = snippetOf(b.text || htmlText(b.html));
        this.host.cache.patch(r.id, { body: snippet, ...(b.references.length ? { references: b.references } : {}) });
        return { text: b.text, html: b.html };
      } finally {
        lock.release();
      }
    });
  }

  /* The full original message (for forwarding as an attachment, moving between accounts, or replying). */
  source(r: MessageRow): Promise<Buffer> {
    return this.run(async (c) => {
      if (r.uid == null) throw new Error('This message is still being saved.');
      const lock = await c.getMailboxLock(r.path);
      try {
        const m = await c.fetchOne(String(r.uid), { source: true }, { uid: true });
        if (!m || !m.source) throw new Error('This message is no longer on the mail server.');
        return m.source;
      } finally {
        lock.release();
      }
    });
  }

  attachment(r: MessageRow, part: string): Promise<{ data: Buffer; mime: string; name: string }> {
    return this.run(async (c) => {
      if (r.uid == null) throw new Error('This message is still being saved.');
      const lock = await c.getMailboxLock(r.path);
      try {
        const d = await c.download(String(r.uid), part, { uid: true, maxBytes: 50 * 1024 * 1024 });
        const chunks: Buffer[] = [];
        for await (const ch of d.content) chunks.push(ch as Buffer);
        const att = r.message.attachments?.find((x) => x.id === part);
        return { data: Buffer.concat(chunks), mime: d.meta.contentType || att?.mime || 'application/octet-stream', name: d.meta.filename || att?.name || 'attachment' };
      } finally {
        lock.release();
      }
    });
  }

  /* Older messages than the cache holds, for "Load more". */
  loadOlder(localId: string, n = 200): Promise<number> {
    return this.run(async (c) => {
      const f = this.host.cache.folderByLocal(this.accountId, localId);
      if (!f) return 0;
      const oldest = this.host.cache.oldestUid(this.accountId, f.path);
      if (oldest === null || oldest <= 1) return 0;
      const lock = await c.getMailboxLock(f.path);
      const upserts: Message[] = [];
      try {
        const uids = ((await c.search({ uid: `1:${oldest - 1}` }, { uid: true })) || []).sort((x, y) => x - y).slice(-n);
        if (uids.length) for await (const m of c.fetch(uids, QUERY, { uid: true })) upserts.push(this.store(f, m, null).message);
      } finally {
        lock.release();
      }
      this.emit(upserts.map((message) => ({ type: 'upsert', message })));
      return upserts.length;
    });
  }

  /* Searches the whole account on the server, and adds what it finds to the cache. */
  searchServer(q: string, limit = 60, field: SearchField = 'all'): Promise<string[]> {
    // The same choice as the app's search bar. A server with a search index (Dovecot here, with Xapian) answers
    // these from the index; others read through the mail.
    const criteria: SearchObject =
      field === 'from' ? { from: q } : field === 'to' ? { or: [{ to: q }, { cc: q }] } : field === 'subject' ? { subject: q } : { text: q };
    return this.run(async (c) => {
      const ids: string[] = [];
      const upserts: Message[] = [];
      let bodies = 20;
      const folders = this.host.cache.folders(this.accountId).filter((f) => f.special !== 'trash' && f.special !== 'junk');
      for (const f of folders) {
        if (ids.length >= limit) break;
        const lock = await c.getMailboxLock(f.path);
        try {
          const uids = ((await c.search(criteria, { uid: true })) || []).sort((x, y) => y - x).slice(0, limit - ids.length);
          const known = this.host.cache.uids(this.accountId, f.path);
          const missing = uids.filter((u) => !known.has(u));
          for (const u of uids) if (known.has(u)) ids.push(known.get(u)!);
          if (missing.length) {
            const got: FetchMessageObject[] = [];
            for await (const m of c.fetch(missing, QUERY, { uid: true })) got.push(m);
            for (const m of got) {
              // Found mail is about to be read, and with its body it is in Mboux's own search index from now on
              // (the sync never goes back for the body of a message it already has).
              const body = bodies-- > 0 && (m.size ?? 0) < PREFETCH_MAX_SIZE ? await this.download(c, m.uid) : null;
              const row = this.store(f, m, body);
              upserts.push(row.message);
              ids.push(row.id);
            }
          }
        } finally {
          lock.release();
        }
      }
      this.emit(upserts.map((message) => ({ type: 'upsert', message })));
      return ids;
    });
  }

  /* ---------- changes the app asks for ---------- */
  private byFolder(rows: MessageRow[]) {
    const out = new Map<string, number[]>();
    for (const r of rows) if (r.uid != null) out.set(r.path, [...(out.get(r.path) ?? []), r.uid]);
    return out;
  }

  setRead(rows: MessageRow[], read: boolean) {
    return this.run(async (c) => {
      for (const [path, uids] of this.byFolder(rows)) {
        const lock = await c.getMailboxLock(path);
        try {
          if (read) await c.messageFlagsAdd(uids, ['\\Seen'], { uid: true });
          else await c.messageFlagsRemove(uids, ['\\Seen'], { uid: true });
        } finally {
          lock.release();
        }
      }
    });
  }

  setFlag(rows: MessageRow[], color: FlagColor | null) {
    return this.run(async (c) => {
      for (const [path, uids] of this.byFolder(rows)) {
        const lock = await c.getMailboxLock(path);
        try {
          if (!color) {
            await c.messageFlagsRemove(uids, ['\\Flagged', '$MailFlagBit0', '$MailFlagBit1', '$MailFlagBit2'], { uid: true });
            continue;
          }
          await c.messageFlagsAdd(uids, ['\\Flagged'], { uid: true });
          if (this.canColor) {
            const k = colorKeywords(color);
            if (k.add.length) await c.messageFlagsAdd(uids, k.add, { uid: true }).catch(() => (this.canColor = false));
            if (k.remove.length) await c.messageFlagsRemove(uids, k.remove, { uid: true }).catch(() => undefined);
          }
        } finally {
          lock.release();
        }
      }
    });
  }

  setAnswered(row: MessageRow, flag: '\\Answered' | '$Forwarded') {
    return this.run(async (c) => {
      if (row.uid == null) return;
      const lock = await c.getMailboxLock(row.path);
      try {
        await c.messageFlagsAdd([row.uid], [flag], { uid: true });
      } finally {
        lock.release();
      }
    });
  }

  /* Moves messages to another folder of this account. The messages keep their ids. */
  move(rows: MessageRow[], dest: { system?: SystemId; localId?: string }) {
    return this.run(async (c) => {
      const to = dest.system ? await this.ensureSystemFolder(c, dest.system) : this.host.cache.folderByLocal(this.accountId, dest.localId!);
      if (!to) throw new Error('That folder no longer exists.');
      const refetch: string[] = [];
      for (const [path, uids] of this.byFolder(rows)) {
        if (path === to.path) continue;
        const lock = await c.getMailboxLock(path);
        let map: Map<number, number> | undefined;
        const keys = uids.map((u) => `${path}:${u}`);
        keys.forEach((k) => this.leaving.add(k));
        try {
          const r = await c.messageMove(uids, to.path, { uid: true });
          map = r ? r.uidMap : undefined;
        } finally {
          lock.release();
          setTimeout(() => keys.forEach((k) => this.leaving.delete(k)), 5000).unref();
        }
        for (const row of rows.filter((x) => x.path === path)) {
          const nu = map?.get(row.uid!);
          if (nu) this.host.cache.patch(row.id, { folder: to.localId }, { path: to.path, uid: nu });
          else if (row.msgid) this.host.cache.patch(row.id, { folder: to.localId }, { path: to.path, uid: null });
          else refetch.push(row.id);
        }
      }
      // Without UIDPLUS or a Message-ID the moved copy can't be matched; it comes back with the next sync.
      if (refetch.length) {
        this.host.cache.remove(refetch);
        this.emit([{ type: 'destroy', ids: refetch }]);
        await this.syncFolder(c, to.path);
      }
      await c.mailboxOpen('INBOX').catch(() => undefined);
      return to;
    });
  }

  /* Deletes messages for good. */
  remove(rows: MessageRow[]) {
    return this.run(async (c) => {
      for (const [path, uids] of this.byFolder(rows)) {
        const lock = await c.getMailboxLock(path);
        const keys = uids.map((u) => `${path}:${u}`);
        keys.forEach((k) => this.leaving.add(k));
        try {
          await c.messageDelete(uids, { uid: true });
        } finally {
          lock.release();
          setTimeout(() => keys.forEach((k) => this.leaving.delete(k)), 5000).unref();
        }
      }
      await c.mailboxOpen('INBOX').catch(() => undefined);
    });
  }

  /* Saves a raw message into a folder (a draft, a sent copy, or a message moved from another account). */
  append(dest: { system?: SystemId; localId?: string }, raw: Buffer, flags: string[], date?: Date) {
    return this.run(async (c) => {
      const to = dest.system ? await this.ensureSystemFolder(c, dest.system) : this.host.cache.folderByLocal(this.accountId, dest.localId!);
      if (!to) throw new Error('That folder no longer exists.');
      const r = await c.append(to.path, raw, flags, date);
      return { folder: to, uid: r && r.uid && String(r.uidValidity ?? to.uidvalidity) === String(to.uidvalidity ?? r.uidValidity) ? r.uid : null };
    }, { retry: false });
  }

  /* Deletes one message by UID (used for replacing a saved draft). */
  removeUid(path: string, uid: number) {
    return this.run(async (c) => {
      const lock = await c.getMailboxLock(path);
      try {
        await c.messageDelete([uid], { uid: true });
      } finally {
        lock.release();
      }
    });
  }

  createFolder(name: string) {
    return this.run(async (c) => {
      let path: string;
      try {
        path = (await c.mailboxCreate(name)).path;
      } catch (e) {
        // Already there (made in another app, or by an earlier try): just use it.
        const have = (await c.list()).find((l) => l.path === name || l.name === name);
        if (!have) throw e;
        path = have.path;
      }
      return this.host.cache.addFolder(this.accountId, path, name, null);
    });
  }

  renameFolder(f: FolderRow, name: string) {
    return this.run(async (c) => {
      const d = (await c.list()).find((x) => x.path === f.path)?.delimiter || '/';
      const parent = f.path.includes(d) ? f.path.slice(0, f.path.lastIndexOf(d) + 1) : '';
      const r = await c.mailboxRename(f.path, parent + name);
      this.host.cache.renameFolder(this.accountId, f.path, r.newPath, name);
    });
  }

  deleteFolder(f: FolderRow) {
    return this.run(async (c) => {
      if (c.mailbox && (c.mailbox as MailboxObject).path === f.path) await c.mailboxOpen('INBOX');
      try {
        await c.mailboxDelete(f.path);
      } catch (e) {
        // Some servers drop the connection on DELETE even though the folder went away (or it was deleted
        // elsewhere): if it's gone, that's what was asked for.
        const fresh = c.usable ? c : await this.connected();
        if ((await fresh.list()).some((l) => l.path === f.path)) throw e;
      }
      this.host.cache.removeFolder(this.accountId, f.path);
    });
  }

  /* Re-reads one folder now (for example after a change the server refused). */
  resync(path: string) {
    return this.run(async (c) => {
      await this.syncFolder(c, path);
      await c.mailboxOpen('INBOX').catch(() => undefined);
    });
  }

  private emit(actions: Action[]) {
    if (!actions.length) return;
    const a = this.host.store.account(this.accountId);
    if (a) this.host.emit(a.userId, actions);
  }
}

/* ---------- helpers ---------- */
export function specialOf(l: Pick<ListResponse, "path" | "specialUse">): SystemId | null {
  if (l.path.toUpperCase() === 'INBOX') return 'inbox';
  if (l.specialUse && SPECIAL[l.specialUse]) return SPECIAL[l.specialUse];
  return null;
}

function displayName(l: ListResponse) {
  // "[Gmail]/All Mail" → "All Mail"; "INBOX.Projects" → "Projects"
  return l.name || l.path.split(l.delimiter || '/').pop() || l.path;
}

export const clientFolder = (f: FolderRow): Folder => ({ id: f.localId, name: f.name, accountId: f.accountId, path: f.path });

export function htmlText(html: string | null) {
  if (!html) return '';
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}
