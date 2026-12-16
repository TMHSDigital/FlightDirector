// Conflict prediction for constellations (docs/SPEC.md, Constellation, step 3): which files would
// conflict if two members' branches, or a member's branch and the base, were merged today. Uses
// `git merge-tree --write-tree`, which touches no ref, index, or working tree.
import {
  capFiles,
  errorText,
  type FlightConflict,
  type FlightInfo,
  type HookPayload,
  landingBranch,
} from '@fd/shared';
import { failedRun, GitError, type RunGit, spawnGit } from './git.js';

/** The files a merge would conflict on: none means it merges cleanly. */
export type MergeTree = (repo: string, a: string, b: string) => Promise<string[]>;

/**
 * `git merge-tree --write-tree --name-only --no-messages -z` output as the conflicted files: the
 * merged tree's id, then each conflicted path, all NUL-terminated.
 */
export function parseMergeTree(stdout: string): string[] {
  return capFiles([...new Set(stdout.split('\0').slice(1).filter(Boolean))]);
}

/** The empty tree: attributes read from it select no merge driver. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/**
 * Runs merge-tree for real. Exit 0 is a clean merge, 1 a conflict; anything else is an error.
 * Attributes come from the empty tree, so a `merge=` attribute never selects a merge driver the
 * repo's own config names: git's built-in merge decides.
 */
export const runMergeTree: MergeTree = async (repo, a, b) => {
  const args = ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', a, b];
  const { err, stdout, stderr } = await spawnGit(repo, args, {
    timeout: 15_000,
    maxBuffer: 8 * 1024 * 1024,
    env: { GIT_OPTIONAL_LOCKS: '0', GIT_ATTR_SOURCE: EMPTY_TREE },
  });
  if (!err) return [];
  if (err.code === 1) return parseMergeTree(stdout);
  // With how git ended (its exit code, or SIGTERM for the timeout), which the log needs (#569).
  throw failedRun(args, err, stderr);
};

/** A failed conflict check as one daemon.log line: the pair, how git ended, and why. */
export function conflictCheckFailed(a: string, b: string, err: unknown): string {
  const ended =
    err instanceof GitError && err.run ? `, git ended with ${err.run.code ?? 'no code'}` : '';
  const why = errorText(err).split(/\r?\n/)[0];
  return `daemon: conflict check failed for ${a} and ${b}${ended}: ${why}; the last result is kept`;
}

/** Resolves a branch to its commit id, or null if it does not exist. */
export type RevParse = (repo: string, ref: string) => Promise<string | null>;

/** Whether commit `a` is already contained in `b`. */
export type IsAncestor = (repo: string, a: string, b: string) => Promise<boolean>;

/** The commit a branch was created at (its oldest reflog entry), or null if git no longer knows. */
export type BranchStart = (repo: string, branch: string) => Promise<string | null>;

/** A constellation member that can be compared: it has a worktree branch. */
interface Member {
  id: string;
  repo: string;
  branch: string;
  base: string | undefined;
  landing: string;
}

/** The members to compare, and the constellation's other flights (no branch to compare). */
function members(
  flights: readonly FlightInfo[],
  constellationId: string,
): { list: Member[]; others: string[] } {
  const list: Member[] = [];
  const others: string[] = [];
  for (const f of flights) {
    // The Director's branch is where members are merged, not a member to compare.
    if (f.constellation?.id !== constellationId || f.role === 'director') continue;
    if (f.worktree && !f.worktreeRemoved) {
      list.push({
        id: f.id,
        repo: f.worktree.repo,
        branch: f.worktree.branch,
        base: f.worktree.base,
        landing: landingBranch(f.constellation.name),
      });
    } else {
      others.push(f.id);
    }
  }
  return { list, others };
}

/**
 * Predicts conflicts for each constellation after a member stops, debounced per constellation.
 * Each pair's result is kept by the two commit ids, so merge-tree runs again only for a pair
 * where a branch moved; when no branch moved, nothing runs.
 */
export class ConflictWatch {
  readonly #flights: () => readonly FlightInfo[];
  readonly #publish: (flightId: string, conflicts: FlightConflict[], merged: boolean) => void;
  readonly #mergeTree: MergeTree;
  readonly #revParse: RevParse;
  readonly #isAncestor: IsAncestor;
  readonly #branchStart: BranchStart;
  readonly #delay: number;
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** `<commit a> <commit b>` to the files they conflict on. */
  readonly #pairs = new Map<string, string[]>();
  /** `<repo> <branch a> <branch b>` to the files the last check that ran found, kept when a
   * later check of the pair fails. */
  readonly #lastByName = new Map<string, string[]>();
  /** Runs in progress, so a check that ends after a newer one started does not publish. */
  readonly #running = new Map<string, Promise<void>>();

  constructor(options: {
    flights: () => readonly FlightInfo[];
    /** A member's conflicts, and whether its branch is already in the landing branch. */
    publish: (flightId: string, conflicts: FlightConflict[], merged: boolean) => void;
    mergeTree?: MergeTree;
    revParse: RevParse;
    isAncestor?: IsAncestor;
    branchStart?: BranchStart;
    delayMs?: number;
  }) {
    this.#flights = options.flights;
    this.#publish = options.publish;
    this.#mergeTree = options.mergeTree ?? runMergeTree;
    this.#revParse = options.revParse;
    this.#isAncestor = options.isAncestor ?? (async () => false);
    this.#branchStart = options.branchStart ?? (async () => null);
    this.#delay = options.delayMs ?? 2000;
  }

  /** Check this constellation again shortly; repeated calls within the delay make one check. */
  schedule(constellationId: string): void {
    clearTimeout(this.#timers.get(constellationId));
    this.#timers.set(
      constellationId,
      setTimeout(() => {
        this.#timers.delete(constellationId);
        this.check(constellationId).catch((err: unknown) =>
          console.error(`daemon: conflict check failed for constellation ${constellationId}:`, err),
        );
      }, this.#delay),
    );
  }

  /** Compare every pair of members, and each member with the base, then publish the results. */
  check(constellationId: string): Promise<void> {
    const previous = this.#running.get(constellationId) ?? Promise.resolve();
    // A check that failed must not stop the ones after it.
    const run = previous.catch(() => {}).then(() => this.#check(constellationId));
    this.#running.set(constellationId, run);
    const done = () => {
      if (this.#running.get(constellationId) === run) this.#running.delete(constellationId);
    };
    run.then(done, done);
    return run;
  }

  async #check(constellationId: string): Promise<void> {
    const { list, others } = members(this.#flights(), constellationId);
    // A member whose worktree is gone has no branch here to compare: clear what it showed.
    for (const id of others) this.#publish(id, [], false);
    if (list.length === 0) return;
    // Each member's own repo: a constellation can span several, which may share branch names
    // such as main (#487).
    const commits = new Map<string, string | null>();
    const commit = async (repo: string, ref: string) => {
      const key = `${repo}\0${ref}`;
      if (!commits.has(key)) commits.set(key, await this.#revParse(repo, ref).catch(() => null));
      return commits.get(key) ?? null;
    };
    const found = new Map<string, FlightConflict[]>(list.map((m) => [m.id, []]));
    const compare = async (repo: string, a: string, b: string): Promise<string[]> => {
      const [ca, cb] = [await commit(repo, a), await commit(repo, b)];
      // A branch with no commits of its own yet has nothing to conflict with.
      if (!ca || !cb || ca === cb) return [];
      const key = `${repo}\0${[ca, cb].sort().join(' ')}`;
      const named = `${repo}\0${[a, b].sort().join('\0')}`;
      let files = this.#pairs.get(key);
      if (!files) {
        try {
          files = await this.#mergeTree(repo, ca, cb);
        } catch (err) {
          // Not "merges cleanly": what the last check of these two branches found stands (#569).
          console.error(conflictCheckFailed(a, b, err));
          return this.#lastByName.get(named) ?? [];
        }
        if (this.#pairs.size >= MAX_PAIRS) this.#pairs.clear();
        this.#pairs.set(key, files);
      }
      if (this.#lastByName.size >= MAX_PAIRS) this.#lastByName.clear();
      this.#lastByName.set(named, files);
      return files;
    };
    // One merge-tree at a time per constellation keeps a large one from crowding out git.
    for (const [i, m] of list.entries()) {
      for (const other of list.slice(i + 1)) {
        if (m.repo !== other.repo) continue;
        const files = await compare(m.repo, m.branch, other.branch);
        if (files.length === 0) continue;
        found.get(m.id)?.push({ with: other.id, files });
        found.get(other.id)?.push({ with: m.id, files });
      }
      if (m.base) {
        const files = await compare(m.repo, m.branch, m.base);
        if (files.length > 0) found.get(m.id)?.push({ with: null, files });
      }
    }
    // Merged: the member's branch has commits of its own, all already in the landing branch.
    const merged = async (m: Member): Promise<boolean> => {
      const [tip, landing] = [await commit(m.repo, m.branch), await commit(m.repo, m.landing)];
      if (!tip || !landing) return false;
      if (m.base === m.landing) {
        // A mission member branches from the landing branch, which a fast-forward merge moves to
        // the member's own tip: its own commits are the ones since the commit it started at.
        const start = await this.#branchStart(m.repo, m.branch).catch(() => null);
        if (!start || tip === start) return false;
      } else if (m.base && tip === (await commit(m.repo, m.base))) {
        return false;
      }
      return this.#isAncestor(m.repo, tip, landing).catch(() => false);
    };
    for (const m of list) this.#publish(m.id, found.get(m.id) ?? [], await merged(m));
  }

  /** Stop pending checks (daemon shutdown). */
  dispose(): void {
    for (const t of this.#timers.values()) clearTimeout(t);
    this.#timers.clear();
  }
}

/** Kept pair results before the cache starts over; a few constellations stay well under it. */
const MAX_PAIRS = 2000;

/** A rev-parse through the daemon's read-only git runner. */
export function revParseWith(run: RunGit): RevParse {
  return async (repo, ref) => {
    try {
      return (await run(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim();
    } catch {
      return null;
    }
  };
}

/** An is-ancestor check through the daemon's read-only git runner (it fails when not). */
export function isAncestorWith(run: RunGit): IsAncestor {
  return async (repo, a, b) => {
    try {
      await run(repo, ['merge-base', '--is-ancestor', a, b]);
      return true;
    } catch {
      return false;
    }
  };
}

/** A branch's first commit from its reflog, through the daemon's read-only git runner. */
export function branchStartWith(run: RunGit): BranchStart {
  return async (repo, branch) => {
    try {
      const out = await run(repo, ['reflog', 'show', '--format=%H', `refs/heads/${branch}`]);
      return out.trim().split('\n').at(-1)?.trim() || null;
    } catch {
      return null;
    }
  };
}

/**
 * Check a member's constellation whenever it finishes a turn (its commits may have moved), and
 * when it starts, so a restart or resume shows its conflicts again.
 */
export function wireConflictWatch(
  registry: {
    onHook(listener: (flightId: string, payload: HookPayload) => void): void;
    find(flightId: string): FlightInfo | undefined;
  },
  watch: ConflictWatch,
): void {
  registry.onHook((flightId, payload) => {
    if (payload.hook_event_name !== 'Stop' && payload.hook_event_name !== 'SessionStart') return;
    const c = registry.find(flightId)?.constellation;
    if (c) watch.schedule(c.id);
  });
}
