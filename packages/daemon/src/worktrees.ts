// Worktrees for launched flights (docs/SPEC.md, Launches). The daemon's only git writes: fixed
// `git worktree add` and `git worktree remove` argument arrays, never a shell string. Branch and
// base names are checked by the shared BranchName schema (never starting with -) and by git's own
// check-ref-format before use.
import { createHash } from 'node:crypto';
import { realpath, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  BranchName,
  type FlightWorktree,
  type NotCopied,
  RESERVED_DEVICE_NAME,
  type WorktreeSpec,
} from '@fd/shared';
import { z } from 'zod';
import { RequestError } from './errors.js';
import { GitError, type GitService, makeGitRunner, type RunGit } from './git.js';
import { longPath, PathListStore, pathKey, relativeBelow, samePath } from './path-list.js';
import { copyIntoWorktree } from './worktree-copy.js';

/**
 * Like runGit, with a longer timeout (adding a worktree checks out a whole tree) and the index
 * lock allowed, since these commands write.
 */
export const runGitWrite: RunGit = makeGitRunner({
  timeout: 300_000,
  maxBuffer: 8 * 1024 * 1024,
});

/** The longest worktree folder name: what is left of Windows' 260 characters is the repo's (#581). */
export const MAX_FOLDER_NAME = 40;

/**
 * A flight name as one safe folder name: Windows-reserved characters and trailing dots go. A long
 * one is cut to MAX_FOLDER_NAME with a short hash of the whole name, so two long names that start
 * alike (a mission's members: "<mission>-<member>") still get folders of their own (#581).
 */
export function folderName(name: string): string {
  const cleaned = name
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are not allowed in Windows file names
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/[. ]+$/, '')
    .trim();
  const clean =
    cleaned.length > MAX_FOLDER_NAME
      ? `${cleaned.slice(0, MAX_FOLDER_NAME - 9).replace(/[. ]+$/, '')}-${createHash('sha256')
          .update(cleaned)
          .digest('hex')
          .slice(0, 8)}`
      : cleaned;
  if (clean === '') return '-flight';
  // A reserved device name stays one with any extension after it, so aux.js and nul.x are too: the
  // part before the first dot is what Windows looks at (#401).
  return RESERVED_DEVICE_NAME.test(clean) ? clean.replace(/^[^.]*/, '$&-flight') : clean;
}

/**
 * Where a flight's worktree goes: <root>\<repo>\<flight>, with root defaulting to a .flights
 * folder beside the repo.
 */
export function worktreePath(repoRoot: string, flight: string, root?: string): string {
  // A repo at a drive root (P:\) has no name of its own: its drive letter stands in.
  const repo = path.basename(repoRoot) || folderName(repoRoot.replace(/[:\\/]+/g, ''));
  const base = root ?? path.join(path.dirname(repoRoot), '.flights');
  return path.join(base, repo, folderName(flight));
}

/**
 * Whether a repo is at a drive or share root (a `subst` drive, say): the default folder beside it
 * would be inside it, and every worktree a repository nested in its main checkout (#615).
 */
export function atDriveRoot(repoRoot: string): boolean {
  const resolved = path.resolve(repoRoot);
  return samePath(path.dirname(resolved), resolved);
}

export interface ListedWorktree {
  path: string;
  /** The branch checked out (without refs/heads/), or null when detached. */
  branch: string | null;
  /**
   * Why git keeps it locked, '' when locked with no reason; unset when not locked. A `git worktree
   * add` that was stopped part way leaves it locked "initializing" (#585).
   */
  locked?: string;
}

export interface ListedLaunchWorktree extends ListedWorktree {
  /** The main worktree's folder. */
  repo: string;
}

/** Parses `git worktree list --porcelain`. Pure. */
export function parseWorktreeList(out: string): ListedWorktree[] {
  const list: ListedWorktree[] = [];
  for (const block of out.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/);
    const wt = lines.find((l) => l.startsWith('worktree '));
    if (!wt) continue;
    const branch = lines.find((l) => l.startsWith('branch '));
    const locked = lines.find((l) => l === 'locked' || l.startsWith('locked '));
    list.push({
      path: path.normalize(wt.slice('worktree '.length)),
      branch: branch ? branch.slice('branch '.length).replace(/^refs\/heads\//, '') : null,
      ...(locked !== undefined ? { locked: locked.slice('locked'.length).trim() } : {}),
    });
  }
  return list;
}

/**
 * Where worktrees go: one folder for every repo, or a repo's own (by its root, as git names it;
 * Settings, Repos, #511). Unset means beside each repo.
 */
export type WorktreeRoot = string | ((repo: string) => Promise<string | undefined>) | undefined;

/** The root for `repo`, as git will report a worktree under it: 8.3 names written long (#337). */
async function rootOf(root: WorktreeRoot, repo: string): Promise<string | undefined> {
  const chosen = typeof root === 'function' ? await root(repo) : root;
  return chosen === undefined ? chosen : longPath(chosen);
}

/** A worktree as `WorktreeService.ensure` gives it: where to start, and whether this call made it. */
export type EnsuredWorktree = { cwd: string; worktree: FlightWorktree; created: boolean };

/** What `startInWorktree` starts in: with the repo's listed files it did not get (#639). */
export type ReadyWorktree = EnsuredWorktree & { notCopied: NotCopied[] };

/**
 * Start something in a worktree (#305): make it, or reuse the one there, then run `start` in it.
 * If `start` throws, nothing owns a worktree made for it, so a worktree this call made is removed
 * again, then `onRolledBack` runs (a mission's start deletes its new landing branch there), and
 * the error is thrown on. A reused worktree, and any branch, stay: the daemon's git writes are
 * limited (CLAUDE.md), and only a mission's own start deletes a branch it made. Only a worktree
 * this call made gets the files `copyFiles` lists for its repo (#639), before `start`.
 */
export async function startInWorktree<T>(
  worktrees: Pick<WorktreeService, 'ensure' | 'remove'>,
  where: {
    repo: string;
    flight: string;
    spec: WorktreeSpec;
    root?: WorktreeRoot;
    copyFiles?: (repo: string) => Promise<readonly string[]>;
  },
  start: (made: ReadyWorktree) => Promise<T>,
  onRolledBack?: () => Promise<unknown>,
): Promise<T> {
  const made = await worktrees.ensure(where.repo, where.flight, where.spec, where.root);
  try {
    const { repo, path: folder } = made.worktree;
    const files = made.created && where.copyFiles ? await where.copyFiles(repo) : [];
    return await start({ ...made, notCopied: await copyIntoWorktree(repo, folder, files) });
  } catch (err) {
    if (made.created) {
      await worktrees
        .remove(made.worktree, false)
        .then(onRolledBack)
        .catch((e: unknown) => console.error('daemon: could not remove worktree:', e));
    }
    throw err;
  }
}

/**
 * Whether a worktree of `repo` sits where launches put them: <root>\<repo>\<name> for the chosen
 * root, or the default .flights folder beside the repo (worktrees made before a root was chosen).
 * Pure.
 */
export function inWorktreeFolder(worktree: string, repo: string, root?: string): boolean {
  // Resolved first: `<folder>\..`, whose dirname is the folder, is the folder's parent.
  const parent = path.dirname(path.resolve(worktree));
  return [root, undefined].some((r) => samePath(parent, path.dirname(worktreePath(repo, 'x', r))));
}

export class WorktreeService {
  readonly #git: GitService;
  readonly #run: RunGit;
  /** Each repo's last worktree add, by pathKey: the next one in that repo waits for it. */
  readonly #adding = new Map<string, Promise<void>>();

  constructor(git: GitService, run: RunGit = runGitWrite) {
    this.#git = git;
    this.#run = run;
  }

  /**
   * The worktree for a flight named `flight` of the repo containing `repoPath`: reused if it is
   * already there on the same branch, otherwise created (and the branch too, from base, if it
   * does not exist). Resolves to the folder to start the flight in: the worktree, or the same
   * subfolder of it that `repoPath` is of the repo. `created` says whether this call made the
   * worktree, so a flight that then fails to start can remove it again.
   */
  async ensure(
    repoPath: string,
    flight: string,
    spec: WorktreeSpec,
    chosen?: WorktreeRoot,
  ): Promise<EnsuredWorktree> {
    const repo = await this.#git.root(repoPath);
    if (!repo) throw new GitError(`${repoPath} is not in a git repository.`);
    // One at a time in each repo: two git worktree adds at once (two missions started together,
    // or a Director starting two members) write the same .git and can fail on Windows.
    const key = pathKey(repo);
    const before = this.#adding.get(key) ?? Promise.resolve();
    const mine = before.then(() => this.#ensureIn(repo, repoPath, flight, spec, chosen));
    const settled = mine.then(
      () => undefined,
      () => undefined,
    );
    this.#adding.set(key, settled);
    void settled.then(() => {
      if (this.#adding.get(key) === settled) this.#adding.delete(key);
    });
    return mine;
  }

  async #ensureIn(
    repo: string,
    repoPath: string,
    flight: string,
    spec: WorktreeSpec,
    chosen?: WorktreeRoot,
  ): Promise<EnsuredWorktree> {
    const root = await rootOf(chosen, repo);
    if (root === undefined && atDriveRoot(repo)) {
      throw new RequestError(
        `${repo} is at the root of its drive, so there is no folder beside it for worktrees: choose a worktree folder in Settings, Worktrees, or for this repo in Settings, Repos`,
      );
    }
    const sub = await subfolder(repo, repoPath);
    let target = worktreePath(repo, flight, root);
    await this.#run(repo, ['check-ref-format', '--branch', spec.branch]).catch(() => {
      throw new GitError(`${spec.branch} is not a valid branch name.`);
    });

    const listed = parseWorktreeList(await this.#run(repo, ['worktree', 'list', '--porcelain']));
    // A worktree already on this branch beside it is the same flight's from before long names
    // were cut (#581): it is used where it is.
    const earlier = listed.find(
      (w) => w.branch === spec.branch && samePath(path.dirname(w.path), path.dirname(target)),
    );
    if (earlier && !listed.some((w) => samePath(w.path, target))) target = earlier.path;
    let existing = listed.find((w) => samePath(w.path, target));
    if (existing && !(await exists(target))) {
      // Its folder was deleted by hand. git lists it until the record is dropped, so drop the
      // record (nothing is left to lose; the branch stays) and add the worktree again.
      await this.#run(repo, ['worktree', 'remove', '--force', target]);
      existing = undefined;
    }
    if (existing) {
      // A git worktree add that was stopped part way (its time ran out, or the app stopped) left
      // it locked and maybe half checked out: never started in as if it were whole (#585).
      if (existing.locked?.startsWith('initializing')) {
        throw new GitError(
          `${target} is a worktree git never finished making. Remove it in a terminal with git worktree remove -f -f "${target}", then start again.`,
        );
      }
      if (existing.branch !== spec.branch) {
        throw new GitError(
          `${target} is already a worktree on ${existing.branch ?? 'a detached HEAD'}, not ${spec.branch}`,
        );
      }
    } else {
      if (await exists(target)) throw new RequestError(`The folder ${target} already exists.`);
      // git worktree add makes the folders above it: the daemon writes none itself (#389).
      const hasBranch = await this.#run(repo, [
        'rev-parse',
        '--verify',
        '--quiet',
        `refs/heads/${spec.branch}`,
      ]).then(
        () => true,
        () => false,
      );
      await this.#run(
        repo,
        hasBranch
          ? ['worktree', 'add', target, spec.branch]
          : ['worktree', 'add', '-b', spec.branch, target, spec.base ?? 'HEAD'],
      );
    }
    // What the Git panel compares the branch against: the launch's base, or else the branch the
    // repo has checked out (what HEAD meant when the branch was made). None when detached.
    const base = spec.base ?? (await this.#currentBranch(repo));
    return {
      cwd: path.join(target, sub),
      worktree: { repo, path: target, branch: spec.branch, ...(base ? { base } : {}) },
      created: !existing,
    };
  }

  /**
   * The local branches of `repo` named `pattern`, or under it when it names a folder of branches
   * (`constellation/refunds/`), exactly as git spells them. Unlike rev-parse, which on Windows
   * also finds `main` when asked for `Main`, a name is only listed in its own case.
   */
  async branches(repo: string, pattern: string): Promise<string[]> {
    const out = await this.#run(repo, [
      'for-each-ref',
      '--format=%(refname)',
      `refs/heads/${pattern}`,
    ]);
    return out
      .split(/\r?\n/)
      .filter(Boolean)
      .map((ref) => ref.replace(/^refs\/heads\//, ''));
  }

  /** The worktrees of `repo` that have one of these branches checked out. */
  async onBranches(
    repo: string,
    branches: ReadonlySet<string>,
  ): Promise<{ path: string; branch: string }[]> {
    const listed = parseWorktreeList(await this.#run(repo, ['worktree', 'list', '--porcelain']));
    return listed.flatMap((w) =>
      w.branch && branches.has(w.branch) ? [{ path: w.path, branch: w.branch }] : [],
    );
  }

  /** The branch checked out in `repo`, or undefined when detached or not a plain branch name. */
  currentBranch(repo: string): Promise<string | undefined> {
    return this.#currentBranch(repo);
  }

  async #currentBranch(repo: string): Promise<string | undefined> {
    const name = await this.#run(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).then(
      (out) => out.trim(),
      () => '',
    );
    return name !== 'HEAD' && BranchName.safeParse(name).success ? name : undefined;
  }

  /**
   * The launch worktrees of the repos containing `folders` (see inWorktreeFolder), never a main
   * worktree. A folder that is not in a repo is skipped.
   */
  async list(folders: readonly string[], root?: WorktreeRoot): Promise<ListedLaunchWorktree[]> {
    // Many folders share a repo (flights, resume offers, saved launches): find each folder's top
    // (cached), then list each top once, a few at a time.
    const tops = new Map<string, string>();
    const found = await mapLimit([...new Set(folders)], GIT_CONCURRENCY, (f) =>
      this.#git.cachedRoot(f),
    );
    for (const top of found) if (top) tops.set(pathKey(top), top);
    const listings = await mapLimit([...tops.values()], GIT_CONCURRENCY, (top) =>
      this.#run(top, ['worktree', 'list', '--porcelain']).then(parseWorktreeList, () => []),
    );
    // A linked worktree's top lists the same repo as its main one: keep each repo once.
    const repos = new Set<string>();
    const out: ListedLaunchWorktree[] = [];
    for (const listed of listings) {
      const main = listed[0];
      if (!main || repos.has(pathKey(main.path))) continue;
      repos.add(pathKey(main.path));
      // As git reports the worktrees under it, as ensure() makes them (#337, #483).
      const under = await rootOf(root, main.path);
      for (const w of listed.slice(1)) {
        if (inWorktreeFolder(w.path, main.path, under)) {
          out.push({ repo: main.path, path: w.path, branch: w.branch });
        }
      }
    }
    return out;
  }

  /**
   * How many files in the worktree have uncommitted changes (untracked files included). None for
   * a worktree whose folder was deleted by hand: nothing in it can be lost.
   */
  async changes(worktree: Pick<FlightWorktree, 'path'>): Promise<number> {
    if (!(await exists(worktree.path))) return 0;
    const out = await this.#run(worktree.path, [
      'status',
      '--porcelain',
      '--untracked-files=normal',
    ]);
    return out.split(/\r?\n/).filter(Boolean).length;
  }

  /**
   * Remove the worktree folder. The branch stays, so its commits are never lost. `force` also
   * throws away uncommitted changes.
   */
  async remove(worktree: Pick<FlightWorktree, 'repo' | 'path'>, force: boolean): Promise<void> {
    const listed = parseWorktreeList(
      await this.#run(worktree.repo, ['worktree', 'list', '--porcelain']),
    );
    // Only a path git lists as a worktree of this repo (never the main worktree) is removed.
    const known = listed.slice(1).find((w) => samePath(w.path, worktree.path));
    if (!known) throw new GitError(`${worktree.path} is not a worktree of ${worktree.repo}.`);
    // Git refuses a locked one, and only the user unlocks it (#585): said plainly.
    if (known.locked !== undefined) {
      throw new GitError(
        `${worktree.path} is locked${known.locked ? ` (${known.locked})` : ''}, so git will not remove it. Unlock or remove it in a terminal with git worktree remove -f -f.`,
      );
    }
    // A folder deleted by hand leaves only git's record of it, which git drops only when forced.
    const gone = !(await exists(worktree.path));
    await this.#run(worktree.repo, [
      'worktree',
      'remove',
      ...(force || gone ? ['--force'] : []),
      worktree.path,
    ]);
  }

  /**
   * Remove a worktree and its folder, trying again while something still holds a file in it (a
   * session that has just been stopped takes a moment to let go). Git drops its record of a
   * worktree before it deletes the folder, so a held file leaves the folder behind, no longer a
   * worktree; only then does the daemon delete the folder itself, and only one inside the
   * worktree folder for this repo that holds no `.git`. Uncommitted changes are never thrown
   * away: a worktree with any is refused by git, as in `remove`.
   */
  async removeAll(
    worktree: Pick<FlightWorktree, 'repo' | 'path'>,
    chosen?: WorktreeRoot,
    waitMs = REMOVE_WAIT_MS,
  ): Promise<void> {
    // As git reports the worktrees under it, as ensure() makes them (#337, #483).
    const root = await rootOf(chosen, worktree.repo);
    let last: unknown;
    for (let i = 0; i < REMOVE_TRIES; i++) {
      if (i > 0) await new Promise((r) => setTimeout(r, waitMs * i));
      const listed = async () =>
        parseWorktreeList(await this.#run(worktree.repo, ['worktree', 'list', '--porcelain']))
          .slice(1)
          .some((w) => samePath(w.path, worktree.path));
      try {
        if (await listed()) await this.remove(worktree, false);
      } catch (err) {
        last = err;
      }
      if (!(await exists(worktree.path))) return;
      const leftover =
        !(await listed().catch(() => true)) &&
        inWorktreeFolder(worktree.path, worktree.repo, root) &&
        !(await exists(path.join(worktree.path, '.git')));
      if (leftover) {
        await rm(worktree.path, {
          recursive: true,
          force: true,
          maxRetries: 3,
          retryDelay: 300,
        }).catch((err: unknown) => {
          last = err;
        });
        if (!(await exists(worktree.path))) return;
      }
    }
    throw last instanceof Error ? last : new GitError(`${worktree.path} could not be removed.`);
  }
}

/** How often removeAll tries, and how long it waits before each later try. */
export const REMOVE_TRIES = 4;
export const REMOVE_WAIT_MS = 1500;

/** How many git processes the worktree list runs at once. */
export const GIT_CONCURRENCY = 4;

/** `fn` over `items`, at most `limit` at a time, with results in the items' order. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const MAX_WORKTREE_REPOS = 200;
const WorktreeRepos = z.array(z.string().min(1)).max(MAX_WORKTREE_REPOS);

/**
 * worktree-repos.json: the repos the daemon made launch worktrees in, so Settings still lists
 * their worktrees once no live flight, resume offer, or saved launch points at the repo (an ad hoc
 * launch whose flight was closed).
 */
export class WorktreeRepoStore extends PathListStore {
  #seq = 0;
  readonly #added = new Map<string, number>();

  constructor(file: string | null) {
    super(file, WorktreeRepos, MAX_WORKTREE_REPOS);
  }

  /** Remember a repo a launch worktree was made (or reused) in. */
  add(repo: string): Promise<void> {
    this.#added.set(pathKey(repo), ++this.#seq);
    return this.update((repos) =>
      repos.some((r) => samePath(r, repo)) ? repos : [...repos, repo].slice(-MAX_WORKTREE_REPOS),
    );
  }

  /** A mark to take before listing worktrees, for `prune`. */
  mark(): number {
    return this.#seq;
  }

  /**
   * Forget the repos not in `keep` (gone, or with no launch worktrees left), except ones added
   * after `mark`, whose new worktree a listing that started earlier may not have seen.
   */
  prune(keep: readonly string[], mark: number): Promise<void> {
    return this.update((repos) =>
      repos.filter(
        (r) => keep.some((k) => samePath(k, r)) || (this.#added.get(pathKey(r)) ?? 0) > mark,
      ),
    );
  }
}

/**
 * Which subfolder of `repo` (git's own, real path of it) `folder` is, '' for the repo itself.
 * Compared by real paths: git answers with the real folder, so a repo reached through a junction,
 * a symlink, or a subst drive would otherwise look like a folder outside itself.
 */
async function subfolder(repo: string, folder: string): Promise<string> {
  const real = (p: string) => realpath(p).catch(() => path.resolve(p));
  return relativeBelow(await real(repo), await real(folder)) ?? '';
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}
