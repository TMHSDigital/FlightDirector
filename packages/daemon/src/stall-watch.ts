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

/** Kinds of work named in a stall line, at most; and the least time one must take to be named. */
const MAX_SPENT_KINDS = 4;
const MIN_SPENT_MS = 50;
/** Terminal output named in a stall line once at least this much came in since the tick before. */
const MIN_TERMINAL_BYTES = 256 * 1024;

/**
 * Where the loop's time went between two ticks (#568): synchronous work that runs outside a
 * route or tool call, such as terminal output, window messages, and what listeners do when a
 * flight changes, which BusyWork cannot name because it is over by the time a stall is seen.
 * Labels only, never text. Work inside other timed work counts in both.
 */
export class LoopTime {
  readonly #spent = new Map<string, { ms: number; count: number }>();
  readonly #clock: () => number;
  /**
   * Terminal output given to the flights' headless mirrors since the last take, by flight: bytes,
   * and the longest wait from a write to its parse callback. xterm parses later, in its own
   * timer, so `time` around a write cannot see the parse (#568); this says how much there was.
   */
  readonly #terminal = new Map<string, number>();
  #parseLag = 0;

  constructor(clock: () => number = () => performance.now()) {
    this.#clock = clock;
  }

  /** Runs `work` and adds the time it took to `label`. */
  time<T>(label: string, work: () => T): T {
    const start = this.#clock();
    try {
      return work();
    } finally {
      const spent = this.#spent.get(label) ?? { ms: 0, count: 0 };
      spent.ms += this.#clock() - start;
      spent.count += 1;
      this.#spent.set(label, spent);
    }
  }

  /**
   * A flight's output goes to its terminal mirror: counts its length, and returns what to call
   * when the mirror has parsed it, which notes how long that took.
   */
  terminalWrite(flightId: string, length: number): () => void {
    this.#terminal.set(flightId, (this.#terminal.get(flightId) ?? 0) + length);
    const start = this.#clock();
    return () => {
      this.#parseLag = Math.max(this.#parseLag, this.#clock() - start);
    };
  }

  /**
   * "terminal output 9100 ms x4000, snapshots 800 ms x11; output to parse 6.2 MB from 11 flights,
   * parsed up to 900 ms after it came": the kinds that took the most since the last take, and
   * the terminal output when there was much of it or it waited long to be parsed, or "" when
   * neither; then it starts counting again.
   */
  take(): string {
    const kinds = [...this.#spent]
      .filter(([, s]) => s.ms >= MIN_SPENT_MS)
      .sort((a, b) => b[1].ms - a[1].ms)
      .slice(0, MAX_SPENT_KINDS);
    this.#spent.clear();
    const timed = kinds.map(([l, s]) => `${l} ${Math.round(s.ms)} ms x${s.count}`).join(', ');
    const bytes = [...this.#terminal.values()].reduce((a, b) => a + b, 0);
    const flights = this.#terminal.size;
    const lag = Math.round(this.#parseLag);
    this.#terminal.clear();
    this.#parseLag = 0;
    if (bytes < MIN_TERMINAL_BYTES && lag < MIN_SPENT_MS) return timed;
    const mb = (bytes / 1024 / 1024).toFixed(1);
    const terminal = `output to parse ${mb} MB from ${flights} flight${flights === 1 ? '' : 's'}, parsed up to ${lag} ms after it came`;
    return timed ? `${timed}; ${terminal}` : terminal;
  }
}

/** The daemon's own: terminal output, window messages, and flight listeners time themselves here. */
export const loopTime = new LoopTime();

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
  /** Where the loop's time went meanwhile (LoopTime.take), or "". */
  spent?: string;
}

/** Stalls the per-minute cap kept out of daemon.log since the last line written. */
export interface HeldStalls {
  count: number;
  longestMs: number;
  totalMs: number;
}

/** The daemon.log line for one stall, and for the stalls held back before it. */
export function stallLine(f: StallFacts, held?: HeldStalls): string {
  const spent = f.spent ? `; time went to: ${f.spent}` : '';
  const before =
    held && held.count > 0
      ? `. Before it, ${held.count} more stall${held.count === 1 ? '' : 's'} went unwritten (longest ${held.longestMs} ms, ${Math.round(held.totalMs / 1000)} s in all)`
      : '';
  return `daemon: the event loop stalled for ${f.ms} ms (${f.flights} flight${f.flights === 1 ? '' : 's'}, ${f.rssMb} MB in use; in progress: ${f.busy || 'nothing'}${spent}); hooks were not answered meanwhile${before}`;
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
  #held: HeldStalls = { count: 0, longestMs: 0, totalMs: 0 };
  readonly #facts: () => Omit<StallFacts, 'ms' | 'spent'>;
  readonly #warn: (line: string) => void;
  readonly #spent: () => string;

  constructor(
    facts: () => Omit<StallFacts, 'ms' | 'spent'>,
    warn: (line: string) => void,
    /** Where the loop's time went since the last tick; read, and started again, on every tick. */
    spent: () => string = () => '',
  ) {
    this.#facts = facts;
    this.#warn = warn;
    this.#spent = spent;
  }

  tick(now: number): void {
    const last = this.#last;
    this.#last = now;
    const spent = this.#spent();
    if (last === null) return;
    const ms = Math.round(now - last - TICK_MS);
    if (ms <= STALL_MS) return;
    this.#count += 1;
    this.#longest = Math.max(this.#longest, ms);
    const facts = { ms, ...this.#facts(), spent };
    trace.info('loop', 'stalled', {}, () => ({ ...facts }));
    this.#told = this.#told.filter((t) => now - t < 60_000);
    if (this.#told.length >= MAX_STALL_LINES_PER_MINUTE) {
      // Not written, but said with the next line that is: a run of stalls shows as one (#568).
      this.#held = {
        count: this.#held.count + 1,
        longestMs: Math.max(this.#held.longestMs, ms),
        totalMs: this.#held.totalMs + ms,
      };
      return;
    }
    this.#told.push(now);
    this.#warn(stallLine(facts, this.#held));
    this.#held = { count: 0, longestMs: 0, totalMs: 0 };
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
    () => loopTime.take(),
  );
  watching = watch;
  watch.tick(performance.now());
  setInterval(() => watch.tick(performance.now()), TICK_MS).unref();
  return watch;
}
