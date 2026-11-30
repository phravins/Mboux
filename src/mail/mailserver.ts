import { useEffect, useRef, useState } from 'react';
import { loadMailServer, type MailServerInfo } from '../api';

/* What the Mboux server holds for the person's own hosted mailboxes: addresses, storage, custom domain.
   null when signed out, or when the server hosts no mail of its own. Fetched again when `deps` change,
   a moment later, because the server applies profile changes shortly after they are saved. */
export function useMailServer(token: string | undefined, deps: unknown[]): MailServerInfo | null {
  const [info, setInfo] = useState<MailServerInfo | null>(null);
  const loaded = useRef(false);
  useEffect(() => {
    if (!token) {
      setInfo(null);
      return;
    }
    let live = true;
    const t = window.setTimeout(
      () =>
        void loadMailServer(token)
          .then((i) => live && setInfo(i))
          .catch(() => undefined),
      loaded.current ? 1500 : 0,
    );
    loaded.current = true;
    return () => {
      live = false;
      window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, ...deps]);
  return info;
}
