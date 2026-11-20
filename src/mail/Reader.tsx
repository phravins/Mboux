import { useEffect, useState } from 'react';
import {
  IArchive,
  IFlag,
  IFolderMove,
  IForward,
  IPaperclip,
  IReply,
  IReplyAll,
  IStar,
  ITrash,
  IJunk,
  IPrinter,
  IInbox,
  IFolder,
  ICompose,
  IChevLeft,
  IChevUp,
  IChevDown,
  IDoubleRight,
  IJunkBox,
  IMarkUnread,
  IEnvelope,
  ISparkles,
  IClock,
  IHeaders,
  IDownload,
  IMore,
} from '../Icons';
import HtmlMail, { designedMail } from './HtmlMail';
import type { Contact, FlagColor, MailState, Message, Person } from './types';
import { displayName, fileSize, fullDate, headerDate, initials } from './util';
import { useMenu, MenuItem } from './Menu';
import SenderAvatar, { brandColour, isVerifiedSender } from './SenderAvatar';
import ContactCard from './ContactCard';
import { attachmentUrl, loadContent, sourceUrl } from '../api';
import SearchBox, { type SearchState } from './Search';

export const FLAG_COLORS: { id: FlagColor; name: string; hex: string }[] = [
  { id: 'red', name: 'Red', hex: '#ff3b30' },
  { id: 'orange', name: 'Orange', hex: '#ff9500' },
  { id: 'yellow', name: 'Yellow', hex: '#ffcc00' },
  { id: 'green', name: 'Green', hex: '#34c759' },
  { id: 'blue', name: 'Blue', hex: '#007aff' },
  { id: 'purple', name: 'Purple', hex: '#af52de' },
  { id: 'gray', name: 'Grey', hex: '#8e8e93' },
];

/* A short summary of a longer message: its opening point plus any question or request. */
function summarise(body: string): string {
  const text = body.replace(/^(hi|hello|hey|dear)[^\n]*\n+/i, '').replace(/\s+/g, ' ').trim();
  if (text.length < 220) return '';
  const sentences = text.match(/[^.!?]+[.!?]+/g) ?? [text];
  const first = sentences[0].trim();
  const ask = sentences.slice(1).find((s) => /\?|please|could you|can you|by (monday|tuesday|wednesday|thursday|friday)|deadline|before/i.test(s));
  return ask && ask.trim() !== first ? `${first} ${ask.trim()}` : first;
}

/* Quick replies that fit the message. */
function smartReplies(m: Message): string[] {
  const t = `${m.subject} ${m.body}`.toLowerCase();
  if (/(free|available|coffee|lunch|meet|catch up|call)\b.*\?/.test(t)) return ['Yes, that works for me!', 'Sorry, I can’t make it.', 'Could we do another day?'];
  if (/(review|check|look at|feedback|draft)/.test(t)) return ['I’ll take a look today.', 'Looks good to me.', 'I have a few comments – will send them shortly.'];
  if (/(photos|thanks|thank you)/.test(t)) return ['Thank you!', 'These are great!', 'Thanks for sharing.'];
  if (/\?/.test(m.body)) return ['Yes.', 'No, thanks.', 'Let me get back to you.'];
  return ['Thanks!', 'Got it, thank you.', 'Sounds good.'];
}

/* Kept for other screens that show a plain initials avatar. */
export function Avatar({ person, size = 40 }: { person: Person; size?: number }) {
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.4, background: 'linear-gradient(#a7a9b4, #7d7f8b)' }} aria-hidden>
      {initials(person)}
    </span>
  );
}

interface Props {
  state: MailState;
  message: Message | null;
  selectedCount: number;
  selectedIds: string[];
  isPhone: boolean;
  mode: 'columns' | 'list';
  showBack: boolean;
  backLabel: string;
  me: Person;
  myName: string;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  onCompose: () => void;
  onBack: () => void;
  onArchive: (ids: string[]) => void;
  onDelete: (ids: string[]) => void;
  onJunk: (ids: string[]) => void;
  onMove: (ids: string[], folder: string) => void;
  onFlag: (ids: string[], flag: FlagColor | null) => void;
  onRead: (ids: string[], read: boolean) => void;
  onReply: (m: Message, kind: 'reply' | 'all' | 'forward') => void;
  onSmartReply: (m: Message, text: string) => void;
  onRemind: (m: Message, at: number | null) => void;
  onEditDraft: (m: Message) => void;
  onToggleVip: (email: string) => void;
  onToast: (text: string) => void;
  onBlock: (email: string) => void;
  onSaveContact: (c: Contact, vip: boolean) => void;
  onRemoveContact: (email: string) => void;
  /* Signed in with real mailboxes: message bodies are downloaded when opened. */
  token?: string;
  onContent?: (id: string, patch: Partial<Message>) => void;
  search?: { value: SearchState; onChange: (s: SearchState) => void; boxName: string; recent: string[]; onRecent: (r: string[]) => void };
}

export default function Reader(p: Props) {
  const openMenu = useMenu();
  const [card, setCard] = useState<{ person: Person; rect: DOMRect } | null>(null);
  const [details, setDetails] = useState(false);
  const [allHeaders, setAllHeaders] = useState<string | null>(null);
  const m = p.message;
  if (allHeaders && allHeaders !== m?.id) setAllHeaders(null);
  const ids = p.selectedCount > 1 ? p.selectedIds : m ? [m.id] : [];
  const none = ids.length === 0;
  const one = !!m && p.selectedCount <= 1;

  // Only a preview comes with the mailbox; fetch the whole message the first time it's opened.
  const [loadErr, setLoadErr] = useState<{ id: string; text: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const needsBody = !!(m && p.token && m.bodyLoaded === false);
  const onContent = p.onContent;
  useEffect(() => {
    if (!needsBody || !m || !p.token) return;
    const id = m.id;
    let live = true;
    setLoadErr(null);
    loadContent(p.token, id)
      .then((c) =>
        onContent?.(id, {
          body: c.body,
          html: c.html ?? undefined,
          attachments: c.attachments.map(({ url: _url, ...a }) => a),
          bodyLoaded: true,
          ...(c.references ? { references: c.references } : {}),
        }),
      )
      .catch((e) => live && setLoadErr({ id, text: (e as Error).message }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsBody, m?.id, p.token, retry]);

  const contactOf = (email: string) => p.state.profile.contacts.find((c) => c.email === email.toLowerCase());
  const nameOf = (x: Person) => {
    if (x.email === p.me.email) return p.myName;
    const c = contactOf(x.email);
    return c ? `${c.first} ${c.last}`.trim() || x.email : displayName(x);
  };

  const moveItems = (): MenuItem[] => {
    const targets: { id: string; name: string; icon: React.ReactNode }[] = [
      { id: 'inbox', name: 'Inbox', icon: <IInbox size={15} /> },
      { id: 'archive', name: 'Archive', icon: <IArchive size={15} /> },
      { id: 'junk', name: 'Junk', icon: <IJunk size={15} /> },
      { id: 'trash', name: 'Bin', icon: <ITrash size={15} /> },
      ...p.state.folders.map((f) => ({ id: f.id, name: f.name, icon: <IFolder size={15} /> })),
    ];
    return targets.map((t) => ({
      label: t.name,
      icon: t.icon,
      disabled: m?.folder === t.id && p.selectedCount <= 1,
      onSelect: () => p.onMove(ids, t.id),
    }));
  };

  const flagItems = (): MenuItem[] => [
    ...FLAG_COLORS.map((c) => ({ label: c.name, swatch: c.hex, checked: m?.flag === c.id, onSelect: () => p.onFlag(ids, c.id) })),
    { separator: true },
    { label: 'Clear Flag', onSelect: () => p.onFlag(ids, null) },
  ];

  const later = (anchor: HTMLElement, items: () => MenuItem[]) => () => window.setTimeout(() => openMenu(anchor, items(), 'right'), 160);

  const remindItems = (): MenuItem[] => {
    if (!m) return [];
    const now = new Date();
    const tonight = new Date(now);
    tonight.setHours(21, 0, 0, 0);
    const tomorrow = new Date(now);
    tomorrow.setDate(now.getDate() + 1);
    tomorrow.setHours(8, 0, 0, 0);
    const items: MenuItem[] = [
      { label: 'Remind Me in 1 Hour', icon: <IClock size={15} />, onSelect: () => p.onRemind(m, Date.now() + 3600_000) },
      ...(tonight.getTime() > Date.now() + 30 * 60_000 ? [{ label: 'Remind Me Tonight', icon: <IClock size={15} />, onSelect: () => p.onRemind(m, tonight.getTime()) }] : []),
      { label: 'Remind Me Tomorrow', icon: <IClock size={15} />, onSelect: () => p.onRemind(m, tomorrow.getTime()) },
    ];
    if (m.remindAt) items.push({ separator: true }, { label: 'Remove Reminder', onSelect: () => p.onRemind(m, null) });
    return items;
  };

  /* The raw message, as a .eml file anyone's mail app can open. */
  const rawMessage = (x: Message) => {
    const addr = (list: Person[]) => list.map((t) => (t.name ? `"${t.name}" <${t.email}>` : t.email)).join(', ');
    const lines = [
      `From: ${addr([x.from])}`,
      `To: ${addr(x.to)}`,
      ...(x.cc.length ? [`Cc: ${addr(x.cc)}`] : []),
      `Subject: ${x.subject || '(No Subject)'}`,
      `Date: ${new Date(x.date).toUTCString()}`,
      `Message-ID: <${x.id}@${x.from.email.split('@')[1] || 'mboux.example'}>`,
      'MIME-Version: 1.0',
      x.html ? 'Content-Type: text/html; charset=utf-8' : 'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: 8bit',
      `X-Mailbox: ${p.backLabel}`,
    ];
    return { headers: lines.join('\n'), file: `${lines.join('\r\n')}\r\n\r\n${(x.html || x.body).replace(/\r?\n/g, '\r\n')}` };
  };

  const download = (x: Message) => {
    if (p.token && x.accountId) {
      // The original, exactly as the mail server has it.
      const link = document.createElement('a');
      link.href = sourceUrl(p.token, x.id);
      link.download = '';
      link.click();
      return;
    }
    const blob = new Blob([rawMessage(x).file], { type: 'message/rfc822' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${(x.subject || 'Message').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'Message'}.eml`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    p.onToast('Message downloaded');
  };

  /* The message menu (the ⋯ button and the toolbar's »), as in iCloud Mail. */
  const moreItems = (anchor: HTMLElement): MenuItem[] => {
    if (!m) return [];
    const mine = m.from.email === p.me.email;
    return [
      { label: 'Reply', icon: <IReply size={15} />, onSelect: () => p.onReply(m, 'reply') },
      { label: 'Reply All', icon: <IReplyAll size={15} />, onSelect: () => p.onReply(m, 'all') },
      { label: 'Forward', icon: <IForward size={15} />, onSelect: () => p.onReply(m, 'forward') },
      { separator: true },
      { label: m.remindAt ? 'Remind Me (Set)' : 'Remind Me', icon: <IClock size={15} />, onSelect: later(anchor, remindItems) },
      { label: m.flag ? 'Unflag' : 'Flag', icon: <IFlag size={15} />, onSelect: () => p.onFlag([m.id], m.flag ? null : 'orange') },
      { label: m.read ? 'Mark Message as Unread' : 'Mark Message as Read', icon: <IMarkUnread size={15} />, onSelect: () => p.onRead([m.id], !m.read) },
      { separator: true },
      { label: 'Move Message…', icon: <IFolder size={15} />, onSelect: later(anchor, moveItems) },
      { label: 'Archive Message', icon: <IArchive size={15} />, disabled: m.folder === 'archive', onSelect: () => p.onArchive([m.id]) },
      m.folder === 'junk'
        ? { label: 'Move Message to Inbox', icon: <IInbox size={15} />, onSelect: () => p.onMove([m.id], 'inbox') }
        : { label: 'Move Message to Junk', icon: <IJunkBox size={15} />, onSelect: () => p.onJunk([m.id]) },
      { separator: true },
      { label: allHeaders ? 'Hide All Headers' : 'Show All Headers', icon: <IHeaders size={15} />, onSelect: () => setAllHeaders(allHeaders ? null : m.id) },
      {
        label: p.state.profile.blocked.includes(m.from.email) ? 'Unblock Sender' : 'Block Sender',
        icon: <IJunk size={15} />,
        disabled: mine,
        onSelect: () => p.onBlock(m.from.email),
      },
      { separator: true },
      { label: 'Print…', icon: <IPrinter size={15} />, onSelect: () => window.print() },
      { label: 'Download Message', icon: <IDownload size={15} />, onSelect: () => download(m) },
      { separator: true },
      { label: m.folder === 'trash' ? 'Delete Message' : 'Bin Message', icon: <ITrash size={15} />, danger: true, onSelect: () => p.onDelete([m.id]) },
    ];
  };

  const toolbar = (
    <div className={`icl-readbar ${p.mode === 'list' ? 'wide' : ''}`}>
      <div className="irb-left">
        {p.showBack && (
          <button className="icl-ic" aria-label={`Back to ${p.backLabel}`} title={`Back to ${p.backLabel}`} onClick={p.onBack}>
            <IChevLeft size={20} />
          </button>
        )}
        {p.mode === 'list' && !p.isPhone && (
          <button className="icl-ic" aria-label="Compose new message" title="New Message" onClick={p.onCompose}>
            <ICompose size={20} />
          </button>
        )}
        {!p.isPhone && (
          <>
            <button className="icl-ic" disabled={!p.hasPrev} aria-label="Previous message" title="Previous Message" onClick={p.onPrev}>
              <IChevUp size={20} />
            </button>
            <button className="icl-ic" disabled={!p.hasNext} aria-label="Next message" title="Next Message" onClick={p.onNext}>
              <IChevDown size={20} />
            </button>
          </>
        )}
      </div>
      <div className="irb-center">
        <button className="icl-ic" disabled={!one} title="Reply" aria-label="Reply" onClick={() => m && p.onReply(m, 'reply')}>
          <IReply size={20} />
        </button>
        <button className="icl-ic hide-phone" disabled={!one} title="Reply All" aria-label="Reply All" onClick={() => m && p.onReply(m, 'all')}>
          <IReplyAll size={20} />
        </button>
        <button className="icl-ic hide-phone" disabled={!one} title="Forward" aria-label="Forward" onClick={() => m && p.onReply(m, 'forward')}>
          <IForward size={20} />
        </button>
        <span className="icl-sep" />
        <button className="icl-ic" disabled={none} title="Archive" aria-label="Archive" onClick={() => p.onArchive(ids)}>
          <IArchive size={20} />
        </button>
        <button className="icl-ic" disabled={none} title="Delete" aria-label="Delete" onClick={() => p.onDelete(ids)}>
          <ITrash size={20} />
        </button>
        <button className="icl-ic hide-phone" disabled={none} title="Move to Junk" aria-label="Move to Junk" onClick={() => p.onJunk(ids)}>
          <IJunkBox size={20} />
        </button>
        <span className="icl-sep" />
        <button className="icl-ic" disabled={none} title="Move to…" aria-label="Move to folder" onClick={(e) => openMenu(e.currentTarget, moveItems(), 'right')}>
          <IFolderMove size={20} />
        </button>
        <button
          className="icl-ic"
          disabled={none}
          title="Flag"
          aria-label="Flag"
          onClick={(e) => openMenu(e.currentTarget, flagItems(), 'right')}
        >
          <IFlag size={20} filled={!!m?.flag && one} style={m?.flag && one ? { color: FLAG_COLORS.find((c) => c.id === m.flag)?.hex } : undefined} />
        </button>
        <button
          className="icl-ic hide-phone"
          disabled={none}
          title={m && !m.read ? 'Mark as Read' : 'Mark as Unread'}
          aria-label="Mark as read or unread"
          onClick={() => {
            const read = !!m && !m.read;
            p.onRead(ids, read);
            p.onToast(read ? 'Marked as read' : 'Marked as unread');
          }}
        >
          <IMarkUnread size={20} />
        </button>
        <button className="icl-ic" disabled={!one} title="More" aria-label="More actions" onClick={(e) => openMenu(e.currentTarget, moreItems(e.currentTarget), 'right')}>
          <IDoubleRight size={20} />
        </button>
      </div>
      <div className="irb-right">
        {p.search && !p.isPhone && (
          <SearchBox value={p.search.value} onChange={p.search.onChange} boxName={p.search.boxName} recent={p.search.recent} onRecent={p.search.onRecent} />
        )}
      </div>
    </div>
  );

  if (p.selectedCount > 1) {
    return (
      <section className="reader-pane">
        {toolbar}
        <div className="reader-empty">
          <div className="stack-illus" aria-hidden>
            <span />
            <span />
            <span />
          </div>
          <div className="reader-empty-title">{p.selectedCount} Messages Selected</div>
        </div>
      </section>
    );
  }

  if (!m) {
    return (
      <section className="reader-pane">
        {toolbar}
        <div className="reader-empty">
          <div className="reader-empty-title">No Message Selected</div>
        </div>
      </section>
    );
  }

  // Sample mail from well-known senders gets a designed look; real mail is shown as it was sent.
  const brand = p.token ? null : brandColour(m.from.email);
  const files = (m.attachments ?? []).filter((a) => !a.inline);
  const err = loadErr?.id === m.id ? loadErr.text : '';
  const isVip = p.state.vips.includes(m.from.email);
  const pill = (x: Person) => (
    <button
      key={x.email}
      className="to-pill"
      onClick={(e) => setCard({ person: x, rect: e.currentTarget.getBoundingClientRect() })}
      title={x.email}
    >
      {nameOf(x)}
      <IChevLeft size={10} style={{ transform: 'rotate(180deg)' }} />
    </button>
  );

  const body = m.body || 'This message has no content.';

  return (
    <section className="reader-pane" aria-label="Message">
      {toolbar}
      <div className="reader-scroll">
        <article className="message icl-message" key={m.id}>
          {m.folder === 'junk' && (
            <div className="banner">
              <IJunk size={16} />
              <span>This message is in Junk.</span>
              <button className="link-btn" onClick={() => p.onMove([m.id], 'inbox')}>
                Move to Inbox
              </button>
            </div>
          )}
          {m.folder === 'drafts' && (
            <div className="banner draft">
              <ICompose size={16} />
              <span>This is a draft.</span>
              <button className="link-btn" onClick={() => p.onEditDraft(m)}>
                Edit Draft
              </button>
            </div>
          )}
          <header className="icl-head">
            <SenderAvatar person={m.from} size={40} badge photo={m.from.email === p.me.email ? p.state.profile.photo : null} />
            <div className="ih-main">
              <div className="ih-from">
                <button className="ih-name" onClick={(e) => setCard({ person: m.from, rect: e.currentTarget.getBoundingClientRect() })}>
                  {isVip && <IStar size={13} className="vip-glyph" />}
                  {nameOf(m.from)}
                </button>
                {isVerifiedSender(m.from.email) && <span className="verified-tag">Verified</span>}
              </div>
              <div className="ih-to">
                <span className="ih-lbl">To:</span>
                {m.to.length ? m.to.map(pill) : <span className="ih-none">No recipients</span>}
              </div>
              {m.cc.length > 0 && p.state.settings.showCc && (
                <div className="ih-to">
                  <span className="ih-lbl">Cc:</span>
                  {m.cc.map(pill)}
                </div>
              )}
              {m.folder === 'sent' && m.delivery && (
                <div className={`ih-delivery ${/^not sent/i.test(m.delivery) ? 'bad' : ''}`}>{m.delivery}</div>
              )}
            </div>
            <div className="ih-side">
              <div className="ih-date">{headerDate(m.date)}</div>
              <button className="ih-details" onClick={() => setDetails((d) => !d)}>
                {details ? 'Hide' : 'Details'}
              </button>
            </div>
          </header>
          <div className={`ih-detail-box ${details ? 'open' : ''}`}>
            <div>
              <dl>
                <dt>From</dt>
                <dd>
                  {displayName(m.from)} &lt;{m.from.email}&gt;
                </dd>
                <dt>To</dt>
                <dd>{m.to.map((t) => `${displayName(t)} <${t.email}>`).join(', ') || '—'}</dd>
                {m.cc.length > 0 && (
                  <>
                    <dt>Cc</dt>
                    <dd>{m.cc.map((t) => `${displayName(t)} <${t.email}>`).join(', ')}</dd>
                  </>
                )}
                <dt>Subject</dt>
                <dd>{m.subject || '(No Subject)'}</dd>
                <dt>Date</dt>
                <dd>{fullDate(m.date)}</dd>
                <dt>Mailbox</dt>
                <dd>{p.backLabel}</dd>
              </dl>
            </div>
          </div>
          {allHeaders === m.id && (
            <pre className="raw-headers" aria-label="All headers">
              {rawMessage(m).headers}
            </pre>
          )}
          {m.remindAt && (
            <div className="remind-note">
              <IClock size={14} /> Reminder set for {new Date(m.remindAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}
              <button className="link-btn" onClick={() => p.onRemind(m, null)}>
                Remove
              </button>
            </div>
          )}
          <h2 className="ih-subject">
            {m.flag && <IFlag size={15} filled style={{ color: FLAG_COLORS.find((c) => c.id === m.flag)?.hex }} />}
            {m.subject || '(No Subject)'}
          </h2>

          {p.state.settings.summaries && summarise(body) && (
            <div className="ai-summary">
              <span className="ai-badge">
                <ISparkles size={13} /> Summary
              </span>
              <p>{summarise(body)}</p>
            </div>
          )}
          {needsBody && err ? (
            <div className="msg-body">
              {m.body}
              <div className="msg-load-err">
                Couldn’t download the rest of this message. {err}{' '}
                <button className="link-btn" onClick={() => setRetry((r) => r + 1)}>
                  Try Again
                </button>
              </div>
            </div>
          ) : needsBody ? (
            <div className="msg-body msg-loading" aria-busy="true">
              <span className="spinner" aria-hidden /> Loading message…
            </div>
          ) : m.html || brand ? (
            <HtmlMail html={m.html || designedMail(m, brand!, p.me, p.myName)} loadRemote={p.state.settings.loadRemote} />
          ) : (
            <div className="msg-body">{body}</div>
          )}

          {files.length > 0 && (
            <div className="attachments">
              <div className="att-head">
                <IPaperclip size={14} /> {files.length} attachment{files.length > 1 ? 's' : ''}
              </div>
              <div className="att-list">
                {files.map((a, i) =>
                  p.token && a.id && m.accountId ? (
                    <a key={`${a.id}-${i}`} className="att" href={attachmentUrl(p.token, m.id, a.id, true)} download={a.name}>
                      <span className={`att-icon ext-${a.name.split('.').pop()}`}>{a.name.split('.').pop()?.toUpperCase()}</span>
                      <span className="att-text">
                        <span className="att-name">{a.name}</span>
                        <span className="att-size">{fileSize(a.size)}</span>
                      </span>
                    </a>
                  ) : (
                  <button
                    key={`${a.name}-${i}`}
                    className="att"
                    onClick={() => {
                      const blob = new Blob([`Placeholder for ${a.name}\n`], { type: 'text/plain' });
                      const url = URL.createObjectURL(blob);
                      const link = document.createElement('a');
                      link.href = url;
                      link.download = a.name + '.txt';
                      link.click();
                      URL.revokeObjectURL(url);
                      p.onToast(`Downloaded ${a.name}`);
                    }}
                  >
                    <span className={`att-icon ext-${a.name.split('.').pop()}`}>{a.name.split('.').pop()?.toUpperCase()}</span>
                    <span className="att-text">
                      <span className="att-name">{a.name}</span>
                      <span className="att-size">{fileSize(a.size)}</span>
                    </span>
                  </button>
                  ),
                )}
              </div>
            </div>
          )}
          {p.state.settings.smartReplies && m.folder !== 'drafts' && m.folder !== 'sent' && m.from.email !== p.me.email && !brand && (
            <div className="smart-replies" aria-label="Suggested replies">
              {smartReplies(m).map((r) => (
                <button key={r} onClick={() => p.onSmartReply(m, r)}>
                  {r}
                </button>
              ))}
            </div>
          )}
          {m.folder !== 'drafts' && p.isPhone && (
            <div className="quick-actions">
              <button onClick={() => p.onReply(m, 'reply')}>
                <IReply size={15} /> Reply
              </button>
              <button onClick={() => p.onReply(m, 'forward')}>
                <IForward size={15} /> Forward
              </button>
              <button onClick={() => p.onRead([m.id], false)}>
                <IEnvelope size={15} /> Unread
              </button>
            </div>
          )}
        </article>
        <div className="msg-fab-row">
          <button className="msg-fab" title="Message Actions" aria-label="Message actions" onClick={(e) => openMenu(e.currentTarget, moreItems(e.currentTarget), 'right')}>
            <IMore size={16} />
          </button>
        </div>
      </div>
      {card && (
        <ContactCard
          key={card.person.email}
          person={card.person}
          anchor={card.rect}
          contact={contactOf(card.person.email)}
          vip={p.state.vips.includes(card.person.email)}
          isMe={card.person.email === p.me.email}
          onSave={(c, vip) => p.onSaveContact(c, vip)}
          onRemove={() => p.onRemoveContact(card.person.email)}
          onClose={() => setCard(null)}
        />
      )}
    </section>
  );
}
