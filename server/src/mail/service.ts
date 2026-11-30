/* Ties it together: a sync worker per account, the mailbox each user sees, and the changes the app sends. */
import { Store, summary, type Account } from '../store';
import { MailCache, type MessageRow } from './cache';
import { AccountWorker, clientFolder, SYSTEM_FOLDERS, type WorkerHost } from '../sync/worker';
import { broadcast, notice } from '../events';
import { build, makeMessageId } from '../send/compose';
import { snippetOf } from '../sync/mime';
import { newId } from '../db';
import type { Outbox } from '../send/outbox';
import type { HostedMail } from '../mailserver/hosted';
import type { Action } from '../../../src/mail/reducer';
import type { FlagColor, MailState, Message } from '../../../src/mail/types';

type SystemId = (typeof SYSTEM_FOLDERS)[number];
const isSystem = (f: string): f is SystemId => (SYSTEM_FOLDERS as readonly string[]).includes(f);

const DRAFT_DELAY = 4000;

export class MailService implements WorkerHost {
  private workers = new Map<string, AccountWorker>();
  private draftTimers = new Map<string, NodeJS.Timeout>();
  outbox!: Outbox;
  /* The mail server Mboux runs itself, when MAIL_DOMAIN is set. */
  hosted: HostedMail | null = null;

  constructor(readonly store: Store, readonly cache: MailCache) {}

  /* ---------- WorkerHost ---------- */
  emit(userId: string, actions: Action[]) {
    broadcast(userId, actions);
  }

  statusChanged(userId: string) {
    broadcast(userId, [{ type: 'accounts', accounts: this.store.accountsOf(userId).map(summary) }]);
  }

  arrived(account: Account, rows: MessageRow[]) {
    // A hosted mailbox's filters already ran on the server, as Sieve, while the mail was delivered.
    if (account.config.hosted) return;
    void this.filterIncoming(account, rows).catch((e) => console.warn('Rules:', (e as Error).message));
  }

  /* ---------- workers ---------- */
  startAll() {
    for (const a of this.store.allAccounts()) this.startAccount(a.id);
  }

  startAccount(id: string) {
    if (this.workers.has(id)) return this.workers.get(id)!.retryNow();
    const w = new AccountWorker(this, id);
    this.workers.set(id, w);
    w.start();
  }

  async stopAccount(id: string) {
    const w = this.workers.get(id);
    this.workers.delete(id);
    await w?.stop();
  }

  async stopAll() {
    await Promise.all([...this.workers.keys()].map((id) => this.stopAccount(id)));
  }

  worker(accountId: string): AccountWorker {
    let w = this.workers.get(accountId);
    if (!w) {
      this.startAccount(accountId);
      w = this.workers.get(accountId)!;
    }
    return w;
  }

  /* ---------- what the app shows ---------- */
  state(userId: string): MailState {
    const accounts = this.store.accountsOf(userId);
    const us = this.store.userState(userId);
    return {
      messages: accounts.flatMap((a) => this.cache.allOf(a.id)),
      folders: accounts.flatMap((a) => this.cache.folders(a.id).filter((f) => !f.special).map(clientFolder)),
      vips: us.vips,
      settings: us.settings,
      profile: us.profile,
      accounts: accounts.map(summary),
    };
  }

  /* The cached message, if it belongs to this user. */
  own(userId: string, id: string): MessageRow | null {
    const r = this.cache.message(id);
    if (!r) return null;
    const a = this.store.account(r.accountId);
    return a && a.userId === userId ? r : null;
  }

  /* Which account a new message is sent from: the one it names, the one whose address it's from, or the first. */
  accountFor(userId: string, m: Pick<Message, 'accountId' | 'from'>): Account {
    const list = this.store.accountsOf(userId);
    const from = m.from?.email?.toLowerCase() ?? '';
    const a =
      list.find((x) => x.id === m.accountId) ??
      list.find((x) => x.email === from) ??
      // An alias, relay or custom-domain address of a hosted mailbox: sent from that mailbox.
      list.find((x) => !!from && this.sendsAs(x, from)) ??
      list.find((x) => x.email === this.store.userState(userId).settings.defaultFrom) ??
      list[0];
    if (!a) throw new Error('Connect a mail account first.');
    return a;
  }

  /* Whether mail from this account may carry `email` as its From address. */
  sendsAs(a: Account, email: string): boolean {
    const e = email.toLowerCase();
    return e === a.email || (!!a.config.hosted && this.hosted?.dir.ownerOf(e) === a.email);
  }

  private problem(userId: string, what: string, e: unknown, resync: { accountId: string; path: string }[] = []) {
    notice(userId, `${what}: ${(e as Error)?.message || 'the mail server refused'}`);
    for (const r of resync) void this.worker(r.accountId).resync(r.path).catch(() => undefined);
  }

  /* ---------- changes from the app ---------- */
  apply(userId: string, actions: Action[]) {
    for (const a of actions) {
      try {
        this.applyOne(userId, a);
      } catch (e) {
        notice(userId, (e as Error).message || 'That change could not be made.');
      }
    }
  }

  private applyOne(userId: string, a: Action) {
    const rows = (ids: string[]) => ids.map((id) => this.own(userId, id)).filter((r): r is MessageRow => !!r);
    switch (a.type) {
      case 'read':
        return this.setRead(userId, rows(a.ids), !!a.read);
      case 'flag':
        return this.setFlag(userId, rows(a.ids), a.flag ?? null);
      case 'move':
        return this.move(userId, rows(a.ids), String(a.folder));
      case 'destroy':
        return this.destroy(userId, rows(a.ids));
      case 'empty': {
        const f = String(a.folder);
        const list = this.store.accountsOf(userId).flatMap((acc) => this.cache.allOf(acc.id).filter((m) => m.folder === f).map((m) => this.cache.message(m.id)!));
        return this.destroy(userId, list.filter(Boolean));
      }
      case 'upsert':
        return this.upsert(userId, a.message);
      case 'remove': {
        const r = this.own(userId, a.id);
        if (r) this.destroy(userId, [r]);
        return;
      }
      case 'mark':
        return this.mark(userId, a.id, a.patch ?? {});
      case 'addFolder':
        return this.addFolder(userId, a.folder.id, a.folder.name, a.folder.accountId);
      case 'renameFolder': {
        const f = this.cache.folderByLocalAny(a.id);
        if (!f || this.store.account(f.accountId)?.userId !== userId) return;
        const name = String(a.name).trim().slice(0, 120);
        void this.worker(f.accountId)
          .renameFolder(f, name)
          .then(() => {
            this.emit(userId, [{ type: 'renameFolder', id: a.id, name }]);
            this.hosted?.schedule(userId);
          })
          .catch((e) => {
            this.emit(userId, [{ type: 'renameFolder', id: f.localId, name: f.name }]);
            this.problem(userId, `Couldn't rename "${f.name}"`, e);
          });
        return;
      }
      case 'deleteFolder': {
        const f = this.cache.folderByLocalAny(a.id);
        if (!f || this.store.account(f.accountId)?.userId !== userId) return;
        // The app moves the folder's messages to the Bin first; on the server they go with the folder.
        void this.worker(f.accountId)
          .deleteFolder(f)
          .then(() => this.hosted?.schedule(userId))
          .catch((e) => {
            this.emit(userId, [{ type: 'addFolder', folder: clientFolder(f) }]);
            this.problem(userId, `Couldn't delete "${f.name}"`, e, [{ accountId: f.accountId, path: f.path }]);
          });
        return;
      }
      case 'vip': {
        const s = this.store.userState(userId);
        const e = String(a.email).toLowerCase();
        s.vips = s.vips.includes(e) ? s.vips.filter((v) => v !== e) : [...s.vips, e];
        return this.store.saveUserState(userId, s);
      }
      case 'settings': {
        const s = this.store.userState(userId);
        s.settings = { ...s.settings, ...(a.patch ?? {}) };
        this.store.saveUserState(userId, s);
        return this.hosted?.schedule(userId);
      }
      case 'profile': {
        const s = this.store.userState(userId);
        s.profile = { ...s.profile, ...(a.patch ?? {}) };
        this.store.saveUserState(userId, s);
        return this.hosted?.schedule(userId);
      }
      case 'replace': {
        // Mail lives on the mail server; only the app's own settings are taken from a whole-mailbox replace.
        const s = this.store.userState(userId);
        if (a.state?.settings) s.settings = { ...s.settings, ...a.state.settings };
        if (a.state?.profile) s.profile = { ...s.profile, ...a.state.profile };
        if (Array.isArray(a.state?.vips)) s.vips = a.state.vips.map(String);
        this.store.saveUserState(userId, s);
        return this.hosted?.schedule(userId);
      }
    }
  }

  private byAccount(rows: MessageRow[]) {
    const m = new Map<string, MessageRow[]>();
    for (const r of rows) m.set(r.accountId, [...(m.get(r.accountId) ?? []), r]);
    return m;
  }

  private setRead(userId: string, rows: MessageRow[], read: boolean) {
    rows = rows.filter((r) => r.message.read !== read);
    for (const r of rows) this.cache.patch(r.id, { read });
    for (const [acc, list] of this.byAccount(rows))
      void this.worker(acc)
        .setRead(list, read)
        .catch((e) => this.problem(userId, `Couldn't mark as ${read ? 'read' : 'unread'}`, e, paths(list)));
  }

  private setFlag(userId: string, rows: MessageRow[], flag: FlagColor | null) {
    for (const r of rows) this.cache.patch(r.id, { flag });
    for (const [acc, list] of this.byAccount(rows))
      void this.worker(acc)
        .setFlag(list, flag)
        .catch((e) => this.problem(userId, "Couldn't change the flag", e, paths(list)));
  }

  private move(userId: string, rows: MessageRow[], folder: string) {
    if (folder === 'vip' || folder === 'flagged') return;
    rows = rows.filter((r) => r.message.folder !== folder);
    if (!rows.length) return;
    const custom = isSystem(folder) ? null : this.cache.folderByLocalAny(folder);
    if (!isSystem(folder) && (!custom || this.store.account(custom.accountId)?.userId !== userId)) throw new Error('That folder no longer exists.');
    for (const r of rows) this.cache.patch(r.id, { folder, prevFolder: r.message.folder });
    for (const [acc, list] of this.byAccount(rows)) {
      const pending = list.filter((r) => r.uid == null);
      // A draft or sent copy still being saved just changes folder locally.
      if (pending.length === list.length) continue;
      const ready = list.filter((r) => r.uid != null);
      if (!custom || custom.accountId === acc) {
        void this.worker(acc)
          .move(ready, custom ? { localId: custom.localId } : { system: folder as SystemId })
          .catch((e) => this.problem(userId, "Couldn't move the message", e, paths(ready)));
      } else {
        void this.moveAcross(ready, custom.accountId, custom.localId).catch((e) => this.problem(userId, "Couldn't move the message to the other account", e, paths(ready)));
      }
    }
  }

  /* Moving between accounts: copy the original to the other server, then delete it here. */
  private async moveAcross(rows: MessageRow[], toAccount: string, localId: string) {
    const src = this.worker(rows[0].accountId);
    const dst = this.worker(toAccount);
    for (const r of rows) {
      const raw = await src.source(r);
      const flags = [...(r.message.read ? ['\\Seen'] : []), ...(r.message.flag ? ['\\Flagged'] : [])];
      const res = await dst.append({ localId }, raw, flags, new Date(r.message.date));
      await src.remove([r]);
      const body = this.cache.body(r.id);
      this.cache.put({ ...r, accountId: toAccount, path: res.folder.path, uid: res.uid, message: { ...this.cache.message(r.id)!.message, accountId: toAccount, folder: localId } });
      if (body) this.cache.setBody(r.id, body.text, body.html);
    }
  }

  private destroy(userId: string, rows: MessageRow[]) {
    for (const r of rows) this.cancelDraft(r.id);
    this.cache.remove(rows.map((r) => r.id));
    for (const [acc, list] of this.byAccount(rows)) {
      const ready = list.filter((r) => r.uid != null);
      if (ready.length) void this.worker(acc).remove(ready).catch((e) => this.problem(userId, "Couldn't delete the message", e, paths(ready)));
    }
  }

  private mark(userId: string, id: string, patch: Partial<Message>) {
    const r = this.own(userId, id);
    if (!r) return;
    if ('read' in patch) this.setRead(userId, [r], !!patch.read);
    if ('flag' in patch) this.setFlag(userId, [r], patch.flag ?? null);
    if (patch.folder && patch.folder !== r.message.folder) this.move(userId, [r], patch.folder);
    if (patch.replied && !r.message.replied) void this.worker(r.accountId).setAnswered(r, '\\Answered').catch(() => undefined);
    if (patch.forwarded && !r.message.forwarded) void this.worker(r.accountId).setAnswered(r, '$Forwarded').catch(() => undefined);
    // Fields only the app uses.
    const local: Partial<Message> = {};
    for (const k of ['remindAt', 'replied', 'forwarded'] as const) if (k in patch) (local as Record<string, unknown>)[k] = patch[k];
    if (Object.keys(local).length) this.cache.patch(id, local);
  }

  private upsert(userId: string, raw: Message) {
    const m = clean(raw);
    const row = this.cache.message(m.id);
    if (row && !this.own(userId, m.id)) return;
    if (m.folder === 'sent' && (!row || row.message.folder !== 'sent')) return this.outbox.enqueue(userId, m);
    if (m.folder === 'drafts' && (!row || row.message.folder === 'drafts')) return this.saveDraft(userId, m, row);
    if (row) {
      // An edit of a message the server already has (for example Remind Me bringing it back to the Inbox).
      if (m.read !== row.message.read) this.setRead(userId, [row], m.read);
      if (m.flag !== row.message.flag) this.setFlag(userId, [row], m.flag);
      if (m.folder !== row.message.folder) this.move(userId, [this.cache.message(m.id)!], m.folder);
      this.cache.patch(m.id, { remindAt: m.remindAt, date: m.date });
      return;
    }
    // A new message the app made (for example an imported .eml): save it into that folder on the server.
    void this.importMessage(userId, m).catch((e) => this.problem(userId, "Couldn't save the message to your mail server", e));
  }

  private async importMessage(userId: string, m: Message) {
    const custom = isSystem(m.folder) ? null : this.cache.folderByLocalAny(m.folder);
    const acc = custom ? this.store.account(custom.accountId)! : this.accountFor(userId, m);
    const msgid = m.messageId || makeMessageId(m.from.email || acc.email, m.id);
    const built = await build(m, { from: m.from, messageId: msgid });
    const folder = custom ?? this.cache.folderByLocal(acc.id, m.folder);
    this.cache.put({ id: m.id, accountId: acc.id, path: folder?.path ?? '', uid: null, msgid, message: { ...preview(m), accountId: acc.id, messageId: msgid } });
    this.cache.setBody(m.id, m.body, m.html ?? null);
    const res = await this.worker(acc.id).append(custom ? { localId: custom.localId } : { system: m.folder as SystemId }, built.raw, [...(m.read ? ['\\Seen'] : []), ...(m.flag ? ['\\Flagged'] : [])], new Date(m.date));
    if (this.cache.message(m.id)) this.cache.patch(m.id, {}, { path: res.folder.path, uid: res.uid });
  }

  /* ---------- drafts: saved to the server's Drafts folder a few seconds after the last change ---------- */
  private saveDraft(userId: string, m: Message, row: MessageRow | null) {
    const acc = row ? this.store.account(row.accountId)! : this.accountFor(userId, m);
    const drafts = this.cache.folderByLocal(acc.id, 'drafts');
    const msgid = row?.msgid || makeMessageId(acc.email, m.id);
    this.cache.put({
      id: m.id,
      accountId: acc.id,
      path: row?.path || drafts?.path || '',
      uid: row?.uid ?? null,
      msgid,
      message: { ...preview(m), accountId: acc.id, messageId: msgid },
    });
    this.cache.setBody(m.id, m.body, null);
    this.cancelDraft(m.id);
    this.draftTimers.set(
      m.id,
      setTimeout(() => {
        this.draftTimers.delete(m.id);
        void this.flushDraft(userId, m.id).catch((e) => this.problem(userId, "Couldn't save the draft to your mail server", e));
      }, DRAFT_DELAY),
    );
  }

  private cancelDraft(id: string) {
    const t = this.draftTimers.get(id);
    if (t) clearTimeout(t);
    this.draftTimers.delete(id);
  }

  private async flushDraft(userId: string, id: string) {
    const r = this.cache.message(id);
    if (!r || r.message.folder !== 'drafts') return;
    const acc = this.store.account(r.accountId)!;
    const body = this.cache.body(id);
    // A new Message-ID each time, so the old copy and the new one are never confused.
    const msgid = makeMessageId(acc.email, newId(6));
    const attachments = await this.outbox.attachments(userId, r.message).catch(() => []);
    const built = await build({ ...r.message, body: body?.text ?? r.message.body }, { from: { email: acc.email, name: acc.name }, messageId: msgid, attachments, draft: true });
    const w = this.worker(acc.id);
    const res = await w.append({ system: 'drafts' }, built.raw, ['\\Draft', '\\Seen']);
    const now = this.cache.message(id);
    if (!now || now.message.folder !== 'drafts') {
      // Sent or discarded while saving: take the copy back off the server.
      if (res.uid) await w.removeUid(res.folder.path, res.uid);
      return;
    }
    if (r.uid != null) await w.removeUid(r.path, r.uid).catch(() => undefined);
    this.cache.put({ ...now, path: res.folder.path, uid: res.uid, msgid, message: { ...now.message, messageId: msgid } });
  }

  private addFolder(userId: string, localId: string, name: string, accountId?: string) {
    const acc = this.store.accountsOf(userId).find((a) => a.id === accountId) ?? this.store.accountsOf(userId)[0];
    if (!acc || !/^f:[\w-]+$/.test(localId)) return;
    const clean = String(name).trim().slice(0, 120) || 'New Folder';
    void this.worker(acc.id)
      .createFolder(clean)
      .then((f) => {
        // Keep the id the app chose, so messages it moves there right away stay put.
        const fixed = this.cache.addFolder(acc.id, f.path, f.name, null, localId);
        this.emit(userId, [{ type: 'addFolder', folder: clientFolder(fixed) }]);
        this.hosted?.schedule(userId);
      })
      .catch((e) => {
        this.emit(userId, [{ type: 'deleteFolder', id: localId }]);
        this.problem(userId, `Couldn't create "${clean}"`, e);
      });
  }

  /* ---------- incoming mail: blocked senders, rules and the vacation responder ---------- */
  private async filterIncoming(account: Account, rows: MessageRow[]) {
    const us = this.store.userState(account.userId);
    const { blocked, rules } = us.profile;
    for (const r of rows) {
      const m = r.message;
      const sender = m.from.email.toLowerCase();
      if (blocked.some((b) => sender === b.toLowerCase() || (b.startsWith('@') && sender.endsWith(b.toLowerCase())))) {
        this.move(account.userId, [r], 'trash');
        continue;
      }
      let moved = false;
      for (const rule of rules) {
        const want = rule.contains.trim().toLowerCase();
        if (!want) continue;
        const hay = (rule.field === 'from' ? `${m.from.name} ${m.from.email}` : rule.field === 'subject' ? m.subject : m.to.map((p) => `${p.name} ${p.email}`).join(' ')).toLowerCase();
        if (!hay.includes(want)) continue;
        if (rule.action === 'read') this.setRead(account.userId, [r], true);
        if (rule.action === 'flag') this.setFlag(account.userId, [r], 'orange');
        if (rule.action === 'trash') (this.move(account.userId, [r], 'trash'), (moved = true));
        if (rule.action === 'move' && rule.folder) (this.move(account.userId, [r], rule.folder), (moved = true));
        break;
      }
      if (!moved && us.settings.autoReply && !r.automated) this.vacation(account, r, us.settings.autoReplyText);
    }
  }

  private vacation(account: Account, r: MessageRow, text: string) {
    const sender = r.message.from.email.toLowerCase();
    if (!sender || sender === account.email || /(^|[^a-z])(no-?reply|mailer-daemon|postmaster)/.test(sender)) return;
    const last = this.store.db.get<{ at: number }>('SELECT at FROM replied_to WHERE account_id = ? AND sender = ?', account.id, sender)?.at ?? 0;
    if (Date.now() - last < 4 * 24 * 3600_000) return;
    this.store.db.run('INSERT INTO replied_to (account_id, sender, at) VALUES (?, ?, ?) ON CONFLICT (account_id, sender) DO UPDATE SET at = excluded.at', account.id, sender, Date.now());
    this.outbox.enqueue(
      account.userId,
      {
        id: newId(9),
        accountId: account.id,
        folder: 'sent',
        from: { email: account.email, name: account.name },
        to: [r.message.from],
        cc: [],
        subject: `Re: ${r.message.subject.replace(/^re:\s*/i, '')}`,
        body: text,
        date: Date.now(),
        read: true,
        flag: null,
        replyOf: { id: r.id, kind: 'reply' },
      },
      { 'Auto-Submitted': 'auto-replied', Precedence: 'auto_reply' },
    );
  }
}

const paths = (rows: MessageRow[]) => [...new Map(rows.map((r) => [`${r.accountId}:${r.path}`, { accountId: r.accountId, path: r.path }])).values()];

/* What the cache keeps for a message the app sent in: a short preview instead of the whole body. */
export const preview = (m: Message): Message => ({ ...m, body: snippetOf(m.body), html: undefined, bodyLoaded: false });

/* A Message from the browser, with every field the right type. */
function clean(m: Message): Message {
  const p = (x: any) => ({ name: String(x?.name ?? '').slice(0, 200), email: String(x?.email ?? '').trim().toLowerCase().slice(0, 320) });
  const list = (v: unknown) => (Array.isArray(v) ? v.slice(0, 500).map(p).filter((x) => x.email) : []);
  return {
    ...m,
    id: String(m.id).slice(0, 64),
    folder: String(m.folder || 'inbox'),
    from: p(m.from),
    to: list(m.to),
    cc: list(m.cc),
    bcc: list(m.bcc),
    subject: String(m.subject ?? '').slice(0, 998),
    body: String(m.body ?? '').slice(0, 2_000_000),
    html: m.html ? String(m.html).slice(0, 4_000_000) : undefined,
    date: Number(m.date) || Date.now(),
    read: !!m.read,
    flag: m.flag ?? null,
    attachments: Array.isArray(m.attachments) ? m.attachments.slice(0, 100) : [],
  };
}
