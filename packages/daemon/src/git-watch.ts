// Tells the UI when a flight's repo changed, so the git panel refreshes (docs/SPEC.md, Git
// panel). Uses Node's recursive fs.watch: on Windows it is the OS change feed, with no scan of
// the tree up front, which matters for big repos.
import { watch as fsWatch } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FlightRegistry } from './flights.js';
import { isInside } from './path-list.js';

export interface WatcherLike {
  close(): void;
  on(event: 'error', listener: (err: Error) => void): unknown;
}

export type WatchFn = (
  dir: string,
  listener: (event: string, filename: string | null) => void,
) => WatcherLike;

const defaultWatch: WatchFn = (dir, listener) =>
  fsWatch(dir, { recursive: true, persistent: false }, (event, filename) =>
    listener(event, filename === null ? null : filename.toString()),
  );

const DEBOUNCE_MS = 500;
/**
 * The longest a refresh is put off while changes keep coming. Without it a repo that never goes
 * quiet for DEBOUNCE_MS (a dev server writing a log, a long build) would never refresh.
 */
const MAX_WAIT_MS = 2000;

// Folders whose changes never matter to the panel: git's object store and logs, dependencies,
// and common build output.
const IGNORED_DIRS = new Set([
  'node_modules',
  'dist',
  'out',
  'build',
  'target',
  'obj',
  'coverage',
  '.next',
  '.turbo',
  '.gradle',
  '.venv',
  '__pycache__',
]);
const IGNORED_GIT = new Set(['objects', 'logs', 'lfs']);

/** Whether a change at this repo-relative path can be ignored. */
export function isIgnored(rel: string): boolean {
  const parts = rel.split(/[\\/]/);
  if (parts[0] === '.git') return IGNORED_GIT.has(parts[1] ?? '');
  return parts.some((p) => IGNORED_DIRS.has(p));
}

/**
 * The git folder of a linked worktree (or submodule) at `root`, where `.git` is a file naming it
 * (`gitdir: C:/repo/.git/worktrees/x`), or null for an ordinary checkout, whose `.git` folder is
 * under `root` already. A commit or checkout in a linked worktree changes files only there.
 */
export async function linkedGitDir(
  root: string,
  read: (file: string) => Promise<string> = (file) => readFile(file, 'utf8'),
): Promise<string | null> {
  try {
    const dir = /^gitdir: (.+)$/m.exec(await read(path.join(root, '.git')))?.[1]?.trim();
    return dir ? path.resolve(root, dir) : null;
  } catch {
    // A folder (an ordinary checkout), or unreadable: nothing more to watch.
    return null;
  }
}

/** Whether git ignores this repo-relative folder (`dir/`) in `root`. */
export type GitIgnores = (root: string, dir: string) => Promise<boolean>;

/** `git check-ignore -q` through a git runner: exit 0 is ignored, anything else is not. */
export function gitIgnoresWith(run: (cwd: string, args: string[]) => Promise<string>): GitIgnores {
  return (root, dir) =>
    run(root, ['check-ignore', '-q', '--', dir]).then(
      () => true,
      () => false,
    );
}

/** Folders whose ignore answer is kept per repo, until an ignore file changes. */
const MAX_IGNORE_ANSWERS = 2000;

interface Repo {
  watchers: WatcherLike[];
  /**
   * Whether git ignores each folder that changed (#291): a folder .gitignore names (a cache, a
   * temp folder, a log folder) can change all the time, and every change would run git status.
   */
  ignores: Map<string, boolean | Promise<boolean>>;
  flights: Set<string>;
  timer: ReturnType<typeof setTimeout> | null;
  /** When the first change of the refresh now waiting arrived. */
  since: number;
}

export class GitWatch {
  readonly #root: (cwd: string) => Promise<string | null>;
  readonly #announce: (flightId: string) => void;
  readonly #watch: WatchFn;
  readonly #repos = new Map<string, Repo>();
  readonly #flightRoot = new Map<string, string>();
  // Flights whose repo root is being looked up, so repeated calls start one lookup. Untracking a
  // flight drops its entry, which cancels that lookup (#385).
  readonly #pending = new Map<string, symbol>();
  // Flights whose folder is in no repo; looked up once, not on every flight change.
  readonly #noRepo = new Set<string>();
  // Folders whose changes never matter to a flight's panel, wherever they sit in a repo (one
  // that holds the home folder, for example): the app's own data and Claude Code's session files,
  // which change on every status change and every message.
  readonly #skip: readonly string[];
  readonly #gitDir: (root: string) => Promise<string | null>;
  readonly #gitIgnores: GitIgnores | null;

  constructor(
    root: (cwd: string) => Promise<string | null>,
    announce: (flightId: string) => void,
    {
      watch = defaultWatch,
      skip = [],
      gitDir = linkedGitDir,
      gitIgnores = null,
    }: {
      watch?: WatchFn;
      skip?: readonly string[];
      gitDir?: (root: string) => Promise<string | null>;
      gitIgnores?: GitIgnores | null;
    } = {},
  ) {
    this.#root = root;
    this.#announce = announce;
    this.#watch = watch;
    this.#skip = skip;
    this.#gitDir = gitDir;
    this.#gitIgnores = gitIgnores;
  }

  /**
   * A change at `rel` in a repo: announced unless git ignores its folder. The answer is kept per
   * folder, and forgotten when an ignore file changes; until it is known, the change waits for it.
   */
  #changedAt(root: string, repo: Repo, rel: string): void {
    const parts = rel.split(/[\\/]/);
    const name = parts.at(-1) ?? '';
    if (name === '.gitignore' || (parts[0] === '.git' && parts[1] === 'info')) repo.ignores.clear();
    const dir = parts.slice(0, -1).join('/');
    if (!this.#gitIgnores || dir === '' || parts[0] === '.git') {
      this.#changed(repo);
      return;
    }
    let known = repo.ignores.get(dir);
    if (known === undefined) {
      if (repo.ignores.size >= MAX_IGNORE_ANSWERS) repo.ignores.clear();
      const asked = this.#gitIgnores(root, `${dir}/`).catch(() => false);
      known = asked;
      repo.ignores.set(dir, asked);
      void asked.then((ignored) => {
        if (repo.ignores.get(dir) === asked) repo.ignores.set(dir, ignored);
      });
    }
    if (known === true) return;
    if (known === false) {
      this.#changed(repo);
      return;
    }
    void known.then((ignored) => {
      if (!ignored && this.#repos.get(root) === repo) this.#changed(repo);
    });
  }

  #skipped(root: string, rel: string): boolean {
    if (isIgnored(rel)) return true;
    const full = path.join(root, rel);
    return this.#skip.some((dir) => isInside(full, dir));
  }

  /** Start watching a flight's repo. Folders outside any repo are not watched. */
  async track(flightId: string, cwd: string): Promise<void> {
    if (
      this.#flightRoot.has(flightId) ||
      this.#pending.has(flightId) ||
      this.#noRepo.has(flightId)
    ) {
      return;
    }
    const lookup = Symbol(flightId);
    this.#pending.set(flightId, lookup);
    let root: string | null;
    let current = false;
    try {
      root = await this.#root(cwd);
    } finally {
      current = this.#pending.get(flightId) === lookup;
      if (current) this.#pending.delete(flightId);
    }
    // Untracked while that was looked up (and maybe tracked again since): watch nothing for it.
    if (!current) return;
    if (!root) {
      this.#noRepo.add(flightId);
      return;
    }
    this.#flightRoot.set(flightId, root);
    if (!this.#repos.has(root)) {
      const gitDir = await this.#gitDir(root).catch(() => null);
      // Untracked while that was read.
      if (this.#flightRoot.get(flightId) !== root) return;
      // Another flight of the same repo may have started the watch meanwhile.
      if (!this.#repos.has(root)) this.#open(root, gitDir);
    }
    this.#repos.get(root)?.flights.add(flightId);
  }

  /** Watch a repo's folder and, for a linked worktree, its git folder elsewhere. */
  #open(root: string, gitDir: string | null): void {
    const repo: Repo = {
      watchers: [],
      ignores: new Map(),
      flights: new Set(),
      timer: null,
      since: 0,
    };
    this.#repos.set(root, repo);
    const start = (dir: string, ignored: (rel: string) => boolean, inRoot: boolean) => {
      try {
        const watcher = this.#watch(dir, (_event, filename) => {
          if (filename === null) this.#changed(repo);
          else if (ignored(filename)) return;
          else if (inRoot) this.#changedAt(root, repo, filename);
          else this.#changed(repo);
        });
        repo.watchers.push(watcher);
        // A deleted or unreadable folder ends the watch; Stop hooks still refresh the panel.
        watcher.on('error', () => this.#closeRepo(root));
      } catch {
        // Cannot watch this folder; Stop hooks still refresh the panel.
      }
    };
    start(root, (rel) => this.#skipped(root, rel), true);
    // Its HEAD and index change on commit and checkout; its logs follow every one of those.
    if (gitDir) start(gitDir, (rel) => IGNORED_GIT.has(rel.split(/[\\/]/)[0] ?? ''), false);
  }

  /** Something changed in a repo: refresh its flights' panels once the changes pause. */
  #changed(repo: Repo): void {
    const now = Date.now();
    if (repo.timer) {
      // Put off long enough: let the refresh that is waiting go ahead.
      if (now - repo.since >= MAX_WAIT_MS) return;
      clearTimeout(repo.timer);
    } else {
      repo.since = now;
    }
    repo.timer = setTimeout(() => {
      repo.timer = null;
      for (const id of repo.flights) this.#announce(id);
    }, DEBOUNCE_MS);
  }

  /** Stop watching for a flight; the repo's watcher closes with its last flight. */
  untrack(flightId: string): void {
    this.#noRepo.delete(flightId);
    this.#pending.delete(flightId);
    const root = this.#flightRoot.get(flightId);
    if (!root) return;
    this.#flightRoot.delete(flightId);
    const repo = this.#repos.get(root);
    repo?.flights.delete(flightId);
    if (repo && repo.flights.size === 0) this.#closeRepo(root);
  }

  /** Refresh one flight's panel now, for example when Claude finishes a turn (Stop). */
  poke(flightId: string): void {
    this.#announce(flightId);
  }

  #closeRepo(root: string): void {
    const repo = this.#repos.get(root);
    if (!repo) return;
    if (repo.timer) clearTimeout(repo.timer);
    for (const watcher of repo.watchers) watcher.close();
    repo.watchers = [];
    if (repo.flights.size === 0) this.#repos.delete(root);
  }
}

/**
 * Keeps a GitWatch in step with the flights: it watches each running flight's repo, stops when the
 * flight exits, and refreshes a flight's panel whenever Claude finishes a turn (a Stop hook).
 */
export function wireGitWatch(
  registry: Pick<FlightRegistry, 'list' | 'onChange' | 'onHook'>,
  gitWatch: Pick<GitWatch, 'track' | 'untrack' | 'poke'>,
): void {
  registry.onChange(() => {
    for (const f of registry.list()) {
      if (f.exit) gitWatch.untrack(f.id);
      else void gitWatch.track(f.id, f.cwd);
    }
  });
  registry.onHook((flightId, payload) => {
    if (payload.hook_event_name === 'Stop') gitWatch.poke(flightId);
  });
}
