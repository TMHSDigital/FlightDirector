// A menu's logic (Menu.tsx), kept pure so it can be tested.

/** One action in a menu, or a direct button for the same action. */
export interface MenuItem<Id extends string = string> {
  id: Id;
  label: string;
  /** What it does, as its tooltip. */
  title: string;
  /** For an on/off action shown as a button: whether it is on. */
  pressed?: boolean;
  /**
   * The user's alone (docs/SPEC.md, Assistant): marked data-assistant-protected wherever it is
   * shown, so the Assistant's window control refuses it.
   */
  protect?: boolean;
}

/** The item focus moves to for a key, or null when the key does not move it. Arrows wrap. */
export function menuMove(count: number, current: number, key: string): number | null {
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowDown':
      return (current + 1) % count;
    case 'ArrowUp':
      return current <= 0 ? count - 1 : current - 1;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

/**
 * Where a menu opens: at its anchor, moved left to stay in the window, and above the anchor when
 * there is no room below it.
 */
export function menuPosition(
  anchor: { x: number; y: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 4,
): { left: number; top: number } {
  const left = Math.max(margin, Math.min(anchor.x, viewport.width - size.width - margin));
  const fitsBelow = anchor.y + size.height + margin <= viewport.height;
  const top = fitsBelow ? anchor.y : Math.max(margin, anchor.y - size.height);
  return { left, top };
}
