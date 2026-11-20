/* Live updates to every open window of a user (server-sent events). */
import type http from 'node:http';
import type { Action } from '../../src/mail/reducer';

interface Listener {
  clientId: string;
  res: http.ServerResponse;
}

const listeners = new Map<string, Set<Listener>>();

export function listen(userId: string, clientId: string, res: http.ServerResponse) {
  const l: Listener = { clientId, res };
  const set = listeners.get(userId) ?? new Set<Listener>();
  set.add(l);
  listeners.set(userId, set);
  return () => {
    set.delete(l);
    if (!set.size) listeners.delete(userId);
  };
}

/* Sends actions to a user's windows, except the one that made the change (fromClient). */
export function broadcast(userId: string, actions: Action[], fromClient = '') {
  const set = listeners.get(userId);
  if (!set || !actions.length) return;
  const payload = `event: actions\ndata: ${JSON.stringify({ from: fromClient, actions })}\n\n`;
  for (const l of set) if (l.clientId !== fromClient) l.res.write(payload);
}

/* A message for the person, shown as a toast (for example, a change the mail server refused). */
export function notice(userId: string, text: string) {
  const set = listeners.get(userId);
  if (!set) return;
  const payload = `event: notice\ndata: ${JSON.stringify({ text })}\n\n`;
  for (const l of set) l.res.write(payload);
}

export const openWindows = (userId: string) => listeners.get(userId)?.size ?? 0;
