// The ask window (docs/SPEC.md, The ask window): what flights ask the user and what the Assistant
// asks their OK for, in a window over the board. Collapsed, it stays away until something new
// asks; it never opens while the user is typing into a terminal.
import type { AssistantAsk, QuestionCard } from '@fd/shared';
import { useEffect, useRef, useState } from 'react';
import { traceUi } from './uiTrace';

/** One thing waiting on the user in the window, oldest first. */
export type WaitingItem = { key: string; askedAt: number } & (
  | { kind: 'question'; card: QuestionCard }
  | { kind: 'ask'; ask: AssistantAsk }
);

/** How long after a key goes to a terminal the window waits before opening. */
export const TYPING_PAUSE_MS = 2000;

let lastTerminalKey = 0;

/** A tile calls this for every key it sends to its flight. */
export function noteTerminalKey(now = Date.now()): void {
  lastTerminalKey = now;
}

/** When a key last went to a terminal (0: never). */
export function lastTerminalKeyAt(): number {
  return lastTerminalKey;
}

/** Flights' questions and the Assistant's asks, as one list, oldest first. */
export function waitingItems(
  questions: readonly QuestionCard[],
  asks: readonly AssistantAsk[],
): WaitingItem[] {
  return [
    ...questions.map((card) => ({
      key: `q:${card.id}`,
      askedAt: card.askedAt,
      kind: 'question' as const,
      card,
    })),
    ...asks.map((ask) => ({ key: `a:${ask.id}`, askedAt: ask.askedAt, kind: 'ask' as const, ask })),
  ].sort((a, b) => a.askedAt - b.askedAt);
}

/** An item's own id, as the daemon's trace names it (a question card's, or an ask's). */
export function itemId(item: WaitingItem): string {
  return item.kind === 'question' ? item.card.id : item.ask.id;
}

/** How long to wait before opening, so a key meant for a terminal never lands in the window. */
export function typingWait(lastKeyAt: number, now: number): number {
  return Math.max(0, lastKeyAt + TYPING_PAUSE_MS - now);
}

/**
 * Whether the window is open, and the two ways the user changes that. It opens for anything the
 * user has not put away yet, once no key has gone to a terminal for TYPING_PAUSE_MS, and not while
 * `held` (another dialog is open). `collapse` puts away everything waiting now; `reopen` opens it
 * again while anything waits.
 */
export function useAskWindow(
  items: readonly WaitingItem[],
  enabled: boolean,
  held: boolean,
): { open: boolean; collapse: () => void; reopen: () => boolean } {
  const [open, setOpen] = useState(false);
  const [putAway, setPutAway] = useState<ReadonlySet<string>>(new Set());
  const [recheck, setRecheck] = useState(0);
  const firstFresh = items.find((i) => !putAway.has(i.key));
  const fresh = firstFresh !== undefined;
  // What the window last told the trace it was doing, so each state is told once (#680).
  const told = useRef('');
  const tell = (event: string, item: WaitingItem | undefined, d?: Record<string, unknown>) => {
    const key = `${event} ${item?.key ?? ''}`;
    if (told.current === key) return;
    told.current = key;
    traceUi('cards', event, item ? { cardId: itemId(item) } : {}, { waiting: items.length, ...d });
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: recheck re-runs it after a pause in typing
  useEffect(() => {
    if (!enabled || open || !fresh) return;
    if (held) {
      tell('ask window held by a dialog', firstFresh);
      return;
    }
    const wait = typingWait(lastTerminalKeyAt(), Date.now());
    if (wait === 0) {
      tell('ask window opened', firstFresh, { kind: firstFresh?.kind });
      setOpen(true);
      return;
    }
    tell('ask window waits for a pause in typing', firstFresh, { ms: wait });
    const timer = setTimeout(() => setRecheck((n) => n + 1), wait);
    return () => clearTimeout(timer);
  }, [enabled, held, open, fresh, recheck]);
  // Everything answered (here, in the sidebar, a tile, or a phone): closed, ready for the next.
  useEffect(() => {
    if (open && items.length === 0) setOpen(false);
  }, [open, items.length]);
  return {
    open: open && enabled && items.length > 0,
    collapse: () => {
      tell('ask window put away', items[0], { by: 'Answer later' });
      setPutAway(new Set(items.map((i) => i.key)));
      setOpen(false);
    },
    reopen: () => {
      if (!enabled || items.length === 0) return false;
      tell('ask window reopened', items[0]);
      setOpen(true);
      return true;
    },
  };
}
