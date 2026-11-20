import { useEffect, useMemo, useRef, useState } from 'react';
import { IClose, IPaperclip, ISend } from '../Icons';
import type { Attachment, Person } from './types';
import { displayName, fileSize, parseAddress } from './util';
import { uploadFile } from '../api';

const MAX_FILE = 25 * 1024 * 1024;

export interface Draft {
  id: string;
  to: Person[];
  cc: Person[];
  bcc: Person[];
  subject: string;
  body: string;
  attachments: Attachment[];
  replyToId?: string;
  kind?: 'new' | 'reply' | 'all' | 'forward';
  from?: Person;
}

interface Props {
  draft: Draft;
  me: Person;
  people: Person[];
  fromOptions: Person[];
  onSend: (d: Draft) => void;
  onSaveDraft: (d: Draft) => void;
  onDiscard: (d: Draft) => void;
  onClose: () => void;
  /* Signed in with real mailboxes: attachments are uploaded to the Mboux server as they're added. */
  token?: string;
}

export default function Compose({ draft, me, people, fromOptions, onSend, onSaveDraft, onDiscard, onClose, token }: Props) {
  const [uploads, setUploads] = useState<{ key: string; name: string; size: number }[]>([]);
  const [d, setD] = useState<Draft>(draft);
  const [showCc, setShowCc] = useState(draft.cc.length > 0 || draft.bcc.length > 0);
  const [closing, setClosing] = useState<null | 'send' | 'close'>(null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const dirty = useRef(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const update = (patch: Partial<Draft>) => {
    dirty.current = true;
    setD((cur) => ({ ...cur, ...patch }));
  };

  // Autosave as a draft a moment after typing stops.
  useEffect(() => {
    if (!dirty.current) return;
    const t = window.setTimeout(() => {
      onSaveDraft(d);
      setSavedAt(Date.now());
    }, 2500);
    return () => window.clearTimeout(t);
  }, [d, onSaveDraft]);

  useEffect(() => {
    if (draft.kind && draft.kind !== 'new' && draft.kind !== 'forward') {
      const el = bodyRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(0, 0);
        el.scrollTop = 0;
      }
    }
  }, [draft.kind]);

  const hasContent = d.to.length + d.cc.length + d.bcc.length > 0 || d.subject.trim() || d.body.trim() || d.attachments.length;

  const finish = (kind: 'send' | 'close', after: () => void) => {
    setClosing(kind);
    window.setTimeout(after, kind === 'send' ? 340 : 220);
  };

  const addFiles = (picked: File[]) => {
    if (!token) {
      update({ attachments: [...d.attachments, ...picked.map((f) => ({ name: f.name, size: f.size }))] });
      return;
    }
    for (const f of picked) {
      if (f.size > MAX_FILE) {
        setError(`${f.name} is larger than 25 MB.`);
        continue;
      }
      const key = Math.random().toString(36).slice(2);
      setUploads((u) => [...u, { key, name: f.name, size: f.size }]);
      uploadFile(token, f)
        .then((r) => {
          dirty.current = true;
          setD((cur) => ({
            ...cur,
            attachments: [...cur.attachments, { name: r.name, size: r.size, mime: r.mime, id: r.id, source: { kind: 'upload', id: r.id } }],
          }));
        })
        .catch((x) => setError((x as Error).message))
        .finally(() => setUploads((u) => u.filter((y) => y.key !== key)));
    }
  };

  const send = () => {
    if (uploads.length) {
      setError('Wait for the attachments to finish uploading.');
      return;
    }
    if (d.to.length + d.cc.length + d.bcc.length === 0) {
      setError('Add at least one recipient.');
      return;
    }
    if (!d.subject.trim() && !window.confirm('Send this message without a subject?')) return;
    finish('send', () => onSend(d));
  };

  const requestClose = () => {
    if (!hasContent) {
      finish('close', () => {
        onDiscard(d);
        onClose();
      });
      return;
    }
    if (!dirty.current) {
      finish('close', onClose);
      return;
    }
    setConfirm(true);
  };

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        send();
      } else if (e.key === 'Escape' && !confirm) {
        e.preventDefault();
        requestClose();
      }
    };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  });

  const title = d.subject.trim() || 'New Message';

  return (
    <div className={`compose-layer ${closing ? `closing-${closing}` : ''}`}>
      <div
        className={`compose ${expanded ? 'expanded' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div className="compose-bar">
          <button className="cmp-close" aria-label="Close" title="Close" onClick={requestClose}>
            <IClose size={13} />
          </button>
          <button className="cmp-expand" aria-label={expanded ? 'Smaller window' : 'Larger window'} title={expanded ? 'Smaller' : 'Larger'} onClick={() => setExpanded((x) => !x)}>
            <span />
          </button>
          <div className="cmp-title">{title}</div>
          <div className="cmp-status">{savedAt ? 'Draft saved' : ''}</div>
          <button className="cmp-attach" title="Attach a file" aria-label="Attach a file" onClick={() => fileRef.current?.click()}>
            <IPaperclip size={18} />
          </button>
          <button
            className={`cmp-send ${d.to.length + d.cc.length + d.bcc.length ? 'ready' : ''}`}
            title="Send (Ctrl+Enter)"
            aria-label="Send"
            onClick={send}
          >
            <ISend size={17} />
          </button>
          <input
            ref={fileRef}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const picked = Array.from(e.target.files || []);
              e.target.value = '';
              addFiles(picked);
            }}
          />
        </div>

        <div className="cmp-fields">
          <RecipientField
            label="To:"
            value={d.to}
            people={people}
            autoFocus={!draft.kind || draft.kind === 'new' || draft.kind === 'forward'}
            onChange={(to) => {
              setError('');
              update({ to });
            }}
            trailing={
              !showCc && (
                <button className="cc-toggle" onClick={() => setShowCc(true)}>
                  Cc/Bcc
                </button>
              )
            }
          />
          {showCc && (
            <>
              <RecipientField label="Cc:" value={d.cc} people={people} onChange={(cc) => update({ cc })} />
              <RecipientField label="Bcc:" value={d.bcc} people={people} onChange={(bcc) => update({ bcc })} />
            </>
          )}
          <div className="cmp-row">
            <label className="cmp-label" htmlFor="cmp-subject">
              Subject:
            </label>
            <input id="cmp-subject" className="cmp-input" value={d.subject} onChange={(e) => update({ subject: e.target.value })} />
          </div>
          <div className="cmp-row from">
            <label className="cmp-label" htmlFor="cmp-from">
              From:
            </label>
            {fromOptions.length > 1 ? (
              <select
                id="cmp-from"
                className="cmp-from-select"
                value={(d.from ?? fromOptions[0]).email}
                onChange={(e) => update({ from: fromOptions.find((o) => o.email === e.target.value) })}
              >
                {fromOptions.map((o) => (
                  <option key={o.email} value={o.email}>
                    {displayName(o)} &lt;{o.email}&gt;
                  </option>
                ))}
              </select>
            ) : (
              <span className="cmp-from" id="cmp-from">
                {displayName(fromOptions[0] ?? me)} &lt;{(fromOptions[0] ?? me).email}&gt;
              </span>
            )}
          </div>
        </div>
        <div className={`cmp-error ${error ? 'show' : ''}`}>{error}</div>
        <textarea
          ref={bodyRef}
          className="cmp-body"
          value={d.body}
          onChange={(e) => update({ body: e.target.value })}
          aria-label="Message body"
        />
        {(d.attachments.length > 0 || uploads.length > 0) && (
          <div className="cmp-atts">
            {d.attachments.map((a, i) => (
              <span key={`${a.name}-${i}`} className="cmp-att">
                <IPaperclip size={12} />
                {a.name} <em>{fileSize(a.size)}</em>
                <button aria-label={`Remove ${a.name}`} onClick={() => update({ attachments: d.attachments.filter((_, j) => j !== i) })}>
                  <IClose size={9} />
                </button>
              </span>
            ))}
            {uploads.map((u) => (
              <span key={u.key} className="cmp-att uploading">
                <IPaperclip size={12} />
                {u.name} <em>Uploading…</em>
              </span>
            ))}
          </div>
        )}

        {confirm && (
          <div className="cmp-confirm-layer">
            <div className="cmp-confirm" role="alertdialog" aria-label="Save draft">
              <div className="cmp-confirm-title">Do you want to save this message as a draft?</div>
              <div className="cmp-confirm-sub">You can finish it later from Drafts.</div>
              <div className="cmp-confirm-btns">
                <button
                  className="danger"
                  onClick={() =>
                    finish('close', () => {
                      onDiscard(d);
                      onClose();
                    })
                  }
                >
                  Delete Draft
                </button>
                <button onClick={() => setConfirm(false)}>Cancel</button>
                <button
                  className="primary"
                  onClick={() =>
                    finish('close', () => {
                      onSaveDraft(d);
                      onClose();
                    })
                  }
                >
                  Save
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function RecipientField({
  label,
  value,
  people,
  onChange,
  autoFocus,
  trailing,
}: {
  label: string;
  value: Person[];
  people: Person[];
  onChange: (v: Person[]) => void;
  autoFocus?: boolean;
  trailing?: React.ReactNode;
}) {
  const [text, setText] = useState('');
  const [hi, setHi] = useState(0);
  const [focused, setFocused] = useState(false);
  const [bad, setBad] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const suggestions = useMemo(() => {
    const q = text.trim().toLowerCase();
    if (!q) return [];
    return people
      .filter((p) => !value.some((v) => v.email === p.email))
      .filter((p) => p.name.toLowerCase().includes(q) || p.email.includes(q))
      .slice(0, 6);
  }, [text, people, value]);

  const commit = (raw: string) => {
    const parts = raw.split(/[,;]/).map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return true;
    const added: Person[] = [];
    for (const part of parts) {
      const p = parseAddress(part);
      if (!p) {
        setBad(true);
        return false;
      }
      const known = people.find((k) => k.email === p.email);
      added.push(known ?? p);
    }
    onChange([...value, ...added.filter((a) => !value.some((v) => v.email === a.email))]);
    setText('');
    setBad(false);
    return true;
  };

  return (
    <div className="cmp-row recip" onClick={() => inputRef.current?.focus()}>
      <span className="cmp-label">{label}</span>
      <div className="tokens">
        {value.map((p) => (
          <span key={p.email} className="token" title={p.email}>
            {displayName(p)}
            <button
              aria-label={`Remove ${displayName(p)}`}
              onClick={(e) => {
                e.stopPropagation();
                onChange(value.filter((v) => v.email !== p.email));
              }}
            >
              <IClose size={8} />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          className={`cmp-input token-input ${bad ? 'bad' : ''}`}
          value={text}
          autoFocus={autoFocus}
          aria-label={label.replace(':', '')}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            commit(text);
          }}
          onChange={(e) => {
            setBad(false);
            setHi(0);
            const v = e.target.value;
            if (/[,;]$/.test(v)) commit(v);
            else setText(v);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && suggestions.length) {
              e.preventDefault();
              setHi((h) => (h + 1) % suggestions.length);
            } else if (e.key === 'ArrowUp' && suggestions.length) {
              e.preventDefault();
              setHi((h) => (h - 1 + suggestions.length) % suggestions.length);
            } else if ((e.key === 'Enter' || e.key === 'Tab') && text.trim()) {
              if (suggestions.length) {
                e.preventDefault();
                onChange([...value, suggestions[hi]]);
                setText('');
              } else if (e.key === 'Enter') {
                e.preventDefault();
                commit(text);
              } else if (!commit(text)) e.preventDefault();
            } else if (e.key === 'Backspace' && !text && value.length) {
              onChange(value.slice(0, -1));
            }
          }}
        />
      </div>
      {trailing}
      {focused && suggestions.length > 0 && (
        <ul className="suggest" role="listbox">
          {suggestions.map((s, i) => (
            <li
              key={s.email}
              role="option"
              aria-selected={i === hi}
              className={i === hi ? 'hi' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                onChange([...value, s]);
                setText('');
              }}
            >
              <span className="s-name">{s.name}</span>
              <span className="s-mail">{s.email}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
