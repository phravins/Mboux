/* Opening IMAP and SMTP connections for an account, and turning connection failures into plain words. */
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import type { AccountConfig, ServerSettings } from './providers';
import { isOAuthProvider, refreshAccess, OAuthRefused } from '../auth/oauth';
import type { Secret } from '../vault';

export type Creds = { password: string } | { accessToken: string };

/* An account's sign-in that needs the person to act (wrong password, revoked access). */
export class AuthProblem extends Error {}


export function imapClient(s: ServerSettings, creds: Creds) {
  return new ImapFlow({
    host: s.host,
    port: s.port,
    secure: s.security === 'tls',
    doSTARTTLS: s.security === 'starttls' ? true : s.security === 'none' ? false : undefined,
    auth: 'password' in creds ? { user: s.user, pass: creds.password } : { user: s.user, accessToken: creds.accessToken },
    logger: process.env.IMAP_DEBUG ? undefined : false,
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 5 * 60_000,
    qresync: true,
    maxIdleTime: 20 * 60_000,
    clientInfo: { name: 'Mboux Mail', vendor: 'Mboux' },
  });
}

export function smtpTransport(s: ServerSettings, creds: Creds) {
  return nodemailer.createTransport({
    host: s.host,
    port: s.port,
    secure: s.security === 'tls',
    requireTLS: s.security === 'starttls',
    ignoreTLS: s.security === 'none',
    auth: 'password' in creds ? { user: s.user, pass: creds.password } : { type: 'OAuth2', user: s.user, accessToken: creds.accessToken },
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
  });
}

/* Turns low-level errors into something a person can act on. */
export function explain(e: unknown, what: 'incoming' | 'outgoing', host: string): Error {
  const err = e as { code?: string; message?: string; authenticationFailed?: boolean; responseCode?: number; responseText?: string; response?: string };
  const msg = String(err?.responseText || err?.response || err?.message || '');
  const label = what === 'incoming' ? 'incoming mail server' : 'outgoing mail server';
  // A 4xx SMTP reply is temporary (the server is busy or starting up), even during sign-in: not a wrong password.
  if (err?.responseCode && err.responseCode >= 400 && err.responseCode < 500)
    return new Error(`The ${label} "${host}" is busy right now (${msg.slice(0, 140)}). Try again in a minute.`);
  if (err?.authenticationFailed || err?.code === 'EAUTH' || /auth|credential|password|login|invalid user/i.test(msg))
    return new AuthProblem(
      `The ${label} didn't accept that email address and password. ` +
        `Some services need an app password instead of your normal password.${msg ? ` (${msg.slice(0, 140)})` : ''}`,
    );
  if (err?.code === 'ENOTFOUND' || err?.code === 'EAI_AGAIN') return new Error(`Couldn't find the ${label} "${host}". Check its name.`);
  if (err?.code === 'ECONNREFUSED') return new Error(`The ${label} "${host}" refused the connection. Check the port and security setting.`);
  if (err?.code === 'ETIMEDOUT' || err?.code === 'ESOCKET' || /timeout/i.test(msg))
    return new Error(`The ${label} "${host}" didn't answer. Check the port and security setting.`);
  if (/certificate|self.signed|CERT_|wrong version number|SSL/i.test(msg + (err?.code || '')))
    return new Error(`Couldn't make a secure connection to the ${label} "${host}". Try another port or security setting.`);
  return new Error(`The ${label} "${host}" said: ${msg.slice(0, 200) || 'unknown error'}`);
}

export async function verifyImap(s: ServerSettings, creds: Creds) {
  const c = imapClient(s, creds);
  c.on('error', () => undefined);
  try {
    await c.connect();
    await c.logout();
  } catch (e) {
    c.close();
    throw explain(e, 'incoming', s.host);
  }
}

export async function verifySmtp(s: ServerSettings, creds: Creds) {
  const t = smtpTransport(s, creds);
  try {
    await t.verify();
  } catch (e) {
    throw explain(e, 'outgoing', s.host);
  } finally {
    t.close();
  }
}

/* ---------- credentials, with OAuth access tokens refreshed as needed ---------- */
const tokens = new Map<string, { accessToken: string; expiresAt: number }>();

export function rememberAccessToken(accountId: string, accessToken: string, expiresAt: number) {
  tokens.set(accountId, { accessToken, expiresAt });
}

export function forgetAccessToken(accountId: string) {
  tokens.delete(accountId);
}

/* Returns credentials ready to use. onRefresh is called when the provider hands out a new refresh token. */
export async function credsFor(
  account: { id: string; provider: string; config: AccountConfig },
  secret: Secret,
  onRefresh?: (refreshToken: string) => void,
): Promise<Creds> {
  if (account.config.auth === 'password') return { password: secret.password || '' };
  const have = tokens.get(account.id);
  if (have && have.expiresAt - Date.now() > 5 * 60_000) return { accessToken: have.accessToken };
  if (!isOAuthProvider(account.provider) || !secret.refreshToken) throw new AuthProblem('Sign in again to keep this account connected.');
  try {
    const t = await refreshAccess(account.provider, secret.refreshToken);
    tokens.set(account.id, { accessToken: t.accessToken, expiresAt: t.expiresAt });
    if (t.refreshToken && t.refreshToken !== secret.refreshToken) onRefresh?.(t.refreshToken);
    return { accessToken: t.accessToken };
  } catch (e) {
    if (e instanceof OAuthRefused) throw new AuthProblem(`Sign in again to keep this account connected. (${e.message})`);
    throw e;
  }
}
