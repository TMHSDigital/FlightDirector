import {
  type ConstellationRef,
  type FlightInfo,
  FlightRecord,
  type FlightRole,
  type FlightStatus,
  type FlightWorktree,
  type SleepRecord,
} from '@fd/shared';
import type { CreateOptions } from './flights.js';
import { JsonFileWriter, keepAside, type ReadText, readIfExists } from './json-file.js';
import { isInside } from './path-list.js';
import { asleepRecords } from './sleep.js';

/** How many previous flights are offered at most. Ignored offers would otherwise pile up. */
export const MAX_PENDING = 20;

/** What decides whether live records changed: everything but when they were saved. */
function recordsKey(records: readonly FlightRecord[]): string {
  return JSON.stringify(records.map(({ savedAt: _, ...rest }) => rest));
}

/**
 * The previous flights worth offering: one record per Claude session (the newest), and only
 * the newest MAX_PENDING, in their saved order. Those that were asleep are not offers: they come
 * back as they were, however many (#641).
 */
export function carryOver(records: readonly FlightRecord[]): FlightRecord[] {
  const newest = new Map<string, FlightRecord>();
  for (const r of records) {
    const seen = newest.get(r.sessionId);
    if (!seen || r.savedAt >= seen.savedAt) newest.set(r.sessionId, r);
  }
  const keep = new Set(
    [...newest.values()]
      .filter((r) => !r.asleep)
      .sort((a, b) => b.savedAt - a.savedAt)
      .slice(0, MAX_PENDING),
  );
  return records.filter((r) => keep.has(r) || (r.asleep && newest.get(r.sessionId) === r));
}

/** The records in a parsed flights.json that pass the schema; one bad record drops only itself. */
export function validRecords(json: unknown): FlightRecord[] {
  if (!Array.isArray(json)) return [];
  return json.flatMap((r) => {
    const parsed = FlightRecord.safeParse(r);
    return parsed.success ? [parsed.data] : [];
  });
}

/**
 * flights.json in userData: what can be resumed after a Quit, crash, or reboot (docs/SPEC.md,
 * Lifecycle). It holds the previous run's flights still pending (not yet resumed or dismissed)
 * followed by this run's live flights, and is rewritten on every change. A missing file means
 * nothing to resume; a corrupt one is kept aside and only its valid records are offered. One that
 * exists but cannot be read (held by another process) or kept aside is not written over: saves
 * wait until a later one can read it. Without a file (tests), nothing is kept.
 */
export class ResumeLog {
  readonly #file: string | null;
  readonly #read: ReadText | undefined;
  readonly #writer: JsonFileWriter | null;
  #pending: FlightRecord[] = [];
  #live: FlightRecord[] = [];
  /** The live records last saved, without savedAt, or null when they must be written again. */
  #liveKey: string | null = null;
  #frozen = false;
  /** True while flights.json exists but has not been read, so it must not be written. */
  #unread = false;
  #loading: Promise<boolean> | null = null;
  /** How to read the live records, when a save waits for the end of this turn of the event loop. */
  #liveSoon: (() => FlightRecord[]) | null = null;
  readonly #savedListeners = new Set<() => void>();

  private constructor(file: string | null, read: ReadText | undefined) {
    this.#file = file;
    this.#read = read;
    this.#writer = file ? new JsonFileWriter(file) : null;
  }

  static async open(file: string | null, read?: ReadText): Promise<ResumeLog> {
    const log = new ResumeLog(file, read);
    if (file) {
      log.#unread = true;
      await log.#load();
    }
    return log;
  }

  /** Reads the pending records from flights.json; false if it could not, logged. */
  #load(): Promise<boolean> {
    const file = this.#file;
    if (!file) return Promise.resolve(true);
    this.#loading ??= (async () => {
      try {
        const raw = await readIfExists(file, this.#read);
        let pending: FlightRecord[] = [];
        if (raw !== null) {
          let json: unknown;
          try {
            json = JSON.parse(raw);
          } catch {
            if (!(await keepAside(file, 'not valid JSON'))) return false;
          }
          if (json !== undefined) {
            const records = validRecords(json);
            // The next save rewrites the file, so keep the original if anything in it was dropped.
            const dropped = !Array.isArray(json) || records.length !== json.length;
            if (dropped && !(await keepAside(file, 'some records do not match their schema'))) {
              return false;
            }
            pending = carryOver(records);
          }
        }
        this.#pending = pending;
        this.#unread = false;
        for (const listener of this.#savedListeners) listener();
        return true;
      } catch (err) {
        console.error('daemon: flights.json could not be read; not saving over it yet:', err);
        return false;
      } finally {
        this.#loading = null;
      }
    })();
    return this.#loading;
  }

  /**
   * True while flights.json exists but could not be read: this run's flights are not being saved
   * for resume. Each save tries the read again.
   */
  unsaved(): boolean {
    return this.#unread;
  }

  /** Called once flights.json has been read after all, so flights are saved again. */
  onSaved(listener: () => void): void {
    this.#savedListeners.add(listener);
  }

  /** Previous flights waiting for the user to resume or dismiss them. */
  pending(): FlightRecord[] {
    return [...this.#pending];
  }

  /**
   * The flights that were asleep when the last run ended, no longer offers: they go on the board,
   * and the next save has them among the live ones.
   */
  takeAsleep(): (FlightRecord & { asleep: SleepRecord })[] {
    const asleep = asleepRecords(this.#pending);
    this.#pending = this.#pending.filter((r) => !r.asleep);
    return asleep;
  }

  /** Remove a pending record to resume it; null if there is none with that id. */
  take(id: string): FlightRecord | null {
    const record = this.#pending.find((r) => r.id === id) ?? null;
    if (record) {
      this.#pending = this.#pending.filter((r) => r !== record);
      this.#save().catch((err) => console.error('daemon: saving flights.json failed:', err));
    }
    return record;
  }

  /**
   * Mark pending records whose cut-off turn their mission has been told of, so the next start
   * does not tell it again; they still resume as cut off (#612).
   */
  markCutOffTold(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return Promise.resolve();
    this.#pending = this.#pending.map((r) => (ids.includes(r.id) ? { ...r, cutOffTold: true } : r));
    return this.#save();
  }

  /** Moved work is back in this folder (#690): its flights resume without a question. */
  clearMoved(root: string): Promise<void> {
    const of = (r: FlightRecord) => r.moved !== undefined && isInside(r.cwd, root);
    if (!this.#pending.some(of)) return Promise.resolve();
    this.#pending = this.#pending.map((r) => {
      if (!of(r)) return r;
      const { moved: _moved, ...rest } = r;
      return rest;
    });
    return this.#save();
  }

  /** Drop one pending record, or all of them. */
  dismiss(id?: string): Promise<void> {
    this.#pending = id === undefined ? [] : this.#pending.filter((r) => r.id !== id);
    return this.#save();
  }

  /** The current run's resumable flights (live, with a session id). */
  saveLive(live: FlightRecord[]): Promise<void> {
    // Every flight-list change (each status change) lands here; only a change to what is saved
    // is written, so the same records with a new savedAt do not rewrite the file.
    const key = recordsKey(live);
    if (key === this.#liveKey && !this.#unread) return Promise.resolve();
    this.#live = live;
    this.#liveKey = key;
    return this.#save().catch((err: unknown) => {
      this.#liveKey = null;
      throw err;
    });
  }

  /**
   * saveLive once this turn of the event loop is done, with the records as they are then. A burst
   * of flight changes (a hundred flights' hooks at once) reads and compares the records once.
   */
  saveLiveSoon(read: () => FlightRecord[]): void {
    const queued = this.#liveSoon !== null;
    this.#liveSoon = read;
    if (!queued) setImmediate(() => this.#saveLiveNow());
  }

  #saveLiveNow(): void {
    const read = this.#liveSoon;
    this.#liveSoon = null;
    if (!read) return;
    this.saveLive(read()).catch((err) => console.error('daemon: saving flights.json failed:', err));
  }

  /** Stop writing. Called before Quit stops the PTYs, so those flights stay resumable. */
  freeze(): void {
    // A change from this same turn is still saved, as the flights were before Quit.
    this.#saveLiveNow();
    this.#frozen = true;
  }

  /** Resolves once pending writes have finished. */
  settled(): Promise<void> {
    return this.#writer?.settled() ?? Promise.resolve();
  }

  async #save(): Promise<void> {
    if (this.#frozen || !this.#writer) return;
    // Until flights.json has been read, a save would replace the previous run's resume offers.
    if (this.#unread && (!(await this.#load()) || this.#frozen)) return;
    // A resumed flight's session is live again; don't also keep it as pending.
    const liveSessions = new Set(this.#live.map((r) => r.sessionId));
    this.#pending = this.#pending.filter((r) => !liveSessions.has(r.sessionId));
    return this.#writer.write([...this.#pending, ...this.#live]);
  }
}

interface StartAgainSource {
  args: string[];
  muted?: boolean;
  handsOff?: boolean;
  name?: string | null;
  color?: string;
  worktree?: FlightWorktree | null;
  constellation?: ConstellationRef;
  role?: FlightRole | undefined;
  startedBy?: 'assistant' | undefined;
  touched?: string[];
  task?: string;
  issue?: number | undefined;
  signIn?: boolean;
  choosing?: boolean | undefined;
}

/**
 * How to start an exited flight again with a new conversation: it keeps the flags, Houston mute,
 * name, color, and worktree, but never the first prompt.
 */
export function restartOptions(src: StartAgainSource): CreateOptions {
  return {
    args: src.args,
    muted: src.muted ?? false,
    ...(src.handsOff ? { handsOff: true } : {}),
    ...(src.name ? { name: src.name } : {}),
    color: src.color,
    ...(src.worktree ? { worktree: src.worktree } : {}),
    ...(src.constellation ? { constellation: src.constellation } : {}),
    ...(src.role ? { role: src.role } : {}),
    ...(src.startedBy ? { startedBy: src.startedBy } : {}),
    ...(src.touched?.length ? { touched: src.touched } : {}),
    ...(src.task ? { task: src.task } : {}),
    ...(src.issue ? { issue: src.issue } : {}),
    // Started again, the sign-in flight signs in again.
    ...(src.signIn ? { signIn: true } : {}),
    // It ended with no conversation chosen: Claude Code's list opens again (#645).
    ...(src.choosing ? { conversation: 'pick' as const } : {}),
  };
}

/**
 * How to start a flight that resumes `sessionId`, from a saved record or an exited flight: the
 * same as restartOptions, plus the session.
 */
export function resumeOptions(
  src: StartAgainSource & { busy?: boolean },
  sessionId: string,
): CreateOptions {
  return {
    ...restartOptions(src),
    resumeSessionId: sessionId,
    // Its turn was cut off by the end of the last run: not finished until it is sent on (#553).
    ...(src.busy ? { interrupted: true } : {}),
  };
}

/**
 * This run's resumable flights: still running, with a Claude session and a conversation, and not
 * one whose worktree folder was removed. Never the Assistant: it resumes by itself, from its own
 * record (assistant.ts), and is not one of the offers.
 */
export function resumableRecords(
  flights: readonly FlightInfo[],
  now: number,
  /** What is kept of one asleep (#641), so the next run has it asleep too. */
  asleep: (flightId: string) => SleepRecord | undefined = () => undefined,
): FlightRecord[] {
  return flights
    .filter(
      (f) =>
        (f.stopped || f.endedByWindows || (f.status !== 'exited' && f.status !== 'error')) &&
        f.sessionId !== null &&
        f.hasConversation &&
        !f.worktreeRemoved &&
        f.role !== 'assistant',
    )
    .map((f) => ({ f, sleep: asleep(f.id) }))
    .map(({ f, sleep }) => ({
      id: f.id,
      cwd: f.cwd,
      args: f.args,
      sessionId: f.sessionId as string,
      muted: f.muted,
      ...(f.handsOff ? { handsOff: true } : {}),
      ...(f.name ? { name: f.name } : {}),
      color: f.color,
      ...(f.worktree ? { worktree: f.worktree } : {}),
      ...(f.constellation ? { constellation: f.constellation } : {}),
      ...(f.role ? { role: f.role } : {}),
      ...(f.startedBy ? { startedBy: f.startedBy } : {}),
      ...(f.touched?.length ? { touched: f.touched } : {}),
      ...(f.task ? { task: f.task } : {}),
      ...(f.issue ? { issue: f.issue } : {}),
      ...(f.moved ? { moved: f.moved } : {}),
      // A member resumed after a cut-off turn and not sent on since is still cut off: a second
      // Quit before then must not lose that (#553).
      ...(inATurn(f) || f.interrupted ? { busy: true } : {}),
      ...(sleep ? { asleep: sleep } : {}),
      savedAt: now,
    }));
}

/** Statuses of a flight in the middle of a turn, whose turn a run's end cuts off (#553). */
const IN_A_TURN: readonly FlightStatus[] = ['working', 'starting', 'needs-you', 'background'];
/** Whether its end now would cut off a turn. An open menu or a local command is none (#682). */
export const inATurn = (f: Pick<FlightInfo, 'status' | 'local'>): boolean =>
  IN_A_TURN.includes(f.status) && !f.local;
