import { useEffect, useRef, useState } from 'react';
import {
  IArchive,
  IDoc,
  IFlag,
  IFolder,
  IInbox,
  IJunkBox,
  ISend,
  ISidebar,
  IStar,
  ITrash,
  ISettingsDial,
  ICleanup,
  IPlusCircle,
} from '../Icons';
import { SYSTEM_BOXES, unreadIn } from './store';
import type { BoxId, MailState } from './types';
import { useMenu } from './Menu';

const ORDER: BoxId[] = ['inbox', 'vip', 'flagged', 'drafts', 'sent', 'junk', 'trash', 'archive'];

const ICONS: Record<string, React.ReactNode> = {
  inbox: <IInbox size={19} />,
  vip: <IStar size={19} className="vip-star" />,
  flagged: <IFlag size={19} />,
  drafts: <IDoc size={19} />,
  sent: <ISend size={19} />,
  archive: <IArchive size={19} />,
  junk: <IJunkBox size={19} />,
  trash: <ITrash size={19} />,
};

interface Props {
  state: MailState;
  box: BoxId;
  onSelect: (b: BoxId) => void;
  onDropMessages: (ids: string[], box: BoxId) => void;
  onAddFolder: (name: string) => void;
  onRenameFolder: (id: string, name: string) => void;
  onDeleteFolder: (id: string) => void;
  onToggleSidebar: () => void;
  onGearMenu: (anchor: HTMLElement) => void;
  onCleanup: () => void;
  showCleanup: boolean;
  onEmpty: (box: string) => void;
  onMarkAllRead: (box: BoxId) => void;
}

export default function Sidebar(p: Props) {
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const openMenu = useMenu();

  const canDrop = (id: BoxId) => id !== 'vip' && id !== 'flagged' && id !== 'drafts' && id !== 'sent';

  const dragProps = (id: BoxId) =>
    canDrop(id)
      ? {
          onDragOver: (e: React.DragEvent) => {
            if (e.dataTransfer.types.includes('application/x-mail-ids')) {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              setDropTarget(id);
            }
          },
          onDragLeave: () => setDropTarget((t) => (t === id ? null : t)),
          onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            setDropTarget(null);
            const raw = e.dataTransfer.getData('application/x-mail-ids');
            if (raw) p.onDropMessages(JSON.parse(raw), id);
          },
        }
      : {};

  const row = (id: BoxId, name: string, icon: React.ReactNode, extra?: React.ReactNode) => {
    const count = unreadIn(p.state, id);
    return (
      <li key={id}>
        <button
          className={`sb-item ${p.box === id ? 'selected' : ''} ${dropTarget === id ? 'drop' : ''}`}
          onClick={() => p.onSelect(id)}
          onContextMenu={(e) => {
            const items: { label: string; danger?: boolean; disabled?: boolean; onSelect: () => void }[] = [
              { label: 'Mark All as Read', disabled: count === 0, onSelect: () => p.onMarkAllRead(id) },
            ];
            if (id === 'trash' || id === 'junk')
              items.push({ label: id === 'trash' ? 'Empty Bin' : 'Empty Junk', danger: true, onSelect: () => p.onEmpty(id) });
            if (id.startsWith('f:')) {
              items.push({ label: 'Rename Folder', onSelect: () => setRenaming(id) });
              items.push({ label: 'Delete Folder', danger: true, onSelect: () => p.onDeleteFolder(id) });
            }
            if (items.length) {
              e.preventDefault();
              openMenu(e.currentTarget, items);
            }
          }}
          {...dragProps(id)}
        >
          <span className="sb-icon">{icon}</span>
          {renaming === id ? (
            <FolderNameInput
              initial={name}
              onDone={(v) => {
                setRenaming(null);
                if (v) p.onRenameFolder(id, v);
              }}
            />
          ) : (
            <span className="sb-name">{name}</span>
          )}
          {count > 0 && <span className="sb-count">{count}</span>}
          {extra}
        </button>
      </li>
    );
  };

  return (
    <nav className="sidebar" aria-label="Mailboxes">
      <div className="sb-toolbar icl-sbbar">
        <button className="icl-ic" aria-label="Hide sidebar" title="Hide Sidebar" onClick={p.onToggleSidebar}>
          <ISidebar size={20} />
        </button>
        <button className="icl-ic" aria-label="Mail settings" title="Settings" onClick={(e) => p.onGearMenu(e.currentTarget)}>
          <ISettingsDial size={20} />
        </button>
      </div>
      <div className="sb-scroll">
        <ul className="sb-list">
          {ORDER.filter((id) => id !== 'flagged' || p.state.messages.some((m) => m.flag && m.folder !== 'trash')).map((id) =>
            row(id, SYSTEM_BOXES.find((b) => b.id === id)!.name, ICONS[id]),
          )}
        </ul>

        <div className="sb-section icl-folders-head">
          <span className="icl-folders-title">Folders</span>
          <button className="sb-add" aria-label="New folder" title="New Folder" onClick={() => setAdding(true)}>
            <IPlusCircle size={18} />
          </button>
        </div>
        <div className="sb-folders open">
          <ul className="sb-list">
            {p.state.folders.map((f) => row(f.id, f.name, <IFolder size={19} />))}
            {adding && (
              <li>
                <div className="sb-item editing">
                  <span className="sb-icon">
                    <IFolder size={19} />
                  </span>
                  <FolderNameInput
                    initial="New Folder"
                    onDone={(v) => {
                      setAdding(false);
                      if (v) p.onAddFolder(v);
                    }}
                  />
                </div>
              </li>
            )}
          </ul>
        </div>
      </div>
      {p.showCleanup && (
      <div className="sb-footer icl-cleanup-row">
        <button className="icl-cleanup" onClick={p.onCleanup}>
          <ICleanup size={19} />
          <span>Mboux Mail Cleanup</span>
        </button>
      </div>
      )}
    </nav>
  );
}

function FolderNameInput({ initial, onDone }: { initial: string; onDone: (v: string) => void }) {
  const [v, setV] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (val: string) => {
    if (done.current) return;
    done.current = true;
    onDone(val.trim());
  };
  return (
    <input
      ref={ref}
      className="sb-input"
      value={v}
      onChange={(e) => setV(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(v);
        if (e.key === 'Escape') finish('');
      }}
      onBlur={() => finish(v)}
      aria-label="Folder name"
    />
  );
}
