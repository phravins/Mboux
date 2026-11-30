import { useEffect, useRef, useState } from 'react';
import { IClose, MbouxLogo } from '../Icons';
import {
  connectAccount,
  discover,
  oauthUrl,
  redeemSignInCode,
  serverHealth,
  signUp,
  type ApiError,
  type Health,
  type Security,
  type ServerSettings,
} from '../api';
import type { AccountSummary, Person, Provider } from '../mail/types';

type Step = 'choose' | 'password' | 'manual' | 'checking' | 'create' | 'code';

interface ProviderInfo {
  id: Provider;
  label: string;
  mark: React.ReactNode;
  tint: string;
  /* What the password field is called, and where to make one. */
  secret: string;
  help?: { text: string; url: string };
  /* A mailbox on this Mboux server's own mail service. */
  hosted?: boolean;
}

const PROVIDERS: ProviderInfo[] = [
  { id: 'google', label: 'Google', mark: 'G', tint: '#4285f4', secret: 'Password' },
  { id: 'microsoft', label: 'Microsoft', mark: <MsMark />, tint: '#2f2f2f', secret: 'Password' },
  {
    id: 'icloud',
    label: 'iCloud Mail',
    mark: <CloudMark />,
    tint: '#3693f3',
    secret: 'App-specific password',
    help: {
      text: 'iCloud needs an app-specific password. Sign in at account.apple.com, open Sign-In and Security, then App-Specific Passwords.',
      url: 'https://account.apple.com/account/manage',
    },
  },
  {
    id: 'yahoo',
    label: 'Yahoo Mail',
    mark: 'Y!',
    tint: '#6001d2',
    secret: 'App password',
    help: {
      text: 'Yahoo needs an app password. Open Account Security in your Yahoo account and choose Generate app password.',
      url: 'https://login.yahoo.com/account/security',
    },
  },
  { id: 'other', label: 'Other Mail', mark: '@', tint: '#8e8e93', secret: 'Password' },
];

/* Shown when this Mboux server hosts mail itself. */
const MBOUX: ProviderInfo = { id: 'other', label: 'Mboux Mail', mark: <MbouxLogo size={34} still />, tint: 'transparent', secret: 'Password', hosted: true };

const validEmail = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());

const blankServer = (host = '', port = 993, security: Security = 'tls', user = ''): ServerSettings => ({ host, port, security, user });

export interface SignedIn {
  token: string;
  me: Person;
}

export default function SignIn({
  mode = 'signin',
  token,
  initialError,
  closing,
  onCancel,
  onSignedIn,
  onAdded,
  onDemo,
  signinCode,
}: {
  /* "signin": the mailbox is the way in. "add": connect another mailbox while signed in. */
  mode?: 'signin' | 'add';
  token?: string;
  initialError?: string;
  closing?: boolean;
  onCancel: () => void;
  onSignedIn?: (s: SignedIn) => void;
  onAdded?: (a: AccountSummary) => void;
  onDemo?: () => void;
  /* Back from Google or Microsoft to an account with two-factor sign-in: the one-time sign-in code still to redeem. */
  signinCode?: string;
}) {
  const [health, setHealth] = useState<Health | null | undefined>(undefined);
  const [step, setStep] = useState<Step>(signinCode ? 'code' : 'choose');
  // Two-factor sign-in: the code, and what to finish once it's entered.
  const [otp, setOtp] = useState('');
  const [codeFor, setCodeFor] = useState<'password' | 'manual' | 'oauth'>(signinCode ? 'oauth' : 'password');
  const [provider, setProvider] = useState<ProviderInfo>(PROVIDERS[4]);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [imap, setImap] = useState<ServerSettings>(blankServer());
  const [smtp, setSmtp] = useState<ServerSettings>(blankServer('', 465, 'tls'));
  const [manualFrom, setManualFrom] = useState<Step>('password');
  const [checking, setChecking] = useState(0); // 0 incoming, 1 outgoing
  const [error, setError] = useState(initialError ?? '');
  const [suggest, setSuggest] = useState<'google' | 'microsoft' | null>(null);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [again, setAgain] = useState('');
  const emailRef = useRef<HTMLInputElement>(null);
  const mail = health?.mail;
  const providers = mail ? [MBOUX, ...PROVIDERS] : PROVIDERS;

  useEffect(() => {
    void serverHealth().then(setHealth);
  }, []);
  useEffect(() => {
    if (step === 'password') window.setTimeout(() => emailRef.current?.focus(), 60);
  }, [step]);

  const close = () => {
    setLeaving(true);
    window.setTimeout(onCancel, 260);
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && step !== 'checking' && close();
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  });

  const oauthReady = (p: Provider) => (p === 'google' || p === 'microsoft' ? !!health?.oauth[p] : true);

  const choose = (p: ProviderInfo) => {
    setError('');
    setSuggest(null);
    if (p.hosted) {
      setProvider(p);
      setStep('password');
      return;
    }
    if (p.id === 'google' || p.id === 'microsoft') {
      if (!oauthReady(p.id)) {
        setError(`${p.label} sign-in isn't set up on this Mboux server yet. Ask whoever runs it to add the ${p.label} app keys, or use an app password with Other Mail.`);
        return;
      }
      window.location.href = oauthUrl(p.id, { token, hint: validEmail(email) ? email.trim() : undefined });
      return;
    }
    setProvider(p);
    setStep('password');
  };

  /* Fills the manual form with whatever the server could work out for this address. */
  const openManual = async () => {
    setError('');
    setManualFrom(step);
    const addr = email.trim().toLowerCase();
    if (validEmail(addr) && !imap.host) {
      setBusy(true);
      try {
        const d = await discover(addr);
        if (d.config) {
          setImap({ ...d.config.imap });
          setSmtp({ ...d.config.smtp });
        } else {
          const domain = addr.split('@')[1];
          setImap(blankServer(`imap.${domain}`, 993, 'tls', addr));
          setSmtp(blankServer(`smtp.${domain}`, 465, 'tls', addr));
        }
      } catch {
        /* leave it blank */
      } finally {
        setBusy(false);
      }
    } else if (!imap.user) {
      setImap((s) => ({ ...s, user: addr }));
      setSmtp((s) => ({ ...s, user: addr }));
    }
    setStep('manual');
  };

  const connect = async (manual: boolean) => {
    const addr = email.trim().toLowerCase();
    setError('');
    setSuggest(null);
    if (!validEmail(addr)) return setError('Enter a valid email address.');
    if (!password) return setError(`Enter the ${provider.secret.toLowerCase()} for this account.`);
    if (manual && (!imap.host.trim() || !smtp.host.trim())) return setError('Enter both the incoming and outgoing server names.');

    // An address at Gmail or Outlook works better with their own sign-in.
    if (provider.id === 'other' && !provider.hosted && !manual) {
      try {
        const d = await discover(addr);
        if ((d.provider === 'google' || d.provider === 'microsoft') && d.oauth) setSuggest(d.provider);
      } catch {
        /* carry on */
      }
    }

    const back = step;
    setStep('checking');
    setChecking(0);
    const t = window.setTimeout(() => setChecking(1), 1600);
    try {
      const r = await connectAccount(
        {
          provider: provider.id,
          email: addr,
          password,
          name: name.trim() || undefined,
          ...(manual ? { imap: { ...imap, user: imap.user.trim() || addr }, smtp: { ...smtp, user: smtp.user.trim() || addr } } : {}),
          ...(otp.trim() ? { code: otp.trim() } : {}),
        },
        mode === 'add' ? token : undefined,
      );
      window.clearTimeout(t);
      if (r.token && r.me) onSignedIn?.({ token: r.token, me: r.me });
      else onAdded?.(r.account);
    } catch (e) {
      window.clearTimeout(t);
      const err = e as ApiError;
      if (err.needCode) {
        // Two-factor sign-in: the password was right; now the code.
        setCodeFor(manual ? 'manual' : 'password');
        setError(otp.trim() ? err.message : '');
        setStep('code');
        return;
      }
      setStep(back);
      if (err.status === 422) {
        setError(err.message);
        void openManual();
        return;
      }
      setError(
        err.status === 401 && provider.help
          ? `${err.message} ${provider.id === 'icloud' || provider.id === 'yahoo' ? 'Use an app password, not your normal password.' : ''}`.trim()
          : err.message,
      );
    }
  };

  /* The second factor: finish the password sign-in, or the Google/Microsoft one. */
  const submitCode = async () => {
    if (!otp.trim()) return setError('Enter the code from your authenticator app.');
    setError('');
    if (codeFor !== 'oauth') return connect(codeFor === 'manual');
    setBusy(true);
    try {
      const r = await redeemSignInCode(signinCode!, otp.trim());
      onSignedIn?.({ token: r.token, me: r.me });
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  /* A new address on this server's own mail service. */
  const create = async () => {
    const local = email.trim().toLowerCase().replace(new RegExp(`@${(mail?.domain ?? '').replace(/\./g, '\\.')}$`), '');
    setError('');
    if (!/^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/.test(local) || local.includes('..')) return setError('Choose an address made of letters, numbers, dots, hyphens or underscores.');
    if (password.length < 8) return setError('Choose a password of at least 8 characters.');
    if (password !== again) return setError('The two passwords are different.');
    setBusy(true);
    try {
      const r = await signUp({ email: local, password, name: name.trim() || undefined }, mode === 'add' ? token : undefined);
      if (r.token && r.me) onSignedIn?.({ token: r.token, me: r.me });
      else onAdded?.(r.account);
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  const title =
    step === 'choose'
      ? mode === 'add'
        ? 'Add a Mail Account'
        : 'Sign in to Mboux Mail'
      : step === 'manual'
        ? 'Server Settings'
        : step === 'checking'
          ? 'Connecting…'
          : step === 'create'
            ? 'Create a Mboux Address'
            : step === 'code'
              ? 'Two-Factor Sign-In'
              : provider.label;

  return (
    <div className={`signin-backdrop ${leaving ? 'leaving' : ''} ${closing ? 'success' : ''}`}>
      <div className={`signin-card step-${step}`} role="dialog" aria-modal="true" aria-labelledby="signin-title">
        {step !== 'checking' && (
          <button className="signin-close" aria-label="Close" onClick={close}>
            <IClose size={14} />
          </button>
        )}
        {(step === 'password' || step === 'manual' || step === 'create' || (step === 'code' && codeFor !== 'oauth')) && (
          <button
            className="signin-back"
            onClick={() => {
              setError('');
              setOtp('');
              setStep(step === 'manual' ? manualFrom : step === 'create' ? 'password' : step === 'code' ? codeFor === 'manual' ? 'manual' : 'password' : 'choose');
            }}
          >
            ‹ Back
          </button>
        )}
        <div className="signin-icon">
          {step === 'choose' || step === 'checking' || step === 'create' || step === 'code' || provider.hosted ? (
            <MbouxLogo size={64} />
          ) : (
            <span className="prov-mark big" style={{ background: provider.tint }}>
              {provider.mark}
            </span>
          )}
        </div>
        <h1 id="signin-title">{title}</h1>

        {step === 'choose' && (
          <>
            <p className="signin-sub">
              {mode === 'add' ? 'Choose where the mailbox is.' : 'Sign in with the mailbox you already use. Your mail stays with your provider.'}
            </p>
            <div className="prov-grid">
              {providers.map((p) => {
                const off = health !== undefined && !oauthReady(p.id);
                return (
                  <button key={p.hosted ? 'mboux' : p.id} className={`prov-btn ${off ? 'off' : ''}`} onClick={() => choose(p)}>
                    <span className="prov-mark" style={{ background: p.tint }}>
                      {p.mark}
                    </span>
                    <span className="prov-label">{p.label}</span>
                    {off && <span className="prov-hint">Not set up</span>}
                  </button>
                );
              })}
            </div>
            {health === null && <div className="signin-error show">The Mboux server isn't reachable, so mail accounts can't be connected right now.</div>}
            <div className={`signin-error ${error ? 'show' : ''}`} role="alert">
              {error}
            </div>
          </>
        )}

        {step === 'password' && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void connect(false);
            }}
            noValidate
          >
            <p className="signin-sub">
              {provider.hosted
                ? `Sign in with your Mboux address, name@${mail?.domain ?? ''}.`
                : provider.id === 'other'
                  ? 'Enter your email address and password. Mboux finds the mail servers for you.'
                  : `Connect your ${provider.label} account.`}
            </p>
            <div className="field-stack">
              <input
                ref={emailRef}
                className="field"
                type="email"
                placeholder={provider.hosted ? `name@${mail?.domain ?? ''}` : 'Email address'}
                value={email}
                autoComplete="username"
                onChange={(e) => setEmail(e.target.value)}
                aria-label="Email address"
              />
              <input
                className="field"
                type="password"
                placeholder={provider.secret}
                value={password}
                autoComplete="current-password"
                onChange={(e) => setPassword(e.target.value)}
                aria-label={provider.secret}
              />
              <input className="field" placeholder="Your name (optional)" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" aria-label="Your name" />
            </div>
            {provider.help && (
              <p className="signin-help">
                {provider.help.text}{' '}
                <a href={provider.help.url} target="_blank" rel="noreferrer noopener">
                  Open
                </a>
              </p>
            )}
            <Suggestion suggest={suggest} email={email} token={token} />
            <div className={`signin-error ${error ? 'show' : ''}`} role="alert">
              {error}
            </div>
            <button className="signin-primary" disabled={busy}>
              {busy ? <span className="spinner light" /> : 'Connect'}
            </button>
            {provider.id === 'other' && !provider.hosted && (
              <button type="button" className="signin-quiet" onClick={() => void openManual()} disabled={busy}>
                Edit server settings manually
              </button>
            )}
            {provider.hosted && mail?.signup === 'open' && (
              <button
                type="button"
                className="signin-quiet"
                onClick={() => {
                  setError('');
                  setEmail(email.includes('@') ? '' : email);
                  setStep('create');
                }}
                disabled={busy}
              >
                Create a Mboux address
              </button>
            )}
          </form>
        )}

        {step === 'code' && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitCode();
            }}
            noValidate
          >
            <p className="signin-sub">Two-factor sign-in is on for this account. Enter the 6-digit code from your authenticator app, or one of your recovery codes.</p>
            <div className="field-stack">
              <input
                className="field"
                autoFocus
                placeholder="Code"
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/[^0-9a-zA-Z-]/g, '').slice(0, 12))}
                autoComplete="one-time-code"
                autoCapitalize="off"
                spellCheck={false}
                aria-label="Code"
              />
            </div>
            <div className={`signin-error ${error ? 'show' : ''}`} role="alert">
              {error}
            </div>
            <button className="signin-primary" disabled={busy}>
              {busy ? <span className="spinner light" /> : 'Verify'}
            </button>
          </form>
        )}

        {step === 'create' && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
            noValidate
          >
            <p className="signin-sub">Choose your address and a password. You can use them in any mail app too.</p>
            <div className="field-stack">
              <input className="field" placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" aria-label="Your name" />
              <input
                className="field"
                placeholder="Address"
                value={email}
                onChange={(e) => setEmail(e.target.value.replace(/\s/g, '').toLowerCase())}
                autoComplete="username"
                autoCapitalize="off"
                spellCheck={false}
                aria-label="Address"
              />
              <input className="field" type="password" placeholder="Password" value={password} autoComplete="new-password" onChange={(e) => setPassword(e.target.value)} aria-label="Password" />
              <input className="field" type="password" placeholder="Password again" value={again} autoComplete="new-password" onChange={(e) => setAgain(e.target.value)} aria-label="Password again" />
            </div>
            <p className="signin-help">
              Your address will be <strong>{(email.split('@')[0] || 'name')}@{mail?.domain}</strong>.
            </p>
            <div className={`signin-error ${error ? 'show' : ''}`} role="alert">
              {error}
            </div>
            <button className="signin-primary" disabled={busy}>
              {busy ? <span className="spinner light" /> : 'Create Address'}
            </button>
          </form>
        )}

        {step === 'manual' && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void connect(true);
            }}
            noValidate
          >
            <p className="signin-sub">Your provider's help pages list these. Usernames are normally your full email address.</p>
            {!email && (
              <div className="field-stack">
                <input className="field" type="email" placeholder="Email address" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Email address" />
                <input className="field" type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} aria-label="Password" />
              </div>
            )}
            <ServerFields title="Incoming mail (IMAP)" value={imap} onChange={setImap} email={email} kind="imap" />
            <ServerFields title="Outgoing mail (SMTP)" value={smtp} onChange={setSmtp} email={email} kind="smtp" />
            <div className={`signin-error ${error ? 'show' : ''}`} role="alert">
              {error}
            </div>
            <button className="signin-primary">Connect</button>
          </form>
        )}

        {step === 'checking' && (
          <div className="signin-progress" aria-live="polite">
            <p className="signin-sub">{email.trim()}</p>
            <ol>
              <li className={checking === 0 ? 'now' : 'done'}>
                <span className="dot">{checking === 0 ? <span className="spinner" /> : '✓'}</span> Checking incoming mail…
              </li>
              <li className={checking === 1 ? 'now' : 'todo'}>
                <span className="dot">{checking === 1 ? <span className="spinner" /> : ''}</span> Checking outgoing mail…
              </li>
            </ol>
          </div>
        )}

        {step === 'choose' && mode === 'signin' && (
          <div className="signin-links">
            {mail?.signup === 'open' && (
              <>
                <a
                  href="#create"
                  onClick={(e) => {
                    e.preventDefault();
                    setProvider(MBOUX);
                    setError('');
                    setStep('create');
                  }}
                >
                  Create a Mboux address
                </a>
                <br />
              </>
            )}
            <a
              href="#demo"
              onClick={(e) => {
                e.preventDefault();
                onDemo?.();
              }}
            >
              Look around with sample mail instead
            </a>
          </div>
        )}
      </div>
    </div>
  );
}

function Suggestion({ suggest, email, token }: { suggest: 'google' | 'microsoft' | null; email: string; token?: string }) {
  if (!suggest) return null;
  const label = suggest === 'google' ? 'Google' : 'Microsoft';
  return (
    <p className="signin-help">
      This address is run by {label}.{' '}
      <a href={oauthUrl(suggest, { hint: email.trim(), token })}>Sign in with {label} instead</a>
    </p>
  );
}

function ServerFields({
  title,
  value,
  onChange,
  email,
  kind,
}: {
  title: string;
  value: ServerSettings;
  onChange: (s: ServerSettings) => void;
  email: string;
  kind: 'imap' | 'smtp';
}) {
  const set = (patch: Partial<ServerSettings>) => onChange({ ...value, ...patch });
  const portFor = (s: Security) => (kind === 'imap' ? (s === 'tls' ? 993 : 143) : s === 'tls' ? 465 : 587);
  return (
    <fieldset className="srv">
      <legend>{title}</legend>
      <label>
        <span>Server</span>
        <input value={value.host} placeholder={kind === 'imap' ? 'imap.example.com' : 'smtp.example.com'} onChange={(e) => set({ host: e.target.value.trim() })} spellCheck={false} autoCapitalize="off" />
      </label>
      <div className="srv-row">
        <label>
          <span>Port</span>
          <input inputMode="numeric" value={value.port || ''} onChange={(e) => set({ port: Number(e.target.value.replace(/\D/g, '').slice(0, 5)) || 0 })} />
        </label>
        <label>
          <span>Security</span>
          <select
            value={value.security}
            onChange={(e) => {
              const s = e.target.value as Security;
              set({ security: s, port: portFor(s) });
            }}
          >
            <option value="tls">SSL/TLS</option>
            <option value="starttls">STARTTLS</option>
            <option value="none">None (not safe)</option>
          </select>
        </label>
      </div>
      <label>
        <span>Username</span>
        <input value={value.user} placeholder={email || 'you@example.com'} onChange={(e) => set({ user: e.target.value.trim() })} spellCheck={false} autoCapitalize="off" />
      </label>
    </fieldset>
  );
}

function MsMark() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden>
      <rect x="1" y="1" width="9.5" height="9.5" fill="#f25022" />
      <rect x="11.5" y="1" width="9.5" height="9.5" fill="#7fba00" />
      <rect x="1" y="11.5" width="9.5" height="9.5" fill="#00a4ef" />
      <rect x="11.5" y="11.5" width="9.5" height="9.5" fill="#ffb900" />
    </svg>
  );
}

function CloudMark() {
  return (
    <svg width="24" height="16" viewBox="0 0 24 16" aria-hidden>
      <path d="M19 15H6a5 5 0 0 1-.6-9.96A6.5 6.5 0 0 1 17.7 6 4.5 4.5 0 0 1 19 15z" fill="#fff" />
    </svg>
  );
}
