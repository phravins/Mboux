import { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Chevron,
  MbouxGlyph,
  Ellipsis,
  mbouxLogoUrl,
  QuestionCircle,
  TileEnvelope,
  TileEnvelopeShield,
  TileGlobe,
  TileHand,
  TilePersonShield,
  TileShieldCheck,
  TileSparkleTray,
} from '../Icons';
import GuideSheet from './GuideSheet';

const HERO_LOGO = mbouxLogoUrl();

export function Wordmark({ dark = true }: { dark?: boolean }) {
  return (
    <span className={`wordmark ${dark ? 'dark' : 'light'}`}>
      <MbouxGlyph size={20} />
      <span>Mboux</span>
    </span>
  );
}

export function HelpMenu({ onGuide }: { onGuide: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div className="help-wrap" ref={ref}>
      <button
        type="button"
        className={`help-menu-button ${open ? 'pressed' : ''}`}
        title="Help"
        aria-label="Help"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Ellipsis size={22} />
      </button>
      <div className={`help-popover ${open ? 'open' : ''}`} role="menu" aria-hidden={!open}>
        <button
          type="button"
          role="menuitem"
          className="help-item"
          tabIndex={open ? 0 : -1}
          onClick={() => {
            setOpen(false);
            onGuide();
          }}
        >
          <QuestionCircle size={15} />
          <span>Mboux User Guide</span>
          <ArrowUpRight size={11} />
        </button>
      </div>
    </div>
  );
}

const FAQ = [
  {
    q: 'Is Mboux Mail free?',
    a: (
      <>
        Yes. When you create an account and set up your Mboux Mail address, you get 5GB of free storage for your
        mail, photos and other content. You can get additional space and extras such as custom domains and private addresses by
        upgrading to Mboux+.
      </>
    ),
  },
  {
    q: 'What is a custom email domain? How do I get one?',
    a: (
      <>
        A custom domain allows you to give your address a personal touch, for yourself or for a small business. Instead of
        name@mboux.example, your address could be name@yourdomain.com. You can connect a domain you already own, or easily buy a new one, right from Settings. Read how to set one up{' '}
        <a className="unstyled-link" href="#" onClick={(e) => e.preventDefault()}>
          here
        </a>
        . Custom domains need Mboux+.
      </>
    ),
  },
  {
    q: 'Does Mboux Mail support email aliases?',
    a: (
      <>
        Yes. Everyone can add up to three extra addresses to their account, for categorising incoming messages or to keep a
        particular address private.
      </>
    ),
  },
  {
    q: 'What is Mboux+?',
    a: (
      <>
        Mboux+ is the premium plan that gives you room for all your photos, documents, notes and more, plus extras like
        custom email domains, private addresses, private browsing relay and secure home video.
      </>
    ),
  },
];

function AccordionItem({ q, a, index }: { q: string; a: React.ReactNode; index: number }) {
  const [open, setOpen] = useState(false);
  const [height, setHeight] = useState(0);
  const inner = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = inner.current;
    if (!el) return;
    const measure = () => setHeight(el.scrollHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <li className={`accordion-item ${open ? 'expanded' : 'collapsed'}`}>
      <h3 className="accordion-title">
        <button
          className="accordion-button"
          id={`accordion-item-${index}-button`}
          aria-controls={`accordion-item-${index}-tray`}
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <span className="accordion-title-text">{q}</span>
          <span className="accordion-icon">
            <Chevron size={13} />
          </span>
        </button>
      </h3>
      <div
        id={`accordion-item-${index}-tray`}
        aria-labelledby={`accordion-item-${index}-button`}
        className="accordion-tray"
        style={{ height: open ? height : 0 }}
      >
        <div className="accordion-content" ref={inner}>
          <div className="accordion-content-paragraph">{a}</div>
        </div>
      </div>
    </li>
  );
}

/* Placeholder artwork: a tiny mail window drawn with CSS. */
/* Card artwork, drawn as pictures (original drawings, no photos). */
const svgUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

const bars = (x: number, y: number, rows: number, gap: number, w: number[], fill: string) =>
  Array.from({ length: rows }, (_, i) => `<rect x="${x}" y="${y + i * gap}" width="${w[i % w.length]}" height="7" rx="3.5" fill="${fill}"/>`).join('');

const MAIL_ART = svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 495 244">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e9f3ff"/><stop offset="0.55" stop-color="#d4e7ff"/><stop offset="1" stop-color="#c7dcfb"/></linearGradient>
<filter id="s" x="-10%" y="-20%" width="120%" height="140%"><feDropShadow dx="0" dy="-4" stdDeviation="12" flood-color="#14468c" flood-opacity="0.18"/></filter></defs>
<rect width="495" height="244" fill="url(#g)"/>
<g filter="url(#s)"><path d="M36 26h423a10 10 0 0 1 10 10v208H26V36a10 10 0 0 1 10-10z" fill="#fff"/></g>
<path d="M36 26h88v218H26V36a10 10 0 0 1 10-10z" fill="#f2f2f7"/>
<rect x="38" y="44" width="70" height="7" rx="3.5" fill="#9cc8ff"/>${bars(38, 60, 5, 16, [64, 52, 70, 46, 58], '#d9d9de')}
<line x1="274" y1="26" x2="274" y2="244" stroke="#ececf0"/>
<rect x="124" y="74" width="150" height="46" fill="#2f8af5"/>
${[30, 74, 120, 166, 212].map((y, i) => `<rect x="136" y="${y + 10}" width="${[80, 92, 70, 86, 64][i]}" height="7" rx="3.5" fill="${i === 1 ? '#ffffffcc' : '#b9b9c0'}"/><rect x="136" y="${y + 24}" width="${[118, 110, 124, 100, 116][i]}" height="6" rx="3" fill="${i === 1 ? '#ffffff99' : '#dedee3'}"/><line x1="136" y1="${y + 45}" x2="274" y2="${y + 45}" stroke="#efeff3"/>`).join('')}
<circle cx="300" cy="52" r="12" fill="#9a9aa3"/><rect x="320" y="46" width="110" height="9" rx="4.5" fill="#b9b9c0"/>
${bars(290, 82, 7, 18, [150, 160, 120, 156, 140, 90, 148], '#d9d9de')}
</svg>`);

const ALIAS_ART = svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 398 248" font-family="Inter, Helvetica Neue, Arial, sans-serif">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#eef5ff"/><stop offset="1" stop-color="#dbe9ff"/></linearGradient>
<filter id="s" x="-10%" y="-10%" width="120%" height="130%"><feDropShadow dx="0" dy="8" stdDeviation="12" flood-color="#14468c" flood-opacity="0.16"/></filter></defs>
<rect width="398" height="248" rx="12" fill="url(#g)"/>
<g filter="url(#s)"><rect x="44" y="30" width="310" height="188" rx="12" fill="#fff"/></g>
<path d="M62 50h28l-14 10z" fill="#3a8ef6"/><path d="M62 53l14 10 14-10v14H62z" fill="#3a8ef6"/>
<path d="M92 56l7 2.7v5.4c0 4.6-3.1 7.4-7 8.9-3.9-1.5-7-4.3-7-8.9v-5.4z" fill="#3a8ef6" stroke="#fff" stroke-width="1.8"/>
<text x="62" y="98" font-size="14" font-weight="600" fill="#1d1d1f">Private address</text>
<rect x="62" y="110" width="274" height="30" rx="7" fill="#f2f2f7"/>
<text x="72" y="130" font-size="12" fill="#6e6e73"><tspan fill="#0071e3" font-weight="600">sunny_meadow_42</tspan>@privaterelay.example</text>
<text x="64" y="160" font-size="11" fill="#8e8e93">↓ forwards to</text>
<rect x="62" y="170" width="274" height="30" rx="7" fill="#f2f2f7"/>
<text x="72" y="190" font-size="12" fill="#1d1d1f">you@mboux.example</text>
</svg>`);

function MiniMailArt() {
  return (
    <div className="tile-content-img art-mail-img">
      <img src={MAIL_ART} alt="" aria-hidden="true" width={495} height={244} />
    </div>
  );
}

function MiniAliasArt() {
  return (
    <div className="tile-content-img art-alias-img">
      <img src={ALIAS_ART} alt="" aria-hidden="true" width={398} height={248} />
    </div>
  );
}

function Tile({
  id,
  icon,
  title,
  children,
  className = '',
  art,
}: {
  id: string;
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
  className?: string;
  art?: React.ReactNode;
}) {
  return (
    <article className={`info-tile ${className}`} aria-labelledby={`tile-${id}`}>
      <div className="section text">
        <div className="accessory">{icon}</div>
        <h2 className="info-heading" id={`tile-${id}`}>
          {title}
        </h2>
        <p>{children}</p>
      </div>
      {art && <div className="section art-section">{art}</div>}
    </article>
  );
}

export default function Landing({ onSignIn, dimmed }: { onSignIn: () => void; dimmed?: boolean }) {
  const [guide, setGuide] = useState(false);
  return (
    <div className={`page-viewport landing-page-route fade-in ${dimmed ? 'dimmed' : ''}`}>
      <header className="cloudos-toolbar">
        <a className="icloud-logo" href="#" aria-label="Mboux home page" onClick={(e) => e.preventDefault()}>
          <Wordmark />
        </a>
        <div className="action-buttons">
          <HelpMenu onGuide={() => setGuide(true)} />
        </div>
      </header>
      <main>
        <div className="landing-page">
          <div className="chiclet-hero">
            <div className="app-icon" role="presentation">
              <img src={HERO_LOGO} alt="" aria-hidden="true" width={100} height={100} data-testid="mail-app-icon" />
            </div>
          </div>
          <h1 className="application-title">Mboux Mail</h1>
          <h2 className="application-description">Private, secure and personal email from Mboux.</h2>
          <div className="landing-page-content">
            <button type="button" className="sign-in-button" onClick={onSignIn}>
              Sign In
            </button>
            <h3 className="subdescription">Sign in with your account to access your mail or create a new mail address.</h3>

            <div className="tiles">
              <div className="tile-row tiles-top">
                <div className="column">
                  <Tile id="A" icon={<TileEnvelope />} title="Email, made simple" className="tall" art={<MiniMailArt />}>
                    Mboux Mail works with the Mail app on all your devices, with helpful features like categorization,
                    smart search, undo send, rich links, reminders and more. And of course, you can always reach your mail from
                    any browser, anywhere.
                  </Tile>
                </div>
                <div className="column">
                  <Tile id="B" icon={<TilePersonShield />} title="Always Ad-free">
                    Your messages are never read for advertising, and you will never see ads in your inbox.
                  </Tile>
                  <Tile id="C" icon={<TileSparkleTray />} title="Mail Cleanup">
                    Unsubscribe and clear out unwanted or older messages to cut the noise in your inbox.
                  </Tile>
                </div>
              </div>
              <div className="tile-row">
                <Tile id="D" icon={<TileHand />} title="Private and Secure" className="wide full-text-width">
                  Privacy protection stops senders from learning about your mail activity. It hides your network
                  address so senders cannot link it to the rest of what you do online or determine where you are.
                  Two-factor authentication and encryption help keep your email safe.
                </Tile>
              </div>
              <div className="tile-row">
                <Tile id="E" icon={<TileEnvelopeShield />} title="Hide My Address" className="wide" art={<MiniAliasArt />}>
                  With Mboux+, you can create unique, random email addresses that forward to your inbox, so you can
                  send and receive email and hide your real address.
                </Tile>
              </div>
              <div className="tile-row tiles-pair">
                <Tile id="F" icon={<TileGlobe />} title="Personalise with a Custom Domain">
                  With Mboux+, you can customise your email address with a personal domain name. Bring a domain you already own
                  or purchase a new one straight from Mail settings.
                </Tile>
                <Tile id="G" icon={<TileShieldCheck />} title="Spam and Phishing Protection">
                  Mboux Mail uses strong spam filtering. Verified brand badges help keep you safe from fake messages
                  that try to trick you.
                </Tile>
              </div>
            </div>
          </div>
        </div>

        <div className="faq">
          <div className="section">
            <h2>Questions? Answered.</h2>
            <ul className="accordion">
              {FAQ.map((f, i) => (
                <AccordionItem key={f.q} q={f.q} a={f.a} index={i} />
              ))}
            </ul>
          </div>
        </div>
      </main>
      <footer>
        <div className="legal-footer">
          <div className="legal-footer-content">
            <div className="inner-row links">
              <a href="#" onClick={(e) => e.preventDefault()}>
                System Status
              </a>
              <span className="separator" aria-hidden />
              <a href="#" onClick={(e) => e.preventDefault()}>
                Privacy Policy
              </a>
              <span className="separator" aria-hidden />
              <a href="#" onClick={(e) => e.preventDefault()}>
                Terms &amp; Conditions
              </a>
            </div>
            <div className="inner-row">
              <span className="copyright">Copyright © 2026 Mboux Mail. All rights reserved.</span>
            </div>
          </div>
        </div>
      </footer>
      {guide && <GuideSheet onClose={() => setGuide(false)} />}
    </div>
  );
}
