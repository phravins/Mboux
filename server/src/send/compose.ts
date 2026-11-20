/* Builds a standard MIME message (text + HTML, attachments, threading headers) from the app's Message. */
import MailComposer from 'nodemailer/lib/mail-composer';
import type Mail from 'nodemailer/lib/mailer';
import type { Message, Person } from '../../../src/mail/types';

export interface Built {
  raw: Buffer;
  messageId: string;
  envelope: { from: string; to: string[] };
}

const addr = (p: Person) => (p.name ? { name: p.name, address: p.email } : p.email);

export const makeMessageId = (fromEmail: string, id: string) => `<${id}.${Date.now().toString(36)}@${fromEmail.split('@')[1] || 'mboux.local'}>`;

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/* A plain-text body as simple HTML: links clickable, quoted lines indented. */
export function textToHtml(text: string) {
  const lines = escapeHtml(text).split('\n');
  const out: string[] = [];
  let depth = 0;
  for (const raw of lines) {
    const m = raw.match(/^((?:&gt;\s?)*)(.*)$/)!;
    const d = (m[1].match(/&gt;/g) || []).length;
    while (depth < d) (out.push('<blockquote style="margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex">'), depth++);
    while (depth > d) (out.push('</blockquote>'), depth--);
    out.push(m[2].replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/g, (u) => `<a href="${u}">${u}</a>`) + '<br>');
  }
  while (depth-- > 0) out.push('</blockquote>');
  return `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.45">${out.join('\n')}</body></html>`;
}

export async function build(
  m: Message,
  o: {
    from: Person;
    messageId: string;
    inReplyTo?: string;
    references?: string[];
    attachments?: Mail.Attachment[];
    headers?: Record<string, string>;
    draft?: boolean;
  },
): Promise<Built> {
  const mail: Mail.Options = {
    from: addr(o.from),
    to: m.to.map(addr),
    cc: m.cc.map(addr),
    ...(m.bcc?.length && o.draft ? { bcc: m.bcc.map(addr) } : {}),
    subject: m.subject,
    text: m.body,
    html: m.html || textToHtml(m.body),
    messageId: o.messageId,
    date: new Date(m.date || Date.now()),
    ...(o.inReplyTo ? { inReplyTo: o.inReplyTo } : {}),
    ...(o.references?.length ? { references: o.references } : {}),
    attachments: o.attachments ?? [],
    headers: { 'X-Mailer': 'Mboux Mail', ...(o.headers ?? {}) },
  };
  const node = new MailComposer(mail).compile();
  // Bcc goes in the envelope only, never in the headers others see.
  node.keepBcc = !!o.draft;
  const raw = await node.build();
  const to = [...m.to, ...m.cc, ...(m.bcc ?? [])].map((p) => p.email).filter(Boolean);
  return { raw, messageId: o.messageId, envelope: { from: o.from.email, to: [...new Set(to)] } };
}
