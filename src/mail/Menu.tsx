import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ICheck } from '../Icons';

export interface MenuItem {
  label?: string;
  icon?: React.ReactNode;
  swatch?: string;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  shortcut?: string;
  onSelect?: () => void;
}

interface OpenMenu {
  items: MenuItem[];
  rect: DOMRect;
  align: 'left' | 'right';
  key: number;
}

const Ctx = createContext<(anchor: HTMLElement, items: MenuItem[], align?: 'left' | 'right') => void>(() => {});

export const useMenu = () => useContext(Ctx);

export function MenuProvider({ children, theme }: { children: React.ReactNode; theme: string }) {
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [closing, setClosing] = useState(false);
  const open = useCallback((anchor: HTMLElement, items: MenuItem[], align: 'left' | 'right' = 'left') => {
    setClosing(false);
    setMenu({ items, rect: anchor.getBoundingClientRect(), align, key: Date.now() });
  }, []);
  const close = useCallback(() => {
    setClosing(true);
    window.setTimeout(() => {
      setMenu(null);
      setClosing(false);
    }, 140);
  }, []);
  return (
    <Ctx.Provider value={open}>
      {children}
      {menu &&
        createPortal(
          <MenuView key={menu.key} menu={menu} closing={closing} onClose={close} theme={theme} />,
          document.body,
        )}
    </Ctx.Provider>
  );
}

function MenuView({ menu, closing, onClose, theme }: { menu: OpenMenu; closing: boolean; onClose: () => void; theme: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; origin: string }>({ left: -999, top: -999, origin: 'top left' });
  const [active, setActive] = useState(-1);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const r = menu.rect;
    let left = menu.align === 'right' ? r.right - w : r.left;
    let top = r.bottom + 6;
    let originY = 'top';
    if (top + h > window.innerHeight - 8) {
      top = Math.max(8, r.top - h - 6);
      originY = 'bottom';
    }
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    setPos({ left, top, origin: `${originY} ${menu.align === 'right' ? 'right' : 'left'}` });
  }, [menu]);

  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      const usable = menu.items.map((it, i) => (!it.separator && !it.disabled ? i : -1)).filter((i) => i >= 0);
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        const idx = usable.indexOf(active);
        const next = e.key === 'ArrowDown' ? usable[(idx + 1) % usable.length] : usable[(idx - 1 + usable.length) % usable.length];
        setActive(next);
      } else if (e.key === 'Enter' && active >= 0) {
        e.preventDefault();
        e.stopPropagation();
        menu.items[active].onSelect?.();
        onClose();
      }
    };
    const t = window.setTimeout(() => document.addEventListener('mousedown', down), 0);
    document.addEventListener('keydown', key, true);
    window.addEventListener('resize', onClose);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('resize', onClose);
    };
  }, [menu, onClose, active]);

  return (
    <div
      ref={ref}
      data-theme={theme}
      className={`m-menu ${closing ? 'closing' : ''}`}
      role="menu"
      style={{ left: pos.left, top: pos.top, transformOrigin: pos.origin }}
    >
      {menu.items.map((it, i) =>
        it.separator ? (
          <div key={i} className="m-menu-sep" role="separator" />
        ) : (
          <button
            key={i}
            role="menuitem"
            className={`m-menu-item ${it.danger ? 'danger' : ''} ${active === i ? 'active' : ''}`}
            disabled={it.disabled}
            onMouseEnter={() => setActive(i)}
            onClick={() => {
              it.onSelect?.();
              onClose();
            }}
          >
            <span className="m-menu-check">{it.checked && <ICheck size={13} />}</span>
            {it.swatch && <span className="m-swatch" style={{ background: it.swatch }} />}
            {it.icon && <span className="m-menu-icon">{it.icon}</span>}
            <span className="m-menu-label">{it.label}</span>
            {it.shortcut && <span className="m-menu-shortcut">{it.shortcut}</span>}
          </button>
        ),
      )}
    </div>
  );
}
