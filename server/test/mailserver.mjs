// End-to-end test of the mail server Mboux hosts: Mboux, Postfix, Dovecot, Rspamd, ClamAV and Redis together in
// Docker, talking real SMTP and IMAP. Run after `npm run build:server`:
//   npm run test:mailserver
// It starts the stack as compose project "mboux-test" (its own ports, network and volumes; see mailserver.env),
// and removes it afterwards.
//   MAILSERVER_KEEP=1            leave it running, to look around after a failure
//   MAILSERVER_REUSE=1           use a "mboux-test" stack that is already running
//   MAILSERVER_SKIP_APP_BUILD=1  don't build the mboux image (use one already tagged mboux-test-mboux)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import { pdf, docx } from './documents.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const ENV_FILE = path.join(here, 'mailserver.env');
const env = Object.fromEntries(
  readFileSync(ENV_FILE, 'utf8')
    .split('\n')
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
);
const HOST = '127.0.0.1';
const base = `http://${HOST}:${env.MBOUX_HTTP_PORT}`;
const D = env.MAIL_DOMAIN;
const ALICE = `alice@${D}`;
const BOB = `bob@${D}`;
const PW = { alice: 'alice-password-1', bob: 'bob-password-1', admin: 'admin-password-1' };
const GTUBE = 'XJS*C4JDBQADN1.NSBN3*2IDNEN*GTUBE-STANDARD-ANTI-UBE-TEST-EMAIL*C.34X';
const EICAR = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra && !ok ? '  ' + extra : ''}`);
  if (!ok) failed++;
};
async function until(fn, ms = 20_000, step = 500) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => undefined);
    if (v || Date.now() > end) return v;
    await wait(step);
  }
}

const compose = (args, input) =>
  execFileSync('docker', ['compose', '-p', 'mboux-test', '-f', 'compose.yaml', '-f', path.join(here, 'mailserver.compose.yaml'), '--env-file', ENV_FILE, ...args], { cwd: root, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] });
const cli = (args, input) => compose(['exec', '-T', 'mboux', 'node', '--disable-warning=ExperimentalWarning', 'server/dist/server/src/mailserver/cli.js', ...args], input);
/* How many messages Rspamd has been taught (the per-class figures in /stat only refresh every minute or two). */
const learned = () => Number(JSON.parse(compose(['exec', '-T', 'dovecot', 'curl', '-s', 'http://rspamd:11334/stat'])).learned ?? 0);

const portOpen = (port) =>
  new Promise((res) => {
    const s = net.connect(Number(port), HOST);
    s.once('connect', () => (s.destroy(), res(true)));
    s.once('error', () => res(false));
  });

/* ---------- the stack ---------- */
if (!process.env.MAILSERVER_REUSE) {
  console.log('Building and starting the mail stack (compose project mboux-test)…');
  compose(['down', '-v', '--remove-orphans']);
  compose(process.env.MAILSERVER_SKIP_APP_BUILD ? ['build', 'postfix', 'dovecot', 'rspamd', 'clamav', 'caddy', 'unbound', 'pebble'] : ['build']);
  compose(['up', '-d', '--no-build']);
}

async function api(method, p, token, body) {
  const r = await fetch(base + p, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
/* Sign-in routes allow ten tries at once, then one every six seconds; this test makes more than ten in a row. */
async function apiPatient(method, p, token, body) {
  for (let i = 0; ; i++) {
    const r = await api(method, p, token, body);
    if (r.status !== 429 || i === 5) return r;
    await new Promise((ok) => setTimeout(ok, 6500));
  }
}
const actions = (token, list) => api('POST', '/api/actions', token, { clientId: 'mailserver-test', actions: list });

/* Over IMAPS, as any mail app would. The test stack's certificate is self-signed, so it isn't checked here. */
async function imap(user, pass, fn) {
  const c = new ImapFlow({ host: HOST, port: Number(env.IMAPS_PORT), secure: true, tls: { rejectUnauthorized: false }, auth: { user, pass }, logger: false });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.logout().catch(() => c.close());
  }
}
const messages = (user, pass, folder) =>
  imap(user, pass, async (c) => {
    const lock = await c.getMailboxLock(folder);
    try {
      const out = [];
      if (c.mailbox.exists)
        for await (const m of c.fetch('1:*', { envelope: true, flags: true, source: true })) {
          const head = m.source.toString('utf8').split(/\r?\n\r?\n/)[0];
          out.push({ subject: m.envelope.subject, from: m.envelope.from?.[0]?.address, flags: [...m.flags], head });
        }
      return out;
    } finally {
      lock.release();
    }
  });
const findIn = (user, pass, folder, subject, ms) => until(async () => (await messages(user, pass, folder)).find((m) => m.subject === subject), ms);

const mx = nodemailer.createTransport({ host: HOST, port: Number(env.SMTP_PORT), secure: false, ignoreTLS: true, name: 'mx.outside.example' });
const inbound = (m) =>
  mx.sendMail({ from: 'carol@outside.example', date: new Date(), ...m }).then(
    () => 'accepted',
    (e) => `${e.responseCode || ''} ${e.response || e.message}`,
  );
const submit = (user, pass, m, port = env.SUBMISSION_PORT) =>
  nodemailer
    .createTransport({
      host: HOST,
      port: Number(port),
      secure: port === env.SUBMISSIONS_PORT,
      requireTLS: port !== env.SUBMISSIONS_PORT,
      tls: { rejectUnauthorized: false },
      auth: { user, pass },
    })
    .sendMail(m)
    .then(
      () => 'accepted',
      (e) => `${e.responseCode || ''} ${e.response || e.message}`,
    );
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
const imapOk = (user, pass) => imap(user, pass, async () => true).catch(() => false);

const unique = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

try {
  const up = await until(async () => (await api('GET', '/api/health')).data?.mail?.domain === D, 120_000, 1000);
  check('Mboux is up and hosting mail', !!up);
  check('Postfix and Dovecot are listening', !!(await until(async () => (await portOpen(env.SMTP_PORT)) && (await portOpen(env.IMAPS_PORT)), 120_000, 1000)));
  check('Rspamd is ready', !!(await until(async () => /pong/.test(compose(['exec', '-T', 'dovecot', 'curl', '-s', 'http://rspamd:11334/ping'])), 120_000, 1000)));

  /* ---------- the server's own DNS resolver ---------- */
  const lookup = compose(['exec', '-T', 'mboux', 'node', '-e',
    `const r = new (require('node:dns').promises.Resolver)(); r.setServers(['${env.UNBOUND_IP}']); r.resolve4('localhost').then((a) => console.log(a.join(',')), (e) => console.log('ERR ' + e.code));`]).trim();
  check('unbound answers the other containers', lookup === '127.0.0.1', lookup);

  /* ---------- TLS: Caddy gets the certificate, Postfix and Dovecot pick it up ---------- */
  const issuerOf = (port) =>
    new Promise((res) => {
      const s = tls.connect({ host: HOST, port: Number(port), servername: env.MAIL_HOSTNAME, rejectUnauthorized: false }, () => {
        const c = s.getPeerCertificate();
        s.end();
        res({ issuer: c?.issuer?.CN ?? '', subject: c?.subject?.CN ?? '', san: c?.subjectaltname ?? '' });
      });
      s.on('error', () => res(null));
      s.setTimeout(5000, () => (s.destroy(), res(null)));
    });
  const fromAcme = (c) => !!c && /pebble/i.test(c.issuer) && c.san.includes(`DNS:${env.MAIL_HOSTNAME}`);
  check('Dovecot (993) switches to the certificate Caddy obtained', !!(await until(async () => fromAcme(await issuerOf(env.IMAPS_PORT)), 180_000, 2000)), JSON.stringify(await issuerOf(env.IMAPS_PORT)));
  check('… and Postfix (465) too', !!(await until(async () => fromAcme(await issuerOf(env.SUBMISSIONS_PORT)), 60_000, 2000)), JSON.stringify(await issuerOf(env.SUBMISSIONS_PORT)));
  const httpsGet = (p, headers = {}) =>
    new Promise((res) => {
      const req = https.get({ host: HOST, port: Number(env.HTTPS_PORT), path: p, servername: env.MAIL_HOSTNAME, headers: { host: env.MAIL_HOSTNAME, ...headers }, rejectUnauthorized: false }, (r) => {
        const cert = r.socket.getPeerCertificate();
        let body = '';
        r.on('data', (d) => {
          body += d;
          if (headers.accept === 'text/event-stream' && body.includes('retry:')) (req.destroy(), res({ status: r.statusCode, body, cert }));
        });
        r.on('end', () => res({ status: r.statusCode, body, cert }));
      });
      req.on('error', () => res(null));
      req.setTimeout(8000, () => (req.destroy(), res(null)));
    });
  const web = await until(async () => {
    const r = await httpsGet('/api/health');
    return r && r.status === 200 && /pebble/i.test(r.cert?.issuer?.CN ?? '') ? r : null;
  }, 60_000, 2000);
  check('the web app is served over HTTPS by Caddy', !!web && JSON.parse(web.body).mail?.domain === D);

  /* ---------- mailboxes ---------- */
  cli(['add', 'admin', '--quota', '0', '--password-stdin'], PW.admin);
  cli(['add', 'alice', '--name', 'Alice Example', '--password-stdin'], PW.alice);
  cli(['add', 'bob', '--password-stdin'], PW.bob);
  const list = cli(['list']);
  check('admin command creates mailboxes', list.includes(ALICE) && list.includes(BOB));
  check('postmaster@ goes to MAIL_POSTMASTER', /system postmaster@mboux\.example/.test(list));
  check('dovecot accepts the password Mboux hashed', /auth succeeded/.test(compose(['exec', '-T', 'dovecot', 'doveadm', 'auth', 'test', ALICE, PW.alice])));

  const d = await api('POST', '/api/discover', null, { email: ALICE });
  check('discovery points hosted addresses at this server', d.data.source === 'hosted' && d.data.config.imap.host === env.MAIL_HOSTNAME && d.data.config.imap.port === 993);

  const bad = await api('POST', '/api/connect', null, { provider: 'other', email: ALICE, password: 'wrong' });
  check('a wrong password is refused', bad.status === 401);
  const c = await api('POST', '/api/connect', null, { provider: 'other', email: ALICE, password: PW.alice });
  const T = c.data.token;
  check('signing in with a hosted address works like any other mailbox', c.status === 200 && !!T && c.data.me.name === 'Alice Example', JSON.stringify(c.data));
  const online = await until(async () => (await api('GET', '/api/accounts', T)).data.accounts?.[0]?.status === 'online', 30_000);
  check('the account syncs', !!online);
  const sse = await httpsGet(`/api/events?token=${encodeURIComponent(T)}&clientId=mailserver-test-sse`, { accept: 'text/event-stream' });
  check('live updates (server-sent events) stream through Caddy', !!sse && sse.status === 200 && sse.body.includes('retry:'), JSON.stringify(sse && { status: sse.status, body: sse.body.slice(0, 80) }));
  const acc = (await api('GET', '/api/accounts', T)).data.accounts[0];
  check('account settings show what to use in other mail apps', acc.imap.host === env.MAIL_HOSTNAME && acc.smtp.port === 465);

  const s1 = await api('POST', '/api/signup', null, { email: 'dave', password: 'dave-password-1', name: 'Dave' });
  check('sign-up creates an address and signs in', s1.status === 200 && s1.data.me?.email === `dave@${D}`, JSON.stringify(s1.data));
  check('sign-up refuses a taken address', (await api('POST', '/api/signup', null, { email: 'dave', password: 'dave-password-2' })).status === 409);
  check('sign-up refuses reserved names', (await api('POST', '/api/signup', null, { email: 'postmaster', password: 'xxxxxxxxxx' })).status === 400);

  /* ---------- sending ---------- */
  const subject1 = `Hello Bob ${unique()}`;
  await actions(T, [
    { type: 'upsert', message: { id: `m-${unique()}`, folder: 'sent', from: { name: 'Alice Example', email: ALICE }, to: [{ name: 'Bob', email: BOB }], cc: [], subject: subject1, body: 'Through Postfix, Rspamd and Dovecot.', date: Date.now(), read: true, flag: null } },
  ]);
  const got = await findIn(BOB, PW.bob, 'INBOX', subject1);
  check('mail sent from Mboux arrives', !!got);
  check('… signed with DKIM for the domain', /DKIM-Signature:[^]*?d=mboux\.example;[^]*?s=sig1;/i.test(got?.head ?? ''));
  check('… and sealed with ARC', /ARC-Seal:/i.test(got?.head ?? ''));
  check('… and filed in Sent', !!(await findIn(ALICE, PW.alice, 'Sent', subject1)));
  const sent = await until(async () => (await api('GET', '/api/messages?box=sent', T)).data.items?.find((m) => m.subject === subject1 && m.delivery === 'Sent'));
  check('… and the app shows it as sent', !!sent);

  /* ---------- incoming: spam and viruses ---------- */
  const plain = `Plain hello ${unique()}`;
  check('mail from outside is accepted', (await inbound({ to: BOB, subject: plain, text: `Hello Bob ${unique()}` })) === 'accepted');
  const plainGot = await findIn(BOB, PW.bob, 'INBOX', plain);
  check('… with the checks written in Authentication-Results', /Authentication-Results:/i.test(plainGot?.head ?? ''));
  check('GTUBE spam is refused at SMTP time', /^554 .*Gtube/i.test(await inbound({ to: BOB, subject: 'Spam', text: `Buy ${GTUBE}` })));
  const junkSubject = `Probably spam ${unique()}`;
  check('likely spam is accepted…', (await inbound({ to: BOB, subject: junkSubject, text: `Buy Y${GTUBE.slice(1)}` })) === 'accepted');
  check('… and filed in Junk', !!(await findIn(BOB, PW.bob, 'Junk', junkSubject)));
  check('a virus is refused', /^554 .*virus/i.test(await inbound({ to: BOB, subject: 'Virus', text: 'See attached', attachments: [{ filename: 'eicar.com', content: EICAR }] })));
  check('unknown addresses are refused', /^550/.test(await inbound({ to: `nobody@${D}`, subject: 'x', text: 'x' })));
  check('the server is no open relay', /^554 .*Relay access denied/i.test(await inbound({ to: 'someone@gmail.com', subject: 'x', text: 'x' })));

  /* ---------- profile → server: aliases, blocked senders, rules, auto-reply ---------- */
  await actions(T, [
    {
      type: 'profile',
      patch: {
        aliases: [
          { id: 'a1', address: `ali@${D}`, label: 'Alias', color: '#007aff', enabled: true },
          { id: 'a2', address: BOB, label: 'Alias', color: '#007aff', enabled: true },
        ],
        blocked: ['spammer@outside.example', '@blocked.example'],
        rules: [
          { id: 'r1', field: 'subject', contains: 'invoice', action: 'move', folder: 'archive' },
          { id: 'r2', field: 'from', contains: 'boss@', action: 'flag' },
        ],
      },
    },
    { type: 'settings', patch: { autoReply: true, autoReplyText: 'Away until Monday.' } },
  ]);
  const fixed = await until(async () => {
    const p = (await api('GET', '/api/mailbox', T)).data.state.profile;
    return p.aliases.length === 1 && p.aliases[0].address === `ali@${D}` ? p : null;
  });
  check("an alias someone else has is taken back out of the profile", !!fixed);
  check('the filters are on the server', !!(await until(async () => /vacation :days 4/.test(compose(['exec', '-T', 'dovecot', 'doveadm', 'sieve', 'get', '-u', ALICE, 'mboux'])))));

  const tag = unique();
  await inbound({ from: 'spammer@outside.example', to: ALICE, subject: `Blocked ${tag}`, text: 'x' });
  await inbound({ from: 'someone@blocked.example', to: ALICE, subject: `Blocked domain ${tag}`, text: 'x' });
  await inbound({ from: 'shop@outside.example', to: ALICE, subject: `Your invoice ${tag}`, text: 'x' });
  await inbound({ from: 'boss@outside.example', to: ALICE, subject: `From the boss ${tag}`, text: 'x' });
  check('blocked senders go to the Bin', !!(await findIn(ALICE, PW.alice, 'Trash', `Blocked ${tag}`)));
  check('blocked domains go to the Bin', !!(await findIn(ALICE, PW.alice, 'Trash', `Blocked domain ${tag}`)));
  check('a rule moves mail to Archive', !!(await findIn(ALICE, PW.alice, 'Archive', `Your invoice ${tag}`)));
  const boss = await findIn(ALICE, PW.alice, 'INBOX', `From the boss ${tag}`);
  check('a rule flags mail orange', !!boss && boss.flags.includes('\\Flagged') && boss.flags.includes('$MailFlagBit0'), JSON.stringify(boss?.flags));

  check('Bob may send over submission (587, STARTTLS)', (await submit(BOB, PW.bob, { from: BOB, to: `ali@${D}`, subject: `Via the alias ${tag}`, text: 'Hi Alice' })) === 'accepted');
  check('mail to an alias arrives', !!(await findIn(ALICE, PW.alice, 'INBOX', `Via the alias ${tag}`)));
  const reply = await findIn(BOB, PW.bob, 'INBOX', `Re: Via the alias ${tag}`);
  check('the auto-reply answers, from the alias', !!reply && reply.from === `ali@${D}` && /Auto-Submitted: auto-replied/i.test(reply.head));
  check('… signed with DKIM', /DKIM-Signature:[^]*?d=mboux\.example;/i.test(reply?.head ?? ''));
  check('nobody can send as someone else', /^553 .*not owned/i.test(await submit(BOB, PW.bob, { from: ALICE, to: 'carol@outside.example', subject: 'Spoof', text: 'x' })));
  const plainSubmit = await nodemailer
    .createTransport({ host: HOST, port: Number(env.SUBMISSION_PORT), secure: false, ignoreTLS: true, auth: { user: BOB, pass: PW.bob } })
    .sendMail({ from: BOB, to: ALICE, subject: 'x', text: 'x' })
    .then(() => 'accepted', (e) => String(e.response || e.message));
  check('submission refuses to sign in without TLS', plainSubmit !== 'accepted', plainSubmit);

  /* ---------- Junk teaches Rspamd ---------- */
  const learnSubject = `Learn from this ${tag}`;
  const words = 'cheap watches limited offer exclusive deal discount premium luxury replica bargain unbeatable price today only hurry';
  const learnMid = `<learn-${tag}@outside.example>`;
  await inbound({ to: ALICE, subject: learnSubject, messageId: learnMid, text: `${words} ${tag} ${words.split(' ').reverse().join(' ')}` });
  const learnId = (await until(async () => (await api('GET', '/api/messages?box=inbox', T)).data.items?.find((m) => m.subject === learnSubject), 30_000))?.id;
  check('new mail shows up in the app straight away (IMAP IDLE)', !!learnId);
  const n0 = learned();
  await actions(T, [{ type: 'move', ids: [learnId], folder: 'junk' }]);
  check('moving mail into Junk teaches Rspamd it is spam', !!(await until(async () => learned() > n0, 90_000, 1000)));
  const n1 = learned();
  await actions(T, [{ type: 'move', ids: [learnId], folder: 'inbox' }]);
  // Rspamd may have learned it as ham by itself on arrival (autolearn); then it says so instead of counting it again.
  const toldHam = () => learned() > n1 || compose(['logs', 'rspamd']).split('\n').some((l) => l.includes(learnMid) && /already learned as ham/.test(l));
  check('moving it out again teaches Rspamd it is not', !!(await until(async () => toldHam(), 90_000, 1000)));

  /* ---------- a custom domain nobody has verified can't be used to send ---------- */
  // Claimed through the API without its DNS being checked (only possible with MAIL_DNS_CHECKS=yes in real life, so
  // the directory is changed here directly, as a claim that hasn't been verified yet).
  compose(['exec', '-T', 'mboux', 'node', '-e',
    `const {Directory}=require('./server/dist/server/src/mailserver/directory.js');const d=new Directory('/var/lib/mboux/directory/directory.db');` +
    `d.claimDomain('not-mine.example','${BOB}');d.syncAliases('${BOB}','domain',[{address:'ceo@not-mine.example',active:true}]);d.close();`]);
  check('nobody can send as an address at an unverified domain', /^553/.test(await submit(BOB, PW.bob, { from: 'ceo@not-mine.example', to: ALICE, subject: 'Spoof', text: 'x' })));
  check('… and mail to it is refused', /^55\d/.test(await inbound({ to: 'ceo@not-mine.example', subject: 'x', text: 'x' })));

  /* ---------- Hide My Address and a custom domain ---------- */
  const relay = `quiet_otter_${tag.slice(-4)}@${env.MAIL_RELAY_DOMAIN || `privaterelay.${D}`}`;
  const paused = `misty_maple_${tag.slice(-4)}@${env.MAIL_RELAY_DOMAIN || `privaterelay.${D}`}`;
  await actions(T, [
    {
      type: 'profile',
      patch: {
        plan: '50',
        hidden: [
          { id: 'h1', address: relay, label: 'Shop', note: '', active: true, created: Date.now() },
          { id: 'h2', address: paused, label: 'Old', note: '', active: false, created: Date.now() },
        ],
        domain: { name: 'alice-family.example', verified: true, addresses: ['hello@alice-family.example'] },
      },
    },
  ]);
  await until(async () => /receiving mail/.test(cli(['domains']).split('\n').find((l) => l.startsWith('alice-family.example')) ?? ''));
  check('a relay address delivers', (await inbound({ to: relay, subject: `Relay ${tag}`, text: 'x' })) === 'accepted' && !!(await findIn(ALICE, PW.alice, 'INBOX', `Relay ${tag}`)));
  check('a paused relay address refuses mail', /^550/.test(await inbound({ to: paused, subject: 'x', text: 'x' })));
  check('a custom domain address delivers', (await inbound({ to: 'hello@alice-family.example', subject: `Domain ${tag}`, text: 'x' })) === 'accepted' && !!(await findIn(ALICE, PW.alice, 'INBOX', `Domain ${tag}`)));
  check('other addresses at the custom domain are refused', /^550/.test(await inbound({ to: 'nobody@alice-family.example', subject: 'x', text: 'x' })));
  check('Alice may send as her custom domain (465, TLS)', (await submit(ALICE, PW.alice, { from: 'hello@alice-family.example', to: BOB, subject: `From my domain ${tag}`, text: 'x' }, env.SUBMISSIONS_PORT)) === 'accepted');
  const fromDomain = await findIn(BOB, PW.bob, 'INBOX', `From my domain ${tag}`);
  check('… signed with that domain’s own DKIM key', /DKIM-Signature:[^]*?d=alice-family\.example;/i.test(fromDomain?.head ?? ''));
  check('… but not as a paused relay', /^553/.test(await submit(ALICE, PW.alice, { from: paused, to: BOB, subject: 'x', text: 'x' })));

  const ov = (await api('GET', '/api/mailserver', T)).data;
  const mine = ov.mailboxes?.[0];
  check('the overview shows storage used and allowed', mine?.quota?.used > 0 && mine.quota.limit === 5120 * 1024 * 1024, JSON.stringify(mine?.quota));
  check('… the extra addresses', mine?.addresses?.some((a) => a.address === `ali@${D}`) && mine.addresses.some((a) => a.address === paused && !a.active));
  check('… and the custom domain’s DNS records', mine?.customDomain?.active && mine.customDomain.records.some((r) => r.name === 'sig1._domainkey.alice-family.example'));

  const serverInbox = (await messages(ALICE, PW.alice, 'INBOX')).map((m) => m.subject).sort();
  const appInbox = await until(async () => {
    const items = (await api('GET', '/api/messages?box=inbox&limit=500', T)).data.items.map((m) => m.subject).sort();
    return JSON.stringify(items) === JSON.stringify(serverInbox) ? items : null;
  }, 30_000);
  check('the app has exactly what the server has in the Inbox', !!appInbox, JSON.stringify(serverInbox));

  /* ---------- password change ---------- */
  check('a password change needs the current one', (await api('POST', '/api/mailserver/password', T, { current: 'nope', password: 'alice-password-2' })).status === 401);
  check('the password can be changed', (await api('POST', '/api/mailserver/password', T, { current: PW.alice, password: 'alice-password-2' })).status === 200);
  check('… the old one stops working', await imap(ALICE, PW.alice, async () => false).catch(() => true));
  PW.alice = 'alice-password-2';
  check('… and Mboux stays connected', !!(await until(async () => (await api('GET', '/api/accounts', T)).data.accounts?.[0]?.status === 'online', 30_000)));

  /* ---------- app passwords ---------- */
  const ap = await api('POST', '/api/mailserver/app-passwords', T, { name: 'Test phone' });
  check('an app password can be made', ap.status === 200 && /^[a-z]{4}(-[a-z]{4}){3}$/.test(ap.data.password ?? ''), JSON.stringify(ap.data));
  check('… it signs in to IMAP', await imapOk(ALICE, ap.data.password));
  check('… typed without its dashes too', await imapOk(ALICE, ap.data.password.replace(/-/g, '')));
  check('… and sends over SMTP', (await submit(ALICE, ap.data.password, { from: ALICE, to: BOB, subject: `Via an app password ${tag}`, text: 'x' }, env.SUBMISSIONS_PORT)) === 'accepted');
  check('the account page lists it (without the password)', JSON.stringify((await api('GET', '/api/mailserver', T)).data.mailboxes[0].appPasswords).includes('Test phone') && !JSON.stringify((await api('GET', '/api/mailserver', T)).data).includes(ap.data.password));

  /* ---------- two-factor sign-in ---------- */
  const setup = await api('POST', '/api/security/2fa/setup', T, {});
  check('turning on two-factor sign-in gives a key for the authenticator app', setup.status === 200 && /^[A-Z2-7]{32}$/.test(setup.data.secret ?? '') && setup.data.uri.startsWith('otpauth://totp/'));
  check('… a wrong code doesn’t turn it on', (await apiPatient('POST', '/api/security/2fa/enable', T, { code: '000000' })).status === 400);
  const step = Math.floor(Date.now() / 30000);
  const en = await apiPatient('POST', '/api/security/2fa/enable', T, { code: totpCode(setup.data.secret, step) });
  check('… the right one does, and gives 10 recovery codes', en.status === 200 && en.data.recoveryCodes?.length === 10, JSON.stringify(en.data));
  check('then the mailbox password no longer works in mail apps', !(await imapOk(ALICE, PW.alice)));
  check('… app passwords still do', await imapOk(ALICE, ap.data.password));
  const subject2fa = `Sent with two-factor on ${tag}`;
  await actions(T, [{ type: 'upsert', message: { id: `m-${unique()}`, folder: 'sent', from: { name: 'Alice', email: ALICE }, to: [{ name: 'Bob', email: BOB }], cc: [], subject: subject2fa, body: 'x', date: Date.now(), read: true, flag: null } }]);
  check('… and Mboux itself keeps sending (it has an app password of its own)', !!(await findIn(BOB, PW.bob, 'INBOX', subject2fa)));
  const noCode = await apiPatient('POST', '/api/connect', null, { provider: 'other', email: ALICE, password: PW.alice });
  check('signing in now asks for a code', noCode.status === 401 && noCode.data.needCode === true, JSON.stringify(noCode));
  check('… refuses a wrong one', (await apiPatient('POST', '/api/connect', null, { provider: 'other', email: ALICE, password: PW.alice, code: '123456' })).data.needCode === true);
  const signInCode = totpCode(setup.data.secret, step + 1);
  const withCode = await apiPatient('POST', '/api/connect', null, { provider: 'other', email: ALICE, password: PW.alice, code: signInCode });
  check('… and signs in with the right one', withCode.status === 200 && !!withCode.data.token, JSON.stringify(withCode.data));
  check('… which works only once', (await apiPatient('POST', '/api/connect', null, { provider: 'other', email: ALICE, password: PW.alice, code: signInCode })).status === 401);
  const rc = en.data.recoveryCodes[0];
  check('a recovery code signs in instead', (await apiPatient('POST', '/api/connect', null, { provider: 'other', email: ALICE, password: PW.alice, code: rc })).status === 200);
  check('… once', (await apiPatient('POST', '/api/connect', null, { provider: 'other', email: ALICE, password: PW.alice, code: rc })).status === 401);
  check('a wrong password is still refused before any code is asked for', (await apiPatient('POST', '/api/connect', null, { provider: 'other', email: ALICE, password: 'wrong', code: en.data.recoveryCodes[1] })).data.needCode !== true);
  check('revoking an app password signs that app out', (await api('DELETE', `/api/mailserver/app-passwords/${ap.data.id}`, T)).status === 200 && !(await imapOk(ALICE, ap.data.password)));
  check('two-factor sign-in turns off with a recovery code', (await apiPatient('POST', '/api/security/2fa/disable', T, { code: en.data.recoveryCodes[2] })).status === 200);
  check('… and the mailbox password works in mail apps again', await imapOk(ALICE, PW.alice));

  /* ---------- search ---------- */
  // Words only this message has (letters and digits, under 20 characters).
  const word = (p) => `${p}${tag.slice(-8)}`.toLowerCase();
  const inPdf = word('ptero'), inDocx = word('wombat'), deep = word('platy'), searchSubject = `Search test ${tag}`;
  const arrived = await inbound({
    to: ALICE,
    subject: searchSubject,
    text: `Hello Alice.\n\n${'Lots of text before it. '.repeat(60)}\nAnd far below the preview: ${deep}.`,
    attachments: [
      { filename: 'plan.pdf', content: pdf(`Secret ${inPdf} itinerary`), contentType: 'application/pdf' },
      { filename: 'contract.docx', content: docx(`Binding ${inDocx} clause`), contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
    ],
  });
  check('a message with a PDF and a Word document arrives', arrived === 'accepted', arrived);
  const onServer = (q, field = 'all') => api('GET', `/api/search?server=1&field=${field}&q=${encodeURIComponent(q)}`, T);
  const inIndex = (q, field = 'all') => api('GET', `/api/search?field=${field}&q=${encodeURIComponent(q)}`, T);
  const finds = (r) => r.status === 200 && !!r.data.items?.some((m) => m.subject === searchSubject);
  // A plain IMAP search can't see inside a PDF: finding these words means Dovecot answered from its Xapian index.
  check('searching the server finds a word inside a PDF attachment', !!(await until(async () => finds(await onServer(inPdf)), 60_000, 1000)));
  check('… and inside a Word document', finds(await onServer(inDocx)));
  check('… and from 2 letters of a word on', finds(await onServer(inPdf.slice(3, 5))));
  check('… "From" searches the sender only', finds(await onServer('carol@outside.example', 'from')) && !finds(await onServer(inPdf, 'from')));
  check('… "Subject" the subject only', finds(await onServer(`test ${tag}`, 'subject')) && !finds(await onServer(deep, 'subject')));
  const oneLetter = await onServer('x');
  check('one letter is too little for the server’s index, and says so', oneLetter.status === 400 && /2 letters/.test(oneLetter.data.error ?? ''), JSON.stringify(oneLetter));
  check('Dovecot keeps the index with the mailbox', compose(['exec', '-T', 'dovecot', 'sh', '-c', `test -d /var/vmail/${D}/alice/Maildir/xapian-indexes && echo yes`]).trim() === 'yes');
  check('Mboux’s own index finds a word far below the preview, once the message is downloaded', !!(await until(async () => finds(await inIndex(deep)), 60_000, 1000)));
  check('… from the start of a word, ignoring case and accents', finds(await inIndex(deep.slice(0, 6).toUpperCase())) && finds(await inIndex('Ålice', 'to')));
  check('… and by sender', finds(await inIndex('carol', 'from')) && !finds(await inIndex('carol', 'subject')));

  /* ---------- ClamAV unavailable: nothing gets in unscanned ---------- */
  compose(['stop', 'clamav']);
  const r = await inbound({ to: BOB, subject: `While ClamAV is down ${tag}`, text: `unique ${unique()}`, attachments: [{ filename: 'a.pdf', content: Buffer.from(unique().repeat(20)) }] });
  check('while the virus scanner is down, senders are asked to try later', /^451/.test(r), r);
  compose(['start', 'clamav']);
  // Until ClamAV has loaded its signatures again, mail is (rightly) deferred: wait for it before going on.
  const clamdAnswers = async () => {
    try {
      return /PONG/.test(compose(['exec', '-T', 'clamav', 'bash', '-c', 'exec 3<>/dev/tcp/127.0.0.1/3310 && printf "zPING\\0" >&3 && timeout 5 head -c 4 <&3']));
    } catch {
      return false;
    }
  };
  check('ClamAV answers again once it is back', !!(await until(clamdAnswers, 300_000, 2000)));

  /* ---------- versions, backups and restoring ---------- */
  const health = await api('GET', '/api/health');
  check('the server says which version it is', /^\d+\.\d+\.\d+$/.test(health.data.version ?? ''), JSON.stringify(health.data.version));
  check('… and so does the admin command, with each database’s version', new RegExp(`Mboux ${health.data.version}[\\s\\S]*mboux\\.db: database version 1[\\s\\S]*directory\\.db: database version 1`).test(cli(['version'])));
  // The backup container writes as root into a folder of this checkout; it also cleans up after itself.
  const backup = (...args) => compose(['run', '--rm', '-T', 'backup', ...args]);
  const backupFails = (...args) => {
    try {
      backup(...args);
      return '';
    } catch (e) {
      return String(e.stderr || e.message);
    }
  };
  const cleanBackups = () => compose(['run', '--rm', '-T', '--entrypoint', 'sh', 'backup', '-c', 'rm -rf /backups/* /backups/.[!.]*']);
  cleanBackups();
  const made = backup('create');
  const [, parts, archive] = made.match(/Backed up (.+) to (mboux-backup-\S+\.tar\.gz)/) ?? [];
  check('a backup is made while everything runs', !!archive && ['data', 'directory', 'dkim', 'vmail'].every((p) => parts.includes(p)), made);
  check('… it is complete and undamaged', /complete and undamaged/.test(backup('verify', archive)));
  check('… and listed', backup('list').includes(archive));
  check('restoring is refused while Mboux runs', /Stop Mboux first/.test(backupFails('restore', archive, '--yes')));

  // After the backup: a new mailbox, a message deleted, another arriving.
  const newcomer = `newcomer${tag.slice(-6)}`.toLowerCase();
  cli(['add', newcomer, '--password-stdin'], 'newcomer-password-1');
  await imap(ALICE, PW.alice, async (c) => {
    const lock = await c.getMailboxLock('INBOX');
    try {
      await c.messageDelete({ subject: searchSubject });
    } finally {
      lock.release();
    }
  });
  const later = `After the backup ${tag}`;
  check('(mail arriving after the backup)', (await inbound({ to: BOB, subject: later, text: 'x' })) === 'accepted' && !!(await findIn(BOB, PW.bob, 'INBOX', later)));

  compose(['stop', 'mboux', 'postfix', 'dovecot', 'redis']);
  const restored = backup('restore', archive, '--yes');
  check('with Mboux stopped, the backup is put back', /Restored data, directory, dkim, vmail/.test(restored), restored);
  compose(['up', '-d', '--no-build']);
  // Postfix greets with "220" once it's really up (a published port alone may accept and then drop connections).
  const smtpGreets = (port) =>
    new Promise((resolve) => {
      const s = net.connect(Number(port), HOST);
      const done = (ok) => (s.destroy(), resolve(ok));
      s.setTimeout(3000, () => done(false));
      s.once('data', (d) => done(/^220 /.test(d.toString())));
      s.once('error', () => done(false));
      s.once('end', () => done(false));
    });
  check(
    'everything starts again',
    !!(await until(
      async () => (await api('GET', '/api/health').catch(() => ({}))).data?.ok && (await imapOk(ALICE, PW.alice)) && (await smtpGreets(env.SMTP_PORT)) && (await smtpGreets(env.SUBMISSION_PORT)),
      180_000,
      2000,
    )),
  );
  check('… the mailbox made after the backup is gone', !cli(['list']).includes(`${newcomer}@${D}`) && cli(['list']).includes(ALICE));
  check('… the deleted message is back', !!(await findIn(ALICE, PW.alice, 'INBOX', searchSubject, 30_000)));
  check('… and mail that came later isn’t there', !(await messages(BOB, PW.bob, 'INBOX')).some((m) => m.subject === later));
  check('… Mboux’s sessions and accounts are as they were', (await api('GET', '/api/accounts', T)).status === 200);
  check('… Dovecot rebuilds the search index (words inside the PDF are found again)', !!(await until(async () => finds(await onServer(inPdf)), 120_000, 2000)));
  const afterRestore = `Sent after the restore ${tag}`;
  const sentAfterRestore = await submit(ALICE, PW.alice, { from: ALICE, to: BOB, subject: afterRestore, text: 'x' }, env.SUBMISSIONS_PORT);
  check('… and mail flows: sent over SMTP, signed, delivered', sentAfterRestore === 'accepted' && /DKIM-Signature:/i.test((await findIn(BOB, PW.bob, 'INBOX', afterRestore))?.head ?? ''), sentAfterRestore);
  cleanBackups();
} catch (e) {
  console.error(e);
  failed++;
} finally {
  if (failed && !process.env.MAILSERVER_REUSE) {
    for (const s of ['mboux', 'postfix', 'dovecot', 'rspamd']) {
      console.log(`\n----- ${s} (last lines) -----`);
      try {
        console.log(compose(['logs', '--tail', '25', s]).split('\n').filter((l) => !/maps\.rspamd\.com|query timed out/.test(l)).join('\n'));
      } catch {
        /* ignore */
      }
    }
  }
  if (!process.env.MAILSERVER_KEEP && !process.env.MAILSERVER_REUSE) compose(['down', '-v', '--remove-orphans']);
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll mail server checks passed');
process.exit(failed ? 1 : 0);
