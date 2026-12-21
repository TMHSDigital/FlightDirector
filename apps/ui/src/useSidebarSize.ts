// The flight list's size (#633): its saved width and whether it is collapsed to the rail, the
// width that fits this window, the width a drag of its edge is at, and collapsing or showing it,
// as one hook, so the board hands the list one object for all of it.
import type { LayoutsState, SidebarState } from '@fd/shared';
import { useRef, useState } from 'react';
import { sidebarWidth } from './layout';
import { SIDEBAR_DEFAULT } from './Sidebar';
import { useWindowWidth } from './SidePanel';
import { useBoard } from './store';

export interface SidebarSize {
  /** Its saved state: width, and whether it is collapsed to the rail. */
  sidebar: SidebarState;
  setSidebar: (next: SidebarState) => void;
  /** The saved width may come from a wider window; what shows is the width that fits this one. */
  fitted: number;
  /** The width a drag of the sidebar's edge is at, until it ends and is saved. */
  drag: number | null;
  setDrag: (width: number | null) => void;
  /** Collapse it to the rail, or show it; `refocus` moves focus to the button that takes its place. */
  toggle: (refocus?: boolean) => void;
  /** The ref of the collapse and show buttons, which takes focus after a toggle that asked for it. */
  toggleRef: (el: HTMLButtonElement | null) => void;
}

export function useSidebarSize(patchLayouts: (patch: Partial<LayoutsState>) => void): SidebarSize {
  const sidebar = useBoard((s) => s.layouts.sidebar ?? SIDEBAR_DEFAULT);
  const fitted = sidebarWidth(sidebar.width, useWindowWidth());
  const [drag, setDrag] = useState<number | null>(null);
  const setSidebar = (next: SidebarState) => patchLayouts({ sidebar: next });
  // A click on the collapse or show button moves focus to the button that takes its place; the
  // hotkey leaves focus where it is (a terminal, usually).
  const refocus = useRef(false);
  return {
    sidebar,
    setSidebar,
    fitted,
    drag,
    setDrag,
    toggle: (refocusAfter = false) => {
      const current = useBoard.getState().layouts.sidebar ?? SIDEBAR_DEFAULT;
      refocus.current = refocusAfter;
      setSidebar({ ...current, collapsed: !current.collapsed });
    },
    toggleRef: (el) => {
      if (!el || el.closest('[hidden]') || !refocus.current) return;
      refocus.current = false;
      el.focus();
    },
  };
}
