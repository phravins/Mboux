/* Mboux Mail server: accounts, mailboxes, live updates and the website itself, on Node's own HTTP server. */
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { promises as fsp, createReadStream, statSync } from 'node:fs';
import { Storage, HttpError, type Delivery } from './storage';
import { sendExternal, outgoingConfigured } from './mailer';
import { ACTION_TYPES, messagesIn, type Action } from '../../src/mail/reducer';
import type { Person } from '../../src/mail/types';
import crypto from 'node:crypto';

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = path.resolve(__dirname, '../../../..'); // app/
const STATIC_DIR = path.join(ROOT, 'dist');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'server', 'data');
const MAX_BODY = 5 * 1024 * 1024;
const MAX_ACTIONS = 1000;

const store = new Storage(DATA_DIR);

/* ---------- live updates (server-sent events), per account ---------- */
interface Listener {
  clientId: string;
  res: http.ServerResponse;
}
const listeners = new Map<string, Set<Listener>>();
function broadcast(email: string, fromClient: string, actions: Action[]) {
  const set = listeners.get(email);
  if (!set) return;
  const payload = `event: actions\ndata: ${JSON.stringify({ from: fromClient, actions })}\n\n`;
  for (const l of set) if (l.clientId !== fromClient) l.res.write(payload);
}

/* Hand new mail to the recipients' open windows. */
function deliver(list: Delivery[]) {
  for (const d of list) broadcast(d.email, '', d.actions);
}

/* ---------- simple per-address rate limit (token bucket) ---------- */
const buckets = new Map<string, { tokens: number; at: number }>();
const RATE = 60; // requests per second
const BURST = 200;
function allow(ip: string) {
  const now = Date.now();
  const b = buckets.get(ip) ?? { tokens: BURST, at: now };
  b.tokens = Math.min(BURST, b.tokens + ((now - b.at) / 1000) * RATE);
  b.at = now;
  if (b.tokens < 1) {
    buckets.set(ip, b);
    return false;
  }
  b.tokens -= 1;
  buckets.set(ip, b);
  return true;
}
setInterval(() => {
  const old = Date.now() - 60_000;
  for (const [ip, b] of buckets) if (b.at < old) buckets.delete(ip);
}, 60_000).unref();

/* ---------- helpers ---------- */
function send(req: http.IncomingMessage, res: http.ServerResponse, status: number, body: unknown) {
  const json = JSON.stringify(body);
  const headers: http.OutgoingHttpHeaders = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  };
  if (json.length > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
    headers['content-encoding'] = 'gzip';
    res.writeHead(status, headers);
    res.end(zlib.gzipSync(json));
  } else {
    res.writeHead(status, headers);
    res.end(json);
  }
}

function readBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'Request too large.'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'Invalid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

function tokenOf(req: http.IncomingMessage, url: URL): string | undefined {
  const h = req.headers.authorization;
  if (h && h.startsWith('Bearer ')) return h.slice(7);
  return url.searchParams.get('token') ?? undefined;
}

function requireUser(req: http.IncomingMessage, url: URL): Person {
  const me = store.whoIs(tokenOf(req, url));
  if (!me) throw new HttpError(401, 'Please sign in again.');
  return me;
}

/* ---------- API ---------- */
async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const route = `${req.method} ${url.pathname}`;
  switch (route) {
    case 'GET /api/health':
      return send(req, res, 200, { ok: true, name: 'mboux', outgoingMail: outgoingConfigured(), incomingMail: !!process.env.INBOUND_KEY, ...store.stats() });

    case 'POST /api/session': {
      const b = await readBody(req);
      const session = await store.signIn(String(b.email ?? ''), String(b.password ?? ''), b.name, !!b.create, String(req.headers['user-agent'] ?? ''));
      return send(req, res, 200, session);
    }

    case 'DELETE /api/session': {
      const t = tokenOf(req, url);
      if (t) store.signOut(t);
      return send(req, res, 200, { ok: true });
    }

    case 'POST /api/password': {
      requireUser(req, url);
      const b = await readBody(req);
      await store.changePassword(tokenOf(req, url)!, b.current, b.next);
      return send(req, res, 200, { ok: true });
    }

    case 'GET /api/sessions': {
      requireUser(req, url);
      return send(req, res, 200, { sessions: store.listSessions(tokenOf(req, url)!) });
    }

    case 'DELETE /api/sessions': {
      requireUser(req, url);
      const id = url.searchParams.get('id');
      return send(req, res, 200, { ended: store.endSessions(tokenOf(req, url)!, id) });
    }

    case 'GET /api/mailbox': {
      const me = requireUser(req, url);
      return send(req, res, 200, { me, state: await store.mailbox(me) });
    }

    case 'GET /api/messages': {
      // Paged and searchable, so very large mailboxes never need to be sent at once.
      const me = requireUser(req, url);
      const state = await store.mailbox(me);
      const box = url.searchParams.get('box') || 'inbox';
      const q = (url.searchParams.get('q') || '').toLowerCase();
      const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
      const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || 50)));
      let list = messagesIn(state, box);
      if (q)
        list = list.filter((m) =>
          [m.subject, m.body, m.from.name, m.from.email].some((s) => s.toLowerCase().includes(q)),
        );
      return send(req, res, 200, { total: list.length, offset, items: list.slice(offset, offset + limit) });
    }

    case 'POST /api/actions': {
      const me = requireUser(req, url);
      const b = await readBody(req);
      const actions: Action[] = Array.isArray(b.actions) ? b.actions : [];
      if (actions.length > MAX_ACTIONS) throw new HttpError(413, 'Too many changes in one request.');
      if (!actions.every((a) => a && typeof a === 'object' && ACTION_TYPES.has(a.type)))
        throw new HttpError(400, 'Unknown change.');
      const result = await store.apply(me, actions);
      broadcast(me.email, String(b.clientId || ''), actions);
      deliver(result.deliveries);
      // Mail to outside addresses goes through the outgoing mail server, then the sender's copy says how it went.
      for (const o of result.outbound) {
        void sendExternal(o.sender, o.to, o.cc, o.subject, o.body).then((status) => deliver([store.markDelivery(me, o.messageId, status)]));
      }
      return send(req, res, 200, { ok: true, applied: actions.length, delivered: result.deliveries.length });
    }

    case 'POST /api/inbound': {
      // For a mail gateway (for example an SMTP relay's inbound webhook). Needs INBOUND_KEY.
      const key = process.env.INBOUND_KEY;
      const given = String(req.headers['x-mboux-key'] || '');
      if (!key) throw new HttpError(403, 'Incoming mail is not enabled on this server (set INBOUND_KEY).');
      if (given.length !== key.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key))) throw new HttpError(401, 'Wrong key.');
      const b = await readBody(req);
      const person = (v: unknown): Person | null => {
        if (typeof v === 'string') {
          const m = v.match(/^(.*?)<([^>]+)>$/);
          const email = (m ? m[2] : v).trim().toLowerCase();
          return email.includes('@') ? { name: m ? m[1].trim().replace(/^"|"$/g, '') : '', email } : null;
        }
        if (v && typeof v === 'object' && typeof (v as Person).email === 'string') return { name: String((v as Person).name || ''), email: (v as Person).email.toLowerCase() };
        return null;
      };
      const list = (v: unknown) => (Array.isArray(v) ? v : v ? String(v).split(',') : []).map(person).filter((x): x is Person => !!x);
      const from = person(b.from);
      const to = list(b.to);
      if (!from || !to.length) throw new HttpError(400, 'A message needs "from" and "to".');
      const r = await store.inbound({
        from,
        to,
        cc: list(b.cc),
        subject: String(b.subject || '').slice(0, 998),
        body: String(b.text ?? b.body ?? '').slice(0, 2_000_000),
        html: b.html ? String(b.html).slice(0, 4_000_000) : undefined,
        date: b.date ? Date.parse(b.date) : undefined,
      });
      deliver(r.deliveries);
      return send(req, res, 200, { ok: true, delivered: r.delivered });
    }

    case 'GET /api/events': {
      const me = requireUser(req, url);
      const clientId = url.searchParams.get('clientId') || '';
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      res.write('retry: 3000\n\n');
      const l: Listener = { clientId, res };
      const set = listeners.get(me.email) ?? new Set<Listener>();
      set.add(l);
      listeners.set(me.email, set);
      const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
      req.on('close', () => {
        clearInterval(ping);
        set.delete(l);
        if (!set.size) listeners.delete(me.email);
      });
      return;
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
  const ip = req.socket.remoteAddress || 'unknown';
  try {
    if (url.pathname.startsWith('/api/')) {
      if (!allow(ip)) throw new HttpError(429, 'Too many requests. Please slow down.');
      await api(req, res, url);
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      await staticFile(req, res, url);
    } else throw new HttpError(405, 'Method not allowed.');
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error(err);
    if (!res.headersSent) send(req, res, status, { error: err instanceof HttpError ? err.message : 'Something went wrong.' });
    else res.end();
  }
});

server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
server.requestTimeout = 30_000;

server.listen(PORT, HOST, () => console.log(`Mboux Mail server on http://localhost:${PORT}`));

async function shutdown() {
  server.close();
  await store.flush();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
