import type { FlightInfo, FlightStatus } from '@fd/shared';
import { flightLabel } from './layout';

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
const URGENCY: Partial<Record<FlightStatus, number>> = {
  'needs-you': 0,
  done: 1,
  working: 2,
  background: 3,
  paused: 3,
};

/** Where a status comes in that order: needs you, done, working, background and paused, then the rest. Lower is first. */
export const urgency = (status: FlightStatus): number => URGENCY[status] ?? 4;

/**
 * Flights for the switcher. With a query, those whose folder name (preferred) or path matches,
 * best first; without one, blocked, then finished, then the rest by name.
 */
export function rankFlights(flights: readonly FlightInfo[], query: string): FlightInfo[] {
  const q = query.trim();
  if (q === '') {
    return [...flights].sort(
      (a, b) =>
        urgency(a.status) - urgency(b.status) || flightLabel(a).localeCompare(flightLabel(b)),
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
