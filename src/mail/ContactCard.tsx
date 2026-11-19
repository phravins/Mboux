import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Contact, Person } from './types';
import { initials } from './util';

interface Props {
  person: Person;
  anchor: DOMRect;
  contact?: Contact;
  vip: boolean;
  isMe: boolean;
  onSave: (c: Contact, vip: boolean) => void;
  onRemove: () => void;
  onClose: () => void;
}

/* The small card that opens from a name in a message header, like iCloud Mail's "Add Contact". */
export default function ContactCard({ person, anchor, contact, vip, isMe, onSave, onRemove, onClose }: Props) {
  const parts = (person.name || '').trim().split(/\s+/);
  const [first, setFirst] = useState(contact?.first ?? (person.name ? parts[0] : ''));
  const [last, setLast] = useState(contact?.last ?? (person.name ? parts.slice(1).join(' ') : ''));
  const [type, setType] = useState<Contact['type']>(contact?.type ?? 'Other');
  const [isVip, setVip] = useState(vip);
  const [closing, setClosing] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: anchor.left, top: anchor.bottom + 12, arrow: 24 });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = anchor.left + anchor.width / 2 - 40;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    let top = anchor.bottom + 12;
    if (top + h > window.innerHeight - 8) top = Math.max(8, anchor.top - h - 12);
    setPos({ left, top, arrow: Math.max(16, Math.min(w - 16, anchor.left + anchor.width / 2 - left)) });
  }, [anchor]);

  const close = () => {
    setClosing(true);
    window.setTimeout(onClose, 150);
  };
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close();
    const t = window.setTimeout(() => document.addEventListener('mousedown', down), 0);
    document.addEventListener('keydown', key);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
    };
  });

  const shown = `${first} ${last}`.trim() || person.email;

  return (
    <div
      ref={ref}
      className={`contact-card ${closing ? 'closing' : ''}`}
      style={{ left: pos.left, top: pos.top, ['--arrow' as string]: `${pos.arrow}px` }}
      role="dialog"
      aria-label={contact ? 'Contact' : 'Add Contact'}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="cc-title">{isMe ? 'My Card' : contact ? 'Contact' : 'Add Contact'}</div>
      <div className="cc-avatar">{initials({ name: shown, email: person.email })}</div>
      <div className="cc-name">{shown}</div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSave({ email: person.email.toLowerCase(), first: first.trim(), last: last.trim(), type }, isVip);
          close();
        }}
      >
        <div className="cc-label">Details</div>
        <input className="cc-input" placeholder="First name" value={first} onChange={(e) => setFirst(e.target.value)} aria-label="First name" />
        <input className="cc-input" placeholder="Last name" value={last} onChange={(e) => setLast(e.target.value)} aria-label="Last name" />
        <div className="cc-email-head">
          <span className="cc-label">Email</span>
          <select className="cc-type" value={type} onChange={(e) => setType(e.target.value as Contact['type'])} aria-label="Email type">
            <option>Home</option>
            <option>Work</option>
            <option>Other</option>
          </select>
        </div>
        <a className="cc-email" href={`mailto:${person.email}`} onClick={(e) => e.preventDefault()}>
          {person.email}
        </a>
        {!isMe && (
          <label className="cc-vip">
            <span>
              <span className="cc-star">★</span> VIP
            </span>
            <input type="checkbox" className="switch small" checked={isVip} onChange={(e) => setVip(e.target.checked)} />
          </label>
        )}
        <div className="cc-buttons">
          {contact ? (
            <button type="button" className="cc-btn" onClick={() => { onRemove(); close(); }}>
              Remove
            </button>
          ) : (
            <button type="button" className="cc-btn" onClick={close}>
              Cancel
            </button>
          )}
          <button type="submit" className="cc-btn primary">
            {contact ? 'Save' : 'Add Contact'}
          </button>
        </div>
      </form>
    </div>
  );
}
