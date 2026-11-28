/* Finds the incoming (IMAP) and outgoing (SMTP) servers for an email address, the way desktop mail apps do:
   the domain's own autoconfig file, Thunderbird's ISP database, DNS SRV records (RFC 6186), the MX records,
   and finally common host names. */
import dns from 'node:dns/promises';
import net from 'node:net';
import type { Provider } from '../../../src/mail/types';
import { PRESETS, presetConfig, providerForDomain, type AccountConfig, type Security, type ServerSettings } from './providers';

export interface Discovery {
  provider: Provider;
  /* Present when the servers were found; missing means the person must type them in. */
  config?: AccountConfig;
  source: 'preset' | 'hosted' | 'autoconfig' | 'ispdb' | 'srv' | 'mx' | 'guess' | 'none';
}

const TIMEOUT = 4000;

async function fetchText(url: string): Promise<string | null> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT), redirect: 'follow', headers: { 'user-agent': 'Mboux-Mail' } });
    if (!r.ok) return null;
    const t = await r.text();
    return t.length < 200_000 ? t : null;
  } catch {
    return null;
  }
}

/* Reads a Thunderbird-style clientConfig file (autoconfig and ISPDB use the same format). */
export function parseClientConfig(xml: string, email: string): AccountConfig | null {
  const [local, domain] = email.split('@');
  const fill = (s: string) => s.replace(/%EMAILADDRESS%/g, email).replace(/%EMAILLOCALPART%/g, local).replace(/%EMAILDOMAIN%/g, domain);
  const tag = (block: string, name: string) => block.match(new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`, 'i'))?.[1] ?? '';
  const servers = (kind: 'incomingServer' | 'outgoingServer', type: string): ServerSettings[] => {
    const out: ServerSettings[] = [];
    const re = new RegExp(`<${kind}[^>]*type=["']${type}["'][^>]*>([\\s\\S]*?)</${kind}>`, 'gi');
    for (const m of xml.matchAll(re)) {
      const b = m[1];
      const auth = tag(b, 'authentication').toLowerCase();
      if (auth && !/password|plain|login/.test(auth) && !/oauth/.test(auth)) continue;
      const sock = tag(b, 'socketType').toUpperCase();
      const security: Security = sock === 'SSL' ? 'tls' : sock === 'STARTTLS' ? 'starttls' : 'none';
      const host = fill(tag(b, 'hostname'));
      const port = Number(tag(b, 'port'));
      if (!host || !port) continue;
      out.push({ host, port, security, user: fill(tag(b, 'username')) || email });
    }
    // Prefer encrypted connections.
    return out.sort((a, b) => (a.security === 'none' ? 1 : 0) - (b.security === 'none' ? 1 : 0));
  };
  const imap = servers('incomingServer', 'imap')[0];
  const smtp = servers('outgoingServer', 'smtp')[0];
  if (!imap || !smtp) return null;
  return { imap, smtp, auth: 'password', savesSentCopy: false };
}

async function fromSrv(domain: string, email: string): Promise<AccountConfig | null> {
  const first = async (name: string) => {
    try {
      const list = await dns.resolveSrv(name);
      const best = list.filter((r) => r.name && r.name !== '.').sort((a, b) => a.priority - b.priority || b.weight - a.weight)[0];
      return best ? { host: best.name.replace(/\.$/, ''), port: best.port } : null;
    } catch {
      return null;
    }
  };
  const [imaps, imap, subs, sub] = await Promise.all([
    first(`_imaps._tcp.${domain}`),
    first(`_imap._tcp.${domain}`),
    first(`_submissions._tcp.${domain}`),
    first(`_submission._tcp.${domain}`),
  ]);
  const i = imaps ? { ...imaps, security: 'tls' as const } : imap ? { ...imap, security: 'starttls' as const } : null;
  const s = subs ? { ...subs, security: 'tls' as const } : sub ? { ...sub, security: 'starttls' as const } : null;
  if (!i || !s) return null;
  return { imap: { ...i, user: email }, smtp: { ...s, user: email }, auth: 'password', savesSentCopy: false };
}

/* Which big service handles a domain's mail, judging by its MX records (Google Workspace, Microsoft 365, …). */
async function mxProvider(domain: string): Promise<{ provider: Exclude<Provider, 'other'> | null; mxDomain: string | null }> {
  try {
    const mx = (await dns.resolveMx(domain)).sort((a, b) => a.priority - b.priority);
    const host = (mx[0]?.exchange || '').toLowerCase();
    if (!host) return { provider: null, mxDomain: null };
    if (/(\.|^)(google|googlemail)\.com$/.test(host)) return { provider: 'google', mxDomain: null };
    if (/\.protection\.outlook\.com$|\.outlook\.com$/.test(host)) return { provider: 'microsoft', mxDomain: null };
    if (/\.icloud\.com$/.test(host)) return { provider: 'icloud', mxDomain: null };
    if (/\.yahoodns\.net$/.test(host)) return { provider: 'yahoo', mxDomain: null };
    // The MX host's own domain (mx1.mailhost.example → mailhost.example), for a second ISPDB lookup.
    const parts = host.split('.');
    return { provider: null, mxDomain: parts.length > 2 ? parts.slice(-2).join('.') : host };
  } catch {
    return { provider: null, mxDomain: null };
  }
}

function reachable(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host, port, timeout: 3000 });
    const done = (ok: boolean) => {
      s.destroy();
      resolve(ok);
    };
    s.once('connect', () => done(true));
    s.once('timeout', () => done(false));
    s.once('error', () => done(false));
  });
}

async function guess(domain: string, email: string): Promise<AccountConfig | null> {
  const pick = async (cands: [string, number, Security][]) => {
    const ok = await Promise.all(cands.map(([h, p]) => reachable(h, p)));
    const i = ok.findIndex(Boolean);
    return i >= 0 ? { host: cands[i][0], port: cands[i][1], security: cands[i][2], user: email } : null;
  };
  const [imap, smtp] = await Promise.all([
    pick([
      [`imap.${domain}`, 993, 'tls'],
      [`mail.${domain}`, 993, 'tls'],
      [`imap.${domain}`, 143, 'starttls'],
    ]),
    pick([
      [`smtp.${domain}`, 465, 'tls'],
      [`smtp.${domain}`, 587, 'starttls'],
      [`mail.${domain}`, 465, 'tls'],
      [`mail.${domain}`, 587, 'starttls'],
    ]),
  ]);
  return imap && smtp ? { imap, smtp, auth: 'password', savesSentCopy: false } : null;
}

export async function discover(emailRaw: string): Promise<Discovery> {
  const email = emailRaw.trim().toLowerCase();
  const domain = email.split('@')[1];
  if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return { provider: 'other', source: 'none' };

  const known = providerForDomain(domain);
  if (known) return { provider: known, config: presetConfig(PRESETS[known], email), source: 'preset' };

  const enc = encodeURIComponent;
  const [own, ispdb, mx] = await Promise.all([
    fetchText(`https://autoconfig.${domain}/mail/config-v1.1.xml?emailaddress=${enc(email)}`),
    fetchText(`https://autoconfig.thunderbird.net/v1.1/${enc(domain)}`),
    mxProvider(domain),
  ]);
  // A custom domain hosted by Google, Microsoft, iCloud or Yahoo signs in like that service.
  if (mx.provider) return { provider: mx.provider, config: presetConfig(PRESETS[mx.provider], email), source: 'mx' };

  const a = own && parseClientConfig(own, email);
  if (a) return { provider: 'other', config: a, source: 'autoconfig' };
  const b = ispdb && parseClientConfig(ispdb, email);
  if (b) return { provider: 'other', config: b, source: 'ispdb' };
  const c = await fromSrv(domain, email);
  if (c) return { provider: 'other', config: c, source: 'srv' };
  if (mx.mxDomain && mx.mxDomain !== domain) {
    const viaMx = await fetchText(`https://autoconfig.thunderbird.net/v1.1/${enc(mx.mxDomain)}`);
    const d = viaMx && parseClientConfig(viaMx, email);
    if (d) return { provider: 'other', config: d, source: 'mx' };
  }
  const e = await guess(domain, email);
  if (e) return { provider: 'other', config: e, source: 'guess' };
  return { provider: 'other', source: 'none' };
}
