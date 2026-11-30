import { useEffect, useRef, useState } from 'react';
import {
  IClose,
  IAt,
  ILayers,
  IPlane,
  ICleanup,
  IFilter,
  IForward,
  IFolder,
  IImport,
  IHand,
  IGlasses,
  ICompose,
  ISparkles,
  Ellipsis,
  ArrowUpRight,
} from '../Icons';
import type { AccountSummary, Folder, Message, Person, Profile, Settings } from './types';
import AccountsSection from './Accounts';
import { BlockedTab, ForwardingTab, RulesTab } from './SettingsExtras';
import { MAIL_DOMAIN } from './Profile';
import { parseMailFile } from './importMail';
import { uid } from './reducer';
import { useMenu } from './Menu';

export type Section =
  | 'account'
  | 'categories'
  | 'autoreply'
  | 'cleanup'
  | 'rules'
  | 'forwarding'
  | 'mailbox'
  | 'import'
  | 'privacy'
  | 'viewing'
  | 'composing'
  | 'intelligence';

const SECTIONS: [Section, string, React.ReactNode][] = [
  ['account', 'Account', <IAt size={18} />],
  ['categories', 'Categories', <ILayers size={18} />],
  ['autoreply', 'Auto-Reply', <IPlane size={18} />],
  ['cleanup', 'Cleanup', <ICleanup size={18} />],
  ['rules', 'Rules', <IFilter size={18} />],
  ['forwarding', 'Forwarding', <IForward size={18} />],
  ['mailbox', 'Mailbox Behaviour', <IFolder size={18} />],
  ['import', 'Import Mail', <IImport size={18} />],
  ['privacy', 'Privacy & Security', <IHand size={18} />],
  ['viewing', 'Viewing', <IGlasses size={18} />],
  ['composing', 'Composing', <ICompose size={18} />],
  ['intelligence', 'Intelligence Features', <ISparkles size={18} />],
];

export const MAX_ALIASES = 10;

interface Props {
  settings: Settings;
  account: { name: string; email: string };
  vips: string[];
  profile: Profile;
  folders: Folder[];
  fromOptions: Person[];
  initial?: Section;
  onChange: (patch: Partial<Settings>) => void;
  onProfile: (patch: Partial<Profile>) => void;
  onRemoveVip: (email: string) => void;
  /* Sample mail only: put the sample messages back. */
  onReset?: () => void;
  onSignOut: () => void;
  /* Signed in with real mailboxes. */
  token?: string;
  accounts?: AccountSummary[];
  /* One of them is a mailbox on this Mboux server, whose forwarding runs on the server. */
  hosted?: boolean;
  onAddAccount?: () => void;
  onOpenProfile: () => void;
  onOpenCleanup: () => void;
  onImport: (messages: Message[], folder: string, newFolderName?: string) => void;
  onToast: (t: string) => void;
  onClose: () => void;
}

export default function SettingsModal(p: Props) {
  const [sec, setSec] = useState<Section>(p.initial ?? 'account');
  const [closing, setClosing] = useState(false);
  const close = () => {
    setClosing(true);
    window.setTimeout(p.onClose, 200);
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.m-menu')) close();
    };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  });
  const s = p.settings;
  const title = SECTIONS.find((x) => x[0] === sec)![1];

  return (
    <div className={`modal-layer ${closing ? 'closing' : ''}`} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="icl-settings" role="dialog" aria-modal="true" aria-label="Mail Settings" onKeyDown={(e) => e.stopPropagation()}>
        <nav className="is-nav" aria-label="Settings sections">
          <button className="is-close" aria-label="Close settings" onClick={close}>
            <IClose size={18} />
          </button>
          <ul>
            {SECTIONS.filter(([id]) => !(p.token && !p.hosted && id === 'forwarding')).map(([id, name, icon]) => (
              <li key={id}>
                <button className={sec === id ? 'on' : ''} onClick={() => setSec(id)} aria-current={sec === id}>
                  <span className="is-icon">{icon}</span>
                  {name}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <section className="is-content" key={sec}>
          <h2>{title}</h2>
          <div className="is-body">
            {sec === 'account' &&
              (p.token ? (
                <AccountsSection
                  token={p.token}
                  me={p.account}
                  accounts={p.accounts ?? []}
                  settings={p.settings}
                  fromOptions={p.fromOptions}
                  onChange={p.onChange}
                  onAddAccount={() => p.onAddAccount?.()}
                  onSignedOut={p.onSignOut}
                  onToast={p.onToast}
                />
              ) : (
                <AccountSection {...p} />
              ))}

            {sec === 'categories' && (
              <>
                <Toggle label="Use categories in Inbox" on={s.categories} onChange={(v) => p.onChange({ categories: v })} />
                <p className="is-note">Sort your Inbox into categories so the messages that matter come first.</p>
                <ul className="is-cats">
                  {[
                    ['Primary', 'Personal messages and anything that doesn’t fit elsewhere.', '#3d8ef7'],
                    ['Transactions', 'Receipts, orders, statements and bookings.', '#34c759'],
                    ['Updates', 'News, alerts and notifications from services.', '#af52de'],
                    ['Promotions', 'Offers, deals and marketing mail.', '#ff9f0a'],
                  ].map(([n, d, c]) => (
                    <li key={n}>
                      <i style={{ background: c }} />
                      <div>
                        <strong>{n}</strong>
                        <span>{d}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}

            {sec === 'autoreply' && (
              <>
                <Toggle label="Automatically reply to messages when they are received" on={s.autoReply} onChange={(v) => p.onChange({ autoReply: v })} />
                <div className={`is-block ${s.autoReply ? '' : 'off'}`}>
                  <label className="is-label" htmlFor="ar-text">
                    Reply message
                  </label>
                  <textarea id="ar-text" rows={5} disabled={!s.autoReply} value={s.autoReplyText} onChange={(e) => p.onChange({ autoReplyText: e.target.value })} />
                </div>
              </>
            )}

            {sec === 'cleanup' && (
              <>
                <p className="is-note">Unsubscribe from mailing lists and remove unwanted or older messages to cut the noise in your inbox.</p>
                <button className="is-btn primary" onClick={p.onOpenCleanup}>
                  Open Mail Cleanup
                </button>
                <Toggle label="Show Mail Cleanup in the sidebar" on={s.showCleanup} onChange={(v) => p.onChange({ showCleanup: v })} />
              </>
            )}

            {sec === 'rules' && <RulesTab profile={p.profile} folders={p.folders} onProfile={p.onProfile} />}
            {sec === 'forwarding' && <ForwardingTab profile={p.profile} onProfile={p.onProfile} />}

            {sec === 'mailbox' && (
              <>
                <Row label="Move deleted messages to">
                  <select value={s.deleteTo} onChange={(e) => p.onChange({ deleteTo: e.target.value as Settings['deleteTo'] })}>
                    <option value="trash">Bin</option>
                    <option value="archive">Archive</option>
                  </select>
                </Row>
{!p.token && (
                  <>
                <Row label="Permanently delete messages in Bin">
                  <select value={s.binDays} onChange={(e) => p.onChange({ binDays: Number(e.target.value) as Settings['binDays'] })}>
                    <option value={0}>Never</option>
                    <option value={7}>After one week</option>
                    <option value={30}>After 30 days</option>
                  </select>
                </Row>
                <Row label="Permanently delete messages in Junk">
                  <select value={s.junkDays} onChange={(e) => p.onChange({ junkDays: Number(e.target.value) as Settings['junkDays'] })}>
                    <option value={0}>Never</option>
                    <option value={7}>After one week</option>
                    <option value={30}>After 30 days</option>
                  </select>
                </Row>
                  </>
                )}
                <div className="is-block">
                  <div className="is-label">VIPs</div>
                  {p.vips.length === 0 ? (
                    <p className="is-note">No VIPs yet. Use “Add Sender to VIP” on any message.</p>
                  ) : (
                    <ul className="is-list">
                      {p.vips.map((v) => (
                        <li key={v}>
                          <span>{v}</span>
                          <button className="is-link" onClick={() => p.onRemoveVip(v)}>
                            Remove
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </>
            )}

            {sec === 'import' && <ImportSection folders={p.folders} onImport={p.onImport} />}

            {sec === 'privacy' && (
              <>
                <Toggle
                  label="Protect Mail Activity"
                  hint="Hides your network address and loads pictures in messages privately, so senders can’t see when you open their mail."
                  on={s.protectActivity}
                  onChange={(v) => p.onChange({ protectActivity: v })}
                />
                <Toggle
                  label="Load sender logos from the web"
                  hint="Shows company logos next to their messages. Turn off to load nothing from outside Mboux."
                  on={s.loadRemote}
                  onChange={(v) => p.onChange({ loadRemote: v })}
                />
                <div className="is-block">
                  <div className="is-label">Blocked Senders</div>
                  <BlockedTab profile={p.profile} onProfile={p.onProfile} />
                </div>
              </>
            )}

            {sec === 'viewing' && (
              <>
                <Row label="Appearance">
                  <div className="segmented">
                    {(['light', 'dark', 'auto'] as const).map((t) => (
                      <button key={t} className={s.theme === t ? 'on' : ''} onClick={() => p.onChange({ theme: t })}>
                        {t === 'auto' ? 'Automatic' : t[0].toUpperCase() + t.slice(1)}
                      </button>
                    ))}
                  </div>
                </Row>
                <Row label="Layout">
                  <div className="segmented">
                    {(['columns', 'list'] as const).map((l) => (
                      <button key={l} className={s.layout === l ? 'on' : ''} onClick={() => p.onChange({ layout: l })}>
                        {l === 'columns' ? 'Column View' : 'List View'}
                      </button>
                    ))}
                  </div>
                </Row>
                <Row label="Message preview">
                  <select value={s.preview} onChange={(e) => p.onChange({ preview: Number(e.target.value) as 0 | 1 | 2 })}>
                    <option value={0}>None</option>
                    <option value={1}>1 line</option>
                    <option value={2}>2 lines</option>
                  </select>
                </Row>
                <Toggle label="Show sender logos and photos" on={s.showAvatars} onChange={(v) => p.onChange({ showAvatars: v })} />
                <Toggle label="Show Cc in message header" on={s.showCc} onChange={(v) => p.onChange({ showCc: v })} />
                <Toggle label="Mark messages as read when opened" on={s.markReadDelay === 'immediate'} onChange={(v) => p.onChange({ markReadDelay: v ? 'immediate' : 'never' })} />
              </>
            )}

            {sec === 'composing' && (
              <>
                <Row label="Send new messages from">
                  <select value={s.defaultFrom || p.account.email} onChange={(e) => p.onChange({ defaultFrom: e.target.value })}>
                    {p.fromOptions.map((o) => (
                      <option key={o.email} value={o.email}>
                        {o.email}
                      </option>
                    ))}
                  </select>
                </Row>
                <Row label="Undo send delay">
                  <select value={s.undoSeconds} onChange={(e) => p.onChange({ undoSeconds: Number(e.target.value) })}>
                    <option value={0}>Off</option>
                    <option value={10}>10 seconds</option>
                    <option value={20}>20 seconds</option>
                    <option value={30}>30 seconds</option>
                  </select>
                </Row>
                <Toggle label="Include the original message when replying" on={s.replyQuote} onChange={(v) => p.onChange({ replyQuote: v })} />
                <div className="is-block">
                  <label className="is-label" htmlFor="sig">
                    Signature
                  </label>
                  <textarea id="sig" rows={4} placeholder="Added to the end of new messages" value={s.signature} onChange={(e) => p.onChange({ signature: e.target.value })} />
                </div>
              </>
            )}

            {sec === 'intelligence' && (
              <>
                <Toggle
                  label="Summarise messages"
                  hint="Shows a short summary at the top of longer messages."
                  on={s.summaries}
                  onChange={(v) => p.onChange({ summaries: v })}
                />
                <Toggle
                  label="Smart Reply suggestions"
                  hint="Offers quick replies under a message. Choosing one opens a reply you can edit before sending."
                  on={s.smartReplies}
                  onChange={(v) => p.onChange({ smartReplies: v })}
                />
                <p className="is-note">These features run in your browser. Your messages aren’t sent anywhere to produce them.</p>
              </>
            )}
          </div>
          {sec === 'account' && (
            <footer className="is-foot">
              To use or manage Custom Email Domain and Hide My Address, go to{' '}
              <button className="is-link" onClick={p.onOpenProfile}>
                Mboux+ Features
              </button>
              .
            </footer>
          )}
        </section>
      </div>
    </div>
  );
}

function AccountSection(p: Props) {
  const openMenu = useMenu();
  const [adding, setAdding] = useState(false);
  const [local, setLocal] = useState('');
  const [err, setErr] = useState('');
  const aliases = p.profile.aliases;
  const remaining = Math.max(0, MAX_ALIASES - aliases.length);

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const l = local.trim().toLowerCase();
    if (!/^[a-z][a-z0-9._-]{2,29}$/.test(l)) return setErr('Use 3–30 letters, numbers, dots, dashes or underscores, starting with a letter.');
    const full = `${l}@${MAIL_DOMAIN}`;
    if (full === p.account.email || aliases.some((a) => a.address === full)) return setErr('That address is already yours.');
    p.onProfile({ aliases: [...aliases, { id: uid(), address: full, label: 'Alias', color: '#007aff', enabled: true }] });
    p.onToast(`${full} added`);
    setLocal('');
    setErr('');
    setAdding(false);
  };

  return (
    <>
      <div className="is-label">Primary Address</div>
      <div className="is-field">
        <span>{p.account.email}</span>
        <button
          className="is-more"
          aria-label="Address options"
          onClick={(e) =>
            openMenu(
              e.currentTarget,
              [
                {
                  label: 'Copy Address',
                  onSelect: () => {
                    void navigator.clipboard?.writeText(p.account.email).catch(() => undefined);
                    p.onToast('Address copied');
                  },
                },
                { label: 'Account Settings…', onSelect: p.onOpenProfile },
                { separator: true },
                ...(p.onReset
                  ? [{ label: 'Reset Sample Mail…', onSelect: () => window.confirm('Reset this mailbox to the sample messages?') && p.onReset?.() }]
                  : []),
                { label: 'Sign Out', danger: true, onSelect: p.onSignOut },
              ],
              'right',
            )
          }
        >
          <Ellipsis size={16} />
        </button>
      </div>

      <div className="is-label spaced">Aliases</div>
      {aliases.length > 0 && (
        <ul className="is-aliases">
          {aliases.map((a) => (
            <li key={a.id} className={a.enabled ? '' : 'off'}>
              <span className="is-alias-addr">{a.address}</span>
              <input
                type="checkbox"
                className="switch small"
                aria-label={`${a.address} on or off`}
                checked={a.enabled}
                onChange={(e) => p.onProfile({ aliases: aliases.map((x) => (x.id === a.id ? { ...x, enabled: e.target.checked } : x)) })}
              />
              <button
                className="is-link danger"
                onClick={() => {
                  if (!window.confirm(`Delete ${a.address}? Mail sent to it will no longer arrive.`)) return;
                  p.onProfile({ aliases: aliases.filter((x) => x.id !== a.id) });
                }}
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <form className="is-alias-form" onSubmit={add}>
          <div className="is-field input">
            <input autoFocus value={local} placeholder="name" onChange={(e) => setLocal(e.target.value.replace(/\s/g, ''))} aria-label="New alias" />
            <span className="is-domain">@{MAIL_DOMAIN}</span>
          </div>
          {err && <div className="is-err">{err}</div>}
          <div className="is-actions">
            <button type="button" className="is-btn" onClick={() => setAdding(false)}>
              Cancel
            </button>
            <button className="is-btn primary">Add</button>
          </div>
        </form>
      ) : (
        <button className="is-field add" disabled={remaining === 0} onClick={() => setAdding(true)}>
          Add Alias
        </button>
      )}
      <p className="is-note">
        {remaining} alias{remaining === 1 ? '' : 'es'} remaining.
        <br />
        An email alias is an alternative email address. By default, messages sent to an alias will appear in your primary inbox. Aliases can’t be changed or
        transferred.{' '}
        <a href="#" className="is-link" onClick={(e) => e.preventDefault()}>
          Learn more <ArrowUpRight size={10} />
        </a>
      </p>
    </>
  );
}

function ImportSection({ folders, onImport }: { folders: Folder[]; onImport: Props['onImport'] }) {
  const [dest, setDest] = useState('inbox');
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <p className="is-note">Bring in mail saved from another app: .eml files (one message each) or an .mbox archive.</p>
      <Row label="Put imported mail in">
        <select value={dest} onChange={(e) => setDest(e.target.value)}>
          <option value="inbox">Inbox</option>
          <option value="archive">Archive</option>
          {folders.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
          <option value="new">New folder “Imported”</option>
        </select>
      </Row>
      <input
        ref={input}
        type="file"
        hidden
        multiple
        accept=".eml,.mbox,.txt,message/rfc822,application/mbox"
        onChange={async (e) => {
          const files = Array.from(e.target.files || []);
          e.target.value = '';
          if (!files.length) return;
          setBusy(true);
          let all: Message[] = [];
          for (const f of files) all = all.concat(parseMailFile(await f.text()));
          setBusy(false);
          if (!all.length) {
            setResult('No messages were found in that file.');
            return;
          }
          onImport(all, dest, dest === 'new' ? 'Imported' : undefined);
          setResult(`Imported ${all.length} message${all.length > 1 ? 's' : ''}.`);
        }}
      />
      <button className="is-btn primary" disabled={busy} onClick={() => input.current?.click()}>
        {busy ? 'Reading…' : 'Choose Files…'}
      </button>
      {result && <p className="is-note ok">{result}</p>}
    </>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="is-row">
      <span className="is-row-label">{label}</span>
      {children}
    </div>
  );
}

function Toggle({ label, hint, on, onChange }: { label: string; hint?: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="is-row toggle">
      <span>
        <span className="is-row-label">{label}</span>
        {hint && <span className="is-hint">{hint}</span>}
      </span>
      <input type="checkbox" className="switch" checked={on} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}
