import { useEffect, useRef, useState } from 'react';
import { ISearch, IClose, IPerson, IEnvelope, IFlag, IPaperclip, IFolder, ICalendar, ILayers, IHistory, IChevDown } from '../Icons';
import { useMenu } from './Menu';

export type SearchField = 'all' | 'from' | 'to' | 'subject';
export type StatusFilter = 'none' | 'unread' | 'flagged' | 'attachments' | 'tome';
export type DateRange = 'any' | 'today' | 'week' | 'month';
export type Category = 'all' | 'primary' | 'transactions' | 'updates' | 'promotions';

export interface SearchState {
  query: string;
  field: SearchField;
  status: StatusFilter;
  folderOnly: boolean;
  date: DateRange;
  category: Category;
}

export const EMPTY_SEARCH: SearchState = { query: '', field: 'all', status: 'none', folderOnly: false, date: 'any', category: 'all' };

export const searchActive = (s: SearchState) =>
  !!s.query.trim() || s.field !== 'all' || s.status !== 'none' || s.folderOnly || s.date !== 'any' || s.category !== 'all';

const DATE_LABEL: Record<DateRange, string> = { any: 'Date', today: 'Today', week: 'Last 7 Days', month: 'Last 30 Days' };
const CAT_LABEL: Record<Category, string> = {
  all: 'Category',
  primary: 'Primary',
  transactions: 'Transactions',
  updates: 'Updates',
  promotions: 'Promotions',
};

interface Props {
  value: SearchState;
  onChange: (s: SearchState) => void;
  boxName: string;
  recent: string[];
  onRecent: (list: string[]) => void;
}

export default function SearchBox({ value: s, onChange, boxName, recent, onRecent }: Props) {
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(true);
  const wrap = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const openMenu = useMenu();
  const set = (patch: Partial<SearchState>) => onChange({ ...s, ...patch });

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (wrap.current && !wrap.current.contains(t) && !t.closest('.m-menu')) setOpen(false);
    };
    document.addEventListener('mousedown', down);
    return () => document.removeEventListener('mousedown', down);
  }, [open]);

  // Remember what was searched for, once the person stops typing.
  useEffect(() => {
    const q = s.query.trim();
    if (q.length < 2) return;
    const t = window.setTimeout(() => {
      if (recent[0] !== q) onRecent([q, ...recent.filter((r) => r !== q)].slice(0, 6));
    }, 1500);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.query]);

  const chip = (key: string, label: string, icon: React.ReactNode, on: boolean, onClick: (e: React.MouseEvent<HTMLButtonElement>) => void, caret = false) => (
    <button key={key} type="button" className={`sq-chip ${on ? 'on' : ''}`} onClick={onClick}>
      {icon}
      <span>{label}</span>
      {caret && <IChevDown size={11} />}
    </button>
  );

  return (
    <div className={`icl-search ${open ? 'open' : ''}`} ref={wrap}>
      <div className="sq-field" onClick={() => input.current?.focus()}>
        <ISearch size={14} />
        {s.field !== 'all' && <span className="sq-token">{s.field === 'from' ? 'From' : s.field === 'to' ? 'To' : 'Subject'}:</span>}
        <input
          ref={input}
          type="search"
          placeholder="Search Names, Topics and More"
          value={s.query}
          onFocus={() => setOpen(true)}
          onChange={(e) => set({ query: e.target.value })}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') {
              if (searchActive(s)) onChange(EMPTY_SEARCH);
              setOpen(false);
              input.current?.blur();
            }
            if (e.key === 'Enter') setOpen(false);
            if (e.key === 'Backspace' && !s.query && s.field !== 'all') set({ field: 'all' });
          }}
          aria-label="Search mail"
        />
        {searchActive(s) && (
          <button
            type="button"
            className="sq-clear"
            aria-label="Clear search"
            onClick={(e) => {
              e.stopPropagation();
              onChange(EMPTY_SEARCH);
            }}
          >
            <IClose size={9} />
          </button>
        )}
      </div>

      {open && (
        <div className="sq-panel" role="dialog" aria-label="Search options">
          <div className="sq-chips">
            {chip('from', 'From', <IPerson size={12} />, s.field === 'from', () => set({ field: s.field === 'from' ? 'all' : 'from' }))}
            {chip('to', 'To', <IPerson size={12} />, s.field === 'to', () => set({ field: s.field === 'to' ? 'all' : 'to' }))}
            {chip('subject', 'Subject', <IEnvelope size={12} />, s.field === 'subject', () => set({ field: s.field === 'subject' ? 'all' : 'subject' }))}
            {chip(
              'status',
              s.status === 'unread' ? 'Unread' : s.status === 'flagged' ? 'Flagged' : s.status === 'tome' ? 'To Me' : 'Status',
              <IFlag size={12} filled />,
              s.status !== 'none' && s.status !== 'attachments',
              (e) =>
                openMenu(e.currentTarget, [
                  { label: 'Any Status', checked: s.status === 'none' || s.status === 'attachments', onSelect: () => set({ status: 'none' }) },
                  { label: 'Unread', checked: s.status === 'unread', onSelect: () => set({ status: 'unread' }) },
                  { label: 'Flagged', checked: s.status === 'flagged', onSelect: () => set({ status: 'flagged' }) },
                  { label: 'Addressed to Me', checked: s.status === 'tome', onSelect: () => set({ status: 'tome' }) },
                ]),
              true,
            )}
            <button type="button" className="sq-more" aria-label={more ? 'Fewer options' : 'More options'} onClick={() => setMore((m) => !m)}>
              <IChevDown size={14} style={{ transform: more ? 'rotate(180deg)' : undefined }} />
            </button>
            {more && (
              <>
                {chip('att', 'Attachments', <IPaperclip size={12} />, s.status === 'attachments', () =>
                  set({ status: s.status === 'attachments' ? 'none' : 'attachments' }),
                )}
                {chip('folder', s.folderOnly ? boxName : 'Folder', <IFolder size={12} />, s.folderOnly, () => set({ folderOnly: !s.folderOnly }))}
                {chip(
                  'date',
                  DATE_LABEL[s.date],
                  <ICalendar size={12} />,
                  s.date !== 'any',
                  (e) =>
                    openMenu(
                      e.currentTarget,
                      (Object.keys(DATE_LABEL) as DateRange[]).map((d) => ({
                        label: d === 'any' ? 'Any Time' : DATE_LABEL[d],
                        checked: s.date === d,
                        onSelect: () => set({ date: d }),
                      })),
                    ),
                  true,
                )}
                {chip(
                  'cat',
                  CAT_LABEL[s.category],
                  <ILayers size={12} />,
                  s.category !== 'all',
                  (e) =>
                    openMenu(
                      e.currentTarget,
                      (Object.keys(CAT_LABEL) as Category[]).map((c) => ({
                        label: c === 'all' ? 'All Categories' : CAT_LABEL[c],
                        checked: s.category === c,
                        onSelect: () => set({ category: c }),
                      })),
                    ),
                )}
              </>
            )}
          </div>
          <div className="sq-recent-head">
            <span>RECENT SEARCHES</span>
            {recent.length > 0 && (
              <button type="button" className="sq-clear-recent" onClick={() => onRecent([])}>
                Clear
              </button>
            )}
          </div>
          {recent.length === 0 ? (
            <div className="sq-none">No recent searches</div>
          ) : (
            <ul className="sq-recent">
              {recent.map((r) => (
                <li key={r}>
                  <button
                    type="button"
                    onClick={() => {
                      set({ query: r });
                      setOpen(false);
                    }}
                  >
                    <IHistory size={17} />
                    <span>{r}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
