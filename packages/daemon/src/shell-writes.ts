// File ownership after the fact (docs/SPEC.md, Flight Director, step 3): a shell command that
// writes a file (`sed -i`, a redirect) never reaches the edit hook. After each member's turn, the
// files changed in its worktree are read with fixed read-only git queries, and the Director is
// noted of each one another member owns.
import { type FlightInfo, type HookPayload, ownerOf } from '@fd/shared';
import type { RunGit } from './git.js';
import { type MissionRecord, type MissionService, missionEnded } from './missions.js';

/**
 * `git status --porcelain=v1 -z --untracked-files=normal` as the changed files: each entry is
 * `XY <path>`, NUL-terminated, and a rename or copy is followed by the path it came from. A
 * renamed file counts under both names, since the old one is gone.
 */
export function parseStatusFiles(out: string): string[] {
  const files: string[] = [];
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i] as string;
    if (entry.length < 4) continue;
    files.push(entry.slice(3));
    const xy = entry.slice(0, 2);
    if (!/[RC]/.test(xy)) continue;
    const from = parts[++i];
    if (from && xy.includes('R')) files.push(from);
  }
  return files;
}

/**
 * Another member who owns a path inside the untracked folder `folder` (`dir/`, as
 * `--untracked-files=normal` lists a new folder instead of walking into it), by the literal part
 * of the owned path before any wildcard, or null.
 */
function ownerInside(folder: string, owners: MissionRecord['owners'], me: string): string | null {
  const inside = key(folder);
  for (const o of owners) {
    const literal = key(o.path.split(/[*?[{]/)[0] ?? '');
    if (literal.startsWith(inside) && literal !== inside && key(o.member) !== me) return o.member;
  }
  return null;
}

/** `git diff --name-only -z` as the files it names. */
export function parseNames(out: string): string[] {
  return out.split('\0').filter(Boolean);
}

/** A file a member changed that another member owns. */
export interface ShellWrite {
  file: string;
  owner: string;
}

const key = (s: string) => s.trim().toLowerCase();

/**
 * The changed files another member owns. A file the member changed with its edit tools is left
 * out: that edit was allowed when it was made, so the file was the member's (or nobody's) then.
 */
export function shellWrites(
  me: Pick<FlightInfo, 'name' | 'touched'>,
  changed: readonly string[],
  owners: MissionRecord['owners'],
): ShellWrite[] {
  const edited = new Set((me.touched ?? []).map(key));
  const found = new Map<string, ShellWrite>();
  for (const file of changed) {
    if (edited.has(key(file)) || found.has(key(file))) continue;
    const owner =
      ownerOf(file, owners) ??
      (file.endsWith('/') ? ownerInside(file, owners, key(me.name ?? '')) : null);
    if (owner && key(owner) !== key(me.name ?? '')) found.set(key(file), { file, owner });
  }
  return [...found.values()];
}

/** Files reported per mission that are remembered; older ones are forgotten. */
export const MAX_REPORTED = 500;
/** Files reported after one turn; the rest wait for the next. */
export const MAX_PER_TURN = 20;

export class ShellWriteWatch {
  readonly #flights: () => readonly FlightInfo[];
  readonly #missions: MissionService;
  readonly #tell: (missionId: string, text: string) => void;
  readonly #run: RunGit;
  /** `<member> <file>` already reported, by mission, so each is reported once. */
  readonly #reported = new Map<string, string[]>();

  constructor(options: {
    flights: () => readonly FlightInfo[];
    missions: MissionService;
    /** Notes the mission's Director. */
    tell: (missionId: string, text: string) => void;
    run: RunGit;
  }) {
    this.#flights = options.flights;
    this.#missions = options.missions;
    this.#tell = options.tell;
    this.#run = options.run;
  }

  /**
   * Read what a member has changed in its worktree (uncommitted, and committed since its base),
   * then log and note the Director of each file another member owns. Only for a member (never
   * the Director) of a running mission, with its worktree still there.
   */
  async check(flightId: string): Promise<void> {
    const me = this.#flights().find((f) => f.id === flightId);
    const missionId = me?.constellation?.id;
    if (!me || !missionId || me.role === 'director') return;
    if (!me.worktree || me.worktreeRemoved || !this.#live(missionId)) return;
    const { path: root, base } = me.worktree;
    const changed = parseStatusFiles(
      // normal, not all: all walks every untracked file, which in a big new folder takes minutes.
      await this.#run(root, ['status', '--porcelain=v1', '-z', '--untracked-files=normal']),
    );
    // Without a base (or when it is gone), only the uncommitted changes are looked at.
    const committed = base
      ? await this.#run(root, [
          'diff',
          '--name-only',
          '--no-renames',
          '-z',
          `${base}...HEAD`,
          '--',
        ]).then(parseNames, () => [])
      : [];
    // Read again: the owners may have changed while git ran.
    const mission = this.#live(missionId);
    if (!mission) return;
    const who = me.name ?? flightId;
    const reported = this.#reported.get(missionId) ?? [];
    const fresh = shellWrites(me, [...changed, ...committed], mission.owners)
      .filter((w) => !reported.includes(`${key(who)} ${key(w.file)}`))
      .slice(0, MAX_PER_TURN);
    if (fresh.length === 0) return;
    this.#reported.set(
      missionId,
      [...reported, ...fresh.map((w) => `${key(who)} ${key(w.file)}`)].slice(-MAX_REPORTED),
    );
    for (const { file, owner } of fresh) {
      this.#tell(missionId, `${who} changed ${file}, which ${owner} owns, outside the edit tools.`);
      await this.#missions.log(missionId, {
        kind: 'ownership',
        member: who,
        text: `Changed ${file}, which ${owner} owns, outside the edit tools.`,
      });
    }
  }

  #live(missionId: string): MissionRecord | undefined {
    const mission = this.#missions.get(missionId);
    return mission && !missionEnded(mission) ? mission : undefined;
  }
}

/**
 * Check a member's changes when it finishes a turn, after its hook is answered: the check never
 * holds a hook up, and its failure is only logged.
 */
export function wireShellWriteWatch(
  registry: { onHook(listener: (flightId: string, payload: HookPayload) => void): void },
  watch: ShellWriteWatch,
): void {
  registry.onHook((flightId, payload) => {
    if (payload.hook_event_name !== 'Stop') return;
    setImmediate(() => {
      watch
        .check(flightId)
        .catch((err: unknown) =>
          console.error(
            `daemon: could not check the turn of flight ${flightId} against file ownership:`,
            err,
          ),
        );
    });
  });
}
