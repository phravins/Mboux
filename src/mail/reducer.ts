/* Mail rules shared by the website and the Node.js server: every change to a mailbox is an Action. */
import type { AccountSummary, BoxId, FlagColor, Folder, MailState, Message, Profile, Settings } from './types';

export type Action =
  | { type: 'read'; ids: string[]; read: boolean }
  | { type: 'flag'; ids: string[]; flag: FlagColor | null }
  | { type: 'move'; ids: string[]; folder: string }
  | { type: 'destroy'; ids: string[] }
  | { type: 'upsert'; message: Message }
  | { type: 'remove'; id: string }
  | { type: 'mark'; id: string; patch: Partial<Message> }
  | { type: 'addFolder'; folder: Folder }
  | { type: 'renameFolder'; id: string; name: string }
  | { type: 'deleteFolder'; id: string }
  | { type: 'vip'; email: string }
  | { type: 'settings'; patch: Partial<Settings> }
  | { type: 'empty'; folder: string }
  | { type: 'replace'; state: MailState }
  | { type: 'profile'; patch: Partial<Profile> }
  /* Sent by the server: the connected accounts and how their sync is going. */
  | { type: 'accounts'; accounts: AccountSummary[] };

export const ACTION_TYPES = new Set<string>([
  'read', 'flag', 'move', 'destroy', 'upsert', 'remove', 'mark', 'addFolder',
  'renameFolder', 'deleteFolder', 'vip', 'settings', 'empty', 'replace', 'profile',
]); // 'accounts' only ever comes from the server

export function reducer(s: MailState, a: Action): MailState {
  const touch = (ids: string[], f: (m: Message) => Message) => {
    const set = new Set(ids);
    return { ...s, messages: s.messages.map((m) => (set.has(m.id) ? f(m) : m)) };
  };
  switch (a.type) {
    case 'read':
      return touch(a.ids, (m) => ({ ...m, read: a.read }));
    case 'flag':
      return touch(a.ids, (m) => ({ ...m, flag: a.flag }));
    case 'move':
      return touch(a.ids, (m) => (m.folder === a.folder ? m : { ...m, prevFolder: m.folder, folder: a.folder }));
    case 'destroy': {
      const set = new Set(a.ids);
      return { ...s, messages: s.messages.filter((m) => !set.has(m.id)) };
    }
    case 'upsert': {
      const exists = s.messages.some((m) => m.id === a.message.id);
      return {
        ...s,
        messages: exists ? s.messages.map((m) => (m.id === a.message.id ? a.message : m)) : [a.message, ...s.messages],
      };
    }
    case 'remove':
      return { ...s, messages: s.messages.filter((m) => m.id !== a.id) };
    case 'mark':
      return touch([a.id], (m) => ({ ...m, ...a.patch }));
    case 'addFolder':
      return s.folders.some((f) => f.id === a.folder.id) ? s : { ...s, folders: [...s.folders, a.folder] };
    case 'renameFolder':
      return { ...s, folders: s.folders.map((f) => (f.id === a.id ? { ...f, name: a.name } : f)) };
    case 'deleteFolder':
      return {
        ...s,
        folders: s.folders.filter((f) => f.id !== a.id),
        messages: s.messages.map((m) => (m.folder === a.id ? { ...m, folder: 'trash', prevFolder: 'inbox' } : m)),
      };
    case 'vip':
      return {
        ...s,
        vips: s.vips.includes(a.email) ? s.vips.filter((v) => v !== a.email) : [...s.vips, a.email],
      };
    case 'settings':
      return { ...s, settings: { ...s.settings, ...a.patch } };
    case 'empty':
      return { ...s, messages: s.messages.filter((m) => m.folder !== a.folder) };
    case 'replace':
      return a.state;
    case 'profile':
      return { ...s, profile: { ...s.profile, ...a.patch } };
    case 'accounts':
      return { ...s, accounts: a.accounts };
    default:
      return s;
  }
}

/* ---- Selectors ---- */
export function messagesIn(state: MailState, box: BoxId): Message[] {
  let list: Message[];
  if (box === 'vip') {
    const vips = new Set(state.vips);
    list = state.messages.filter((m) => m.folder === 'inbox' && vips.has(m.from.email));
  } else if (box === 'flagged') {
    list = state.messages.filter((m) => m.flag && m.folder !== 'trash' && m.folder !== 'junk');
  } else {
    list = state.messages.filter((m) => m.folder === box);
  }
  return list.sort((a, b) => b.date - a.date);
}

export function unreadIn(state: MailState, box: BoxId): number {
  if (box === 'drafts') return state.messages.filter((m) => m.folder === 'drafts').length;
  if (box === 'sent' || box === 'trash' || box === 'archive') return 0;
  return messagesIn(state, box).filter((m) => !m.read).length;
}

export const SYSTEM_BOXES: { id: BoxId; name: string }[] = [
  { id: 'inbox', name: 'Inbox' },
  { id: 'vip', name: 'VIP' },
  { id: 'flagged', name: 'Flagged' },
  { id: 'drafts', name: 'Drafts' },
  { id: 'sent', name: 'Sent' },
  { id: 'archive', name: 'Archive' },
  { id: 'junk', name: 'Junk' },
  { id: 'trash', name: 'Bin' },
];

export function boxName(state: MailState, box: BoxId): string {
  return SYSTEM_BOXES.find((b) => b.id === box)?.name ?? state.folders.find((f) => f.id === box)?.name ?? 'Mailbox';
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
