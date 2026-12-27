// Tells the UI when a flight's repo changed, so the git panel refreshes (docs/SPEC.md, Git
// panel). Uses Node's recursive fs.watch: on Windows it is the OS change feed, with no scan of
// the tree up front, which matters for big repos. It runs in a thread of its own (watch-thread.ts).
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FlightRegistry } from './flights.js';
import { isInside, samePath } from './path-list.js';
import { threadWatch } from './watch-thread.js';

export interface WatcherLike {
  close(): void;
  on(event: 'error', listener: (err: Error) => void): unknown;
}

export type WatchFn = (
  dir: string,
  listener: (event: string, filename: string | null) => void,
  /** Folders below `dir` that are not watched at all (#727). */
  skip?: readonly string[],
) => WatcherLike;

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

/** Which of these repo-relative folders (`dir/`) git ignores in `root`. */
export type GitIgnores = (root: string, dirs: readonly string[]) => Promise<ReadonlySet<string>>;

/** Git's refusal of a folder: 1 is the folder, 2 the submodule it is in, if it is in one. */
const BAD_FOLDER = /pathspec '(.+?)' is (?:in submodule '(.+?)'|beyond a symbolic link)/i;
/** How many times one batch is asked about again without the folders git refused. */
const MAX_ASK_AGAIN = 10;
/** Whether `dir` is the folder `top` or inside it; both with forward slashes. */
const isBelow = (top: string, dir: string) => `${dir}/`.startsWith(`${top.replace(/\/+$/, '')}/`);

/** The most characters of folders one `git check-ignore` run is given: Windows caps a command line. */
const MAX_ASK_CHARS = 20_000;

/**
 * `git check-ignore` through a git runner, many folders to a run and one run at a time (#568).
 * Starting git holds the daemon's loop for about 15 ms, and a package cache or a clone in a watched
 * repo changes hundreds of folders at once. A folder git cannot tell of is not ignored.
 */
export function gitIgnoresWith(run: (cwd: string, args: string[]) => Promise<string>): GitIgnores {
  const ask = async (root: string, dirs: readonly string[]): Promise<string[]> => {
    let left = dirs;
    for (let i = 0; i < MAX_ASK_AGAIN && left.length > 0; i++) {
      try {
        const out = await run(root, ['-c', 'core.quotepath=off', 'check-ignore', '--', ...left]);
        return out.split(/\r?\n/).filter(Boolean);
      } catch (err) {
        // Exit 1: none is ignored. A folder inside a submodule or past a link fails the whole
        // run, so the rest are asked about again without it and what else is there.
        const at = err instanceof Error ? BAD_FOLDER.exec(err.message) : null;
        const bad = at?.[2] ?? at?.[1];
        const rest = bad ? left.filter((dir) => !isBelow(bad, dir)) : left;
        if (rest.length === left.length) return [];
        left = rest;
      }
    }
    return [];
  };
  return async (root, dirs) => {
    const ignored = new Set<string>();
    for (let i = 0; i < dirs.length; ) {
      const batch: string[] = [];
      for (let chars = 0; i < dirs.length; i++) {
        const dir = dirs[i] as string;
        chars += dir.length + 3;
        if (batch.length > 0 && chars > MAX_ASK_CHARS) break;
        batch.push(dir);
      }
      for (const dir of await ask(root, batch)) ignored.add(dir);
    }
    return ignored;
  };
}

/** Folders whose ignore answer is kept per repo, until an ignore file changes. */
const MAX_IGNORE_ANSWERS = 2000;

interface Repo {
  watchers: WatcherLike[];
  /**
   * Whether git ignores each folder that changed (#291): a folder .gitignore names (a cache, a
   * temp folder, a log folder) can change all the time, and every change would run git status.
   */
  ignores: Map<string, boolean>;
  /** Folders that changed and wait for the next ask: one git runs at a time for a repo (#568). */
  unasked: Set<string>;
  /** The folders git is being asked about now, or null. */
  asking: ReadonlySet<string> | null;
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
  // Windows' own folders: left out only of a repo that holds them (a whole drive).
  readonly #system: readonly string[];
  readonly #gitDir: (root: string) => Promise<string | null>;
  readonly #gitIgnores: GitIgnores | null;

  constructor(
    root: (cwd: string) => Promise<string | null>,
    announce: (flightId: string) => void,
    {
      watch = threadWatch(),
      skip = [],
      system = [],
      gitDir = linkedGitDir,
      gitIgnores = null,
    }: {
      watch?: WatchFn;
      skip?: readonly string[];
      system?: readonly string[];
      gitDir?: (root: string) => Promise<string | null>;
      gitIgnores?: GitIgnores | null;
    } = {},
  ) {
    this.#root = root;
    this.#announce = announce;
    this.#watch = watch;
    this.#skip = skip;
    this.#system = system;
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
    if (name === '.gitignore' || (parts[0] === '.git' && parts[1] === 'info'))
      repo.ignores = new Map();
    const dir = parts.slice(0, -1).join('/');
    if (!this.#gitIgnores || dir === '' || parts[0] === '.git') {
      this.#changed(repo);
      return;
    }
    // Git never takes back a folder inside one it ignores, so an ignored parent answers for it.
    const above = parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
    if (above.some((folder) => repo.ignores.get(folder) === true)) return;
    if (repo.ignores.get(dir) === false) {
      this.#changed(repo);
      return;
    }
    if (repo.asking?.has(dir)) return;
    repo.unasked.add(dir);
    if (!repo.asking) void this.#askIgnores(root, repo, this.#gitIgnores);
  }

  /** Asks git about the folders that wait, all in one go, until none is left. */
  async #askIgnores(root: string, repo: Repo, gitIgnores: GitIgnores): Promise<void> {
    while (repo.unasked.size > 0 && this.#repos.get(root) === repo) {
      const dirs = repo.unasked;
      const answers = repo.ignores;
      repo.unasked = new Set();
      repo.asking = dirs;
      const ignored = await gitIgnores(
        root,
        [...dirs].map((dir) => `${dir}/`),
      ).catch(() => new Set<string>());
      if (this.#repos.get(root) !== repo) break;
      if (answers.size + dirs.size > MAX_IGNORE_ANSWERS) answers.clear();
      // An ignore file that changed meanwhile started a new set: these answers are not for it.
      for (const dir of dirs) answers.set(dir, ignored.has(`${dir}/`));
      if (ignored.size < dirs.size) this.#changed(repo);
    }
    repo.asking = null;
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
      unasked: new Set(),
      asking: null,
      flights: new Set(),
      timer: null,
      since: 0,
    };
    this.#repos.set(root, repo);
    // Never watched, not only ignored: a home folder's AppData changes many times a second (#727).
    const below = [...this.#skip, ...this.#system].filter(
      (dir) => isInside(dir, root) && !samePath(dir, root),
    );
    const start = (dir: string, ignored: (rel: string) => boolean, inRoot: boolean) => {
      try {
        const listener = (_event: string, filename: string | null) => {
          if (filename === null) this.#changed(repo);
          else if (ignored(filename)) return;
          else if (inRoot) this.#changedAt(root, repo, filename);
          else this.#changed(repo);
        };
        const watcher = this.#watch(dir, listener, inRoot ? below : []);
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
