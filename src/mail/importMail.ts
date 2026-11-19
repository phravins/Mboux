/* Reads saved mail (.eml files and .mbox archives) into messages. Handles plain text, quoted-printable,
   base64 text parts and multipart messages (takes the first text/plain part). */
import type { Message, Person } from './types';
import { uid } from './reducer';

function unfold(head: string) {
  return head.replace(/\r?\n[ \t]+/g, ' ');
}

function headers(head: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of unfold(head).split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}

/* =?utf-8?B?...?= and =?utf-8?Q?...?= words in headers */
function decodeWords(s: string) {
  return s.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, _cs, enc, text) => {
    try {
      if (enc.toUpperCase() === 'B') return new TextDecoder().decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
      const bytes = text.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (_m: string, h: string) => String.fromCharCode(parseInt(h, 16)));
      return new TextDecoder().decode(Uint8Array.from(bytes, (c: string) => c.charCodeAt(0)));
    } catch {
      return text;
    }
  });
}

function decodeBody(body: string, encoding: string) {
  const enc = encoding.toLowerCase();
  try {
    if (enc.includes('quoted-printable')) {
      const raw = body.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
      return new TextDecoder().decode(Uint8Array.from(raw, (c) => c.charCodeAt(0)));
    }
    if (enc.includes('base64')) {
      return new TextDecoder().decode(Uint8Array.from(atob(body.replace(/\s+/g, '')), (c) => c.charCodeAt(0)));
    }
  } catch {
    /* fall back to the raw text */
  }
  return body;
}

/* The plain text of a message and, when it has one, its designed (HTML) version. */
function partsOf(h: Record<string, string>, body: string): { text: string; html: string } {
  const type = h['content-type'] || 'text/plain';
  const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
  if (/multipart\//i.test(type) && boundary) {
    const parts = body.split(`--${boundary}`).slice(1);
    let text = '';
    let html = '';
    for (const part of parts) {
      if (part.startsWith('--')) break;
      const [ph, ...rest] = part.replace(/^\r?\n/, '').split(/\r?\n\r?\n/);
      const pheaders = headers(ph);
      const pbody = rest.join('\n\n');
      const ptype = pheaders['content-type'] || 'text/plain';
      if (/multipart\//i.test(ptype)) {
        const inner = partsOf(pheaders, pbody);
        if (!text) text = inner.text;
        if (!html) html = inner.html;
      } else if (/text\/plain/i.test(ptype) && !text) text = decodeBody(pbody, pheaders['content-transfer-encoding'] || '').trim();
      else if (/text\/html/i.test(ptype) && !html) html = decodeBody(pbody, pheaders['content-transfer-encoding'] || '');
    }
    return { text: text || htmlToText(html), html };
  }
  const decoded = decodeBody(body, h['content-transfer-encoding'] || '');
  return /text\/html/i.test(type) ? { text: htmlToText(decoded), html: decoded } : { text: decoded.trim(), html: '' };
}

function htmlToText(html: string) {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style').forEach((n) => n.remove());
  return (doc.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
}

function people(v: string | undefined): Person[] {
  if (!v) return [];
  const out: Person[] = [];
  for (const part of decodeWords(v).split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
    const m = part.trim().match(/^(.*?)<([^>]+)>$/);
    const email = (m ? m[2] : part).trim().toLowerCase();
    if (!email.includes('@')) continue;
    out.push({ name: m ? m[1].trim().replace(/^"|"$/g, '') : '', email });
  }
  return out;
}

function one(raw: string): Message | null {
  const split = raw.search(/\r?\n\r?\n/);
  if (split < 0) return null;
  const h = headers(raw.slice(0, split));
  if (!h.from && !h.subject) return null;
  const body = raw.slice(split).replace(/^\r?\n\r?\n/, '');
  const date = Date.parse(h.date || '') || Date.now();
  const content = partsOf(h, body);
  return {
    ...(content.html ? { html: content.html } : {}),
    id: uid(),
    folder: 'inbox',
    from: people(h.from)[0] ?? { name: 'Unknown sender', email: 'unknown@unknown.invalid' },
    to: people(h.to),
    cc: people(h.cc),
    subject: decodeWords(h.subject || '(No Subject)'),
    body: content.text.replace(/^>From /gm, 'From '),
    date,
    read: true,
    flag: null,
  };
}

export function parseMailFile(text: string): Message[] {
  const t = text.replace(/^﻿/, '');
  if (/^From .*\r?\n/.test(t)) {
    return t
      .split(/\r?\n(?=From .*\r?\n)/)
      .map((chunk) => one(chunk.replace(/^From .*\r?\n/, '')))
      .filter((m): m is Message => !!m);
  }
  const m = one(t);
  return m ? [m] : [];
}
