/* Turns a person's blocked senders, rules, forwarding and auto-reply into a Sieve script (RFC 5228), which Dovecot
   runs as each message is delivered. That way they apply to all mail, even when Mboux isn't open, and before any
   app sees it.

   It does what the app's own filter does for mailboxes elsewhere (mail/service.ts filterIncoming):
   blocked senders go to the Bin; then the first rule that matches applies; the auto-reply answers only messages a
   rule didn't move. Spam never reaches this script: Dovecot files it in Junk first (dovecot/sieve/before.sieve).
   The variables extension is never used, so text people type can't be read as ${…} placeholders. */
import type { Rule } from '../../../src/mail/types';

export interface SieveInput {
  blocked: string[];
  rules: Rule[];
  forwarding: { enabled: boolean; to: string; keepCopy: boolean };
  vacation: { enabled: boolean; text: string };
  /* The addresses mail can arrive at (the mailbox and its aliases), so the auto-reply knows it was meant for them. */
  addresses: string[];
  /* The IMAP name of a folder the app knows by id ('archive', 'junk', 'f:…'), or null if it no longer exists. */
  folder: (id: string) => string | null;
}

export const SCRIPT_NAME = 'mboux';

/* A Sieve quoted string. */
export const q = (s: string) => `"${String(s).replace(/[\\"]/g, (c) => '\\' + c).replace(/\r?\n/g, '\r\n')}"`;
const strList = (xs: string[]) => (xs.length === 1 ? q(xs[0]) : `[${xs.map(q).join(', ')}]`);

/* Apple Mail's colour bits, the same ones the app sets over IMAP (sync/mime.ts): orange is \Flagged + bit 0. */
const ORANGE = ['\\Flagged', '$MailFlagBit0'];

const email = (s: string) => /^[^\s@"\\]+@[^\s@"\\]+\.[^\s@"\\]+$/.test(s);

export function buildSieve(o: SieveInput): string {
  const need = new Set<string>();
  const out: string[] = [];
  const vacation = o.vacation.enabled && o.vacation.text.trim() ? vacationCommand(o) : null;
  if (vacation) need.add('vacation');

  // 1. Blocked senders: an address, or "@domain" for everyone there.
  const people = o.blocked.map((b) => b.trim().toLowerCase()).filter((b) => email(b));
  const domains = o.blocked.map((b) => b.trim().toLowerCase()).filter((b) => /^@[^\s@"\\]+\.[^\s@"\\]+$/.test(b)).map((b) => b.slice(1));
  if (people.length || domains.length) {
    need.add('fileinto').add('mailbox');
    const tests = [
      ...(people.length ? [`address :is "from" ${strList(people)}`] : []),
      ...(domains.length ? [`address :domain :is "from" ${strList(domains)}`] : []),
    ];
    out.push('# Blocked senders go straight to the Bin.');
    out.push(`if ${tests.length > 1 ? `anyof (${tests.join(', ')})` : tests[0]} {`, '  fileinto :create "Trash";', '  stop;', '}');
  }

  // 2. Forwarding: a copy to another address, or everything there instead.
  const to = o.forwarding.to.trim().toLowerCase();
  if (o.forwarding.enabled && email(to) && !o.addresses.includes(to)) {
    out.push(`# Forwarding to ${to}.`);
    if (o.forwarding.keepCopy) {
      need.add('copy');
      out.push(`redirect :copy ${q(to)};`);
    } else out.push(`redirect ${q(to)};`, 'stop;');
  }

  // 3. Rules: the first one that matches applies.
  for (const r of o.rules) {
    const want = r.contains.trim();
    if (!want) continue;
    const header = r.field === 'from' ? 'from' : r.field === 'to' ? 'to' : 'subject';
    const body: string[] = [];
    if (r.action === 'read') (need.add('imap4flags'), body.push('addflag "\\\\Seen";'));
    else if (r.action === 'flag') (need.add('imap4flags'), body.push(`addflag ${strList(ORANGE)};`));
    else if (r.action === 'trash') (need.add('fileinto').add('mailbox'), body.push('fileinto :create "Trash";'));
    else if (r.action === 'move') {
      const path = r.folder ? o.folder(r.folder) : null;
      if (!path) continue; // the folder was deleted; the rule does nothing, as in the app
      need.add('fileinto').add('mailbox');
      body.push(`fileinto :create ${q(path)};`);
    } else continue;
    // A rule that only marks the message leaves it in the Inbox, so it still gets the auto-reply.
    if (vacation && (r.action === 'read' || r.action === 'flag')) body.push(vacation);
    body.push('stop;');
    out.push(`# Rule: ${header} contains ${JSON.stringify(want).slice(1, -1).replace(/[\r\n]/g, ' ')}`);
    out.push(`if header :contains ${q(header)} ${q(want)} {`, ...body.map((l) => `  ${l}`), '}');
  }

  // 4. The auto-reply, at most once every 4 days per sender, never to lists or automatic mail (RFC 5230).
  if (vacation) out.push('# Auto-reply.', vacation);

  const head = ['# Managed by Mboux Mail: made from your rules, blocked senders, forwarding and auto-reply.', '# Changes made here directly are replaced the next time those settings change.'];
  if (need.size) head.push(`require ${strList([...need].sort())};`);
  return [...head, '', ...out, ''].join('\r\n');
}

function vacationCommand(o: SieveInput) {
  const addrs = [...new Set(o.addresses.map((a) => a.toLowerCase()).filter(email))];
  // The subject ("Re: …") comes from sieve_vacation_default_subject_template in dovecot.conf.
  return `vacation :days 4${addrs.length ? ` :addresses ${strList(addrs)}` : ''} ${q(o.vacation.text.trim().slice(0, 10_000))};`;
}
