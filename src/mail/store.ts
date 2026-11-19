import { useEffect, useReducer } from 'react';
import type { MailState, Person } from './types';
import { defaultProfile, seedState } from './seed';
import { reducer } from './reducer';

export type { Action } from './reducer';
export { messagesIn, unreadIn, SYSTEM_BOXES, boxName, uid } from './reducer';

const keyFor = (email: string) => `mboux.data.${email}`;

/* Fill in settings added in newer versions so older saved mailboxes keep working. */
export function withDefaults(me: Person, s: Partial<MailState>): MailState {
  const seeded = seedState(me);
  return {
    ...seeded,
    ...s,
    settings: { ...seeded.settings, ...(s.settings ?? {}) },
    profile: { ...defaultProfile(me), ...(s.profile ?? {}) },
  } as MailState;
}

function load(me: Person): MailState {
  try {
    const raw = localStorage.getItem(keyFor(me.email));
    if (raw) return withDefaults(me, JSON.parse(raw) as MailState);
  } catch {
    /* fall through */
  }
  return seedState(me);
}

export function useMailStore(me: Person) {
  const [state, dispatch] = useReducer(reducer, me, load);
  useEffect(() => {
    // Saved in the browser too, so the mailbox opens instantly and works offline.
    const t = window.setTimeout(() => {
      try {
        localStorage.setItem(keyFor(me.email), JSON.stringify(state));
      } catch {
        /* quota or private mode */
      }
    }, 150);
    return () => window.clearTimeout(t);
  }, [state, me.email]);
  return [state, dispatch] as const;
}

export function resetMailData(email: string) {
  try {
    localStorage.removeItem(keyFor(email));
  } catch {
    /* ignore */
  }
}
