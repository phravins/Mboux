import { useEffect, useMemo, useState } from 'react';
import { IClose, ICleanup, IArchive, ITrash } from '../Icons';
import type { MailState, Message, Person } from './types';
import SenderAvatar, { brandColour } from './SenderAvatar';
import { displayName, fileSize, listDate } from './util';

interface Props {
  state: MailState;
  me: Person;
  onArchive: (ids: string[]) => void;
  onDelete: (ids: string[]) => void;
  onUnsubscribe: (email: string, ids: string[]) => void;
  onClose: () => void;
}

/* Mail Cleanup: the senders filling your inbox most, oldest mail, and one-click tidy-ups. */
export default function MailCleanup({ state, me, onArchive, onDelete, onUnsubscribe, onClose }: Props) {
  const [closing, setClosing] = useState(false);
  const [tab, setTab] = useState<'senders' | 'old'>('senders');
  const close = () => {
    setClosing(true);
    window.setTimeout(onClose, 220);
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  });

  const inbox = state.messages.filter((m) => m.folder === 'inbox');
  const senders = useMemo(() => {
    const map = new Map<string, { person: Person; items: Message[]; bytes: number }>();
    for (const m of inbox) {
      if (m.from.email === me.email) continue;
      const k = m.from.email.toLowerCase();
      const e = map.get(k) ?? { person: m.from, items: [], bytes: 0 };
      e.items.push(m);
      e.bytes += 2048 + m.body.length * 2 + (m.attachments ?? []).reduce((a, x) => a + x.size, 0);
      map.set(k, e);
    }
    return [...map.values()].sort((a, b) => b.items.length - a.items.length || b.bytes - a.bytes);
  }, [inbox, me.email]);
  const old = useMemo(() => inbox.filter((m) => Date.now() - m.date > 7 * 86400_000).sort((a, b) => a.date - b.date), [inbox]);

  return (
    <div className={`modal-layer ${closing ? 'closing' : ''}`} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="settings cleanup" role="dialog" aria-modal="true" aria-labelledby="cleanup-title" onKeyDown={(e) => e.stopPropagation()}>
        <div className="settings-head">
          <h2 id="cleanup-title">
            <ICleanup size={20} /> Mail Cleanup
          </h2>
          <button className="round-close" aria-label="Close" onClick={close}>
            <IClose size={13} />
          </button>
        </div>
        <p className="cleanup-sub">Unsubscribe and remove unwanted or older messages to cut the noise in your inbox.</p>
        <div className="settings-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'senders'} className={tab === 'senders' ? 'on' : ''} onClick={() => setTab('senders')}>
            Top Senders
          </button>
          <button role="tab" aria-selected={tab === 'old'} className={tab === 'old' ? 'on' : ''} onClick={() => setTab('old')}>
            Older Than a Week
          </button>
        </div>
        <div className="settings-body" key={tab}>
          {tab === 'senders' ? (
            senders.length === 0 ? (
              <div className="cleanup-empty">Your inbox is already tidy.</div>
            ) : (
              <ul className="cleanup-list">
                {senders.map((s) => {
                  const ids = s.items.map((m) => m.id);
                  return (
                    <li key={s.person.email}>
                      <SenderAvatar person={s.person} size={34} />
                      <div className="cl-main">
                        <div className="cl-name">{displayName(s.person)}</div>
                        <div className="cl-sub">
                          {s.items.length} message{s.items.length > 1 ? 's' : ''} · {fileSize(s.bytes)}
                        </div>
                      </div>
                      {brandColour(s.person.email) && (
                        <button className="cl-btn" onClick={() => onUnsubscribe(s.person.email, ids)}>
                          Unsubscribe
                        </button>
                      )}
                      <button className="cl-icon" title="Archive all" aria-label={`Archive all from ${displayName(s.person)}`} onClick={() => onArchive(ids)}>
                        <IArchive size={17} />
                      </button>
                      <button className="cl-icon danger" title="Delete all" aria-label={`Delete all from ${displayName(s.person)}`} onClick={() => onDelete(ids)}>
                        <ITrash size={17} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )
          ) : old.length === 0 ? (
            <div className="cleanup-empty">No messages older than a week.</div>
          ) : (
            <>
              <div className="cleanup-bulk">
                <span>{old.length} older messages</span>
                <button className="cl-btn" onClick={() => onArchive(old.map((m) => m.id))}>
                  Archive All
                </button>
                <button className="cl-btn danger" onClick={() => onDelete(old.map((m) => m.id))}>
                  Delete All
                </button>
              </div>
              <ul className="cleanup-list">
                {old.map((m) => (
                  <li key={m.id}>
                    <SenderAvatar person={m.from} size={30} />
                    <div className="cl-main">
                      <div className="cl-name">{m.subject || '(No Subject)'}</div>
                      <div className="cl-sub">
                        {displayName(m.from)} · {listDate(m.date)}
                      </div>
                    </div>
                    <button className="cl-icon danger" title="Delete" aria-label="Delete message" onClick={() => onDelete([m.id])}>
                      <ITrash size={16} />
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
