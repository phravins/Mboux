import { useMemo, useRef, useState } from 'react';
import {
  IBack,
  ICompose,
  IEnvelope,
  IEnvelopeOpen,
  IFilter,
  IFlag,
  IPaperclip,
  ISidebar,
  IStar,
  ITrash,
  IArchive,
  IViewColumns,
  IViewList,
  IFolderMove,
  IChevDown,
  IJunkBox,
  IMarkUnread,
  IMore,
  IReplySmall,
  IFwdSmall,
} from '../Icons';
import type { BoxId, Message, Person, Sort, SortKey } from './types';
import type { SyncStatus } from './MailApp';
import SenderAvatar from './SenderAvatar';
import SearchBox, { type SearchState } from './Search';
import { displayName, listDate, preview, dateGroup } from './util';
import { useMenu } from './Menu';

export type Filter = 'none' | 'unread' | 'flagged' | 'attachments' | 'tome';

interface Props {
  title: string;
  box: BoxId;
  boxName: string;
  messages: Message[];
  totalCount: number;
  unread: number;
  activeId: string | null;
  selected: Set<string>;
  leaving: Set<string>;
  vips: string[];
  previewLines: number;
  search: SearchState;
  onSearch: (s: SearchState) => void;
  recent: string[];
  onRecent: (r: string[]) => void;
  sidebarHidden: boolean;
  isPhone: boolean;
  layout: 'columns' | 'list';
  onLayout: (l: 'columns' | 'list') => void;
  sort: Sort;
  onSort: (s: Sort) => void;
  onRowClick: (m: Message, e: React.MouseEvent) => void;
  onCompose: () => void;
  onShowSidebar: () => void;
  onBack: () => void;
  onDelete: (ids: string[]) => void;
  onArchive: (ids: string[]) => void;
  onJunk: (ids: string[]) => void;
  onToggleRead: (ids: string[], read: boolean) => void;
  onFlag: (ids: string[]) => void;
  onEmpty?: () => void;
  onContext: (m: Message, anchor: HTMLElement) => void;
  folderNameOf: (m: Message) => string;
  editMode: boolean;
  onEditMode: (v: boolean) => void;
  onSelectWhere: (kind: 'all' | 'unread' | 'flagged' | 'none') => void;
  onMoveMenu: (anchor: HTMLElement, ids: string[]) => void;
  onMarkMenu: (anchor: HTMLElement, ids: string[]) => void;
  sync: SyncStatus;
  showAvatars: boolean;
  me: Person;
  myPhoto: string | null;
  showCategories: boolean;
  /* Shown after the last message (for example "Load Older Messages" or "Search on Server"). */
  footer?: React.ReactNode;
  /* A problem with one of the connected accounts, shown above the list. */
  banner?: React.ReactNode;
}

const SYNC_LABEL: Record<SyncStatus, string> = {
  local: '',
  syncing: 'Connecting…',
  online: 'Up to date',
  offline: 'Offline – changes will sync later',
};

export default function MessageList(p: Props) {
  const openMenu = useMenu();
  const sel = [...p.selected];
  const hasSel = sel.length > 0;
  const searching = !!p.search.query.trim();

  const count = searching
    ? `${p.messages.length} Result${p.messages.length === 1 ? '' : 's'}`
    : `${p.totalCount.toLocaleString('en-GB')} Message${p.totalCount === 1 ? '' : 's'}${p.unread ? `, ${p.unread} Unread` : ''}`;

  // Group by day, as iCloud Mail does, when the list is in date order.
  const groups = useMemo(() => {
    if (p.sort.key !== 'date') return [{ label: '', items: p.messages }];
    const out: { label: string; items: Message[] }[] = [];
    for (const m of p.messages) {
      const label = dateGroup(m.date);
      const last = out[out.length - 1];
      if (last && last.label === label) last.items.push(m);
      else out.push({ label, items: [m] });
    }
    return out;
  }, [p.messages, p.sort.key]);

  const viewMenu = (anchor: HTMLElement) =>
    openMenu(
      anchor,
      [
        ...(!p.isPhone
          ? [
              { label: 'Column View', icon: <IViewColumns size={15} />, checked: p.layout === 'columns', onSelect: () => p.onLayout('columns') },
              { label: 'List View', icon: <IViewList size={15} />, checked: p.layout === 'list', onSelect: () => p.onLayout('list') },
              { separator: true },
            ]
          : []),
        ...(['date', 'from', 'subject'] as SortKey[]).map((k) => ({
          label: `Sort by ${k === 'date' ? 'Date' : k === 'from' ? 'From' : 'Subject'}`,
          checked: p.sort.key === k,
          onSelect: () => p.onSort({ key: k, dir: k === 'date' ? 'desc' : 'asc' }),
        })),
        { separator: true },
        { label: 'All Messages', checked: p.search.status === 'none', onSelect: () => p.onSearch({ ...p.search, status: 'none' }) },
        { label: 'Unread Only', checked: p.search.status === 'unread', onSelect: () => p.onSearch({ ...p.search, status: 'unread' }) },
        { label: 'Flagged Only', checked: p.search.status === 'flagged', onSelect: () => p.onSearch({ ...p.search, status: 'flagged' }) },
        { label: 'With Attachments', checked: p.search.status === 'attachments', onSelect: () => p.onSearch({ ...p.search, status: 'attachments' }) },
      ],
      'left',
    );

  const bulk = (
    <div className="ilb-bulk" role="toolbar" aria-label="Selected messages">
      <button className="icl-ic" disabled={!hasSel} title="Archive" aria-label="Archive" onClick={() => p.onArchive(sel)}>
        <IArchive size={20} />
      </button>
      <button className="icl-ic" disabled={!hasSel} title="Delete" aria-label="Delete" onClick={() => p.onDelete(sel)}>
        <ITrash size={20} />
      </button>
      <button className="icl-ic" disabled={!hasSel} title="Move to Junk" aria-label="Move to Junk" onClick={() => p.onJunk(sel)}>
        <IJunkBox size={20} />
      </button>
      <span className="icl-sep" />
      <button className="icl-ic" disabled={!hasSel} title="Move to…" aria-label="Move to folder" onClick={(e) => p.onMoveMenu(e.currentTarget, sel)}>
        <IFolderMove size={20} />
      </button>
      <button className="icl-ic" disabled={!hasSel} title="Flag" aria-label="Flag" onClick={() => p.onFlag(sel)}>
        <IFlag size={20} />
      </button>
      <button className="icl-ic" disabled={!hasSel} title="Mark" aria-label="Mark as read or unread" onClick={(e) => p.onMarkMenu(e.currentTarget, sel)}>
        <IMarkUnread size={20} />
      </button>
    </div>
  );

  const search = (
    <SearchBox value={p.search} onChange={p.onSearch} boxName={p.boxName} recent={p.recent} onRecent={p.onRecent} />
  );

  return (
    <section className={`list-pane icl-list ${p.layout === 'list' ? 'as-list' : 'as-columns'}`} aria-label={`${p.title} messages`}>
      <div className="icl-listbar">
        {p.isPhone ? (
          <button className="back-btn" onClick={p.onBack}>
            <IBack size={20} />
            <span>Mailboxes</span>
          </button>
        ) : (
          p.sidebarHidden && (
            <button className="icl-ic" aria-label="Show sidebar" title="Show sidebar" onClick={p.onShowSidebar}>
              <ISidebar size={20} />
            </button>
          )
        )}
        <div className="ilb-title">
          <h1 className="list-title">{p.title}</h1>
          <span className="ilb-count">
            {count}
            {p.sync !== 'local' && (
              <span className={`sync sync-${p.sync}`} title={SYNC_LABEL[p.sync]}>
                <i />
              </span>
            )}
            {p.onEmpty && p.totalCount > 0 && !searching && (
              <button className="link-btn ilb-empty" onClick={p.onEmpty}>
                Empty
              </button>
            )}
          </span>
        </div>
        <div className="ilb-tools">
          <button className="icl-ic" aria-label="Compose new message" title="New Message (N)" onClick={p.onCompose}>
            <ICompose size={20} />
          </button>
          <button className={`icl-ic ${p.search.status !== 'none' || p.sort.key !== 'date' ? 'on' : ''}`} aria-label="View and filter" title="View and Filter" onClick={(e) => viewMenu(e.currentTarget)}>
            <IFilter size={20} />
          </button>
          <span className="ilb-select">
            <button className={`ilb-select-btn ${p.editMode ? 'on' : ''}`} onClick={() => p.onEditMode(!p.editMode)}>
              {p.editMode ? 'Done' : 'Select'}
            </button>
            <button
              className="ilb-select-caret"
              aria-label="Select options"
              onClick={(e) =>
                openMenu(e.currentTarget, [
                  { label: 'Select All', onSelect: () => p.onSelectWhere('all') },
                  { label: 'Select Unread', onSelect: () => p.onSelectWhere('unread') },
                  { label: 'Select Flagged', onSelect: () => p.onSelectWhere('flagged') },
                  { separator: true },
                  { label: 'Deselect All', disabled: !hasSel, onSelect: () => p.onSelectWhere('none') },
                ])
              }
            >
              <IChevDown size={14} />
            </button>
          </span>
        </div>
        {p.layout === 'list' && !p.isPhone && bulk}
        {p.layout === 'list' && !p.isPhone && <div className="ilb-search">{search}</div>}
      </div>
      {(p.layout === 'columns' || p.isPhone) && <div className="ilb-search-row">{search}</div>}
      {p.editMode && p.layout === 'columns' && !p.isPhone && <div className="ilb-bulk-row">{bulk}</div>}
      {p.showCategories && (
        <div className="cat-tabs" role="tablist" aria-label="Categories">
          {(
            [
              ['all', 'All'],
              ['primary', 'Primary'],
              ['transactions', 'Transactions'],
              ['updates', 'Updates'],
              ['promotions', 'Promotions'],
            ] as const
          ).map(([id, name]) => (
            <button
              key={id}
              role="tab"
              aria-selected={p.search.category === id}
              className={`cat-tab cat-${id} ${p.search.category === id ? 'on' : ''}`}
              onClick={() => p.onSearch({ ...p.search, category: id })}
            >
              {name}
            </button>
          ))}
        </div>
      )}

      {p.banner}
      <div className="list-scroll" role="listbox" aria-multiselectable="true" aria-label="Messages">
        {p.messages.length === 0 ? (
          <div className="list-empty">
            <div className="list-empty-title">{searching ? 'No Results' : 'No Messages'}</div>
            {searching && <div className="list-empty-sub">Try another word, or search all mailboxes.</div>}
            {p.footer}
          </div>
        ) : (
          groups.map((g) => (
            <div className="msg-group" key={g.label || 'all'}>
              {g.label && <div className="msg-group-head">{g.label}</div>}
              {g.items.map((m) => (
                <Row key={m.id} m={m} p={p} active={p.activeId === m.id} selected={p.selected.has(m.id)} leaving={p.leaving.has(m.id)} />
              ))}
            </div>
          ))
        )}
        {p.messages.length > 0 && p.footer}
      </div>

      {p.editMode && p.isPhone && (
        <div className="edit-bar" role="toolbar" aria-label="Selected messages">
          <button disabled={!hasSel} onClick={(e) => p.onMarkMenu(e.currentTarget, sel)}>
            <IEnvelope size={17} />
            <span>Mark</span>
          </button>
          <button disabled={!hasSel} onClick={(e) => p.onMoveMenu(e.currentTarget, sel)}>
            <IFolderMove size={17} />
            <span>Move</span>
          </button>
          <button disabled={!hasSel} onClick={() => p.onArchive(sel)}>
            <IArchive size={17} />
            <span>Archive</span>
          </button>
          <button disabled={!hasSel} className="danger" onClick={() => p.onDelete(sel)}>
            <ITrash size={17} />
            <span>Delete</span>
          </button>
        </div>
      )}
    </section>
  );
}

function Row({ m, p, active, selected, leaving }: { m: Message; p: Props; active: boolean; selected: boolean; leaving: boolean }) {
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ x: number; y: number; locked: 'h' | 'v' | null } | null>(null);
  const showTo = m.folder === 'sent' || m.folder === 'drafts';
  const who = showTo ? (m.to.length ? m.to.map((t) => t.email === p.me.email ? displayName(t) : t.name || t.email).join(', ') : 'No Recipients') : displayName(m.from);
  const vip = p.vips.includes(m.from.email) && !showTo;
  const isSel = selected || active;
  const face = showTo ? m.to[0] ?? p.me : m.from;
  const facePhoto = face.email === p.me.email ? p.myPhoto : null;
  const asList = p.layout === 'list' && !p.isPhone;

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType !== 'touch' || p.editMode) return;
    start.current = { x: e.clientX, y: e.clientY, locked: null };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const s = start.current;
    if (!s) return;
    const ddx = e.clientX - s.x;
    const ddy = e.clientY - s.y;
    if (!s.locked) {
      if (Math.abs(ddx) > 10 && Math.abs(ddx) > Math.abs(ddy)) s.locked = 'h';
      else if (Math.abs(ddy) > 10) s.locked = 'v';
    }
    if (s.locked === 'h') {
      setDragging(true);
      setDx(Math.max(-220, Math.min(160, ddx)));
    }
  };
  const onPointerUp = () => {
    const s = start.current;
    start.current = null;
    if (!s || s.locked !== 'h') return;
    setDragging(false);
    if (dx < -150) {
      setDx(-600);
      window.setTimeout(() => p.onDelete([m.id]), 180);
    } else if (dx < -60) setDx(-150);
    else if (dx > 80) {
      p.onToggleRead([m.id], !m.read);
      setDx(0);
    } else setDx(0);
  };

  const indicator = !m.read ? (
    <span className="unread-dot" />
  ) : m.replied ? (
    <IReplySmall size={13} className="replied-glyph" />
  ) : m.forwarded ? (
    <IFwdSmall size={13} className="replied-glyph" />
  ) : null;

  return (
    <div
      className={`row-wrap ${leaving ? 'leaving' : ''}`}
      data-row={m.id}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <div className="swipe-left" aria-hidden style={{ opacity: dx > 0 ? 1 : 0 }}>
        {m.read ? <IEnvelope size={20} /> : <IEnvelopeOpen size={20} />}
        <span>{m.read ? 'Unread' : 'Read'}</span>
      </div>
      <div className="swipe-right" aria-hidden style={{ opacity: dx < 0 ? 1 : 0 }}>
        <button
          className="sw-flag"
          onClick={() => {
            p.onFlag([m.id]);
            setDx(0);
          }}
        >
          <IFlag size={18} />
          <span>Flag</span>
        </button>
        <button className="sw-del" onClick={() => p.onDelete([m.id])}>
          <ITrash size={18} />
          <span>Delete</span>
        </button>
      </div>
      <div
        role="option"
        aria-selected={isSel}
        tabIndex={-1}
        className={`row ${asList ? 'lrow' : ''} ${isSel ? 'selected' : ''} ${selected ? 'checked' : ''} ${m.read ? 'read' : 'unread'} ${p.editMode ? 'editing' : ''}`}
        style={{ transform: dx ? `translateX(${dx}px)` : undefined, transition: dragging ? 'none' : undefined }}
        draggable={!p.isPhone}
        onDragStart={(e) => {
          const ids = p.selected.has(m.id) && p.selected.size > 1 ? [...p.selected] : [m.id];
          e.dataTransfer.setData('application/x-mail-ids', JSON.stringify(ids));
          e.dataTransfer.effectAllowed = 'move';
          const ghost = document.createElement('div');
          ghost.className = 'drag-ghost';
          ghost.textContent = ids.length > 1 ? `${ids.length} messages` : m.subject || '(No Subject)';
          document.body.appendChild(ghost);
          e.dataTransfer.setDragImage(ghost, 10, 10);
          window.setTimeout(() => ghost.remove(), 0);
        }}
        onClick={(e) => {
          if (dx) {
            setDx(0);
            return;
          }
          p.onRowClick(m, e);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          p.onContext(m, e.currentTarget);
        }}
      >
        {p.editMode && <span className={`edit-check ${selected ? 'on' : ''}`} role="checkbox" aria-checked={selected} />}
        {asList ? (
          <>
            <span className="lr-ind">{indicator}</span>
            {p.showAvatars && <SenderAvatar person={face} photo={facePhoto} size={22} />}
            <span className="lr-from">
              {vip && <IStar size={12} className="vip-glyph" />}
              {who}
            </span>
            <span className="lr-text">
              {m.folder === 'drafts' && <span className="draft-tag">Draft</span>}
              <span className="lr-subj">{m.subject || '(No Subject)'}</span>
              <span className="lr-prev">{preview(m.body)}</span>
            </span>
            <span className="lr-meta">
              {p.search.query && !p.search.folderOnly && <span className="rt-box">{p.folderNameOf(m)}</span>}
              {m.attachments?.length ? <IPaperclip size={13} /> : null}
              {m.flag && <span className={`flag-dot flag-${m.flag}`} />}
            </span>
            <span className="lr-date">{listDate(m.date)}</span>
          </>
        ) : (
          <>
            <div className="row-gutter">{indicator}</div>
            {p.showAvatars && <SenderAvatar person={face} photo={facePhoto} size={36} />}
            <div className="row-main">
              <div className="row-top">
                <span className="row-from">
                  {vip && <IStar size={12} className="vip-glyph" />}
                  {who}
                </span>
                <span className="row-meta">
                  {m.attachments?.length ? <IPaperclip size={13} /> : null}
                  {m.flag && <span className={`flag-dot flag-${m.flag}`} />}
                  <span className="row-date">{listDate(m.date)}</span>
                </span>
              </div>
              <div className="row-subject">
                {m.folder === 'drafts' && <span className="draft-tag">Draft</span>}
                {m.subject || '(No Subject)'}
              </div>
              {p.previewLines > 0 && (
                <div className="row-preview" style={{ WebkitLineClamp: p.previewLines }}>
                  {preview(m.body) || 'This message has no content.'}
                </div>
              )}
              {p.search.query && !p.search.folderOnly && <div className="row-box">{p.folderNameOf(m)}</div>}
            </div>
          </>
        )}
      </div>
      {!p.isPhone && !p.editMode && (
        <div className="hover-pills" aria-hidden>
          <button tabIndex={-1} className="hp-mark" title={m.read ? 'Mark as Unread' : 'Mark as Read'} onClick={() => p.onToggleRead([m.id], !m.read)}>
            <IMarkUnread size={13} />
          </button>
          <button tabIndex={-1} className="hp-flag" title={m.flag ? 'Unflag' : 'Flag'} onClick={() => p.onFlag([m.id])}>
            <IFlag size={12} filled />
          </button>
          <button tabIndex={-1} className="hp-del" title="Delete" onClick={() => p.onDelete([m.id])}>
            <ITrash size={13} />
          </button>
          <button tabIndex={-1} className="hp-more" title="More" onClick={(e) => p.onContext(m, e.currentTarget)}>
            <IMore size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
