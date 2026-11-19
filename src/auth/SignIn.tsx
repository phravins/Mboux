import { useEffect, useRef, useState } from 'react';
import { IClose, MbouxLogo } from '../Icons';
import { nameFromEmail } from './session';

export default function SignIn({
  onCancel,
  onSubmit,
  closing,
}: {
  onCancel: () => void;
  /* Resolves with an error message, or null once signed in. */
  onSubmit: (d: { email: string; password: string; name: string; create: boolean }) => Promise<string | null>;
  closing?: boolean;
}) {
  const [step, setStep] = useState<'email' | 'password'>('email');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [keep, setKeep] = useState(true);
  const [mode, setMode] = useState<'signin' | 'create'>('signin');
  const [name, setName] = useState('');
  const [leaving, setLeaving] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const pwRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    emailRef.current?.focus();
  }, [mode]);
  useEffect(() => {
    if (step === 'password') window.setTimeout(() => pwRef.current?.focus(), 260);
  }, [step]);

  const close = () => {
    setLeaving(true);
    window.setTimeout(onCancel, 260);
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  });

  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (step === 'email') {
      if (!validEmail) {
        setError('Enter a valid email address.');
        return;
      }
      setBusy(true);
      window.setTimeout(() => {
        setBusy(false);
        setStep('password');
      }, 550);
      return;
    }
    if (password.length < 4) {
      setError('Your password must be at least 4 characters.');
      return;
    }
    setBusy(true);
    const addr = email.trim().toLowerCase();
    onSubmit({ email: addr, password, name: (mode === 'create' && name.trim()) || nameFromEmail(addr), create: mode === 'create' }).then(
      (err) => {
        if (err) {
          setBusy(false);
          setError(err);
        }
      },
    );
  };

  return (
    <div className={`signin-backdrop ${leaving ? 'leaving' : ''} ${closing ? 'success' : ''}`}>
      <div className="signin-card" role="dialog" aria-modal="true" aria-labelledby="signin-title">
        <button className="signin-close" aria-label="Close" onClick={close}>
          <IClose size={14} />
        </button>
        <div className="signin-icon">
          <MbouxLogo size={64} />
        </div>
        <h1 id="signin-title">{mode === 'signin' ? 'Sign in to Mboux Mail' : 'Create your Mboux Mail'}</h1>
        <p className="signin-sub">
          {mode === 'signin'
            ? 'Sign in with your Mboux account. New here? Any new email and password creates one.'
            : 'Choose an address and password for your new mailbox.'}
        </p>
        <form onSubmit={submit} noValidate>
          {mode === 'create' && (
            <div className="field-group single">
              <input
                className="field"
                placeholder="Your name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
              />
            </div>
          )}
          <div className={`field-group ${step === 'password' ? 'two' : 'single'}`}>
            <div className="field-wrap">
              <input
                ref={emailRef}
                className="field"
                type="email"
                placeholder="Email address"
                value={email}
                autoComplete="username"
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (step === 'password') setStep('email');
                }}
                aria-label="Email address"
              />
              {step === 'email' && (
                <button
                  type="submit"
                  className={`field-go ${validEmail ? 'ready' : ''} ${busy ? 'busy' : ''}`}
                  aria-label="Continue"
                  disabled={busy}
                >
                  {busy ? <span className="spinner" /> : <span className="go-arrow">→</span>}
                </button>
              )}
            </div>
            <div className="pw-slot" aria-hidden={step !== 'password'}>
              <div className="field-wrap">
                <input
                  ref={pwRef}
                  className="field"
                  type="password"
                  placeholder="Password"
                  value={password}
                  autoComplete={mode === 'create' ? 'new-password' : 'current-password'}
                  onChange={(e) => setPassword(e.target.value)}
                  tabIndex={step === 'password' ? 0 : -1}
                  aria-label="Password"
                />
                <button
                  type="submit"
                  className={`field-go ${password.length >= 4 ? 'ready' : ''} ${busy ? 'busy' : ''}`}
                  aria-label="Sign in"
                  disabled={busy}
                  tabIndex={step === 'password' ? 0 : -1}
                >
                  {busy ? <span className="spinner" /> : <span className="go-arrow">→</span>}
                </button>
              </div>
            </div>
          </div>
          <div className={`signin-error ${error ? 'show' : ''}`} role="alert">
            {error}
          </div>
          <label className="keep">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
            <span>Keep me signed in</span>
          </label>
        </form>
        <div className="signin-links">
          <a href="#" onClick={(e) => e.preventDefault()}>
            Forgotten your password?
          </a>
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              setMode((m) => (m === 'signin' ? 'create' : 'signin'));
              setStep('email');
              setError('');
            }}
          >
            {mode === 'signin' ? 'Create a new account' : 'I already have an account'}
          </a>
        </div>
      </div>
    </div>
  );
}
