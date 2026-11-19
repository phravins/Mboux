/* Sends mail to addresses outside Mboux through an outgoing mail server (SMTP), when one is set up.
   Set SMTP_URL, for example: smtps://user:password@smtp.example.com:465 */
import nodemailer from 'nodemailer';
import type { Person } from '../../src/mail/types';

const url = process.env.SMTP_URL;
const transport = url ? nodemailer.createTransport(url) : null;
const fmt = (p: Person) => (p.name ? `"${p.name.replace(/"/g, '')}" <${p.email}>` : p.email);

export const outgoingConfigured = () => !!transport;

export async function sendExternal(from: Person, to: Person[], cc: Person[], subject: string, text: string): Promise<string> {
  if (!transport) return 'Not sent to outside addresses: no outgoing mail server is set up (SMTP_URL).';
  try {
    await transport.sendMail({
      from: process.env.SMTP_FROM || fmt(from),
      replyTo: fmt(from),
      to: to.map(fmt),
      cc: cc.map(fmt),
      subject,
      text,
    });
    return 'Sent';
  } catch (e) {
    return `Not sent: ${(e as Error).message}`.slice(0, 200);
  }
}
