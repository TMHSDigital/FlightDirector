// Detailed logging (docs/SPEC.md, Detailed logging, #406): the daemon's trace of what the app does,
// one JSON line per event, in logs\trace-<run start>.jsonl. Off unless the user turns it on in
// Settings, Logs; while off an event costs one comparison and its payload is never built. No
// token, and no typed text, prompt, or terminal output unless the user also turns on Include
// content (redactTraceData). Electron main and the windows send their events here (accept), so
// one file holds them all, in the order they arrived. It never throws: a full disk must not
// break the app.
import { appendFile, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  HEALTH,
  type LoggingSettings,
  redactTraceData,
  type TraceAt,
  type TraceLevel,
  type TraceProc,
  traceLevelOn,
  type WindowTraceEvent,
} from '@fd/shared';

/** One line of the trace. `at` is when a window's event happened, when it is not when it was written. */
export interface TraceLine {
  t: number;
  seq: number;
  lvl: TraceAt;
  proc: TraceProc;
  c: string;
  e: string;
  id?: Record<string, string>;
  d?: unknown;
  at?: number;
}

type Data = Record<string, unknown> | (() => Record<string, unknown>);

/** A trace file grows to this, then the run goes on in the next one. */
export const TRACE_FILE_BYTES = 20 * 1024 * 1024;
/**
 * How many files one run keeps: past this, its oldest goes, so a run left logging for days keeps
 * its last 100 MB, not all of it (#453).
 */
export const TRACE_RUN_PARTS = 5;
/** How many runs' traces are kept: this one and the ones before it. */
export const TRACE_RUNS = 5;
/** An earlier run's trace older than this is deleted at the next start, as the activity record. */
export const TRACE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** How many events are kept in memory for the diagnostics report. */
const RECENT = 3000;
const FLUSH_MS = 250;

export interface TracerOptions {
  /** The logs folder, or null to keep the trace in memory only (tests, no data folder). */
  dir: string | null;
  now?: () => number;
  maxBytes?: number;
  keepRuns?: number;
  keepParts?: number;
  /** Replaces fs.appendFile in tests. */
  append?: (file: string, text: string) => Promise<void>;
}

/** A run's start as a file name part: 2026-12-10T09-00-00. */
const runName = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace(/:/g, '-');
const TRACE_FILE = /^trace-(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d)(?:\.\d+)?\.jsonl$/;

export class Tracer {
  readonly #now: () => number;
  readonly #maxBytes: number;
  readonly #keepRuns: number;
  readonly #keepParts: number;
  readonly #append: (file: string, text: string) => Promise<void>;
  #dir: string | null;
  #run: string;
  #part = 0;
  #size = 0;
  #level: TraceLevel = 'off';
  /** A level held for a while by Record a bug (#521), on top of the user's; never saved. */
  #floor: TraceLevel | null = null;
  #content = false;
  #seq = 0;
  #queue: string[] = [];
  #timer: ReturnType<typeof setTimeout> | null = null;
  #writing: Promise<void> = Promise.resolve();
  #recent: TraceLine[] = [];
  #pruned = false;
  /** The last write failed: said once, and again when one succeeds (#618). */
  #writeFailed = false;

  constructor({
    dir,
    now = Date.now,
    maxBytes = TRACE_FILE_BYTES,
    keepRuns = TRACE_RUNS,
    keepParts = TRACE_RUN_PARTS,
    append = (file, text) => appendFile(file, text, 'utf8'),
  }: TracerOptions) {
    this.#dir = dir;
    this.#now = now;
    this.#maxBytes = maxBytes;
    this.#keepRuns = keepRuns;
    this.#keepParts = keepParts;
    this.#append = append;
    this.#run = runName(now());
  }

  /** The logs folder (where daemon.log is too), or null when there is none. */
  directory(): string | null {
    return this.#dir;
  }

  /** Where the trace goes: the app's logs folder, once main.ts knows it. */
  configure(dir: string | null): void {
    this.#dir = dir;
    this.#pruned = false;
    // At start, whatever the level: with logging off nothing is written, so a flush would never
    // prune the traces of earlier runs (#622).
    if (dir) {
      this.#pruned = true;
      this.#writing = this.#writing.then(() => this.#prune()).catch(() => {});
    }
  }

  /** The user's setting: the level, and whether content may be written whole. */
  setLevel(settings: LoggingSettings | undefined): void {
    const level = settings?.level ?? 'off';
    const content = settings?.content === true;
    // Lines written with content hold what was typed whole: once content (or logging) is turned
    // off they are dropped from the recent ones Copy diagnostics takes, as the user is told to
    // expect (#596). Only when it is turned off: every settings save comes here, and a Record a bug
    // running with logging off (setFloor) keeps its lines.
    const turnedOff = this.#level !== 'off' && level === 'off';
    if ((this.#content && !content) || turnedOff) this.#recent = [];
    this.#level = level;
    this.#content = content;
  }

  level(): TraceLevel {
    return this.#level;
  }

  on(at: TraceAt): boolean {
    return traceLevelOn(this.#level, at) || (this.#floor !== null && traceLevelOn(this.#floor, at));
  }

  /** Write at least at `level` until it is set back to null, whatever the user's setting (#521). */
  setFloor(level: TraceLevel | null): void {
    this.#floor = level;
  }

  /** The file being written now, or null while nothing has been. */
  file(): string | null {
    if (!this.#dir || this.#seq === 0) return null;
    return this.#partFile(this.#dir, this.#part);
  }

  /** This run's file for one part: the first has no number. */
  #partFile(dir: string, part: number): string {
    return path.join(dir, `trace-${this.#run}${part ? `.${part}` : ''}.jsonl`);
  }

  info(c: string, e: string, id: Record<string, string> = {}, d?: Data): void {
    this.emit('info', 'daemon', c, e, id, d);
  }

  debug(c: string, e: string, id: Record<string, string> = {}, d?: Data): void {
    this.emit('debug', 'daemon', c, e, id, d);
  }

  trace(c: string, e: string, id: Record<string, string> = {}, d?: Data): void {
    this.emit('trace', 'daemon', c, e, id, d);
  }

  emit(
    at: TraceAt,
    proc: TraceProc,
    c: string,
    e: string,
    id: Record<string, string>,
    d?: Data,
    when?: number,
  ): void {
    if (!this.on(at)) return;
    try {
      const data = typeof d === 'function' ? d() : d;
      const line: TraceLine = {
        t: this.#now(),
        seq: ++this.#seq,
        lvl: at,
        proc,
        c,
        e,
        ...(Object.keys(id).length ? { id } : {}),
        ...(data !== undefined ? { d: redactTraceData(data, this.#content) } : {}),
        ...(when !== undefined ? { at: when } : {}),
      };
      this.#recent.push(line);
      if (this.#recent.length > RECENT) this.#recent.splice(0, this.#recent.length - RECENT);
      if (!this.#dir) return;
      this.#queue.push(`${JSON.stringify(line)}\n`);
      this.#timer ??= setTimeout(() => void this.flush(), FLUSH_MS);
      this.#timer.unref?.();
    } catch {
      // A payload that cannot be built or written is not worth an error of its own.
    }
  }

  /** Events from Electron main and the windows, written at debug and above; HEALTH at info. */
  accept(events: readonly WindowTraceEvent[]): void {
    if (!this.on('info')) return;
    for (const ev of events) {
      this.emit(ev.c === HEALTH ? 'info' : 'debug', ev.proc, ev.c, ev.e, ev.id ?? {}, ev.d, ev.t);
    }
  }

  /** The events from `since` to `until`, for the report of a recording (#521). */
  between(since: number, until: number): TraceLine[] {
    return this.#recent.filter((l) => l.t >= since && l.t <= until);
  }

  /** The events of the last `ms`, for the diagnostics report. */
  recent(ms: number): TraceLine[] {
    const since = this.#now() - ms;
    return this.#recent.filter((l) => l.t >= since);
  }

  /** Write what is queued; resolves once it is on disk (or could not be). */
  flush(): Promise<void> {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    const text = this.#queue.join('');
    this.#queue = [];
    this.#writing = this.#writing.then(async () => {
      if (!text || !this.#dir) return;
      try {
        if (!this.#pruned) {
          this.#pruned = true;
          await this.#prune();
        }
        await this.#append(this.file() as string, text);
        this.#size += Buffer.byteLength(text);
        if (this.#size > this.#maxBytes) {
          this.#part += 1;
          this.#size = 0;
          // Past the parts a run keeps, its oldest goes (#453).
          const oldest = this.#part - this.#keepParts;
          if (oldest >= 0) await rm(this.#partFile(this.#dir, oldest), { force: true });
        }
        if (this.#writeFailed) {
          this.#writeFailed = false;
          process.stderr.write('daemon: the detailed trace is being written again\n');
        }
      } catch (err) {
        // Logging never breaks the app, but a trace the user asked for that is not being written
        // is said once, straight to daemon.log, and again once it is written again (#618).
        if (!this.#writeFailed) {
          this.#writeFailed = true;
          process.stderr.write(
            `daemon: the detailed trace could not be written (${err instanceof Error ? err.message : String(err)}); events are lost until it can\n`,
          );
        }
      }
    });
    return this.#writing;
  }

  /** Whether the last write of the trace failed. */
  writeFailed(): boolean {
    return this.#writeFailed;
  }

  /**
   * The user's Delete traces (#622): every trace-*.jsonl in the logs folder, this run's too, after
   * what is queued now is written, and the recent lines Copy diagnostics would take. Never any
   * other file. How many files went.
   */
  deleteAll(): Promise<number> {
    this.#queue = [];
    this.#recent = [];
    const done = this.#writing.then(async () => {
      const dir = this.#dir;
      if (!dir) return 0;
      let count = 0;
      for (const f of await readdir(dir).catch(() => [] as string[])) {
        if (!TRACE_FILE.test(f)) continue;
        const file = path.join(dir, f);
        if (!(await stat(file).catch(() => null))?.isFile()) continue;
        await rm(file, { force: true });
        count++;
      }
      // This run's file is gone too: the next line starts it again.
      this.#size = 0;
      this.#part = 0;
      return count;
    });
    this.#writing = done.then(
      () => undefined,
      () => undefined,
    );
    return done;
  }

  /** Delete the traces of all but the newest runs before this one. Never any other file. */
  async #prune(): Promise<void> {
    const dir = this.#dir;
    if (!dir) return;
    const files = await readdir(dir).catch(() => [] as string[]);
    const runs = [...new Set(files.flatMap((f) => TRACE_FILE.exec(f)?.[1] ?? []))]
      .filter((r) => r !== this.#run)
      .sort()
      .reverse();
    // Past the last runs kept, and any run older than TRACE_MAX_AGE_MS: a trace written with
    // content goes in time even if logging is never turned on again (#622).
    const age = (run: string) =>
      this.#now() - Date.parse(`${run.slice(0, 10)}T${run.slice(11).replace(/-/g, ':')}Z`);
    const gone = new Set([
      ...runs.slice(Math.max(0, this.#keepRuns - 1)),
      ...runs.filter((r) => age(r) > TRACE_MAX_AGE_MS),
    ]);
    for (const f of files) {
      const run = TRACE_FILE.exec(f)?.[1];
      if (run && gone.has(run)) {
        const file = path.join(dir, f);
        if ((await stat(file).catch(() => null))?.isFile()) await rm(file, { force: true });
      }
    }
  }
}

/** The daemon's trace. Off until main.ts sets the level from the settings. */
export const trace = new Tracer({ dir: null });
