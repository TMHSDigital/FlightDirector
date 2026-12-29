import type { FlightInfo } from '@fd/shared';
import { flightLabel } from './layout';
import { type ShownStatus, shownStatus } from './shownStatus';

/**
 * How well `query` matches `text` as letters in order (case-insensitive), or null if it does
 * not. Consecutive letters and letters at the start of a word score higher.
 */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  let score = 0;
  let from = 0;
  let prev = -2;
  for (const ch of q) {
    const i = t.indexOf(ch, from);
    if (i < 0) return null;
    score += 1;
    if (i === prev + 1) score += 5;
    if (i === 0 || /[\s\\/_.-]/.test(t[i - 1] ?? '')) score += 3;
    prev = i;
    from = i + 1;
  }
  return score;
}

/** Order with no query: what wants the user first. */
const URGENCY: Partial<Record<ShownStatus, number>> = {
  'needs-you': 0,
  error: 1,
  stopped: 1,
  done: 2,
  working: 3,
  background: 4,
  paused: 4,
  asleep: 6,
  exited: 7,
};

/**
 * Where a status comes in that order, the same in every list (#739): needs you, crashed or
 * stopped on an error, done, working, background and paused, then the rest, those asleep, and
 * those that exited. Lower is first.
 */
export const urgency = (status: ShownStatus): number => URGENCY[status] ?? 5;

/** How many flights the board remembers having been focused (#606). */
export const MAX_RECENT_FLIGHTS = 10;

/** How many recently focused flights the switcher lists first with no query (#606). */
export const RECENT_IN_SWITCHER = 3;

/** The focused-flight list with `id` focused now: most recent first, each flight once. */
export function focusedNow(recent: readonly string[], id: string): string[] {
  if (recent[0] === id) return [...recent];
  return [id, ...recent.filter((r) => r !== id)].slice(0, MAX_RECENT_FLIGHTS);
}

/**
 * The flight to go back to (#606): the most recently focused one other than `focused` that is
 * still on the board. Pressed again from there, it comes back, like Alt+Tab.
 */
export function previousFlight(
  recent: readonly string[],
  flights: readonly FlightInfo[],
  focused: string | null,
): FlightInfo | null {
  for (const id of recent) {
    if (id === focused) continue;
    const flight = flights.find((f) => f.id === id);
    if (flight) return flight;
  }
  return null;
}

/**
 * Flights for the switcher. With a query, those whose folder name (preferred) or path matches,
 * best first; without one, blocked, then the `recent` ones in that order (#606), then the rest by
 * urgency and name.
 */
export function rankFlights(
  flights: readonly FlightInfo[],
  query: string,
  recent: readonly string[] = [],
): FlightInfo[] {
  const q = query.trim();
  if (q === '') {
    const place = (f: FlightInfo) => {
      if (f.status === 'needs-you') return 0;
      const at = recent.indexOf(f.id);
      return at >= 0 ? 1 + at / recent.length : 2 + urgency(shownStatus(f));
    };
    return [...flights].sort(
      (a, b) => place(a) - place(b) || flightLabel(a).localeCompare(flightLabel(b)),
    );
  }
  const scored: { flight: FlightInfo; score: number }[] = [];
  for (const flight of flights) {
    const byName = fuzzyScore(q, flightLabel(flight));
    const byPath = fuzzyScore(q, flight.cwd);
    if (byName === null && byPath === null) continue;
    // A name match beats a path match.
    scored.push({ flight, score: Math.max((byName ?? -Infinity) + 10, byPath ?? -Infinity) });
  }
  return scored.sort((a, b) => b.score - a.score).map((s) => s.flight);
}

/** How many matches "Go to file" lists. */
export const MAX_FILE_MATCHES = 50;

/**
 * Root-relative paths (forward slashes) that match `query`, best first: a match in the file name
 * beats one only in the folders, then shorter paths win. Backslashes in the query count as
 * slashes, so a Windows path pasted from Claude's output still matches.
 */
export function rankPaths(
  paths: readonly string[],
  query: string,
  limit = MAX_FILE_MATCHES,
): string[] {
  const q = query.trim().replace(/\\/g, '/');
  if (q === '') return [];
  const scored: { path: string; score: number }[] = [];
  for (const p of paths) {
    const byPath = fuzzyScore(q, p);
    if (byPath === null) continue;
    const byName = fuzzyScore(q, p.slice(p.lastIndexOf('/') + 1));
    scored.push({ path: p, score: Math.max((byName ?? -Infinity) + 10, byPath) });
  }
  return scored
    .sort((a, b) => b.score - a.score || a.path.length - b.path.length)
    .slice(0, limit)
    .map((s) => s.path);
}
