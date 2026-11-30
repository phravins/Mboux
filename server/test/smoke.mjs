// End-to-end test against a real IMAP/SMTP server (GreenMail in Docker).
// Starts GreenMail unless something already listens on 3143, starts Mboux with a throwaway data folder,
// connects an account, and checks mail in both directions through the API and directly over IMAP.
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { rmSync } from 'node:fs';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, '../..');
const dataDir = path.join(here, '.smoke-data');
rmSync(dataDir, { recursive: true, force: true });
const PORT = 8799;
const base = `http://127.0.0.1:${PORT}`;
const MAIL_HOST = process.env.GREENMAIL_HOST || '127.0.0.1';
const IMAP = { host: MAIL_HOST, port: 3143, security: 'none' };
const SMTP = { host: MAIL_HOST, port: 3025, security: 'none' };
const ALICE = 'alice@test.example';
const BOB = 'bob@test.example';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
  if (!ok) failed++;
};

const portOpen = (port) =>
  new Promise((res) => {
    const s = net.connect(port, MAIL_HOST);
    s.once('connect', () => (s.destroy(), res(true)));
    s.once('error', () => res(false));
  });

const imapGreets = (port) =>
  new Promise((res) => {
    const s = net.connect(port, MAIL_HOST);
    const done = (ok) => (s.destroy(), res(ok));
    s.setTimeout(3000, () => done(false));
    s.once('data', (d) => done(/^\* OK/.test(String(d))));
    s.once('error', () => done(false));
    s.once('close', () => done(false));
  });

/* ---------- GreenMail ---------- */
let startedGreenmail = false;
if (!(await portOpen(3143))) {
  console.log('Starting GreenMail…');
  execFileSync('docker', ['rm', '-f', 'mboux-smoke-greenmail'], { stdio: 'ignore' });
  execFileSync('docker', [
    'run', '-d', '--name', 'mboux-smoke-greenmail', '-p', '3025:3025', '-p', '3143:3143',
    '-e', `GREENMAIL_OPTS=-Dgreenmail.setup.test.all -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.users=alice:pw@test.example,bob:pw@test.example -Dgreenmail.users.login=email`,
    'greenmail/standalone:2.1.3',
  ], { stdio: 'ignore' });
  startedGreenmail = true;
  // Docker accepts connections before GreenMail itself is up, so wait for its IMAP greeting, not just the port.
  for (let i = 0; i < 120 && !(await imapGreets(3143)); i++) await wait(500);
}

/* ---------- direct IMAP access, to check what really happened on the server ---------- */
async function imap(user, fn) {
  const c = new ImapFlow({ host: MAIL_HOST, port: 3143, secure: false, doSTARTTLS: false, auth: { user, pass: 'pw' }, logger: false });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    // GreenMail keeps a listener for the last selected folder after logout and crashes when that folder is
    // later deleted; leaving it on INBOX avoids that.
    await c.mailboxOpen('INBOX').catch(() => undefined);
    await c.logout().catch(() => c.close());
  }
}
const inFolder = (user, folder, q = {}) =>
  imap(user, async (c) => {
    const lock = await c.getMailboxLock(folder).catch(() => null);
    if (!lock) return [];
    try {
      const out = [];
      // A flag change made by Mboux's own session can arrive here as an unsolicited "* n FETCH (FLAGS …)", which
      // imapflow hands out with the results; only whole messages count.
      for await (const m of c.fetch(q.all ? '1:*' : { all: true }, { envelope: true, flags: true, uid: true, source: !!q.source })) if (m.envelope) out.push(m);
      return out;
    } catch {
      return [];
    } finally {
      lock.release();
    }
  });
const smtpSend = (from, to, subject, text, extra = {}) =>
  nodemailer.createTransport({ host: MAIL_HOST, port: 3025, secure: false, ignoreTLS: true, auth: { user: from, pass: 'pw' } }).sendMail({ from, to, subject, text, ...extra });

/* ---------- Mboux ---------- */
let server;
let errors = '';
function startServer() {
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(app, 'server/dist/server/src/index.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, HOST: '127.0.0.1', MBOUX_SECRET: 'smoke-test-secret', SYNC_POLL_SECONDS: '5' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => (errors += d));
  server.stdout.on('data', (d) => process.env.SMOKE_VERBOSE && process.stdout.write(d));
}
async function stopServer() {
  server.kill('SIGTERM');
  await new Promise((r) => server.once('exit', r));
}
async function ready() {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(base + '/api/health')).ok) return;
    } catch {}
    await wait(150);
  }
}

/* An authenticator app's code (RFC 6238), written here independently of the server's. */
function totpCode(base32Secret, step) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of base32Secret) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}

const j = async (method, url, body, token) => {
  const r = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => null) };
};

/* Live updates: collects every action pushed to this window. */
function events(token) {
  const seen = [];
  const notices = [];
  const ctrl = new AbortController();
  void (async () => {
    try {
      const r = await fetch(`${base}/api/events?token=${token}&clientId=smoke`, { signal: ctrl.signal });
      const dec = new TextDecoder();
      let buf = '';
      for await (const chunk of r.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const ev = block.match(/^event: (.*)$/m)?.[1];
          const data = block.match(/^data: (.*)$/m)?.[1];
          if (ev === 'actions' && data) seen.push(...JSON.parse(data).actions);
          if (ev === 'notice' && data) notices.push(JSON.parse(data).text);
        }
      }
    } catch {}
  })();
  return {
    seen,
    notices,
    close: () => ctrl.abort(),
    async until(pred, ms = 15000) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const hit = seen.find(pred);
        if (hit) return hit;
        await wait(100);
      }
      return null;
    },
  };
}
const until = async (fn, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await wait(300);
  }
  return null;
};

try {
  startServer();
  await ready();
  const health = await j('GET', '/api/health');
  check('server answers', health.status === 200 && health.data.ok);
  check('reports OAuth as not set up', health.data.oauth.google === false && health.data.oauth.microsoft === false);

  const manual = { provider: 'other', email: ALICE, imap: IMAP, smtp: SMTP, name: 'Alice' };
  const wrong = await j('POST', '/api/connect', { ...manual, password: 'nope' });
  check('refuses a wrong password', wrong.status === 401, wrong.data?.error?.slice(0, 80));
  const conn = await j('POST', '/api/connect', { ...manual, password: 'pw' });
  check('connects with the right password', conn.status === 200 && !!conn.data.token, conn.data?.error);
  const token = conn.data.token;
  const ev = events(token);

  const noAuth = await j('GET', '/api/mailbox');
  check('mailbox needs sign-in', noAuth.status === 401);

  // Let the first sync finish.
  const online = await until(async () => (await j('GET', '/api/mailbox', null, token)).data.state.accounts[0]?.status === 'online');
  check('account comes online', !!online);

  // Incoming mail (IMAP IDLE).
  const subject = `Hello ${Date.now()}`;
  await smtpSend(BOB, ALICE, subject, 'First line\nSecond line', { messageId: '<orig-1@test.example>' });
  const arrived = await ev.until((a) => a.type === 'upsert' && a.message.subject === subject);
  check('new mail appears live', !!arrived);
  const msg = arrived?.message;
  check('in the Inbox, from Bob, unread', msg?.folder === 'inbox' && msg?.from.email === BOB && msg?.read === false);

  const content = await j('GET', `/api/messages/${msg.id}/content`, null, token);
  check('full message loads', content.status === 200 && /Second line/.test(content.data.body));

  // Read and flag go back to the server.
  await j('POST', '/api/actions', { clientId: 'smoke', actions: [{ type: 'read', ids: [msg.id], read: true }, { type: 'flag', ids: [msg.id], flag: 'red' }] }, token);
  const flags = await until(async () => {
    const [m] = (await inFolder(ALICE, 'INBOX')).filter((x) => x.envelope.subject === subject);
    return m && m.flags.has('\\Seen') && m.flags.has('\\Flagged') ? m.flags : null;
  });
  check('read and flag saved on the server', !!flags);

  // Folders.
  await j('POST', '/api/actions', { clientId: 'smoke', actions: [{ type: 'addFolder', folder: { id: 'f:smoke1', name: 'Projects' } }] }, token);
  const made = await until(() => imap(ALICE, async (c) => (await c.list()).some((f) => f.path === 'Projects')));
  check('folder created on the server', !!made);
  await wait(500);
  await j('POST', '/api/actions', { clientId: 'smoke', actions: [{ type: 'move', ids: [msg.id], folder: 'f:smoke1' }] }, token);
  const moved = await until(async () => (await inFolder(ALICE, 'Projects')).some((x) => x.envelope.subject === subject));
  check('message moved on the server', !!moved);
  const still = await j('GET', '/api/mailbox', null, token);
  check('moved message keeps its id', still.data.state.messages.some((m) => m.id === msg.id && m.folder === 'f:smoke1'));

  // Sending, with an attachment and as a reply.
  const up = await fetch(`${base}/api/uploads?name=${encodeURIComponent('notes.txt')}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' },
    body: 'attached text',
  }).then((r) => r.json());
  check('upload stored', !!up.id && up.size === 13);
  const reply = {
    id: 'smoke-reply-1',
    folder: 'sent',
    from: { email: ALICE, name: 'Alice' },
    to: [{ email: BOB, name: 'Bob' }],
    cc: [],
    subject: `Re: ${subject}`,
    body: 'Thanks Bob!\n\n> First line',
    date: Date.now(),
    read: true,
    flag: null,
    attachments: [{ name: 'notes.txt', size: 13, source: { kind: 'upload', id: up.id } }],
    replyOf: { id: msg.id, kind: 'reply' },
  };
  await j('POST', '/api/actions', { clientId: 'smoke', actions: [{ type: 'upsert', message: reply }] }, token);
  const sent = await ev.until((a) => a.type === 'mark' && a.id === reply.id && /^Sent/.test(a.patch?.delivery || ''));
  check('send reports "Sent"', !!sent, ev.seen.filter((a) => a.id === reply.id).map((a) => a.patch?.delivery).join(' | '));
  const got = await until(async () => (await inFolder(BOB, 'INBOX', { source: true })).find((x) => x.envelope.subject === `Re: ${subject}`));
  const raw = got?.source?.toString() || '';
  check('Bob receives the reply', !!got);
  check('reply is threaded (In-Reply-To)', /In-Reply-To:\s*<orig-1@test\.example>/i.test(raw));
  check('reply carries the attachment', /filename="?notes\.txt/i.test(raw));
  const copy = await until(async () => (await inFolder(ALICE, 'Sent')).some((x) => x.envelope.subject === `Re: ${subject}`));
  check('a copy is saved in Sent', !!copy);
  const answered = await until(async () => (await inFolder(ALICE, 'Projects')).find((x) => x.flags.has('\\Answered')));
  check('original is marked answered', !!answered);

  // Drafts are saved to the server after a pause.
  const draft = { ...reply, id: 'smoke-draft-1', folder: 'drafts', subject: 'Draft in progress', attachments: [], replyOf: undefined };
  await j('POST', '/api/actions', { clientId: 'smoke', actions: [{ type: 'upsert', message: draft }] }, token);
  const savedDraft = await until(async () => (await inFolder(ALICE, 'Drafts')).some((x) => x.envelope.subject === 'Draft in progress'), 15000);
  check('draft saved in Drafts', !!savedDraft);
  await j('POST', '/api/actions', { clientId: 'smoke', actions: [{ type: 'upsert', message: { ...draft, subject: 'Draft edited' } }] }, token);
  const replaced = await until(async () => {
    const list = await inFolder(ALICE, 'Drafts');
    return list.length === 1 && list[0].envelope.subject === 'Draft edited';
  }, 15000);
  check('edited draft replaces the old copy', !!replaced);

  // A draft written in another mail app, with an attachment, sent from Mboux. The attachment exists only in
  // the server's Drafts copy, and the app deletes the draft in the same batch as sending.
  const boundary = 'smoke-b';
  const rawDraft = [
    `From: Alice <${ALICE}>`, `To: Bob <${BOB}>`, 'Subject: Plan attached', 'Message-ID: <draft-2@test.example>',
    'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${boundary}"`, '',
    `--${boundary}`, 'Content-Type: text/plain; charset=utf-8', '', 'See the plan.', '',
    `--${boundary}`, 'Content-Type: text/plain; name="plan.txt"', 'Content-Disposition: attachment; filename="plan.txt"', '', 'the plan', '',
    `--${boundary}--`, '',
  ].join('\r\n');
  await imap(ALICE, (c) => c.append('Drafts', rawDraft, ['\\Draft', '\\Seen']));
  const draft2 = await until(async () => {
    const m = (await j('GET', '/api/mailbox', null, token)).data.state.messages.find((x) => x.folder === 'drafts' && x.subject === 'Plan attached');
    return m?.attachments?.find((a) => a.name === 'plan.txt' && a.id) ? m : null;
  }, 20000);
  check('draft from another app syncs with its attachment', !!draft2);
  const part = draft2?.attachments.find((a) => a.name === 'plan.txt');
  const sendDraft = {
    ...draft2,
    id: 'smoke-sent-2',
    folder: 'sent',
    body: 'See the plan.',
    attachments: [{ ...part, source: { kind: 'part', messageId: draft2?.id, part: part?.id } }],
  };
  await j('POST', '/api/actions', { clientId: 'smoke', actions: [{ type: 'upsert', message: sendDraft }, { type: 'remove', id: draft2?.id }] }, token);
  const got2 = await until(async () => (await inFolder(BOB, 'INBOX', { source: true })).find((x) => x.envelope.subject === 'Plan attached'), 20000);
  check('sent draft carries its attachment', /filename="?plan\.txt/i.test(got2?.source?.toString() || '') && /the plan/.test(got2?.source?.toString() || ''));
  const draftGone = await until(async () => !(await inFolder(ALICE, 'Drafts')).some((x) => x.envelope.subject === 'Plan attached'), 15000);
  check('sent draft removed from Drafts', !!draftGone);

  // Mail changed in another app shows up here.
  await imap(ALICE, async (c) => {
    const lock = await c.getMailboxLock('Projects');
    try {
      await c.messageFlagsRemove({ all: true }, ['\\Seen']);
    } finally {
      lock.release();
    }
  });
  const unread = await until(async () => (await j('GET', '/api/mailbox', null, token)).data.state.messages.find((m) => m.id === msg.id && !m.read), 20000);
  check('changes made elsewhere sync back', !!unread);

  // Delete.
  await j('POST', '/api/actions', { clientId: 'smoke', actions: [{ type: 'destroy', ids: [msg.id] }] }, token);
  const gone = await until(async () => !(await inFolder(ALICE, 'Projects')).length);
  check('deleted on the server', !!gone);

  // Rename and delete the folder.
  await j('POST', '/api/actions', { clientId: 'smoke', actions: [{ type: 'renameFolder', id: 'f:smoke1', name: 'Work' }] }, token);
  const renamed = await until(() => imap(ALICE, async (c) => (await c.list()).some((f) => f.path === 'Work')));
  check('folder renamed on the server', !!renamed);
  await j('POST', '/api/actions', { clientId: 'smoke', actions: [{ type: 'deleteFolder', id: 'f:smoke1' }] }, token);
  const removed = await until(() => imap(ALICE, async (c) => !(await c.list()).some((f) => f.path === 'Work')));
  check('folder deleted on the server', !!removed);

  // Survives a restart.
  ev.close();
  await stopServer();
  startServer();
  await ready();
  const after = await j('GET', '/api/mailbox', null, token);
  check('still signed in after a restart', after.status === 200);
  check('cached mail is still there', after.data?.state.messages.some((m) => m.id === reply.id));

  const searched = await j('GET', `/api/search?q=${encodeURIComponent('Thanks Bob')}`, null, token);
  check('search finds the sent message', searched.data?.items?.some((m) => m.id === reply.id));

  const accounts = await j('GET', '/api/accounts', null, token);
  check('account list has no secrets', accounts.status === 200 && !JSON.stringify(accounts.data).includes('"pw"'));

  // Two-factor sign-in works for any account, not only mailboxes on Mboux's own server.
  const setup = await j('POST', '/api/security/2fa/setup', {}, token);
  const step = Math.floor(Date.now() / 30000);
  const en = await j('POST', '/api/security/2fa/enable', { code: totpCode(setup.data?.secret ?? '', step) }, token);
  check('two-factor sign-in turns on for an IMAP account', en.status === 200 && en.data.recoveryCodes?.length === 10, JSON.stringify(en.data));
  const noCode = await j('POST', '/api/connect', { ...manual, password: 'pw' });
  check('… signing in then asks for a code', noCode.status === 401 && noCode.data?.needCode === true, JSON.stringify(noCode.data));
  const withCode = await j('POST', '/api/connect', { ...manual, password: 'pw', code: totpCode(setup.data.secret, step + 1) });
  check('… and works with one', withCode.status === 200 && !!withCode.data.token, JSON.stringify(withCode.data));
  check('… adding a mailbox while signed in needs no code', (await j('POST', '/api/connect', { ...manual, password: 'pw' }, token)).status === 200);
  const off = await j('POST', '/api/security/2fa/disable', { code: en.data.recoveryCodes[0] }, token);
  check('… and turns off with a recovery code', off.status === 200 && (await j('GET', '/api/security', null, token)).data?.twoFactor?.enabled === false);
  if (ev.notices.length) console.log('Notices:', ev.notices);
} catch (e) {
  console.error(e);
  failed++;
} finally {
  if (server && server.exitCode === null) await stopServer();
  if (startedGreenmail && !process.env.SMOKE_KEEP) execFileSync('docker', ['rm', '-f', 'mboux-smoke-greenmail'], { stdio: 'ignore' });
  rmSync(dataDir, { recursive: true, force: true });
}

if (errors.trim()) console.log('\nServer errors:\n' + errors.trim());
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
