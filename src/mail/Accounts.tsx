import { useEffect, useState } from 'react';
import { Ellipsis } from '../Icons';
import {
  listAccounts,
  oauthUrl,
  reconnectAccount,
  removeAccount,
  updateAccount,
  type AccountDetails,
  type Security,
  type ServerSettings,
} from '../api';
import type { AccountStatus, AccountSummary, Person, Provider, Settings } from './types';
import { useMenu } from './Menu';

export const PROVIDER_NAME: Record<Provider, string> = {
  google: 'Google',
  microsoft: 'Microsoft',
  icloud: 'iCloud',
  yahoo: 'Yahoo',
  other: 'IMAP',
};

export const STATUS_TEXT: Record<AccountStatus, string> = {
  connecting: 'Connecting…',
  syncing: 'Updating…',
  online: 'Connected',
  error: 'Can’t connect',
  reauth: 'Sign in again',
};

interface Props {
  token: string;
  me: Person;
  accounts: AccountSummary[];
  settings: Settings;
  fromOptions: Person[];
  onChange: (patch: Partial<Settings>) => void;
  onAddAccount: () => void;
  onSignedOut: () => void;
  onToast: (t: string) => void;
}

type Editing = { id: string; what: 'name' | 'password' | 'servers' } | null;

/* Settings → Account when signed in with real mailboxes: the connected accounts and what to send from. */
export default function AccountsSection(p: Props) {
  const openMenu = useMenu();
  const [details, setDetails] = useState<Record<string, AccountDetails>>({});
  const [editing, setEditing] = useState<Editing>(null);
  const [busy, setBusy] = useState('');

  useEffect(() => {
    let live = true;
    listAccounts(p.token)
      .then((r) => live && setDetails(Object.fromEntries(r.accounts.map((a) => [a.id, a]))))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [p.token, p.accounts.length]);

  const signInAgain = async (a: AccountSummary) => {
    const auth = details[a.id]?.auth ?? (a.provider === 'google' || a.provider === 'microsoft' ? 'oauth' : 'password');
    if (auth === 'oauth') {
      window.location.href = oauthUrl(a.provider as 'google' | 'microsoft', { hint: a.email, token: p.token });
      return;
    }
    if (a.status === 'reauth') return setEditing({ id: a.id, what: 'password' });
    setBusy(a.id);
    try {
      await reconnectAccount(p.token, a.id);
      p.onToast(`Reconnecting ${a.email}…`);
    } catch (e) {
      p.onToast((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const remove = async (a: AccountSummary) => {
    const last = p.accounts.length === 1;
    const msg = last
      ? `Remove ${a.email}? It's your only account, so you'll be signed out. Your mail stays on the mail server.`
      : `Remove ${a.email} from Mboux? Your mail stays on the mail server.`;
    if (!window.confirm(msg)) return;
    setBusy(a.id);
    try {
      const r = await removeAccount(p.token, a.id);
      if (r.signedOut) return p.onSignedOut();
      p.onToast(`${a.email} removed`);
    } catch (e) {
      p.onToast((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  return (
    <>
      <div className="is-label">Mail Accounts</div>
      <ul className="is-aliases is-accts">
        {p.accounts.map((a) => {
          const d = details[a.id];
          const isPassword = (d?.auth ?? 'password') === 'password' && a.provider !== 'google' && a.provider !== 'microsoft';
          return (
            <li key={a.id} className="is-acct">
              <div className="is-acct-main">
                <span className="is-acct-dot" style={{ background: a.color }} aria-hidden />
                <div className="is-acct-text">
                  <div className="is-acct-name">
                    {a.name || a.email}
                    <span className="is-acct-prov">{PROVIDER_NAME[a.provider]}</span>
                  </div>
                  <div className="is-acct-mail">{a.email}</div>
                  <div className={`is-acct-status s-${a.status}`}>
                    {STATUS_TEXT[a.status]}
                    {a.error && (a.status === 'error' || a.status === 'reauth') ? ` — ${a.error}` : ''}
                  </div>
                </div>
                {(a.status === 'error' || a.status === 'reauth') && (
                  <button className="is-btn primary small" disabled={busy === a.id} onClick={() => void signInAgain(a)}>
                    {a.status === 'reauth' ? 'Sign In' : 'Retry'}
                  </button>
                )}
                <button
                  className="is-more"
                  aria-label={`${a.email} options`}
                  disabled={busy === a.id}
                  onClick={(e) =>
                    openMenu(
                      e.currentTarget,
                      [
                        { label: 'Change Display Name…', onSelect: () => setEditing({ id: a.id, what: 'name' }) },
                        ...(isPassword
                          ? [
                              { label: 'Update Password…', onSelect: () => setEditing({ id: a.id, what: 'password' }) },
                              { label: 'Server Settings…', disabled: !d, onSelect: () => setEditing({ id: a.id, what: 'servers' }) },
                            ]
                          : [{ label: `Sign In to ${PROVIDER_NAME[a.provider]} Again`, onSelect: () => void signInAgain(a) }]),
                        { label: 'Reconnect Now', onSelect: () => void signInAgain({ ...a, status: 'error' }) },
                        { separator: true },
                        { label: 'Remove Account…', danger: true, onSelect: () => void remove(a) },
                      ],
                      'right',
                    )
                  }
                >
                  <Ellipsis size={16} />
                </button>
              </div>
              {editing?.id === a.id && (
                <AccountEditor
                  token={p.token}
                  account={a}
                  details={d}
                  what={editing.what}
                  onDone={(text, fresh) => {
                    setEditing(null);
                    if (fresh) setDetails((x) => ({ ...x, [a.id]: { ...x[a.id], ...fresh } as AccountDetails }));
                    if (text) p.onToast(text);
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
      <button className="is-field add" onClick={p.onAddAccount}>
        Add Account…
      </button>
      <p className="is-note">
        Mboux reads and sends mail through these accounts. Removing one takes it out of Mboux only; your messages stay on the mail server.
      </p>

      {p.fromOptions.length > 1 && (
        <div className="is-row">
          <span className="is-row-label">Send new messages from</span>
          <select value={p.settings.defaultFrom || p.me.email} onChange={(e) => p.onChange({ defaultFrom: e.target.value })}>
            {p.fromOptions.map((o) => (
              <option key={o.email} value={o.email}>
                {o.email}
              </option>
            ))}
          </select>
        </div>
      )}
    </>
  );
}

function AccountEditor({
  token,
  account,
  details,
  what,
  onDone,
}: {
  token: string;
  account: AccountSummary;
  details?: AccountDetails;
  what: 'name' | 'password' | 'servers';
  onDone: (toast?: string, fresh?: Partial<AccountDetails>) => void;
}) {
  const [name, setName] = useState(account.name);
  const [password, setPassword] = useState('');
  const [imap, setImap] = useState<ServerSettings | undefined>(details?.imap);
  const [smtp, setSmtp] = useState<ServerSettings | undefined>(details?.smtp);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    if (what === 'password' && !password) return setErr('Enter the password.');
    setBusy(true);
    try {
      const patch =
        what === 'name' ? { name: name.trim() } : what === 'password' ? { password } : { imap, smtp, ...(password ? { password } : {}) };
      const r = await updateAccount(token, account.id, patch);
      onDone(what === 'name' ? 'Name changed' : 'Account updated', { ...r.account, ...(what === 'servers' ? { imap, smtp } : {}) });
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="is-alias-form is-acct-edit" onSubmit={save}>
      {what === 'name' && (
        <div className="is-field input">
          <input autoFocus value={name} placeholder="Your name" onChange={(e) => setName(e.target.value)} aria-label="Display name" />
        </div>
      )}
      {(what === 'password' || what === 'servers') && (
        <>
          <div className="is-field input">
            <input
              autoFocus={what === 'password'}
              type="password"
              autoComplete="new-password"
              value={password}
              placeholder={what === 'servers' ? 'Password (leave empty to keep it)' : account.provider === 'icloud' || account.provider === 'yahoo' ? 'App password' : 'Password'}
              onChange={(e) => setPassword(e.target.value)}
              aria-label="Password"
            />
          </div>
          {what === 'password' && (
            <p className="is-note">Mboux checks the new password with your mail server before saving it.</p>
          )}
        </>
      )}
      {what === 'servers' && imap && smtp && (
        <>
          <ServerRow label="Incoming (IMAP)" value={imap} onChange={setImap} />
          <ServerRow label="Outgoing (SMTP)" value={smtp} onChange={setSmtp} />
        </>
      )}
      {err && <div className="is-err">{err}</div>}
      <div className="is-actions">
        <button type="button" className="is-btn" onClick={() => onDone()}>
          Cancel
        </button>
        <button className="is-btn primary" disabled={busy}>
          {busy ? 'Checking…' : 'Save'}
        </button>
      </div>
    </form>
  );
}

const PORTS: Record<'imap' | 'smtp', Record<Security, number>> = {
  imap: { tls: 993, starttls: 143, none: 143 },
  smtp: { tls: 465, starttls: 587, none: 25 },
};

function ServerRow({ label, value, onChange }: { label: string; value: ServerSettings; onChange: (v: ServerSettings) => void }) {
  const kind = label.includes('IMAP') ? 'imap' : 'smtp';
  return (
    <fieldset className="is-srv">
      <legend>{label}</legend>
      <div className="is-srv-row">
        <div className="is-field input grow">
          <input value={value.host} placeholder="Server" aria-label={`${label} server`} onChange={(e) => onChange({ ...value, host: e.target.value.trim() })} />
        </div>
        <div className="is-field input port">
          <input
            inputMode="numeric"
            value={value.port}
            aria-label={`${label} port`}
            onChange={(e) => onChange({ ...value, port: Number(e.target.value.replace(/\D/g, '')) || 0 })}
          />
        </div>
      </div>
      <div className="is-srv-row">
        <select
          value={value.security}
          aria-label={`${label} security`}
          onChange={(e) => {
            const security = e.target.value as Security;
            onChange({ ...value, security, port: PORTS[kind][security] });
          }}
        >
          <option value="tls">SSL/TLS</option>
          <option value="starttls">STARTTLS</option>
          <option value="none">None</option>
        </select>
        <div className="is-field input grow">
          <input value={value.user} placeholder="User name" aria-label={`${label} user name`} onChange={(e) => onChange({ ...value, user: e.target.value.trim() })} />
        </div>
      </div>
    </fieldset>
  );
}
