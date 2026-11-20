/* Turning what an IMAP server hands back into the Message the app shows, and back again. */
import { simpleParser, type AddressObject } from 'mailparser';
import type { FetchMessageObject, MessageAddressObject, MessageStructureObject } from 'imapflow';
import type { Attachment, FlagColor, Message, Person } from '../../../src/mail/types';

export const SNIPPET = 400;

export const person = (a?: MessageAddressObject | { name?: string; address?: string }): Person => ({
  name: (a?.name || '').trim(),
  email: (a?.address || '').trim().toLowerCase(),
});

export const people = (list?: MessageAddressObject[]): Person[] => (list ?? []).map(person).filter((p) => p.email);

const fromParsed = (v?: AddressObject | AddressObject[]): Person[] =>
  (Array.isArray(v) ? v : v ? [v] : []).flatMap((o) => o.value).map((e) => person(e)).filter((p) => p.email);

export const snippetOf = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, SNIPPET);

/* ---------- flags (Apple Mail's colour bits, which iCloud and many other clients understand) ---------- */
const COLORS: FlagColor[] = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray'];
const BITS = ['$MailFlagBit0', '$MailFlagBit1', '$MailFlagBit2'];

export function flagOf(flags: Set<string> | undefined): FlagColor | null {
  if (!flags?.has('\\Flagged')) return null;
  let n = 0;
  BITS.forEach((b, i) => {
    if (flags.has(b)) n |= 1 << i;
  });
  return COLORS[n] ?? 'red';
}

/* The keywords to add and remove so the server shows `color`. */
export function colorKeywords(color: FlagColor): { add: string[]; remove: string[] } {
  const n = Math.max(0, COLORS.indexOf(color));
  const add: string[] = [];
  const remove: string[] = [];
  BITS.forEach((b, i) => (n & (1 << i) ? add : remove).push(b));
  return { add, remove };
}

/* ---------- body structure: which parts are attachments ---------- */
export function attachmentsOf(s: MessageStructureObject | undefined): Attachment[] {
  const out: Attachment[] = [];
  const walk = (n: MessageStructureObject, parentAlt: boolean) => {
    const type = (n.type || '').toLowerCase();
    if (n.childNodes?.length) {
      for (const c of n.childNodes) walk(c, parentAlt || type === 'multipart/alternative');
      return;
    }
    const disp = (n.disposition || '').toLowerCase();
    const name = n.dispositionParameters?.filename || n.parameters?.name || '';
    const isText = type === 'text/plain' || type === 'text/html';
    if (isText && disp !== 'attachment' && !name) return; // the message body itself
    if (type === 'multipart/alternative' || (parentAlt && isText)) return;
    const cid = n.id ? n.id.replace(/^<|>$/g, '') : undefined;
    const inline = disp === 'inline' || (!disp && !!cid && type.startsWith('image/'));
    out.push({
      id: n.part || '1',
      name: name || (type === 'message/rfc822' ? 'Attached message.eml' : `attachment-${n.part || '1'}`),
      size: n.size ? Math.round(n.encoding === 'base64' ? n.size * 0.75 : n.size) : 0,
      mime: type || 'application/octet-stream',
      ...(cid ? { cid } : {}),
      ...(inline && cid ? { inline: true } : {}),
    });
  };
  if (s) walk(s, false);
  return out;
}

/* ---------- a fetched message to the app's Message ---------- */
export function toMessage(
  f: FetchMessageObject,
  o: { id: string; accountId: string; folder: string; snippet?: string },
): Message {
  const e = f.envelope ?? {};
  const flags = f.flags ?? new Set<string>();
  const from = people(e.from)[0] ?? people(e.sender)[0] ?? { name: '', email: '' };
  const date = e.date ? +new Date(e.date) : f.internalDate ? +new Date(f.internalDate) : Date.now();
  const attachments = attachmentsOf(f.bodyStructure);
  return {
    id: o.id,
    accountId: o.accountId,
    folder: o.folder,
    from,
    to: people(e.to),
    cc: people(e.cc),
    ...(e.bcc?.length ? { bcc: people(e.bcc) } : {}),
    subject: (e.subject || '').trim(),
    body: o.snippet ?? '',
    date: Number.isFinite(date) ? date : Date.now(),
    read: flags.has('\\Seen'),
    flag: flagOf(flags),
    ...(attachments.length ? { attachments } : {}),
    ...(flags.has('\\Answered') ? { replied: true } : {}),
    ...(flags.has('$Forwarded') ? { forwarded: true } : {}),
    ...(e.messageId ? { messageId: e.messageId } : {}),
    ...(e.inReplyTo ? { inReplyTo: e.inReplyTo } : {}),
    bodyLoaded: false,
  };
}

export interface ParsedBody {
  text: string;
  html: string | null;
  references: string[];
  /* Who to answer for an automatic reply, and whether the message itself looks automated. */
  replyTo: Person | null;
  automated: boolean;
}

/* Parses a full message. Pictures sent inside the message keep their cid: links; the server rewrites them later. */
export async function parseSource(source: Buffer): Promise<ParsedBody> {
  const p = await simpleParser(source, { keepCidLinks: true, skipTextToHtml: true, maxHtmlLengthToParse: 4_000_000 });
  const h = (k: string) => String(p.headers.get(k) ?? '').toLowerCase();
  const refs = p.references ? (Array.isArray(p.references) ? p.references : [p.references]) : [];
  const automated =
    !!h('list-id') ||
    !!h('list-unsubscribe') ||
    /^(bulk|list|junk)$/.test(h('precedence')) ||
    (!!h('auto-submitted') && h('auto-submitted') !== 'no') ||
    /(^|[^a-z])(no-?reply|mailer-daemon|postmaster|bounce)/i.test(fromParsed(p.from)[0]?.email ?? '');
  return {
    text: (p.text || '').slice(0, 2_000_000),
    html: typeof p.html === 'string' && p.html ? p.html.slice(0, 4_000_000) : null,
    references: refs.slice(-40),
    replyTo: fromParsed(p.replyTo)[0] ?? fromParsed(p.from)[0] ?? null,
    automated,
  };
}
