// Waiting on you in the flight list (#770): one line for each thing that waits, which opens the
// view on it, or one line in all while the view shows them. On a phone the list has the cards
// themselves (SidebarPermissions).
import { useMemo } from 'react';
import { Lapsed } from './FlightListSidebar';
import { PROTECTED_MARK } from './handsOff';
import { useTraceShown } from './QuestionCards';
import { useBoard } from './store';
import { shortElapsed, useNow } from './time';
import { useUsersAlone } from './usersAlone';
import type { QueueItem } from './waitingQueue';

export function WaitingLines({
  items,
  open,
  max,
  hotkey,
  onOpen,
  onClose,
  onShow,
  onDismiss,
}: {
  items: readonly QueueItem[];
  /** The view is open: it shows what waits, so the list only says how many. */
  open: boolean;
  /** How many lines at most; the rest are counted in one more. */
  max: number;
  hotkey: string;
  /** Open the view, on one of them or on the first. */
  onOpen: (key: string | null) => void;
  onClose: () => void;
  onShow: (flightId: string) => void;
  /** The user has read that a call was not run (#705). */
  onDismiss: (flightId: string) => void;
}) {
  const now = useNow(10_000);
  const flights = useBoard((s) => s.flights);
  const alone = useUsersAlone();
  useTraceShown(
    useMemo(() => items.flatMap((i) => (i.kind === 'question' ? [i.card] : [])), [items]),
  );
  const lapsed = flights.filter((f) => f.lapsed);
  if (items.length === 0 && lapsed.length === 0 && !open) return null;
  const shown = open ? [] : items.slice(0, max);
  return (
    <section className="waiting-lines" aria-label="Waiting on you">
      {(items.length > 0 || open) && (
        <button
          type="button"
          className="waiting-head"
          aria-expanded={open}
          title={
            open
              ? `Back to the board as it was (Esc or ${hotkey})`
              : `Show what waits on you, one at a time, in the middle of the board (${hotkey})`
          }
          onClick={() => (open ? onClose() : onOpen(null))}
        >
          <span className={items.length > 0 ? 'waiting-title' : undefined}>
            Waiting on you {items.length > 0 && <span className="count">{items.length}</span>}
          </span>
          <span className="waiting-open">{open ? 'Close' : 'Open'}</span>
        </button>
      )}
      {shown.length > 0 && (
        <ul>
          {shown.map((item) => (
            <li key={item.key}>
              <button
                type="button"
                className="waiting-line"
                title={`${item.name}: ${item.line}`}
                {...(alone(item) ? PROTECTED_MARK : {})}
                onClick={() => onOpen(item.key)}
              >
                <span className="status-dot status-needs-you" aria-hidden="true" />
                <span className="name">{item.name}</span>
                <span className="waiting-what">
                  {item.what} {shortElapsed(now - item.askedAt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {!open && items.length > max && (
        <button
          type="button"
          className="waiting-more"
          onClick={() => onOpen(items[max]?.key ?? null)}
        >
          {items.length - max} more
        </button>
      )}
      <Lapsed flights={lapsed} onShow={onShow} onDismiss={onDismiss} />
    </section>
  );
}
