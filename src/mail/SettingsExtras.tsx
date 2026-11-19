import { useState } from 'react';
import { IClose, IPlus } from '../Icons';
import type { Folder, Profile, Rule } from './types';
import { uid } from './reducer';

type Patch = (p: Partial<Profile>) => void;

const FIELD: Record<Rule['field'], string> = { from: 'From', subject: 'Subject', to: 'To' };
const ACTION: Record<Rule['action'], string> = {
  move: 'Move to',
  read: 'Mark as read',
  flag: 'Flag it',
  trash: 'Move to Bin',
};

export function RulesTab({ profile, folders, onProfile }: { profile: Profile; folders: Folder[]; onProfile: Patch }) {
  const [draft, setDraft] = useState<Rule | null>(null);
  const targets = [{ id: 'archive', name: 'Archive' }, { id: 'junk', name: 'Junk' }, ...folders];
  const nameOf = (id?: string) => targets.find((t) => t.id === id)?.name ?? 'a folder';

  return (
    <>
      <p className="set-hint" style={{ margin: '12px 0' }}>
        Rules sort new messages as they arrive. The first matching rule is used.
      </p>
      <ul className="rule-list">
        {profile.rules.map((r, i) => (
          <li key={r.id}>
            <span className="rule-n">{i + 1}</span>
            <span className="rule-text">
              If <b>{FIELD[r.field]}</b> contains “{r.contains}” → {r.action === 'move' ? `Move to ${nameOf(r.folder)}` : ACTION[r.action]}
            </span>
            <button
              className="rule-del"
              aria-label="Delete rule"
              onClick={() => onProfile({ rules: profile.rules.filter((x) => x.id !== r.id) })}
            >
              <IClose size={10} />
            </button>
          </li>
        ))}
        {!profile.rules.length && !draft && <li className="rule-empty">No rules yet.</li>}
      </ul>
      {draft ? (
        <form
          className="rule-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!draft.contains.trim()) return;
            onProfile({ rules: [...profile.rules, { ...draft, contains: draft.contains.trim() }] });
            setDraft(null);
          }}
        >
          <div className="rule-line">
            If
            <select value={draft.field} onChange={(e) => setDraft({ ...draft, field: e.target.value as Rule['field'] })}>
              <option value="from">From</option>
              <option value="subject">Subject</option>
              <option value="to">To</option>
            </select>
            contains
            <input autoFocus value={draft.contains} placeholder="text" onChange={(e) => setDraft({ ...draft, contains: e.target.value })} />
          </div>
          <div className="rule-line">
            Then
            <select value={draft.action} onChange={(e) => setDraft({ ...draft, action: e.target.value as Rule['action'] })}>
              {(Object.keys(ACTION) as Rule['action'][]).map((a) => (
                <option key={a} value={a}>
                  {ACTION[a]}
                </option>
              ))}
            </select>
            {draft.action === 'move' && (
              <select value={draft.folder} onChange={(e) => setDraft({ ...draft, folder: e.target.value })}>
                {targets.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="set-actions" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button className="btn primary-btn" disabled={!draft.contains.trim()}>
              Add Rule
            </button>
          </div>
        </form>
      ) : (
        <button
          className="btn add-btn"
          onClick={() => setDraft({ id: uid(), field: 'from', contains: '', action: 'move', folder: targets[0].id })}
        >
          <IPlus size={14} /> Add a Rule
        </button>
      )}
    </>
  );
}

export function BlockedTab({ profile, onProfile }: { profile: Profile; onProfile: Patch }) {
  const [v, setV] = useState('');
  const [err, setErr] = useState('');
  return (
    <>
      <p className="set-hint" style={{ margin: '12px 0' }}>
        Mail from these senders goes straight to the Bin. Block a whole domain with @example.com.
      </p>
      <form
        className="rule-line"
        onSubmit={(e) => {
          e.preventDefault();
          const x = v.trim().toLowerCase();
          if (!/^([^\s@]+@[^\s@]+\.[^\s@]+|@[^\s@]+\.[^\s@]+)$/.test(x)) return setErr('Enter an email address or @domain.');
          if (!profile.blocked.includes(x)) onProfile({ blocked: [...profile.blocked, x] });
          setV('');
          setErr('');
        }}
      >
        <input value={v} placeholder="name@example.com" onChange={(e) => setV(e.target.value)} aria-label="Address to block" style={{ flex: 1 }} />
        <button className="btn primary-btn">Block</button>
      </form>
      {err && <div className="set-err">{err}</div>}
      <ul className="rule-list">
        {profile.blocked.map((b) => (
          <li key={b}>
            <span className="rule-text">{b}</span>
            <button className="link-btn" onClick={() => onProfile({ blocked: profile.blocked.filter((x) => x !== b) })}>
              Unblock
            </button>
          </li>
        ))}
        {!profile.blocked.length && <li className="rule-empty">You haven’t blocked anyone.</li>}
      </ul>
    </>
  );
}

export function ForwardingTab({ profile, onProfile }: { profile: Profile; onProfile: Patch }) {
  const f = profile.forwarding;
  const [to, setTo] = useState(f.to);
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to.trim());
  return (
    <>
      <label className="set-row toggle-row">
        <span className="set-label">Forward my email to</span>
        <input
          type="checkbox"
          className="switch"
          checked={f.enabled}
          onChange={(e) => {
            if (e.target.checked && !valid) return;
            onProfile({ forwarding: { ...f, enabled: e.target.checked, to: to.trim() } });
          }}
        />
      </label>
      <div className="set-row column">
        <input
          className="set-input"
          type="email"
          placeholder="address@example.com"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          onBlur={() => valid && onProfile({ forwarding: { ...f, to: to.trim() } })}
          aria-label="Forwarding address"
        />
        {!valid && to && <div className="set-err">Enter a valid email address.</div>}
      </div>
      <label className={`set-row toggle-row ${f.enabled ? '' : 'disabled'}`}>
        <span className="set-label">Delete messages after forwarding</span>
        <input
          type="checkbox"
          className="switch"
          disabled={!f.enabled}
          checked={!f.keepCopy}
          onChange={(e) => onProfile({ forwarding: { ...f, keepCopy: !e.target.checked } })}
        />
      </label>
    </>
  );
}
