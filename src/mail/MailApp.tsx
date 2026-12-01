import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '../auth/session';
import { boxName, messagesIn, resetMailData, uid, unreadIn, useMailStore, withDefaults, type Action } from './store';
import type { AccountSummary, Attachment, BoxId, FlagColor, Folder, MailState, Message, Person, Sort } from './types';
import { createSync, loadContent, loadMailbox, loadOlder, oauthUrl, reconnectAccount, searchIndex, searchServer } from '../api';
import SignIn from '../auth/SignIn';
import Sidebar from './Sidebar';
import MessageList, { Filter } from './MessageList';
import Reader from './Reader';
import Compose, { Draft } from './Compose';
import SettingsModal from './SettingsModal';
import Profile, { ProfileAvatar } from './Profile';
import { setRemoteLogos } from './SenderAvatar';
import type { Section } from './SettingsModal';
import MailCleanup from './MailCleanup';
import { EMPTY_SEARCH, searchActive, type SearchState } from './Search';
import { categoryOf } from './util';
import { MenuProvider, useMenu } from './Menu';
import { INCOMING, KNOWN_PEOPLE, seedState } from './seed';
import { displayName, quote } from './util';
import { useMailServer } from './mailserver';
import { MbouxLogo, IPlusRing, IAppGrid, IGear, IUndo, IReply, IReplyAll, IForward, IFlag, IMarkUnread, IFolderMove, IArchive, IJunkBox, ITrash, ICleanup, IViewColumns, IViewList } from '../Icons';

interface Toast {
  id: string;
  text: string;
  undo?: () => void;
  ttl: number;
  progress?: boolean;
}

function useWidth() {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return w;
}

function useSystemDark() {
  const [dark, setDark] = useState(() => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const on = () => setDark(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return dark;
}

type Store = readonly [MailState, (a: Action) => void];
export type SyncStatus = 'local' | 'syncing' | 'online' | 'offline';

/* Apply actions here now and send them to the server later (or never, if undone). */
export type Hold = (actions: Action[], ms: number) => () => void;

export default function MailApp({
  session,
  onSignOut,
  onRename,
  notice,
}: {
  session: Session;
  onSignOut: () => void;
  onRename: (name: string) => void;
  notice?: string;
}) {
  const me: Person = useMemo(() => ({ name: session.name, email: session.email }), [session]);
  const [state, rawDispatch] = useMailStore(me, !!session.token);
  const syncRef = useRef<ReturnType<typeof createSync> | null>(null);
  const [sync, setSync] = useState<SyncStatus>(session.token ? 'syncing' : 'local');
  const signOutRef = useRef(onSignOut);
  signOutRef.current = onSignOut;
  const held = useRef(new Map<number, Action[]>());
  const stateRef = useRef(state);
  stateRef.current = state;

  // With the Mboux server: load the mailbox from it, send every change, and take changes made elsewhere.
  useEffect(() => {
    const token = session.token;
    if (!token) return;
    let unsubscribe = () => {};
    let cancelled = false;
    let retry = 0;
    const s = createSync(token, (status) => {
      if (cancelled) return;
      if (status === 401) signOutRef.current();
      else setSync('offline');
    });
    syncRef.current = s;

    const load = (delay = 0) => {
      window.clearTimeout(retry);
      retry = window.setTimeout(() => {
        loadMailbox(token)
          .then((r) => {
            if (cancelled) return;
            rawDispatch({ type: 'replace', state: withDefaults(me, r.state) });
            // Changes still waiting out their undo time stay applied here.
            for (const actions of held.current.values()) actions.forEach(rawDispatch);
            setSync('online');
          })
          .catch((e) => {
            if (cancelled) return;
            if ((e as { status?: number }).status === 401) return signOutRef.current();
            setSync('offline');
            load(Math.min(30_000, Math.max(2000, delay * 2)));
          });
      }, delay);
    };

    let opened = false;
    // Accounts seen fully synced. Until then, mail streaming in is what was already in the mailbox, not new mail.
    const ready = new Set<string>();
    const noteReady = () => (stateRef.current.accounts ?? []).forEach((a) => a.status === 'online' && ready.add(a.id));
    unsubscribe = s.subscribe({
      actions: (actions) => {
        noteReady();
        const before = new Set(stateRef.current.messages.map((m) => m.id));
        const fresh: Message[] = [];
        actions.forEach((a) => {
          rawDispatch(a);
          if (a.type === 'accounts') a.accounts.forEach((x) => x.status === 'online' && ready.add(x.id));
          const m = a.type === 'upsert' ? a.message : null;
          if (m && m.folder === 'inbox' && !m.read && !before.has(m.id) && (!m.accountId || ready.has(m.accountId)) && Date.now() - m.date < 15 * 60_000)
            fresh.push(m);
        });
        if (fresh.length) window.dispatchEvent(new CustomEvent('mboux:newmail', { detail: { messages: fresh } }));
      },
      notice: (text) => window.dispatchEvent(new CustomEvent('mboux:notice', { detail: text })),
      // The first connection loads the mailbox; after a drop, load it again to catch up.
      open: () => {
        if (cancelled) return;
        if (opened) load();
        opened = true;
        setSync((x) => (x === 'offline' ? 'syncing' : x));
      },
      error: () => !cancelled && setSync('offline'),
    });
    load();

    const onHide = () => releaseAll();
    window.addEventListener('pagehide', onHide);
    return () => {
      cancelled = true;
      window.clearTimeout(retry);
      window.removeEventListener('pagehide', onHide);
      unsubscribe();
      releaseAll();
      syncRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.token, me, rawDispatch]);

  const dispatch = useCallback(
    (a: Action) => {
      rawDispatch(a);
      syncRef.current?.push(a);
    },
    [rawDispatch],
  );

  const hold = useCallback<Hold>(
    (actions, ms) => {
      actions.forEach(rawDispatch);
      if (!syncRef.current) return () => undefined; // demo: nothing to send
      const timer = window.setTimeout(() => {
        held.current.delete(timer);
        actions.forEach((a) => syncRef.current?.push(a));
      }, ms);
      held.current.set(timer, actions);
      return () => {
        window.clearTimeout(timer);
        held.current.delete(timer);
      };
    },
    [rawDispatch],
  );

  // Sends everything still waiting out its undo time, straight away.
  function releaseAll() {
    const s = syncRef.current;
    for (const [timer, actions] of held.current) {
      window.clearTimeout(timer);
      actions.forEach((a) => s?.push(a));
    }
    held.current.clear();
    return s?.flush();
  }

  const signOut = useCallback(async () => {
    await releaseAll();
    signOutRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const store = useMemo(() => [state, dispatch] as const, [state, dispatch]);

  const sysDark = useSystemDark();
  const st = state.settings;
  const theme = st.theme === 'auto' ? (sysDark ? 'dark' : 'light') : st.theme;
  return (
    <MenuProvider theme={theme}>
      <MailInner
        me={me}
        store={store}
        local={rawDispatch}
        hold={hold}
        onSignOut={() => void signOut()}
        onRename={onRename}
        theme={theme}
        sync={sync}
        token={session.token}
        notice={notice}
      />
    </MenuProvider>
  );
}

function MailInner({
  me,
  store,
  onSignOut,
  onRename,
  theme,
  sync,
  token,
  local,
  hold,
  notice,
}: {
  me: Person;
  store: Store;
  local: (a: Action) => void;
  hold: Hold;
  notice?: string;
  onSignOut: () => void;
  onRename: (name: string) => void;
  theme: string;
  sync: SyncStatus;
  token?: string;
}) {
  const [state, dispatch] = store;
  const stateRef = useRef<MailState>(state);
  stateRef.current = state;
  const openMenu = useMenu();

  const width = useWidth();
  const isPhone = width < 760;
  const isTablet = !isPhone && width < 1165;
  // List View: the message list fills the window as a table; a message opens full width.
  const listMode = !isPhone && state.settings.layout === 'list';
  const [sort, setSort] = useState<Sort>({ key: 'date', dir: 'desc' });

  // Where you were (mailbox, open message) survives a reload, like iCloud Mail's addresses.
  const saved = useMemo(() => {
    try {
      return JSON.parse(sessionStorage.getItem('mboux.view') || '{}') as { box?: BoxId; id?: string | null; pane?: 'boxes' | 'list' | 'message' };
    } catch {
      return {};
    }
  }, []);
  const [box, setBox] = useState<BoxId>(saved.box ?? 'inbox');
  const [activeId, setActiveId] = useState<string | null>(saved.id ?? null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [search, setSearch] = useState<SearchState>(EMPTY_SEARCH);
  const query = search.query;
  const searchAll = !search.folderOnly;
  const filter: Filter = search.status;
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [sidebarHidden, setSidebarHidden] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [pane, setPane] = useState<'boxes' | 'list' | 'message'>(saved.pane === 'message' && saved.id ? 'message' : 'list');
  useEffect(() => {
    try {
      sessionStorage.setItem('mboux.view', JSON.stringify({ box, id: activeId, pane }));
    } catch {
      /* ignore */
    }
  }, [box, activeId, pane]);
  const [compose, setCompose] = useState<Draft | null>(null);
  const [settingsOpen, setSettingsOpen] = useState<false | Section>(false);
  const [addingAccount, setAddingAccount] = useState(false);
  // Messages the mail server found for a search (they may not have been in the app before).
  const [serverResults, setServerResults] = useState<{ q: string; field: string; ids: Set<string> } | null>(null);
  // Messages the server's search index found for what's typed: it also looks through whole downloaded messages
  // (the list here only has their first lines), ignoring accents. Asked a moment after typing stops.
  const [indexResults, setIndexResults] = useState<{ key: string; ids: Set<string> } | null>(null);
  const indexKey = `${search.field}:${search.query.trim().toLowerCase()}`;
  useEffect(() => {
    const q = search.query.trim();
    if (!token || !q) return;
    let stale = false;
    const t = setTimeout(() => {
      searchIndex(token, q, search.field).then(
        (r) => !stale && setIndexResults({ key: indexKey, ids: new Set(r.items.map((m) => m.id)) }),
        () => {
          /* the list still filters what it has */
        },
      );
    }, 250);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [token, indexKey]);
  const [fetching, setFetching] = useState<'' | 'older' | 'search'>('');
  setRemoteLogos(state.settings.loadRemote);

  // Bin and Junk empty themselves after the time chosen in Mailbox Behaviour (sample mail only: a real
  // mail server keeps its own rules, and deleting old mail there can't be undone).
  useEffect(() => {
    if (token) return;
    const s = stateRef.current.settings;
    const now = Date.now();
    const old = stateRef.current.messages
      .filter(
        (m) =>
          (m.folder === 'trash' && s.binDays && now - m.date > s.binDays * 86400_000) ||
          (m.folder === 'junk' && s.junkDays && now - m.date > s.junkDays * 86400_000),
      )
      .map((m) => m.id);
    if (old.length) dispatch({ type: 'destroy', ids: old });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.settings.binDays, state.settings.junkDays]);

  // New mail delivered by the server while the app is open.
  useEffect(() => {
    const onMail = (e: Event) => {
      const list = (e as CustomEvent<{ messages: Message[] }>).detail.messages;
      toast(list.length === 1 ? `New message from ${displayName(list[0].from)}` : `${list.length} new messages`);
    };
    const onNotice = (e: Event) => toast((e as CustomEvent<string>).detail, { ttl: 6000 });
    window.addEventListener('mboux:newmail', onMail);
    window.addEventListener('mboux:notice', onNotice);
    if (notice) toast(notice);
    return () => {
      window.removeEventListener('mboux:newmail', onMail);
      window.removeEventListener('mboux:notice', onNotice);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [profileOpen, setProfileOpen] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [leaving, setLeaving] = useState<Set<string>>(new Set());
  const [editMode, setEditMode] = useState(false);
  const [entered, setEntered] = useState(false);
  const [navAnim, setNavAnim] = useState(false);
  const animTimer = useRef(0);
  const pulse = () => {
    setNavAnim(true);
    window.clearTimeout(animTimer.current);
    animTimer.current = window.setTimeout(() => setNavAnim(false), 520);
  };
  const go = (p: 'boxes' | 'list' | 'message') => {
    pulse();
    setPane(p);
  };

  useEffect(() => {
    const t = window.setTimeout(() => setEntered(true), 30);
    document.documentElement.style.overflow = 'hidden';
    window.scrollTo(0, 0);
    return () => {
      window.clearTimeout(t);
      document.documentElement.style.overflow = '';
    };
  }, []);

  /* ---------- toasts ---------- */
  const toast = useCallback((text: string, opts: { undo?: () => void; ttl?: number; progress?: boolean } = {}) => {
    const id = uid();
    const ttl = opts.ttl ?? 4000;
    setToasts((t) => [...t.slice(-2), { id, text, undo: opts.undo, ttl, progress: opts.progress }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), ttl);
    return id;
  }, []);
  const dropToast = (id: string) => setToasts((t) => t.filter((x) => x.id !== id));

  /* ---------- Remind Me: due messages come back to the top of the Inbox, unread ---------- */
  useEffect(() => {
    const check = () => {
      const now = Date.now();
      for (const m of stateRef.current.messages) {
        if (!m.remindAt || m.remindAt > now) continue;
        const { remindAt: _done, ...rest } = m;
        const back = m.folder === 'trash' || m.folder === 'junk' ? m.folder : 'inbox';
        dispatch({ type: 'upsert', message: { ...rest, folder: back, read: false, date: now } });
        toast(`Reminder: ${m.subject || '(No Subject)'}`, { ttl: 6000 });
      }
    };
    check();
    const t = window.setInterval(check, 20_000);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const remind = (m: Message, at: number | null) => {
    const { remindAt: _old, ...rest } = m;
    dispatch({ type: 'upsert', message: at ? { ...rest, remindAt: at } : rest });
    toast(at ? `Reminder set for ${new Date(at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : 'Reminder removed');
  };

  /* ---------- visible messages ---------- */
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list: Message[];
    if (q && searchAll) list = state.messages.filter((m) => m.folder !== 'trash').sort((a, b) => b.date - a.date);
    else list = messagesIn(state, box);
    if (q) {
      const hay = (m: Message) =>
        search.field === 'from'
          ? [m.from.name, m.from.email]
          : search.field === 'to'
            ? [...m.to, ...m.cc].map((t) => t.name + ' ' + t.email)
            : search.field === 'subject'
              ? [m.subject]
              : [m.subject, m.body, m.from.name, m.from.email, ...m.to.map((t) => t.name + ' ' + t.email)];
      const found = serverResults?.q === q && serverResults.field === search.field ? serverResults.ids : null;
      const indexed = indexResults?.key === `${search.field}:${q}` ? indexResults.ids : null;
      list = list.filter((m) => found?.has(m.id) || indexed?.has(m.id) || hay(m).some((s) => s.toLowerCase().includes(q)));
    }
    switch (filter) {
      case 'unread':
        list = list.filter((m) => !m.read);
        break;
      case 'flagged':
        list = list.filter((m) => m.flag);
        break;
      case 'attachments':
        list = list.filter((m) => m.attachments?.length);
        break;
      case 'tome':
        list = list.filter((m) => m.to.some((t) => t.email === me.email));
        break;
    }
    if (search.date !== 'any') {
      const now = new Date();
      const since =
        search.date === 'today'
          ? new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
          : Date.now() - (search.date === 'week' ? 7 : 30) * 86400_000;
      list = list.filter((m) => m.date >= since);
    }
    if (search.category !== 'all') list = list.filter((m) => categoryOf(m.from.email, m.subject) === search.category);
    if (sort.key !== 'date' || sort.dir !== 'desc') {
      const showTo = box === 'sent' || box === 'drafts';
      const val = (m: Message) =>
        sort.key === 'date'
          ? m.date
          : sort.key === 'subject'
            ? m.subject.replace(/^(re|fwd?):\s*/i, '').toLowerCase()
            : (showTo ? m.to[0]?.name || m.to[0]?.email || '' : m.from.name || m.from.email).toLowerCase();
      const dir = sort.dir === 'asc' ? 1 : -1;
      list = [...list].sort((a, b) => {
        const x = val(a);
        const y = val(b);
        const c = x < y ? -1 : x > y ? 1 : 0;
        return c ? c * dir : b.date - a.date;
      });
    }
    return list;
  }, [state, box, query, searchAll, filter, me.email, sort, search, serverResults, indexResults]);

  const active = state.messages.find((m) => m.id === activeId) ?? null;

  useEffect(() => {
    const unread = unreadIn(state, 'inbox');
    document.title = `Mboux Mail - ${boxName(state, box)}${unread ? ` (${unread} unread)` : ''}`;
  }, [state, box]);

  // Select the first message on desktop when nothing is open.
  const firstLayout = useRef(true);
  useEffect(() => {
    if (firstLayout.current) {
      firstLayout.current = false;
      return;
    }
    setPane('list');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listMode]);

  useEffect(() => {
    if (isPhone || listMode) return;
    if (!activeId && visible.length && selected.size === 0) {
      setActiveId(visible[0].id);
      if (visible[0].folder !== 'drafts' && !visible[0].read && state.settings.markReadDelay === 'immediate')
        dispatch({ type: 'read', ids: [visible[0].id], read: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box, isPhone, listMode]);

  /* ---------- selection ---------- */
  const open = (m: Message) => {
    setActiveId(m.id);
    setSelected(new Set());
    setAnchorId(m.id);
    if (!m.read && state.settings.markReadDelay === 'immediate') dispatch({ type: 'read', ids: [m.id], read: true });
    if (isPhone || listMode) {
      if (m.folder === 'drafts') {
        editDraft(m);
        return;
      }
      go('message');
    }
  };

  const selectWhere = (kind: 'all' | 'unread' | 'flagged' | 'none') => {
    if (kind === 'none') {
      setSelected(new Set());
      return;
    }
    setEditMode(true);
    setSelected(new Set(visible.filter((m) => kind === 'all' || (kind === 'unread' ? !m.read : !!m.flag)).map((m) => m.id)));
  };

  const activeIdx = visible.findIndex((m) => m.id === activeId);
  const goPrev = () => activeIdx > 0 && open(visible[activeIdx - 1]);
  const goNext = () => activeIdx >= 0 && activeIdx < visible.length - 1 && open(visible[activeIdx + 1]);

  const selectAll = () => {
    setSelected((s) => (s.size === visible.length ? new Set() : new Set(visible.map((m) => m.id))));
  };

  const onRowClick = (m: Message, e: React.MouseEvent) => {
    if (editMode) {
      setSelected((s) => {
        const n = new Set(s);
        n.has(m.id) ? n.delete(m.id) : n.add(m.id);
        return n;
      });
      return;
    }
    if (e.metaKey || e.ctrlKey) {
      setSelected((s) => {
        const n = new Set(s.size ? s : activeId ? [activeId] : []);
        n.has(m.id) ? n.delete(m.id) : n.add(m.id);
        if (n.size <= 1) {
          const only = [...n][0];
          if (only) setActiveId(only);
          return new Set();
        }
        return n;
      });
      setAnchorId(m.id);
      return;
    }
    if (e.shiftKey && (anchorId || activeId)) {
      const from = visible.findIndex((x) => x.id === (anchorId || activeId));
      const to = visible.findIndex((x) => x.id === m.id);
      if (from >= 0 && to >= 0) {
        const [a, b] = from < to ? [from, to] : [to, from];
        const ids = visible.slice(a, b + 1).map((x) => x.id);
        setSelected(new Set(ids.length > 1 ? ids : []));
        if (ids.length <= 1) setActiveId(m.id);
        return;
      }
    }
    open(m);
  };

  const chooseBox = (b: BoxId) => {
    setBox(b);
    setActiveId(null);
    setSelected(new Set());
    setSearch(EMPTY_SEARCH);
    setEditMode(false);
    if (listMode) setPane('list');
    if (drawer) pulse();
    setDrawer(false);
    if (isPhone) go('list');
  };

  /* ---------- actions ---------- */
  const nextAfter = (ids: string[]) => {
    const set = new Set(ids);
    const idx = visible.findIndex((m) => m.id === activeId);
    const rest = visible.filter((m) => !set.has(m.id));
    if (!activeId || !set.has(activeId)) return activeId;
    const after = visible.slice(idx + 1).find((m) => !set.has(m.id));
    return (after ?? rest[rest.length - 1])?.id ?? null;
  };

  const animateOut = (ids: string[], then: () => void) => {
    const removedFromView = ids.filter((id) => visible.some((m) => m.id === id));
    const next = nextAfter(ids);
    setLeaving(new Set(removedFromView));
    window.setTimeout(() => {
      then();
      setLeaving(new Set());
      setSelected(new Set());
      setEditMode(false);
      if (isPhone || (listMode && (pane !== 'message' || !next))) {
        setActiveId(listMode && pane !== 'message' ? next : null);
        if (pane === 'message') go('list');
      } else {
        setActiveId(next);
        const n = stateRef.current.messages.find((m) => m.id === next);
        if (n && !n.read && stateRef.current.settings.markReadDelay === 'immediate')
          dispatch({ type: 'read', ids: [n.id], read: true });
      }
    }, 230);
  };

  /* The change shows at once but reaches the mail server only when the Undo toast has gone,
     so undoing it just puts the messages (and folders) back here. */
  const withUndo = (text: string, actions: Action[]) => {
    const now = stateRef.current;
    const ids = new Set<string>();
    const folders: Folder[] = [];
    for (const a of actions) {
      if (a.type === 'move' || a.type === 'destroy') a.ids.forEach((id) => ids.add(id));
      if (a.type === 'deleteFolder') {
        const f = now.folders.find((x) => x.id === a.id);
        if (f) folders.push(f);
        now.messages.forEach((m) => m.folder === a.id && ids.add(m.id));
      }
    }
    const before = now.messages.filter((m) => ids.has(m.id));
    const ttl = 6000;
    const cancel = hold(actions, ttl);
    toast(text, {
      ttl,
      undo: () => {
        cancel();
        folders.forEach((f) => local({ type: 'addFolder', folder: f }));
        before.forEach((m) => local({ type: 'upsert', message: m }));
      },
    });
  };

  const move = (ids: string[], folder: string) => {
    if (!ids.length) return;
    const name = folder === 'trash' ? 'Bin' : boxName(state, folder);
    const label = ids.length > 1 ? `${ids.length} messages` : '1 message';
    animateOut(ids, () => withUndo(`${label} moved to ${name}`, [{ type: 'move', ids, folder }]));
  };

  const del = (ids: string[]) => {
    if (!ids.length) return;
    const inBin = ids.every((id) => state.messages.find((m) => m.id === id)?.folder === 'trash');
    const drafts = ids.every((id) => state.messages.find((m) => m.id === id)?.folder === 'drafts');
    if (inBin || drafts) {
      animateOut(ids, () =>
        withUndo(`${ids.length > 1 ? `${ids.length} messages` : 'Message'} deleted`, [{ type: 'destroy', ids }]),
      );
    } else move(ids, state.settings.deleteTo === 'archive' ? 'archive' : 'trash');
  };

  const archive = (ids: string[]) => move(ids, 'archive');

  const setRead = (ids: string[], read: boolean) => dispatch({ type: 'read', ids, read });

  const flag = (ids: string[], f: FlagColor | null) => {
    dispatch({ type: 'flag', ids, flag: f });
    if (box === 'flagged' && !f) setActiveId(null);
  };

  const toggleFlag = (ids: string[]) => {
    const anyUnflagged = ids.some((id) => !state.messages.find((m) => m.id === id)?.flag);
    flag(ids, anyUnflagged ? 'orange' : null);
  };

  const emptyBox = (folder: string) => {
    const count = state.messages.filter((m) => m.folder === folder).length;
    if (!count) return;
    if (!window.confirm(`Permanently delete ${count} message${count > 1 ? 's' : ''} in ${folder === 'trash' ? 'Bin' : 'Junk'}?`)) return;
    dispatch({ type: 'empty', folder });
    if (box === folder) setActiveId(null);
    toast(`${folder === 'trash' ? 'Bin' : 'Junk'} emptied`);
  };

  // Addresses you can send from: your own, extra addresses, private relay addresses and your domain.
  const accounts: AccountSummary[] = useMemo(() => state.accounts ?? [], [state.accounts]);
  // Mailboxes on this Mboux server's own mail service: their extra addresses, storage and custom domain.
  const mailServer = useMailServer(token, [state.profile, state.accounts]);
  const fromOptions = useMemo<Person[]>(() => {
    const pf = state.profile;
    const name = `${pf.firstName} ${pf.lastName}`.trim() || me.name;
    // Connected: each mail account you added, and a hosted mailbox's own extra addresses.
    if (token) {
      const own = accounts.length ? accounts.map((a) => ({ name: a.name || name, email: a.email })) : [{ name, email: me.email }];
      const extra = (mailServer?.mailboxes ?? []).flatMap((mb) =>
        mb.addresses
          .filter((x) => x.active)
          .map((x) => ({
            name: x.kind === 'relay' ? pf.hidden.find((h) => h.address === x.address)?.label || name : accounts.find((a) => a.id === mb.accountId)?.name || name,
            email: x.address,
          })),
      );
      return [...own, ...extra.filter((x) => !own.some((o) => o.email === x.email))];
    }
    return [
      { name, email: me.email },
      ...pf.aliases.filter((a) => a.enabled).map((a) => ({ name, email: a.address })),
      ...(pf.domain?.verified ? pf.domain.addresses.map((e) => ({ name, email: e })) : []),
      ...(pf.plan !== 'free' ? pf.hidden.filter((h) => h.active).map((h) => ({ name: h.label, email: h.address })) : []),
    ];
  }, [state.profile, me, token, accounts, mailServer]);

  /* ---------- compose / send ---------- */
  const sigBlock = () => (state.settings.signature.trim() ? `\n\n${state.settings.signature.trim()}` : '');

  const defaultFrom = () => fromOptions.find((o) => o.email === state.settings.defaultFrom);
  const newMessage = (to: Person[] = []) =>
    setCompose({ id: uid(), to, cc: [], bcc: [], subject: '', body: sigBlock(), attachments: [], kind: 'new', from: defaultFrom() });

  /* A message from the server arrives as a preview; replying or forwarding needs all of it. */
  const full = async (m: Message): Promise<Message> => {
    if (!token || m.bodyLoaded !== false) return m;
    try {
      const c = await loadContent(token, m.id);
      const patch: Partial<Message> = {
        body: c.body,
        html: c.html ?? undefined,
        attachments: c.attachments.map(({ url: _u, ...a }) => a),
        references: c.references,
        bodyLoaded: true,
      };
      local({ type: 'mark', id: m.id, patch });
      return { ...m, ...patch };
    } catch (e) {
      toast((e as Error).message);
      return m;
    }
  };

  // Attachments of a message on the server are sent again straight from it.
  const reuse = (m: Message, list: Attachment[] = []) =>
    list
      .filter((a) => !a.cid)
      .map((a) => (token && !a.source && a.id ? { ...a, source: { kind: 'part' as const, messageId: m.id, part: a.id } } : a));

  const reply = async (orig: Message, kind: 'reply' | 'all' | 'forward', text = '') => {
    const m = await full(orig);
    const prefix = kind === 'forward' ? 'Fwd: ' : 'Re: ';
    const subject = m.subject.replace(/^(re|fwd?):\s*/i, '');
    let to: Person[] = [];
    let cc: Person[] = [];
    if (kind === 'reply') to = m.folder === 'sent' ? m.to : [m.from];
    if (kind === 'all') {
      to = m.folder === 'sent' ? m.to : [m.from, ...m.to.filter((t) => t.email !== me.email)];
      cc = m.cc.filter((c) => c.email !== me.email);
    }
    const body =
      kind === 'forward'
        ? `${sigBlock()}\n\nBegin forwarded message:\n\nFrom: ${displayName(m.from)} <${m.from.email}>\nSubject: ${m.subject}\n\n${m.body}`
        : `${text}${sigBlock()}${state.settings.replyQuote ? quote(m.from, m.date, m.body) : ''}`;
    setCompose({
      id: uid(),
      to,
      cc,
      bcc: [],
      subject: prefix + subject,
      body,
      attachments: kind === 'forward' ? reuse(m, m.attachments) : [],
      replyToId: m.id,
      kind,
      // Reply from the address the message was sent to, when it is one of yours.
      from:
        fromOptions.find((o) => [...m.to, ...m.cc].some((x) => x.email === o.email)) ??
        fromOf(m.accountId) ??
        defaultFrom(),
    });
  };

  const fromOf = (accountId?: string) => {
    const a = accounts.find((x) => x.id === accountId);
    return a ? fromOptions.find((o) => o.email === a.email) : undefined;
  };

  const editDraft = async (orig: Message) => {
    const m = await full(orig);
    setCompose({
      id: m.id,
      to: m.to,
      cc: m.cc,
      bcc: m.bcc ?? [],
      subject: m.subject,
      body: m.body,
      attachments: reuse(m, m.attachments),
      replyToId: m.replyOf?.id,
      kind: m.replyOf?.kind === 'forward' ? 'forward' : m.replyOf ? 'reply' : 'new',
      from: fromOf(m.accountId) ?? defaultFrom(),
    });
  };

  const draftToMessage = (d: Draft, folder: string, date = Date.now()): Message => {
    const from = d.from ?? defaultFrom() ?? me;
    const account = accounts.find((a) => a.email.toLowerCase() === from.email.toLowerCase());
    return {
      id: d.id,
      folder,
      from,
      to: d.to,
      cc: d.cc,
      bcc: d.bcc,
      subject: d.subject,
      body: d.body,
      date,
      read: true,
      flag: null,
      attachments: d.attachments,
      ...(account ? { accountId: account.id } : {}),
      ...(d.replyToId ? { replyOf: { id: d.replyToId, kind: d.kind === 'forward' ? ('forward' as const) : ('reply' as const) } } : {}),
    };
  };

  const saveDraft = useCallback(
    (d: Draft) => {
      dispatch({ type: 'upsert', message: draftToMessage(d, 'drafts') });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [me],
  );

  const discard = (d: Draft) => {
    if (stateRef.current.messages.some((m) => m.id === d.id && m.folder === 'drafts')) dispatch({ type: 'remove', id: d.id });
  };

  const receive = useCallback(
    (from: Person, subject: string, body: string) => {
      const msg: Message = {
        id: uid(),
        folder: 'inbox',
        from,
        to: [me],
        cc: [],
        subject,
        body,
        date: Date.now(),
        read: false,
        flag: null,
      };
      const pf = stateRef.current.profile;
      const sender = from.email.toLowerCase();
      if (pf.blocked.some((b) => sender === b || (b.startsWith('@') && sender.endsWith(b)))) {
        dispatch({ type: 'upsert', message: { ...msg, folder: 'trash', read: true } });
        return; // blocked senders go straight to the Bin, silently
      }
      for (const r of pf.rules) {
        const hay = (r.field === 'from' ? `${from.name} ${from.email}` : r.field === 'subject' ? subject : me.email).toLowerCase();
        if (!r.contains.trim() || !hay.includes(r.contains.trim().toLowerCase())) continue;
        if (r.action === 'move' && r.folder) msg.folder = r.folder;
        if (r.action === 'trash') msg.folder = 'trash';
        if (r.action === 'read') msg.read = true;
        if (r.action === 'flag') msg.flag = 'orange';
        break;
      }
      dispatch({ type: 'upsert', message: msg });
      toast(
        msg.folder === 'inbox'
          ? `New message from ${displayName(from)}${pf.forwarding.enabled && pf.forwarding.to ? ` ? forwarded to ${pf.forwarding.to}` : ''}`
          : `New message from ${displayName(from)} filed in ${boxName(stateRef.current, msg.folder)}`,
      );
      const s = stateRef.current.settings;
      if (s.autoReply && from.email !== me.email) {
        dispatch({
          type: 'upsert',
          message: { ...msg, id: uid(), folder: 'sent', from: me, to: [from], subject: `Re: ${subject}`, body: s.autoReplyText, read: true },
        });
      }
    },
    [me, toast],
  );

  const deliver = (d: Draft) => {
    const sent = draftToMessage({ ...d, id: uid() }, 'sent');
    if (token) {
      // The server sends it, then marks the original replied or forwarded. The draft goes after the
      // message is queued, so attachments kept from the draft can still be read.
      dispatch({ type: 'upsert', message: { ...sent, delivery: 'Sending…' } });
      dispatch({ type: 'remove', id: d.id });
      return;
    }
    dispatch({ type: 'remove', id: d.id });
    dispatch({ type: 'upsert', message: sent });
    if (d.replyToId) {
      if (d.kind === 'forward') dispatch({ type: 'mark', id: d.replyToId, patch: { forwarded: true } });
      else dispatch({ type: 'mark', id: d.replyToId, patch: { replied: true } });
    }
    const all = [...d.to, ...d.cc, ...d.bcc];
    if (!token && all.some((p) => p.email === me.email)) {
      window.setTimeout(() => receive({ ...me }, d.subject || '(No Subject)', d.body), 1200);
    }
    const friend = all.find((p) => KNOWN_PEOPLE.some((k) => k.email === p.email));
    if (friend) {
      window.setTimeout(
        () =>
          receive(
            KNOWN_PEOPLE.find((k) => k.email === friend.email) ?? friend,
            `Re: ${d.subject.replace(/^re:\s*/i, '') || 'your message'}`,
            `Thanks for your message – got it! I'll get back to you properly soon.\n\n${displayName(friend)}${quote(me, Date.now(), d.body.trim())}`,
          ),
        9000,
      );
    }
  };

  const send = (d: Draft) => {
    setCompose(null);
    const secs = state.settings.undoSeconds;
    if (!secs) {
      deliver(d);
      toast('Message sent');
      return;
    }
    // Out of sight while the Undo Send timer runs; with a mail server the draft itself stays until the message is queued.
    (token ? local : dispatch)({ type: 'remove', id: d.id });
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (!cancelled) deliver(d);
    }, secs * 1000);
    toast('Sending…', {
      ttl: secs * 1000,
      progress: true,
      undo: () => {
        cancelled = true;
        window.clearTimeout(timer);
        setCompose({ ...d });
      },
    });
  };

  /* ---------- simulated incoming mail ---------- */
  useEffect(() => {
    if (token) return;
    let i = 0;
    const t = window.setInterval(() => {
      if (i >= INCOMING.length) return;
      const item = INCOMING[i++];
      receive(item.from, item.subject, item.body);
    }, 90_000);
    return () => window.clearInterval(t);
  }, [receive, token]);

  /* ---------- keyboard ---------- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (compose || settingsOpen) return;
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const ids = selected.size ? [...selected] : activeId ? [activeId] : [];
      const idx = visible.findIndex((m) => m.id === activeId);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = visible[Math.max(0, Math.min(visible.length - 1, idx + (e.key === 'ArrowDown' ? 1 : -1)))];
        if (n) {
          if (e.shiftKey) {
            setSelected((s) => new Set([...(s.size ? s : activeId ? [activeId] : []), n.id]));
            setActiveId(n.id);
          } else open(n);
          document.querySelector(`[data-row="${n.id}"]`)?.scrollIntoView({ block: 'nearest' });
        }
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && ids.length) {
        e.preventDefault();
        del(ids);
      } else if (e.key === 'Escape') {
        setSelected(new Set());
        setEditMode(false);
        if (listMode && pane === 'message') go('list');
      } else if (e.key === 'Enter' && listMode && pane === 'list' && active) {
        e.preventDefault();
        open(active);
      } else if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
        e.preventDefault();
        setEditMode(true);
        setSelected(new Set(visible.map((m) => m.id)));
      } else if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      } else if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        newMessage();
      } else if (active && !selected.size && (e.key === 'r' || e.key === 'a' || e.key === 'f')) {
        e.preventDefault();
        reply(active, e.key === 'r' ? 'reply' : e.key === 'a' ? 'all' : 'forward');
      } else if (e.key === 'u' && ids.length) {
        const m = state.messages.find((x) => x.id === ids[0]);
        setRead(ids, !m?.read);
      } else if (e.key === 'l' && ids.length) {
        toggleFlag(ids);
      } else if (e.key === 'e' && ids.length) {
        archive(ids);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  /* ---------- menus ---------- */
  const rowContext = (m: Message, anchor: HTMLElement) => {
    const ids = selected.has(m.id) && selected.size > 1 ? [...selected] : [m.id];
    const many = ids.length > 1;
    openMenu(anchor, [
      { label: 'Reply', icon: <IReply size={15} />, onSelect: () => reply(m, 'reply'), disabled: many },
      { label: 'Reply All', icon: <IReplyAll size={15} />, onSelect: () => reply(m, 'all'), disabled: many },
      { label: 'Forward', icon: <IForward size={15} />, onSelect: () => reply(m, 'forward'), disabled: many },
      { separator: true },
      { label: m.flag ? 'Unflag' : 'Flag', icon: <IFlag size={15} />, onSelect: () => flag(ids, m.flag ? null : 'orange') },
      { label: m.read ? 'Mark as Unread' : 'Mark as Read', icon: <IMarkUnread size={15} />, onSelect: () => setRead(ids, !m.read) },
      { separator: true },
      { label: 'Move Message…', icon: <IFolderMove size={15} />, onSelect: () => window.setTimeout(() => moveMenu(anchor, ids), 160) },
      { label: 'Archive', icon: <IArchive size={15} />, onSelect: () => archive(ids) },
      m.folder === 'junk'
        ? { label: 'Not Junk', icon: <IJunkBox size={15} />, onSelect: () => move(ids, 'inbox') }
        : { label: 'Move to Junk', icon: <IJunkBox size={15} />, onSelect: () => move(ids, 'junk') },
      { separator: true },
      { label: 'Delete', icon: <ITrash size={15} />, danger: true, onSelect: () => del(ids) },
    ]);
  };

  const gearMenu = (anchor: HTMLElement) =>
    openMenu(anchor, [
      { label: `${me.name} — ${me.email}`, disabled: true },
      { label: 'Account Settings', onSelect: () => setProfileOpen(true) },
      { separator: true },
      { label: 'Mail Settings…', icon: <IGear size={15} />, onSelect: () => setSettingsOpen('account') },
      { label: 'Mail Cleanup', icon: <ICleanup size={15} />, onSelect: () => setCleanupOpen(true) },
      { separator: true },
      { label: 'Column View', icon: <IViewColumns size={15} />, checked: state.settings.layout === 'columns', onSelect: () => setLayout('columns') },
      { label: 'List View', icon: <IViewList size={15} />, checked: state.settings.layout === 'list', onSelect: () => setLayout('list') },
      { separator: true },
      { label: 'Sign Out', onSelect: onSignOut },
    ]);

  const appMenu = (anchor: HTMLElement) =>
    openMenu(
      anchor,
      [
        { label: `${me.name} — ${me.email}`, disabled: true },
        { label: 'Account Settings', onSelect: () => setProfileOpen(true) },
        { separator: true },
        { label: 'Mail Settings', icon: <IGear size={15} />, onSelect: () => setSettingsOpen('account') },
        { label: 'Keyboard: N new · R reply · Del bin', disabled: true },
        { separator: true },
        { label: 'Sign Out', onSelect: onSignOut },
      ],
      'right',
    );

  const folderNameOf = (m: Message) => boxName(state, m.folder);

  const moveMenu = (anchor: HTMLElement, ids: string[]) =>
    openMenu(
      anchor,
      [
        { id: 'inbox', name: 'Inbox' },
        { id: 'archive', name: 'Archive' },
        { id: 'junk', name: 'Junk' },
        { id: 'trash', name: 'Bin' },
        ...state.folders,
      ].map((f) => ({ label: f.name, disabled: !ids.length, onSelect: () => move(ids, f.id) })),
    );

  const markMenu = (anchor: HTMLElement, ids: string[]) =>
    openMenu(anchor, [
      { label: 'Mark as Read', disabled: !ids.length, onSelect: () => setRead(ids, true) },
      { label: 'Mark as Unread', disabled: !ids.length, onSelect: () => setRead(ids, false) },
      { separator: true },
      { label: 'Flag', disabled: !ids.length, onSelect: () => flag(ids, 'orange') },
      { label: 'Clear Flag', disabled: !ids.length, onSelect: () => flag(ids, null) },
      { separator: true },
      { label: 'Move to Junk', disabled: !ids.length, onSelect: () => move(ids, 'junk') },
    ]);

  const setLayout = (layout: 'columns' | 'list') => {
    if (layout === state.settings.layout) return;
    dispatch({ type: 'settings', patch: { layout } });
    toast(layout === 'list' ? 'List View' : 'Column View');
  };

  const sidebarShown = isPhone ? true : isTablet ? drawer : !sidebarHidden;
  const rootClass = [
    'mail-root',
    entered ? 'entered' : '',
    navAnim ? 'nav-anim' : '',
    isPhone ? `phone pane-${pane}` : '',
    listMode ? `list-mode pane-${pane}` : '',
    editMode ? 'selecting' : '',
    isTablet ? 'tablet' : '',
    !isPhone && !isTablet && sidebarHidden ? 'sb-hidden' : '',
    isTablet && drawer ? 'drawer-open' : '',
  ].join(' ');


  /* ---------- connected: older mail, searching the server, accounts that need attention ---------- */
  const q = query.trim().toLowerCase();
  const fetchOlder = async () => {
    if (!token || fetching) return;
    setFetching('older');
    try {
      const r = await loadOlder(token, box);
      if (!r.added) toast('No older messages');
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setFetching('');
    }
  };
  const searchOnServer = async () => {
    if (!token || !q || fetching) return;
    setFetching('search');
    try {
      const r = await searchServer(token, query.trim(), search.field);
      r.items.forEach((m) => local({ type: 'upsert', message: m }));
      setServerResults({ q, field: search.field, ids: new Set(r.items.map((m) => m.id)) });
      if (!r.items.length) toast('Nothing more found on the mail server');
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setFetching('');
    }
  };
  const listFooter = !token ? undefined : q ? (
    serverResults?.q === q && serverResults.field === search.field ? undefined : (
      <div className="list-more">
        <button onClick={() => void searchOnServer()} disabled={!!fetching}>
          {fetching === 'search' ? 'Searching…' : 'Search on Server'}
        </button>
      </div>
    )
  ) : box === 'vip' || box === 'flagged' ? undefined : (
    <div className="list-more">
      <button onClick={() => void fetchOlder()} disabled={!!fetching}>
        {fetching === 'older' ? 'Loading…' : 'Load Older Messages'}
      </button>
    </div>
  );

  const troubled = accounts.filter((a) => a.status === 'error' || a.status === 'reauth');
  const fixAccount = async (a: AccountSummary) => {
    if (!token) return;
    if (a.status === 'reauth') {
      if (a.provider === 'google' || a.provider === 'microsoft') window.location.href = oauthUrl(a.provider, { hint: a.email, token });
      else setSettingsOpen('account');
      return;
    }
    try {
      await reconnectAccount(token, a.id);
      toast(`Reconnecting ${a.email}…`);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const listBanner = troubled.length ? (
    <div className="acct-banner" role="status">
      <span>
        {troubled.length === 1
          ? troubled[0].status === 'reauth'
            ? `Sign in to ${troubled[0].email} again to keep getting mail.`
            : `Can’t connect to ${troubled[0].email}.`
          : `${troubled.length} accounts need attention.`}
      </span>
      {troubled.length === 1 ? (
        <button onClick={() => void fixAccount(troubled[0])}>{troubled[0].status === 'reauth' ? 'Sign In' : 'Retry'}</button>
      ) : (
        <button onClick={() => setSettingsOpen('account')}>Show</button>
      )}
    </div>
  ) : undefined;

  const people = useMemo(() => {
    const seen = new Map<string, Person>();
    if (!token) for (const p of KNOWN_PEOPLE) seen.set(p.email, p);
    for (const c of state.profile.contacts ?? []) if (c.email) seen.set(c.email, { name: `${c.first} ${c.last}`.trim(), email: c.email });
    for (const m of state.messages) for (const p of [m.from, ...m.to, ...m.cc]) if (p.email !== me.email && !seen.has(p.email)) seen.set(p.email, p);
    return [...seen.values()];
  }, [state.messages, state.profile.contacts, me.email, token]);

  return (
    <div className="mail-shell" data-theme={theme}>
      <header className="icl-appbar">
        <span className="iab-brand">
          <MbouxLogo size={20} />
          <span className="iab-name">Mboux</span>
          <span className="iab-app">Mail</span>
        </span>
        <span className="iab-right">
          <button className="iab-btn" aria-label="New message" title="New Message" onClick={() => newMessage()}>
            <IPlusRing size={21} />
          </button>
          <button
            className="iab-btn"
            aria-label="Apps"
            title="Apps"
            onClick={(e) =>
              openMenu(
                e.currentTarget,
                [
                  { label: 'Mail', checked: true, onSelect: () => setProfileOpen(false) },
                  { label: 'Account', onSelect: () => setProfileOpen(true) },
                  { label: 'Mail Settings', onSelect: () => setSettingsOpen('account') },
                  { label: 'Mail Cleanup', onSelect: () => setCleanupOpen(true) },
                ],
                'right',
              )
            }
          >
            <IAppGrid size={19} />
          </button>
          <button
            className="iab-avatar"
            aria-label="Account"
            title={`${me.name} (${me.email})`}
            onClick={(e) =>
              openMenu(
                e.currentTarget,
                [
                  { label: `${me.name}`, disabled: true },
                  { label: me.email, disabled: true },
                  { separator: true },
                  { label: 'Account Settings', onSelect: () => setProfileOpen(true) },
                  { label: 'Mail Settings', onSelect: () => setSettingsOpen('account') },
                  { separator: true },
                  { label: 'Sign Out', onSelect: onSignOut },
                ],
                'right',
              )
            }
          >
            <ProfileAvatar profile={state.profile} me={me} size={28} />
          </button>
        </span>
      </header>
    <div className={rootClass} data-theme={theme}>
      {isTablet && (
        <div
          className="drawer-scrim"
          onClick={() => {
            pulse();
            setDrawer(false);
          }}
        />
      )}
      <div className="col-sidebar" aria-hidden={!sidebarShown}>
        <Sidebar
          state={state}
          box={box}
          onSelect={chooseBox}
          onDropMessages={(ids, b) => move(ids, b)}
          onAddFolder={(name) => {
            const id = `f:${uid()}`;
            const acc = accounts.find((a) => a.email === state.settings.defaultFrom) ?? accounts[0];
            dispatch({ type: 'addFolder', folder: { id, name, ...(acc ? { accountId: acc.id } : {}) } });
            toast(`Folder “${name}” created`);
          }}
          onRenameFolder={(id, name) => dispatch({ type: 'renameFolder', id, name })}
          onDeleteFolder={(id) => {
            const f = state.folders.find((x) => x.id === id);
            if (!f || !window.confirm(`Delete the folder “${f.name}”? Its messages will move to the Bin.`)) return;
            const inside = state.messages.filter((m) => m.folder === id).map((m) => m.id);
            withUndo(`Folder “${f.name}” deleted`, [
              ...(token && inside.length ? [{ type: 'move' as const, ids: inside, folder: 'trash' }] : []),
              { type: 'deleteFolder', id },
            ]);
            if (box === id) chooseBox('inbox');
          }}
          onToggleSidebar={() => {
            pulse();
            if (isTablet) setDrawer(false);
            else setSidebarHidden(true);
          }}
          onGearMenu={gearMenu}
          onCleanup={() => setCleanupOpen(true)}
          showCleanup={state.settings.showCleanup}
          onEmpty={emptyBox}
          onMarkAllRead={(b) => {
            const ids = messagesIn(stateRef.current, b).filter((m) => !m.read).map((m) => m.id);
            if (!ids.length) return;
            dispatch({ type: 'read', ids, read: true });
            toast(`${ids.length} message${ids.length > 1 ? 's' : ''} marked as read`);
          }}
        />
      </div>
      <div className="col-list">
        <MessageList
          title={query && searchAll ? 'Search' : boxName(state, box)}
          box={box}
          boxName={boxName(state, box)}
          messages={visible}
          totalCount={messagesIn(state, box).length}
          unread={unreadIn(state, box)}
          activeId={isPhone && pane !== 'message' ? null : activeId}
          selected={selected}
          leaving={leaving}
          vips={state.vips}
          previewLines={state.settings.preview}
          search={search}
          onSearch={setSearch}
          recent={state.profile.recentSearches ?? []}
          onRecent={(r) => dispatch({ type: 'profile', patch: { recentSearches: r } })}
          sidebarHidden={isTablet ? true : sidebarHidden}
          isPhone={isPhone}
          layout={isPhone ? 'columns' : state.settings.layout}
          onLayout={setLayout}
          sort={sort}
          onSort={setSort}
          onRowClick={onRowClick}
          onCompose={() => newMessage()}
          onShowSidebar={() => {
            pulse();
            if (isTablet) setDrawer(true);
            else setSidebarHidden(false);
          }}
          onBack={() => go('boxes')}
          onDelete={del}
          onArchive={archive}
          onJunk={(ids) => move(ids, 'junk')}
          onToggleRead={setRead}
          onFlag={toggleFlag}
          onEmpty={box === 'trash' || box === 'junk' ? () => emptyBox(box as string) : undefined}
          onContext={rowContext}
          folderNameOf={folderNameOf}
          editMode={editMode}
          onEditMode={(v) => {
            setEditMode(v);
            setSelected(new Set());
          }}
          onSelectWhere={selectWhere}
          onMoveMenu={moveMenu}
          onMarkMenu={markMenu}
          sync={sync}
          showAvatars={state.settings.showAvatars}
          me={me}
          myPhoto={state.profile.photo}
          showCategories={state.settings.categories && box === 'inbox'}
          footer={listFooter}
          banner={listBanner}
        />
      </div>
      <div className="col-reader">
        <Reader
          token={token}
          onContent={(id, patch) => local({ type: 'mark', id, patch })}
          state={state}
          message={active}
          selectedCount={selected.size}
          selectedIds={[...selected]}
          isPhone={isPhone}
          mode={listMode ? 'list' : 'columns'}
          showBack={isPhone || listMode}
          backLabel={boxName(state, box)}
          me={me}
          myName={`${state.profile.firstName} ${state.profile.lastName}`.trim() || me.name}
          hasPrev={activeIdx > 0}
          hasNext={activeIdx >= 0 && activeIdx < visible.length - 1}
          onPrev={goPrev}
          onNext={goNext}
          onCompose={() => newMessage()}
          onBack={() => go('list')}
          onArchive={archive}
          onDelete={del}
          onJunk={(ids) => move(ids, 'junk')}
          onMove={move}
          onFlag={flag}
          onRead={(ids, read) => {
            setRead(ids, read);
            if (!read && (isPhone || listMode)) go('list');
          }}
          onReply={reply}
          onSmartReply={(m, text) => reply(m, 'reply', text)}
          onRemind={remind}
          onEditDraft={editDraft}
          onToggleVip={(email) => {
            const was = state.vips.includes(email);
            dispatch({ type: 'vip', email });
            toast(was ? 'Removed from VIP' : 'Added to VIP');
          }}
          onToast={(t) => toast(t)}
          onBlock={(email) => {
            const pf = stateRef.current.profile;
            const was = pf.blocked.includes(email);
            dispatch({ type: 'profile', patch: { blocked: was ? pf.blocked.filter((b) => b !== email) : [...pf.blocked, email] } });
            toast(was ? `${email} unblocked` : `${email} blocked. New mail from them goes to the Bin`);
          }}
          onSaveContact={(c, vip) => {
            const pf = stateRef.current.profile;
            const exists = pf.contacts.some((x) => x.email === c.email);
            dispatch({ type: 'profile', patch: { contacts: exists ? pf.contacts.map((x) => (x.email === c.email ? c : x)) : [...pf.contacts, c] } });
            if (vip !== stateRef.current.vips.includes(c.email)) dispatch({ type: 'vip', email: c.email });
            toast(exists ? 'Contact saved' : `${`${c.first} ${c.last}`.trim() || c.email} added to contacts`);
          }}
          onRemoveContact={(email) => {
            const pf = stateRef.current.profile;
            dispatch({ type: 'profile', patch: { contacts: pf.contacts.filter((x) => x.email !== email.toLowerCase()) } });
            toast('Contact removed');
          }}
          search={
            listMode && pane === 'message'
              ? {
                  value: search,
                  onChange: (s) => {
                    setSearch(s);
                    if (searchActive(s)) go('list');
                  },
                  boxName: boxName(state, box),
                  recent: state.profile.recentSearches ?? [],
                  onRecent: (r) => dispatch({ type: 'profile', patch: { recentSearches: r } }),
                }
              : undefined
          }
        />
      </div>

      {compose && (
        <Compose
          key={compose.id + (compose.kind ?? '')}
          draft={compose}
          token={token}
          me={me}
          people={people}
          fromOptions={fromOptions}
          onSend={send}
          onSaveDraft={saveDraft}
          onDiscard={discard}
          onClose={() => setCompose(null)}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          initial={settingsOpen}
          fromOptions={fromOptions}
          onOpenCleanup={() => {
            setSettingsOpen(false);
            setCleanupOpen(true);
          }}
          onToast={(x) => toast(x)}
          onImport={(msgs, folder, newName) => {
            let dest = folder;
            if (newName) {
              const existing = stateRef.current.folders.find((f) => f.name === newName);
              dest = existing?.id ?? `f:${uid()}`;
              if (!existing) dispatch({ type: 'addFolder', folder: { id: dest, name: newName } });
            }
            msgs.forEach((m) => dispatch({ type: 'upsert', message: { ...m, folder: dest } }));
            toast(`${msgs.length} message${msgs.length > 1 ? 's' : ''} imported`);
          }}
          settings={state.settings}
          account={me}
          vips={state.vips}
          onChange={(patch) => dispatch({ type: 'settings', patch })}
          onRemoveVip={(email) => dispatch({ type: 'vip', email })}
          token={token}
          accounts={accounts}
          hosted={!!mailServer?.mailboxes.length}
          onAddAccount={() => {
            setSettingsOpen(false);
            setAddingAccount(true);
          }}
          onReset={
            token
              ? undefined
              : () => {
                  resetMailData(me.email);
                  dispatch({ type: 'replace', state: seedState(me) });
                  setActiveId(null);
                  setBox('inbox');
                  toast('Sample mail restored');
                }
          }
          onSignOut={onSignOut}
          onClose={() => setSettingsOpen(false)}
          profile={state.profile}
          folders={state.folders}
          onProfile={(patch) => dispatch({ type: 'profile', patch })}
          onOpenProfile={() => {
            setSettingsOpen(false);
            setProfileOpen(true);
          }}
        />
      )}

      {cleanupOpen && (
        <MailCleanup
          state={state}
          me={me}
          onArchive={(ids) => {
            dispatch({ type: 'move', ids, folder: 'archive' });
            toast(`${ids.length} message${ids.length > 1 ? 's' : ''} archived`);
          }}
          onDelete={(ids) => {
            withUndo(`${ids.length} message${ids.length > 1 ? 's' : ''} moved to Bin`, [{ type: 'move', ids, folder: 'trash' }]);
          }}
          onUnsubscribe={(email, ids) => {
            const pf = stateRef.current.profile;
            if (!pf.blocked.includes(email)) dispatch({ type: 'profile', patch: { blocked: [...pf.blocked, email] } });
            dispatch({ type: 'move', ids, folder: 'trash' });
            toast(`Unsubscribed from ${email}`);
          }}
          onClose={() => setCleanupOpen(false)}
        />
      )}

      {profileOpen && (
        <Profile
          state={state}
          me={me}
          token={token}
          mailServer={mailServer}
          onPatch={(patch) => dispatch({ type: 'profile', patch })}
          onRename={onRename}
          onClose={() => setProfileOpen(false)}
          onSignOut={onSignOut}
          onToast={(t) => toast(t)}
          onOpenSettings={() => setSettingsOpen('account')}
          onOpenAccounts={() => {
            setProfileOpen(false);
            setSettingsOpen('account');
          }}
        />
      )}

      {addingAccount && token && (
        <SignIn
          mode="add"
          token={token}
          onCancel={() => setAddingAccount(false)}
          onAdded={(a) => {
            setAddingAccount(false);
            toast(`${a.email} added. Its mail is on the way`);
          }}
        />
      )}

      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="toast">
            {t.progress && <span className="toast-progress" style={{ animationDuration: `${t.ttl}ms` }} />}
            <span className="toast-text">{t.text}</span>
            {t.undo && (
              <button
                className="toast-undo"
                onClick={() => {
                  t.undo!();
                  dropToast(t.id);
                }}
              >
                <IUndo size={14} />
                {t.progress ? 'Undo Send' : 'Undo'}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
    </div>
  );
}
