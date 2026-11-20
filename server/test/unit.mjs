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
