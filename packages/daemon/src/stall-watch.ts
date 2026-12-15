// Stalls of the daemon's event loop (#549). While the loop is blocked no hook is answered, and
// Claude Code goes on without a PreToolUse answer after 2 seconds, so ownership and the
// Assistant's guard do not apply to calls made meanwhile. A stall is told to daemon.log with
// what was in progress, so it can be looked into afterwards without detailed logging on.
import { trace } from './trace.js';

/** A gap in the loop's ticks longer than this is a stall. */
export const STALL_MS = 1000;
/** How often the loop is looked at. */
export const TICK_MS = 100;
/** At most this many stall lines go to daemon.log in a minute; the trace has them all. */
export const MAX_STALL_LINES_PER_MINUTE = 3;
/** At most this many kinds of work are named in a line. */
const MAX_KINDS = 8;

/** What the daemon is in the middle of: routes, hook events, tool calls. Labels only, never text. */
export class BusyWork {
  #next = 0;
  readonly #work = new Map<number, string>();

  /** Work starts; call the result when it is over (more than once does no harm). */
  begin(label: string): () => void {
    const id = ++this.#next;
    this.#work.set(id, label);
    return () => {
      this.#work.delete(id);
    };
  }

  /** "POST /hooks/:id x3, tool start_mission", most first, or "" when nothing is going on. */
  summary(): string {
    const counts = new Map<string, number>();
    for (const label of this.#work.values()) counts.set(label, (counts.get(label) ?? 0) + 1);
    const kinds = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const named = kinds.slice(0, MAX_KINDS).map(([l, n]) => (n > 1 ? `${l} x${n}` : l));
    if (kinds.length > MAX_KINDS) named.push(`${kinds.length - MAX_KINDS} more`);
    return named.join(', ');
  }
}

/** The daemon's own: its routes and tool calls note themselves here. */
export const busy = new BusyWork();

/** A request path with its ids taken out: "/hooks/:id", "/missions/:id/log". */
export function routeLabel(method: string | undefined, pathname: string): string {
  const path = pathname
    .split('/')
    .map((part) =>
      /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(part) || /^\d+$/.test(part) ? ':id' : part,
    )
    .join('/');
  return `${method ?? 'GET'} ${path}`;
}

export interface StallFacts {
  ms: number;
  flights: number;
  rssMb: number;
  busy: string;
}

/** The daemon.log line for one stall. */
export function stallLine(f: StallFacts): string {
  return `daemon: the event loop stalled for ${f.ms} ms (${f.flights} flight${f.flights === 1 ? '' : 's'}, ${f.rssMb} MB in use; in progress: ${f.busy || 'nothing'}); hooks were not answered meanwhile`;
}

/** Stalls seen this run, for Copy diagnostics. */
export interface StallSummary {
  count: number;
  longestMs: number;
}

/**
 * Looks at the gaps between ticks (`tick`, every TICK_MS) and tells a stall. Pure apart from
 * what it is given, so tests drive it with their own clock.
 */
export class StallWatch {
  #last: number | null = null;
  #count = 0;
  #longest = 0;
  #told: number[] = [];
  readonly #facts: () => Omit<StallFacts, 'ms'>;
  readonly #warn: (line: string) => void;

  constructor(facts: () => Omit<StallFacts, 'ms'>, warn: (line: string) => void) {
    this.#facts = facts;
    this.#warn = warn;
  }

  tick(now: number): void {
    const last = this.#last;
    this.#last = now;
    if (last === null) return;
    const ms = Math.round(now - last - TICK_MS);
    if (ms <= STALL_MS) return;
    this.#count += 1;
    this.#longest = Math.max(this.#longest, ms);
    const facts = { ms, ...this.#facts() };
    trace.info('loop', 'stalled', {}, () => ({ ...facts }));
    this.#told = this.#told.filter((t) => now - t < 60_000);
    if (this.#told.length >= MAX_STALL_LINES_PER_MINUTE) return;
    this.#told.push(now);
    this.#warn(stallLine(facts));
  }

  summary(): StallSummary {
    return { count: this.#count, longestMs: this.#longest };
  }
}

let watching: StallWatch | null = null;

/** Stalls seen this run (none before watchStalls), for Copy diagnostics. */
export function stallSummary(): StallSummary {
  return watching?.summary() ?? { count: 0, longestMs: 0 };
}

/** Starts watching the daemon's loop; the timer does not keep the daemon running. */
export function watchStalls(flights: () => number): StallWatch {
  const watch = new StallWatch(
    () => ({
      flights: flights(),
      rssMb: Math.round(process.memoryUsage.rss() / 1024 / 1024),
      busy: busy.summary(),
    }),
    (line) => console.warn(line),
  );
  watching = watch;
  watch.tick(performance.now());
  setInterval(() => watch.tick(performance.now()), TICK_MS).unref();
  return watch;
}
