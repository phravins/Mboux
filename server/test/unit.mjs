// Unit tests for the parts that don't need a mail server. Run after `npm run build:server`.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const dist = new URL('../dist/server/src/', import.meta.url);
const load = (p) => import(new URL(p, dist).href);

const { parseClientConfig } = await load('accounts/discover.js');
const { PRESETS, presetConfig, providerForDomain } = await load('accounts/providers.js');
const { flagOf, colorKeywords } = await load('sync/mime.js');
const { specialOf } = await load('sync/worker.js');
const vault = await load('vault.js');

const ISPDB = `<?xml version="1.0"?>
<clientConfig version="1.1">
  <emailProvider id="example.org">
    <incomingServer type="pop3"><hostname>pop.example.org</hostname><port>995</port><socketType>SSL</socketType></incomingServer>
    <incomingServer type="imap">
      <hostname>imap.example.org</hostname><port>143</port><socketType>plain</socketType>
      <username>%EMAILADDRESS%</username><authentication>password-cleartext</authentication>
    </incomingServer>
    <incomingServer type="imap">
      <hostname>imap.example.org</hostname><port>993</port><socketType>SSL</socketType>
      <username>%EMAILLOCALPART%</username><authentication>password-cleartext</authentication>
    </incomingServer>
    <outgoingServer type="smtp">
      <hostname>smtp.%EMAILDOMAIN%</hostname><port>587</port><socketType>STARTTLS</socketType>
      <username>%EMAILADDRESS%</username><authentication>password-cleartext</authentication>
    </outgoingServer>
  </emailProvider>
</clientConfig>`;

test('discovery: reads ISPDB / autoconfig XML and prefers encrypted servers', () => {
  const c = parseClientConfig(ISPDB, 'sam@example.org');
  assert.deepEqual(c.imap, { host: 'imap.example.org', port: 993, security: 'tls', user: 'sam' });
  assert.deepEqual(c.smtp, { host: 'smtp.example.org', port: 587, security: 'starttls', user: 'sam@example.org' });
  assert.equal(c.auth, 'password');
});

test('discovery: incomplete config gives nothing', () => {
  assert.equal(parseClientConfig('<clientConfig><incomingServer type="imap"></incomingServer></clientConfig>', 'a@b.c'), null);
  assert.equal(parseClientConfig('not xml', 'a@b.c'), null);
});

test('presets: domains map to providers', () => {
  assert.equal(providerForDomain('gmail.com'), 'google');
  assert.equal(providerForDomain('Outlook.com'), 'microsoft');
  assert.equal(providerForDomain('icloud.com'), 'icloud');
  assert.equal(providerForDomain('yahoo.com'), 'yahoo');
  assert.equal(providerForDomain('example.org'), null);
  const g = presetConfig(PRESETS.google, 'x@gmail.com');
  assert.equal(g.imap.host, 'imap.gmail.com');
  assert.equal(g.auth, 'oauth');
  assert.equal(g.savesSentCopy, true);
  assert.equal(presetConfig(PRESETS.icloud, 'x@icloud.com').auth, 'password');
});

test('special-use folders map to the app’s mailboxes', () => {
  assert.equal(specialOf({ path: 'INBOX' }), 'inbox');
  assert.equal(specialOf({ path: 'inbox' }), 'inbox');
  assert.equal(specialOf({ path: '[Gmail]/Sent Mail', specialUse: '\\Sent' }), 'sent');
  assert.equal(specialOf({ path: '[Gmail]/All Mail', specialUse: '\\All' }), 'archive');
  assert.equal(specialOf({ path: 'Deleted Items', specialUse: '\\Trash' }), 'trash');
  assert.equal(specialOf({ path: 'Projects' }), null);
  assert.equal(specialOf({ path: 'Important', specialUse: '\\Important' }), null);
});

test('flag colours round-trip through Apple’s $MailFlagBit keywords', () => {
  for (const color of ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray']) {
    const { add, remove } = colorKeywords(color);
    assert.equal(add.length + remove.length, 3);
    assert.equal(flagOf(new Set(['\\Flagged', ...add])), color);
  }
  assert.equal(flagOf(new Set(['$MailFlagBit0'])), null, 'no colour without \\Flagged');
  assert.equal(flagOf(new Set(['\\Flagged'])), 'red');
  assert.equal(flagOf(undefined), null);
});

test('vault: secrets round-trip and tampering is caught', () => {
  process.env.MBOUX_SECRET = 'unit-test-secret';
  vault.initVault('/nonexistent');
  const sealed = vault.seal({ password: 'hunter2', refreshToken: 'rt' });
  assert.ok(!sealed.includes('hunter2'));
  assert.notEqual(sealed, vault.seal({ password: 'hunter2', refreshToken: 'rt' }), 'a fresh IV each time');
  assert.deepEqual(vault.open(sealed), { password: 'hunter2', refreshToken: 'rt' });
  const parts = sealed.split('.');
  const body = Buffer.from(parts[3], 'base64');
  body[0] ^= 1;
  assert.throws(() => vault.open([...parts.slice(0, 3), body.toString('base64')].join('.')));
  const sig = vault.sign('a/b');
  assert.ok(vault.signedOk('a/b', sig));
  assert.ok(!vault.signedOk('a/c', sig));
  assert.ok(!vault.signedOk('a/b', 'short'));
});

/* ---------- the hosted mail server (mailserver/) ---------- */
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const { sha512Crypt, hashPassword, verifyPassword } = await load('mailserver/crypt.js');
const { buildSieve, q: sieveString } = await load('mailserver/sieve.js');
const { Directory, validLocal } = await load('mailserver/directory.js');

test('SHA512-CRYPT matches the published test vectors (and openssl passwd -6)', () => {
  assert.equal(sha512Crypt('Hello world!', 'saltstring'), '$6$saltstring$svn8UoSVapNtMuq1ukKS4tPQd8iKwSMHWjl/O817G3uBnIFNjnQJuesI68u4OTLiBFdcbYEdFCoEOfaS35inz1');
  assert.equal(
    sha512Crypt('Hello world!', 'saltstringsaltstring', 10000),
    '$6$rounds=10000$saltstringsaltst$OW1/O6BYHV6BcXZu8QVeXbDWra3Oeqh0sbHbbMCVNSnCM/UrjmM0Dp8vOuZeHBy/YTBmSK6H9qs/y3RnOaw5v.',
  );
  assert.equal(
    sha512Crypt('This is just a test', 'toolongsaltstring', 5000, true),
    '$6$rounds=5000$toolongsaltstrin$lQ8jolhgVRVhY4b5pZKaysCLi0QBxGoNeKQzQ3glMhwllF7oGDZxUhx1yxdYcz/e1JSbq3y6JMxxl8audkUEm0',
  );
  assert.equal(sha512Crypt('long-ish pass with spaces €', 'abcdefgh12345678'), '$6$abcdefgh12345678$Ko3vV.u1ixNK5DXxk7HY8mkK2rWdCRi2Nzv0qm.WKA6VfeEjnfxfK8IVwdUuNCSqC1G5Qy41pPzznIZSPNMix.');
});

test('passwords are hashed for Dovecot and checked again', () => {
  const h = hashPassword('pässwörd', 1000);
  assert.match(h, /^\{SHA512-CRYPT\}\$6\$rounds=1000\$[./0-9A-Za-z]{16}\$[./0-9A-Za-z]{86}$/);
  assert.notEqual(h, hashPassword('pässwörd', 1000), 'a fresh salt each time');
  assert.ok(verifyPassword('pässwörd', h));
  assert.ok(!verifyPassword('passwörd', h));
  assert.ok(!verifyPassword('x', '{PLAIN}x'), 'other schemes are never accepted');
  assert.ok(verifyPassword('Hello world!', '$6$saltstring$svn8UoSVapNtMuq1ukKS4tPQd8iKwSMHWjl/O817G3uBnIFNjnQJuesI68u4OTLiBFdcbYEdFCoEOfaS35inz1'));
});

const sieveOf = (o) =>
  buildSieve({
    blocked: [],
    rules: [],
    forwarding: { enabled: false, to: '', keepCopy: true },
    vacation: { enabled: false, text: '' },
    addresses: ['alice@mboux.example'],
    folder: (id) => ({ archive: 'Archive', junk: 'Junk', 'f:proj': 'Projects/2026' })[id] ?? null,
    ...o,
  });

test('sieve: nothing set gives a script that does nothing', () => {
  const s = sieveOf({});
  assert.ok(!/require|fileinto|vacation|redirect/.test(s.replace(/^#.*$/gm, '')));
});

test('sieve: blocked senders, then the first matching rule, then the auto-reply', () => {
  const s = sieveOf({
    blocked: ['Spam@Example.com', '@bad.example', 'not an address'],
    rules: [
      { id: '1', field: 'subject', contains: 'invoice', action: 'move', folder: 'f:proj' },
      { id: '2', field: 'from', contains: 'boss', action: 'flag' },
      { id: '3', field: 'to', contains: 'list', action: 'read' },
      { id: '4', field: 'subject', contains: 'gone', action: 'move', folder: 'f:deleted' },
      { id: '5', field: 'subject', contains: 'bin me', action: 'trash' },
      { id: '6', field: 'subject', contains: '   ', action: 'trash' },
    ],
    vacation: { enabled: true, text: 'Away' },
    addresses: ['alice@mboux.example', 'ali@mboux.example'],
  });
  assert.match(s, /require \["fileinto", "imap4flags", "mailbox", "vacation"\];/);
  assert.match(s, /address :is "from" "spam@example\.com", address :domain :is "from" "bad\.example"/);
  assert.ok(!s.includes('not an address'));
  assert.match(s, /if header :contains "subject" "invoice" \{\r\n  fileinto :create "Projects\/2026";\r\n  stop;/);
  assert.match(s, /addflag \["\\\\Flagged", "\$MailFlagBit0"\];\r\n  vacation/, 'a marking rule keeps the message, so it still gets the auto-reply');
  assert.match(s, /addflag "\\\\Seen";/);
  assert.ok(!s.includes('"gone"'), 'a rule pointing at a deleted folder does nothing');
  assert.match(s, /"bin me" \{\r\n  fileinto :create "Trash";\r\n  stop;/);
  assert.equal((s.match(/^if /gm) || []).length, 5, 'blocked + four usable rules');
  assert.match(s, /vacation :days 4 :addresses \["alice@mboux\.example", "ali@mboux\.example"\] "Away";\r\n$/);
  assert.ok(s.indexOf('Blocked') < s.indexOf('invoice') && s.indexOf('invoice') < s.lastIndexOf('# Auto-reply'));
});

test('sieve: forwarding keeps a copy, or sends everything on', () => {
  const keep = sieveOf({ forwarding: { enabled: true, to: 'Me@Elsewhere.example', keepCopy: true } });
  assert.match(keep, /require "copy";/);
  assert.match(keep, /redirect :copy "me@elsewhere\.example";/);
  const move = sieveOf({ forwarding: { enabled: true, to: 'me@elsewhere.example', keepCopy: false } });
  assert.match(move, /redirect "me@elsewhere\.example";\r\nstop;/);
  assert.ok(!/redirect/.test(sieveOf({ forwarding: { enabled: true, to: 'alice@mboux.example', keepCopy: true } }).replace(/^#.*$/gm, '')), 'never to itself');
  assert.ok(!/redirect/.test(sieveOf({ forwarding: { enabled: true, to: 'nonsense', keepCopy: true } }).replace(/^#.*$/gm, '')));
});

test('sieve: text people type is quoted safely', () => {
  assert.equal(sieveString('say "hi" \\ bye'), '"say \\"hi\\" \\\\ bye"');
  const s = sieveOf({
    rules: [{ id: '1', field: 'subject', contains: 'a"b\\c ${x}', action: 'read' }],
    vacation: { enabled: true, text: 'line one\nline "two"' },
  });
  assert.match(s, /header :contains "subject" "a\\"b\\\\c \$\{x\}"/);
  assert.ok(!s.includes('variables'), 'no variables extension, so ${…} stays literal');
  assert.match(s, /"line one\r\nline \\"two\\"";/);
  for (const line of s.split('\r\n')) if (line.startsWith('#')) assert.ok(!line.includes('\n'));
});

function scratchDir() {
  const d = mkdtempSync(path.join(tmpdir(), 'mboux-dir-'));
  return { file: path.join(d, 'directory.db'), done: () => rmSync(d, { recursive: true, force: true }) };
}

test('directory: mailboxes, reserved names and passwords', () => {
  const t = scratchDir();
  const dir = new Directory(t.file);
  try {
    assert.equal(statSync(t.file).mode & 0o777, 0o640, 'only the owner and the mail servers’ group can read it');
    assert.equal(dir.sql.prepare('PRAGMA journal_mode').get().journal_mode, 'delete', 'no WAL: readers need no write access');
    dir.ensureDomain('mboux.example', 'primary');
    dir.ensureDomain('privaterelay.mboux.example', 'relay');
    const m = dir.createMailbox({ address: 'Alice@Mboux.example', password: 'alice-password', name: 'Alice', quota: 1024 });
    assert.equal(m.address, 'alice@mboux.example');
    assert.throws(() => dir.createMailbox({ address: 'alice@mboux.example', password: 'xxxxxxxx', quota: 0 }), /taken/);
    assert.throws(() => dir.createMailbox({ address: 'postmaster@mboux.example', password: 'xxxxxxxx', quota: 0 }), /reserved/);
    assert.throws(() => dir.createMailbox({ address: 'bob@other.example', password: 'xxxxxxxx', quota: 0 }), /doesn't give out/);
    assert.throws(() => dir.createMailbox({ address: 'bob@privaterelay.mboux.example', password: 'xxxxxxxx', quota: 0 }), /doesn't give out/);
    assert.throws(() => dir.createMailbox({ address: 'bob@mboux.example', password: 'short', quota: 0 }), /8 characters/);
    assert.ok(dir.checkPassword('alice@mboux.example', 'alice-password'));
    dir.setPassword('alice@mboux.example', 'a-new-password');
    assert.ok(!dir.checkPassword('alice@mboux.example', 'alice-password'));
    assert.ok(dir.checkPassword('ALICE@mboux.example', 'a-new-password'));
    dir.setActive('alice@mboux.example', false);
    assert.ok(!dir.checkPassword('alice@mboux.example', 'a-new-password'), 'a disabled mailbox cannot sign in');
    for (const ok of ['a', 'a.b', 'a-b_c9', 'x'.repeat(64)]) assert.ok(validLocal(ok), ok);
    for (const bad of ['', '.a', 'a.', 'a..b', 'a+b', 'a b', 'a@b', '../x', 'x'.repeat(65)]) assert.ok(!validLocal(bad), bad);
  } finally {
    dir.close();
    t.done();
  }
});

test('directory: aliases, relays and custom domains belong to one mailbox each', () => {
  const t = scratchDir();
  const dir = new Directory(t.file);
  try {
    dir.ensureDomain('mboux.example', 'primary');
    dir.ensureDomain('privaterelay.mboux.example', 'relay');
    dir.createMailbox({ address: 'alice@mboux.example', password: 'xxxxxxxx', quota: 0 });
    dir.createMailbox({ address: 'bob@mboux.example', password: 'xxxxxxxx', quota: 0 });
    let r = dir.syncAliases('alice@mboux.example', 'alias', [
      { address: 'ali@mboux.example', active: true },
      { address: 'bob@mboux.example', active: true },
      { address: 'abuse@mboux.example', active: true },
      { address: 'Off@mboux.example', active: false },
    ]);
    assert.deepEqual(r, { taken: ['bob@mboux.example'], invalid: ['abuse@mboux.example'] });
    assert.equal(dir.ownerOf('ali@mboux.example'), 'alice@mboux.example');
    assert.equal(dir.ownerOf('off@mboux.example'), null, 'a switched-off alias receives nothing');
    r = dir.syncAliases('bob@mboux.example', 'alias', [{ address: 'ali@mboux.example', active: true }]);
    assert.deepEqual(r.taken, ['ali@mboux.example'], "someone else's alias can't be taken");
    dir.syncAliases('alice@mboux.example', 'relay', [{ address: 'quiet_otter_12@privaterelay.mboux.example', active: true }]);
    assert.deepEqual(dir.addressesOf('alice@mboux.example'), ['alice@mboux.example', 'ali@mboux.example', 'quiet_otter_12@privaterelay.mboux.example']);
    dir.syncAliases('alice@mboux.example', 'alias', []);
    assert.equal(dir.ownerOf('ali@mboux.example'), null, 'removing an alias frees it');
    assert.equal(dir.ownerOf('quiet_otter_12@privaterelay.mboux.example'), 'alice@mboux.example', 'other kinds are left alone');

    const d = dir.claimDomain('Family.example', 'alice@mboux.example');
    assert.equal(d.active, 0, 'a new domain receives nothing until its DNS is checked');
    assert.ok(!dir.receives('family.example'));
    assert.throws(() => dir.claimDomain('family.example', 'bob@mboux.example'), /another account/);
    assert.throws(() => dir.claimDomain('mboux.example', 'bob@mboux.example'), /another account/);
    dir.syncAliases('alice@mboux.example', 'domain', [{ address: 'me@family.example', active: true }]);
    assert.equal(dir.ownerOf('me@family.example'), null, 'an unverified domain: its addresses can neither receive nor be sent from');
    assert.ok(!dir.addressesOf('alice@mboux.example').includes('me@family.example'));
    dir.setDomainActive('family.example', true);
    assert.ok(dir.receives('family.example'));
    assert.equal(dir.ownerOf('me@family.example'), 'alice@mboux.example');
    dir.releaseDomains('alice@mboux.example');
    assert.equal(dir.domain('family.example'), null);
    assert.equal(dir.ownerOf('me@family.example'), null, 'its addresses go with it');

    dir.setRoleAddresses('mboux.example', 'bob@mboux.example');
    assert.equal(dir.ownerOf('postmaster@mboux.example'), 'bob@mboux.example');
    dir.deleteMailbox('alice@mboux.example');
    assert.equal(dir.ownerOf('quiet_otter_12@privaterelay.mboux.example'), null);
    assert.equal(dir.mailbox('alice@mboux.example'), null);
  } finally {
    dir.close();
    t.done();
  }
});

test('hosted: discovery, sign-up addresses and DNS checks', async () => {
  const t = scratchDir();
  process.env.MAIL_DOMAIN = 'mboux.example';
  process.env.MAIL_DATA_DIR = path.dirname(t.file);
  const { hosting, resetHostingConfig } = await load('mailserver/config.js');
  const { HostedMail, addressFor } = await load('mailserver/hosted.js');
  resetHostingConfig();
  const cfg = hosting();
  const h = new HostedMail(cfg, { allAccounts: () => [] }, {}, true);
  try {
    assert.equal(cfg.relayDomain, 'privaterelay.mboux.example');
    assert.equal(cfg.hostname, 'mail.mboux.example');
    assert.equal(addressFor(cfg, 'Dave'), 'dave@mboux.example');
    assert.equal(addressFor(cfg, 'dave@mboux.example'), 'dave@mboux.example');
    assert.equal(addressFor(cfg, 'dave@gmail.com'), null);
    assert.equal(addressFor(cfg, '../etc'), null);
    const d = h.discovery('someone@mboux.example');
    assert.equal(d.source, 'hosted');
    assert.deepEqual(d.config.imap, { host: 'mail.mboux.example', port: 993, security: 'tls', user: 'someone@mboux.example' });
    assert.equal(h.discovery('someone@privaterelay.mboux.example'), null, 'relay addresses never sign in');
    assert.equal(h.discovery('x@gmail.com'), null);
    const c = h.accountConfig('Alice@mboux.example');
    assert.equal(c.hosted, true);
    assert.equal(c.imap.user, 'alice@mboux.example');
    assert.equal(c.savesSentCopy, false);
    // A domain whose DNS can't point here (".invalid" never resolves) stays off.
    h.dir.claimDomain('nothing-here.invalid', 'alice@mboux.example');
    const r = await h.checkDomain('nothing-here.invalid');
    assert.equal(r.ok, false);
    assert.match(r.why, /MX/);
    assert.ok(!h.dir.receives('nothing-here.invalid'));
    const recs = h.records('mboux.example');
    assert.ok(recs.some((x) => x.type === 'MX' && x.value === '10 mail.mboux.example.'));
    assert.ok(recs.some((x) => x.name === 'sig1._domainkey.mboux.example' && /^v=DKIM1; k=rsa; p=[A-Za-z0-9+/=]{300,}$/.test(x.value)), 'a DKIM key was made');
    assert.equal(statSync(path.join(cfg.dkimDir, 'mboux.example.sig1.key')).mode & 0o777, 0o640);
  } finally {
    h.close();
    delete process.env.MAIL_DOMAIN;
    delete process.env.MAIL_DATA_DIR;
    resetHostingConfig();
    t.done();
  }
});

test('client address: X-Forwarded-For counts only from a trusted proxy, and only its own entry', async () => {
  process.env.TRUSTED_PROXIES = '172.31.25.70';
  const { clientIp } = await load('http.js');
  const req = (remote, xff) => ({ socket: { remoteAddress: remote }, headers: xff ? { 'x-forwarded-for': xff } : {} });
  assert.equal(clientIp(req('203.0.113.9')), '203.0.113.9');
  assert.equal(clientIp(req('203.0.113.9', '1.2.3.4')), '203.0.113.9', 'a client can’t claim another address');
  assert.equal(clientIp(req('::ffff:172.31.25.70', '198.51.100.7')), '198.51.100.7');
  assert.equal(clientIp(req('172.31.25.70', '1.2.3.4, 198.51.100.7')), '198.51.100.7', 'what the client sent before the proxy’s entry is ignored');
  assert.equal(clientIp(req('172.31.25.70')), '172.31.25.70');
});
