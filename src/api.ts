/* Talks to the Mboux server, which connects to your real mailboxes over IMAP and SMTP. */
import type { Action } from './mail/reducer';
import type { AccountSummary, Attachment, MailState, Message, Person, Provider } from './mail/types';

export const clientId = Math.random().toString(36).slice(2) + Date.now().toString(36);

export interface Health {
  ok: boolean;
  oauth: { google: boolean; microsoft: boolean };
  providers: { id: Provider; label: string; auth: 'password' | 'oauth'; domains: string[]; help?: { text: string; url: string } }[];
  /* Present when this Mboux server hosts mail itself (Postfix, Dovecot, Rspamd, ClamAV). */
  mail?: { domain: string; relayDomain: string; hostname: string; signup: 'open' | 'closed' };
}

let health: Promise<Health | null> | null = null;
export function serverHealth(): Promise<Health | null> {
  health ??= (async () => {
    try {
      const r = await fetch('/api/health', { signal: AbortSignal.timeout(2500), cache: 'no-store' });
      if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) return null;
      const h = (await r.json()) as Health;
      return h.ok ? h : null;
    } catch {
      return null;
    }
  })();
  return health;
}
export const serverAvailable = async () => !!(await serverHealth());

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    /* The server needs a code from the person's authenticator app (two-factor sign-in). */
    public needCode = false,
  ) {
    super(message);
  }
}

async function call<T>(method: string, url: string, token?: string, body?: unknown, keepalive = false): Promise<T> {
  let r: Response;
  try {
    r = await fetch(url, {
      method,
      keepalive,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError("Can't reach the Mboux server. Check your connection.", 0);
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(data.error || 'Something went wrong.', r.status, !!data.needCode);
  return data as T;
}

/* ---------- connecting a mailbox ---------- */
export type Security = 'tls' | 'starttls' | 'none';
export interface ServerSettings {
  host: string;
  port: number;
  security: Security;
  user: string;
}
export interface Discovery {
  provider: Provider;
  config?: { imap: ServerSettings; smtp: ServerSettings; auth: 'password' | 'oauth'; savesSentCopy: boolean };
  source: string;
  oauth: boolean;
}
export const discover = (email: string) => call<Discovery>('POST', '/api/discover', undefined, { email });

export interface ConnectRequest {
  provider: Provider;
  email: string;
  password: string;
  /* The code from an authenticator app, or a recovery code, when two-factor sign-in is on. */
  code?: string;
  name?: string;
  imap?: ServerSettings;
  smtp?: ServerSettings;
}
export const connectAccount = (d: ConnectRequest, token?: string) =>
  call<{ token?: string; me?: Person; account: AccountSummary }>('POST', '/api/connect', token, d);

/* A new address on this Mboux server's own mail service (when it allows sign-up). */
export const signUp = (d: { email: string; password: string; name?: string }, token?: string) =>
  call<{ token?: string; me?: Person; account: AccountSummary }>('POST', '/api/signup', token, d);

export const redeemSignInCode = (code: string, otp?: string) =>
  call<{ token: string; me: Person }>('POST', '/api/signin-code', undefined, { code, ...(otp ? { otp } : {}) });

/* Google and Microsoft: off to their sign-in page; they send the browser back to /#signin=… */
export function oauthUrl(provider: 'google' | 'microsoft', o: { hint?: string; token?: string } = {}) {
  const q = new URLSearchParams();
  if (o.hint) q.set('hint', o.hint);
  if (o.token) q.set('token', o.token);
  const s = q.toString();
  return `/api/oauth/${provider}/start${s ? `?${s}` : ''}`;
}

/* ---------- sessions ---------- */
export const signOutRemote = (token: string) => call('DELETE', '/api/session', token).catch(() => undefined);

export interface RemoteSession {
  id: string;
  current: boolean;
  userAgent: string;
  created: number;
  lastSeen: number;
}
export const listSessions = (token: string) => call<{ sessions: RemoteSession[] }>('GET', '/api/sessions', token);
export const endSessions = (token: string, id?: string) =>
  call<{ ended: number }>('DELETE', `/api/sessions${id ? `?id=${encodeURIComponent(id)}` : ''}`, token);

/* ---------- accounts ---------- */
export interface AccountDetails extends AccountSummary {
  auth: 'password' | 'oauth';
  imap: ServerSettings;
  smtp: ServerSettings;
}
export const listAccounts = (token: string) => call<{ accounts: AccountDetails[] }>('GET', '/api/accounts', token);
export const updateAccount = (token: string, id: string, patch: { name?: string; password?: string; imap?: ServerSettings; smtp?: ServerSettings }) =>
  call<{ account: AccountSummary }>('PATCH', `/api/accounts/${encodeURIComponent(id)}`, token, patch);
export const reconnectAccount = (token: string, id: string) => call('POST', `/api/accounts/${encodeURIComponent(id)}/reconnect`, token, {});
export const removeAccount = (token: string, id: string) =>
  call<{ ok: true; signedOut: boolean }>('DELETE', `/api/accounts/${encodeURIComponent(id)}`, token);

/* ---------- the server's own mail service ---------- */
export interface DnsRecord {
  type: string;
  name: string;
  value: string;
  purpose: string;
}
export interface HostedMailbox {
  accountId: string;
  address: string;
  name: string;
  quota: { used: number; limit: number | null } | null;
  addresses: { address: string; kind: 'alias' | 'relay' | 'domain'; active: boolean }[];
  customDomain: { name: string; active: boolean; checked: number | null; records: DnsRecord[] } | null;
  appPasswords: { id: string; name: string; created: number }[];
  /* Two-factor sign-in is on: mail apps need an app password. */
  twoFactor: boolean;
}
export interface MailServerInfo {
  domain: string;
  relayDomain: string;
  hostname: string;
  signup: 'open' | 'closed';
  imap: Omit<ServerSettings, 'user'>;
  smtp: Omit<ServerSettings, 'user'>;
  mailboxes: HostedMailbox[];
}
/* null when this server hosts no mail of its own. */
export const loadMailServer = (token: string) =>
  call<MailServerInfo>('GET', '/api/mailserver', token).catch((e) => {
    if ((e as ApiError).status === 404) return null;
    throw e;
  });
export const changeMailPassword = (token: string, current: string, password: string, account?: string) =>
  call<{ ok: true; revokedAppPasswords: number }>('POST', '/api/mailserver/password', token, { current, password, ...(account ? { account } : {}) });
export interface NewAppPassword {
  id: string;
  name: string;
  created: number;
  password: string;
  user: string;
  imap: Omit<ServerSettings, 'user'>;
  smtp: Omit<ServerSettings, 'user'>;
}
export const createAppPassword = (token: string, name: string, account?: string) =>
  call<NewAppPassword>('POST', '/api/mailserver/app-passwords', token, { name, ...(account ? { account } : {}) });
export const revokeAppPassword = (token: string, id: string) => call<{ ok: true }>('DELETE', `/api/mailserver/app-passwords/${encodeURIComponent(id)}`, token);

/* ---------- two-factor sign-in ---------- */
export const loadSecurity = (token: string) => call<{ twoFactor: { enabled: boolean; recoveryCodesLeft: number } }>('GET', '/api/security', token);
export const beginTwoFactor = (token: string) => call<{ secret: string; uri: string }>('POST', '/api/security/2fa/setup', token, {});
export const enableTwoFactor = (token: string, code: string) => call<{ recoveryCodes: string[] }>('POST', '/api/security/2fa/enable', token, { code });
export const disableTwoFactor = (token: string, code: string) => call<{ ok: true }>('POST', '/api/security/2fa/disable', token, { code });
export const newRecoveryCodes = (token: string, code: string) => call<{ recoveryCodes: string[] }>('POST', '/api/security/recovery-codes', token, { code });

export const checkCustomDomain = (token: string, name: string) =>
  call<{ name: string; active: boolean; problem?: string; records: DnsRecord[] }>('POST', '/api/mailserver/domain/check', token, { name });

/* ---------- mail ---------- */
export const loadMailbox = (token: string) => call<{ me: Person; state: MailState }>('GET', '/api/mailbox', token);

export interface Content {
  body: string;
  html: string | null;
  attachments: (Attachment & { url?: string })[];
  references?: string[];
}
const contentCache = new Map<string, Promise<Content>>();
export function loadContent(token: string, id: string): Promise<Content> {
  let p = contentCache.get(id);
  if (!p) {
    p = call<Content>('GET', `/api/messages/${encodeURIComponent(id)}/content`, token);
    p.catch(() => contentCache.delete(id));
    contentCache.set(id, p);
  }
  return p;
}
export const sourceUrl = (token: string, id: string) => `/api/messages/${encodeURIComponent(id)}/source?token=${encodeURIComponent(token)}`;
export const attachmentUrl = (token: string, id: string, part: string, download = false) =>
  `/api/attachments/${encodeURIComponent(id)}/${encodeURIComponent(part)}?token=${encodeURIComponent(token)}${download ? '&download=1' : ''}`;

export const loadOlder = (token: string, box: string) => call<{ added: number }>('POST', `/api/folders/${encodeURIComponent(box)}/more`, token, {});
export type SearchField = 'all' | 'from' | 'to' | 'subject';
/* The mail servers themselves (slower, but reaches mail Mboux hasn't downloaded). */
export const searchServer = (token: string, q: string, field: SearchField = 'all') =>
  call<{ items: Message[] }>('GET', `/api/search?server=1&field=${field}&q=${encodeURIComponent(q)}`, token);
/* Mboux's search index of everything it has downloaded, whole messages included (fast; for typing in the search bar). */
export const searchIndex = (token: string, q: string, field: SearchField = 'all') =>
  call<{ items: Message[] }>('GET', `/api/search?field=${field}&q=${encodeURIComponent(q)}`, token);

/* Files are sent as they are (not JSON), up to 25 MB each. */
export async function uploadFile(token: string, file: File): Promise<{ id: string; name: string; size: number; mime: string }> {
  let r: Response;
  try {
    r = await fetch(`/api/uploads?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': file.type || 'application/octet-stream' },
      body: file,
    });
  } catch {
    throw new ApiError("Couldn't upload the file. Check your connection.", 0);
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(data.error || `Couldn't attach ${file.name}.`, r.status);
  return data;
}

/* ---------- live sync ---------- */
/* Changes are sent in small batches, so a burst of clicks becomes one request. */
export function createSync(token: string, onError: (status: number) => void) {
  let queue: Action[] = [];
  let timer = 0;
  const flush = async (keepalive = false) => {
    window.clearTimeout(timer);
    timer = 0;
    const batch = queue;
    queue = [];
    if (!batch.length) return;
    try {
      await call('POST', '/api/actions', token, { clientId, actions: batch }, keepalive);
    } catch (e) {
      const status = (e as ApiError).status ?? 0;
      if (status !== 401 && status !== 400) queue = batch.concat(queue); // try again shortly
      onError(status);
      if (!timer && queue.length) timer = window.setTimeout(flush, 3000);
    }
  };
  return {
    push(a: Action) {
      queue.push(a);
      if (!timer) timer = window.setTimeout(flush, 120);
    },
    /* Sends what's waiting straight away (when the page is closing). */
    flush: () => flush(true),
    subscribe(handlers: { actions: (actions: Action[]) => void; notice: (text: string) => void; open?: () => void; error?: () => void }) {
      const es = new EventSource(`/api/events?token=${encodeURIComponent(token)}&clientId=${clientId}`);
      es.addEventListener('actions', (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data) as { from: string; actions: Action[] };
          if (data.from !== clientId) handlers.actions(data.actions);
        } catch {
          /* ignore */
        }
      });
      es.addEventListener('notice', (ev) => {
        try {
          handlers.notice((JSON.parse((ev as MessageEvent).data) as { text: string }).text);
        } catch {
          /* ignore */
        }
      });
      if (handlers.open) es.addEventListener('open', handlers.open);
      if (handlers.error) es.addEventListener('error', handlers.error); // EventSource reconnects by itself
      return () => es.close();
    },
  };
}
