export interface Session {
  name: string;
  email: string;
  /* Present when signed in through the Mboux server. */
  token?: string;
}

const KEY = 'mboux.session';

export function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(KEY) ?? sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

export function saveSession(s: Session, keep = true) {
  try {
    (keep ? localStorage : sessionStorage).setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable */
  }
}

export function clearSession() {
  try {
    localStorage.removeItem(KEY);
    sessionStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

export function nameFromEmail(email: string): string {
  const local = email.split('@')[0] || 'You';
  return local
    .split(/[._-]+/)
    .filter(Boolean)
    .map((p) => p[0].toUpperCase() + p.slice(1))
    .join(' ');
}
