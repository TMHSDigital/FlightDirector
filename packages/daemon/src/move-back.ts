// Bring moved work back into a project that is already there (docs/SPEC.md, Moving to another
// computer; #690). The package is first set up in a private temporary folder by move-open.ts, so
// everything that refuses a package there refuses it here, before the project is touched. Then two
// steps: the commits come in as new branches of their own and nothing else changes; and, only after
// the user's yes, a folder that is exactly as it was when it was packed is moved forward.
import { createHash, randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  type BackBranch,
  type BackPlan,
  errorText,
  MAX_PACKED_STATES,
  type MovedBackRequest,
  type MovedBackStatus,
  type MovedCheck,
  type MoveManifest,
  movePathKey,
  type PackedState,
  PackedStates,
  showHidden,
} from '@fd/shared';
import { spawnClone } from './clone.js';
import { ConflictError, RequestError } from './errors.js';
import { fileProblem } from './files.js';
import type { FlightRegistry } from './flights.js';
import { GitError, repoGitEnv } from './git.js';
import { JsonStore } from './layouts.js';
import {
  addFiles,
  CannotCarry,
  currentBranch,
  gitPath,
  items0,
  type MoveGitOptions,
  moveGit,
  parseRaw,
  wholeState,
} from './move-git.js';
import {
  byItsName,
  claudeList,
  GIT_ENV,
  hashOf,
  openPackage,
  refused,
  setUp,
} from './move-open.js';
import { BadPackage } from './move-zip.js';
import { isInside, relativeBelow, samePath } from './path-list.js';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** The most files a list on the page names. */
const MAX_LISTED = 500;
const some = (names: readonly string[]) =>
  `${names.slice(0, 5).map(showHidden).join(', ')}${names.length > 5 ? `, and ${names.length - 5} more` : ''}`;

/** Commits the app makes to hold files are its own, whatever name git has for the user. */
const IDENTITY = {
  GIT_AUTHOR_NAME: 'FlightDirector',
  GIT_AUTHOR_EMAIL: 'flightdirector@localhost',
  GIT_COMMITTER_NAME: 'FlightDirector',
  GIT_COMMITTER_EMAIL: 'flightdirector@localhost',
};

/** A file the switch changes: git's ids of what is there and what comes, or null. */
interface Change {
  path: string;
  old: string | null;
  now: string | null;
  link: boolean;
}

/** What step 1 worked out and step 2 needs again. */
interface Ready {
  root: string;
  /** The package, set up and checked, in a folder of the app's own. */
  copy: string;
  manifest: MoveManifest;
  /** The package's tree with its uncommitted work and new files, and what was staged of it. */
  tree: string;
  stagedTree: string;
  prefix: string;
}

interface Checked {
  plan: BackPlan;
  changes: Change[];
  /** New files of the folder that the package has too, so the switch may write them. */
  shared: string[];
  add: { path: string; sha256: string }[];
}

interface Job {
  status: MovedBackStatus;
  stop: AbortController;
  done: Promise<void>;
  temp: string | null;
  ready: Ready | null;
}

export interface BackHooks {
  /** Names of flights running in a folder. */
  running: (root: string) => string[];
  /** The folder holds the moved work now, packed as this file. */
  onSwitched: (root: string, file: string) => void;
}

export class MoveBackService {
  readonly #jobs = new Map<string, Job>();
  readonly #starting = new Set<Promise<unknown>>();
  #closed = false;
  readonly #packed: JsonStore<PackedState[]>;
  readonly #hooks: BackHooks;
  #writes: Promise<unknown> = Promise.resolve();

  constructor(file: string | null, hooks: BackHooks) {
    this.#packed = new JsonStore<PackedState[]>(file, PackedStates, []);
    this.#hooks = hooks;
  }

  /** Note how a folder was when it was packed: the newest one counts. */
  packed(state: PackedState): Promise<void> {
    return this.#update((list) =>
      [state, ...list.filter((s) => !samePath(s.root, state.root))].slice(0, MAX_PACKED_STATES),
    );
  }

  #update(change: (list: PackedState[]) => PackedState[]): Promise<void> {
    const next = this.#writes.then(async () => this.#packed.put(change(await this.#packed.get())));
    this.#writes = next.catch(() => {});
    return next;
  }

  /** Folders that were packed here, the ones named like the project first. */
  async places(project: string): Promise<string[]> {
    const roots = (await this.#packed.get().catch(() => [])).map((s) => s.root);
    const like = (r: string) => path.basename(r).toLowerCase() === project.toLowerCase();
    return [...roots.filter(like), ...roots.filter((r) => !like(r))].slice(0, 10);
  }

  /** Step 1: check the package, then add its work as branches. */
  start(body: MovedBackRequest): Promise<MovedBackStatus> {
    const begun = this.#begin(body);
    this.#starting.add(begun);
    return begun.finally(() => this.#starting.delete(begun));
  }

  async #begin(body: MovedBackRequest): Promise<MovedBackStatus> {
    if (this.running()) {
      // This request counts itself.
      if ([...this.#jobs.values()].some((j) => j.status.state === 'running')) {
        throw new RequestError('Another project is being brought back. Wait for it.');
      }
    }
    const opened = await openPackage(body.file).catch(refused);
    let root: string;
    try {
      if (opened.seal !== body.seal) {
        throw new RequestError('The package changed since you looked at it. Open it again.');
      }
      root = await projectRoot(body.folder);
      if (this.#closed) throw new RequestError('FlightDirector is quitting.');
    } catch (err) {
      await opened.handle.close();
      throw err;
    }
    // Only the last one is kept: its copy of the package goes with it.
    await Promise.all([...this.#jobs.keys()].map((id) => this.close(id)));
    const job: Job = {
      stop: new AbortController(),
      done: Promise.resolve(),
      temp: null,
      ready: null,
      status: {
        id: randomUUID(),
        state: 'running',
        phase: 'Starting',
        percent: null,
        path: root,
        added: null,
        plan: null,
        switched: null,
        error: null,
      },
    };
    this.#jobs.set(job.status.id, job);
    job.done = this.#run(job, async (signal, phase) => {
      try {
        job.temp = await mkdtemp(path.join(tmpdir(), 'fd-moved-'));
        const parts = path.join(job.temp, 'parts');
        const copy = path.join(job.temp, 'project');
        await mkdir(parts);
        await mkdir(copy);
        const made = await setUp(
          { opened, target: copy, useOrigin: false, signal, phase, startClone: spawnClone },
          parts,
        );
        const bad = made.checks.find((c) => !c.ok);
        if (bad) throw new BadPackage(`The package does not hold what it says. ${bad.text}.`);
        const { ready, added } = await addBranches(root, copy, opened.manifest, signal, phase);
        job.ready = ready;
        job.status = { ...job.status, added };
        // The branches are there now: what goes wrong from here is only about the comparison.
        phase('Comparing with the folder');
        job.status = { ...job.status, plan: (await this.#check(ready, { signal })).plan };
      } finally {
        await opened.handle.close().catch(() => {});
      }
    });
    return job.status;
  }

  /** Look at the folder again: something in the way may be gone. */
  async again(id: string): Promise<MovedBackStatus | null> {
    const job = this.#jobs.get(id);
    if (!job) return null;
    const { ready } = job;
    if (job.status.state === 'running' || !ready) return job.status;
    this.#go(job, async (signal) => {
      job.status = { ...job.status, plan: (await this.#check(ready, { signal })).plan };
    });
    await job.done;
    return job.status;
  }

  /** Step 2, on the user's yes to the plan with this `state`. */
  switch(id: string, state: string): MovedBackStatus | null {
    const job = this.#jobs.get(id);
    if (!job) return null;
    const { ready } = job;
    if (!ready || job.status.state === 'running' || job.status.switched || this.#closed) {
      throw new ConflictError('It cannot be switched now.');
    }
    this.#go(job, async (_signal, phase) => {
      phase('Looking at the folder');
      const { root } = ready;
      const unlock = await lockIndex(root);
      try {
        const checked = await this.#check(ready, {}, unlock.path);
        job.status = { ...job.status, plan: checked.plan };
        if (checked.plan.why !== null) throw new RequestError(checked.plan.why);
        if (checked.plan.state !== state) {
          throw new ConflictError('The folder changed since you read this. Look again.');
        }
        const switched = await moveForward(ready, checked, phase, unlock);
        job.status = { ...job.status, switched };
      } finally {
        await unlock.release();
      }
      const was = await this.#stateOf(root);
      await this.#update((list) => list.filter((s) => !samePath(s.root, root))).catch(
        (e: unknown) => console.error('daemon: could not save packed.json:', e),
      );
      if (was) this.#hooks.onSwitched(root, was.file);
    });
    return job.status;
  }

  async #stateOf(root: string): Promise<PackedState | undefined> {
    return (await this.#packed.get()).find((s) => samePath(s.root, root));
  }

  async #check(ready: Ready, o: MoveGitOptions, ownLock?: string): Promise<Checked> {
    const { root } = ready;
    return compare(ready, await this.#stateOf(root), this.#hooks.running(root), o, ownLock);
  }

  #go(
    job: Job,
    work: (signal: AbortSignal, phase: (t: string, p?: number | null) => void) => Promise<void>,
  ): void {
    job.stop = new AbortController();
    job.status = { ...job.status, state: 'running', phase: 'Starting', percent: null, error: null };
    job.done = this.#run(job, work);
  }

  async #run(
    job: Job,
    work: (signal: AbortSignal, phase: (t: string, p?: number | null) => void) => Promise<void>,
  ): Promise<void> {
    const { signal } = job.stop;
    try {
      await work(signal, (phase, percent = null) => {
        job.status = { ...job.status, phase: showHidden(phase).slice(0, 200), percent };
      });
      job.status = { ...job.status, state: 'done', phase: null, percent: null };
    } catch (err) {
      const cancelled = signal.aborted;
      const own =
        err instanceof BadPackage || err instanceof RequestError || err instanceof GitError;
      if (!cancelled) console.warn(`daemon: bringing work back failed: ${errorText(err)}`);
      job.status = {
        ...job.status,
        state: cancelled ? 'cancelled' : 'failed',
        phase: null,
        percent: null,
        error: cancelled ? null : (own ? errorText(err) : fileProblem(err)).slice(0, 2000),
      };
      // Nothing to go on with: the copy of the package goes at once.
      if (!job.ready) await this.#clean(job);
    }
  }

  async #clean(job: Job): Promise<void> {
    const { temp } = job;
    job.temp = null;
    job.ready = null;
    if (!temp) return;
    await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(
      (e: unknown) => console.error('daemon: could not remove a temporary folder:', e),
    );
  }

  status(id: string): MovedBackStatus | null {
    return this.#jobs.get(id)?.status ?? null;
  }

  /**
   * Stop step 1 when it still runs, and drop the copy of the package. A switch is short and is
   * never cut off halfway: this waits for it.
   */
  async close(id: string): Promise<MovedBackStatus | null> {
    const job = this.#jobs.get(id);
    if (!job) return null;
    if (job.status.state === 'running' && !job.status.added) job.stop.abort();
    await job.done;
    await this.#clean(job);
    this.#jobs.delete(id);
    return job.status;
  }

  running(): boolean {
    return (
      this.#starting.size > 0 || [...this.#jobs.values()].some((j) => j.status.state === 'running')
    );
  }

  /** A copy is on disk, so Quit takes the time to remove it. */
  busy(): boolean {
    return this.running() || [...this.#jobs.values()].some((j) => j.temp !== null);
  }

  async dispose(): Promise<void> {
    this.#closed = true;
    await Promise.allSettled(this.#starting);
    await Promise.all([...this.#jobs.keys()].map((id) => this.close(id)));
    await this.#writes;
    await this.#packed.settled();
  }
}

const line = (s: string) => s.replace(/\r?\n$/, '');

/** The chosen folder, if it is a project's own top folder with its whole history. */
async function projectRoot(folder: string): Promise<string> {
  const root = await realpath(folder).catch(() => null);
  if (!root || !(await lstat(root)).isDirectory()) {
    throw new RequestError(`The folder ${folder} does not exist.`);
  }
  const ask = async (...args: string[]) => line(await moveGit(root, args));
  const top = await ask('rev-parse', '--show-toplevel').catch(() => null);
  // A folder inside a repository (a home folder can be one) is not that repository.
  if (top === null || !samePath(await realpath(top), root)) {
    throw new RequestError(
      `${root} is not a project's own folder: choose the one its git repository is in.`,
    );
  }
  if ((await ask('rev-parse', '--is-shallow-repository')) === 'true') {
    throw new RequestError('This project holds only part of its history. Fetch the rest first.');
  }
  const partial = await ask(
    ...['config', '--get-regexp', '^(remote\\..*\\.promisor|extensions\\.partialclone)$'],
  ).catch(() => '');
  if (partial !== '') {
    throw new RequestError('This project is a partial clone, without all of its files.');
  }
  return root;
}

/** Make commits for what the package had uncommitted, in the copy: the staged part, then all. */
async function commitWork(
  copy: string,
  m: MoveManifest,
  o: MoveGitOptions,
  temp: string,
): Promise<{ tree: string; stagedTree: string; commit: string | null }> {
  const at = `${Math.floor(Math.max(0, Math.min(m.made, Date.now())) / 1000)} +0000`;
  const index = path.join(temp, 'work-index');
  await copyFile(await gitPath(copy, 'index', o), index);
  const mine: MoveGitOptions = {
    ...o,
    env: {
      ...o.env,
      ...IDENTITY,
      GIT_AUTHOR_DATE: at,
      GIT_COMMITTER_DATE: at,
      GIT_INDEX_FILE: index,
    },
  };
  const git = async (...args: string[]) => line(await moveGit(copy, args, mine));
  const headTree = await git('rev-parse', `${m.head.sha}^{tree}`);
  const stagedTree = await git('write-tree');
  await git('add', '-u', '--', ':/');
  // What the package calls ignored stays out of commits, whatever this computer ignores.
  await addFiles(
    copy,
    m.files.filter((f) => !f.ignored).map((f) => f.path),
    mine,
  );
  const tree = await git('write-tree');
  let commit: string | null = null;
  const add = async (t: string, message: string) => {
    commit = await git('commit-tree', t, '-p', commit ?? m.head.sha, '-m', message);
  };
  if (stagedTree !== headTree && stagedTree !== tree)
    await add(stagedTree, 'Moved: staged changes');
  if (tree !== headTree) await add(tree, 'Moved: uncommitted changes and new files');
  return { tree, stagedTree, commit };
}

/** Branches by name, exactly as git has them. */
async function branchesOf(root: string, o: MoveGitOptions): Promise<Map<string, string>> {
  const out = line(
    await moveGit(root, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads'], o),
  );
  return new Map(
    out
      .split('\n')
      .filter(Boolean)
      .map((l) => [l.slice(l.indexOf(' ') + 1 + 'refs/heads/'.length), l.slice(0, l.indexOf(' '))]),
  );
}

/** A name no branch has or is in the way of, on a disk that does not tell case apart either. */
function freeName(want: string, names: Iterable<string>): string {
  const keys = [...names].map(movePathKey);
  const first = want.split('/')[0] as string;
  const taken = (n: string) =>
    keys.some((k) => k === n || k.startsWith(`${n}/`) || k.startsWith(`${n}-`));
  let name = first;
  for (let i = 2; taken(name); i++) name = `${first}.${i}`;
  return name;
}

/**
 * Step 1. The objects come in first, which nothing points at; then every branch is made in one
 * transaction that fails whole if one of the names is there by then.
 */
async function addBranches(
  root: string,
  copy: string,
  m: MoveManifest,
  signal: AbortSignal,
  phase: (t: string) => void,
): Promise<{ ready: Ready; added: NonNullable<MovedBackStatus['added']> }> {
  phase('Comparing the history');
  const o: MoveGitOptions = { signal, env: GIT_ENV };
  const git = async (...args: string[]) => line(await moveGit(root, args, o));
  const inCopy: MoveGitOptions = { signal, env: GIT_ENV };
  const format = await git('rev-parse', '--show-object-format');
  if (format !== (m.head.sha.length === 64 ? 'sha256' : 'sha1')) {
    throw new RequestError('This folder holds another project: its commits are of another kind.');
  }
  const roots = line(
    await moveGit(copy, ['rev-list', '--max-parents=0', m.head.sha, '--'], inCopy),
  ).split('\n');
  const known = await Promise.all(
    roots.slice(0, 100).map((sha) =>
      git('merge-base', '--is-ancestor', sha, 'HEAD').then(
        () => true,
        () => false,
      ),
    ),
  );
  signal.throwIfAborted();
  if (!known.includes(true)) {
    throw new RequestError(
      'This folder holds another project: it shares no history with the package.',
    );
  }
  const work = await commitWork(copy, m, inCopy, path.dirname(copy));
  if (work.commit) {
    await moveGit(copy, ['update-ref', 'refs/moved/work', work.commit], inCopy);
  }

  phase('Adding the commits');
  // By name over stdin: there can be more branches than a command line holds.
  const all = [...(await branchesOf(copy, inCopy)).keys()].map((n) => `refs/heads/${n}\n`);
  await moveGit(
    root,
    [
      ...['fetch', '--quiet', '--no-tags', '--no-prune', '--no-write-fetch-head'],
      ...['--no-recurse-submodules', '--no-auto-maintenance', '--stdin', copy],
      work.commit ? 'refs/moved/work' : 'HEAD',
    ],
    { ...o, stdin: all.join('') },
  );
  const here = await branchesOf(root, o);
  const day = new Date(m.made);
  const two = (n: number) => String(n).padStart(2, '0');
  const date = Number.isNaN(day.getTime())
    ? 'work'
    : `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
  const prefix = freeName(`moved-back-${date}`, here.keys());
  // The same package brought back twice: what it made the first time is there already.
  const earlier = new Map(
    [...here].filter(([n]) => n.startsWith('moved-back-')).map(([n, sha]) => [sha, n]),
  );
  const make: { name: string; sha: string }[] = [];
  const named = (name: string, sha: string): string => {
    const before = earlier.get(sha);
    if (before) return before;
    make.push({ name, sha });
    return name;
  };
  const stashed = new Set(
    (await git('stash', 'list', '--format=%H').catch(() => '')).split('\n').filter(Boolean),
  );
  const branches: BackBranch[] = [];
  const packed =
    m.head.branch === null
      ? [...m.branches, { name: 'detached-head', sha: m.head.sha }]
      : m.branches;
  for (const b of packed) {
    signal.throwIfAborted();
    const mine = here.get(b.name);
    let [behind, ahead] = [0, 0];
    if (mine !== undefined && mine !== b.sha) {
      [behind = 0, ahead = 0] = (
        await git('rev-list', '--left-right', '--count', `${mine}...${b.sha}`, '--')
      )
        .split('\t')
        .map(Number);
    }
    const is =
      mine === undefined
        ? stashed.has(b.sha)
          ? 'same'
          : 'new'
        : ahead > 0
          ? behind > 0
            ? 'apart'
            : 'ahead'
          : behind > 0
            ? 'behind'
            : 'same';
    const made = is === 'same' || is === 'behind' ? null : named(`${prefix}/${b.name}`, b.sha);
    branches.push({ name: b.name, made, is, ahead, behind });
  }
  const uncommitted = work.commit ? named(`${prefix}-uncommitted`, work.commit) : null;
  const stashes = m.stashes
    .filter((s) => !stashed.has(s.sha))
    .map((s, i) => ({
      name: named(`${prefix}-stash-${i + 1}`, s.sha),
      message: showHidden(s.message),
    }));
  phase('Making the branches');
  signal.throwIfAborted();
  if (make.length > 0) {
    await moveGit(root, ['update-ref', '--no-deref', '--stdin'], {
      ...o,
      stdin: make.map((b) => `create refs/heads/${b.name} ${b.sha}\n`).join(''),
    });
  }
  return {
    ready: { root, copy, manifest: m, tree: work.tree, stagedTree: work.stagedTree, prefix },
    added: { branches, uncommitted, stashes, leftOut: m.leftOut.map(showHidden) },
  };
}

/** The first thing from the project's top down to a path that is not a plain folder. */
async function inTheWay(root: string, rel: string): Promise<string | null> {
  const parts = rel.split('/');
  parts.pop();
  let dir = root;
  for (const part of parts) {
    const above = dir;
    dir = path.join(dir, part);
    const info = await lstat(dir).catch(() => null);
    if (!info) return null;
    if (info.isSymbolicLink()) return `${showHidden(rel)} is behind a link`;
    if (!info.isDirectory()) return null;
    if (!(await byItsName(above, part))) return `${showHidden(rel)} has another name here`;
    if (await lstat(path.join(dir, '.git')).catch(() => null)) {
      return `${showHidden(rel)} is in another repository or worktree inside the project`;
    }
  }
  return null;
}

/** Files of the project git reads settings from, and folders of it git runs hooks from. */
async function gitReads(root: string, o: MoveGitOptions) {
  // The repo's own settings, without the ones the app puts over them for its runs.
  const plain: MoveGitOptions = { ...o, base: {} };
  const origins = items0(
    await moveGit(root, ['config', '--list', '--show-origin', '--includes', '-z'], plain),
  );
  const inside = (p: string) => {
    const rel = relativeBelow(root, path.resolve(root, p));
    return rel === null ? null : movePathKey(rel.replaceAll('\\', '/'));
  };
  const named = origins.filter((x) => x.startsWith('file:')).map((x) => x.slice(5));
  // A file that is included but not there yet has no settings to show.
  const included = items0(
    await moveGit(
      root,
      ['config', '-z', '--type=path', '--get-regexp', '^include(if\\..*)?\\.path$'],
      plain,
    ).catch(() => ''),
  ).map((x) => x.slice(x.indexOf('\n') + 1));
  const gitDir = line(
    await moveGit(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'], o),
  );
  const settings = new Set(
    [...named, ...included.flatMap((p) => [p, path.resolve(gitDir, p)])]
      .map(inside)
      .filter((p): p is string => p !== null && !p.startsWith('.git/')),
  );
  const hooksPath = line(
    await moveGit(root, ['config', '--type=path', '--get', 'core.hooksPath'], plain).catch(
      () => '',
    ),
  );
  const hooks = hooksPath === '' ? null : inside(hooksPath);
  return {
    settings,
    isHook: (p: string) =>
      hooks !== null && (hooks === '' || movePathKey(p).startsWith(`${hooks}/`)),
  };
}

const noPlan = (why: string): BackPlan => ({
  state: '',
  why,
  branch: null,
  files: [],
  changed: 0,
  keeps: false,
  add: [],
  same: 0,
  differ: [],
  notAdded: [],
  runs: [],
});

/** What a switch would change, and everything that stands against it. Nothing is written. */
async function compare(
  ready: Ready,
  was: PackedState | undefined,
  running: string[],
  given: MoveGitOptions,
  ownLock?: string,
): Promise<Checked> {
  const { root, copy, manifest: m } = ready;
  const o: MoveGitOptions = { ...given, base: await repoGitEnv(root), env: GIT_ENV };
  const git = async (...args: string[]) => line(await moveGit(root, args, o));
  const nothing = (why: string): Checked => ({
    plan: noPlan(why),
    changes: [],
    shared: [],
    add: [],
  });
  let now: Awaited<ReturnType<typeof wholeState>>;
  try {
    now = await wholeState(root, o);
  } catch (err) {
    if (err instanceof CannotCarry) return nothing(err.message);
    throw err;
  }
  const branch = await currentBranch(root, o);
  const head = await git('rev-parse', 'HEAD');

  // Only new files the package has too are part of the switch: every other one is left alone.
  const theirs = new Map(
    items0(await moveGit(root, ['ls-tree', '-r', '-z', '--full-tree', ready.tree], o)).map((l) => {
      const [meta = '', name = ''] = [l.slice(0, l.indexOf('\t')), l.slice(l.indexOf('\t') + 1)];
      const [mode = '', , id = ''] = meta.split(' ');
      return [name, { mode, id }] as const;
    }),
  );
  const wentAlong = new Set(was?.files);
  const both = now.fresh.filter((p) => theirs.has(p));
  const freshIds = await idsOf(root, both, o);
  const shared = both.filter((p, i) => wentAlong.has(p) || freshIds[i] === theirs.get(p)?.id);
  const strangers = both.filter((p) => !shared.includes(p));

  const temp = await mkdtemp(path.join(tmpdir(), 'fd-move-'));
  let changes: Change[];
  let gitlinks: string[];
  try {
    const base = await baseIndex(root, shared, path.join(temp, 'index'), o, temp);
    const raw = parseRaw(
      await moveGit(
        root,
        ['diff-index', '--cached', '--raw', '-z', '--no-renames', '--no-abbrev', ready.tree],
        base,
      ),
    );
    // From the package's tree to the folder: old and new the other way around.
    changes = raw.map((c) => ({
      path: c.path,
      old: c.now,
      now: c.old,
      link: c.mode === '120000' || c.oldMode === '120000',
    }));
    gitlinks = raw.filter((c) => c.mode === '160000' || c.oldMode === '160000').map((c) => c.path);
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
      (e: unknown) => console.error('daemon: could not remove a temporary folder:', e),
    );
  }
  const written = changes.filter((c) => c.now !== null);
  const reads = await gitReads(root, o);
  const tracked = new Set(items0(await moveGit(root, ['ls-files', '-z'], o)).map(movePathKey));

  // Ignored files: only where there is nothing yet.
  const add: Checked['add'] = [];
  const differ: string[] = [];
  const notAdded: string[] = [];
  let same = 0;
  const comes = new Set([...theirs.keys()].map(movePathKey));
  for (const f of m.files.filter((x) => x.ignored)) {
    o.signal?.throwIfAborted();
    const full = path.join(root, f.path);
    const key = movePathKey(f.path);
    const blocked = await inTheWay(root, f.path);
    const info = await lstat(full).catch(() => null);
    if (blocked) notAdded.push(blocked);
    else if (info) {
      const equal =
        info.isFile() &&
        info.size === f.size &&
        (await hashOf(full, o.signal ?? new AbortController().signal).catch(() => '')) === f.sha256;
      if (equal) same++;
      else differ.push(f.path);
    } else if (reads.isHook(f.path) || reads.settings.has(key)) {
      notAdded.push(`${showHidden(f.path)} is where git reads settings or hooks from`);
    } else if (tracked.has(key) || comes.has(key)) {
      notAdded.push(`${showHidden(f.path)} is a file git tracks here`);
    } else add.push({ path: f.path, sha256: f.sha256 });
  }

  const why = await (async (): Promise<string | null> => {
    if (m.head.branch === null) return 'The package was on no branch, so there is none to move.';
    if (branch !== m.head.branch) {
      return `The package is on ${m.head.branch}, and this folder is ${branch === null ? 'on no branch' : `on ${branch}`}.`;
    }
    if (!was) {
      return 'FlightDirector has no note of how this folder was when it was packed here.';
    }
    if (was.branch !== branch || was.head !== head) {
      return 'This folder has other commits than when it was packed.';
    }
    if (was.stagedTree !== now.stagedTree || was.tree !== now.tree) {
      return 'Files in this folder changed since it was packed.';
    }
    if (!was.changes) {
      return 'Uncommitted changes in this folder were left out of the package, so a switch would drop them.';
    }
    const forward = await moveGit(root, ['merge-base', '--is-ancestor', head, m.head.sha], o).then(
      () => true,
      () => false,
    );
    o.signal?.throwIfAborted();
    if (!forward) return `${branch} here has commits that the package does not have.`;
    if (running.length > 0)
      return `A flight is running in this folder: ${some(running)}. Stop it first.`;
    const lock = `${await gitPath(root, 'index', o)}.lock`;
    if (lock !== ownLock && (await lstat(lock).catch(() => null))) {
      return 'Another git command is at work in this folder.';
    }
    const quiet = items0(await moveGit(root, ['ls-files', '-v', '-z'], o)).filter((l) =>
      /^([a-z]|S) /.test(l),
    );
    if (quiet.length > 0) {
      return `Git was told not to look at some files here: ${some(quiet.map((l) => l.slice(2)))}.`;
    }
    if (gitlinks.length > 0) return `A submodule changes: ${some(gitlinks)}.`;
    if (strangers.length > 0) {
      return `New files here that were not in the package are in the way: ${some(strangers)}.`;
    }
    const config = written.filter((c) => reads.settings.has(movePathKey(c.path)));
    if (config.length > 0) {
      return `Git reads its settings from a file that changes: ${some(config.map((c) => c.path))}.`;
    }
    for (const c of changes) {
      const blocked = await inTheWay(root, c.path);
      if (blocked) return `${blocked}.`;
      if (c.old !== null) continue;
      const info: Stats | null = await lstat(path.join(root, c.path)).catch(() => null);
      // A tracked file in other letters is that file: git renames it.
      if (info && !info.isDirectory() && !tracked.has(movePathKey(c.path))) {
        return `A file that git ignores is in the way: ${showHidden(c.path)}.`;
      }
    }
    const filtered = [
      ...(await withFilter(root, changes, o)),
      ...(await withFilter(copy, changes, { ...given, env: GIT_ENV })),
    ];
    if (filtered.length > 0) {
      return `Files that go through a git filter, such as Git LFS, change: ${some([...new Set(filtered)])}.`;
    }
    if (changes.length === 0 && add.length === 0 && head === m.head.sha) {
      return ready.stagedTree === now.stagedTree ? 'This folder already holds all of it.' : null;
    }
    return null;
  })();

  const writes = [...written.map((c) => c.path), ...add.map((f) => f.path)];
  const hooks = writes.filter(reads.isHook).map(showHidden);
  const plan: BackPlan = {
    state: createHash('sha256')
      .update(
        JSON.stringify([
          head,
          branch,
          now.stagedTree,
          now.tree,
          ready.tree,
          changes,
          add,
          differ,
          why,
        ]),
      )
      .digest('hex'),
    why: why && `${showHidden(why)}`.slice(0, 2000),
    branch,
    files: changes.slice(0, MAX_LISTED).map((c) => ({
      path: showHidden(c.path),
      how: c.old === null ? 'new' : c.now === null ? 'gone' : 'changed',
    })),
    changed: changes.length,
    keeps: now.files.length > 0 || shared.length > 0,
    add: add.slice(0, MAX_LISTED).map((f) => showHidden(f.path)),
    same,
    differ: differ.slice(0, MAX_LISTED).map(showHidden),
    notAdded: notAdded.slice(0, MAX_LISTED),
    runs: [...new Set([...hooks, ...claudeList(writes)])],
  };
  return { plan, changes, shared, add };
}

/** Git's ids of files as `git add` would store them. */
async function idsOf(root: string, files: string[], o: MoveGitOptions): Promise<string[]> {
  if (files.length === 0) return [];
  const stdin = files.map((f) => `${f}\n`).join('');
  return line(await moveGit(root, ['hash-object', '--stdin-paths'], { ...o, stdin })).split('\n');
}

/** Which of these files git would send through a filter driver. */
async function withFilter(root: string, files: Change[], o: MoveGitOptions): Promise<string[]> {
  if (files.length === 0) return [];
  const stdin = files.map((f) => `${f.path}\0`).join('');
  const out = (
    await moveGit(root, ['check-attr', '-z', '--stdin', 'filter'], { ...o, stdin })
  ).split('\0');
  const hit: string[] = [];
  for (let i = 0; i + 2 < out.length; i += 3) {
    if (!['unspecified', 'unset'].includes(out[i + 2] ?? '')) hit.push(out[i] ?? '');
  }
  return hit;
}

/** An index of the folder as it is: the tracked files, and the new ones the switch may write. */
async function baseIndex(
  root: string,
  shared: readonly string[],
  index: string,
  o: MoveGitOptions,
  temp: string | null,
): Promise<MoveGitOptions> {
  await copyFile(await gitPath(root, 'index', o), index);
  const mine: MoveGitOptions = { ...o, env: { ...o.env, GIT_INDEX_FILE: index } };
  if (temp) {
    // Only looking: what git writes goes to a folder of the app's own.
    const objects = (await gitPath(root, 'objects', o)).replaceAll('\\', '/');
    await mkdir(path.join(temp, 'objects'));
    Object.assign(mine.env as object, {
      GIT_OBJECT_DIRECTORY: path.join(temp, 'objects'),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: `"${objects.replaceAll('"', '\\"')}"`,
    });
  }
  await moveGit(root, ['add', '-u', '--', ':/'], mine);
  await addFiles(root, shared, mine);
  return mine;
}

interface Lock {
  path: string;
  /** Make this the folder's index. */
  put(index: string): Promise<void>;
  release(): Promise<void>;
}

/** Git's own lock on the index: no other git command changes it while the folder is switched. */
async function lockIndex(root: string): Promise<Lock> {
  const index = await gitPath(root, 'index');
  const file = `${index}.lock`;
  const handle = await open(file, 'wx').catch((err: NodeJS.ErrnoException) => {
    throw err.code === 'EEXIST'
      ? new RequestError('Another git command is at work in this folder.')
      : err;
  });
  await handle.close();
  let held = true;
  return {
    path: file,
    async put(from) {
      await writeFile(file, await readFile(from));
      await rename(file, index);
      held = false;
    },
    async release() {
      if (held) await rm(file, { force: true, maxRetries: 10, retryDelay: 100 });
      held = false;
    },
  };
}

/** Step 2, with the index locked and everything `compare` asks for holding. */
async function moveForward(
  ready: Ready,
  { plan, changes, shared, add }: Checked,
  phase: (t: string, p?: number | null) => void,
  lock: Lock,
): Promise<NonNullable<MovedBackStatus['switched']>> {
  const { root, copy, manifest: m } = ready;
  const branch = plan.branch as string;
  const o: MoveGitOptions = { base: await repoGitEnv(root), env: GIT_ENV };
  const temp = await mkdtemp(path.join(tmpdir(), 'fd-move-'));
  const head = line(await moveGit(root, ['rev-parse', 'HEAD'], o));
  let kept: string | null = null;
  let base: MoveGitOptions | null = null;
  let begun = false;
  let fresh: string[] = [];
  try {
    const index = path.join(temp, 'index');
    base = await baseIndex(root, shared, index, o, null);
    const mine = base;
    const git = async (...args: string[]) => line(await moveGit(root, args, mine));
    const before = await git('write-tree');
    if (before !== (await git('rev-parse', `${head}^{tree}`))) {
      phase('Keeping what is there');
      const commit = line(
        await moveGit(
          root,
          [
            'commit-tree',
            before,
            '-p',
            head,
            '-m',
            `Before moved work was brought back to ${branch}`,
          ],
          { ...mine, env: { ...mine.env, ...IDENTITY } },
        ),
      );
      const names = await branchesOf(root, o);
      for (let i = 1; kept === null || names.has(kept); i++) {
        kept = `${ready.prefix}-before${i > 1 ? `-${i}` : ''}`;
      }
      await git('update-ref', `refs/heads/${kept}`, commit, '0'.repeat(head.length));
    }
    phase('Switching the files');
    await copyFile(index, path.join(temp, 'before'));
    fresh = await missingFolders(root, changes);
    begun = true;
    // Git's own checkout: it looks at every file first, and refuses before it writes when one is
    // not as the index says, or an untracked one, ignored or not, would be lost.
    await git('read-tree', '-m', '-u', before, ready.tree);
    await git('add', '-u', '--', ':/');
    if ((await git('write-tree')) !== ready.tree) {
      throw new RequestError('The files did not come out as the package has them.');
    }
    // What was staged on the other computer is staged here; the rest is in the files.
    await git('read-tree', '-m', ready.stagedTree);
    await git(
      'update-ref',
      '-m',
      'FlightDirector: moved work brought back',
      `refs/heads/${branch}`,
      m.head.sha,
      head,
    );
    try {
      await lock.put(index);
    } catch (err) {
      await git('update-ref', `refs/heads/${branch}`, head, m.head.sha);
      throw err;
    }
  } catch (err) {
    const stuck = begun && base ? await putBack(root, changes, base, temp) : [];
    // Folders it made, once nothing is in them.
    if (begun) for (const dir of fresh.reverse()) await rmdir(dir).catch(() => {});
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
      () => {},
    );
    const what =
      err instanceof GitError || err instanceof RequestError ? errorText(err) : fileProblem(err);
    throw new RequestError(
      stuck.length === 0
        ? `The folder was not switched, and is as it was. ${what}`
        : `The folder was not switched, and these files could not be put back: ${some(stuck)}.${kept ? ` They are kept on the branch ${kept}.` : ''} ${what}`,
    );
  }
  await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
    (e: unknown) => console.error('daemon: could not remove a temporary folder:', e),
  );

  phase('Adding the ignored files');
  const notes: string[] = [];
  const failed: string[] = [];
  for (const f of add) if (!(await addIgnored(root, copy, f))) failed.push(f.path);
  if (failed.length > 0)
    notes.push(`Not added, since something is there or it could not be written: ${some(failed)}.`);
  if (plan.differ.length > 0) {
    notes.push(`Ignored files that differ were left as they are: ${some(plan.differ)}.`);
  }
  if (kept) {
    notes.push(
      `The files as they were before are on the branch ${kept}. Delete it once you no longer need it.`,
    );
  }
  const at = line(await moveGit(root, ['rev-parse', 'HEAD'], o));
  const checks: MovedCheck[] = [
    { ok: at === m.head.sha, text: `On ${branch}, at commit ${m.head.sha.slice(0, 12)}` },
    { ok: true, text: `${plural(changes.length, 'file')} as the package has them` },
    ...(add.length > 0
      ? [
          {
            ok: failed.length === 0,
            text: `${plural(add.length - failed.length, 'ignored file')} added`,
          },
        ]
      : []),
  ];
  return { kept, checks, notes: notes.map((n) => n.slice(0, 2000)) };
}

/** Folders that are not there yet and that new files need, the outer ones first. */
async function missingFolders(root: string, changes: readonly Change[]): Promise<string[]> {
  const all = new Set<string>();
  for (const c of changes) {
    if (c.old !== null) continue;
    const parts = c.path.split('/').slice(0, -1);
    parts.forEach((_, i) => all.add(parts.slice(0, i + 1).join('/')));
  }
  const missing: string[] = [];
  for (const dir of [...all].sort((a, b) => a.length - b.length)) {
    const full = path.join(root, dir);
    if (!(await lstat(full).catch(() => null))) missing.push(full);
  }
  return missing;
}

/** Put one ignored file where there is nothing. False when something is there, or it failed. */
async function addIgnored(
  root: string,
  copy: string,
  f: { path: string; sha256: string },
): Promise<boolean> {
  const full = path.join(root, f.path);
  const from = path.join(copy, f.path);
  try {
    if (await inTheWay(root, f.path)) return false;
    if ((await hashOf(from, new AbortController().signal)) !== f.sha256) return false;
    let dir = root;
    for (const part of f.path.split('/').slice(0, -1)) {
      dir = path.join(dir, part);
      await mkdir(dir).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'EEXIST') throw err;
      });
      if (!(await lstat(dir)).isDirectory()) return false;
    }
    if (!(await byItsName(dir, path.basename(full)))) return false;
    await copyFile(from, full, constants.COPYFILE_EXCL);
    return true;
  } catch (err) {
    console.warn(`daemon: an ignored file was not added: ${errorText(err)}`);
    return false;
  }
}

/**
 * After a switch that failed: each file it wrote goes back to what it was, from the index made
 * before. A file that is neither what was there nor what came is someone else's: it is left, and
 * named.
 */
async function putBack(
  root: string,
  changes: Change[],
  o: MoveGitOptions,
  temp: string,
): Promise<string[]> {
  const stuck: string[] = [];
  const mine: MoveGitOptions = {
    ...o,
    env: { ...o.env, GIT_INDEX_FILE: path.join(temp, 'before') },
  };
  const back: string[] = [];
  for (const c of changes) {
    const full = path.join(root, c.path);
    const info = await lstat(full).catch(() => null);
    if (!info || info.isDirectory()) {
      if (c.old !== null) back.push(c.path);
      continue;
    }
    const id = info.isFile()
      ? await idsOf(root, [c.path], mine).then(
          ([x]) => x,
          () => undefined,
        )
      : undefined;
    if (c.old !== null && id === c.old) continue;
    // Git's own link, or a file with what came: this switch wrote it.
    if (id !== c.now && !(c.link && info.isSymbolicLink())) stuck.push(c.path);
    else if (c.old !== null) back.push(c.path);
    else {
      await rm(full, { maxRetries: 5, retryDelay: 100 }).catch(() => stuck.push(c.path));
    }
  }
  if (back.length > 0) {
    await moveGit(root, ['checkout-index', '-f', '-z', '--stdin'], {
      ...mine,
      stdin: back.map((p) => `${p}\0`).join(''),
    }).catch((err: unknown) => {
      console.error(`daemon: files could not be put back: ${errorText(err)}`);
      stuck.push(...back);
    });
  }
  return stuck;
}

/** The service for the flights of this registry. */
export function backsFor(
  registry: Pick<FlightRegistry, 'list' | 'clearMoved'>,
  file: string | null,
): MoveBackService {
  return new MoveBackService(file, {
    running: (root) =>
      registry
        .list()
        .filter((f) => !f.exit && isInside(f.cwd, root))
        .map((f) => f.name ?? path.basename(f.cwd)),
    onSwitched: (root, packed) => registry.clearMoved(root, packed),
  });
}
