// Stalls of the daemon's event loop (#549). While the loop is blocked no hook is answered, and
// Claude Code goes on without a PreToolUse answer after 2 seconds, so ownership and the
// Assistant's guard do not apply to calls made meanwhile. A stall is told to daemon.log with
// what was in progress, so it can be looked into afterwards without detailed logging on.
import { PerformanceObserver } from 'node:perf_hooks';
import { trace } from './trace.js';

/** A gap in the loop's ticks longer than this is a stall. */
export const STALL_MS = 1000;
/** How often the loop is looked at. */
export const TICK_MS = 100;
/** At most this many stall lines go to daemon.log in a minute; the trace has them all. */
export const MAX_STALL_LINES_PER_MINUTE = 3;
/**
 * How long a gap in which the daemon was only waiting is held before it is told (#721): it may be
 * the PC's sleep, and Electron main hears of that, and passes it on, a moment after the wake.
 */
export const SLEEP_NOTICE_MS = 5000;
/**
 * A gap this long with next to no CPU used is taken for sleep though nothing said so: Windows does
 * not promise to tell of every short sleep, and no stall seen for real came near it (#721).
 */
export const SLEEP_GAP_MS = 2 * 60_000;
/** A PC said to be asleep that goes on this long without a gap is awake: the notice was lost. */
const AWAKE_AFTER_MS = 10 * 60_000;
/** At most this many kinds of work are named in a line. */
const MAX_KINDS = 8;

/** What the daemon is in the middle of: routes, hook events, tool calls. Labels only, never text. */
export class BusyWork {
  #next = 0;
  readonly #work = new Map<number, { label: string; owner?: object; held: boolean }>();

  /**
   * Work starts; call the result when it is over (more than once does no harm). `owner` (the
   * request's response) lets `hold` mark it as only waiting.
   */
  begin(label: string, owner?: object): () => void {
    const id = ++this.#next;
    this.#work.set(id, { label, ...(owner ? { owner } : {}), held: false });
    return () => {
      this.#work.delete(id);
    };
  }

  /**
   * The work of `owner` is now only waiting on the user (a held PermissionRequest), not running
   * code: a stall line leaves it out of what was in progress and counts it apart (#568).
   */
  hold(owner: object): void {
    for (const work of this.#work.values()) if (work.owner === owner) work.held = true;
  }

  /** How many requests are held waiting on the user. */
  heldCount(): number {
    const owners = new Set<object>();
    for (const work of this.#work.values()) if (work.held && work.owner) owners.add(work.owner);
    return owners.size;
  }

  /** "POST /hooks/:id x3, tool start_mission", most first, or "" when nothing is going on. */
  summary(): string {
    const counts = new Map<string, number>();
    for (const { label, held } of this.#work.values()) {
      if (!held) counts.set(label, (counts.get(label) ?? 0) + 1);
    }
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

/** Where the loop's time went: in words, or "", and the time that was timed. */
export interface Spent {
  /** Not `text`: the trace takes that name for what someone wrote, and leaves it out. */
  kinds: string;
  ms: number;
}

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
   * neither; with how long all the kinds took, named or not (work inside other timed work counts
   * twice). Then it starts counting again.
   */
  take(): Spent {
    const ms = Math.round([...this.#spent.values()].reduce((a, s) => a + s.ms, 0));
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
    if (bytes < MIN_TERMINAL_BYTES && lag < MIN_SPENT_MS) return { kinds: timed, ms };
    const mb = (bytes / 1024 / 1024).toFixed(1);
    const terminal = `output to parse ${mb} MB from ${flights} flight${flights === 1 ? '' : 's'}, parsed up to ${lag} ms after it came`;
    return { kinds: timed ? `${timed}; ${terminal}` : terminal, ms };
  }
}

/** The daemon's own: terminal output, window messages, and flight listeners time themselves here. */
export const loopTime = new LoopTime();

/** How long garbage collection pauses are kept, to be matched to a stall told a tick later. */
const GC_KEEP_MS = 60_000;

/**
 * Garbage collection pauses (#568), by when they started (performance.now()). Node tells them
 * after the fact, so a stall asks for those within its own span a tick after it ended.
 */
export class GcPauses {
  #pauses: { start: number; ms: number }[] = [];

  add(start: number, ms: number): void {
    this.#pauses.push({ start, ms });
    const keepFrom = start - GC_KEEP_MS;
    if (this.#pauses[0] && this.#pauses[0].start < keepFrom) {
      this.#pauses = this.#pauses.filter((p) => p.start >= keepFrom);
    }
  }

  /** "garbage collection 1830 ms x4, longest 900 ms" for pauses that started in [from, to], or "". */
  within(from: number, to: number): string {
    const inside = this.#pauses.filter((p) => p.start >= from && p.start <= to);
    const total = inside.reduce((a, p) => a + p.ms, 0);
    if (inside.length === 0 || total < MIN_SPENT_MS) return '';
    const longest = Math.max(...inside.map((p) => p.ms));
    return `garbage collection ${Math.round(total)} ms x${inside.length}, longest ${Math.round(longest)} ms`;
  }
}

/** The daemon's own garbage collection pauses, once watchStalls has started. */
const gcPauses = new GcPauses();

/** Starts recording the daemon's garbage collection pauses into `pauses`. */
export function watchGc(pauses: GcPauses): void {
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) pauses.add(entry.startTime, entry.duration);
    }).observe({ entryTypes: ['gc'] });
  } catch {
    // A runtime with no gc entries: stall lines then never name it.
  }
}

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
  /** Requests held waiting on the user meanwhile: not work, so not in `busy` (#568). */
  held?: number;
  /** Where the loop's time went meanwhile (LoopTime.take). */
  spent?: Spent;
  /** Garbage collection within the stall (GcPauses.within), or "". */
  gc?: string;
  /**
   * CPU time the process used during the stall, and its page faults (#568): CPU near the
   * stall's length means it was computing; near none, waiting on something or not scheduled.
   */
  cpuMs?: number;
  faults?: number;
}

/** Stalls the per-minute cap kept out of daemon.log since the last line written. */
export interface HeldStalls {
  count: number;
  longestMs: number;
  totalMs: number;
}

/**
 * What to say of a stall that neither the timed work nor garbage collection accounts for (#568),
 * so the line never leaves it at nothing in progress: with little CPU used the daemon was held up
 * from outside, in a call into Windows or not scheduled at all.
 */
function unexplained({ ms, spent, gc, cpuMs }: StallFacts): string {
  if (cpuMs === undefined || gc || (spent?.ms ?? 0) >= ms / 2) return '';
  return cpuMs < ms / 4
    ? '; it was waiting, not working: Windows held it up, as on a busy PC or disk'
    : '; what used the CPU is not known';
}

/** The daemon.log line for one stall, and for the stalls held back before it. */
export function stallLine(f: StallFacts, held?: HeldStalls): string {
  const waiting = f.held
    ? `; ${f.held} request${f.held === 1 ? '' : 's'} held waiting on the user`
    : '';
  const spent = `${f.spent?.kinds ? `; time went to: ${f.spent.kinds}` : ''}${f.gc ? `; ${f.gc}` : ''}${
    f.cpuMs !== undefined ? `; CPU ${f.cpuMs} ms, ${f.faults ?? 0} page faults` : ''
  }${unexplained(f)}`;
  const before =
    held && held.count > 0
      ? `. Before it, ${held.count} more stall${held.count === 1 ? '' : 's'} went unwritten (longest ${held.longestMs} ms, ${Math.round(held.totalMs / 1000)} s in all)`
      : '';
  return `daemon: the event loop stalled for ${f.ms} ms (${f.flights} flight${f.flights === 1 ? '' : 's'}, ${f.rssMb} MB in use; ${f.busy ? `in progress: ${f.busy}` : 'no request in progress'}${waiting}${spent}); hooks were not answered meanwhile${before}`;
}

/** "6 h 58 min", "12 min", "9 s". */
function longTime(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (ms < 60_000) return `${Math.round(ms / 1000)} s`;
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** The process's CPU time (user and system, ms) and page faults since it started. */
export interface ProcessUsage {
  cpuMs: number;
  faults: number;
}

/** This process's: on Windows, page faults counts every fault, soft ones too. */
export function processUsage(): ProcessUsage {
  const r = process.resourceUsage();
  return {
    cpuMs: (r.userCPUTime + r.systemCPUTime) / 1000,
    faults: r.majorPageFault + r.minorPageFault,
  };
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
  /** The longest the loop was late since it was last read (takeLongestDelay). */
  #delay = 0;
  #told: number[] = [];
  #held: HeldStalls = { count: 0, longestMs: 0, totalMs: 0 };
  /**
   * Gaps seen and not told yet: until the next tick, so garbage collection told late can be in
   * it, or while it may turn out to be the PC's sleep (`maybeSleep`).
   */
  #pending: { facts: StallFacts; from: number; to: number; maybeSleep: boolean }[] = [];
  /** The PC's sleep as Electron main tells it: since when, and when it last woke (#721). */
  #asleepSince: number | null = null;
  #awakeAt: number | null = null;
  readonly #facts: () => Omit<StallFacts, 'ms' | 'spent' | 'gc'>;
  readonly #warn: (line: string) => void;
  readonly #spent: () => Spent;
  readonly #gc: ((from: number, to: number) => string) | null;
  readonly #usage: (() => ProcessUsage) | null;
  #lastUsage: ProcessUsage | null = null;

  constructor(
    facts: () => Omit<StallFacts, 'ms' | 'spent' | 'gc'>,
    warn: (line: string) => void,
    /** Where the loop's time went since the last tick; read, and started again, on every tick. */
    spent: () => Spent = () => ({ kinds: '', ms: 0 }),
    /** Garbage collection between two times (GcPauses.within); a stall is then told a tick late. */
    gc: ((from: number, to: number) => string) | null = null,
    /** The process's CPU time and page faults so far, read on every tick (#568). */
    usage: (() => ProcessUsage) | null = null,
  ) {
    this.#facts = facts;
    this.#warn = warn;
    this.#spent = spent;
    this.#gc = gc;
    this.#usage = usage;
  }

  tick(now: number): void {
    const last = this.#last;
    this.#last = now;
    const spent = this.#spent();
    const before = this.#lastUsage;
    const usage = this.#usage?.() ?? null;
    this.#lastUsage = usage;
    if (this.#asleepSince !== null && now - this.#asleepSince > AWAKE_AFTER_MS) {
      if (last !== null && now - last <= STALL_MS) this.#asleepSince = null;
    }
    this.#settle(now);
    if (last === null) return;
    const ms = Math.round(now - last - TICK_MS);
    if (ms <= STALL_MS) {
      this.#delay = Math.max(this.#delay, ms);
      return;
    }
    const facts: StallFacts = {
      ms,
      ...this.#facts(),
      spent,
      ...(before && usage
        ? { cpuMs: Math.round(usage.cpuMs - before.cpuMs), faults: usage.faults - before.faults }
        : {}),
    };
    const maybeSleep = facts.cpuMs !== undefined && facts.cpuMs < ms / 4;
    this.#pending.push({ facts, from: last, to: now, maybeSleep });
    if (!this.#gc) this.#settle(now);
  }

  /** The PC is about to sleep, or is awake again (powerMonitor, through Electron main). */
  power(asleep: boolean, now: number): void {
    if (asleep) this.#asleepSince = now;
    else {
      this.#asleepSince = null;
      this.#awakeAt = now;
    }
  }

  /** Tells the gaps that waited long enough, each as a stall or as the PC's sleep. */
  #settle(now: number): void {
    const waiting = this.#pending;
    this.#pending = [];
    for (const gap of waiting) {
      const { facts, from, to, maybeSleep } = gap;
      if (maybeSleep && this.#slept(facts, from)) {
        if (this.#asleepSince !== null) this.#asleepSince = now;
        trace.info('loop', 'slept', {}, { ms: facts.ms });
        this.#warn(`daemon: the PC slept for ${longTime(facts.ms)}`);
      } else if (maybeSleep && now - to < SLEEP_NOTICE_MS) this.#pending.push(gap);
      else {
        this.#delay = Math.max(this.#delay, facts.ms);
        this.#count += 1;
        this.#longest = Math.max(this.#longest, facts.ms);
        this.#tell(this.#gc ? { ...facts, gc: this.#gc(from, to) } : facts, to);
      }
    }
  }

  /** Whether a gap since `from`, spent waiting, was the PC's sleep. */
  #slept({ ms, cpuMs = 0 }: StallFacts, from: number): boolean {
    if (this.#asleepSince !== null || (this.#awakeAt !== null && this.#awakeAt >= from)) {
      return true;
    }
    return ms >= SLEEP_GAP_MS && cpuMs < ms / 100;
  }

  #tell(facts: StallFacts, now: number): void {
    const { ms } = facts;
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

  /** The longest delay of the loop since the last call, a stall or not, for the trace (#709). */
  takeLongestDelay(): number {
    const ms = this.#delay;
    this.#delay = 0;
    return ms;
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
      held: busy.heldCount(),
    }),
    (line) => console.warn(line),
    () => loopTime.take(),
    (from, to) => gcPauses.within(from, to),
    processUsage,
  );
  watchGc(gcPauses);
  watching = watch;
  watch.tick(performance.now());
  setInterval(() => watch.tick(performance.now()), TICK_MS).unref();
  return watch;
}
