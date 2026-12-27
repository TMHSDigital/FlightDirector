// Putting long-idle flights to sleep (docs/SPEC.md, Flights asleep; #641): an idle Claude Code
// session holds hundreds of megabytes, so one at rest for long is ended and its row stays. The
// registry ends and wakes them (flights.ts); what may sleep, and when, is decided here.
import {
  DEFAULT_SLEEP_AFTER,
  type FlightInfo,
  type FlightRecord,
  flagValues,
  PERMISSION_MODES,
  type Settings,
  type SleepAfter,
  type SleepRecord,
} from '@fd/shared';
import { type MissionRecord, missionEnded } from './missions.js';
import { samePath } from './path-list.js';
import type { SessionChanges } from './transcript-tokens.js';

/** How often flights are looked at, and how many are put to sleep in one look. */
export const SLEEP_LOOK_MS = 30_000;
export const SLEEPS_PER_LOOK = 3;

/** What the registry knows of a flight besides its info. */
export interface SleepFacts {
  info: FlightInfo;
  /** A tile, a pop-out, or a phone shows it now. */
  shown: boolean;
  /** Claude's prompt box is on its screen, with nothing typed in it. */
  boxEmpty: boolean;
  /** A prompt is being typed, or was and is not taken yet; or its turn is being stopped. */
  typing: boolean;
  /** One of its calls waits on the user. */
  waiting: boolean;
  /** When it was last used: its turn ended, a key was pressed, it was last on screen, or it woke. */
  usedAt: number;
}

/** What others know of it. */
export interface SleepAround {
  mission: Pick<MissionRecord, 'landedAt' | 'abandonedAt'> | undefined;
  /** Programs its commands started that still run; null when that is not known. */
  running: number | null;
}

/** Why a flight cannot sleep now, whoever asks, in words for the user; null when it can. */
export function awakeReason(f: SleepFacts, around: SleepAround): string | null {
  const { info } = f;
  if (info.exit) return 'it has ended';
  if (info.role === 'assistant') return 'the Assistant does not sleep';
  if (info.signIn) return 'it is the sign-in';
  if (info.status === 'asleep') return 'it is asleep already';
  if (info.status === 'needs-you' || f.waiting) return 'it waits for your answer';
  if (info.status === 'scheduled') return 'it starts again by itself, on its schedule';
  if (info.status === 'paused' || info.continueAt !== undefined) return 'it continues by itself';
  if (info.status !== 'done' && info.status !== 'idle') return `it is ${info.status}`;
  if (around.mission && !missionEnded(around.mission as MissionRecord)) {
    return 'it is in a running mission';
  }
  if (info.queued || info.promptPending || f.typing) return 'a prompt waits to go in';
  if (info.settingUp) return 'it still has its setup step to run';
  if (info.local || info.choosing) return 'a menu or a command is open in its terminal';
  if (info.hooksMissing) return 'Claude Code sends FlightDirector nothing about it';
  if (!info.sessionId || !info.hasConversation) return 'it has no conversation to come back to';
  if (info.background?.length) return 'it has background work running';
  if (around.running) return 'something it started still runs';
  if (!f.boxEmpty) return 'its prompt box is not empty, or not on its screen yet';
  return null;
}

/** Whether a flight is put to sleep by itself now. */
export function sleepsNow(
  f: SleepFacts,
  around: SleepAround & { knowsRunning: boolean },
  settings: Pick<Settings, 'sleepAfter' | 'sleepRemote'>,
  now: number,
): boolean {
  const after = sleepAfterMs(settings.sleepAfter);
  if (after === null || f.shown || awakeReason(f, around) !== null) return false;
  // Where programs are watched, one that is not watched (yet) could have a server running.
  if (around.knowsRunning && around.running === null) return false;
  const { info } = f;
  // Its last message asks the user something: that is for them, not for a clock.
  if (info.asked) return false;
  // Out of reach of claude.ai and the Claude app while asleep: only if the user said so.
  if (info.remote && !settings.sleepRemote) return false;
  let since = f.usedAt;
  if (info.limit) {
    // Stopped by the usage limit: the user goes on once it has reset, which may be near.
    if (info.limit.resetAt === undefined) return false;
    since = Math.max(since, info.limit.resetAt);
  }
  return now - since >= after;
}

/** How long a flight rests before it sleeps, or null for never. */
export function sleepAfterMs(after: SleepAfter = DEFAULT_SLEEP_AFTER): number | null {
  return after === 'off' ? null : Number(after) * 60_000;
}

interface Registry {
  sleepFacts(): SleepFacts[];
  sleep(flightId: string): void;
}

/** Looks at the flights now and again, and puts to sleep those that have rested long enough. */
export class SleepWatch {
  readonly #registry: Registry;
  readonly #settings: () => Pick<Settings, 'sleepAfter' | 'sleepRemote'> | undefined;
  readonly #around: (info: FlightInfo) => SleepAround;
  readonly #knowsRunning: boolean;
  readonly #now: () => number;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    registry: Registry,
    options: {
      /** The settings as the daemon holds them; undefined until they are read. */
      settings: () => Pick<Settings, 'sleepAfter' | 'sleepRemote'> | undefined;
      around: (info: FlightInfo) => SleepAround;
      /** Whether this PC's programs are watched at all (Windows only). */
      knowsRunning: boolean;
      now?: () => number;
    },
  ) {
    this.#registry = registry;
    this.#settings = options.settings;
    this.#around = options.around;
    this.#knowsRunning = options.knowsRunning;
    this.#now = options.now ?? Date.now;
  }

  start(): void {
    this.#timer = setInterval(() => this.look(), SLEEP_LOOK_MS);
    this.#timer.unref();
  }

  dispose(): void {
    clearInterval(this.#timer);
  }

  look(): void {
    const settings = this.#settings();
    if (!settings || sleepAfterMs(settings.sleepAfter) === null) return;
    const now = this.#now();
    const due = this.#registry
      .sleepFacts()
      .filter((f) =>
        sleepsNow(f, { ...this.#around(f.info), knowsRunning: this.#knowsRunning }, settings, now),
      )
      .sort((a, b) => a.usedAt - b.usedAt);
    for (const f of due.slice(0, SLEEPS_PER_LOOK)) {
      try {
        this.#registry.sleep(f.info.id);
      } catch (err) {
        console.error(`daemon: flight ${f.info.id} could not be put to sleep:`, err);
      }
    }
  }
}

/** The saved flights that were asleep, to be put back on the board as they were. */
export const asleepRecords = (records: readonly FlightRecord[]) =>
  records.filter((r): r is FlightRecord & { asleep: SleepRecord } => r.asleep !== undefined);

/** Why a wake failed, from what Claude Code last said on its screen before it ended. */
export function wakeFailure(lines: readonly string[], exitCode: number): string {
  if (lines.some((l) => /No conversation found/i.test(l))) {
    return 'Claude Code no longer has its conversation';
  }
  const said = lines
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => /[a-z]{3}/i.test(l))
    .at(-1);
  const code = `Claude Code ended as it started (code ${exitCode})`;
  return said ? `${code}: ${said.slice(0, 200)}` : code;
}

export const NO_CHANGES: SessionChanges = { model: null, dirs: [], dropped: [] };

const without = (args: readonly string[], flag: string): string[] => {
  const at = args.indexOf(flag);
  return at === -1 ? [...args] : [...args.slice(0, at), ...args.slice(at + 2)];
};

/**
 * The flags to wake a flight with: its own, but in the permission mode its session was in last,
 * with the folders and on the model the user chose in it. The model is always said, since
 * Claude Code itself goes by the last reply: none may have come since the change, and plan mode
 * can answer with another model than the one chosen. Pure.
 */
export function wakeArgs(
  args: readonly string[],
  mode: string | undefined,
  changes: SessionChanges = NO_CHANGES,
): string[] {
  let own = changes.model === null ? [...args] : without(args, '--model');
  if (changes.model) own.push('--model', changes.model);
  const { dirs, dropped } = changes;
  if (dirs.length || dropped.length) {
    const kept = flagValues(own, '--add-dir').filter((d) => !dropped.some((x) => samePath(x, d)));
    const added = dirs.filter((d) => !kept.some((k) => samePath(k, d)));
    while (own.includes('--add-dir')) own = without(own, '--add-dir');
    own.push(...[...kept, ...added].flatMap((dir) => ['--add-dir', dir]));
  }
  if (mode === undefined) return own;
  const now = mode === 'default' ? 'manual' : mode;
  const at = own.indexOf('--permission-mode');
  if (at !== -1 && own[at + 1] === now) return own;
  const rest = without(own, '--permission-mode');
  // Another mode (bypass) is never asked for here: Claude Code goes back to it, or does not.
  return PERMISSION_MODES.some((m) => m === now) ? [...rest, '--permission-mode', now] : rest;
}
