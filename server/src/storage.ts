/* Accounts, sessions and mailboxes: kept in memory for speed, written to disk in the background. */
import { promises as fsp, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { reducer, type Action } from '../../src/mail/reducer';
import { defaultProfile, seedState } from '../../src/mail/seed';
import type { MailState, Message, Person } from '../../src/mail/types';

interface User {
  email: string;
  name: string;
  salt: string;
  hash: string;
  created: number;
  /* Extra addresses that deliver to this account: aliases, custom-domain and private relay addresses. */
  addresses?: string[];
}

/* Mail to hand to another account's open windows. */
export interface Delivery {
  email: string;
  actions: Action[];
}
/* Mail for addresses outside Mboux. */
export interface Outbound {
  sender: Person;
  messageId: string;
  to: Person[];
  cc: Person[];
  subject: string;
  body: string;
}
export interface ApplyResult {
  state: MailState;
  deliveries: Delivery[];
  outbound: Outbound[];
}

const scrypt = (password: string, salt: string) =>
  new Promise<string>((resolve, reject) =>
    crypto.scrypt(password, salt, 64, (err, key) => (err ? reject(err) : resolve(key.toString('hex')))),
  );

async function writeAtomic(file: string, data: string) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, data, 'utf8');
  await fsp.rename(tmp, file);
}

export class Storage {
  private users = new Map<string, User>();
  private sessions = new Map<string, SessionRec>();
  private boxes = new Map<string, MailState>(); // LRU: oldest first
  private dirty = new Set<string>();
  private metaDirty = false;
  private flushing = false;
  private readonly mailDir: string;
  private addressIndex = new Map<string, string>(); // extra address -> account email

  constructor(private readonly dir: string, private readonly maxCached = 5000) {
    this.mailDir = path.join(dir, 'mail');
    mkdirSync(this.mailDir, { recursive: true });
    this.users = new Map(Object.entries(this.readJson<Record<string, User>>('users.json', {})));
    this.sessions = new Map(Object.entries(this.readJson<Record<string, SessionRec>>('sessions.json', {})));
    for (const u of this.users.values()) for (const a of u.addresses ?? []) this.addressIndex.set(a, u.email);
    setInterval(() => void this.flush(), 1000).unref();
  }

  private readJson<T>(name: string, fallback: T): T {
    const file = path.join(this.dir, name);
    try {
      return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : fallback;
    } catch {
      return fallback;
    }
  }

  private mailFile(email: string) {
    return path.join(this.mailDir, crypto.createHash('sha256').update(email).digest('hex').slice(0, 32) + '.json');
  }

  /* ---------- accounts ---------- */
  async signIn(emailRaw: string, password: string, name?: string, create?: boolean, userAgent = '') {
    const email = emailRaw.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address.');
    if (typeof password !== 'string' || password.length < 4) throw new HttpError(400, 'Your password must be at least 4 characters.');
    let user = this.users.get(email);
    if (!user) {
      const salt = crypto.randomBytes(16).toString('hex');
      user = {
        email,
        name: (name && name.trim().slice(0, 80)) || defaultName(email),
        salt,
        hash: await scrypt(password, salt),
        created: Date.now(),
      };
      this.users.set(email, user);
      this.metaDirty = true;
    } else {
      if (create) throw new HttpError(409, 'An account with this email already exists. Sign in instead.');
      const hash = await scrypt(password, user.salt);
      if (!crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(user.hash, 'hex')))
        throw new HttpError(401, 'Your email or password was incorrect.');
    }
    const token = crypto.randomBytes(32).toString('base64url');
    this.sessions.set(token, { email, created: Date.now(), lastSeen: Date.now(), userAgent: userAgent.slice(0, 300), id: crypto.randomBytes(8).toString('hex') });
    this.metaDirty = true;
    return { token, email, name: user.name };
  }

  signOut(token: string) {
    if (this.sessions.delete(token)) this.metaDirty = true;
  }

  whoIs(token: string | undefined): Person | null {
    if (!token) return null;
    const s = this.sessions.get(token);
    if (!s) return null;
    const now = Date.now();
    if (now - (s.lastSeen ?? 0) > 60_000) {
      s.lastSeen = now;
      this.metaDirty = true;
    }
    const u = this.users.get(s.email);
    return u ? { email: u.email, name: u.name } : null;
  }

  /* ---------- mailboxes ---------- */
  async mailbox(me: Person): Promise<MailState> {
    const hit = this.boxes.get(me.email);
    if (hit) {
      this.boxes.delete(me.email);
      this.boxes.set(me.email, hit);
      return hit;
    }
    let state: MailState;
    try {
      const raw = await fsp.readFile(this.mailFile(me.email), 'utf8');
      const seeded = seedState(me);
      const parsed = JSON.parse(raw) as MailState;
      state = { ...seeded, ...parsed, settings: { ...seeded.settings, ...parsed.settings }, profile: { ...defaultProfile(me), ...(parsed.profile ?? {}) } };
    } catch {
      state = seedState(me);
      this.dirty.add(me.email);
    }
    this.boxes.set(me.email, state);
    this.evict();
    return state;
  }

  async apply(me: Person, actions: Action[]): Promise<ApplyResult> {
    let state = await this.mailbox(me);
    const before = new Set(state.messages.map((m) => m.id));
    const sent: Message[] = [];
    for (const a of actions) {
      state = reducer(state, a);
      if (a.type === 'upsert' && a.message.folder === 'sent' && !before.has(a.message.id)) sent.push(a.message);
      if (a.type === 'profile') {
        const u = this.users.get(me.email);
        if (u && (a.patch.firstName !== undefined || a.patch.lastName !== undefined)) {
          const full = `${state.profile.firstName} ${state.profile.lastName}`.trim();
          if (full) {
            u.name = full.slice(0, 80);
            this.metaDirty = true;
          }
        }
        if (u && (a.patch.aliases || a.patch.domain !== undefined || a.patch.hidden || a.patch.plan)) this.indexAddresses(u, state);
      }
    }
    this.boxes.set(me.email, state);
    this.dirty.add(me.email);

    const deliveries: Delivery[] = [];
    const outbound: Outbound[] = [];
    for (const m of sent) {
      const route = await this.route(me, m, deliveries);
      if (route.external.to.length + route.external.cc.length) {
        outbound.push({ sender: m.from, messageId: m.id, to: route.external.to, cc: route.external.cc, subject: m.subject, body: m.body });
      } else if (route.local) {
        deliveries.push(this.markDelivery(me, m.id, 'Delivered'));
      }
    }
    return { state: this.boxes.get(me.email)!, deliveries, outbound };
  }

  /* The account an address belongs to, if it is a Mboux address. */
  resolve(address: string): string | null {
    const a = address.trim().toLowerCase();
    if (this.users.has(a)) return a;
    return this.addressIndex.get(a) ?? null;
  }

  private indexAddresses(u: User, state: MailState) {
    for (const a of u.addresses ?? []) this.addressIndex.delete(a);
    const pf = state.profile;
    const list = [
      ...pf.aliases.filter((x) => x.enabled).map((x) => x.address),
      ...(pf.domain?.verified ? pf.domain.addresses : []),
      ...(pf.plan !== 'free' ? pf.hidden.filter((h) => h.active).map((h) => h.address) : []),
    ]
      .map((x) => x.toLowerCase())
      .filter((x) => !this.users.has(x) && (!this.addressIndex.has(x) || this.addressIndex.get(x) === u.email));
    u.addresses = [...new Set(list)];
    for (const a of u.addresses) this.addressIndex.set(a, u.email);
    this.metaDirty = true;
  }

  /* Hands a sent message to every Mboux recipient; returns the addresses outside Mboux. */
  private async route(sender: Person, m: Message, deliveries: Delivery[]) {
    const external = { to: [] as Person[], cc: [] as Person[] };
    let local = false;
    const done = new Set<string>();
    for (const [list, kind] of [
      [m.to, 'to'],
      [m.cc, 'cc'],
    ] as const) {
      for (const r of list) {
        const account = this.resolve(r.email);
        if (!account) {
          external[kind].push(r);
          continue;
        }
        if (done.has(account)) continue;
        done.add(account);
        local = true;
        await this.deliverLocal(account, m, deliveries, 0);
      }
    }
    return { local, external };
  }

  /* Puts a copy of a message in an account's Inbox (or Bin, if the sender is blocked). */
  private async deliverLocal(account: string, m: Message, deliveries: Delivery[], depth: number) {
    const u = this.users.get(account);
    if (!u) return;
    const who: Person = { email: u.email, name: u.name };
    const state = await this.mailbox(who);
    const sender = m.from.email.toLowerCase();
    const blocked = state.profile.blocked.some((b) => sender === b || (b.startsWith('@') && sender.endsWith(b)));
    const copy: Message = {
      ...m,
      id: crypto.randomBytes(9).toString('base64url'),
      folder: blocked ? 'trash' : 'inbox',
      read: blocked,
      flag: null,
      replied: false,
      forwarded: false,
      prevFolder: undefined,
      delivery: undefined,
    };
    const action: Action = { type: 'upsert', message: copy };
    this.boxes.set(account, reducer(state, action));
    this.dirty.add(account);
    deliveries.push({ email: account, actions: [action] });

    // Auto-Reply, once, and never to another automatic reply.
    if (!blocked && depth === 0 && state.settings.autoReply && !/^auto-reply:/i.test(m.subject) && sender !== account) {
      const reply: Message = {
        id: crypto.randomBytes(9).toString('base64url'),
        folder: 'sent',
        from: who,
        to: [m.from],
        cc: [],
        subject: `Auto-Reply: ${m.subject.replace(/^(re|fwd?):\s*/i, '')}`,
        body: state.settings.autoReplyText,
        date: Date.now(),
        read: true,
        flag: null,
        delivery: 'Sent automatically',
      };
      const sentAction: Action = { type: 'upsert', message: reply };
      this.boxes.set(account, reducer(this.boxes.get(account)!, sentAction));
      deliveries.push({ email: account, actions: [sentAction] });
      const back = this.resolve(sender);
      if (back) await this.deliverLocal(back, reply, deliveries, depth + 1);
    }
  }

  /* Records on the sender's copy what happened to a sent message. */
  markDelivery(me: Person, id: string, text: string): Delivery {
    const action: Action = { type: 'mark', id, patch: { delivery: text } };
    const state = this.boxes.get(me.email);
    if (state) {
      this.boxes.set(me.email, reducer(state, action));
      this.dirty.add(me.email);
    }
    return { email: me.email, actions: [action] };
  }

  /* Mail arriving from outside (posted by a mail gateway). */
  async inbound(m: { from: Person; to: Person[]; cc: Person[]; subject: string; body: string; html?: string; date?: number }) {
    const deliveries: Delivery[] = [];
    const plain =
      m.body ||
      (m.html || '')
        .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
        .replace(/<br\s*\/?>|<\/(p|div|tr|h\d|li)>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    const msg: Message = {
      id: '',
      folder: 'inbox',
      from: m.from,
      to: m.to,
      cc: m.cc,
      subject: m.subject || '(No Subject)',
      body: plain,
      ...(m.html ? { html: m.html } : {}),
      date: m.date && Number.isFinite(m.date) ? m.date : Date.now(),
      read: false,
      flag: null,
    };
    const done = new Set<string>();
    for (const r of [...m.to, ...m.cc]) {
      const account = this.resolve(r.email);
      if (!account || done.has(account)) continue;
      done.add(account);
      await this.deliverLocal(account, msg, deliveries, 0);
    }
    return { delivered: done.size, deliveries };
  }

  private evict() {
    while (this.boxes.size > this.maxCached) {
      const oldest = this.boxes.keys().next().value as string;
      if (this.dirty.has(oldest)) break; // keep until written
      this.boxes.delete(oldest);
    }
  }

  async flush() {
    if (this.flushing) return;
    this.flushing = true;
    try {
      const emails = [...this.dirty];
      this.dirty.clear();
      await Promise.all(
        emails.map(async (email) => {
          const state = this.boxes.get(email);
          if (state) await writeAtomic(this.mailFile(email), JSON.stringify(state));
        }),
      );
      if (this.metaDirty) {
        this.metaDirty = false;
        await writeAtomic(path.join(this.dir, 'users.json'), JSON.stringify(Object.fromEntries(this.users)));
        await writeAtomic(path.join(this.dir, 'sessions.json'), JSON.stringify(Object.fromEntries(this.sessions)));
      }
      this.evict();
    } finally {
      this.flushing = false;
    }
  }

  async changePassword(token: string, current: string, next: string) {
    const s = this.sessions.get(token);
    const u = s && this.users.get(s.email);
    if (!s || !u) throw new HttpError(401, 'Please sign in again.');
    if (typeof next !== 'string' || next.length < 8) throw new HttpError(400, 'Your new password must be at least 8 characters.');
    const hash = await scrypt(String(current ?? ''), u.salt);
    if (!crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(u.hash, 'hex')))
      throw new HttpError(401, 'Your current password is incorrect.');
    u.salt = crypto.randomBytes(16).toString('hex');
    u.hash = await scrypt(next, u.salt);
    // Changing the password signs out every other browser.
    for (const [t, rec] of this.sessions) if (rec.email === u.email && t !== token) this.sessions.delete(t);
    this.metaDirty = true;
  }

  listSessions(token: string) {
    const mine = this.sessions.get(token);
    if (!mine) throw new HttpError(401, 'Please sign in again.');
    return [...this.sessions.entries()]
      .filter(([, r]) => r.email === mine.email)
      .map(([t, r]) => ({ id: r.id ?? t.slice(0, 16), current: t === token, userAgent: r.userAgent ?? '', created: r.created, lastSeen: r.lastSeen ?? r.created }))
      .sort((a, b) => Number(b.current) - Number(a.current) || b.lastSeen - a.lastSeen);
  }

  endSessions(token: string, id: string | null) {
    const mine = this.sessions.get(token);
    if (!mine) throw new HttpError(401, 'Please sign in again.');
    let ended = 0;
    for (const [t, r] of this.sessions) {
      if (r.email !== mine.email || t === token) continue;
      if (id === null || (r.id ?? t.slice(0, 16)) === id) {
        this.sessions.delete(t);
        ended++;
      }
    }
    if (ended) this.metaDirty = true;
    return ended;
  }

  stats() {
    return { users: this.users.size, cachedMailboxes: this.boxes.size, pendingWrites: this.dirty.size };
  }
}

interface SessionRec {
  email: string;
  created: number;
  lastSeen?: number;
  userAgent?: string;
  id?: string;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function defaultName(email: string) {
  return (email.split('@')[0] || 'You')
    .split(/[._-]+/)
    .filter(Boolean)
    .map((p) => p[0].toUpperCase() + p.slice(1))
    .join(' ');
}
