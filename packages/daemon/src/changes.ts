// What changed on the board, for the Assistant's checks (docs/SPEC.md, Assistant, Autopilot): a
// journal of status changes, starts, exits, mission phases, and new cards and asks, read from a
// cursor so a check costs what changed, not how many flights there are. And which flights sit
// idle without the user having decided what to do with them. In memory only: a run starts afresh.
import {
  type ActivityFeed,
  type ActivityLine,
  type ActivityQuery,
  type ActivityShow,
  asksInBackground,
  type FlightInfo,
  type FlightStatus,
  type MissionInfo,
  type MissionPhase,
} from '@fd/shared';

export type ChangeKind =
  | 'flight-status'
  | 'flight-started'
  | 'flight-exited'
  | 'flight-closed'
  | 'mission-phase'
  | 'card-raised'
  | 'ask-raised';

export interface ChangeEntry {
  cursor: number;
  at: number;
  kind: ChangeKind;
  id: string;
  from?: string | null;
  to?: string;
  /** The flight's or mission's name then, for the Activity view: it may be closed since (#506). */
  name?: string;
  /** The turn this status ended was cut short by an error. */
  failed?: boolean;
}

/** The board as the journal reads it. */
export interface BoardSnapshot {
  flights: readonly FlightInfo[];
  missions: readonly MissionInfo[];
  /** The ids of the permission cards waiting. */
  cards: readonly string[];
  /** The ids of the Assistant's asks waiting. */
  asks: readonly string[];
}

/** What changed since a cursor, sorted by what to do about it. Flights as ids. */
export interface ChangeDigest {
  /** Where the next read starts. */
  cursor: number;
  /** The cursor is older than what the journal keeps, or from another run: read the whole board. */
  truncated: boolean;
  finished: string[];
  needsYou: string[];
  failed: string[];
  exited: string[];
  started: string[];
  /**
   * Every idle flight the user has not decided about, whenever it went idle, but those already in
   * finished or failed: each flight is in one list (#537).
   */
  idle: string[];
  /**
   * Missions whose phase changed (from, to), or whose crew finished, needs the user, or failed:
   * a running mission's flights are listed here and not in finished, needsYou, or failed, since
   * its Director steers them (#530). from and to are the same when only its crew changed.
   */
  missions: {
    id: string;
    name: string;
    from: string | null;
    to: string;
    crew?: Partial<Record<CrewList, string[]>>;
  }[];
  cardsWaiting: number;
  asksWaiting: number;
  /** How many more each capped list had. */
  more: Record<string, number>;
}

type CrewList = 'finished' | 'needsYou' | 'failed';

/** The most of each list one read returns. */
export const DIGEST_CAP = 200;
/** How many entries the journal keeps. */
export const JOURNAL_MAX = 10_000;

// Asleep is idle too (#641): falling asleep and waking are no news.
const IDLE: readonly FlightStatus[] = ['done', 'idle', 'asleep'];
const RUNNING_MISSION: readonly MissionPhase[] = ['planning', 'approval', 'working', 'integrating'];

/** The ids of the missions still running: their Director decides about their flights. */
const runningMissions = (missions: readonly Pick<MissionInfo, 'id' | 'phase'>[]) =>
  new Set(missions.filter((m) => RUNNING_MISSION.includes(m.phase)).map((m) => m.id));

/** A flight the journal follows: not the Assistant's own, not the sign-in. */
const followed = (f: FlightInfo) => f.role !== 'assistant' && !f.signIn;

/** What to call a flight: its name, or its folder's (as the app's flightLabel does). */
const flightName = (f: Pick<FlightInfo, 'cwd' | 'name'>) =>
  f.name ??
  (f.cwd
    .split(/[\\/]+/)
    .filter(Boolean)
    .at(-1) ||
    f.cwd);

/**
 * What a journal entry is in the Activity view (#506), or null for one that is no news there: a
 * turn starting, a flight closed by the user, a mission read back from an earlier run, and a
 * permission card, whose flight's own "needs you" says it. Pure.
 */
export function activityLine(e: ChangeEntry): ActivityLine | null {
  const line = (kind: ActivityLine['kind']): ActivityLine => ({
    cursor: e.cursor,
    at: e.at,
    kind,
    id: e.id,
    name: e.name ?? e.id,
  });
  switch (e.kind) {
    case 'flight-started':
      return line('started');
    case 'flight-status':
      if (e.to === 'needs-you') return line('needs-you');
      if (!IDLE.includes(e.to as FlightStatus)) return null;
      // Starting up to an empty prompt is not a finished turn.
      if (e.from === 'starting') return null;
      return line(e.failed ? 'failed' : 'finished');
    case 'flight-exited':
      return line(e.failed ? 'failed' : 'exited');
    case 'mission-phase':
      if (e.from === null && e.to !== 'planning') return null;
      return { ...line('mission'), phase: e.to as MissionPhase };
    case 'ask-raised':
      return { ...line('ask'), id: null, name: 'The Assistant' };
    default:
      return null;
  }
}

/** The kinds of line each filter shows; 'all' shows every one. */
const SHOWS: Record<Exclude<ActivityShow, 'all'>, readonly ActivityLine['kind'][]> = {
  'needs-you': ['needs-you', 'ask'],
  finished: ['finished'],
  errors: ['failed'],
  missions: ['mission'],
};

type FollowUp = { decision: 'leave' } | { decision: 'later'; until: number };

/** An answer as it is saved (assistant.json, #536): by its key, newest last. */
export type SavedFollowUp = { key: string; decision: 'leave' | 'later'; until?: number };

/** The most answers kept; past it the oldest is forgotten. */
export const MAX_FOLLOWUPS = 200;

/**
 * What an answer about a flight is kept by (#536): its Claude session, which a resume keeps, or
 * its id while it has none.
 */
const sessionKey = (sessionId: string) => `s:${sessionId}`;
const idKey = (id: string) => `f:${id}`;

export class ChangeJournal {
  readonly #max: number;
  readonly #now: () => number;
  /** Cursors start at the run's start time, so a cursor from an earlier run reads as too old. */
  readonly #base: number;
  #next: number;
  #entries: ChangeEntry[] = [];
  /** The cursor of the newest entry dropped; reads from before it are truncated. */
  #dropped: number;
  readonly #status = new Map<string, FlightStatus>();
  readonly #exited = new Set<string>();
  readonly #phase = new Map<string, MissionPhase>();
  readonly #cards = new Set<string>();
  readonly #asks = new Set<string>();
  /** What the user answered about idle flights, by sessionKey or idKey, oldest first. */
  readonly #followUps = new Map<string, FollowUp>();
  /** Each flight's Claude session, as last seen, so an answer given by flight id finds its key. */
  readonly #sessions = new Map<string, string>();
  readonly #save: ((list: SavedFollowUp[]) => void) | undefined;

  constructor({
    max = JOURNAL_MAX,
    now = Date.now,
    save,
  }: {
    max?: number;
    now?: () => number;
    /** Called with every answer whenever they change, to keep them past a restart (#536). */
    save?: (list: SavedFollowUp[]) => void;
  } = {}) {
    this.#max = max;
    this.#now = now;
    this.#save = save;
    this.#base = now();
    this.#next = this.#base;
    this.#dropped = this.#base;
  }

  /** The cursor a read from now would start at. */
  cursor(): number {
    return this.#next;
  }

  #add(
    kind: ChangeKind,
    id: string,
    from?: string | null,
    to?: string,
    more: Pick<ChangeEntry, 'name' | 'failed'> = {},
  ): void {
    this.#next += 1;
    this.#entries.push({
      cursor: this.#next,
      at: this.#now(),
      kind,
      id,
      ...(from !== undefined ? { from } : {}),
      ...(to !== undefined ? { to } : {}),
      ...more,
    });
    if (this.#entries.length > this.#max) {
      const gone = this.#entries.splice(0, this.#entries.length - this.#max);
      this.#dropped = gone.at(-1)?.cursor ?? this.#dropped;
    }
  }

  /** Record what differs from the last look. Called whenever flights, missions, cards, or asks change. */
  observe(board: BoardSnapshot): void {
    const seen = new Set<string>();
    for (const f of board.flights) {
      if (!followed(f)) continue;
      seen.add(f.id);
      if (f.sessionId) this.#sessions.set(f.id, f.sessionId);
      const last = this.#status.get(f.id);
      const name = flightName(f);
      // A menu open or a local command running (#682) is the user at work in its tile: no news,
      // and neither is the end of it.
      if (f.local && last !== undefined) continue;
      if (last === undefined) this.#add('flight-started', f.id, null, f.status, { name });
      // Done becoming idle (or back) is the user looking at it: no news, and what they decided holds.
      else if (last !== f.status && !(IDLE.includes(last) && IDLE.includes(f.status))) {
        this.#add('flight-status', f.id, last, f.status, {
          name,
          ...(f.turnError ? { failed: true } : {}),
        });
        // What the user decided was about the flight as it was; not a resumed flight starting up,
        // whose session they answered about (#536).
        if (last !== 'starting') this.#forget(f.id);
      }
      this.#status.set(f.id, f.status);
      if (f.exit && !this.#exited.has(f.id)) {
        this.#exited.add(f.id);
        this.#add('flight-exited', f.id, undefined, undefined, {
          name,
          ...(f.status === 'error' ? { failed: true } : {}),
        });
      }
    }
    for (const id of [...this.#status.keys()]) {
      if (seen.has(id)) continue;
      this.#status.delete(id);
      this.#exited.delete(id);
      // An answer kept by session stays: a resume closes the old flight and starts its session in
      // a new one (#536).
      if (this.#followUps.delete(idKey(id))) this.#changed();
      this.#sessions.delete(id);
      this.#add('flight-closed', id);
    }
    for (const m of board.missions) {
      const last = this.#phase.get(m.id);
      if (last !== m.phase) {
        this.#add('mission-phase', m.id, last ?? null, m.phase, { name: m.name });
      }
      this.#phase.set(m.id, m.phase);
    }
    for (const id of board.cards) if (!this.#cards.has(id)) this.#add('card-raised', id);
    this.#cards.clear();
    for (const id of board.cards) this.#cards.add(id);
    for (const id of board.asks) if (!this.#asks.has(id)) this.#add('ask-raised', id);
    this.#asks.clear();
    for (const id of board.asks) this.#asks.add(id);
  }

  #truncated(from: number): boolean {
    return from < this.#dropped || from > this.#next;
  }

  #since(from: number): ChangeEntry[] {
    return this.#entries.filter((e) => e.cursor > from);
  }

  /** The Activity view (#506): the newest lines that match, newest first. Reading changes nothing. */
  feed({ show, limit }: ActivityQuery): ActivityFeed {
    const lines: ActivityLine[] = [];
    let more = false;
    for (let i = this.#entries.length - 1; i >= 0; i--) {
      const line = activityLine(this.#entries[i] as ChangeEntry);
      if (!line || (show !== 'all' && !SHOWS[show].includes(line.kind))) continue;
      if (lines.length === limit) {
        more = true;
        break;
      }
      lines.push(line);
    }
    return { lines, more, since: this.#base };
  }

  /** What changed since `from`, against the board as it is now. Without `from`, only the cursor. */
  read(from: number | undefined, board: Pick<BoardSnapshot, 'flights' | 'missions'>): ChangeDigest {
    const digest: ChangeDigest = {
      cursor: this.#next,
      truncated: from !== undefined && this.#truncated(from),
      finished: [],
      needsYou: [],
      failed: [],
      exited: [],
      started: [],
      idle: [],
      missions: [],
      cardsWaiting: this.#cards.size,
      asksWaiting: this.#asks.size,
      more: {},
    };
    const cap = (key: keyof ChangeDigest & string, ids: string[]) => {
      if (ids.length > DIGEST_CAP) digest.more[key] = ids.length - DIGEST_CAP;
      return ids.slice(0, DIGEST_CAP);
    };
    const idle = this.idle(board.flights, board.missions).map((f) => f.id);
    if (from === undefined) {
      digest.idle = cap('idle', idle);
      return digest;
    }
    const now = new Map(board.flights.map((f) => [f.id, f]));
    const changed: string[] = [];
    const started: string[] = [];
    const exited: string[] = [];
    const phases = new Map<string, { from: string | null; to: string }>();
    for (const e of this.#since(from)) {
      if (e.kind === 'flight-status' || e.kind === 'flight-started') {
        if (!changed.includes(e.id)) changed.push(e.id);
        if (e.kind === 'flight-started' && !started.includes(e.id)) started.push(e.id);
      } else if (e.kind === 'flight-exited' && !exited.includes(e.id)) exited.push(e.id);
      else if (e.kind === 'mission-phase') {
        const before = phases.get(e.id);
        phases.set(e.id, { from: before ? before.from : (e.from ?? null), to: e.to as string });
      }
    }
    const finished: string[] = [];
    const needsYou: string[] = [];
    const failed: string[] = [];
    const running = runningMissions(board.missions);
    const crews = new Map<string, Partial<Record<CrewList, string[]>>>();
    for (const id of changed) {
      const f = now.get(id);
      if (!f) continue;
      const list: CrewList | null =
        f.status === 'needs-you'
          ? 'needsYou'
          : f.status === 'error' || (IDLE.includes(f.status) && f.turnError)
            ? 'failed'
            : IDLE.includes(f.status) && !f.exit
              ? 'finished'
              : null;
      if (!list) continue;
      const mission =
        f.constellation && running.has(f.constellation.id) ? f.constellation.id : null;
      if (!mission) {
        ({ finished, needsYou, failed })[list].push(id);
        continue;
      }
      const crew = crews.get(mission) ?? {};
      crew[list] = [...(crew[list] ?? []), id];
      crews.set(mission, crew);
    }
    digest.finished = cap('finished', finished);
    digest.needsYou = cap('needsYou', needsYou);
    digest.failed = cap('failed', failed);
    digest.exited = cap('exited', exited);
    const listed = new Set([...finished, ...failed]);
    digest.idle = cap(
      'idle',
      idle.filter((id) => !listed.has(id)),
    );
    digest.started = cap('started', started);
    const known = new Map(board.missions.map((m) => [m.id, m]));
    const ids = [...new Set([...phases.keys(), ...crews.keys()])];
    digest.missions = ids
      .map((id) => {
        const phase = phases.get(id);
        const to = phase?.to ?? known.get(id)?.phase ?? '';
        const crew = crews.get(id);
        return {
          id,
          name: known.get(id)?.name ?? id,
          from: phase ? phase.from : to,
          to,
          ...(crew ? { crew } : {}),
        };
      })
      .filter((m) => m.from !== m.to || m.crew)
      .slice(0, DIGEST_CAP);
    return digest;
  }

  /**
   * Record what the user decided about these idle flights: leave them (until they change), or
   * ask again in `minutes`. Returns the ids recorded.
   */
  followUp(ids: readonly string[], decision: 'leave' | 'later', minutes = 60): string[] {
    const until = this.#now() + minutes * 60_000;
    for (const id of ids) {
      const key = this.#keyOf(id);
      // Newest last, so the oldest is the one forgotten past MAX_FOLLOWUPS.
      this.#followUps.delete(key);
      this.#followUps.set(key, decision === 'leave' ? { decision } : { decision, until });
    }
    for (const key of this.#followUps.keys()) {
      if (this.#followUps.size <= MAX_FOLLOWUPS) break;
      this.#followUps.delete(key);
    }
    this.#changed();
    return [...ids];
  }

  /** The user (or the Assistant for them) acted on this flight: whatever was decided no longer holds. */
  clearFollowUp(id: string): void {
    this.#forget(id);
  }

  /**
   * Answers saved by an earlier run (#536). One given since this run started is newer and wins;
   * an "Ask me later" whose time has passed is dropped.
   */
  restore(list: readonly SavedFollowUp[]): void {
    const now = this.#now();
    const mine = new Map(this.#followUps);
    this.#followUps.clear();
    for (const f of list.slice(-MAX_FOLLOWUPS)) {
      if (f.decision === 'leave') this.#followUps.set(f.key, { decision: 'leave' });
      else if (f.until !== undefined && f.until > now) {
        this.#followUps.set(f.key, { decision: 'later', until: f.until });
      }
    }
    for (const [key, up] of mine) {
      this.#followUps.delete(key);
      this.#followUps.set(key, up);
    }
  }

  #keyOf(id: string): string {
    const session = this.#sessions.get(id);
    return session ? sessionKey(session) : idKey(id);
  }

  /** Drop what was decided about a flight, under either key it may have been given by. */
  #forget(id: string): void {
    const session = this.#sessions.get(id);
    const a = this.#followUps.delete(idKey(id));
    const b = session ? this.#followUps.delete(sessionKey(session)) : false;
    if (a || b) this.#changed();
  }

  #changed(): void {
    this.#save?.(
      [...this.#followUps].map(([key, up]) =>
        up.decision === 'leave' ? { key, decision: 'leave' } : { key, ...up },
      ),
    );
  }

  /**
   * Flights doing nothing that the user has not decided about: done or idle (or in the background
   * with a question for the user, #571), running, not the
   * Assistant's or the sign-in, not in a mission that is still running (its Director decides),
   * not about to go on by itself (a first prompt pending, a prompt queued, a continue after the
   * usage limit), and not left or deferred.
   */
  idle(
    flights: readonly FlightInfo[],
    missions: readonly Pick<MissionInfo, 'id' | 'phase'>[],
  ): FlightInfo[] {
    const running = runningMissions(missions);
    const now = this.#now();
    return flights.filter((f) => {
      if (!followed(f) || f.exit || !(IDLE.includes(f.status) || asksInBackground(f))) {
        return false;
      }
      // Not waiting on the user (#531): its first prompt is still to be typed, a prompt waits for
      // its turn to end, or it continues by itself once the usage limit resets.
      if (f.promptPending || f.queued || f.continueAt !== undefined) return false;
      if (f.constellation && running.has(f.constellation.id)) return false;
      const up =
        (f.sessionId ? this.#followUps.get(sessionKey(f.sessionId)) : undefined) ??
        this.#followUps.get(idKey(f.id));
      if (!up) return true;
      return up.decision === 'later' && now >= up.until;
    });
  }

  /**
   * Whether a check from `from` has anything to do: a relevant change since then (a flight
   * finishing, needing the user, failing, or exiting; a mission's phase; a new card or ask), an
   * idle flight still undecided, a first check, or a cursor too old to tell.
   */
  relevantSince(
    from: number | undefined,
    board: Pick<BoardSnapshot, 'flights' | 'missions'>,
  ): boolean {
    if (from === undefined || this.#truncated(from)) return true;
    if (this.idle(board.flights, board.missions).length > 0) return true;
    return this.#since(from).some(
      (e) =>
        (e.kind === 'flight-status' &&
          ['done', 'idle', 'needs-you', 'error'].includes(e.to as string)) ||
        e.kind === 'flight-exited' ||
        e.kind === 'mission-phase' ||
        e.kind === 'card-raised' ||
        e.kind === 'ask-raised',
    );
  }
}
