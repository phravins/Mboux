// Starts the Mboux server on a spare port with a throwaway data folder, checks the API, then stops it.
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, '../..');
const dataDir = path.join(here, '.smoke-data');
rmSync(dataDir, { recursive: true, force: true });
const PORT = 8799;
const base = `http://localhost:${PORT}`;

const server = spawn(process.execPath, [path.join(app, 'server/dist/server/src/index.js')], {
  env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, HOST: '127.0.0.1', INBOUND_KEY: 'test-key-123', SMTP_URL: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let errors = '';
server.stderr.on('data', (d) => (errors += d));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
  if (!ok) failed++;
};
const j = async (method, url, body, token) => {
  const r = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => null) };
};

try {
  for (let i = 0; i < 40; i++) {
    try {
      if ((await fetch(base + '/api/health')).ok) break;
    } catch {}
    await wait(150);
  }
  const health = await j('GET', '/api/health');
  check('server answers', health.status === 200 && health.data.ok);

  const signup = await j('POST', '/api/session', { email: 'Sam@Test.example', password: 'secret1', name: 'Sam Test', create: true });
  check('create account', signup.status === 200 && signup.data.token && signup.data.name === 'Sam Test');
  const dupe = await j('POST', '/api/session', { email: 'sam@test.example', password: 'secret1', create: true });
  check('refuses a second account with the same email', dupe.status === 409);
  const wrong = await j('POST', '/api/session', { email: 'sam@test.example', password: 'nope' });
  check('refuses a wrong password', wrong.status === 401, wrong.data?.error);
  const signin = await j('POST', '/api/session', { email: 'sam@test.example', password: 'secret1' });
  check('signs in with the right password', signin.status === 200);
  const token = signin.data.token;

  const noAuth = await j('GET', '/api/mailbox');
  check('mailbox needs sign-in', noAuth.status === 401);
  const mb = await j('GET', '/api/mailbox', null, token);
  const inbox = mb.data.state.messages.filter((m) => m.folder === 'inbox');
  check('loads a mailbox', mb.status === 200 && inbox.length > 5, `${mb.data.state.messages.length} messages`);

  const ids = inbox.slice(0, 2).map((m) => m.id);
  const act = await j('POST', '/api/actions', { clientId: 't', actions: [{ type: 'move', ids, folder: 'trash' }, { type: 'settings', patch: { layout: 'list' } }] }, token);
  check('applies changes', act.status === 200 && act.data.applied === 2);
  const bad = await j('POST', '/api/actions', { actions: [{ type: 'hack' }] }, token);
  check('rejects unknown changes', bad.status === 400);

  const bin = await j('GET', '/api/messages?box=trash&limit=1', null, token);
  check('pages a mailbox', bin.data.total === 2 && bin.data.items.length === 1, `total ${bin.data.total}`);
  const search = await j('GET', '/api/messages?box=inbox&q=lisbon', null, token);
  check('searches on the server', search.data.total >= 1, `${search.data.total} match`);
  const again = await j('GET', '/api/mailbox', null, token);
  check('changes are kept', again.data.state.settings.layout === 'list');

  // Profile: a name change reaches the account.
  await j('POST', '/api/actions', { clientId: 't', actions: [{ type: 'profile', patch: { firstName: 'Samantha', lastName: 'Test', plan: '200' } }] }, token);
  const prof = await j('GET', '/api/mailbox', null, token);
  check('saves the profile', prof.data.state.profile.plan === '200' && prof.data.state.profile.firstName === 'Samantha');
  const second = await j('POST', '/api/session', { email: 'sam@test.example', password: 'secret1' });
  check('account name follows the profile', second.data.name === 'Samantha Test', second.data.name);

  // Devices: list browsers and sign one out.
  const sess = await j('GET', '/api/sessions', null, token);
  check('lists signed-in browsers', sess.status === 200 && sess.data.sessions.length >= 3 && sess.data.sessions[0].current, `${sess.data.sessions.length} browsers`);
  const other = sess.data.sessions.find((s) => !s.current);
  const end1 = await j('DELETE', `/api/sessions?id=${other.id}`, null, token);
  check('signs out one other browser', end1.data.ended === 1);

  // Password change: wrong current password refused, right one accepted, others signed out.
  const badPw = await j('POST', '/api/password', { current: 'nope', next: 'longer-secret-9' }, token);
  check('refuses password change with the wrong current password', badPw.status === 401);
  const shortPw = await j('POST', '/api/password', { current: 'secret1', next: 'short' }, token);
  check('refuses a too-short new password', shortPw.status === 400);
  const goodPw = await j('POST', '/api/password', { current: 'secret1', next: 'longer-secret-9' }, token);
  check('changes the password', goodPw.status === 200);
  const oldPw = await j('POST', '/api/session', { email: 'sam@test.example', password: 'secret1' });
  check('old password no longer works', oldPw.status === 401);
  const secondGone = await j('GET', '/api/mailbox', null, second.data.token);
  check('other browsers are signed out after a password change', secondGone.status === 401);
  const stillIn = await j('GET', '/api/mailbox', null, token);
  check('this browser stays signed in', stillIn.status === 200);

  // Live updates: a second window hears about changes made in the first.
  const ctl = new AbortController();
  const es = await fetch(`${base}/api/events?token=${encodeURIComponent(token)}&clientId=other`, { signal: ctl.signal });
  const reader = es.body.getReader();
  await j('POST', '/api/actions', { clientId: 't', actions: [{ type: 'read', ids, read: true }] }, token);
  let heard = '';
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline && !heard.includes('event: actions')) {
    const { value, done } = await Promise.race([reader.read(), wait(2000).then(() => ({ done: true }))]);
    if (done) break;
    heard += new TextDecoder().decode(value);
  }
  ctl.abort();
  check('pushes live updates to other windows', heard.includes('event: actions'));

  // Mail between two Mboux accounts.
  const bob = await j('POST', '/api/session', { email: 'bob@mboux.example', password: 'bobpass1', name: 'Bob Stone', create: true });
  const bobToken = bob.data.token;
  await j('GET', '/api/mailbox', null, bobToken);
  const bobCtl = new AbortController();
  const bobEvents = await fetch(`${base}/api/events?token=${encodeURIComponent(bobToken)}&clientId=bobwin`, { signal: bobCtl.signal });
  const bobReader = bobEvents.body.getReader();
  const sentMsg = {
    id: 'sent-1',
    folder: 'sent',
    from: { name: 'Samantha Test', email: 'sam@test.example' },
    to: [{ name: 'Bob', email: 'bob@mboux.example' }, { name: 'Outside', email: 'friend@elsewhere.example' }],
    cc: [],
    subject: 'Hello Bob',
    body: 'Lunch on Friday?',
    date: Date.now(),
    read: true,
    flag: null,
  };
  const sendRes = await j('POST', '/api/actions', { clientId: 't', actions: [{ type: 'upsert', message: sentMsg }] }, token);
  check('sending to another Mboux account delivers it', sendRes.status === 200 && sendRes.data.delivered >= 1);
  let bobHeard = '';
  const bobDeadline = Date.now() + 2000;
  while (Date.now() < bobDeadline && !bobHeard.includes('Hello Bob')) {
    const { value, done } = await Promise.race([bobReader.read(), wait(2000).then(() => ({ done: true }))]);
    if (done) break;
    bobHeard += new TextDecoder().decode(value);
  }
  bobCtl.abort();
  check('the recipient’s open window gets it straight away', bobHeard.includes('Hello Bob'));
  const bobBox = await j('GET', '/api/mailbox', null, bobToken);
  const got = bobBox.data.state.messages.find((m) => m.subject === 'Hello Bob');
  check('it lands in the recipient’s Inbox, unread', !!got && got.folder === 'inbox' && got.read === false);
  await wait(300);
  const samBox = await j('GET', '/api/mailbox', null, token);
  const samCopy = samBox.data.state.messages.find((m) => m.id === 'sent-1');
  check('outside addresses are reported when no mail server is set up', !!samCopy && /^Not sent/.test(samCopy.delivery || ''), samCopy?.delivery);

  // Aliases deliver to the account.
  await j('POST', '/api/actions', { clientId: 'b', actions: [{ type: 'profile', patch: { aliases: [{ id: 'a1', address: 'bob.shop@mboux.example', label: 'Shop', color: '#007aff', enabled: true }] } }] }, bobToken);
  await j('POST', '/api/actions', { clientId: 't', actions: [{ type: 'upsert', message: { ...sentMsg, id: 'sent-2', subject: 'To your alias', to: [{ name: '', email: 'bob.shop@mboux.example' }] } }] }, token);
  const bobBox2 = await j('GET', '/api/mailbox', null, bobToken);
  check('mail to an alias reaches the account', bobBox2.data.state.messages.some((m) => m.subject === 'To your alias' && m.folder === 'inbox'));
  const samBox2 = await j('GET', '/api/mailbox', null, token);
  check('the sender’s copy says Delivered', samBox2.data.state.messages.find((m) => m.id === 'sent-2')?.delivery === 'Delivered');

  // Blocked senders go to the Bin.
  await j('POST', '/api/actions', { clientId: 'b', actions: [{ type: 'profile', patch: { blocked: ['sam@test.example'] } }] }, bobToken);
  await j('POST', '/api/actions', { clientId: 't', actions: [{ type: 'upsert', message: { ...sentMsg, id: 'sent-3', subject: 'Blocked one', to: [{ name: '', email: 'bob@mboux.example' }] } }] }, token);
  const bobBox3 = await j('GET', '/api/mailbox', null, bobToken);
  check('mail from a blocked sender goes to the Bin', bobBox3.data.state.messages.find((m) => m.subject === 'Blocked one')?.folder === 'trash');

  // Incoming mail from outside, through the gateway.
  const inNoKey = await fetch(base + '/api/inbound', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  check('the incoming-mail gateway needs its key', inNoKey.status === 401);
  const inRes = await fetch(base + '/api/inbound', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-mboux-key': 'test-key-123' },
    body: JSON.stringify({ from: 'News Desk <news@paper.example>', to: 'bob@mboux.example', subject: 'Morning edition', text: 'Headlines today.' }),
  });
  const inData = await inRes.json();
  const bobBox4 = await j('GET', '/api/mailbox', null, bobToken);
  check('mail from outside arrives through the gateway', inData.delivered === 1 && bobBox4.data.state.messages.some((m) => m.subject === 'Morning edition'));

  const site = await fetch(base + '/');
  check('serves the website', site.status === 200 && (await site.text()).includes('Mboux Mail'));

  // Many requests at once.
  const t0 = Date.now();
  const results = await Promise.all(
    Array.from({ length: 150 }, () => fetch(`${base}/api/messages?box=inbox&limit=20`, { headers: { authorization: `Bearer ${token}` } })),
  );
  const okCount = results.filter((r) => r.status === 200).length;
  check('handles 150 requests at once', okCount === 150, `${okCount} ok in ${Date.now() - t0} ms`);

  await wait(1300);
  const after = await j('GET', '/api/health');
  check('writes changes to disk in the background', after.data.pendingWrites === 0);
} catch (e) {
  console.log('FAIL  ' + e.message);
  failed++;
} finally {
  server.kill();
  await wait(300);
  rmSync(dataDir, { recursive: true, force: true });
  if (errors.trim()) console.log('server errors:\n' + errors);
  console.log(failed ? `${failed} check(s) failed` : 'All server checks passed');
  process.exit(failed ? 1 : 0);
}
