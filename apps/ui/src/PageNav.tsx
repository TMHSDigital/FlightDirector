import { type KeyboardEvent, useLayoutEffect, useRef } from 'react';
import { driving } from './assistantDrive';

/**
 * For a paged dialog's box of pages: each page that comes to show opens at its top (#673), not
 * where it was last left. Give the result to the box as its ref.
 */
export function usePageTop<Id extends string>(page: Id) {
  const box = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs again each time the page changes
  useLayoutEffect(() => {
    box.current?.querySelector<HTMLElement>(':scope > section:not([hidden])')?.scrollTo?.(0, 0);
  }, [page]);
  return box;
}

/**
 * The pages of a paged dialog (the guide, Settings) as a list down its left side: one page shows
 * at a time. A vertical tab list: click a page, or Up, Down, Home, and End on the list. With
 * `across`, the tabs of one group of Settings in a line above the page, with Left and Right.
 */
export function PageNav<Id extends string>({
  label,
  idPrefix,
  pages,
  current,
  onPick,
  across = false,
}: {
  /** What the pages are, for screen readers: "Topics", "Settings sections". */
  label: string;
  /** The prefix of each page's panel id, so a tab names the panel it shows. */
  idPrefix: string;
  /** `protect`: window control may not click it (a page that is the user's alone). */
  pages: readonly { id: Id; label: string; protect?: boolean }[];
  current: Id;
  onPick: (id: Id) => void;
  across?: boolean;
}) {
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const at = pages.findIndex((p) => p.id === current);
    const next =
      e.key === (across ? 'ArrowRight' : 'ArrowDown')
        ? Math.min(at + 1, pages.length - 1)
        : e.key === (across ? 'ArrowLeft' : 'ArrowUp')
          ? Math.max(at - 1, 0)
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? pages.length - 1
              : null;
    const page = next === null ? undefined : pages[next];
    if (!page) return;
    e.preventDefault();
    // A key on the tab beside it would open what a click may not (window control).
    if (page.protect && driving()) return;
    onPick(page.id);
    e.currentTarget.querySelector<HTMLElement>(`[data-page="${page.id}"]`)?.focus();
  };
  return (
    <div
      className={across ? 'page-tabs' : 'page-nav'}
      role="tablist"
      aria-orientation={across ? 'horizontal' : 'vertical'}
      aria-label={label}
      onKeyDown={onKeyDown}
    >
      {pages.map((p) => (
        <button
          key={p.id}
          type="button"
          role="tab"
          className="page-tab"
          data-page={p.id}
          {...(p.protect ? { 'data-assistant-protected': '' } : {})}
          aria-selected={p.id === current}
          aria-controls={`${idPrefix}${p.id}`}
          tabIndex={p.id === current ? 0 : -1}
          onClick={() => onPick(p.id)}
        >
          {p.label}
        </button>
      ))}
    </div>
  );
}
