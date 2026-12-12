// Close with Undo (docs/SPEC.md, Layouts; #207), kept pure so it can be tested. Closing a flight
// forgets it in the daemon for good, so the app does not send the close at once: the flight is
// hidden everywhere, an Undo line shows at the foot of the flight list, and the close is sent when
// the time runs out (or the page unloads, or another close takes its place). Undo only shows the
// flight again; nothing is ever started again to bring one back.
import type { FlightInfo } from '@fd/shared';
import { flightLabel } from './layout';

/** How long Undo is offered before a close is sent to the daemon. */
export const UNDO_MS = 7000;

/** The closes that wait on Undo: at most one batch at a time. */
export interface UndoClose {
  ids: string[];
  /** What the Undo line says: "Closed api." */
  text: string;
}

/** The part of the board's store this keeps. */
export interface CloseState {
  /** Every flight the daemon has, as it last pushed them. */
  everyFlight: FlightInfo[];
  /** Those the app shows: all but the hidden ones. */
  flights: FlightInfo[];
  /** Flights closed in the app that the daemon still has: waiting on Undo, or being closed. */
  hidden: string[];
  undo: UndoClose | null;
}

const shown = (all: FlightInfo[], hidden: readonly string[]): FlightInfo[] =>
  hidden.length === 0 ? all : all.filter((f) => !hidden.includes(f.id));

/**
 * What the Undo line says for these flights, and whether worktrees stay on disk. `ended` holds the
 * ids of the missions that landed or were abandoned: the daemon removes their worktrees itself,
 * a moment after their flights stop, so the line does not say that those stay.
 */
export function closedText(closing: readonly FlightInfo[], ended: readonly string[] = []): string {
  const trees = worktreesKept(closing, ended);
  const [only] = closing;
  if (closing.length === 1 && only) {
    return `Closed ${flightLabel(only)}.${trees ? ' Its worktree stays.' : ''}`;
  }
  const kept = trees === 0 ? '' : trees === 1 ? ' 1 worktree stays.' : ` ${trees} worktrees stay.`;
  return `Closed ${closing.length} flights.${kept}`;
}

/** How many of these flights' worktrees stay on disk once they are closed (see closedText). */
export function worktreesKept(closing: readonly FlightInfo[], ended: readonly string[]): number {
  return closing.filter(
    (f) => f.worktree && !f.worktreeRemoved && !ended.includes(f.constellation?.id ?? ''),
  ).length;
}

/** The title of Clear exited: what it removes, and which worktrees stay. */
export function clearExitedTitle(exited: readonly FlightInfo[], ended: readonly string[]): string {
  const trees = worktreesKept(exited, ended);
  const kept =
    trees === 0
      ? ''
      : trees === 1
        ? ' 1 worktree and its branch stay.'
        : ` ${trees} worktrees and their branches stay.`;
  return `Remove every exited flight from the list.${kept}`;
}

/**
 * `next` with each flight that did not change kept as the object it was in `prev`, and `prev`
 * itself when nothing changed: a push comes with every tool call of any flight, and what renders
 * a flight (or the whole list) can then tell that nothing of it changed (#294).
 */
export function keepUnchanged(prev: FlightInfo[], next: FlightInfo[]): FlightInfo[] {
  const before = new Map(prev.map((f) => [f.id, f]));
  let same = prev.length === next.length;
  const kept = next.map((f, i) => {
    const old = before.get(f.id);
    // The client keeps every entry a `flight` message did not replace as it was (#340).
    const keep =
      old !== undefined && (old === f || JSON.stringify(old) === JSON.stringify(f)) ? old : f;
    if (keep !== prev[i]) same = false;
    return keep;
  });
  return same ? prev : kept;
}

/** The daemon pushed its flights. One that is gone is no longer hidden or waiting on Undo. */
export function flightsPushed(s: CloseState, pushed: FlightInfo[]): CloseState {
  const all = keepUnchanged(s.everyFlight, pushed);
  const has = (id: string) => all.some((f) => f.id === id);
  const hidden = s.hidden.filter(has);
  const ids = s.undo?.ids.filter(has) ?? [];
  const flights =
    all === s.everyFlight && hidden.length === s.hidden.length ? s.flights : shown(all, hidden);
  return {
    everyFlight: all,
    flights,
    hidden: hidden.length === s.hidden.length ? s.hidden : hidden,
    undo:
      s.undo && ids.length > 0
        ? ids.length === s.undo.ids.length
          ? s.undo
          : { ...s.undo, ids }
        : null,
  };
}

/** Close these flights in the app: they are hidden at once, and Undo is offered for them. */
export function closeHidden(
  s: CloseState,
  closing: readonly FlightInfo[],
  ended: readonly string[] = [],
): CloseState {
  const ids = closing.map((f) => f.id).filter((id) => !s.hidden.includes(id));
  if (ids.length === 0) return s;
  const hidden = [...s.hidden, ...ids];
  return {
    ...s,
    hidden,
    flights: shown(s.everyFlight, hidden),
    undo: {
      ids,
      text: closedText(
        closing.filter((f) => ids.includes(f.id)),
        ended,
      ),
    },
  };
}

/** Undo: the flights that waited show again, as the daemon has them now. */
export function closeUndone(s: CloseState): CloseState {
  if (!s.undo) return s;
  const back = s.undo.ids;
  const hidden = s.hidden.filter((id) => !back.includes(id));
  return { ...s, hidden, flights: shown(s.everyFlight, hidden), undo: null };
}

/**
 * The time for Undo is over and the closes are on their way: the flights stay hidden until the
 * daemon's next list comes without them.
 */
export function closeSent(s: CloseState): CloseState {
  return s.undo ? { ...s, undo: null } : s;
}

/** The daemon refused to close a flight: it shows again. */
export function closeFailed(s: CloseState, id: string): CloseState {
  if (!s.hidden.includes(id)) return s;
  const hidden = s.hidden.filter((h) => h !== id);
  return { ...s, hidden, flights: shown(s.everyFlight, hidden) };
}
