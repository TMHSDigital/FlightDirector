// The mission log's git lines (docs/SPEC.md, Flight Director, step 5): when a Director's branch
// moves (it merged a member, or committed a fix), each new commit on it goes into the log. Read
// with fixed read-only git queries after the Director runs a shell command or finishes a turn.
import { type FlightInfo, type HookPayload, landingBranch } from '@fd/shared';
import type { RunGit } from './git.js';
import { type MissionService, missionEnded } from './missions.js';
import { SHELL_TOOLS } from './permissions.js';
import { GIT_CONCURRENCY, mapLimit } from './worktrees.js';

/** New commits logged at once, so a big merge does not flood the log. */
const MAX_LINES = 10;

/** `git log` lines as `<short sha> <subject>`, newest last. */
export function parseCommitLines(out: string): string[] {
  return out
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .reverse();
}

export class LandingWatch {
  readonly #missions: MissionService;
  readonly #run: RunGit;
  readonly #delay: number;
  readonly #seen = new Map<string, string>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** The look running for a mission, and those asked for meanwhile, which make one more (#491). */
  readonly #running = new Map<string, Promise<void>>();
  readonly #again = new Set<string>();
  // Priming, which a look waits for so it never logs a commit twice.
  #primed: Promise<void> = Promise.resolve();

  constructor(missions: MissionService, run: RunGit, delayMs = 1500) {
    this.#missions = missions;
    this.#run = run;
    this.#delay = delayMs;
  }

  /**
   * At daemon start: note where each unlanded mission's branch is, without logging, so commits
   * logged before the restart are not logged again. A few at a time, and the daemon does not
   * wait for it before it listens (#400): a look waits for it instead.
   */
  prime(): Promise<void> {
    const open = this.#missions.list().filter((m) => !missionEnded(m));
    this.#primed = mapLimit(open, GIT_CONCURRENCY, async (mission) => {
      const tip = await this.#tip(mission.repo, mission.name);
      if (tip) this.#seen.set(mission.id, tip);
    }).then(() => undefined);
    return this.#primed;
  }

  /** The commit a mission's branch is at, or '' when there is no branch (yet, or any more). */
  #tip(repo: string, name: string): Promise<string> {
    return this.#run(repo, [
      'rev-parse',
      '--verify',
      '--quiet',
      `refs/heads/${landingBranch(name)}`,
    ]).then(
      (out) => out.trim(),
      () => '',
    );
  }

  /** Look at a mission's branch again shortly; repeated calls within the delay make one look. */
  schedule(missionId: string): void {
    clearTimeout(this.#timers.get(missionId));
    this.#timers.set(
      missionId,
      setTimeout(() => {
        this.#timers.delete(missionId);
        this.check(missionId).catch((err: unknown) =>
          console.error(`daemon: could not read the branch of mission ${missionId}:`, err),
        );
      }, this.#delay),
    );
  }

  /**
   * Log the commits on the mission's branch since the last look (since the base, the first time).
   * One look at a time per mission: one asked for meanwhile runs once this one ends (#491).
   */
  check(missionId: string): Promise<void> {
    const running = this.#running.get(missionId);
    if (running) {
      this.#again.add(missionId);
      return running;
    }
    const run = (async () => {
      try {
        do {
          this.#again.delete(missionId);
          await this.#look(missionId);
        } while (this.#again.has(missionId));
      } finally {
        this.#running.delete(missionId);
      }
    })();
    this.#running.set(missionId, run);
    return run;
  }

  async #look(missionId: string): Promise<void> {
    await this.#primed.catch(() => {});
    const mission = this.#missions.get(missionId);
    if (!mission || missionEnded(mission)) return;
    const tip = await this.#tip(mission.repo, mission.name);
    if (!tip) return;
    const from = this.#seen.get(missionId) ?? mission.base;
    if (from === tip) return;
    const out = await this.#run(mission.repo, [
      'log',
      '--first-parent',
      `--max-count=${MAX_LINES}`,
      '--format=%h %s',
      `${from}..${tip}`,
    ]);
    for (const line of parseCommitLines(out)) {
      await this.#missions.log(missionId, { kind: 'git', text: `Your branch: ${line}` });
    }
    // Only once they are logged: a git log that failed is tried again on the next look (#491).
    this.#seen.set(missionId, tip);
  }

  dispose(): void {
    for (const t of this.#timers.values()) clearTimeout(t);
    this.#timers.clear();
  }
}

/** Look at a Director's branch after it runs a shell command or finishes a turn. */
export function wireLandingWatch(
  registry: {
    onHook(listener: (flightId: string, payload: HookPayload) => void): void;
    find(flightId: string): FlightInfo | undefined;
  },
  watch: LandingWatch,
): void {
  registry.onHook((flightId, payload) => {
    const event = payload.hook_event_name;
    const shell = event === 'PostToolUse' && SHELL_TOOLS.has(payload.tool_name ?? '');
    if (event !== 'Stop' && !shell) return;
    const f = registry.find(flightId);
    if (f?.role === 'director' && f.constellation) watch.schedule(f.constellation.id);
  });
}
