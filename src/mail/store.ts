import { useEffect, useReducer } from 'react';
import type { MailState, Person } from './types';
import { defaultProfile, defaultSettings, seedState } from './seed';
import { reducer } from './reducer';

export type { Action } from './reducer';
export { messagesIn, unreadIn, SYSTEM_BOXES, boxName, uid } from './reducer';

const keyFor = (email: string) => `mboux.data.${email}`;

/* A connected mailbox before the server has sent anything. */
export function emptyState(me: Person): MailState {
  return { messages: [], folders: [], vips: [], settings: defaultSettings(), profile: defaultProfile(me), accounts: [] };
}

/* Fill in settings added in newer versions so older saved mailboxes keep working. */
export function withDefaults(me: Person, s: Partial<MailState>): MailState {
  const base = emptyState(me);
  return {
    ...base,
    ...s,
    settings: { ...base.settings, ...(s.settings ?? {}) },
    profile: { ...base.profile, ...(s.profile ?? {}) },
  } as MailState;
}

function loadDemo(me: Person): MailState {
  try {
    const raw = localStorage.getItem(keyFor(me.email));
    if (raw) return withDefaults(me, JSON.parse(raw) as MailState);
  } catch {
    /* fall through */
  }
  return seedState(me);
}

/* Connected: the mail lives on the mail server and comes from Mboux. Demo: sample mail kept in this browser. */
export function useMailStore(me: Person, connected: boolean) {
  const [state, dispatch] = useReducer(reducer, me, connected ? emptyState : loadDemo);
  useEffect(() => {
    if (connected) return;
    const t = window.setTimeout(() => {
      try {
        localStorage.setItem(keyFor(me.email), JSON.stringify(state));
      } catch {
        /* quota or private mode */
      }
    }, 150);
    return () => window.clearTimeout(t);
  }, [state, me.email, connected]);
  return [state, dispatch] as const;
}

export function resetMailData(email: string) {
  try {
    localStorage.removeItem(keyFor(email));
  } catch {
    /* ignore */
  }
}
