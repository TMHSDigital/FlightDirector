// Read-only git queries for the git panel (docs/SPEC.md, Git panel). Every command is a fixed
// argument array run with execFile, never a shell string. Commands never take the index lock
// (GIT_OPTIONAL_LOCKS=0), so the panel cannot get in the way of Claude running git.
import type { ExecFileException } from 'node:child_process';
import { readFile, realpath, stat } from 'node:fs/promises';
import { devNull } from 'node:os';
import path from 'node:path';
import {
  BranchName,
  type CommitInfo,
  type DiffResponse,
  type DiffSpec,
  type FileChange,
  type FileText,
  type GitSummary,
  MAX_BRANCH_NAMES,
  type PrInfo,
} from '@fd/shared';
import { RequestError } from './errors.js';
import { flightEnv } from './flight-env.js';
import { LOG_FORMAT, parseLog, parseNameStatus, parseStatus } from './git-parse.js';
import { isInside } from './path-list.js';
import { type PrAnswer, PrCache } from './pr.js';
import type { PrBranch } from './pr-watch.js';
import { runProgram } from './program-thread.js';
import { trace } from './trace.js';

export type RunGit = (cwd: string, args: string[]) => Promise<string>;

/** A git command failed (or a commit id was malformed): also a refused request. */
export class GitError extends RequestError {
  /** The git command that failed, when one ran: its arguments and its exit code or signal. */
  run?: { args: readonly string[]; code: number | string | null };
}

/** A failed git run, as a GitError that says which command it was and how it ended. */
export function failedRun(
  args: readonly string[],
  err: { message: string; code?: unknown; signal?: unknown },
  stderr: string,
): GitError {
  const e = new GitError(stderr.trim() || err.message);
  const code = typeof err.code === 'number' || typeof err.code === 'string' ? err.code : null;
  e.run = { args: [...args], code: code ?? (typeof err.signal === 'string' ? err.signal : null) };
  return e;
}

/**
 * Whether git was ended before it answered, at its time limit: that says nothing of the repo,
 * while an exit code is an answer, "no repo here" among them (#782).
 */
const unanswered = (err: unknown): boolean =>
  err instanceof GitError && typeof err.run?.code === 'string' && /^SIG/.test(err.run.code);

/**
 * Whether a git command is one of the daemon's own writes (CLAUDE.md, Architecture rules): adding
 * or removing a worktree, the landing's fast-forward or ref move, deleting a mission's branch.
 * Their failures are logged; a read's are answered and not (#462).
 */
export function isGitWrite(args: readonly string[]): boolean {
  const [cmd, sub] = args;
  if (cmd === 'worktree') return sub === 'add' || sub === 'remove';
  if (cmd === 'branch') return args.includes('-d') || args.includes('-D');
  return cmd === 'merge' || cmd === 'update-ref';
}

/** Variables that would point git at another repository than the folder it runs in. */
const OTHER_REPO_VARS = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
]);

/**
 * The environment every git the daemon runs starts from (#614): the flights' cleaned one
 * (flightEnv: no hook token or Claude Code session variable from a terminal FlightDirector was
 * started in, as for gh), without the variables that would point it at another repository.
 */
export function gitEnv(
  env: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const out = flightEnv(env);
  for (const key of Object.keys(out)) {
    if (OTHER_REPO_VARS.has(key.toUpperCase())) delete out[key];
  }
  return out;
}

/**
 * Config set on every git run, above any repo's own: `git status` would otherwise run the command
 * a repo's core.fsmonitor names, before the user has trusted the folder in Claude, and the
 * daemon's few writes (worktree add and remove, a landing's merge, update-ref, and branch -d)
 * would run the repo's post-checkout, post-merge, and reference-transaction hooks. Hooks are
 * looked for under the null device, where there are none. Signatures are never checked, since
 * that runs the program a repo's gpg.program names (log.showSignature for the Git panel's log,
 * merge.verifySignatures for a landing's merge). A populated submodule is compared by its commit
 * only: looking inside it runs `git status` there, with its own config and filter drivers, which
 * repoGitEnv never reads. Filter drivers the repo's own config names are switched off on top of
 * this, per repo (repoGitEnv), and merge-tree reads no attributes (runMergeTree).
 */
export const NO_REPO_HOOKS: Record<string, string> = {
  GIT_CONFIG_COUNT: '7',
  GIT_CONFIG_KEY_0: 'core.fsmonitor',
  GIT_CONFIG_VALUE_0: 'false',
  GIT_CONFIG_KEY_1: 'core.hooksPath',
  GIT_CONFIG_VALUE_1: devNull,
  GIT_CONFIG_KEY_2: 'log.showSignature',
  GIT_CONFIG_VALUE_2: 'false',
  GIT_CONFIG_KEY_3: 'merge.verifySignatures',
  GIT_CONFIG_VALUE_3: 'false',
  GIT_CONFIG_KEY_4: 'diff.ignoreSubmodules',
  GIT_CONFIG_VALUE_4: 'dirty',
  GIT_CONFIG_KEY_5: 'status.submoduleSummary',
  GIT_CONFIG_VALUE_5: 'false',
  // A worktree sits deeper than the main checkout (<parent>\.flights\<repo>\<flight>): paths that
  // fit there can pass Windows' 260 characters here, which Git for Windows refuses unless this is
  // on (#581). It changes nothing else.
  GIT_CONFIG_KEY_6: 'core.longpaths',
  GIT_CONFIG_VALUE_6: 'true',
};

const FILTER_KEY = /^filter\.(.+)\.(?:clean|smudge|process)$/;
/** The same keys as a POSIX extended regex, for `git config --get-regexp`. */
const FILTER_KEY_ERE = '^filter\\..*\\.(clean|smudge|process)$';

/**
 * The filter drivers a repo's own config (local or worktree scope, includes followed) defines a
 * clean, smudge, or process command for, from `git config --show-scope --name-only` output.
 * Drivers from the user's own global or system config (Git LFS, say) are theirs and stay on.
 */
export function repoFilterDrivers(listing: string): string[] {
  const drivers = new Set<string>();
  for (const line of listing.split('\n')) {
    const [scope, key] = line.trim().split('\t');
    if ((scope !== 'local' && scope !== 'worktree') || !key) continue;
    const match = FILTER_KEY.exec(key);
    if (match?.[1]) drivers.add(match[1]);
  }
  return [...drivers];
}

/**
 * NO_REPO_HOOKS plus, for each filter driver, an empty clean, smudge, and process command and
 * required off, which git takes as no filter: `git status` would otherwise run a repo's clean
 * command and `git worktree add` its smudge command, before the folder is trusted in Claude.
 */
export function noRepoCommands(drivers: string[]): Record<string, string> {
  const env: Record<string, string> = { ...NO_REPO_HOOKS };
  let n = Number(NO_REPO_HOOKS.GIT_CONFIG_COUNT);
  for (const driver of drivers) {
    for (const [field, value] of [
      ['clean', ''],
      ['smudge', ''],
      ['process', ''],
      ['required', 'false'],
    ]) {
      env[`GIT_CONFIG_KEY_${n}`] = `filter.${driver}.${field}`;
      env[`GIT_CONFIG_VALUE_${n}`] = value as string;
      n++;
    }
  }
  env.GIT_CONFIG_COUNT = String(n);
  return env;
}

/** How long a folder's filter drivers are reused: git runs every few seconds per watched repo. */
const FILTER_REUSE_MS = 5000;
const filterCache = new Map<string, { at: number; env: Promise<Record<string, string>> }>();

/**
 * The config overrides for git run in `cwd`: NO_REPO_HOOKS plus the repo's own filter drivers
 * switched off. Listing them runs `git config`, which applies no filter and runs no hook. A folder
 * git cannot read gets NO_REPO_HOOKS alone (the command itself will fail there).
 */
export function repoGitEnv(cwd: string): Promise<Record<string, string>> {
  const now = Date.now();
  const cached = filterCache.get(cwd);
  if (cached && now - cached.at < FILTER_REUSE_MS) return cached.env;
  for (const [key, entry] of filterCache) {
    if (now - entry.at >= FILTER_REUSE_MS) filterCache.delete(key);
  }
  const env = runProgram(
    'git',
    ['config', '--show-scope', '--includes', '--name-only', '--get-regexp', FILTER_KEY_ERE],
    {
      cwd,
      env: { ...gitEnv(), ...NO_REPO_HOOKS, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      timeout: 15_000,
    },
    // Exit 1 is "no such keys": no drivers.
  ).then(({ err, stdout }) => noRepoCommands(err ? [] : repoFilterDrivers(stdout)));
  filterCache.set(cwd, { at: now, env });
  return env;
}

/**
 * Runs git once as the daemon runs every git command: an argument array (no shell), the repo's own
 * hooks, fsmonitor, and filter drivers off (repoGitEnv), no prompt, the C locale, and `env` on top.
 * Resolves with git's error (null on exit 0) and output; never rejects.
 */
export async function spawnGit(
  cwd: string,
  args: string[],
  options: { timeout: number; maxBuffer: number; env?: Record<string, string> },
): Promise<{ err: ExecFileException | null; stdout: string; stderr: string }> {
  const overrides = await repoGitEnv(cwd);
  const started = Date.now();
  const result = await runProgram('git', args, {
    cwd,
    env: { ...gitEnv(), ...overrides, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...options.env },
    maxBuffer: options.maxBuffer,
    timeout: options.timeout,
  });
  traceGit(cwd, args, result.err, Date.now() - started);
  return result;
}

/**
 * A git run in the detailed trace (#466): its folder, arguments (a URL's credentials taken out),
 * how it ended, and how long it took. The daemon's own writes at Info, every other run at Debug.
 * The arguments go under `argv`: `args` is how the trace names what a model wrote. The paths a
 * check-ignore asks about are only counted below Trace: there can be hundreds (#708).
 */
function traceGit(cwd: string, args: readonly string[], err: ExecFileException | null, ms: number) {
  const at = isGitWrite(args) ? 'info' : 'debug';
  if (!trace.on(at)) return;
  const paths =
    args.includes('check-ignore') && !trace.on('trace') ? args.indexOf('--') + 1 : args.length;
  trace.emit(at, 'daemon', 'git', args[0] ?? 'git', {}, () => ({
    cwd,
    argv: args.slice(0, paths).map((a) => a.replace(/\/\/[^/@\s]*@/, '//<credentials>@')),
    ...(paths < args.length ? { paths: args.length - paths } : {}),
    // Not `code`: the trace takes that name for a pairing code and never writes it.
    exit: err ? (err.code ?? err.signal ?? 'failed') : 0,
    ms,
  }));
}

/**
 * A git runner (see spawnGit): resolves with stdout, rejects on a non-zero exit or a timeout with
 * a GitError carrying git's own message. `env` is added on every run.
 */
export function makeGitRunner(options: {
  timeout: number;
  maxBuffer: number;
  env?: Record<string, string>;
}): RunGit {
  return async (cwd, args) => {
    const { err, stdout, stderr } = await spawnGit(cwd, args, options);
    if (err) throw failedRun(args, err, stderr);
    return stdout;
  };
}

/** Read-only queries. They never take the index lock, so the panel never blocks Claude's git. */
export const runGit: RunGit = makeGitRunner({
  timeout: 15_000,
  maxBuffer: 32 * 1024 * 1024,
  env: { GIT_OPTIONAL_LOCKS: '0' },
});

const MAX_COMMITS = 50;
const RECENT_COMMITS = 20;
/** The most files the panel lists in each change list; the summary's totals count the rest. */
export const MAX_LISTED_CHANGES = 500;
/** Files above this are not sent to the diff view. */
export const MAX_DIFF_BYTES = 2 * 1024 * 1024;

/**
 * Runs work for a key at most once at a time. A call while a run is going joins a single next
 * run, started when that one ends, so every caller gets a result begun after it asked and calls
 * that pile up while git is slow cost one more run, not one each.
 */
export class Coalescer<T> {
  readonly #runs = new Map<string, { current: Promise<T>; next: Promise<T> | null }>();

  run(key: string, work: () => Promise<T>): Promise<T> {
    const entry = this.#runs.get(key);
    if (!entry) return this.#start(key, work);
    entry.next ??= entry.current.then(
      () => this.#start(key, work),
      () => this.#start(key, work),
    );
    return entry.next;
  }

  #start(key: string, work: () => Promise<T>): Promise<T> {
    const entry: { current: Promise<T>; next: Promise<T> | null } = {
      current: Promise.resolve().then(work),
      next: null,
    };
    this.#runs.set(key, entry);
    const done = () => {
      if (this.#runs.get(key) === entry && entry.next === null) this.#runs.delete(key);
    };
    entry.current.then(done, done);
    return entry.current;
  }
}

/**
 * How long a folder's repo root is reused for the Git view's requests. They arrive on every repo
 * change, and the root only changes when a repo is created or removed around the folder.
 */
export const ROOT_REUSE_MS = 5000;

/** How long a glance waits for git: longer than a summary takes on a PC with time to spare. */
export const GLANCE_WAIT_MS = 1000;
/** Summaries kept for a glance at a repo whose git is slow. */
const MAX_KEPT_SUMMARIES = 100;

/** A git summary as far as it is known, and what to say when it is missing or not from now (#729). */
export interface GitGlance {
  git: GitSummary | null;
  note?: string;
}

export class GitService {
  readonly #run: RunGit;
  readonly #prs: PrCache;
  readonly #now: () => number;
  /** Each folder's repo root, reused for ROOT_REUSE_MS after it was asked for. */
  readonly #roots = new Map<string, { at: number; root: Promise<string | null> }>();
  /** One summary at a time per repo root and base, however often the panel asks. */
  readonly #summaries = new Coalescer<GitSummary>();
  /** Each folder's last summary, by folder and base, for a glance (#729). */
  readonly #kept = new Map<string, { at: number; git: GitSummary }>();
  readonly #noRepo: (cwd: string) => boolean;

  constructor(
    run: RunGit = runGit,
    prs: PrCache = new PrCache(),
    now: () => number = Date.now,
    /** Folders that are never in a repo, whatever holds them: the Assistant's own (#727). */
    noRepo: (cwd: string) => boolean = () => false,
  ) {
    this.#run = run;
    this.#prs = prs;
    this.#now = now;
    this.#noRepo = noRepo;
  }

  /** The pull request for the branch checked out in `root`, or null; cached 30 seconds. */
  async pr(root: string): Promise<PrInfo | null> {
    // The branch is part of the cache's key (#490): a local read, cheap beside gh.
    const branch = await this.#run(root, ['rev-parse', '--abbrev-ref', 'HEAD']).then(
      (out) => out.trim(),
      () => '',
    );
    const answer = await this.#prs.get(root, branch);
    return 'pr' in answer ? answer.pr : null;
  }

  /** The same query for the board's rows (#643), through the same cache, with why it failed. */
  prAnswer(root: string, branch: string): Promise<PrAnswer> {
    return this.#prs.get(root, branch);
  }

  /**
   * The branch and commit a folder is on, or null outside a repo, on no branch, or with no commit.
   * Throws when git did not answer in time, so that nobody takes it for no branch (#782).
   */
  async prBranch(cwd: string): Promise<PrBranch | null> {
    if (this.#noRepo(cwd)) return null;
    const out = await this.#run(cwd, [
      'rev-parse',
      '--show-toplevel',
      'HEAD',
      '--abbrev-ref',
      'HEAD',
    ]).catch((err) => {
      if (unanswered(err)) throw err;
      return '';
    });
    const [top, commit, branch] = out.trim().split(/\r?\n/);
    if (!top || !commit || !branch || branch === 'HEAD') return null;
    const root = path.normalize(top);
    const base = await this.#baseRef(root, true);
    return { root, branch, commit, isDefault: base?.replace(/^origin\//, '') === branch };
  }

  /** The repo root containing `cwd`, or null if `cwd` is not in a git repo. */
  async root(cwd: string): Promise<string | null> {
    if (this.#noRepo(cwd)) return null;
    try {
      return path.normalize((await this.#run(cwd, ['rev-parse', '--show-toplevel'])).trim());
    } catch {
      return null;
    }
  }

  /**
   * The branches of the repo containing `cwd` (#246): local ones, then remote ones as
   * `origin/main` (a remote's HEAD left out), each group most recently committed first, at most
   * MAX_BRANCH_NAMES. One fixed read-only for-each-ref; none outside a repo or if it fails.
   */
  async branches(cwd: string): Promise<string[]> {
    const root = await this.root(cwd);
    if (!root) return [];
    const out = await this.#run(root, [
      'for-each-ref',
      '--sort=-committerdate',
      '--format=%(refname)',
      'refs/heads',
      'refs/remotes',
    ]).catch(() => '');
    return branchNames(out).slice(0, MAX_BRANCH_NAMES);
  }

  /**
   * root(), reused for ROOT_REUSE_MS, so requests that arrive together or on every repo change run
   * one rev-parse. "Not a repo" is never kept, so a new repo is seen at once.
   */
  cachedRoot(cwd: string): Promise<string | null> {
    const now = this.#now();
    const cached = this.#roots.get(cwd);
    if (cached && now - cached.at < ROOT_REUSE_MS) return cached.root;
    const entry = { at: now, root: this.root(cwd) };
    this.#roots.set(cwd, entry);
    void entry.root.then((root) => {
      if (root === null && this.#roots.get(cwd) === entry) this.#roots.delete(cwd);
    });
    return entry.root;
  }

  /**
   * Everything the panel shows for a repo, or null if `cwd` is not in one. `preferredBase` (a
   * worktree flight's launch base) is compared against when it exists, else the default base.
   */
  async summary(cwd: string, preferredBase?: string): Promise<GitSummary | null> {
    const key = `${cwd}\0${preferredBase ?? ''}`;
    const asked = this.#now();
    const root = await this.cachedRoot(cwd);
    if (!root) {
      this.#kept.delete(key);
      return null;
    }
    try {
      const git = await this.#summaries.run(`${root}\0${preferredBase ?? ''}`, () =>
        this.#summarize(root, preferredBase),
      );
      this.#kept.delete(key);
      this.#kept.set(key, { at: asked, git });
      const oldest = this.#kept.keys().next();
      if (this.#kept.size > MAX_KEPT_SUMMARIES && !oldest.done) this.#kept.delete(oldest.value);
      return git;
    } catch (err) {
      // The reused root may be gone (a removed worktree): then this is no repo, not a failure.
      this.#roots.delete(cwd);
      if (await this.root(cwd)) throw err;
      return null;
    }
  }

  /**
   * summary() as far as it is known within `waitMs` (#729): when git is slower, the last one read
   * for this folder, with its age, or none. Git goes on, so the next look has it. Never throws.
   */
  async glance(cwd: string, preferredBase?: string, waitMs = GLANCE_WAIT_MS): Promise<GitGlance> {
    const read = this.summary(cwd, preferredBase).then(
      (git): GitGlance => ({ git }),
      (): GitGlance => ({
        git: null,
        note: 'Git failed here, so its summary is missing. That does not mean the folder is no repo.',
      }),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<GitGlance>((resolve) => {
      timer = setTimeout(() => {
        const kept = this.#kept.get(`${cwd}\0${preferredBase ?? ''}`);
        if (!kept) {
          resolve({
            git: null,
            note: 'Git is slow right now, so its summary is missing. That does not mean the folder is no repo. Ask again in a while.',
          });
          return;
        }
        const seconds = Math.max(1, Math.round((this.#now() - kept.at) / 1000));
        resolve({
          git: kept.git,
          note: `Git is slow right now: this summary is from ${seconds} s ago and may be out of date.`,
        });
      }, waitMs);
    });
    return Promise.race([read, late]).finally(() => clearTimeout(timer));
  }

  async #summarize(root: string, preferredBase?: string): Promise<GitSummary> {
    const status = parseStatus(
      await this.#run(
        root, // normal, not all: a new folder is one entry. "all" can take minutes in a big tree.
        ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=normal'],
      ),
    );
    const base =
      (preferredBase && (await this.#isCommit(root, preferredBase)) ? preferredBase : null) ??
      (await this.#baseRef(root));
    let commits: CommitInfo[] = [];
    let ahead = false;
    try {
      if (base) {
        commits = parseLog(
          await this.#run(root, [
            'log',
            `--format=${LOG_FORMAT}`,
            `-${MAX_COMMITS}`,
            `${base}..HEAD`,
          ]),
        );
        ahead = commits.length > 0;
      }
      if (!ahead) {
        commits = parseLog(
          await this.#run(root, ['log', `--format=${LOG_FORMAT}`, `-${RECENT_COMMITS}`, 'HEAD']),
        );
      }
    } catch {
      // No commits yet.
      commits = [];
    }
    let mergeBase: string | null = null;
    let branchFiles: FileChange[] = [];
    if (base && ahead) {
      try {
        mergeBase = (await this.#run(root, ['merge-base', base, 'HEAD'])).trim();
        checkSha(mergeBase);
        branchFiles = parseNameStatus(
          await this.#run(root, [
            'diff-tree',
            '-r',
            '-z',
            '--name-status',
            '-M',
            mergeBase,
            'HEAD',
          ]),
        );
      } catch {
        mergeBase = null;
        branchFiles = [];
      }
    }
    return {
      root,
      status: {
        ...status,
        staged: status.staged.slice(0, MAX_LISTED_CHANGES),
        unstaged: status.unstaged.slice(0, MAX_LISTED_CHANGES),
      },
      base,
      commits,
      ahead,
      mergeBase,
      branchFiles: branchFiles.slice(0, MAX_LISTED_CHANGES),
      totals: {
        staged: status.staged.length,
        unstaged: status.unstaged.length,
        branchFiles: branchFiles.length,
      },
    };
  }

  /** Whether `ref` (a checked branch-name-shaped string) names a commit in the repo. */
  async #isCommit(root: string, ref: string): Promise<boolean> {
    if (!BranchName.safeParse(ref).success) return false;
    try {
      await this.#run(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
      return true;
    } catch {
      return false;
    }
  }

  /** Files changed by a commit; for a merge, what it brought in against its first parent. */
  async commitFiles(root: string, sha: string): Promise<FileChange[]> {
    checkSha(sha);
    return parseNameStatus(
      await this.#run(root, [
        'diff-tree',
        '-r',
        '-z',
        '--name-status',
        '--no-commit-id',
        '--root',
        '-M',
        // A merge commit lists nothing without a merge diff; diff-tree ignores `--first-parent`.
        '--diff-merges=first-parent',
        sha,
      ]),
    );
  }

  /** Both sides of one file's diff. */
  async diff(root: string, spec: DiffSpec): Promise<DiffResponse> {
    checkRelative(spec.path);
    if ('origPath' in spec && spec.origPath !== undefined) checkRelative(spec.origPath);
    const before = ('origPath' in spec && spec.origPath) || spec.path;
    switch (spec.kind) {
      case 'unstaged':
        return {
          original: await this.#show(root, `:${spec.path}`),
          modified: await readWorktree(root, spec.path),
        };
      case 'staged':
        return {
          original: await this.#show(root, `HEAD:${before}`),
          modified: await this.#show(root, `:${spec.path}`),
        };
      case 'commit':
        checkSha(spec.sha);
        return {
          original: await this.#show(root, `${spec.sha}^:${before}`),
          modified: await this.#show(root, `${spec.sha}:${spec.path}`),
        };
      case 'branch':
        checkSha(spec.base);
        return {
          original: await this.#show(root, `${spec.base}:${before}`),
          modified: await this.#show(root, `HEAD:${spec.path}`),
        };
    }
  }

  /** A blob as text; a path that does not exist on that side is empty. */
  async #show(root: string, object: string): Promise<FileText> {
    let size: number;
    try {
      size = Number((await this.#run(root, ['cat-file', '-s', object])).trim());
    } catch {
      return { text: '' };
    }
    if (size > MAX_DIFF_BYTES) return { tooLarge: true };
    return toText(Buffer.from(await this.#run(root, ['cat-file', '-p', object]), 'utf8'));
  }

  /** origin's default branch, else a local main or master, else none. `sure`: throws with no answer. */
  async #baseRef(root: string, sure = false): Promise<string | null> {
    try {
      const ref = (await this.#run(root, ['rev-parse', '--abbrev-ref', 'origin/HEAD'])).trim();
      if (ref && ref !== 'origin/HEAD') return ref;
    } catch (err) {
      if (sure && unanswered(err)) throw err;
      // No origin/HEAD.
    }
    for (const name of ['main', 'master']) {
      try {
        await this.#run(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]);
        return name;
      } catch (err) {
        if (sure && unanswered(err)) throw err;
        // Not there.
      }
    }
    return null;
  }
}

/** A repo-relative path from the panel: no absolute paths, drive letters, or `..`. */
export function checkRelative(p: string): void {
  if (
    p === '' ||
    p.includes('\0') ||
    path.isAbsolute(p) ||
    /^[A-Za-z]:/.test(p) ||
    p.split(/[\\/]/).includes('..')
  ) {
    throw new RequestError(`${p} is not a path inside the repo.`);
  }
}

function checkSha(sha: string): void {
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) throw new GitError(`${sha} is not a commit id.`);
}

/**
 * The real path of `rel` under `root`, with every link resolved, or null if it does not exist.
 * A RequestError if it leads outside the root, so a symlink or junction can never lead elsewhere.
 * The Files view and the Git panel's diffs both read files through this.
 */
export async function resolveInside(root: string, rel: string): Promise<string | null> {
  const rootReal = await realpath(root).catch(() => {
    throw new RequestError(`The folder ${root} is no longer there.`);
  });
  let real: string;
  try {
    real = await realpath(path.resolve(root, rel));
  } catch {
    return null;
  }
  if (!isInside(real, rootReal)) throw new RequestError(`${rel} is outside the flight's folder.`);
  return real;
}

async function readWorktree(root: string, rel: string): Promise<FileText> {
  // A file deleted in the worktree reads as empty.
  const full = await resolveInside(root, rel);
  if (!full) return { text: '' };
  try {
    if ((await stat(full)).size > MAX_DIFF_BYTES) return { tooLarge: true };
    return toText(await readFile(full));
  } catch {
    return { text: '' };
  }
}

/** File bytes as text, or binary when a NUL shows up in the first 8000 bytes (as git decides). */
export function toText(bytes: Buffer): FileText {
  return bytes.subarray(0, 8000).includes(0) ? { binary: true } : { text: bytes.toString('utf8') };
}

/** A git run's exit code and output; never rejects on a non-zero exit. */
export type GitExec = (
  cwd: string,
  args: string[],
) => Promise<{ code: number; stdout: string; stderr: string }>;

/**
 * Git with its exit code (for commands where a non-zero exit is an answer), repo hooks off, stopped
 * after `timeout` ms.
 */
export function gitExec(timeout: number): GitExec {
  return async (cwd, args) => {
    const { err, stdout, stderr } = await spawnGit(cwd, args, {
      timeout,
      maxBuffer: 8 * 1024 * 1024,
    });
    if (!err) return { code: 0, stdout, stderr };
    if (typeof err.code === 'number') return { code: err.code, stdout, stderr };
    throw failedRun(args, err, stderr);
  };
}

/** For queries: a read that takes longer than 30 seconds is stopped. */
export const execGit: GitExec = gitExec(30_000);
/**
 * For the writes landing makes in the user's checkout, which can take minutes on a slow disk:
 * stopped mid-way, git leaves index.lock and a half-updated folder (#375).
 */
export const execGitWrite: GitExec = gitExec(300_000);

/** Full ref names from for-each-ref, as branch names: local ones first, then remote ones. */
export function branchNames(refs: string): string[] {
  const local: string[] = [];
  const remote: string[] = [];
  for (const line of refs.split('\n')) {
    const ref = line.trim();
    if (ref.startsWith('refs/heads/')) local.push(ref.slice('refs/heads/'.length));
    else if (ref.startsWith('refs/remotes/') && !ref.endsWith('/HEAD')) {
      remote.push(ref.slice('refs/remotes/'.length));
    }
  }
  return [...local, ...remote];
}
