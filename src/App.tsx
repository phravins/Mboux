import { useEffect, useState } from 'react';
import Landing from './landing/Landing';
import SignIn, { type SignedIn } from './auth/SignIn';
import MailApp from './mail/MailApp';
import { loadSession, saveSession, clearSession, Session } from './auth/session';
import { redeemSignInCode, serverHealth, signOutRemote, type ApiError } from './api';

/* What Google or Microsoft sent the browser back with (see /api/oauth/…/callback). */
function readReturn(): { code?: string; error?: string; added?: boolean } {
  const h = window.location.hash;
  const clear = () => history.replaceState(null, '', window.location.pathname + window.location.search);
  if (h.startsWith('#signin=')) {
    clear();
    return { code: decodeURIComponent(h.slice(8)) };
  }
  if (h.startsWith('#signin-error=')) {
    clear();
    return { error: decodeURIComponent(h.slice(14)) };
  }
  if (h === '#account-added') {
    clear();
    return { added: true };
  }
  return {};
}

export default function App() {
  const [ret] = useState(readReturn);
  const [session, setSession] = useState<Session | null>(() => {
    if (ret.code) return null; // swapped for a session below
    const saved = loadSession();
    if (saved) return saved;
    // "#demo" opens the mail app straight away with sample mail kept in this browser (not remembered).
    if (window.location.hash === '#demo') return { name: 'Alex Parker', email: 'alex.parker@example.com' };
    return null;
  });
  const [signingIn, setSigningIn] = useState(!!ret.error);
  const [signInError, setSignInError] = useState(ret.error);
  const [leaving, setLeaving] = useState(false);
  // Back from Google or Microsoft to an account with two-factor sign-in: the sign-in code waits for its second factor.
  const [pendingCode, setPendingCode] = useState<string | undefined>();

  useEffect(() => {
    document.title = session ? 'Mboux Mail - Inbox' : 'Mboux Mail';
  }, [session]);

  useEffect(() => {
    void serverHealth(); // find the server early so signing in feels instant
  }, []);

  const finish = (s: Session) => {
    saveSession(s);
    setLeaving(true);
    window.setTimeout(() => {
      setSigningIn(false);
      setLeaving(false);
      setSession(s);
    }, 380);
  };
  const signedIn = (r: SignedIn) => finish({ email: r.me.email, name: r.me.name, token: r.token });

  // Back from Google or Microsoft with a one-time code.
  useEffect(() => {
    if (!ret.code) return;
    redeemSignInCode(ret.code)
      .then((r) => {
        const s = { email: r.me.email, name: r.me.name, token: r.token };
        saveSession(s);
        setSession(s);
      })
      .catch((e) => {
        if ((e as ApiError).needCode) setPendingCode(ret.code);
        else setSignInError((e as Error).message);
        setSigningIn(true);
      });
  }, [ret.code]);

  const onSignOut = () => {
    if (session?.token) void signOutRemote(session.token);
    clearSession();
    if (window.location.hash === '#demo') history.replaceState(null, '', window.location.pathname);
    setSession(null);
    window.scrollTo(0, 0);
  };

  const onRename = (name: string) => {
    if (!session || name === session.name) return;
    const s = { ...session, name };
    if (loadSession()) saveSession(s);
    setSession(s);
  };

  if (session) return <MailApp session={session} onSignOut={onSignOut} onRename={onRename} notice={ret.added ? 'Mail account added' : undefined} />;

  return (
    <>
      <Landing onSignIn={() => setSigningIn(true)} dimmed={signingIn} />
      {signingIn && (
        <SignIn
          closing={leaving}
          initialError={signInError}
          signinCode={pendingCode}
          onCancel={() => {
            setSigningIn(false);
            setSignInError(undefined);
            setPendingCode(undefined);
          }}
          onSignedIn={signedIn}
          onDemo={() => {
            history.replaceState(null, '', '#demo');
            setSigningIn(false);
            setSession({ name: 'Alex Parker', email: 'alex.parker@example.com' });
          }}
        />
      )}
    </>
  );
}
