// Reading the detailed trace (docs/SPEC.md, Detailed logging): the filters, the timeline line, and
// which files a run is, shared by `pnpm logs` (scripts/logs.mjs) and the app's own viewer (#520),
// so both say the same thing. It imports nothing: the script loads this file as it is, with
// Node's own type stripping, without a build.

/** The trace's levels, least first: a filter at one keeps it and those before it. */
const LEVELS = ['info', 'debug', 'trace'] as const;
type ReadLevel = (typeof LEVELS)[number];

/** The id filters and the id each one matches. */
const ID_FILTERS = { flight: 'flightId', mission: 'missionId', card: 'cardId' } as const;

/** One trace line as written (packages/daemon/src/trace.ts). */
export interface TraceFileLine {
  t: number;
  seq: number;
  lvl: string;
  proc: string;
  c: string;
  e: string;
  id?: Record<string, string>;
  d?: unknown;
}

/** What to keep: by id, part of the app, level, and time. */
export interface TraceFilters {
  flight?: string;
  mission?: string;
  card?: string;
  /** Any id. */
  id?: string;
  /** The part of the app: flights, hooks, http... */
  c?: string;
  level?: string;
  /** 10m, 2h, or a time; a time with no zone is local, as the timeline prints it. */
  since?: string;
}

/** "10m", "2h", or a date, as ms since epoch; NaN when it is none of these. */
export function sinceMs(text: string, now: number = Date.now()): number {
  const m = /^(\d+)([mh])$/.exec(text);
  if (m) return now - Number(m[1]) * (m[2] === 'h' ? 3_600_000 : 60_000);
  return Date.parse(text);
}

/**
 * The filters with the level in lower case, or the message for one that cannot be read (#454): a
 * level that is not info, debug, or trace drops every line, and a since that is not a time keeps
 * every line, both with no other sign.
 */
export function checkFilters<F extends TraceFilters>(
  f: F,
  now: number = Date.now(),
): { filters: F; error?: undefined } | { error: string; filters?: undefined } {
  const out = { ...f };
  if (out.level !== undefined) {
    out.level = out.level.toLowerCase();
    if (!(LEVELS as readonly string[]).includes(out.level)) {
      return { error: `--level must be ${LEVELS.join(', ')}; got "${f.level}".` };
    }
  }
  if (out.since !== undefined && Number.isNaN(sinceMs(out.since, now))) {
    return {
      error: `--since must be like 10m, 2h, or a time such as 2026-12-10T09:00; got "${f.since}".`,
    };
  }
  return { filters: out };
}

/** Whether a trace line passes the filters. */
export function matches(line: TraceFileLine, f: TraceFilters, now: number = Date.now()): boolean {
  const ids = line.id ?? {};
  for (const [flag, key] of Object.entries(ID_FILTERS)) {
    const wanted = f[flag as keyof typeof ID_FILTERS];
    if (wanted && ids[key] !== wanted) return false;
  }
  if (f.id && !Object.values(ids).includes(f.id)) return false;
  if (f.c && line.c !== f.c) return false;
  if (f.level && LEVELS.indexOf(line.lvl as ReadLevel) > LEVELS.indexOf(f.level as ReadLevel)) {
    return false;
  }
  if (f.since && line.t < sinceMs(f.since, now)) return false;
  return true;
}

/** The PC's local time of day, HH:MM:SS.mmm. */
function localTime(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}

/** One event as a timeline line: local time, level, where, what, its ids, and its data. */
export function formatLine(line: TraceFileLine): string {
  const ids = Object.entries(line.id ?? {}).map(([k, v]) => `${k}=${v}`);
  const parts = [
    localTime(line.t),
    line.lvl.padEnd(5),
    line.proc.padEnd(8),
    line.c,
    line.e,
    ...ids,
  ];
  if (line.d !== undefined) parts.push(JSON.stringify(line.d));
  return parts.join(' ');
}

/** A trace file's name: its run's start, and its part past the first. */
export const TRACE_FILE = /^trace-(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d)(?:\.(\d+))?\.jsonl$/;

/** The runs among these file names, oldest first. */
export function traceRuns(files: readonly string[]): string[] {
  const runs = files.flatMap((n) => TRACE_FILE.exec(n)?.[1] ?? []);
  return [...new Set(runs)].sort();
}

/**
 * The files of the runs wanted, in order: `all`, one run by its start, or the newest (`latest`
 * or none).
 */
export function traceFiles(files: readonly string[], run?: string): string[] {
  const runs = traceRuns(files);
  const wanted = run === 'all' ? runs : [run && run !== 'latest' ? run : runs.at(-1)];
  const of = (n: string) => TRACE_FILE.exec(n);
  return files
    .filter((n) => {
      const m = of(n);
      return m !== null && wanted.includes(m[1]);
    })
    .sort((a, b) => {
      const [ma, mb] = [of(a), of(b)];
      return (
        (ma?.[1] ?? '').localeCompare(mb?.[1] ?? '') || Number(ma?.[2] ?? 0) - Number(mb?.[2] ?? 0)
      );
    });
}

/** A line of a trace file, or null when it is not one. */
export function parseTraceLine(text: string): TraceFileLine | null {
  if (!text.trim()) return null;
  try {
    const line = JSON.parse(text) as TraceFileLine;
    return typeof line?.t === 'number' && typeof line.c === 'string' ? line : null;
  } catch {
    return null;
  }
}
