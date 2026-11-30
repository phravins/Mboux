import { useEffect, useMemo, useRef, useState } from 'react';
import type { Alias, HiddenAddress, MailState, Plan, Person, Profile as ProfileT } from './types';
import { IBack, IClose, ICheck, IPlus, MbouxLogo } from '../Icons';
import {
  beginTwoFactor,
  changeMailPassword,
  checkCustomDomain,
  createAppPassword,
  disableTwoFactor,
  enableTwoFactor,
  endSessions,
  listSessions,
  loadSecurity,
  newRecoveryCodes,
  revokeAppPassword,
  type HostedMailbox,
  type MailServerInfo,
  type NewAppPassword,
  type RemoteSession,
} from '../api';
import { uid } from './reducer';
import { fileSize, initials } from './util';

export const MAIL_DOMAIN = 'mboux.example';
const RELAY_DOMAIN = 'privaterelay.mboux.example';

export const PLANS: { id: Plan; name: string; gb: number; price: string; perks: string[] }[] = [
  { id: 'free', name: 'Free', gb: 5, price: 'Free', perks: ['5 GB of storage', 'Mboux Mail with 3 extra addresses'] },
  { id: '50', name: 'Mboux+ 50 GB', gb: 50, price: '£0.99/month', perks: ['50 GB of storage', 'Hide My Address', 'Custom email domain', 'Share with up to 5 others'] },
  { id: '200', name: 'Mboux+ 200 GB', gb: 200, price: '£2.99/month', perks: ['200 GB of storage', 'Everything in 50 GB'] },
  { id: '2000', name: 'Mboux+ 2 TB', gb: 2000, price: '£8.99/month', perks: ['2 TB of storage', 'Everything in 200 GB'] },
  { id: '6000', name: 'Mboux+ 6 TB', gb: 6000, price: '£29.99/month', perks: ['6 TB of storage', 'Everything in 2 TB'] },
];

const ALIAS_COLOURS = ['#007aff', '#34c759', '#ff9500', '#ff3b30', '#af52de', '#5ac8fa', '#ffcc00'];
const WORDS_A = ['sunny', 'quiet', 'brave', 'misty', 'swift', 'amber', 'silver', 'cosmic', 'velvet', 'lucky', 'gentle', 'bright'];
const WORDS_B = ['meadow', 'harbor', 'falcon', 'maple', 'comet', 'river', 'pebble', 'lantern', 'willow', 'ember', 'canyon', 'otter'];
const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];
const randomRelay = (domain = RELAY_DOMAIN) => `${pick(WORDS_A)}_${pick(WORDS_B)}_${Math.floor(10 + Math.random() * 89)}@${domain}`;

export function ProfileAvatar({ profile, me, size = 32 }: { profile: ProfileT; me: Person; size?: number }) {
  if (profile.photo)
    return <img className="pf-avatar-img" src={profile.photo} alt="" width={size} height={size} style={{ width: size, height: size }} />;
  return (
    <span className="pf-avatar-initials" style={{ width: size, height: size, fontSize: size * 0.4 }} aria-hidden>
      {initials({ name: `${profile.firstName} ${profile.lastName}`.trim() || me.name, email: me.email })}
    </span>
  );
}

function describeAgent(ua: string) {
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return { name: `${browser}${os ? ` on ${os}` : ''}`, phone: /Android|iPhone/.test(ua) };
}

function ago(ts: number) {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 2) return 'Active now';
  if (m < 60) return `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h > 1 ? 's' : ''} ago`;
  return new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

async function resizePhoto(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const s = 192;
    const c = document.createElement('canvas');
    c.width = c.height = s;
    const ctx = c.getContext('2d')!;
    const side = Math.min(img.width, img.height);
    ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, s, s);
    return c.toDataURL('image/jpeg', 0.85);
  } finally {
    URL.revokeObjectURL(url);
  }
}

interface Props {
  state: MailState;
  me: Person;
  token?: string;
  /* This Mboux server's own mail service, when the person has a mailbox on it. */
  mailServer?: MailServerInfo | null;
  onPatch: (patch: Partial<ProfileT>) => void;
  onRename: (name: string) => void;
  onClose: () => void;
  onSignOut: () => void;
  onToast: (t: string) => void;
  onOpenSettings: () => void;
  onOpenAccounts: () => void;
}

type Sheet = null | 'plan' | 'photo';

export default function Profile(p: Props) {
  const pf = p.state.profile;
  const [closing, setClosing] = useState(false);
  const [sheet, setSheet] = useState<Sheet>(null);
  const plan = PLANS.find((x) => x.id === pf.plan) ?? PLANS[0];
  const paid = pf.plan !== 'free';
  // A mailbox on this Mboux server: its addresses, storage and domain are real, so those cards show.
  const hosted = p.mailServer?.mailboxes[0] ?? null;
  const ownMail = !p.token || !!hosted;
  const domain = p.mailServer?.domain ?? MAIL_DOMAIN;
  const relayDomain = p.mailServer?.relayDomain ?? RELAY_DOMAIN;

  const close = () => {
    setClosing(true);
    window.setTimeout(p.onClose, 260);
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !sheet) close();
    };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  });

  const fullName = `${pf.firstName} ${pf.lastName}`.trim() || p.me.name;

  /* ---- storage ---- */
  const usage = useMemo(() => {
    // A hosted mailbox: what the mail server counts, against its real limit.
    if (hosted?.quota) {
      const used = hosted.quota.used;
      return { mailBytes: used, photos: 0, docs: 0, backups: 0, total: hosted.quota.limit || 0, used };
    }
    const mailBytes = p.state.messages.reduce(
      (n, m) => n + 2048 + m.body.length * 2 + (m.attachments ?? []).reduce((a, x) => a + x.size, 0),
      0,
    );
    const photos = 1.42 * 1024 ** 3;
    const docs = 0.38 * 1024 ** 3;
    const backups = 0.21 * 1024 ** 3;
    const total = plan.gb * 1024 ** 3;
    return { mailBytes, photos, docs, backups, total, used: mailBytes + photos + docs + backups };
  }, [p.state.messages, plan.gb, hosted]);
  const pct = (b: number) => `${usage.total ? Math.max(0.4, (b / usage.total) * 100) : 0.4}%`;
  const totalLabel = hosted?.quota ? (usage.total ? fileSize(usage.total) : '') : plan.gb >= 1000 ? `${plan.gb / 1000} TB` : `${plan.gb} GB`;

  return (
    <div className={`profile-layer ${closing ? 'closing' : ''}`} role="dialog" aria-modal="true" aria-label="Account settings">
      <header className="pf-bar">
        <button className="back-btn" onClick={close}>
          <IBack size={20} />
          <span>Mail</span>
        </button>
        <span className="pf-bar-title">
          <MbouxLogo size={22} /> Mboux Account
        </span>
        <button className="pf-done" onClick={close}>
          Done
        </button>
      </header>

      <div className="pf-scroll">
        <div className="pf-wrap">
          {/* ---------- Header ---------- */}
          <section className="pf-hero">
            <button className="pf-photo" onClick={() => setSheet('photo')} aria-label="Change profile photo">
              <ProfileAvatar profile={pf} me={p.me} size={96} />
              <span className="pf-photo-edit">Edit</span>
            </button>
            <h1>{fullName}</h1>
            <div className="pf-email">{p.me.email}</div>
            {ownMail && <div className={`pf-badge ${paid ? 'plus' : ''}`}>{paid ? `${plan.name} subscriber` : 'Free account'}</div>}
          </section>

          <div className="pf-grid">
            {ownMail && (
            <>
            {/* ---------- Storage ---------- */}
            <Card title="Storage" wide action={<button className="pf-link" onClick={() => setSheet('plan')}>Manage</button>}>
              <div className="pf-storage-line">
                <strong>{fileSize(usage.used)}</strong> {totalLabel ? `of ${totalLabel} used` : 'used, no limit'}
              </div>
              <div className="pf-storage-bar" aria-hidden>
                <span className="s-mail" style={{ width: pct(usage.mailBytes) }} />
                {!hosted && (
                  <>
                    <span className="s-photos" style={{ width: pct(usage.photos) }} />
                    <span className="s-docs" style={{ width: pct(usage.docs) }} />
                    <span className="s-backups" style={{ width: pct(usage.backups) }} />
                  </>
                )}
              </div>
              <ul className="pf-legend">
                <li><i className="s-mail" /> Mail <em>{fileSize(usage.mailBytes)}</em></li>
                {!hosted && (
                  <>
                    <li><i className="s-photos" /> Photos <em>{fileSize(usage.photos)}</em></li>
                    <li><i className="s-docs" /> Documents <em>{fileSize(usage.docs)}</em></li>
                    <li><i className="s-backups" /> Backups <em>{fileSize(usage.backups)}</em></li>
                  </>
                )}
              </ul>
            </Card>

            {/* ---------- Plan ---------- */}
            <Card title={paid ? 'Mboux+' : 'Upgrade to Mboux+'}>
              <div className="pf-plan">
                <MbouxLogo size={44} />
                <div>
                  <strong>{plan.name}</strong>
                  <span>{plan.price}</span>
                </div>
              </div>
              <ul className="pf-perks">
                {(paid ? plan.perks : PLANS[1].perks).map((x) => (
                  <li key={x}>
                    <ICheck size={13} /> {x}
                  </li>
                ))}
              </ul>
              <button className="pf-btn primary" onClick={() => setSheet('plan')}>
                {paid ? 'Change Storage Plan' : 'Upgrade'}
              </button>
            </Card>
            </>
            )}

            <PersonalInfo pf={p.state.profile} onSave={(patch) => {
              p.onPatch(patch);
              const name = `${patch.firstName ?? pf.firstName} ${patch.lastName ?? pf.lastName}`.trim();
              if (name) p.onRename(name);
              p.onToast('Personal information saved');
            }} />

            <Security
              pf={pf}
              me={p.me}
              token={p.token}
              hosted={hosted}
              onPatch={p.onPatch}
              onToast={p.onToast}
              onSignOut={p.onSignOut}
            />

            {hosted && p.token && <AppPasswords token={p.token} mailbox={hosted} onToast={p.onToast} />}

            {ownMail && (
              <>
                <Aliases pf={pf} domain={domain} onPatch={p.onPatch} onToast={p.onToast} />
                <HideMyAddress pf={pf} paid={paid} relayDomain={relayDomain} onPatch={p.onPatch} onToast={p.onToast} onUpgrade={() => setSheet('plan')} />
                <CustomDomain
                  pf={pf}
                  me={hosted ? { name: p.me.name, email: hosted.address } : p.me}
                  paid={paid}
                  domain={domain}
                  token={p.token}
                  hosted={hosted}
                  onPatch={p.onPatch}
                  onToast={p.onToast}
                  onUpgrade={() => setSheet('plan')}
                />
              </>
            )}

            {p.token && (
              <Card title="Mail Accounts">
                <p className="pf-muted">
                  {(p.state.accounts ?? []).map((a) => a.email).join(', ') || 'No accounts connected.'}
                </p>
                <button className="pf-btn" onClick={p.onOpenAccounts}>
                  Manage Accounts
                </button>
              </Card>
            )}

            <Devices token={p.token} onToast={p.onToast} onSignOut={p.onSignOut} />

            <Card title="Mail">
              <p className="pf-muted">Rules, blocked senders, forwarding, signature, auto-reply and layout.</p>
              <button className="pf-btn" onClick={p.onOpenSettings}>
                Open Mail Settings
              </button>
            </Card>
          </div>

          <footer className="pf-foot">
            Mboux account since {new Date(pf.memberSince).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}
          </footer>
        </div>
      </div>

      {sheet === 'plan' && (
        <PlanSheet
          current={pf.plan}
          onClose={() => setSheet(null)}
          onChoose={(id) => {
            p.onPatch({ plan: id });
            setSheet(null);
            p.onToast(id === 'free' ? 'You are now on the free plan' : `Upgraded to ${PLANS.find((x) => x.id === id)!.name}`);
          }}
        />
      )}
      {sheet === 'photo' && (
        <PhotoSheet
          pf={pf}
          me={p.me}
          onClose={() => setSheet(null)}
          onSave={(photo) => {
            p.onPatch({ photo });
            setSheet(null);
            p.onToast(photo ? 'Profile photo updated' : 'Profile photo removed');
          }}
        />
      )}
    </div>
  );
}

function Card({ title, children, wide, action }: { title: string; children: React.ReactNode; wide?: boolean; action?: React.ReactNode }) {
  return (
    <section className={`pf-card ${wide ? 'wide' : ''}`}>
      <div className="pf-card-head">
        <h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/* ---------------- Personal information ---------------- */
function PersonalInfo({ pf, onSave }: { pf: ProfileT; onSave: (p: Partial<ProfileT>) => void }) {
  const [f, setF] = useState({ firstName: pf.firstName, lastName: pf.lastName, birthday: pf.birthday, country: pf.country, language: pf.language });
  const dirty = (Object.keys(f) as (keyof typeof f)[]).some((k) => f[k] !== pf[k]);
  return (
    <Card title="Personal Information">
      <form
        className="pf-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!f.firstName.trim()) return;
          onSave({ ...f, firstName: f.firstName.trim(), lastName: f.lastName.trim() });
        }}
      >
        <div className="pf-row2">
          <label>
            First name
            <input value={f.firstName} onChange={(e) => setF({ ...f, firstName: e.target.value })} required maxLength={40} />
          </label>
          <label>
            Last name
            <input value={f.lastName} onChange={(e) => setF({ ...f, lastName: e.target.value })} maxLength={40} />
          </label>
        </div>
        <label>
          Birthday
          <input type="date" value={f.birthday} onChange={(e) => setF({ ...f, birthday: e.target.value })} />
        </label>
        <div className="pf-row2">
          <label>
            Country or region
            <select value={f.country} onChange={(e) => setF({ ...f, country: e.target.value })}>
              {['United Kingdom', 'United States', 'India', 'Canada', 'Australia', 'Germany', 'France', 'Japan', 'Singapore', 'United Arab Emirates'].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <label>
            Language
            <select value={f.language} onChange={(e) => setF({ ...f, language: e.target.value })}>
              {['English (UK)', 'English (US)', 'Hindi', 'Tamil', 'Deutsch', 'Français', 'Español', '日本語'].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="pf-actions">
          <button type="submit" className="pf-btn primary" disabled={!dirty || !f.firstName.trim()}>
            Save
          </button>
        </div>
      </form>
    </Card>
  );
}

/* ---------------- Sign-in and security ---------------- */
function Security({
  pf,
  me,
  token,
  hosted,
  onPatch,
  onToast,
  onSignOut,
}: {
  pf: ProfileT;
  me: Person;
  token?: string;
  hosted?: HostedMailbox | null;
  onPatch: (p: Partial<ProfileT>) => void;
  onToast: (t: string) => void;
  onSignOut: () => void;
}) {
  const [phone, setPhone] = useState(pf.phone);

  return (
    <Card title="Sign-In and Security">
      <div className="pf-item">
        <div>
          <div className="pf-item-title">Email and phone numbers</div>
          <div className="pf-item-sub">{me.email}</div>
        </div>
      </div>
      <form
        className="pf-inline"
        onSubmit={(e) => {
          e.preventDefault();
          onPatch({ phone: phone.trim() });
          onToast(phone.trim() ? 'Phone number saved' : 'Phone number removed');
        }}
      >
        <input type="tel" placeholder="Add a phone number" value={phone} onChange={(e) => setPhone(e.target.value.replace(/[^\d+\s()-]/g, ''))} aria-label="Phone number" />
        <button className="pf-btn" disabled={phone.trim() === pf.phone}>
          Save
        </button>
      </form>

      <div className="pf-item">
        <div>
          <div className="pf-item-title">Signing in</div>
          <div className="pf-item-sub">
            {hosted
              ? `You sign in with your Mboux address, ${hosted.address}, and its password. Use the same in other mail apps.`
              : token
                ? 'You sign in with your mail account. Its password or app password is kept encrypted on your Mboux server.'
                : 'This sample mailbox is kept in this browser only.'}
          </div>
        </div>
      </div>
      {hosted && token && <ChangePassword token={token} mailbox={hosted} onToast={onToast} />}
      {token && <TwoFactorSection token={token} hosted={!!hosted} onToast={onToast} />}

      <button
        className="pf-btn danger"
        onClick={async () => {
          if (!window.confirm('Sign out of Mboux on every browser, including this one?')) return;
          if (token) await endSessions(token).catch(() => undefined);
          onSignOut();
        }}
      >
        Sign Out of All Browsers
      </button>
    </Card>
  );
}

/* A hosted mailbox's password, changed on the mail server itself. */
function ChangePassword({ token, mailbox, onToast }: { token: string; mailbox: HostedMailbox; onToast: (t: string) => void }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ current: '', next: '', again: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  if (!open)
    return (
      <button className="pf-btn" style={{ marginRight: 8 }} onClick={() => setOpen(true)}>
        Change Password
      </button>
    );
  return (
    <form
      className="pf-form pf-add"
      onSubmit={async (e) => {
        e.preventDefault();
        if (f.next.length < 8) return setErr('Choose a password of at least 8 characters.');
        if (f.next !== f.again) return setErr('The new passwords are different.');
        setBusy(true);
        setErr('');
        try {
          const r = await changeMailPassword(token, f.current, f.next, mailbox.accountId);
          onToast(r.revokedAppPasswords ? `Password changed. Your ${r.revokedAppPasswords} app password${r.revokedAppPasswords > 1 ? 's were' : ' was'} revoked: make new ones for your mail apps` : 'Password changed');
          setF({ current: '', next: '', again: '' });
          setOpen(false);
        } catch (x) {
          setErr((x as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <input type="password" placeholder="Current password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} aria-label="Current password" required />
      <input type="password" placeholder="New password" autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} aria-label="New password" required />
      <input type="password" placeholder="New password again" autoComplete="new-password" value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} aria-label="New password again" required />
      {err && <div className="pf-error">{err}</div>}
      <div className="pf-actions">
        <button type="button" className="pf-btn" onClick={() => (setOpen(false), setErr(''))}>
          Cancel
        </button>
        <button className="pf-btn primary" disabled={busy}>
          Change Password
        </button>
      </div>
    </form>
  );
}

/* Two-factor sign-in: a code from an authenticator app at every sign-in, with recovery codes for a lost phone. */
function TwoFactorSection({ token, hosted, onToast }: { token: string; hosted: boolean; onToast: (t: string) => void }) {
  const [status, setStatus] = useState<{ enabled: boolean; recoveryCodesLeft: number } | null>(null);
  const [mode, setMode] = useState<'idle' | 'setup' | 'codes' | 'disable' | 'regen'>('idle');
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [code, setCode] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const reload = () => void loadSecurity(token).then((r) => setStatus(r.twoFactor), () => undefined);
  useEffect(reload, [token]);
  const reset = () => (setMode('idle'), setCode(''), setErr(''), setSetup(null));
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr('');
    try {
      await fn();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!status) return null;
  const copy = (text: string, what: string) => {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
    onToast(`${what} copied`);
  };
  const codeInput = (
    <input
      autoFocus
      placeholder="6-digit code"
      inputMode="numeric"
      autoComplete="one-time-code"
      value={code}
      onChange={(e) => setCode(e.target.value.replace(/[^0-9a-zA-Z-]/g, '').slice(0, 12))}
      aria-label="Code from your authenticator app"
    />
  );

  return (
    <>
      <div className="pf-item">
        <div>
          <div className="pf-item-title">Two-factor sign-in</div>
          <div className={`pf-item-sub ${status.enabled ? 'ok' : ''}`}>
            {status.enabled
              ? `On. Signing in also asks for a code from your authenticator app. ${status.recoveryCodesLeft} recovery code${status.recoveryCodesLeft === 1 ? '' : 's'} left.`
              : 'Off. Turn it on to ask for a code from an authenticator app whenever you sign in.'}
            {status.enabled && hosted ? ' Mail apps on your phone and computer need an app password.' : ''}
          </div>
        </div>
      </div>

      {mode === 'idle' && !status.enabled && (
        <button className="pf-btn" style={{ marginRight: 8 }} disabled={busy} onClick={() => run(async () => (setSetup(await beginTwoFactor(token)), setMode('setup')))}>
          Turn On Two-Factor Sign-In
        </button>
      )}
      {mode === 'idle' && status.enabled && (
        <>
          <button className="pf-btn" style={{ marginRight: 8 }} onClick={() => setMode('regen')}>
            New Recovery Codes
          </button>
          <button className="pf-btn danger" style={{ marginRight: 8 }} onClick={() => setMode('disable')}>
            Turn Off Two-Factor Sign-In
          </button>
        </>
      )}

      {mode === 'setup' && setup && (
        <form
          className="pf-form pf-add"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const r = await enableTwoFactor(token, code);
              setCodes(r.recoveryCodes);
              setCode('');
              setMode('codes');
              reload();
              onToast('Two-factor sign-in is on');
            });
          }}
        >
          <p className="pf-muted">
            In your authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Apple Passwords and others), add an account with this setup key,
            then enter the code it shows.
          </p>
          <div className="pf-generated">
            <span className="mono">{setup.secret.match(/.{1,4}/g)!.join(' ')}</span>
            <button type="button" className="pf-link" onClick={() => copy(setup.secret, 'Setup key')}>
              Copy
            </button>
          </div>
          <a className="pf-link" href={setup.uri}>
            On this phone? Open it in your authenticator app
          </a>
          {codeInput}
          {err && <div className="pf-error">{err}</div>}
          <div className="pf-actions">
            <button type="button" className="pf-btn" onClick={reset}>
              Cancel
            </button>
            <button className="pf-btn primary" disabled={busy || code.length < 6}>
              Turn On
            </button>
          </div>
        </form>
      )}

      {mode === 'codes' && (
        <div className="pf-form pf-add">
          <p className="pf-muted">
            Your recovery codes. If you lose your phone, each one signs you in once instead of a code from the app. Keep them somewhere safe: they are shown only now.
          </p>
          <ul className="pf-list">
            {codes.map((c) => (
              <li key={c}>
                <span className="mono">{c}</span>
              </li>
            ))}
          </ul>
          <div className="pf-actions">
            <button type="button" className="pf-btn" onClick={() => copy(codes.join('\n'), 'Recovery codes')}>
              Copy
            </button>
            <button type="button" className="pf-btn primary" onClick={() => (setCodes([]), reset())}>
              Done
            </button>
          </div>
        </div>
      )}

      {(mode === 'disable' || mode === 'regen') && (
        <form
          className="pf-form pf-add"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              if (mode === 'disable') {
                await disableTwoFactor(token, code);
                onToast('Two-factor sign-in is off');
                reset();
              } else {
                const r = await newRecoveryCodes(token, code);
                setCodes(r.recoveryCodes);
                setCode('');
                setMode('codes');
              }
              reload();
            });
          }}
        >
          <p className="pf-muted">
            {mode === 'disable' ? 'To turn it off, enter a code from your authenticator app or a recovery code.' : 'Enter a code from your authenticator app. Your old recovery codes stop working.'}
          </p>
          {codeInput}
          {err && <div className="pf-error">{err}</div>}
          <div className="pf-actions">
            <button type="button" className="pf-btn" onClick={reset}>
              Cancel
            </button>
            <button className={`pf-btn ${mode === 'disable' ? 'danger' : 'primary'}`} disabled={busy || code.length < 6}>
              {mode === 'disable' ? 'Turn Off' : 'Make New Codes'}
            </button>
          </div>
        </form>
      )}
    </>
  );
}

/* ---------------- App passwords (a hosted mailbox) ---------------- */
function AppPasswords({ token, mailbox, onToast }: { token: string; mailbox: HostedMailbox; onToast: (t: string) => void }) {
  const [list, setList] = useState(mailbox.appPasswords);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [made, setMade] = useState<NewAppPassword | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => setList(mailbox.appPasswords), [mailbox.appPasswords]);
  const sec = (s: { security: string }) => (s.security === 'tls' ? 'SSL/TLS' : s.security === 'starttls' ? 'STARTTLS' : 'none');

  return (
    <Card title="App Passwords" action={<span className="pf-count">{list.length}</span>}>
      <p className="pf-muted">
        Mail apps on your phone and computer sign in with an app password instead of your Mboux password. Make one for each app, and revoke it if you stop using
        the app or lose the device.{mailbox.twoFactor ? ' With two-factor sign-in on, your Mboux password doesn’t work in mail apps at all.' : ''}
      </p>
      {list.length > 0 && (
        <ul className="pf-list">
          {list.map((a) => (
            <li key={a.id}>
              <div className="pf-li-main">
                <div className="pf-item-title">{a.name}</div>
                <div className="pf-item-sub">Made {new Date(a.created).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</div>
              </div>
              <button
                className="pf-x"
                aria-label={`Revoke ${a.name}`}
                onClick={async () => {
                  if (!window.confirm(`Revoke the app password for ${a.name}? That app will stop getting mail until you give it a new one.`)) return;
                  try {
                    await revokeAppPassword(token, a.id);
                    setList((l) => l.filter((x) => x.id !== a.id));
                    onToast('App password revoked');
                  } catch (x) {
                    onToast((x as Error).message);
                  }
                }}
              >
                <IClose size={11} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {made ? (
        <div className="pf-form pf-add">
          <p className="pf-muted">The app password for {made.name}. Type it in the app now: it won’t be shown again.</p>
          <div className="pf-generated">
            <span className="mono">{made.password}</span>
            <button
              type="button"
              className="pf-link"
              onClick={() => {
                void navigator.clipboard?.writeText(made.password).catch(() => undefined);
                onToast('App password copied');
              }}
            >
              Copy
            </button>
          </div>
          <p className="pf-muted">
            In the app use <strong>{made.user}</strong> as the user name. Incoming (IMAP): {made.imap.host}, port {made.imap.port}, {sec(made.imap)}. Outgoing (SMTP):{' '}
            {made.smtp.host}, port {made.smtp.port}, {sec(made.smtp)}.
          </p>
          <div className="pf-actions">
            <button type="button" className="pf-btn primary" onClick={() => (setMade(null), setAdding(false), setName(''))}>
              Done
            </button>
          </div>
        </div>
      ) : adding ? (
        <form
          className="pf-form pf-add"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setErr('');
            try {
              const r = await createAppPassword(token, name.trim() || 'Mail app', mailbox.accountId);
              setMade(r);
              setList((l) => [...l, { id: r.id, name: r.name, created: r.created }]);
            } catch (x) {
              setErr((x as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <input autoFocus placeholder="App or device, for example iPhone Mail" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} aria-label="App or device" />
          {err && <div className="pf-error">{err}</div>}
          <div className="pf-actions">
            <button type="button" className="pf-btn" onClick={() => (setAdding(false), setErr(''))}>
              Cancel
            </button>
            <button className="pf-btn primary" disabled={busy}>
              Create
            </button>
          </div>
        </form>
      ) : (
        <button className="pf-btn" onClick={() => setAdding(true)}>
          <IPlus size={14} /> Create App Password
        </button>
      )}
    </Card>
  );
}

/* ---------------- Extra email addresses ---------------- */
function Aliases({ pf, domain, onPatch, onToast }: { pf: ProfileT; domain: string; onPatch: (p: Partial<ProfileT>) => void; onToast: (t: string) => void }) {
  const [adding, setAdding] = useState(false);
  const [local, setLocal] = useState('');
  const [label, setLabel] = useState('');
  const [colour, setColour] = useState(ALIAS_COLOURS[0]);
  const [err, setErr] = useState('');
  const full = `${local.toLowerCase()}@${domain}`;

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const l = local.trim().toLowerCase();
    if (!/^[a-z][a-z0-9._-]{2,29}$/.test(l)) return setErr('Use 3–30 letters, numbers, dots, dashes or underscores, starting with a letter.');
    if (pf.aliases.some((a) => a.address === full)) return setErr('You already have this address.');
    const alias: Alias = { id: uid(), address: full, label: label.trim() || 'Alias', color: colour, enabled: true };
    onPatch({ aliases: [...pf.aliases, alias] });
    onToast(`${full} added`);
    setAdding(false);
    setLocal('');
    setLabel('');
    setErr('');
  };

  return (
    <Card title="Email Addresses" action={<span className="pf-count">{pf.aliases.length} of 10</span>}>
      <p className="pf-muted">Add up to ten extra addresses to sort incoming mail or keep your main address private. You can send from them too.</p>
      <ul className="pf-list">
        {pf.aliases.map((a) => (
          <li key={a.id} className={a.enabled ? '' : 'off'}>
            <i className="pf-dot" style={{ background: a.color }} />
            <div className="pf-li-main">
              <div className="pf-item-title">{a.address}</div>
              <div className="pf-item-sub">
                {a.label}
                {a.enabled ? '' : ' · turned off'}
              </div>
            </div>
            <input
              type="checkbox"
              className="switch small"
              checked={a.enabled}
              aria-label={`${a.address} on or off`}
              onChange={(e) => onPatch({ aliases: pf.aliases.map((x) => (x.id === a.id ? { ...x, enabled: e.target.checked } : x)) })}
            />
            <button
              className="pf-x"
              aria-label={`Delete ${a.address}`}
              onClick={() => {
                if (!window.confirm(`Delete ${a.address}? Mail sent to it will no longer arrive.`)) return;
                onPatch({ aliases: pf.aliases.filter((x) => x.id !== a.id) });
                onToast('Address deleted');
              }}
            >
              <IClose size={11} />
            </button>
          </li>
        ))}
      </ul>
      {adding ? (
        <form className="pf-form pf-add" onSubmit={add}>
          <div className="pf-addr">
            <input autoFocus placeholder="name" value={local} onChange={(e) => setLocal(e.target.value.replace(/\s/g, ''))} aria-label="New address" />
            <span>@{domain}</span>
          </div>
          <input placeholder="Label (for example Shopping)" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={30} aria-label="Label" />
          <div className="pf-colours" role="radiogroup" aria-label="Colour">
            {ALIAS_COLOURS.map((c) => (
              <button key={c} type="button" role="radio" aria-checked={colour === c} className={colour === c ? 'on' : ''} style={{ background: c }} onClick={() => setColour(c)} />
            ))}
          </div>
          {err && <div className="pf-error">{err}</div>}
          <div className="pf-actions">
            <button type="button" className="pf-btn" onClick={() => setAdding(false)}>
              Cancel
            </button>
            <button className="pf-btn primary">Add Address</button>
          </div>
        </form>
      ) : (
        <button className="pf-btn" disabled={pf.aliases.length >= 10} onClick={() => setAdding(true)}>
          <IPlus size={14} /> Add Address
        </button>
      )}
    </Card>
  );
}

/* ---------------- Hide My Address ---------------- */
function HideMyAddress({
  pf,
  paid,
  relayDomain,
  onPatch,
  onToast,
  onUpgrade,
}: {
  pf: ProfileT;
  paid: boolean;
  relayDomain: string;
  onPatch: (p: Partial<ProfileT>) => void;
  onToast: (t: string) => void;
  onUpgrade: () => void;
}) {
  const [draft, setDraft] = useState<HiddenAddress | null>(null);
  const active = pf.hidden.filter((h) => h.active);
  const inactive = pf.hidden.filter((h) => !h.active);
  const set = (list: HiddenAddress[]) => onPatch({ hidden: list });

  return (
    <Card title="Hide My Address" action={paid ? <span className="pf-count">{active.length} active</span> : undefined}>
      <p className="pf-muted">Create unique, random addresses that forward to your inbox, so you never have to share your real one.</p>
      {!paid ? (
        <button className="pf-btn primary" onClick={onUpgrade}>
          Upgrade to Mboux+ to use it
        </button>
      ) : (
        <>
          <ul className="pf-list">
            {[...active, ...inactive].map((h) => (
              <li key={h.id} className={h.active ? '' : 'off'}>
                <div className="pf-li-main">
                  <div className="pf-item-title mono">{h.address}</div>
                  <div className="pf-item-sub">
                    {h.label}
                    {h.note ? ` · ${h.note}` : ''}
                    {h.active ? '' : ' · deactivated'}
                  </div>
                </div>
                <button
                  className="pf-link"
                  onClick={() => {
                    void navigator.clipboard?.writeText(h.address).catch(() => undefined);
                    onToast('Address copied');
                  }}
                >
                  Copy
                </button>
                <button
                  className="pf-link"
                  onClick={() => {
                    set(pf.hidden.map((x) => (x.id === h.id ? { ...x, active: !x.active } : x)));
                    onToast(h.active ? 'Address deactivated – mail to it is no longer forwarded' : 'Address reactivated');
                  }}
                >
                  {h.active ? 'Deactivate' : 'Reactivate'}
                </button>
                {!h.active && (
                  <button className="pf-x" aria-label="Delete address" onClick={() => set(pf.hidden.filter((x) => x.id !== h.id))}>
                    <IClose size={11} />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {draft ? (
            <form
              className="pf-form pf-add"
              onSubmit={(e) => {
                e.preventDefault();
                set([...pf.hidden, { ...draft, label: draft.label.trim() || 'New address' }]);
                onToast('New hidden address created');
                setDraft(null);
              }}
            >
              <div className="pf-generated">
                <span className="mono">{draft.address}</span>
                <button type="button" className="pf-link" onClick={() => setDraft({ ...draft, address: randomRelay(relayDomain) })}>
                  Use different address
                </button>
              </div>
              <input autoFocus placeholder="Label (for example Newsletter)" value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} maxLength={40} aria-label="Label" />
              <input placeholder="Note (optional)" value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} maxLength={80} aria-label="Note" />
              <div className="pf-actions">
                <button type="button" className="pf-btn" onClick={() => setDraft(null)}>
                  Cancel
                </button>
                <button className="pf-btn primary">Continue</button>
              </div>
            </form>
          ) : (
            <button
              className="pf-btn"
              onClick={() => setDraft({ id: uid(), address: randomRelay(relayDomain), label: '', note: '', active: true, created: Date.now() })}
            >
              <IPlus size={14} /> Create New Address
            </button>
          )}
        </>
      )}
    </Card>
  );
}

/* ---------------- Custom email domain ---------------- */
function CustomDomain({
  pf,
  me,
  paid,
  domain,
  token,
  hosted,
  onPatch,
  onToast,
  onUpgrade,
}: {
  pf: ProfileT;
  me: Person;
  paid: boolean;
  domain: string;
  token?: string;
  /* With a mailbox on this Mboux server, the records and the check are real. */
  hosted?: HostedMailbox | null;
  onPatch: (p: Partial<ProfileT>) => void;
  onToast: (t: string) => void;
  onUpgrade: () => void;
}) {
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  const [checking, setChecking] = useState(false);
  const [addr, setAddr] = useState('');
  const [problem, setProblem] = useState('');
  const d = pf.domain;
  const real = !!hosted && !!token;
  const records = real && d && hosted!.customDomain?.name === d.name ? hosted!.customDomain.records : null;
  // "example.com" → "@", "sig1._domainkey.example.com" → "sig1._domainkey"
  const shortName = (n: string) => (d && n === d.name ? '@' : d && n.endsWith(`.${d.name}`) ? n.slice(0, -d.name.length - 1) : n);
  const verified = (x: NonNullable<ProfileT['domain']>) => {
    onPatch({ domain: { ...x, verified: true, addresses: x.addresses.length ? x.addresses : [`${me.email.split('@')[0]}@${x.name}`] } });
    onToast(`${x.name} is verified`);
  };

  return (
    <Card title="Custom Email Domain">
      <p className="pf-muted">Use a domain you own, like you@yourname.com, for your Mboux Mail.</p>
      {!paid ? (
        <button className="pf-btn primary" onClick={onUpgrade}>
          Upgrade to Mboux+ to use it
        </button>
      ) : !d ? (
        <form
          className="pf-inline"
          onSubmit={(e) => {
            e.preventDefault();
            const n = name.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
            if (!/^(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/.test(n)) return setErr('Enter a domain like yourname.com');
            onPatch({ domain: { name: n, verified: false, addresses: [] } });
            setErr('');
            setName('');
          }}
        >
          <input placeholder="yourname.com" value={name} onChange={(e) => setName(e.target.value)} aria-label="Domain" />
          <button className="pf-btn primary">Add Domain</button>
          {err && <div className="pf-error">{err}</div>}
        </form>
      ) : (
        <div className="pf-domain">
          <div className="pf-item">
            <div>
              <div className="pf-item-title">{d.name}</div>
              <div className={`pf-item-sub ${d.verified ? 'ok' : 'warn'}`}>{d.verified ? 'Verified and receiving mail' : 'Waiting for DNS records'}</div>
            </div>
            <button
              className="pf-link danger"
              onClick={() => {
                if (!window.confirm(`Stop using ${d.name} with Mboux Mail?`)) return;
                onPatch({ domain: null });
                onToast('Domain removed');
              }}
            >
              Remove
            </button>
          </div>
          {!d.verified && (
            <>
              <p className="pf-muted">Add these records at your domain provider, then check them.</p>
              <table className="pf-dns">
                <thead>
                  <tr>
                    <th>Type</th>
                    <th>Name</th>
                    <th>Value</th>
                  </tr>
                </thead>
                <tbody>
                  {real ? (
                    records ? (
                      records.map((r) => (
                        <tr key={`${r.type} ${r.name}`} title={r.purpose}>
                          <td>{r.type}</td>
                          <td>{shortName(r.name)}</td>
                          <td className="mono">{r.value}</td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={3} className="pf-muted">Getting the records…</td>
                      </tr>
                    )
                  ) : (
                    <>
                      <tr><td>MX</td><td>@</td><td className="mono">10 mx01.mail.{domain}.</td></tr>
                      <tr><td>MX</td><td>@</td><td className="mono">10 mx02.mail.{domain}.</td></tr>
                      <tr><td>TXT</td><td>@</td><td className="mono">v=spf1 include:spf.{domain} ~all</td></tr>
                      <tr><td>CNAME</td><td>sig1._domainkey</td><td className="mono">sig1.dkim.{d.name}.at.{domain}.</td></tr>
                    </>
                  )}
                </tbody>
              </table>
              {problem && <div className="pf-error">{problem}</div>}
              <button
                className="pf-btn primary"
                disabled={checking}
                onClick={async () => {
                  setChecking(true);
                  setProblem('');
                  if (!real) {
                    window.setTimeout(() => {
                      setChecking(false);
                      verified(d);
                    }, 1600);
                    return;
                  }
                  try {
                    // The mail server looks the domain up in DNS for real.
                    const r = await checkCustomDomain(token!, d.name);
                    if (r.active) verified(d);
                    else setProblem(r.problem || 'The records aren’t there yet.');
                  } catch (x) {
                    setProblem((x as Error).message);
                  } finally {
                    setChecking(false);
                  }
                }}
              >
                {checking ? 'Checking records…' : 'Check Records'}
              </button>
            </>
          )}
          {d.verified && (
            <>
              <ul className="pf-list">
                {d.addresses.map((a) => (
                  <li key={a}>
                    <div className="pf-li-main">
                      <div className="pf-item-title">{a}</div>
                    </div>
                    <button className="pf-x" aria-label={`Remove ${a}`} onClick={() => onPatch({ domain: { ...d, addresses: d.addresses.filter((x) => x !== a) } })}>
                      <IClose size={11} />
                    </button>
                  </li>
                ))}
              </ul>
              <form
                className="pf-inline"
                onSubmit={(e) => {
                  e.preventDefault();
                  const l = addr.trim().toLowerCase();
                  if (!/^[a-z0-9._-]{1,40}$/.test(l)) return;
                  const full = `${l}@${d.name}`;
                  if (!d.addresses.includes(full)) onPatch({ domain: { ...d, addresses: [...d.addresses, full] } });
                  setAddr('');
                }}
              >
                <div className="pf-addr">
                  <input placeholder="name" value={addr} onChange={(e) => setAddr(e.target.value)} aria-label="New domain address" />
                  <span>@{d.name}</span>
                </div>
                <button className="pf-btn" disabled={d.addresses.length >= 3}>
                  Add
                </button>
              </form>
            </>
          )}
        </div>
      )}
    </Card>
  );
}

/* ---------------- Devices ---------------- */
function Devices({ token, onToast, onSignOut }: { token?: string; onToast: (t: string) => void; onSignOut: () => void }) {
  const [list, setList] = useState<RemoteSession[] | null>(null);
  const [err, setErr] = useState('');
  const load = () => {
    if (!token) return;
    listSessions(token)
      .then((r) => setList(r.sessions))
      .catch((e) => setErr((e as Error).message));
  };
  useEffect(load, [token]);

  const rows: RemoteSession[] =
    list ?? [{ id: 'this', current: true, userAgent: navigator.userAgent, created: Date.now(), lastSeen: Date.now() }];

  return (
    <Card title="Devices and Browsers">
      {!token && <p className="pf-muted">Only this browser is shown while your mail is kept in the browser.</p>}
      {err && <div className="pf-error">{err}</div>}
      <ul className="pf-list">
        {rows.map((s) => {
          const d = describeAgent(s.userAgent);
          return (
            <li key={s.id}>
              <span className={`pf-device ${d.phone ? 'phone' : ''}`} aria-hidden />
              <div className="pf-li-main">
                <div className="pf-item-title">
                  {d.name}
                  {s.current && <span className="pf-tag">This browser</span>}
                </div>
                <div className="pf-item-sub">{s.current ? 'Active now' : ago(s.lastSeen)}</div>
              </div>
              {s.current ? (
                <button className="pf-link" onClick={onSignOut}>
                  Sign Out
                </button>
              ) : (
                <button
                  className="pf-link danger"
                  onClick={async () => {
                    if (!token) return;
                    await endSessions(token, s.id).catch(() => undefined);
                    onToast(`${d.name} was signed out`);
                    load();
                  }}
                >
                  Remove
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/* ---------------- Sheets ---------------- */
function SheetFrame({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="pf-sheet-layer" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="pf-sheet" role="dialog" aria-modal="true" aria-label={title} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <div className="pf-sheet-head">
          <h2>{title}</h2>
          <button className="round-close" aria-label="Close" onClick={onClose}>
            <IClose size={13} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function PlanSheet({ current, onChoose, onClose }: { current: Plan; onChoose: (p: Plan) => void; onClose: () => void }) {
  const [sel, setSel] = useState<Plan>(current === 'free' ? '50' : current);
  return (
    <SheetFrame title="Change Storage Plan" onClose={onClose}>
      <div className="pf-plans" role="radiogroup">
        {PLANS.map((pl) => (
          <button key={pl.id} role="radio" aria-checked={sel === pl.id} className={`pf-plan-opt ${sel === pl.id ? 'on' : ''}`} onClick={() => setSel(pl.id)}>
            <span className="pf-radio" />
            <span className="pf-plan-name">
              {pl.name}
              {pl.id === current && <span className="pf-tag">Current</span>}
            </span>
            <span className="pf-plan-price">{pl.price}</span>
          </button>
        ))}
      </div>
      <p className="pf-muted small">Demo only: no payment is taken. Changing plans takes effect at once.</p>
      <div className="pf-actions">
        <button className="pf-btn" onClick={onClose}>
          Cancel
        </button>
        <button className="pf-btn primary" disabled={sel === current} onClick={() => onChoose(sel)}>
          {sel === 'free' ? 'Downgrade' : PLANS.findIndex((x) => x.id === sel) > PLANS.findIndex((x) => x.id === current) ? 'Upgrade' : 'Change Plan'}
        </button>
      </div>
    </SheetFrame>
  );
}

function PhotoSheet({ pf, me, onSave, onClose }: { pf: ProfileT; me: Person; onSave: (photo: string | null) => void; onClose: () => void }) {
  const [photo, setPhoto] = useState<string | null>(pf.photo);
  const [err, setErr] = useState('');
  const input = useRef<HTMLInputElement>(null);
  return (
    <SheetFrame title="Profile Photo" onClose={onClose}>
      <div className="pf-photo-preview">
        <ProfileAvatar profile={{ ...pf, photo }} me={me} size={128} />
      </div>
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          if (!f.type.startsWith('image/')) return setErr('Choose a picture file.');
          try {
            setPhoto(await resizePhoto(f));
            setErr('');
          } catch {
            setErr('That picture could not be opened.');
          }
        }}
      />
      {err && <div className="pf-error">{err}</div>}
      <div className="pf-actions spread">
        <button className="pf-btn" onClick={() => input.current?.click()}>
          Choose Photo…
        </button>
        {photo && (
          <button className="pf-btn danger" onClick={() => setPhoto(null)}>
            Remove
          </button>
        )}
        <button className="pf-btn primary" disabled={photo === pf.photo} onClick={() => onSave(photo)}>
          Save
        </button>
      </div>
    </SheetFrame>
  );
}
