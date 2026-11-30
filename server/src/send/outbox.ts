/* Outgoing mail. Each send is written to the outbox table first, so it survives a restart, and is retried if the server is busy. */
import fs from 'node:fs';
import path from 'node:path';
import type Mail from 'nodemailer/lib/mailer';
import { build, makeMessageId } from './compose';
import { credsFor, smtpTransport, AuthProblem, explain } from '../accounts/connection';
import { newId } from '../db';
import { preview, type MailService } from '../mail/service';
import type { MessageRow } from '../mail/cache';
import type { Account } from '../store';
import type { Message } from '../../../src/mail/types';

const RETRY = [60_000, 5 * 60_000, 30 * 60_000];
const TICK = 10_000;
const UPLOAD_TTL = 3 * 24 * 3600_000;

interface Payload {
  userId: string;
  message: Message;
  headers?: Record<string, string>;
  inReplyTo?: string;
  references?: string[];
}

interface OutboxRow {
  id: string;
  account_id: string;
  message_id: string;
  payload: string;
  attempts: number;
}

export class Outbox {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private lastClean = 0;

  constructor(private readonly svc: MailService, readonly uploadsDir: string) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }

  start() {
    // Anything that was being sent when the server stopped is tried again.
    this.svc.store.db.run("UPDATE outbox SET status = 'queued' WHERE status IN ('sending', 'preparing')");
    this.timer = setInterval(() => void this.tick(), TICK);
    this.timer.unref();
    void this.tick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /* Puts a message in the outbox. The sender's copy shows in Sent straight away as "Sending…". */
  enqueue(userId: string, m: Message, headers?: Record<string, string>) {
    const { store, cache } = this.svc;
    if (cache.message(m.id)?.message.folder === 'sent') return; // already queued (a repeated upsert)
    if (!m.to.length && !m.cc.length && !m.bcc?.length) throw new Error('Add at least one recipient.');
    const acc = this.svc.accountFor(userId, m);
    const msgid = makeMessageId(acc.email, m.id);
    const orig = m.replyOf ? this.svc.own(userId, m.replyOf.id) : null;
    const inReplyTo = m.replyOf?.kind === 'reply' ? orig?.message.messageId : undefined;
    const references = inReplyTo
      ? [...(orig!.message.references ?? (orig!.message.inReplyTo ? [orig!.message.inReplyTo] : [])), inReplyTo].slice(-20)
      : undefined;
    const message: Message = {
      ...m,
      accountId: acc.id,
      // A hosted mailbox may send from its aliases, relay and custom-domain addresses (Postfix checks the same).
      from: { email: m.from?.email && this.svc.sendsAs(acc, m.from.email) ? m.from.email.toLowerCase() : acc.email, name: m.from?.name || acc.name },
      messageId: msgid,
      ...(inReplyTo ? { inReplyTo, references } : {}),
      read: true,
      delivery: 'Sending…',
    };
    const sent = cache.folderByLocal(acc.id, 'sent');
    // Attachments taken from a draft are copied first: the draft itself is deleted once the message is sent.
    const fromDrafts: { i: number; row: MessageRow; part: string }[] = [];
    (message.attachments ?? []).forEach((a, i) => {
      if (a.source?.kind !== 'part') return;
      const row = this.svc.own(userId, a.source.messageId);
      if (row?.message.folder === 'drafts') fromDrafts.push({ i, row, part: a.source.part });
    });
    const outboxId = newId();
    const payload: Payload = { userId, message, headers, inReplyTo, references };
    store.db.tx(() => {
      cache.put({ id: m.id, accountId: acc.id, path: sent?.path ?? '', uid: null, msgid, message: preview(message) });
      cache.setBody(m.id, m.body, m.html ?? null);
      store.db.run(
        'INSERT INTO outbox (id, account_id, message_id, payload, attempts, next_at, status, created) VALUES (?, ?, ?, ?, 0, ?, ?, ?)',
        outboxId, acc.id, m.id, JSON.stringify(payload), Date.now(), fromDrafts.length ? 'preparing' : 'queued', Date.now(),
      );
    });
    this.svc.emit(userId, [{ type: 'mark', id: m.id, patch: { delivery: 'Sending…', accountId: acc.id, messageId: msgid } }]);
    if (fromDrafts.length) void this.copyDraftParts(userId, outboxId, payload, fromDrafts);
    else setImmediate(() => void this.tick());
  }

  /* The rows are captured when the message is queued; the worker runs commands in order, so these fetches happen before the draft is expunged. */
  private async copyDraftParts(userId: string, outboxId: string, p: Payload, parts: { i: number; row: MessageRow; part: string }[]) {
    const atts = p.message.attachments ?? [];
    // Every fetch is queued now, in one go, so none of them lands behind the draft's deletion.
    const fetched = await Promise.allSettled(parts.map(({ row, part }) => this.svc.worker(row.accountId).attachment(row, part)));
    fetched.forEach((f, n) => {
      const { i } = parts[n];
      if (f.status === 'rejected') return console.warn('Copying a draft attachment:', (f.reason as Error)?.message);
      const u = this.saveUpload(userId, atts[i].name || f.value.name, f.value.mime, f.value.data);
      atts[i] = { ...atts[i], source: { kind: 'upload', id: u.id } };
    });
    this.svc.store.db.run("UPDATE outbox SET payload = ?, status = 'queued' WHERE id = ? AND status = 'preparing'", JSON.stringify(p), outboxId);
    void this.tick();
  }

  private async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      for (;;) {
        const row = this.svc.store.db.get<OutboxRow>(
          "SELECT id, account_id, message_id, payload, attempts FROM outbox WHERE status = 'queued' AND next_at <= ? ORDER BY next_at LIMIT 1",
          Date.now(),
        );
        if (!row) break;
        await this.sendOne(row);
      }
      if (Date.now() - this.lastClean > 3600_000) this.cleanUploads();
    } catch (e) {
      console.warn('Outbox:', (e as Error).message);
    } finally {
      this.busy = false;
    }
  }

  private async sendOne(row: OutboxRow) {
    const { store, cache } = this.svc;
    const db = store.db;
    const p: Payload = JSON.parse(row.payload);
    const acc = store.account(row.account_id);
    if (!acc) return void db.run('DELETE FROM outbox WHERE id = ?', row.id);
    db.run("UPDATE outbox SET status = 'sending', attempts = attempts + 1 WHERE id = ?", row.id);
    const mark = (delivery: string) => {
      if (cache.message(row.message_id)) cache.patch(row.message_id, { delivery });
      this.svc.emit(p.userId, [{ type: 'mark', id: row.message_id, patch: { delivery } }]);
    };
    let built;
    try {
      built = await build(p.message, {
        from: p.message.from,
        messageId: p.message.messageId!,
        inReplyTo: p.inReplyTo,
        references: p.references,
        attachments: await this.attachments(p.userId, p.message),
        headers: p.headers,
      });
      const creds = await credsFor(acc, store.secret(acc.id), (refreshToken) => store.setSecret(acc.id, { ...store.secret(acc.id), refreshToken }));
      const t = smtpTransport(acc.config.smtp, creds);
      try {
        const info = await t.sendMail({ envelope: built.envelope, raw: built.raw });
        const refused = info.rejected?.length ? ` (not accepted for ${info.rejected.join(', ')})` : '';
        mark(`Sent${refused}`);
      } finally {
        t.close();
      }
    } catch (e) {
      return this.failed(row, p, acc, e, mark);
    }
    db.run('DELETE FROM outbox WHERE id = ?', row.id);
    await this.afterSend(p, acc, row.message_id, built.raw);
  }

  private failed(row: OutboxRow, p: Payload, acc: Account, e: unknown, mark: (d: string) => void) {
    const err = e as { responseCode?: number };
    const why = e instanceof AuthProblem ? e : explain(e, 'outgoing', acc.config.smtp.host);
    const permanent = (err.responseCode ?? 0) >= 500 || /recipient|add at least|no longer/i.test(why.message);
    const attempt = row.attempts + 1;
    if (permanent || attempt > RETRY.length) {
      this.svc.store.db.run("UPDATE outbox SET status = 'failed', error = ? WHERE id = ?", why.message, row.id);
      mark(`Not sent: ${why.message}`);
      return;
    }
    const wait = RETRY[attempt - 1];
    this.svc.store.db.run("UPDATE outbox SET status = 'queued', error = ?, next_at = ? WHERE id = ?", why.message, Date.now() + wait, row.id);
    mark(`Waiting to send – will try again in ${Math.round(wait / 60_000)} min (${why.message})`);
  }

  /* Saves the copy in Sent (unless the provider does that itself) and marks the original as answered. */
  private async afterSend(p: Payload, acc: Account, localId: string, raw: Buffer) {
    const { cache } = this.svc;
    const w = this.svc.worker(acc.id);
    if (!acc.config.savesSentCopy) {
      try {
        const res = await w.append({ system: 'sent' }, raw, ['\\Seen']);
        if (cache.message(localId)) cache.patch(localId, {}, { path: res.folder.path, uid: res.uid });
      } catch (e) {
        console.warn('Saving to Sent:', (e as Error).message);
      }
    }
    const orig = p.message.replyOf ? cache.message(p.message.replyOf.id) : null;
    if (orig) {
      const forward = p.message.replyOf!.kind === 'forward';
      const patch = forward ? { forwarded: true } : { replied: true };
      cache.patch(orig.id, patch);
      this.svc.emit(p.userId, [{ type: 'mark', id: orig.id, patch }]);
      if (orig.uid != null) void w.setAnswered(orig, forward ? '$Forwarded' : '\\Answered').catch(() => undefined);
    }
  }

  /* The files to attach: ones uploaded from the browser, or parts of a message already on the server (when forwarding). */
  async attachments(userId: string, m: Message): Promise<Mail.Attachment[]> {
    const out: Mail.Attachment[] = [];
    for (const a of m.attachments ?? []) {
      const s = a.source;
      if (!s) continue;
      if (s.kind === 'upload') {
        const u = this.upload(userId, s.id);
        if (!u) throw new Error(`The attachment "${a.name}" is no longer available. Attach it again.`);
        out.push({ filename: a.name || u.name, path: u.file, contentType: u.mime, ...(a.cid ? { cid: a.cid } : {}) });
      } else {
        const r = this.svc.own(userId, s.messageId);
        if (!r) throw new Error(`The attachment "${a.name}" is no longer available.`);
        const got = await this.svc.worker(r.accountId).attachment(r, s.part);
        out.push({ filename: a.name || got.name, content: got.data, contentType: got.mime, ...(a.cid ? { cid: a.cid } : {}) });
      }
    }
    return out;
  }

  /* ---------- uploads ---------- */
  saveUpload(userId: string, name: string, mime: string, data: Buffer) {
    const id = newId(12);
    const file = path.join(this.uploadsDir, id);
    fs.writeFileSync(file, data, { mode: 0o600 });
    const clean = name.replace(/[\\/\0\r\n]/g, '_').slice(0, 200) || 'attachment';
    this.svc.store.db.run(
      'INSERT INTO uploads (id, user_id, name, mime, size, file, created) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, userId, clean, mime || 'application/octet-stream', data.length, file, Date.now(),
    );
    return { id, name: clean, size: data.length, mime };
  }

  upload(userId: string, id: string) {
    const u = this.svc.store.db.get<{ name: string; mime: string; file: string }>('SELECT name, mime, file FROM uploads WHERE id = ? AND user_id = ?', id, userId);
    return u && fs.existsSync(u.file) ? u : null;
  }

  /* Uploads are kept a few days (long enough for drafts and retries), unless a queued message still needs them. */
  private cleanUploads() {
    this.lastClean = Date.now();
    const db = this.svc.store.db;
    const needed = new Set<string>();
    for (const r of db.all<{ payload: string }>("SELECT payload FROM outbox WHERE status != 'failed'"))
      for (const a of (JSON.parse(r.payload) as Payload).message.attachments ?? []) if (a.source?.kind === 'upload') needed.add(a.source.id);
    for (const u of db.all<{ id: string; file: string }>('SELECT id, file FROM uploads WHERE created < ?', Date.now() - UPLOAD_TTL)) {
      if (needed.has(u.id)) continue;
      fs.rmSync(u.file, { force: true });
      db.run('DELETE FROM uploads WHERE id = ?', u.id);
    }
  }
}
