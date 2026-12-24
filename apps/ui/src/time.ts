import { type FlightInfo, type FlightTokens, tokenTotal } from '@fd/shared';
import { useEffect, useState } from 'react';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A short "how long ago" for commit lists; a date after a week. */
export function relativeTime(ms: number, now: number = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const days = Math.floor(s / 86400);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  const d = new Date(ms);
  // Local time, as git log shows it in the flight's terminal.
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

/** How long something has run, to the minute: "under 1 min", "12 min", "1 h 5 min". */
export function elapsed(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  if (min < 1) return 'under 1 min';
  if (min < 60) return `${min} min`;
  return min % 60 === 0 ? `${min / 60} h` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

/** How long, in the fewest characters, for a flight list row: "<1m", "4m", "1h 5m", "3d". */
export function shortElapsed(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  if (min < 1) return '<1m';
  if (min < 60) return `${min}m`;
  if (min < 1440) return min % 60 === 0 ? `${min / 60}h` : `${Math.floor(min / 60)}h ${min % 60}m`;
  return `${Math.floor(min / 1440)}d`;
}

/**
 * How long one step has taken, to the second for its first hour: "8 s", "1 min 5 s" (#693). Its
 * spaces do not break, so a line never ends between a number and its unit.
 */
export function stepTime(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  const text =
    s >= 3600
      ? elapsed(ms)
      : s < 60
        ? `${s} s`
        : s % 60 === 0
          ? `${s / 60} min`
          : `${Math.floor(s / 60)} min ${s % 60} s`;
  return text.replaceAll(' ', '\u00a0');
}

/**
 * A flight's activity for the list view (FlightInfo.turnSince, tool, turns, workedMs, lastTurnMs):
 * while a turn runs, the tool Claude last started and which turn it is and for how long;
 * otherwise how many turns it has had, how long they took in all, and the last one (#507). Null
 * where there is nothing to say.
 */
export function flightActivity(
  flight: Pick<FlightInfo, 'exit' | 'turnSince' | 'tool' | 'turns' | 'workedMs' | 'lastTurnMs'>,
  now: number,
): { tool: string | null; turn: string | null } {
  const turns = flight.turns ?? 0;
  if (!flight.exit && flight.turnSince !== undefined) {
    return {
      tool: flight.tool ?? null,
      turn: `Turn ${Math.max(1, turns)}, ${elapsed(now - flight.turnSince)}`,
    };
  }
  if (turns === 0) return { tool: null, turn: null };
  const count = turns === 1 ? '1 turn' : `${turns} turns`;
  if (flight.workedMs === undefined) return { tool: null, turn: count };
  const last =
    turns > 1 && flight.lastTurnMs !== undefined ? `, the last ${elapsed(flight.lastTurnMs)}` : '';
  // Each part says what it is (#670): "2 turns, 25 min of work, the last 4 min".
  return { tool: null, turn: `${count}, ${elapsed(flight.workedMs)} of work${last}` };
}

/** The current time, updated every `intervalMs` while the component is mounted. */
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** A count of tokens as the board says it: 950, 12k, 1.3M (#611). */
export function tokensText(n: number): string {
  if (n < 1000) return String(n);
  // Below 999,500, so a count that would round to "1000k" says "1M" (#652).
  if (n < 999_500) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}

/**
 * What a flight's tokens are made of, for a tooltip (#611). `whose` says whose they are: a
 * flight's own by default, or a mission's Director and crew together (#652).
 */
export function tokensTitle(
  t: FlightTokens,
  whose = 'Tokens its replies used since FlightDirector started it',
): string {
  return [
    `${whose}: ${tokensText(tokenTotal(t))}`,
    `Input: ${tokensText(t.input)}`,
    `Output: ${tokensText(t.output)}`,
    `Read from the prompt cache: ${tokensText(t.cacheRead)}`,
    `Written to the prompt cache: ${tokensText(t.cacheWrite)}`,
  ].join('\n');
}
