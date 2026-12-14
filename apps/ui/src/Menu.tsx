import {
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { type MenuItem, menuMove, menuPosition } from './menuMath';

/** Where a menu opens, in window coordinates. */
export interface MenuAnchor {
  x: number;
  y: number;
}

const below = (el: Element): MenuAnchor => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.bottom + 2 };
};

/**
 * Opening a menu for a row: on right-click at the pointer, and on the Menu key or Shift+F10 (and
 * from a "more" button, with `toggle`) below the element. Text fields keep their own keys.
 */
export function useMenu() {
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  return {
    anchor,
    close: () => setAnchor(null),
    /** For a "more" button: open below it, or close if it is open. */
    toggle: (el: Element) => setAnchor((a) => (a ? null : below(el))),
    onContextMenu: (e: MouseEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      e.preventDefault();
      // From the keyboard the event carries no useful position, so the menu opens under the row.
      setAnchor(e.button === 2 ? { x: e.clientX, y: e.clientY } : below(e.currentTarget));
    },
    onKeyDown: (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return;
      e.preventDefault();
      setAnchor(below(e.currentTarget));
    },
  };
}

/**
 * A menu of actions in groups (docs/SPEC.md, flight list): Up, Down, Home, and End move, Enter or
 * Space picks, Esc or Tab closes and hands focus back to where it was, and a click or a turn of
 * the wheel outside closes it. It is drawn on the page itself, so the sidebar's scroll area never clips it.
 */
export function Menu<Id extends string>({
  anchor,
  label,
  groups,
  onPick,
  onClose,
  protect = false,
}: {
  /**
   * Its items are the user's alone (window control refuses them): drawn at the page's root, it is
   * not inside the protected area that opened it, so it says so itself.
   */
  protect?: boolean;
  anchor: MenuAnchor;
  label: string;
  groups: readonly MenuItem<Id>[][];
  onPick: (id: Id) => void;
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  // What had focus when the menu opened, to hand it back.
  const opener = useRef(document.activeElement);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const latestClose = useRef(onClose);
  latestClose.current = onClose;

  const items = () => [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  const finish = () => {
    onClose();
    if (opener.current instanceof HTMLElement) opener.current.focus();
  };

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    setPos(
      menuPosition(
        anchor,
        { width: el.offsetWidth, height: el.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
      ),
    );
    el.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [anchor]);

  useEffect(() => {
    const away = (e: Event) => {
      const target = e.target instanceof Element ? e.target : null;
      if (target && root.current?.contains(target)) return;
      // The button that opened it closes it itself, on its click.
      if (
        e.type === 'pointerdown' &&
        target?.closest('[aria-haspopup="menu"][aria-expanded="true"]')
      )
        return;
      latestClose.current();
    };
    const close = () => latestClose.current();
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('wheel', away, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('wheel', away, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, []);

  return createPortal(
    <div
      ref={root}
      className="menu"
      role="menu"
      aria-label={label}
      {...(protect ? { 'data-assistant-protected': '' } : {})}
      style={pos ?? { left: 0, top: 0, visibility: 'hidden' }}
      // A portal's events still reach the row that opened it in React; they stop here.
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault();
          finish();
          return;
        }
        const all = items();
        const next = menuMove(
          all.length,
          all.indexOf(document.activeElement as HTMLElement),
          e.key,
        );
        if (next === null) return;
        e.preventDefault();
        all[next]?.focus();
      }}
    >
      {groups.map((group, i) => (
        // biome-ignore lint/a11y/useSemanticElements: a group of menu items, not a form's fieldset
        <div key={group[0]?.id} role="group" className={i > 0 ? 'menu-group' : undefined}>
          {group.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              tabIndex={-1}
              title={item.title}
              {...(item.protect ? { 'data-assistant-protected': '' } : {})}
              data-tip-side="right"
              onPointerMove={(e) => e.currentTarget.focus()}
              onClick={() => {
                finish();
                onPick(item.id);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      ))}
    </div>,
    document.body,
  );
}
