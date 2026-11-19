/* Sender logos and photos, like branded mail in iCloud Mail:
   - companies we know get their own logo (verified ones get a blue check),
   - any other company domain shows that site's own icon, fetched at runtime,
   - people show their initials. */
import { useState } from 'react';
import type { Person } from './types';
import { initials } from './util';

interface Brand {
  bg: [string, string];
  path?: string; // 24x24 white glyph
  text?: string;
  verified?: boolean;
}

/* Logos for the sample senders (made-up companies, original drawings). */
const BRANDS: Record<string, Brand> = {
  'trips@northpeak.example': {
    bg: ['#18b6a4', '#0b6e8f'],
    path: 'M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z',
    verified: true,
  },
  'alerts@harbourbank.example': {
    bg: ['#2b4c9b', '#162a5c'],
    path: 'M12 2.5 2.5 7.2V9h19V7.2zM4.5 10.5v7h3v-7zm6 0v7h3v-7zm6 0v7h3v-7zM2.5 19v2.5h19V19z',
    verified: true,
  },
  'hello@morningbrief.example': { bg: ['#ffb02e', '#f06b1d'], text: 'MB' },
  'orders@fernwood.example': {
    bg: ['#58b368', '#2f7d45'],
    path: 'M5.2 20.5c-.6-8.3 4.4-14.6 15.6-16-1 11.3-6.9 16.4-15.6 16zm1.3-1.3 8.3-8.4',
    verified: true,
  },
  'noreply@codegarden.example': { bg: ['#3a3f4b', '#1c1f26'], text: '</>' },
  'club@riversidereads.example': {
    bg: ['#c2556e', '#8e2f4a'],
    path: 'M5 4.5A2.5 2.5 0 0 1 7.5 2H20v16H7.5A2.5 2.5 0 0 0 5 20.5zm2.5 15H20v2.5H7.5a1.25 1.25 0 0 1 0-2.5z',
  },
  'members@pulsefit.example': {
    bg: ['#ff5a5f', '#d9264a'],
    path: 'M12 21s-8.5-5.4-8.5-11.4A4.6 4.6 0 0 1 12 7a4.6 4.6 0 0 1 8.5 2.6C20.5 15.6 12 21 12 21z',
  },
  'winner@claim-now.example': { bg: ['#a0a0a8', '#77777f'], text: '!' },
  'verify@secure-login.example': { bg: ['#a0a0a8', '#77777f'], text: '?' },
};

const PERSONAL = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'icloud.com', 'me.com',
  'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'mail.com', 'zoho.com', 'yandex.com',
]);

const failed = new Set<string>();

/* Privacy & Security setting: when off, nothing is loaded from outside Mboux. */
let remoteAllowed = true;
export function setRemoteLogos(on: boolean) {
  remoteAllowed = on;
}

function domainOf(email: string) {
  return (email.split('@')[1] || '').toLowerCase();
}

/* A company domain on the real internet, whose own icon we can show. */
function logoDomain(email: string): string | null {
  const d = domainOf(email);
  if (!remoteAllowed || !d || !d.includes('.') || PERSONAL.has(d)) return null;
  if (/\.(example|test|invalid|localhost|local)$/.test(d) || d.startsWith('mboux.')) return null;
  return d;
}

const GRADS: [string, string][] = [
  ['#a7a9b4', '#7d7f8b'],
  ['#8fb8f6', '#5a8fe0'],
  ['#f6b48f', '#e0805a'],
  ['#9fd8a8', '#5fb06c'],
  ['#c9a5ef', '#9a6fd1'],
  ['#f3a3b6', '#d76a86'],
  ['#8ed6e8', '#4aa9c4'],
];

export function isVerifiedSender(email: string) {
  return !!BRANDS[email.toLowerCase()]?.verified;
}

/* Company mail is shown as a designed email (white card, brand header and footer). */
export function brandColour(email: string): string | null {
  const b = BRANDS[email.toLowerCase()];
  return b && !email.includes('claim-now') && !email.includes('secure-login') ? b.bg[1] : null;
}

/* The sample company's logo as SVG markup, for designed emails. */
export function brandLogoSvg(email: string, size: number): string | null {
  const b = BRANDS[email.toLowerCase()];
  if (!b) return null;
  const id = 'g' + Math.abs([...email].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7));
  const glyph = b.path
    ? `<path d="${b.path}" fill="#fff" stroke="#fff" stroke-width="${b.path.includes('l8.3') ? 1.6 : 0}" stroke-linecap="round" transform="translate(5.3 5.3) scale(0.56)"/>`
    : `<text x="12" y="12" dy=".36em" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-weight="700" font-size="${b.text!.length > 2 ? 7 : b.text!.length > 1 ? 8.6 : 12}" fill="#fff">${b.text!.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" role="img" aria-hidden="true"><defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${b.bg[0]}"/><stop offset="1" stop-color="${b.bg[1]}"/></linearGradient></defs><rect width="24" height="24" rx="6" fill="url(#${id})"/>${glyph}</svg>`;
}

export default function SenderAvatar({
  person,
  size = 36,
  photo,
  badge = false,
}: {
  person: Person;
  size?: number;
  photo?: string | null;
  badge?: boolean;
}) {
  const email = person.email.toLowerCase();
  const brand = BRANDS[email];
  const site = brand ? null : logoDomain(email);
  const [broken, setBroken] = useState(() => !!site && failed.has(site));
  const style = { width: size, height: size };

  let inner: React.ReactNode;
  if (photo) {
    inner = <img className="sa-photo" src={photo} alt="" />;
  } else if (brand) {
    inner = (
      <span className="sa-brand" style={{ background: `linear-gradient(145deg, ${brand.bg[0]}, ${brand.bg[1]})` }}>
        {brand.path ? (
          <svg viewBox="0 0 24 24" width={size * 0.56} height={size * 0.56} aria-hidden>
            <path d={brand.path} fill="#fff" stroke="#fff" strokeWidth={brand.path.includes('l8.3') ? 1.6 : 0} strokeLinecap="round" />
          </svg>
        ) : (
          <span className="sa-brand-text" style={{ fontSize: size * (brand.text!.length > 2 ? 0.3 : brand.text!.length > 1 ? 0.36 : 0.5) }}>
            {brand.text}
          </span>
        )}
      </span>
    );
  } else if (site && !broken) {
    inner = (
      <span className="sa-site">
        <img
          src={`https://icons.duckduckgo.com/ip3/${site}.ico`}
          alt=""
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={() => {
            failed.add(site);
            setBroken(true);
          }}
          onLoad={(e) => {
            // The icon service answers unknown sites with a tiny placeholder: treat that as no logo.
            if ((e.currentTarget.naturalWidth || 0) < 8) {
              failed.add(site);
              setBroken(true);
            }
          }}
        />
      </span>
    );
  } else {
    let h = 0;
    for (const c of email) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    const [a, b] = GRADS[h % GRADS.length];
    inner = (
      <span className="sa-initials" style={{ background: `linear-gradient(${a}, ${b})`, fontSize: size * 0.38 }}>
        {initials(person)}
      </span>
    );
  }

  return (
    <span className="sender-avatar" style={style} aria-hidden>
      {inner}
      {badge && brand?.verified && (
        <span className="sa-verified" title="Verified sender">
          <svg viewBox="0 0 12 12" aria-hidden>
            <path d="M3.2 6.2 5.1 8l3.7-4" fill="none" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      )}
    </span>
  );
}
