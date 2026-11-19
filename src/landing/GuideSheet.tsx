import { useEffect, useState } from 'react';
import { IClose } from '../Icons';

const TIPS: [string, string][] = [
  ['Sign in', 'Use any email address and password on this demo. Your mail is kept in this browser only.'],
  ['Write a message', 'Click the pencil button above your message list, or press N.'],
  ['Undo send', 'After you send, an Undo button stays on screen for a few seconds.'],
  ['Sort your mail', 'Drag messages onto a mailbox or folder in the sidebar, or use the folder button.'],
  ['Shortcuts', '↑ ↓ move between messages · Delete removes · R reply · A reply all · F forward · U unread · L flag.'],
  ['Phone', 'On a phone, swipe a message left to delete or right to mark it read or unread.'],
];

export default function GuideSheet({ onClose }: { onClose: () => void }) {
  const [closing, setClosing] = useState(false);
  const close = () => {
    setClosing(true);
    window.setTimeout(onClose, 240);
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  });
  return (
    <div className={`guide-backdrop ${closing ? 'closing' : ''}`} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="guide-sheet" role="dialog" aria-modal="true" aria-labelledby="guide-title">
        <button className="guide-close" aria-label="Close" onClick={close}>
          <IClose size={16} />
        </button>
        <h2 id="guide-title">Mboux Mail User Guide</h2>
        <ul>
          {TIPS.map(([t, d]) => (
            <li key={t}>
              <strong>{t}</strong>
              <span>{d}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
