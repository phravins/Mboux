/* Mboux Mail server: connects people's own mailboxes (IMAP/SMTP), keeps a local copy in sync,
   and serves the app, its API and live updates on Node's own HTTP server. */
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { promises as fsp, createReadStream, statSync } from 'node:fs';
import { DB } from './db';
import { MigrationError } from './migrate';
import { VERSION } from './version';
import { initVault, sign, signedOk } from './vault';
import { Store, summary, type Account } from './store';
import { MailCache, type SearchField } from './mail/cache';
import { MailService } from './mail/service';
import { Outbox } from './send/outbox';
import { listen, broadcast } from './events';
import { HttpError, send, readBody, readRaw, tokenOf, contentDisposition, clientIp } from './http';
import { discover } from './accounts/discover';
import { PRESETS, presetConfig, type AccountConfig, type ServerSettings } from './accounts/providers';
import { verifyImap, verifySmtp, rememberAccessToken, forgetAccessToken, AuthProblem } from './accounts/connection';
import { startUrl, takePending, exchangeCode, oauthConfigured, isOAuthProvider, type OAuthProvider } from './auth/oauth';
import { clientFolder } from './sync/worker';
import { hosting } from './mailserver/config';
import { HostedMail, addressFor } from './mailserver/hosted';
import { DirectoryError } from './mailserver/directory';
import { TwoFactor } from './security/twofactor';
import { ACTION_TYPES, messagesIn, type Action } from '../../src/mail/reducer';
import type { Provider } from '../../src/mail/types';

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = path.resolve(__dirname, '../../../..');
const STATIC_DIR = path.join(ROOT, 'dist');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'server', 'data');
const MAX_ACTIONS = 1000;
const MAX_UPLOAD = 25 * 1024 * 1024;

/* A database that can't be upgraded (see migrate.ts) stops the server with the reason, not a stack trace. */
function openOrExit<T>(open: () => T): T {
  try {
    return open();
  } catch (e) {
    if (e instanceof MigrationError) {
      console.error(e.message);
      process.exit(1);
    }
    throw e;
  }
}

console.log(`Mboux ${VERSION}`);
const db = openOrExit(() => new DB(DATA_DIR));
initVault(DATA_DIR);
const store = new Store(db);
const cache = new MailCache(db);
const svc = new MailService(store, cache);
const outbox = new Outbox(svc, path.join(DATA_DIR, 'uploads'));
svc.outbox = outbox;
/* The mail server Mboux runs itself (Postfix, Dovecot, Rspamd, ClamAV), when MAIL_DOMAIN is set. */
const hostCfg = hosting();
const hosted = hostCfg ? openOrExit(() => new HostedMail(hostCfg, store, cache)) : null;
svc.hosted = hosted;
/* Two-factor sign-in (authenticator codes), for every Mboux user who turns it on. */
const twoFactor = new TwoFactor(db);
if (hosted) {
  hosted.twoFactorOf = (userId) => twoFactor.enabled(userId);
  hosted.migrateSecrets(); // before any worker connects
}
if (hosted) console.log(`Hosting mail for @${hostCfg!.domain} (relay addresses @${hostCfg!.relayDomain}) on ${hostCfg!.hostname}`);

/* ---------- rate limits (token buckets per address) ---------- */
function limiter(rate: number, burst: number) {
  const buckets = new Map<string, { tokens: number; at: number }>();
  setInterval(() => {
    const old = Date.now() - 10 * 60_000;
    for (const [k, b] of buckets) if (b.at < old) buckets.delete(k);
  }, 60_000).unref();
  return (key: string) => {
    const now = Date.now();
    const b = buckets.get(key) ?? { tokens: burst, at: now };
    b.tokens = Math.min(burst, b.tokens + ((now - b.at) / 1000) * rate);
    b.at = now;
    buckets.set(key, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  };
}
const allow = limiter(60, 200);
const allowSignIn = limiter(10 / 60, 10); // ten sign-in attempts, then one every six seconds

/* ---------- helpers ---------- */
function requireUser(req: http.IncomingMessage, url: URL): string {
  const id = store.userFor(tokenOf(req, url));
  if (!id) throw new HttpError(401, 'Please sign in again.');
  return id;
}

function optionalUser(req: http.IncomingMessage, url: URL): string | null {
  return store.userFor(tokenOf(req, url));
}

function ownAccount(userId: string, id: string): Account {
  const a = store.account(id);
  if (!a || a.userId !== userId) throw new HttpError(404, 'That account is not connected.');
  return a;
}

const me = (userId: string) => store.person(userId);

function redirect(res: http.ServerResponse, to: string) {
  res.writeHead(302, { location: to, 'cache-control': 'no-store' });
  res.end();
}

/* One-time codes handed to the browser after an OAuth sign-in, swapped for a session token. */
const signinCodes = new Map<string, { userId: string; at: number; tries: number }>();
setInterval(() => {
  const old = Date.now() - 5 * 60_000;
  for (const [k, v] of signinCodes) if (v.at < old) signinCodes.delete(k);
}, 60_000).unref();

/* Server settings typed in by hand, checked field by field. */
function settingsFrom(v: any, email: string): ServerSettings {
  const host = String(v?.host ?? '').trim().toLowerCase();
  const port = Number(v?.port);
  const security = ['tls', 'starttls', 'none'].includes(v?.security) ? v.security : 'tls';
  if (!/^[a-z0-9.-]+$/.test(host) || host.length > 253) throw new HttpError(400, 'Enter a valid server name.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HttpError(400, 'Enter a valid port.');
  return { host, port, security, user: String(v?.user || email).trim().slice(0, 320) };
}

/* Adds an account (or updates its sign-in) and works out which Mboux user it belongs to. */
function saveAccount(o: {
  currentUser: string | null;
  email: string;
  name: string;
  provider: Provider;
  config: AccountConfig;
  secret: { password?: string; refreshToken?: string };
}): { userId: string; account: Account; isNew: boolean } {
  const existing = store.accountByEmail(o.email);
  if (existing) {
    if (o.currentUser && existing.userId !== o.currentUser)
      throw new HttpError(409, `${o.email} is already connected by someone else on this server.`);
    const secret = { ...store.secret(existing.id), ...o.secret };
    store.updateAccount(existing.id, { config: o.config, secret });
    store.setStatus(existing.id, 'connecting', null);
    svc.startAccount(existing.id);
    return { userId: existing.userId, account: store.account(existing.id)!, isNew: false };
  }
  const userId = o.currentUser ?? store.createUser(o.name);
  const account = store.addAccount(userId, { email: o.email, name: o.name, provider: o.provider, config: o.config, secret: o.secret });
  svc.startAccount(account.id);
  return { userId, account, isNew: true };
}

/* Signing in to a user with two-factor sign-in on needs a code from their authenticator app (or a recovery code). */
function requireSecondFactor(userId: string, code: unknown) {
  if (!twoFactor.enabled(userId)) return;
  const c = String(code ?? '').trim();
  if (!c) throw new HttpError(401, 'Enter the code from your authenticator app.', { needCode: true });
  if (!twoFactor.check(userId, c)) throw new HttpError(401, "That code isn't right. Use the newest one, or a recovery code.", { needCode: true });
}

function afterAccountChange(userId: string, fromClient = '') {
  broadcast(userId, [{ type: 'accounts', accounts: store.accountsOf(userId).map(summary) }], fromClient);
  hosted?.schedule(userId);
}

/* Discovery, with the hosted domains answered here first. */
const discoverAny = async (email: string) => hosted?.discovery(email) ?? discover(email);
const isHosted = (email: string) => !!hosted?.hostsDomain(email.split('@')[1] || '');

/* A hosted account's own server settings are internal; people see the ones to use in other mail apps. */
const shownServers = (a: Account) =>
  a.config.hosted && hostCfg
    ? { imap: { ...hostCfg.publicImap, user: a.email }, smtp: { ...hostCfg.publicSmtp, user: a.email } }
    : { imap: { ...a.config.imap }, smtp: { ...a.config.smtp } };

function requireHosting(): HostedMail {
  if (!hosted) throw new HttpError(404, 'This Mboux server doesn\'t host mailboxes of its own.');
  return hosted;
}

/* Storage used and allowed, as the IMAP server reports it (RFC 2087). */
const quotaOf = (a: Account) =>
  svc.worker(a.id).run(async (c) => {
    const q = await c.getQuota('INBOX');
    if (!q || !q.storage) return null;
    // imapflow's types say "used", but it hands back "usage" (in bytes).
    const st = q.storage as { used?: number; usage?: number; limit?: number };
    return { used: Number(st.usage ?? st.used ?? 0), limit: st.limit ? Number(st.limit) : null };
  });

/* Pictures inside an HTML message point at cid: parts; turn them into links the browser can load. */
function rewriteCids(id: string, html: string, attachments: { id?: string; cid?: string }[]) {
  const byCid = new Map(attachments.filter((a) => a.cid && a.id).map((a) => [a.cid!.toLowerCase(), a.id!]));
  return html.replace(/\bcid:([^"'\s)>]+)/gi, (all, cid: string) => {
    const part = byCid.get(decodeURIComponent(cid).replace(/^<|>$/g, '').toLowerCase());
    return part ? attachmentUrl(id, part) : all;
  });
}

const attachmentUrl = (id: string, part: string) =>
  `/api/attachments/${encodeURIComponent(id)}/${encodeURIComponent(part)}?sig=${sign(`${id}:${part}`)}`;

/* ---------- API ---------- */
async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const route = `${req.method} ${url.pathname}`;
  const parts = url.pathname.split('/').map((p) => decodeURIComponent(p)); // ['', 'api', …]

  switch (route) {
    case 'GET /api/health':
      return send(req, res, 200, {
        ok: true,
        name: 'mboux',
        version: VERSION,
        oauth: { google: oauthConfigured('google'), microsoft: oauthConfigured('microsoft') },
        providers: Object.values(PRESETS).map((p) => ({ id: p.id, label: p.label, auth: p.auth, domains: p.domains, help: p.help })),
        ...(hostCfg ? { mail: { domain: hostCfg.domain, relayDomain: hostCfg.relayDomain, hostname: hostCfg.hostname, signup: hostCfg.signup } } : {}),
        ...store.stats(),
      });

    /* ---------- connecting a mailbox ---------- */
    case 'POST /api/discover': {
      const b = await readBody(req);
      const email = String(b.email ?? '').trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address.');
      const d = await discoverAny(email);
      return send(req, res, 200, { ...d, oauth: d.provider === 'google' || d.provider === 'microsoft' ? oauthConfigured(d.provider) : false });
    }

    case 'POST /api/connect': {
      if (!allowSignIn(clientIp(req))) throw new HttpError(429, 'Too many sign-in attempts. Wait a minute and try again.');
      const b = await readBody(req);
      const email = String(b.email ?? '').trim().toLowerCase();
      const password = String(b.password ?? '');
      const provider = (['icloud', 'yahoo', 'other', 'google', 'microsoft'].includes(b.provider) ? b.provider : 'other') as Provider;
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address.');
      if (!password) throw new HttpError(400, 'Enter the password for this account.');
      let config: AccountConfig;
      const hostedBox = isHosted(email);
      if (hostedBox) {
        // A mailbox on this server: always connected directly, whatever settings were typed in.
        config = hosted!.accountConfig(email);
      } else if (b.imap && b.smtp) {
        config = { imap: settingsFrom(b.imap, email), smtp: settingsFrom(b.smtp, email), auth: 'password', savesSentCopy: !!b.savesSentCopy };
      } else if (provider === 'icloud' || provider === 'yahoo') {
        config = presetConfig(PRESETS[provider], email);
      } else {
        const d = await discover(email);
        if (!d.config) throw new HttpError(422, "Couldn't find the mail servers for this address. Enter them manually.");
        config = { ...d.config, auth: 'password' };
      }
      if (hostedBox) {
        // Checked against the directory: with two-factor sign-in on, Dovecot no longer takes this password from apps.
        if (!hosted!.dir.checkPassword(email, password)) throw new HttpError(401, "That email address and password don't match.");
      } else {
        // Google and Microsoft accounts can still use an app password if their admin allows it.
        try {
          await verifyImap(config.imap, { password });
          await verifySmtp(config.smtp, { password });
        } catch (e) {
          throw new HttpError(e instanceof AuthProblem ? 401 : 502, (e as Error).message);
        }
      }
      const current = optionalUser(req, url);
      // Signing in (rather than adding a mailbox while signed in) needs the person's second factor, if they use one.
      if (!current) {
        const existing = store.accountByEmail(email);
        if (existing) requireSecondFactor(existing.userId, b.code);
      }
      let secret = { password };
      if (hostedBox) {
        // Mboux connects with an app password of its own, never the mailbox password.
        secret = { password: hosted!.connectSecret(email) };
        try {
          await verifyImap(config.imap, secret);
        } catch (e) {
          throw new HttpError(502, `The mail server isn't ready: ${(e as Error).message}`);
        }
      }
      const name = String(b.name || '').trim().slice(0, 80) || (config.hosted && hosted!.dir.mailbox(email)?.name) || email.split('@')[0];
      const r = saveAccount({ currentUser: current, email, name, provider, config, secret });
      afterAccountChange(r.userId);
      if (current) return send(req, res, 200, { account: summary(r.account) });
      const token = store.createSession(r.userId, String(req.headers['user-agent'] ?? ''));
      return send(req, res, 200, { token, me: me(r.userId), account: summary(r.account) });
    }

    /* ---------- a new address on this server ---------- */
    case 'POST /api/signup': {
      const h = requireHosting();
      if (!allowSignIn(clientIp(req))) throw new HttpError(429, 'Too many attempts. Wait a minute and try again.');
      if (h.cfg.signup !== 'open') throw new HttpError(403, 'New addresses on this server are created by whoever runs it.');
      const b = await readBody(req);
      const email = addressFor(h.cfg, String(b.email ?? b.local ?? ''));
      if (!email) throw new HttpError(400, `Choose an address at ${h.cfg.domain} made of letters, numbers, dots, hyphens or underscores.`);
      const password = String(b.password ?? '');
      const name = String(b.name || '').trim().slice(0, 80) || email.split('@')[0];
      try {
        h.createMailbox({ address: email, password, name });
      } catch (e) {
        if (e instanceof DirectoryError) throw new HttpError(/taken/.test(e.message) ? 409 : 400, e.message);
        throw e;
      }
      const config = h.accountConfig(email);
      const appPassword = h.connectSecret(email); // what Mboux signs in with (see connectSecret)
      try {
        await verifyImap(config.imap, { password: appPassword }); // the first sign-in also creates the mailbox's folders
      } catch (e) {
        h.dir.deleteMailbox(email);
        throw new HttpError(502, `The mail server isn't ready: ${(e as Error).message}`);
      }
      const current = optionalUser(req, url);
      const r = saveAccount({ currentUser: current, email, name, provider: 'other', config, secret: { password: appPassword } });
      afterAccountChange(r.userId);
      if (current) return send(req, res, 200, { account: summary(r.account) });
      const token = store.createSession(r.userId, String(req.headers['user-agent'] ?? ''));
      return send(req, res, 200, { token, me: me(r.userId), account: summary(r.account) });
    }

    /* ---------- the hosted mail server ---------- */
    case 'GET /api/mailserver': {
      const userId = requireUser(req, url);
      return send(req, res, 200, await requireHosting().overview(userId, quotaOf));
    }

    case 'POST /api/mailserver/password': {
      const userId = requireUser(req, url);
      const h = requireHosting();
      if (!allowSignIn(clientIp(req))) throw new HttpError(429, 'Too many attempts. Wait a minute and try again.');
      const b = await readBody(req);
      const a = b.account ? ownAccount(userId, String(b.account)) : h.hostedAccounts(userId)[0];
      if (!a || !a.config.hosted) throw new HttpError(404, 'That account is not a mailbox on this server.');
      if (!h.dir.checkPassword(a.email, String(b.current ?? ''))) throw new HttpError(401, "That isn't the current password.");
      try {
        h.dir.setPassword(a.email, String(b.password ?? ''));
      } catch (e) {
        if (e instanceof DirectoryError) throw new HttpError(400, e.message);
        throw e;
      }
      // Like the big providers: a new password also ends every app password (in case the old one leaked). Mboux's own
      // connection uses an app password of its own, which stays.
      const revoked = h.dir.revokeAppPasswords(a.email, 'app');
      return send(req, res, 200, { ok: true, revokedAppPasswords: revoked });
    }

    /* ---------- app passwords, for mail apps on phones and computers ---------- */
    case 'POST /api/mailserver/app-passwords': {
      const userId = requireUser(req, url);
      const h = requireHosting();
      const b = await readBody(req);
      const a = b.account ? ownAccount(userId, String(b.account)) : h.hostedAccounts(userId)[0];
      if (!a || !a.config.hosted) throw new HttpError(404, 'That account is not a mailbox on this server.');
      try {
        const p = h.dir.createAppPassword(a.email, String(b.name ?? ''));
        return send(req, res, 200, { id: p.id, name: p.name, created: p.created, password: p.password, user: a.email, imap: h.cfg.publicImap, smtp: h.cfg.publicSmtp });
      } catch (e) {
        if (e instanceof DirectoryError) throw new HttpError(400, e.message);
        throw e;
      }
    }

    /* ---------- two-factor sign-in ---------- */
    case 'GET /api/security': {
      const userId = requireUser(req, url);
      return send(req, res, 200, { twoFactor: twoFactor.status(userId) });
    }

    case 'POST /api/security/2fa/setup': {
      const userId = requireUser(req, url);
      if (twoFactor.enabled(userId)) throw new HttpError(409, 'Two-factor sign-in is already on.');
      return send(req, res, 200, twoFactor.begin(userId, me(userId).email));
    }

    case 'POST /api/security/2fa/enable': {
      const userId = requireUser(req, url);
      if (!allowSignIn(clientIp(req))) throw new HttpError(429, 'Too many attempts. Wait a minute and try again.');
      const b = await readBody(req);
      const codes = twoFactor.confirm(userId, String(b.code ?? ''));
      if (!codes) throw new HttpError(400, "That code isn't right. Check the app shows Mboux Mail, and use the newest code.");
      hosted?.setMfa(userId, true);
      return send(req, res, 200, { recoveryCodes: codes });
    }

    case 'POST /api/security/2fa/disable': {
      const userId = requireUser(req, url);
      if (!allowSignIn(clientIp(req))) throw new HttpError(429, 'Too many attempts. Wait a minute and try again.');
      const b = await readBody(req);
      if (twoFactor.enabled(userId)) {
        if (!twoFactor.check(userId, String(b.code ?? ''))) throw new HttpError(401, "That code isn't right. Use the newest one, or a recovery code.", { needCode: true });
        twoFactor.disable(userId);
      }
      hosted?.setMfa(userId, false);
      return send(req, res, 200, { ok: true });
    }

    case 'POST /api/security/recovery-codes': {
      const userId = requireUser(req, url);
      if (!allowSignIn(clientIp(req))) throw new HttpError(429, 'Too many attempts. Wait a minute and try again.');
      const b = await readBody(req);
      if (!twoFactor.enabled(userId)) throw new HttpError(409, 'Turn on two-factor sign-in first.');
      if (!twoFactor.check(userId, String(b.code ?? ''))) throw new HttpError(401, "That code isn't right. Use the newest one, or a recovery code.", { needCode: true });
      return send(req, res, 200, { recoveryCodes: twoFactor.newRecoveryCodes(userId) });
    }

    case 'POST /api/mailserver/domain/check': {
      const userId = requireUser(req, url);
      const h = requireHosting();
      const a = h.hostedAccounts(userId)[0];
      if (!a) throw new HttpError(404, 'That account is not a mailbox on this server.');
      const b = await readBody(req);
      // The domain the app just added may not have reached the directory yet: claim it now.
      const asked = String(b.name ?? '').trim().toLowerCase();
      let d = h.dir.ownedDomain(a.email);
      if (asked && d?.name !== asked) {
        if (!h.isCustomDomainName(asked)) throw new HttpError(400, `${asked} can't be used as a custom domain here.`);
        try {
          h.dir.releaseDomains(a.email, asked);
          d = h.claimDomain(asked, a.email);
        } catch (e) {
          if (e instanceof DirectoryError) throw new HttpError(409, e.message);
          throw e;
        }
      }
      if (!d) throw new HttpError(404, 'Add a custom domain first.');
      const r = await h.checkDomain(d.name, a.email);
      // The app saves the result in the profile; the next sync then puts the domain's addresses in place.
      return send(req, res, 200, { name: d.name, active: r.ok, ...(r.ok ? {} : { problem: r.why }), records: h.records(d.name, a.email) });
    }

    case 'POST /api/signin-code': {
      const b = await readBody(req);
      const key = String(b.code ?? '');
      const c = signinCodes.get(key);
      if (!c || Date.now() - c.at > 5 * 60_000) {
        signinCodes.delete(key);
        throw new HttpError(401, 'That sign-in link has expired. Please sign in again.');
      }
      // Back from Google or Microsoft: still needs the second factor, if the person uses one. A few tries, then it's gone.
      if (twoFactor.enabled(c.userId)) {
        if (!allowSignIn(clientIp(req))) throw new HttpError(429, 'Too many attempts. Wait a minute and try again.');
        try {
          requireSecondFactor(c.userId, b.otp);
        } catch (e) {
          if (b.otp && ++c.tries >= 5) signinCodes.delete(key);
          throw e;
        }
      }
      signinCodes.delete(key);
      const token = store.createSession(c.userId, String(req.headers['user-agent'] ?? ''));
      return send(req, res, 200, { token, me: me(c.userId) });
    }

    /* ---------- sessions ---------- */
    case 'DELETE /api/session': {
      const t = tokenOf(req, url);
      if (t) store.endSession(t);
      return send(req, res, 200, { ok: true });
    }

    case 'GET /api/sessions':
      requireUser(req, url);
      return send(req, res, 200, { sessions: store.listSessions(tokenOf(req, url)!) });

    case 'DELETE /api/sessions':
      requireUser(req, url);
      return send(req, res, 200, { ended: store.endSessions(tokenOf(req, url)!, url.searchParams.get('id')) });

    /* ---------- mail ---------- */
    case 'GET /api/mailbox': {
      const userId = requireUser(req, url);
      return send(req, res, 200, { me: me(userId), state: svc.state(userId) });
    }

    case 'GET /api/messages': {
      const userId = requireUser(req, url);
      const state = svc.state(userId);
      const box = url.searchParams.get('box') || 'inbox';
      const q = (url.searchParams.get('q') || '').toLowerCase();
      const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
      const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || 50)));
      let list = messagesIn(state, box);
      if (q) list = list.filter((m) => [m.subject, m.body, m.from.name, m.from.email].some((s) => s.toLowerCase().includes(q)));
      return send(req, res, 200, { total: list.length, offset, items: list.slice(offset, offset + limit) });
    }

    case 'GET /api/search': {
      const userId = requireUser(req, url);
      const q = (url.searchParams.get('q') || '').trim().slice(0, 200);
      const f = url.searchParams.get('field');
      const field: SearchField = f === 'from' || f === 'to' || f === 'subject' ? f : 'all';
      if (!q) return send(req, res, 200, { items: [] });
      let accounts = store.accountsOf(userId);
      if (url.searchParams.get('server') === '1') {
        // This server's search index finds words from 2 letters on; a single letter would find nothing there.
        if ([...q].length < 2) {
          accounts = accounts.filter((a) => !a.config.hosted);
          if (!accounts.length) throw new HttpError(400, 'Type at least 2 letters to search the mail server.');
        }
        const found = await Promise.all(accounts.map((a) => svc.worker(a.id).searchServer(q, 60, field).catch(() => [] as string[])));
        const items = found.flat().map((id) => cache.message(id)?.message).filter(Boolean);
        return send(req, res, 200, { items });
      }
      // The search index of everything Mboux has downloaded (bodies included), for the search bar as you type.
      return send(req, res, 200, { items: cache.search(accounts.map((a) => a.id), q, { field }) });
    }

    case 'POST /api/uploads': {
      const userId = requireUser(req, url);
      const data = await readRaw(req, MAX_UPLOAD);
      const name = String(url.searchParams.get('name') || 'attachment');
      const mime = String(req.headers['content-type'] || 'application/octet-stream').split(';')[0].slice(0, 120);
      return send(req, res, 200, outbox.saveUpload(userId, name, mime, data));
    }

    case 'POST /api/actions': {
      const userId = requireUser(req, url);
      const b = await readBody(req);
      const actions: Action[] = Array.isArray(b.actions) ? b.actions : [];
      if (actions.length > MAX_ACTIONS) throw new HttpError(413, 'Too many changes in one request.');
      if (!actions.every((a) => a && typeof a === 'object' && ACTION_TYPES.has(a.type))) throw new HttpError(400, 'Unknown change.');
      svc.apply(userId, actions);
      broadcast(userId, actions.filter((a) => a.type !== 'replace'), String(b.clientId || ''));
      return send(req, res, 200, { ok: true, applied: actions.length });
    }

    case 'GET /api/events': {
      const userId = requireUser(req, url);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      res.write('retry: 3000\n\n');
      const stop = listen(userId, url.searchParams.get('clientId') || '', res);
      const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
      req.on('close', () => {
        clearInterval(ping);
        stop();
      });
      return;
    }

    /* ---------- accounts ---------- */
    case 'GET /api/accounts': {
      const userId = requireUser(req, url);
      const list = store.accountsOf(userId).map((a) => ({
        ...summary(a),
        auth: a.config.auth,
        ...shownServers(a),
      }));
      return send(req, res, 200, { accounts: list });
    }
  }

  /* ---------- routes with ids in the path ---------- */
  // GET /api/messages/:id/content — the whole message, downloaded from the mail server the first time.
  if (req.method === 'GET' && parts[2] === 'messages' && parts[4] === 'content' && parts.length === 5) {
    const userId = requireUser(req, url);
    const r = svc.own(userId, parts[3]);
    if (!r) throw new HttpError(404, 'That message is no longer here.');
    const c = await svc.worker(r.accountId).content(r);
    const atts = cache.message(r.id)?.message.attachments ?? r.message.attachments ?? [];
    return send(req, res, 200, {
      body: c.text,
      html: c.html ? rewriteCids(r.id, c.html, atts) : null,
      attachments: atts.map((a) => ({ ...a, ...(a.id && r.uid != null ? { url: attachmentUrl(r.id, a.id) } : {}) })),
      references: cache.message(r.id)?.message.references,
    });
  }

  // GET /api/messages/:id/source — the original message as an .eml file.
  if (req.method === 'GET' && parts[2] === 'messages' && parts[4] === 'source' && parts.length === 5) {
    const userId = requireUser(req, url);
    const r = svc.own(userId, parts[3]);
    if (!r) throw new HttpError(404, 'That message is no longer here.');
    const raw = await svc.worker(r.accountId).source(r);
    const name = `${(r.message.subject || 'message').replace(/[\\/:*?"<>|\r\n]+/g, ' ').slice(0, 80)}.eml`;
    res.writeHead(200, { 'content-type': 'message/rfc822', 'content-disposition': contentDisposition('attachment', name), 'cache-control': 'no-store' });
    return res.end(raw);
  }

  // GET /api/attachments/:id/:part — signed link (pictures inside messages) or the user's token.
  if (req.method === 'GET' && parts[2] === 'attachments' && parts.length === 5) {
    const [id, part] = [parts[3], parts[4]];
    const sig = url.searchParams.get('sig');
    let r;
    if (sig && signedOk(`${id}:${part}`, sig)) r = cache.message(id);
    else r = svc.own(requireUser(req, url), id);
    if (!r) throw new HttpError(404, 'That attachment is no longer here.');
    const a = await svc.worker(r.accountId).attachment(r, part);
    const safeInline = /^image\/(png|jpe?g|gif|webp|avif|bmp)$/i.test(a.mime) || a.mime === 'application/pdf';
    const kind = url.searchParams.get('download') === '1' || !safeInline ? 'attachment' : 'inline';
    res.writeHead(200, {
      'content-type': a.mime,
      'content-length': a.data.length,
      'content-disposition': contentDisposition(kind, a.name),
      'cache-control': 'private, max-age=86400',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
    });
    return res.end(a.data);
  }

  // POST /api/folders/:id/more — older messages than are cached, for "Load more".
  if (req.method === 'POST' && parts[2] === 'folders' && parts[4] === 'more' && parts.length === 5) {
    const userId = requireUser(req, url);
    const id = parts[3];
    const custom = id.startsWith('f:') ? cache.folderByLocalAny(id) : null;
    const accounts = custom ? [ownAccount(userId, custom.accountId)] : store.accountsOf(userId);
    const added = await Promise.all(accounts.map((a) => svc.worker(a.id).loadOlder(id).catch(() => 0)));
    return send(req, res, 200, { added: added.reduce((x, y) => x + y, 0) });
  }

  // PATCH /api/accounts/:id — rename it, or give it a new password or server settings.
  if (req.method === 'PATCH' && parts[2] === 'accounts' && parts.length === 4) {
    const userId = requireUser(req, url);
    const a = ownAccount(userId, parts[3]);
    const b = await readBody(req);
    const patch: { name?: string; config?: AccountConfig; secret?: { password?: string; refreshToken?: string } } = {};
    if (typeof b.name === 'string' && b.name.trim()) patch.name = b.name.trim().slice(0, 80);
    if (a.config.hosted && hosted && b.password) {
      // A hosted mailbox: its password is checked here, and Mboux gets a new app password of its own to connect with.
      if (!hosted.dir.checkPassword(a.email, String(b.password))) throw new HttpError(401, "That isn't this mailbox's password.");
      patch.config = a.config;
      patch.secret = { ...store.secret(a.id), password: hosted.connectSecret(a.email) };
    } else if (a.config.auth === 'password' && (b.password || b.imap || b.smtp)) {
      // A hosted mailbox's servers are this server's own; only its password can be given again.
      const config: AccountConfig = a.config.hosted
        ? a.config
        : {
            ...a.config,
            ...(b.imap ? { imap: settingsFrom(b.imap, a.email) } : {}),
            ...(b.smtp ? { smtp: settingsFrom(b.smtp, a.email) } : {}),
          };
      const password = b.password ? String(b.password) : store.secret(a.id).password || '';
      try {
        await verifyImap(config.imap, { password });
        await verifySmtp(config.smtp, { password });
      } catch (e) {
        throw new HttpError(e instanceof AuthProblem ? 401 : 502, (e as Error).message);
      }
      patch.config = config;
      patch.secret = { ...store.secret(a.id), password };
    }
    store.updateAccount(a.id, patch);
    if (patch.config) {
      await svc.stopAccount(a.id);
      store.setStatus(a.id, 'connecting', null);
      svc.startAccount(a.id);
    }
    afterAccountChange(userId);
    return send(req, res, 200, { account: summary(store.account(a.id)!) });
  }

  // POST /api/accounts/:id/reconnect — try again now instead of waiting.
  if (req.method === 'POST' && parts[2] === 'accounts' && parts[4] === 'reconnect' && parts.length === 5) {
    const userId = requireUser(req, url);
    const a = ownAccount(userId, parts[3]);
    svc.startAccount(a.id);
    return send(req, res, 200, { ok: true });
  }

  // DELETE /api/mailserver/app-passwords/:id — revoke one: the mail app using it is signed out at once.
  if (req.method === 'DELETE' && parts[2] === 'mailserver' && parts[3] === 'app-passwords' && parts.length === 5) {
    const userId = requireUser(req, url);
    const h = requireHosting();
    const done = h.hostedAccounts(userId).some((a) => h.dir.revokeAppPassword(a.email, parts[4]));
    if (!done) throw new HttpError(404, 'That app password is already gone.');
    return send(req, res, 200, { ok: true });
  }

  // DELETE /api/accounts/:id — disconnect it and forget its cached mail (nothing is deleted on the mail server).
  if (req.method === 'DELETE' && parts[2] === 'accounts' && parts.length === 4) {
    const userId = requireUser(req, url);
    const a = ownAccount(userId, parts[3]);
    await svc.stopAccount(a.id);
    forgetAccessToken(a.id);
    hosted?.forget(a.id);
    const ids = cache.allOf(a.id).map((m) => m.id);
    const folders = cache.folders(a.id).filter((f) => !f.special).map(clientFolder);
    store.removeAccount(a.id);
    const actions: Action[] = [{ type: 'destroy', ids }, ...folders.map((f) => ({ type: 'deleteFolder' as const, id: f.id }))];
    broadcast(userId, actions);
    afterAccountChange(userId);
    const left = store.accountsOf(userId).length;
    if (!left) {
      // The last account was the way in, so this also signs the person out everywhere.
      db.run('DELETE FROM sessions WHERE user_id = ?', userId);
      store.deleteUserIfEmpty(userId);
    }
    return send(req, res, 200, { ok: true, signedOut: !left });
  }

  // GET /api/oauth/:provider/start — off to Google or Microsoft to sign in.
  if (req.method === 'GET' && parts[2] === 'oauth' && parts[4] === 'start' && parts.length === 5) {
    const p = parts[3];
    if (!isOAuthProvider(p)) throw new HttpError(404, 'Not found.');
    if (!oauthConfigured(p)) return redirect(res, `/#signin-error=${encodeURIComponent(`${p === 'google' ? 'Google' : 'Microsoft'} sign-in is not set up on this server yet.`)}`);
    const userId = optionalUser(req, url) ?? undefined;
    return redirect(res, startUrl(p, { userId, loginHint: url.searchParams.get('hint') || undefined }));
  }

  // GET /api/oauth/:provider/callback — back from the provider with a code.
  if (req.method === 'GET' && parts[2] === 'oauth' && parts[4] === 'callback' && parts.length === 5) {
    const p = parts[3] as OAuthProvider;
    const fail = (msg: string) => redirect(res, `/#signin-error=${encodeURIComponent(msg)}`);
    if (!isOAuthProvider(p)) throw new HttpError(404, 'Not found.');
    if (url.searchParams.get('error')) return fail(url.searchParams.get('error_description') || 'Sign-in was cancelled.');
    const pending = takePending(String(url.searchParams.get('state') || ''));
    if (!pending || pending.provider !== p) return fail('That sign-in took too long or was already used. Please try again.');
    try {
      const t = await exchangeCode(p, String(url.searchParams.get('code') || ''), pending.verifier);
      if (!t.email) return fail("The provider didn't say which email address you signed in with.");
      const config = presetConfig(PRESETS[p], t.email);
      await verifyImap(config.imap, { accessToken: t.accessToken });
      const existing = store.accountByEmail(t.email);
      const refreshToken = t.refreshToken ?? (existing ? store.secret(existing.id).refreshToken : undefined);
      if (!refreshToken) return fail('The provider did not allow offline access. Please try again and accept all permissions.');
      const r = saveAccount({ currentUser: pending.userId ?? null, email: t.email, name: t.name || t.email.split('@')[0], provider: p, config, secret: { refreshToken } });
      rememberAccessToken(r.account.id, t.accessToken, t.expiresAt);
      afterAccountChange(r.userId);
      if (pending.userId) return redirect(res, '/#account-added');
      const code = crypto.randomBytes(24).toString('base64url');
      signinCodes.set(code, { userId: r.userId, at: Date.now(), tries: 0 });
      return redirect(res, `/#signin=${code}`);
    } catch (e) {
      const msg = e instanceof HttpError ? e.message : (e as Error).message || 'Sign-in failed.';
      return fail(/IMAP|incoming/i.test(msg) || e instanceof AuthProblem ? `Signed in, but the mailbox refused the connection. Make sure IMAP is turned on for this account. (${msg})` : msg);
    }
  }

  throw new HttpError(404, 'Not found.');
}

/* ---------- the website (built files in dist/) ---------- */
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
};

async function staticFile(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  let rel = decodeURIComponent(url.pathname);
  let file = path.normalize(path.join(STATIC_DIR, rel));
  if (!file.startsWith(STATIC_DIR)) throw new HttpError(403, 'Forbidden.');
  try {
    if (statSync(file).isDirectory()) file = path.join(file, 'index.html');
  } catch {
    file = path.join(STATIC_DIR, 'index.html'); // single-page app
    rel = '/index.html';
  }
  try {
    await fsp.access(file);
  } catch {
    throw new HttpError(404, 'Not found.');
  }
  const ext = path.extname(file);
  const headers: http.OutgoingHttpHeaders = {
    'content-type': TYPES[ext] || 'application/octet-stream',
    'cache-control': rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  };
  const compressible = /\.(html|js|css|svg|json)$/.test(ext);
  if (compressible && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
    headers['content-encoding'] = 'gzip';
    res.writeHead(200, headers);
    createReadStream(file).pipe(zlib.createGzip()).pipe(res);
  } else {
    res.writeHead(200, headers);
    createReadStream(file).pipe(res);
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  const ip = clientIp(req);
  try {
    if (url.pathname.startsWith('/api/')) {
      if (!allow(ip)) throw new HttpError(429, 'Too many requests. Please slow down.');
      await api(req, res, url);
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      await staticFile(req, res, url);
    } else throw new HttpError(405, 'Method not allowed.');
  } catch (err) {
    const known = err instanceof HttpError;
    const status = known ? err.status : 500;
    if (status === 500) console.error(err);
    // Errors from the mail server (not our bugs) are worth showing as they are.
    const message = known ? err.message : (err as Error)?.message && !(err instanceof TypeError) ? (err as Error).message : 'Something went wrong.';
    if (!res.headersSent) send(req, res, known ? status : 502, { error: message, ...(known && err.extra ? err.extra : {}) });
    else res.end();
  }
});

server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
server.requestTimeout = 180_000;

svc.startAll();
outbox.start();
hosted?.syncAll();
server.listen(PORT, HOST, () => console.log(`Mboux Mail server on http://localhost:${PORT}`));

async function shutdown() {
  server.close();
  outbox.stop();
  await Promise.race([svc.stopAll(), new Promise((r) => setTimeout(r, 3000))]);
  hosted?.close();
  db.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
