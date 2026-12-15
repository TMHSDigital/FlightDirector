// What FlightDirector types to a mission's Director and its members, and when (docs/SPEC.md, Flight
// Director): the Director's inbox of notes about its crew, and a member's outbox of notes held
// until its turn ends. Split out of director.ts (#398).
import { type FlightInfo, memberLabel, PROMPTABLE } from '@fd/shared';
import type { FlightRegistry } from './flights.js';
import { type MissionService, missionEnded, missionFlights, missionPaused } from './missions.js';

/**
 * Types `text` into a flight as one prompt, if it can take one now: running, idle or done, with
 * no prompt of its own waiting to be taken, and no draft of the user's (pasting now would send
 * their half-written prompt along). Whether it was typed.
 */
function typeInto(registry: FlightRegistry, f: FlightInfo, text: string): boolean {
  if (!live(f)) return false;
  // The registry's own rule for what FlightDirector types (#426).
  return registry.promptFlights([f.id], text, false, true).sent.length > 0;
}

/**
 * One try-again timer: `schedule` runs `run` once after `ms` unless it is already waiting.
 * Unref'd, so a retry never keeps the daemon from exiting.
 */
class RetryTimer {
  readonly #ms: number;
  readonly #run: () => void;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(ms: number, run: () => void) {
    this.#ms = ms;
    this.#run = run;
  }

  schedule(): void {
    if (this.#timer !== undefined) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#run();
    }, this.#ms);
    this.#timer.unref();
  }

  dispose(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}

const live = (f: FlightInfo) => f.exit === null;

/**
 * A note as it is typed to a Director: marked as FlightDirector's, with any further lines of it
 * indented, so only the first line of a note ever starts with the mark.
 */
export function directorLine(note: string): string {
  return `[FlightDirector] ${note.trim().replace(/\s*[\r\n]+\s*/g, '\n  ')}`;
}

/** Notes kept for a Director that cannot take them yet. */
export const MAX_QUEUED_NOTES = 50;

/**
 * Notes FlightDirector types into a mission's Director, queued until it is idle or done (its
 * first prompt typed), then sent together as one prompt.
 */
export class DirectorInbox {
  readonly #registry: FlightRegistry;
  readonly #missions: MissionService;
  readonly #queued = new Map<string, string[]>();
  readonly #retry: RetryTimer;

  constructor(registry: FlightRegistry, missions: MissionService, retryMs = 1000) {
    this.#retry = new RetryTimer(retryMs, () => this.flush());
    this.#registry = registry;
    this.#missions = missions;
    registry.onChange(() => this.flush());
  }

  /** Queue a note for a mission's Director and send it as soon as the Director can take it. */
  tell(missionId: string, text: string): void {
    // A Director that is not running takes none, so only the newest are kept.
    const notes = [...(this.#queued.get(missionId) ?? []), text].slice(-MAX_QUEUED_NOTES);
    this.#queued.set(missionId, notes);
    this.flush();
  }

  /** Notes waiting for a mission's Director (for tests and the mission view). */
  queued(missionId: string): string[] {
    return [...(this.#queued.get(missionId) ?? [])];
  }

  flush(): void {
    if (this.#queued.size === 0) return;
    const flights = this.#registry.list();
    for (const [missionId, notes] of this.#queued) {
      // Gone, or over: a landed Director stays, but its crew's news is no longer its (#488).
      const mission = this.#missions.get(missionId);
      if (!mission || missionEnded(mission)) {
        this.#queued.delete(missionId);
        continue;
      }
      // Paused by the user (#510): held, and typed together when they resume it.
      if (missionPaused(mission)) continue;
      const { director } = missionFlights(missionId, flights);
      if (!director || !live(director) || director.promptPending) continue;
      if (!PROMPTABLE.includes(director.status)) continue;
      if (typeInto(this.#registry, director, notes.map(directorLine).join('\n'))) {
        this.#queued.delete(missionId);
      } else {
        // Not sent although idle or done: the user is writing to it, or a prompt was typed a
        // moment ago and Claude has not taken it yet. No change in the flight list may follow,
        // so try again shortly.
        this.#retry.schedule();
      }
    }
  }

  /** Stop retrying (daemon shutdown, tests). */
  dispose(): void {
    this.#retry.dispose();
  }
}

/** The longest note held for one member (a few follow-ups joined), in characters. */
export const MAX_HELD_NOTE = 8000;

/** What became of a prompt for a member: typed now, held, added to one already held, or no room. */
export type MemberSend = 'sent' | 'held' | 'joined' | 'full';

/**
 * Prompts for a mission's members. One is typed at once into a member that is idle or done;
 * otherwise it is held and typed when the member's turn ends, so a prompt in progress is never
 * typed over. One held note per member: a newer one joins it.
 */
export class MemberOutbox {
  readonly #registry: FlightRegistry;
  readonly #missions: MissionService;
  readonly #inbox: DirectorInbox;
  readonly #held = new Map<string, { text: string; waiting: ((typed: boolean) => void)[] }>();
  readonly #retry: RetryTimer;

  constructor(
    registry: FlightRegistry,
    missions: MissionService,
    inbox: DirectorInbox,
    retryMs = 1000,
  ) {
    this.#registry = registry;
    this.#missions = missions;
    this.#inbox = inbox;
    // Try again, then let go of whoever still waits on a note that could not be typed.
    this.#retry = new RetryTimer(retryMs, () => {
      this.flush();
      for (const note of this.#held.values()) {
        for (const then of note.waiting.splice(0)) then(false);
      }
    });
    registry.onChange(() => this.flush());
  }

  /** Type `text` into a member now if it can take a prompt, otherwise hold it for its turn's end. */
  send(member: FlightInfo, text: string): MemberSend {
    const held = this.#held.get(member.id);
    if (!held && !this.#paused(member) && typeInto(this.#registry, member, text)) return 'sent';
    const joined = held ? `${held.text}\n\n${text}` : text;
    if (joined.length > MAX_HELD_NOTE) return 'full';
    this.#held.set(member.id, { text: joined, waiting: held?.waiting ?? [] });
    // Idle or done, yet not typed (the user is writing to it, or a prompt was typed a moment
    // ago): no change in the flight list may follow, so try again shortly.
    if (PROMPTABLE.includes(member.status)) this.#retry.schedule();
    return held ? 'joined' : 'held';
  }

  /** Whether the member's mission is paused (#510): nothing is typed into it until resumed. */
  #paused(member: FlightInfo): boolean {
    const id = member.constellation?.id;
    const mission = id ? this.#missions.get(id) : undefined;
    return mission !== undefined && missionPaused(mission);
  }

  /** The note held for a member, if any (for tests). */
  held(flightId: string): string | undefined {
    return this.#held.get(flightId)?.text;
  }

  /**
   * Runs `then` once the note held for a member has been typed (true), or at once when none is
   * held (false). A note that still cannot be typed a moment later does not keep `then` waiting:
   * it runs with false and the note stays held.
   */
  after(flightId: string, then: (typed: boolean) => void): void {
    const held = this.#held.get(flightId);
    if (!held) {
      then(false);
      return;
    }
    held.waiting.push(then);
    this.#retry.schedule();
  }

  flush(): void {
    if (this.#held.size === 0) return;
    const flights = this.#registry.list();
    for (const [flightId, note] of this.#held) {
      const f = flights.find((x) => x.id === flightId);
      const missionId = f?.constellation?.id;
      const mission = missionId ? this.#missions.get(missionId) : undefined;
      const over = mission === undefined || missionEnded(mission);
      if (!f || !live(f) || !missionId || over) {
        this.#held.delete(flightId);
        if (f && missionId && !over) {
          this.#inbox.tell(
            missionId,
            `The note held for ${memberLabel(f)} was never typed: it ended first.`,
          );
        }
        for (const then of note.waiting) then(false);
        continue;
      }
      // Paused by the user (#510): kept until they resume the mission.
      if (missionPaused(mission)) continue;
      if (!PROMPTABLE.includes(f.status) || f.promptPending) continue;
      if (!typeInto(this.#registry, f, note.text)) {
        this.#retry.schedule();
        continue;
      }
      this.#held.delete(flightId);
      void this.#missions.log(missionId, {
        kind: 'director',
        member: memberLabel(f),
        text: 'Its turn ended, so the held note was sent.',
      });
      for (const then of note.waiting) then(true);
    }
  }

  /** Stop retrying (daemon shutdown, tests). */
  dispose(): void {
    this.#retry.dispose();
  }
}
