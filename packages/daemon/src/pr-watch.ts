// Each flight's pull request and its checks, for its row and the list view (docs/SPEC.md, Pull
// requests on the board; #643). Read with the Git panel's own fixed `gh pr view`, through the same
// cache, at a pace that stays far below GitHub's limits however many flights there are.
import type { FlightInfo, FlightPr, HookPayload, PrInfo } from '@fd/shared';
import { flightRoot } from './flights.js';
import type { PrAnswer } from './pr.js';

export const PR_TICK_MS = 5_000;
/** The most looks at once. With a tick every 5 seconds, that is also at most 24 a minute. */
export const PR_AT_ONCE = 2;
/** While checks run, or the branch has just moved: as soon as the cache lets go. */
export const PR_SOON_MS = 30_000;
/** A branch that has not moved, with nothing running. */
export const PR_STILL_MS = 2 * 60_000;
/** A merged or closed pull request, which seldom changes, and a branch with none to look for. */
export const PR_OVER_MS = 10 * 60_000;
/** A folder whose branch nothing said has changed: git is asked again only this often (#780). */
export const PR_HEAD_MS = 60 * 60_000;
/** How long a branch that moved is looked at often, and one whose flight just ended a turn. */
const MOVED_MS = 10 * 60_000;
const TURN_MS = 2 * 60_000;
/** No gh, or not signed in; and a rate limit: nothing is asked for this long. */
export const PR_NO_GH_MS = 10 * 60_000;
export const PR_LIMITED_MS = 15 * 60_000;
/** Any other failure (offline, not on GitHub) doubles its own wait, up to this. */
const FAILED_MAX_MS = 10 * 60_000;

/** The branch a flight's folder is on. */
export interface PrBranch {
  root: string;
  branch: string;
  commit: string;
  /** The repo's default branch: it has no pull request of its own to show. */
  isDefault: boolean;
}

/**
 * A pull request as a flight's row shows it. `before` is what the row showed until now: checks
 * that were pending and now fail are marked with when, for Houston.
 */
export function flightPr(pr: PrInfo, before: FlightPr | null | undefined, now: number): FlightPr {
  const state =
    pr.state === 'OPEN'
      ? pr.isDraft
        ? 'draft'
        : 'open'
      : pr.state === 'MERGED'
        ? 'merged'
        : 'closed';
  const has = (s: PrInfo['checks'][number]['state']) => pr.checks.some((c) => c.state === s);
  // What its checks said matters only until it is merged or closed.
  const checks = isOver(state)
    ? null
    : has('fail')
      ? 'failing'
      : has('pending')
        ? 'pending'
        : has('pass')
          ? 'passing'
          : null;
  const same = before?.number === pr.number ? before : null;
  const failedAt =
    checks !== 'failing' ? undefined : same?.checks === 'pending' ? now : same?.failedAt;
  return { number: pr.number, state, checks, ...(failedAt === undefined ? {} : { failedAt }) };
}

const isOver = (state: FlightPr['state']) => state === 'merged' || state === 'closed';

interface Look {
  /** What git last said of the folder, and when; undefined to ask it again (#780). */
  head: { value: PrBranch | null; folder: string; at: number } | undefined;
  /** When to look next. */
  due: number;
  branch: string | null;
  commit: string | null;
  /** Looked at often until then. */
  soonUntil: number;
  /** Failures in a row. */
  failed: number;
  running: boolean;
}

export class PrWatch {
  readonly #flights: () => readonly FlightInfo[];
  readonly #head: (folder: string) => Promise<PrBranch | null>;
  readonly #ask: (root: string, branch: string) => Promise<PrAnswer>;
  readonly #publish: (flightId: string, pr: FlightPr | null | undefined) => void;
  readonly #now: () => number;
  readonly #looks = new Map<string, Look>();
  #running = 0;
  #pausedUntil = 0;
  #timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: {
    flights: () => readonly FlightInfo[];
    head: (folder: string) => Promise<PrBranch | null>;
    /** The branch's pull request, from the cache the Git panel shares. */
    ask: (root: string, branch: string) => Promise<PrAnswer>;
    /** A pull request, null for a branch with none yet, undefined for nothing to say. */
    publish: (flightId: string, pr: FlightPr | null | undefined) => void;
    now?: () => number;
  }) {
    this.#flights = options.flights;
    this.#head = options.head;
    this.#ask = options.ask;
    this.#publish = options.publish;
    this.#now = options.now ?? Date.now;
  }

  start(): void {
    this.#timer ??= setInterval(() => void this.tick(), PR_TICK_MS);
    this.#timer.unref();
  }

  dispose(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** A flight ended a turn, in which it may have pushed: look at it soon. */
  turnEnded(flightId: string): void {
    const look = this.#looks.get(flightId);
    // One that fails keeps its wait: a repo that is not on GitHub is not asked every turn.
    if (look) look.head = undefined;
    if (!look || look.failed > 0) return;
    const now = this.#now();
    look.due = Math.min(look.due, now);
    look.soonUntil = Math.max(look.soonUntil, now + TURN_MS);
  }

  /** Something in a flight's repo changed, its branch perhaps: git is asked at the next look. */
  repoChanged(flightId: string): void {
    const look = this.#looks.get(flightId);
    if (look) look.head = undefined;
  }

  /** Look at the flights that are due, the longest waiting first, as many as there is room for. */
  async tick(): Promise<void> {
    const now = this.#now();
    const flights = this.#flights().filter(
      // The sign-in flight and the Assistant work on no branch.
      (f) => f.status !== 'starting' && !f.signIn && f.role !== 'assistant',
    );
    const ids = new Set(flights.map((f) => f.id));
    for (const id of this.#looks.keys()) if (!ids.has(id)) this.#looks.delete(id);
    const live = flights.filter((f) => {
      if (!f.worktreeRemoved) return true;
      // Its folder is gone, so what may still change is not known any more.
      if (f.pr === null || (f.pr && !isOver(f.pr.state))) this.#publish(f.id, undefined);
      return false;
    });
    if (now < this.#pausedUntil) return;
    const due = live
      .map((flight) => ({ flight, look: this.#lookOf(flight.id) }))
      .filter(({ look }) => !look.running && look.due <= now)
      .sort((a, b) => a.look.due - b.look.due)
      .slice(0, Math.max(0, PR_AT_ONCE - this.#running));
    await Promise.all(due.map(({ flight, look }) => this.#run(flight, look)));
  }

  #lookOf(id: string): Look {
    let look = this.#looks.get(id);
    if (!look) {
      look = {
        head: undefined,
        due: 0,
        branch: null,
        commit: null,
        soonUntil: 0,
        failed: 0,
        running: false,
      };
      this.#looks.set(id, look);
    }
    return look;
  }

  async #run(flight: FlightInfo, look: Look): Promise<void> {
    this.#running++;
    look.running = true;
    // A turn that ends while this runs may bring it forward again.
    look.due = this.#now() + PR_STILL_MS;
    const until = look.due;
    try {
      const next = await this.#look(flight, look);
      if (look.due === until) look.due = next;
    } catch {
      // git did not answer, or git or gh could not be run at all: what the row shows stands, as for
      // any other failure, with nothing in daemon.log.
      look.due = this.#now() + this.#wait(look);
    } finally {
      look.running = false;
      this.#running--;
    }
  }

  /** One failure more: how long until the next look. */
  #wait(look: Look): number {
    look.failed++;
    return Math.min(PR_SOON_MS * 2 ** look.failed, FAILED_MAX_MS);
  }

  /** The branch a flight is on: git's last answer while nothing in its repo has changed. */
  async #headOf(flight: FlightInfo, look: Look): Promise<PrBranch | null> {
    const folder = flightRoot(flight);
    const known = look.head;
    if (known?.folder === folder && this.#now() - known.at < PR_HEAD_MS) return known.value;
    const kept: NonNullable<Look['head']> = { value: null, folder, at: this.#now() };
    // Set first: a change while git runs clears it again, so that answer is not kept.
    look.head = kept;
    try {
      kept.value = await this.#head(folder);
      // No repo or no branch, which a commit or a checkout changes: ask again.
      if (!kept.value && look.head === kept) look.head = undefined;
    } catch (err) {
      look.head = undefined;
      throw err;
    }
    return kept.value;
  }

  /** Look at one flight, and say when to look again. */
  async #look(flight: FlightInfo, look: Look): Promise<number> {
    const head = await this.#headOf(flight, look);
    const now = this.#now();
    const branch = head && !head.isDefault ? `${head.root}\0${head.branch}` : null;
    // Another branch: what the row showed was the last one's.
    if (branch !== look.branch) {
      if (look.branch !== null || branch === null) this.#publish(flight.id, undefined);
      look.failed = 0;
    }
    if (look.commit !== null && head && head.commit !== look.commit)
      look.soonUntil = now + MOVED_MS;
    look.branch = branch;
    look.commit = head?.commit ?? null;
    if (!head || branch === null) return now + PR_STILL_MS;

    const answer = await this.#ask(head.root, head.branch);
    if ('failed' in answer) {
      if (answer.failed === 'gh') {
        this.#pausedUntil = this.#now() + PR_NO_GH_MS;
        for (const f of this.#flights()) this.#publish(f.id, undefined);
      } else if (answer.failed === 'limit') {
        this.#pausedUntil = this.#now() + PR_LIMITED_MS;
      }
      // What was known stands: it is more use than nothing while GitHub cannot be reached.
      return this.#now() + (answer.failed === 'other' ? this.#wait(look) : 0);
    }
    look.failed = 0;
    // As it is now: another look may have ended since this flight was listed.
    const before = this.#flights().find((f) => f.id === flight.id)?.pr;
    const pr = answer.pr && flightPr(answer.pr, before, this.#now());
    this.#publish(flight.id, pr);
    if (pr && isOver(pr.state)) return answer.at + PR_OVER_MS;
    const soon = pr?.checks === 'pending' || this.#now() < look.soonUntil;
    return answer.at + (soon ? PR_SOON_MS : PR_STILL_MS);
  }
}

/** Look again after each turn: that is when a flight pushes, or opens its pull request. */
export function wirePrWatch(
  registry: { onHook(listener: (flightId: string, payload: HookPayload) => void): void },
  watch: Pick<PrWatch, 'turnEnded'>,
): void {
  registry.onHook((flightId, payload) => {
    if (payload.hook_event_name === 'Stop') watch.turnEnded(flightId);
  });
}
