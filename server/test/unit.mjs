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
    assert.match(d.token, /^[0-9a-f]{24}$/);
    assert.ok(!dir.receives('family.example'));
    const other = dir.claimDomain('family.example', 'bob@mboux.example');
    assert.notEqual(other.token, d.token, 'a claim by someone else doesn’t block: each has its own token');
    assert.throws(() => dir.claimDomain('mboux.example', 'bob@mboux.example'), /another account/);
    dir.syncAliases('alice@mboux.example', 'domain', [{ address: 'me@family.example', active: true }]);
    assert.equal(dir.ownerOf('me@family.example'), null, 'an unverified domain: its addresses can neither receive nor be sent from');
    assert.ok(!dir.addressesOf('alice@mboux.example').includes('me@family.example'));
    dir.activateDomain('family.example', 'alice@mboux.example');
    assert.ok(dir.receives('family.example'));
    assert.equal(dir.domain('family.example').token, d.token);
    assert.equal(dir.ownerOf('me@family.example'), 'alice@mboux.example');
    assert.equal(dir.claim('family.example', 'bob@mboux.example'), null, 'the other claims go once it is proved');
    assert.throws(() => dir.claimDomain('family.example', 'bob@mboux.example'), /another account/);
    assert.throws(() => dir.activateDomain('family.example', 'bob@mboux.example'), /another account/);
    dir.releaseDomains('alice@mboux.example');
    assert.equal(dir.domain('family.example'), null);
    assert.equal(dir.ownerOf('me@family.example'), null, 'its addresses go with it');
    dir.claimDomain('squat.example', 'bob@mboux.example');
    dir.removeDomain('squat.example');
    assert.equal(dir.claims().length, 0, 'the admin can free a claimed domain');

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
  const h = new HostedMail(cfg, { allAccounts: () => [] }, {}, { dnsChecks: true });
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
    const r = await h.checkDomain('nothing-here.invalid', 'alice@mboux.example');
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


/* ---------- step 3: two-factor sign-in, app passwords, proving custom domains ---------- */
const totp = await load('security/totp.js');

test('TOTP matches RFC 6238’s test vectors (SHA-1)', () => {
  const secret = totp.base32(Buffer.from('12345678901234567890'));
  assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  const vectors = [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']];
  for (const [t, want] of vectors) assert.equal(totp.totpAt(secret, Math.floor(t / 30), 8), want, `T=${t}`);
  assert.deepEqual(totp.fromBase32(secret), Buffer.from('12345678901234567890'));
  assert.deepEqual(totp.fromBase32('gezd gnbv-gy3t'), totp.fromBase32('GEZDGNBVGY3T'), 'spaces, dashes and case are ignored');
});

test('TOTP: a code is accepted one step either side, and never twice', () => {
  const secret = totp.newTotpSecret();
  assert.match(secret, /^[A-Z2-7]{32}$/);
  const now = 1_800_000_000_000;
  const step = totp.stepAt(now);
  assert.equal(totp.matchTotp(secret, totp.totpAt(secret, step), 0, now), step);
  assert.equal(totp.matchTotp(secret, totp.totpAt(secret, step - 1), 0, now), step - 1, 'a slow clock');
  assert.equal(totp.matchTotp(secret, totp.totpAt(secret, step + 2), 0, now), null, 'too far ahead');
  assert.equal(totp.matchTotp(secret, totp.totpAt(secret, step), step, now), null, 'already used');
  assert.equal(totp.matchTotp(secret, 'abcdef', 0, now), null);
  assert.match(totp.otpauthUri('Mboux Mail', 'a@b.example', secret), /^otpauth:\/\/totp\/Mboux%20Mail:a%40b\.example\?secret=[A-Z2-7]+&issuer=Mboux%20Mail/);
  const codes = totp.newRecoveryCodes();
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const c of codes) assert.match(c, /^[a-z2-9]{4}-[a-z2-9]{4}$/);
});

test('two-factor sign-in: set up, codes, recovery codes, replay and lock-out', async () => {
  const { DB } = await load('db.js');
  const { TwoFactor } = await load('security/twofactor.js');
  const t = scratchDir();
  const db = new DB(path.dirname(t.file));
  try {
    db.run("INSERT INTO users (id, name, created) VALUES ('u1', 'Alice', 0)");
    const tf = new TwoFactor(db);
    assert.equal(tf.enabled('u1'), false);
    assert.ok(tf.check('u1', ''), 'no second factor until it is on');
    const { secret, uri } = tf.begin('u1', 'alice@mboux.example');
    assert.ok(uri.includes(secret));
    assert.equal(tf.enabled('u1'), false, 'not on until a code proves the app has it');
    assert.equal(tf.confirm('u1', '000000') ?? null, null);
    const now = totp.stepAt();
    const codes = tf.confirm('u1', totp.totpAt(secret, now));
    assert.equal(codes.length, 10);
    assert.ok(tf.enabled('u1'));
    assert.ok(!db.get("SELECT totp FROM user_security WHERE user_id = 'u1'").totp.includes(secret), 'the secret is stored encrypted');
    assert.ok(!tf.check('u1', totp.totpAt(secret, now)), 'the code used to turn it on can’t sign in');
    assert.ok(tf.check('u1', totp.totpAt(secret, now + 1)));
    assert.ok(!tf.check('u1', totp.totpAt(secret, now + 1)), 'nor can any code twice');
    assert.ok(tf.check('u1', codes[0].toUpperCase()), 'a recovery code, whatever its case');
    assert.ok(!tf.check('u1', codes[0]), 'once only');
    assert.equal(tf.status('u1').recoveryCodesLeft, 9);
    for (let i = 0; i < 10; i++) tf.check('u1', '123456');
    assert.ok(!tf.check('u1', codes[1]), 'after ten wrong codes, even a right one waits');
    tf.disable('u1');
    assert.equal(tf.enabled('u1'), false);
  } finally {
    db.close();
    t.done();
  }
});

test('app passwords: shown once, checked with or without dashes, revocable; two-factor flag', () => {
  const t = scratchDir();
  const dir = new Directory(t.file);
  try {
    dir.ensureDomain('mboux.example', 'primary');
    dir.createMailbox({ address: 'alice@mboux.example', password: 'alice-password', quota: 0 });
    const a = dir.createAppPassword('alice@mboux.example', 'iPhone');
    assert.match(a.password, /^[a-z]{4}-[a-z]{4}-[a-z]{4}-[a-z]{4}$/);
    assert.ok(dir.checkAppPassword('alice@mboux.example', a.password));
    assert.ok(dir.checkAppPassword('alice@mboux.example', a.password.replace(/-/g, '')));
    assert.ok(!dir.checkAppPassword('alice@mboux.example', 'alice-password'));
    const raw = JSON.stringify(dir.sql.prepare('SELECT * FROM app_passwords').all());
    assert.ok(!raw.includes(a.password) && !raw.includes(a.password.replace(/-/g, '')), 'only hashes are stored');
    const own = dir.createAppPassword('alice@mboux.example', 'Mboux', 'mboux');
    assert.deepEqual(dir.appPasswords('alice@mboux.example', 'app').map((x) => x.name), ['iPhone']);
    assert.equal(dir.revokeAppPasswords('alice@mboux.example', 'app'), 1);
    assert.ok(!dir.checkAppPassword('alice@mboux.example', a.password), 'revoked');
    assert.ok(dir.checkAppPassword('alice@mboux.example', own.password), 'Mboux’s own is a different kind');
    assert.equal(dir.mailbox('alice@mboux.example').mfa, 0);
    dir.setMfa('alice@mboux.example', true);
    assert.equal(dir.mailbox('alice@mboux.example').mfa, 1);
  } finally {
    dir.close();
    t.done();
  }
});

test('directory: an older directory is brought up to date (two-factor column, claims)', async () => {
  const t = scratchDir();
  const { DatabaseSync } = await import('node:sqlite');
  const old = new DatabaseSync(t.file);
  old.exec(`CREATE TABLE domains (name TEXT PRIMARY KEY COLLATE NOCASE, kind TEXT NOT NULL, owner TEXT COLLATE NOCASE, active INTEGER NOT NULL DEFAULT 1, token TEXT, checked INTEGER, created INTEGER NOT NULL);
    CREATE TABLE mailboxes (address TEXT PRIMARY KEY COLLATE NOCASE, local TEXT NOT NULL, domain TEXT NOT NULL, password TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', quota INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL);
    INSERT INTO domains VALUES ('pending.example', 'custom', 'alice@mboux.example', 0, 'abc', NULL, 1);
    INSERT INTO domains VALUES ('mboux.example', 'primary', NULL, 1, NULL, NULL, 1);
    INSERT INTO mailboxes VALUES ('alice@mboux.example', 'alice', 'mboux.example', 'x', '', 0, 1, 1);`);
  old.close();
  const dir = new Directory(t.file);
  try {
    assert.equal(dir.mailbox('alice@mboux.example').mfa, 0);
    assert.equal(dir.domain('pending.example'), null);
    assert.equal(dir.claim('pending.example', 'alice@mboux.example').token, 'abc', 'an unproved domain became a claim, with its token');
  } finally {
    dir.close();
    t.done();
  }
});

test('custom domains are proved by MX and the claimant’s own TXT token', async () => {
  const t = scratchDir();
  process.env.MAIL_DOMAIN = 'mboux.example';
  process.env.MAIL_DATA_DIR = path.dirname(t.file);
  const { hosting, resetHostingConfig } = await load('mailserver/config.js');
  const { HostedMail, verificationName } = await load('mailserver/hosted.js');
  resetHostingConfig();
  const dns = { mx: {}, txt: {} };
  const resolver = {
    resolveMx: async (n) => dns.mx[n] ?? Promise.reject(Object.assign(new Error('nx'), { code: 'ENOTFOUND' })),
    resolveTxt: async (n) => dns.txt[n] ?? Promise.reject(Object.assign(new Error('nx'), { code: 'ENODATA' })),
  };
  const h = new HostedMail(hosting(), { allAccounts: () => [] }, {}, { dnsChecks: true, resolver });
  try {
    h.dir.createMailbox({ address: 'alice@mboux.example', password: 'xxxxxxxx', quota: 0 });
    h.dir.createMailbox({ address: 'mallory@mboux.example', password: 'xxxxxxxx', quota: 0 });
    const real = h.claimDomain('family.example', 'alice@mboux.example');
    const squat = h.claimDomain('family.example', 'mallory@mboux.example');
    const recs = h.records('family.example', 'alice@mboux.example');
    const proof = recs.find((r) => r.name === verificationName('family.example'));
    assert.equal(proof.value, `mboux-verification=${real.token}`, 'the records list the claimant’s own token');
    assert.ok(recs.some((r) => r.name === 'sig1._domainkey.family.example'), 'and its DKIM key, from the start');

    let r = await h.checkDomain('family.example', 'alice@mboux.example');
    assert.equal(r.ok, false);
    assert.match(r.why, /no MX record/);
    assert.match(r.why, /TXT record _mboux\.family\.example/);
    dns.mx['family.example'] = [{ exchange: 'mail.mboux.example.', priority: 10 }];
    r = await h.checkDomain('family.example', 'alice@mboux.example');
    assert.equal(r.ok, false, 'MX alone isn’t proof');
    assert.doesNotMatch(r.why, /MX/);
    dns.txt['_mboux.family.example'] = [[`mboux-verification=${real.token.slice(0, 10)}`, real.token.slice(10)]];
    r = await h.checkDomain('family.example', 'mallory@mboux.example');
    assert.equal(r.ok, false, 'the squatter’s own token isn’t there');
    assert.ok(!h.dir.receives('family.example'));
    r = await h.checkDomain('family.example', 'alice@mboux.example');
    assert.equal(r.ok, true, 'a TXT record split in several strings counts');
    assert.ok(h.dir.receives('family.example'));
    assert.equal(h.dir.domain('family.example').owner, 'alice@mboux.example');
    assert.equal(h.dir.claim('family.example', 'mallory@mboux.example'), null);
    assert.ok(squat.token);
    dns.mx['other.example'] = [{ exchange: 'mx.elsewhere.example.', priority: 10 }];
    h.claimDomain('other.example', 'alice@mboux.example');
    r = await h.checkDomain('other.example', 'alice@mboux.example');
    assert.match(r.why, /point at mx\.elsewhere\.example, not at mail\.mboux\.example/);
  } finally {
    h.close();
    delete process.env.MAIL_DOMAIN;
    delete process.env.MAIL_DATA_DIR;
    resetHostingConfig();
    t.done();
  }
});

/* ---------- search ---------- */
test('search: what people type becomes a safe full-text query', async () => {
  const { ftsQuery } = await load('mail/cache.js');
  assert.equal(ftsQuery('invoice march'), '"invoice"* "march"*');
  assert.equal(ftsQuery('"quarterly report" bob'), '"quarterly report"* "bob"*');
  assert.equal(ftsQuery('zoe@example.org', 'from'), '{sender} : ("zoe@example.org"*)');
  assert.equal(ftsQuery('alice', 'to'), '{recipients} : ("alice"*)');
  assert.equal(ftsQuery('Lunch', 'subject'), '{subject} : ("Lunch"*)');
  // Query syntax typed by someone is just text; punctuation alone is nothing to search for.
  assert.equal(ftsQuery('a OR b NOT c'), '"a"* "OR"* "b"* "NOT"* "c"*');
  assert.equal(ftsQuery('"unfinished phrase'), '"unfinished phrase"*');
  assert.equal(ftsQuery('-- * ( )'), null);
  assert.equal(ftsQuery('  '), null);
});

function cacheDb(fullText) {
  return load('db.js').then(({ DB }) => {
    const d = mkdtempSync(path.join(tmpdir(), 'mboux-cache-'));
    const open = (ft = fullText) => new DB(d, { fullText: ft });
    return { d, open, done: () => rmSync(d, { recursive: true, force: true }) };
  });
}
function seed(db) {
  db.run("INSERT INTO users (id, name, created) VALUES ('u1', 'Alice', 0)");
  for (const [id, email] of [['a1', 'alice@example.com'], ['a2', 'alice@work.example']])
    db.run(
      "INSERT INTO accounts (id, user_id, email, name, provider, config, secret, status, color, position, created) VALUES (?, 'u1', ?, 'Alice', 'other', '{}', '', 'online', '#000', 0, 0)",
      id, email,
    );
}
const mail = (id, o) => ({
  id, folder: 'inbox', from: { name: 'Someone', email: 'someone@example.org' }, to: [{ name: 'Alice', email: 'alice@example.com' }], cc: [],
  subject: '', body: '', date: 0, read: false, flag: null, ...o,
});

test('search index: words, people, whole bodies and attachment names, kept up to date', async () => {
  const { MailCache } = await load('mail/cache.js');
  const t = await cacheDb(true);
  const db = t.open();
  try {
    assert.equal(db.fullText, true);
    seed(db);
    const cache = new MailCache(db);
    const put = (id, o, account = 'a1', path = 'INBOX') => cache.put({ id, accountId: account, path, uid: Number(id.slice(1)), msgid: null, message: mail(id, o) });
    put('m1', { subject: 'Quarterly invoice', from: { name: 'Zoë Müller', email: 'zoe@supplier.example' }, body: 'Hello Alice, here is the…', date: 3, attachments: [{ name: 'invoice-march.pdf', size: 1 }] });
    put('m2', { subject: 'Lunch?', from: { name: 'Bob', email: 'bob@example.org' }, to: [{ name: 'Zoe Smith', email: 'zoe@friends.example' }], body: 'Are you free', date: 2 });
    put('m3', { subject: 'Holiday', body: 'Short preview', date: 1 }, 'a2', 'Archive');
    const ids = (q, field, accounts = ['a1', 'a2']) => cache.search(accounts, q, { field }).map((m) => m.id).join(',');

    assert.equal(ids('invo'), 'm1', 'a word is found from its start');
    assert.equal(ids('voice'), '', '… not from its middle');
    assert.equal(ids('muller'), 'm1', 'accents and case are ignored');
    assert.equal(ids('MÜLL'), 'm1');
    assert.equal(ids('zoe'), 'm1,m2', 'newest first, sender or recipient');
    assert.equal(ids('zoe', 'from'), 'm1', 'From: only the sender');
    assert.equal(ids('zoe', 'to'), 'm2', 'To: only the recipients');
    assert.equal(ids('zoe@friends.example'), 'm2', 'a whole address');
    assert.equal(ids('march'), 'm1', 'attachment names');
    assert.equal(ids('invoice', 'subject'), 'm1');
    assert.equal(ids('lunch zoe'), 'm2', 'every word must match');
    assert.equal(ids('lunch free'), 'm2', 'in any column (subject and body)');
    assert.equal(ids('"free are"'), '', 'a quoted phrase keeps its order');
    assert.equal(ids('"are you"'), 'm2');
    assert.equal(ids('holiday', 'all', ['a1']), '', 'only the accounts asked for');
    assert.equal(ids('holiday'), 'm3');
    assert.equal(ids('a OR b * NEAR('), '', 'query syntax typed in is harmless');

    // The whole body counts once it's downloaded; the list only ever had the first lines.
    assert.equal(ids('platypus'), '');
    cache.setBody('m3', 'Short preview, then far below: the platypus pictures.', null);
    assert.equal(ids('platypus'), 'm3');
    cache.setBody('m3', 'A new version without it.', null);
    assert.equal(ids('platypus'), '', 'a body stored again replaces the old one');

    // Changes to a message: its new subject is found, the old one isn't; reading or flagging it changes nothing.
    cache.patch('m2', { subject: 'Dinner instead' });
    assert.equal(ids('lunch'), '');
    assert.equal(ids('dinner'), 'm2');
    cache.patch('m2', { read: true, flag: 'red' }, { path: 'Archive' });
    assert.equal(ids('dinner'), 'm2');

    // Gone from the cache, gone from the index: one message, a whole folder, a whole account.
    cache.remove(['m1']);
    assert.equal(ids('invoice'), '');
    cache.clearFolder('a1', 'Archive');
    assert.equal(ids('dinner'), '');
    db.run("DELETE FROM accounts WHERE id = 'a2'");
    assert.equal(ids('holiday'), '');
    assert.equal(db.get('SELECT count(*) AS n FROM message_index').n, 0, 'nothing is left in the index');
  } finally {
    db.close();
    t.done();
  }
});

test('search index: built for mail cached before it existed, and a plain scan when SQLite lacks FTS5', async () => {
  const { MailCache } = await load('mail/cache.js');
  const t = await cacheDb(false);
  let db = t.open();
  try {
    // As on Node before 22.16: no index, no triggers, and search still works (any part of a word, as before).
    assert.equal(db.fullText, false);
    seed(db);
    const cache = new MailCache(db);
    cache.put({ id: 'm1', accountId: 'a1', path: 'INBOX', uid: 1, msgid: null, message: mail('m1', { subject: 'Quarterly invoice', from: { name: 'Zoë', email: 'zoe@supplier.example' }, date: 1 }) });
    cache.setBody('m1', 'The kangaroo report is attached.', null);
    const ids = (c, q, field) => c.search(['a1'], q, { field }).map((m) => m.id).join(',');
    assert.equal(ids(cache, 'voice'), 'm1');
    assert.equal(ids(cache, 'kangaroo'), 'm1');
    assert.equal(ids(cache, 'supplier', 'from'), 'm1');
    assert.equal(ids(cache, 'supplier', 'subject'), '');
    assert.equal(db.get("SELECT count(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'message_index%'").n, 0);
    db.close();

    // A newer Node opens the same file: the index is built from what's cached, body included.
    db = t.open(true);
    assert.equal(db.fullText, true);
    const indexed = new MailCache(db);
    assert.equal(ids(indexed, 'kanga'), 'm1');
    assert.equal(ids(indexed, 'zoe', 'from'), 'm1');
    db.close();

    // Opening it again doesn't rebuild it, and the triggers carry on.
    db = t.open(true);
    const again = new MailCache(db);
    again.put({ id: 'm2', accountId: 'a1', path: 'INBOX', uid: 2, msgid: null, message: mail('m2', { subject: 'Platypus sightings', date: 2 }) });
    assert.equal(ids(again, 'platy'), 'm2');
    assert.equal(ids(again, 'kangaroo'), 'm1');
  } finally {
    db.close();
    t.done();
  }
});

/* ---------- upgrades and backups ---------- */
test('database upgrades: in order, each all-or-nothing, with a copy saved first; a newer database is refused', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { migrate, MigrationError } = await load('migrate.js');
  const { readdirSync } = await import('node:fs');
  const d = mkdtempSync(path.join(tmpdir(), 'mboux-migrate-'));
  const file = path.join(d, 'test.db');
  const steps = [
    { version: 1, name: 'notes', up: (sql) => sql.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT)') },
    { version: 2, name: 'a column', up: (sql) => sql.exec("ALTER TABLE notes ADD COLUMN tag TEXT NOT NULL DEFAULT ''") },
  ];
  const ver = (sql) => sql.prepare('PRAGMA user_version').get().user_version;
  try {
    // A new database: every step, and nothing to back up.
    let sql = new DatabaseSync(file);
    migrate(sql, file, steps.slice(0, 1), { quiet: true });
    assert.equal(ver(sql), 1);
    sql.prepare("INSERT INTO notes (text) VALUES ('keep me')").run();
    assert.deepEqual(readdirSync(d).filter((f) => f.endsWith('.bak')), []);
    // The next version adds a step: a copy is saved first, then it runs.
    migrate(sql, file, steps, { quiet: true });
    assert.equal(ver(sql), 2);
    assert.deepEqual(readdirSync(d).filter((f) => f.endsWith('.bak')), ['test.db.before-v2.bak']);
    const copy = new DatabaseSync(path.join(d, 'test.db.before-v2.bak'), { readOnly: true });
    assert.equal(ver(copy), 1, 'the copy is the database as it was');
    assert.equal(copy.prepare('SELECT text FROM notes').get().text, 'keep me');
    copy.close();
    assert.equal(statSync(path.join(d, 'test.db.before-v2.bak')).mode & 0o777, 0o600);
    // Already up to date: nothing happens.
    migrate(sql, file, steps, { quiet: true });
    // A step that fails is undone completely, and says where it stopped.
    const broken = [...steps, { version: 3, name: 'half done', up: (s) => { s.exec('CREATE TABLE extra (x)'); throw new Error('disk on fire'); } }];
    assert.throws(() => migrate(sql, file, broken, { quiet: true }), (e) => e instanceof MigrationError && /step 3 \("half done"\): disk on fire/.test(e.message) && /database version 2/.test(e.message));
    assert.equal(ver(sql), 2);
    assert.equal(sql.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'extra'").get().n, 0, 'the failed step left nothing behind');
    // An older Mboux meeting a database a newer one upgraded refuses to touch it.
    assert.throws(() => migrate(sql, file, steps.slice(0, 1), { quiet: true }), (e) => e instanceof MigrationError && /newer version of Mboux \(database version 2; this version knows up to 1\)/.test(e.message));
    // Steps must be numbered without gaps.
    assert.throws(() => migrate(sql, file, [steps[1]], { quiet: true }), /numbered 1, 2, 3/);
    // Only the two newest copies are kept.
    const more = [...steps, { version: 3, name: 'x', up: () => {} }, { version: 4, name: 'y', up: () => {} }];
    migrate(sql, file, more.slice(0, 3), { quiet: true });
    migrate(sql, file, more, { quiet: true });
    assert.deepEqual(readdirSync(d).filter((f) => f.endsWith('.bak')).sort(), ['test.db.before-v3.bak', 'test.db.before-v4.bak']);
    sql.close();
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('database upgrades: Mboux and directory databases from before versioning are taken up to version 1', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { DB, MIGRATIONS } = await load('db.js');
  const { DIRECTORY_MIGRATIONS } = await load('mailserver/directory.js');
  const d = mkdtempSync(path.join(tmpdir(), 'mboux-v0-'));
  try {
    // A Mboux 2.0 database made before versioning: the tables are there, user_version is 0.
    const old = new DatabaseSync(path.join(d, 'mboux.db'));
    old.exec("CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL, created INTEGER NOT NULL, state TEXT NOT NULL DEFAULT '{}'); INSERT INTO users VALUES ('u1', 'Alice', 0, '{}');");
    old.close();
    const db = new DB(d, { quiet: true });
    assert.equal(db.get('PRAGMA user_version').user_version, MIGRATIONS.length);
    assert.equal(db.get("SELECT name FROM users WHERE id = 'u1'").name, 'Alice', 'existing rows are kept');
    assert.ok(db.get("SELECT 1 AS x FROM sqlite_master WHERE name = 'accounts'"), 'missing tables are created');
    assert.ok(statSync(path.join(d, 'mboux.db.before-v1.bak')).isFile(), 'a copy was saved first');
    db.close();
    assert.equal(DIRECTORY_MIGRATIONS[0].version, 1);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('backups: create, list, verify and restore a whole server, and refuse what they should', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } = await import('node:fs');
  const { DB } = await load('db.js');
  const root = mkdtempSync(path.join(tmpdir(), 'mboux-backup-'));
  const p = (...x) => path.join(root, ...x);
  const env = {
    ...process.env, BACKUP_DIR: p('backups'), DATA_DIR: p('data'), MAIL_DIRECTORY: p('mail', 'directory', 'directory.db'),
    MAIL_DKIM_DIR: p('mail', 'dkim'), VMAIL_DIR: p('vmail'), REDIS_DIR: p('redis'), BACKUP_STOPPED_CHECK: '',
  };
  const run = (...args) => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', new URL('admin/backup.js', dist).pathname, ...args], { env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  const runFails = (...args) => { try { run(...args); return null; } catch (e) { return String(e.stderr); } };
  try {
    // A small server: Mboux's database (live, in WAL mode), its key, the directory, DKIM keys, mail with a search
    // index next to it, and Rspamd's learned data.
    const db = new DB(p('data'), { quiet: true });
    db.run("INSERT INTO users (id, name, created) VALUES ('u1', 'Alice', 0)");
    writeFileSync(p('data', 'secret.key'), 'k'.repeat(64), { mode: 0o600 });
    mkdirSync(p('data', 'uploads'), { recursive: true });
    writeFileSync(p('data', 'uploads', 'up1'), 'attachment');
    const { Directory } = await load('mailserver/directory.js');
    const dir = new Directory(p('mail', 'directory', 'directory.db'), { quiet: true });
    dir.ensureDomain('example.com', 'primary');
    dir.close();
    mkdirSync(p('mail', 'dkim'), { recursive: true });
    writeFileSync(p('mail', 'dkim', 'example.com.sig1.key'), 'PRIVATE KEY');
    const box = p('vmail', 'example.com', 'alice', 'Maildir');
    mkdirSync(path.join(box, 'cur'), { recursive: true });
    mkdirSync(path.join(box, 'xapian-indexes', 'db_1'), { recursive: true });
    writeFileSync(path.join(box, 'cur', '1.mail:2,S'), 'Subject: Hello\r\n\r\nHi Alice');
    writeFileSync(path.join(box, 'xapian-indexes', 'db_1', 'postlist.glass'), 'index');
    writeFileSync(p('vmail', 'example.com', 'alice', '.dovecot.sieve'), 'require "fileinto";');
    mkdirSync(p('redis'), { recursive: true });
    writeFileSync(p('redis', 'dump.rdb'), 'REDIS0011');

    const out = run('create', '--keep', '3');
    assert.match(out, /Backed up data, directory, dkim, vmail, redis to mboux-backup-[\d.]+-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ\.tar\.gz/);
    const name = readdirSync(p('backups')).find((f) => f.endsWith('.tar.gz'));
    assert.ok(name && !readdirSync(p('backups')).some((f) => f.startsWith('.')), 'no staging folders or partial files are left');
    assert.equal(statSync(p('backups', name)).mode & 0o777, 0o600, 'only its owner can read it');
    const members = execFileSync('tar', ['-tzf', p('backups', name)], { encoding: 'utf8' }).split('\n');
    for (const m of ['manifest.json', 'data/mboux.db', 'data/secret.key', 'data/uploads/up1', 'directory/directory.db', 'dkim/example.com.sig1.key', 'vmail/example.com/alice/Maildir/cur/1.mail:2,S', 'vmail/example.com/alice/.dovecot.sieve', 'redis/dump.rdb'])
      assert.ok(members.includes(m), `${m} is in the backup`);
    assert.ok(!members.some((m) => m.includes('xapian-indexes')), 'search indexes are left out');
    assert.ok(!members.some((m) => /mboux\.db-(wal|shm)/.test(m)), 'a snapshot, not the live files');
    assert.match(run('list'), new RegExp(`${name.replace(/\./g, '\\.')} .* Mboux [\\d.]+, data, directory, dkim, vmail, redis`));
    assert.match(run('verify', name), /complete and undamaged/);

    // Things change after the backup…
    db.run("INSERT INTO users (id, name, created) VALUES ('u2', 'Mallory', 0)");
    db.close();
    writeFileSync(path.join(box, 'cur', '1.mail:2,S'), 'tampered');
    writeFileSync(path.join(box, 'cur', '2.mail:2,'), 'arrived later');
    writeFileSync(p('data', 'mboux.db-wal'), 'stale');
    // …a restore needs confirming, and puts everything back as it was.
    assert.match(runFails('restore', name) ?? '', /--yes/);
    assert.match(run('restore', name, '--yes'), /Restored data, directory, dkim, vmail, redis/);
    const back = new DB(p('data'), { quiet: true });
    assert.deepEqual(back.all('SELECT id FROM users ORDER BY id').map((r) => r.id), ['u1']);
    back.close();
    assert.equal(readFileSync(path.join(box, 'cur', '1.mail:2,S'), 'utf8'), 'Subject: Hello\r\n\r\nHi Alice');
    assert.ok(!existsSync(path.join(box, 'cur', '2.mail:2,')), 'mail is exactly as it was');
    assert.equal(readFileSync(p('data', 'secret.key'), 'utf8'), 'k'.repeat(64));
    assert.equal(statSync(p('data', 'secret.key')).mode & 0o777, 0o600, 'modes are kept');
    assert.ok(!readdirSync(p('backups')).some((f) => f.startsWith('.')), 'the unpacked copy is cleaned up');

    // A damaged file is caught before anything is replaced.
    const bad = p('backups', 'mboux-backup-broken.tar.gz');
    const bytes = readFileSync(p('backups', name));
    bytes[Math.floor(bytes.length / 2)] ^= 0xff;
    writeFileSync(bad, bytes);
    assert.ok(runFails('verify', 'mboux-backup-broken.tar.gz'), 'verify fails on a damaged backup');
    assert.ok(runFails('restore', 'mboux-backup-broken.tar.gz', '--yes'));
    assert.equal(readFileSync(path.join(box, 'cur', '1.mail:2,S'), 'utf8'), 'Subject: Hello\r\n\r\nHi Alice', 'nothing was touched');
    rmSync(bad);

    // A backup from a newer Mboux (a database version this one doesn't know) is refused.
    const newer = p('backups', 'mboux-backup-9.9.9-newer.tar.gz');
    const t = mkdtempSync(path.join(tmpdir(), 'mboux-newer-'));
    execFileSync('tar', ['-xzf', p('backups', name), '-C', t]);
    const man = JSON.parse(readFileSync(path.join(t, 'manifest.json'), 'utf8'));
    man.mboux = '9.9.9';
    man.databases['mboux.db'] = 99;
    writeFileSync(path.join(t, 'manifest.json'), JSON.stringify(man));
    execFileSync('tar', ['-czf', newer, '-C', t, ...readdirSync(t)]);
    rmSync(t, { recursive: true, force: true });
    assert.match(runFails('restore', 'mboux-backup-9.9.9-newer.tar.gz', '--yes') ?? '', /made by Mboux 9\.9\.9.*Restore it with Mboux 9\.9\.9 or later/);

    // With services still answering, a restore refuses.
    const net = await import('node:net');
    const srv = net.createServer().listen(0, '127.0.0.1');
    await new Promise((r) => srv.once('listening', r));
    env.BACKUP_STOPPED_CHECK = `127.0.0.1:${srv.address().port}`;
    assert.match(runFails('restore', name, '--yes') ?? '', /Stop Mboux first.*still running: 127\.0\.0\.1/);
    srv.close();
    env.BACKUP_STOPPED_CHECK = '';

    // --keep keeps only the newest.
    rmSync(newer);
    run('create', '--keep', '1');
    assert.equal(readdirSync(p('backups')).filter((f) => f.endsWith('.tar.gz')).length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('release: one version everywhere, and the release script moves all of it', async () => {
  const { readFileSync, writeFileSync, mkdirSync, copyFileSync } = await import('node:fs');
  const { execFileSync } = await import('node:child_process');
  const repo = new URL('../../', import.meta.url).pathname;
  const pkg = JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(path.join(repo, 'package-lock.json'), 'utf8'));
  const compose = readFileSync(path.join(repo, 'compose.yaml'), 'utf8');
  const tags = [...compose.matchAll(/\$\{MBOUX_VERSION:-([^}]+)\}/g)].map((m) => m[1]);
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(tags.length, 8, 'the seven images and the backup service');
  assert.deepEqual([...new Set(tags)], [pkg.version], 'compose.yaml pulls the images of this version');
  const { VERSION } = await load('version.js');
  assert.equal(VERSION, pkg.version, 'the server reports it');

  // The script, on a copy of the files it changes.
  const d = mkdtempSync(path.join(tmpdir(), 'mboux-release-'));
  try {
    mkdirSync(path.join(d, 'scripts'));
    for (const f of ['package.json', 'package-lock.json', 'compose.yaml', 'CHANGELOG.md', 'scripts/release.mjs']) copyFileSync(path.join(repo, f), path.join(d, f));
    const release = (v) => execFileSync(process.execPath, [path.join(d, 'scripts/release.mjs'), ...(v ? [v] : [])], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    const fails = (v) => { try { release(v); return ''; } catch (e) { return String(e.stderr); } };
    assert.match(fails(''), /Give the new version/);
    assert.match(fails('2.1'), /Give the new version/);
    writeFileSync(path.join(d, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n\n## 1.0.0 - 2026-01-01\n- x\n');
    assert.match(fails('9.0.0'), /nothing under "## Unreleased"/);
    writeFileSync(path.join(d, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n- Faster.\n\n## 1.0.0 - 2026-01-01\n- x\n');
    assert.match(fails('1.0.0'), /already has a section for 1\.0\.0/);
    assert.match(release('9.1.0'), /→ 9\.1\.0: package\.json, package-lock\.json, compose\.yaml \(8 images\) and CHANGELOG\.md/);
    const changed = (f) => readFileSync(path.join(d, f), 'utf8');
    assert.equal(JSON.parse(changed('package.json')).version, '9.1.0');
    assert.equal(JSON.parse(changed('package-lock.json')).packages[''].version, '9.1.0');
    assert.deepEqual([...new Set([...changed('compose.yaml').matchAll(/\$\{MBOUX_VERSION:-([^}]+)\}/g)].map((m) => m[1]))], ['9.1.0']);
    assert.match(changed('CHANGELOG.md'), /^## Unreleased\n\n## 9\.1\.0 - \d{4}-\d\d-\d\d\n- Faster\.\n\n## 1\.0\.0/m);
    // The Release workflow finds that section by the same heading.
    assert.ok(changed('CHANGELOG.md').includes('\n## 9.1.0 - '));
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});
