import type { Person } from './types';

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

export function listDate(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  if (sameDay(d, now)) return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return 'Yesterday';
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

/* "Yesterday at 22:35", like the message header in iCloud Mail. */
export function headerDate(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (sameDay(d, now)) return `Today at ${time}`;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return `Yesterday at ${time}`;
  return `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })} at ${time}`;
}

/* The day group a message falls in: Today, Yesterday, This Week, Last Week, or its month. */
export function dateGroup(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  if (sameDay(d, now)) return 'Today';
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return 'Yesterday';
  const startOfWeek = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  if (ts >= startOfWeek.getTime()) return 'This Week';
  if (ts >= startOfWeek.getTime() - 7 * 86400_000) return 'Last Week';
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString('en-GB', { month: 'long' });
  return d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
}

/* Rough mail categories, for the search Category filter. */
export function categoryOf(email: string, subject: string): 'primary' | 'transactions' | 'updates' | 'promotions' {
  const s = `${email} ${subject}`.toLowerCase();
  if (/(order|receipt|invoice|payment|statement|bank|billing|booking|shipped)/.test(s)) return 'transactions';
  if (/(sale|offer|deal|promo|discount|new classes|members@|club@)/.test(s)) return 'promotions';
  if (/(noreply|no-reply|hello@|news|update|summary|notification|alerts@|trips@)/.test(s)) return 'updates';
  return 'primary';
}

export function fullDate(ts: number): string {
  const d = new Date(ts);
  return (
    d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) +
    ' at ' +
    d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  );
}

export function initials(p: Person): string {
  const src = p.name || p.email;
  const parts = src.replace(/[^\p{L}\s]/gu, ' ').trim().split(/\s+/);
  if (parts.length === 0 || !parts[0]) return '?';
  return ((parts[0][0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

export function displayName(p: Person): string {
  return p.name || p.email;
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function preview(body: string): string {
  return body.replace(/\s+/g, ' ').trim();
}

export function parseAddress(raw: string): Person | null {
  const s = raw.trim().replace(/[,;]$/, '');
  if (!s) return null;
  const m = s.match(/^(.*)<([^>]+)>$/);
  const email = (m ? m[2] : s).trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  const name = m ? m[1].trim().replace(/^"|"$/g, '') : '';
  return { name, email: email.toLowerCase() };
}

export function quote(from: Person, date: number, body: string): string {
  const lines = body.split('\n').map((l) => `> ${l}`);
  return `\n\nOn ${fullDate(date)}, ${displayName(from)} <${from.email}> wrote:\n\n${lines.join('\n')}`;
}
