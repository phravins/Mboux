/* Talks to the Mboux Node.js server when one is running; otherwise the app keeps mail in the browser. */
import type { Action } from './mail/reducer';
import type { MailState } from './mail/types';

let available: boolean | null = null;
export const clientId = Math.random().toString(36).slice(2) + Date.now().toString(36);

export async function serverAvailable(): Promise<boolean> {
  if (available !== null) return available;
  try {
    const ctl = new AbortController();
    const t = window.setTimeout(() => ctl.abort(), 1500);
    const r = await fetch('/api/health', { signal: ctl.signal, cache: 'no-store' });
    window.clearTimeout(t);
    available = r.ok && (r.headers.get('content-type') || '').includes('json') && (await r.json()).ok === true;
  } catch {
    available = false;
  }
  return available;
}

async function call<T>(method: string, url: string, token?: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || 'Something went wrong.'), { status: r.status });
  return data as T;
}

export const signInRemote = (email: string, password: string, name?: string, create?: boolean) =>
  call<{ token: string; email: string; name: string }>('POST', '/api/session', undefined, { email, password, name, create });

export const signOutRemote = (token: string) => call('DELETE', '/api/session', token).catch(() => undefined);

export const changePasswordRemote = (token: string, current: string, next: string) =>
  call<{ ok: true }>('POST', '/api/password', token, { current, next });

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

export const loadMailbox = (token: string) => call<{ state: MailState }>('GET', '/api/mailbox', token);

/* Changes are sent in small batches, so a burst of clicks becomes one request. */
export function createSync(token: string, onError: (status: number) => void) {
  let queue: Action[] = [];
  let timer = 0;
  const flush = async () => {
    timer = 0;
    const batch = queue;
    queue = [];
    if (!batch.length) return;
    try {
      await call('POST', '/api/actions', token, { clientId, actions: batch });
    } catch (e) {
      const status = (e as { status?: number }).status ?? 0;
      if (status !== 401 && status !== 400) queue = batch.concat(queue); // retry later
      onError(status);
      if (!timer) timer = window.setTimeout(flush, 3000);
    }
  };
  return {
    push(a: Action) {
      queue.push(a);
      if (!timer) timer = window.setTimeout(flush, 120);
    },
    subscribe(onActions: (actions: Action[]) => void) {
      const es = new EventSource(`/api/events?token=${encodeURIComponent(token)}&clientId=${clientId}`);
      es.addEventListener('actions', (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data) as { from: string; actions: Action[] };
          if (data.from !== clientId) onActions(data.actions);
        } catch {
          /* ignore */
        }
      });
      return () => es.close();
    },
  };
}
