import { useEffect, useState } from 'react';
import Landing from './landing/Landing';
import SignIn from './auth/SignIn';
import MailApp from './mail/MailApp';
import { loadSession, saveSession, clearSession, Session } from './auth/session';
import { serverAvailable, signInRemote, signOutRemote } from './api';

export default function App() {
  const [session, setSession] = useState<Session | null>(() => {
    const saved = loadSession();
    if (saved) return saved;
    // "#demo" opens the mail app straight away with a sample account (not remembered).
    if (window.location.hash === '#demo') return { name: 'Alex Parker', email: 'alex.parker@example.com' };
    return null;
  });
  const [signingIn, setSigningIn] = useState(false);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    document.title = session ? 'Mboux Mail - Inbox' : 'Mboux Mail';
  }, [session]);

  useEffect(() => {
    void serverAvailable(); // find the server early so signing in feels instant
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

  const onSubmit = async (d: { email: string; password: string; name: string; create: boolean }) => {
    if (await serverAvailable()) {
      try {
        const r = await signInRemote(d.email, d.password, d.name, d.create);
        finish({ email: r.email, name: r.name, token: r.token });
        return null;
      } catch (e) {
        return (e as Error).message;
      }
    }
    // No server running (for example a plain static host): keep mail in this browser.
    await new Promise((r) => window.setTimeout(r, 700));
    finish({ email: d.email, name: d.name });
    return null;
  };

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

  if (session) return <MailApp session={session} onSignOut={onSignOut} onRename={onRename} />;

  return (
    <>
      <Landing onSignIn={() => setSigningIn(true)} dimmed={signingIn} />
      {signingIn && <SignIn closing={leaving} onCancel={() => setSigningIn(false)} onSubmit={onSubmit} />}
    </>
  );
}
