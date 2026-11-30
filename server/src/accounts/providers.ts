/* Server settings for the mail services Mboux knows, and how each one signs in. */
import type { Provider } from '../../../src/mail/types';

export type Security = 'tls' | 'starttls' | 'none';

export interface ServerSettings {
  host: string;
  port: number;
  security: Security;
  /* The login name; usually the full email address. */
  user: string;
}

export interface AccountConfig {
  imap: ServerSettings;
  smtp: ServerSettings;
  auth: 'password' | 'oauth';
  /* The SMTP server files a copy in Sent by itself, so Mboux must not add a second one. */
  savesSentCopy: boolean;
  /* A mailbox on the mail server Mboux runs itself (mailserver/): its filters run there, as Sieve. */
  hosted?: boolean;
}

export interface Preset {
  id: Provider;
  label: string;
  auth: 'password' | 'oauth';
  imap: Omit<ServerSettings, 'user'>;
  smtp: Omit<ServerSettings, 'user'>;
  savesSentCopy: boolean;
  /* Mail domains that belong to this service, to suggest it when someone types their address. */
  domains: string[];
  help?: { text: string; url: string };
}

export const PRESETS: Record<Exclude<Provider, 'other'>, Preset> = {
  google: {
    id: 'google',
    label: 'Google',
    auth: 'oauth',
    imap: { host: 'imap.gmail.com', port: 993, security: 'tls' },
    smtp: { host: 'smtp.gmail.com', port: 465, security: 'tls' },
    savesSentCopy: true,
    domains: ['gmail.com', 'googlemail.com'],
  },
  microsoft: {
    id: 'microsoft',
    label: 'Microsoft',
    auth: 'oauth',
    imap: { host: 'outlook.office365.com', port: 993, security: 'tls' },
    smtp: { host: 'smtp.office365.com', port: 587, security: 'starttls' },
    savesSentCopy: true,
    domains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'hotmail.co.uk', 'outlook.co.uk', 'live.co.uk'],
  },
  icloud: {
    id: 'icloud',
    label: 'iCloud',
    auth: 'password',
    imap: { host: 'imap.mail.me.com', port: 993, security: 'tls' },
    smtp: { host: 'smtp.mail.me.com', port: 587, security: 'starttls' },
    savesSentCopy: false,
    domains: ['icloud.com', 'me.com', 'mac.com'],
    help: {
      text: 'iCloud needs an app-specific password, not your Apple Account password. Create one at account.apple.com → Sign-In and Security → App-Specific Passwords.',
      url: 'https://account.apple.com/account/manage',
    },
  },
  yahoo: {
    id: 'yahoo',
    label: 'Yahoo',
    auth: 'password',
    imap: { host: 'imap.mail.yahoo.com', port: 993, security: 'tls' },
    smtp: { host: 'smtp.mail.yahoo.com', port: 465, security: 'tls' },
    savesSentCopy: false,
    domains: ['yahoo.com', 'ymail.com', 'rocketmail.com', 'yahoo.co.uk', 'yahoo.co.in', 'yahoo.fr', 'yahoo.de'],
    help: {
      text: 'Yahoo needs an app password. Create one at login.yahoo.com → Account Security → Generate app password.',
      url: 'https://login.yahoo.com/account/security',
    },
  },
};

export function presetConfig(p: Preset, email: string): AccountConfig {
  return {
    imap: { ...p.imap, user: email },
    smtp: { ...p.smtp, user: email },
    auth: p.auth,
    savesSentCopy: p.savesSentCopy,
  };
}

/* The service an address obviously belongs to, from its domain alone. */
export function providerForDomain(domain: string): Exclude<Provider, 'other'> | null {
  const d = domain.toLowerCase();
  for (const p of Object.values(PRESETS)) if (p.domains.includes(d)) return p.id as Exclude<Provider, 'other'>;
  return null;
}

const COLORS = ['#0a84ff', '#30d158', '#ff9f0a', '#bf5af2', '#ff375f', '#64d2ff', '#ffd60a', '#ac8e68'];
export const accountColor = (n: number) => COLORS[n % COLORS.length];
