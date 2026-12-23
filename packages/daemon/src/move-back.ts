// Bring moved work back into a project that is already there (docs/SPEC.md, Moving to another
// computer; #690). The package is first set up in a private temporary folder by move-open.ts, so
// everything that refuses a package there refuses it here, before the project is touched. Then two
// steps: the commits come in as new branches of their own and nothing else changes; and, only after
// the user's yes, a folder that is exactly as it was when it was packed is moved forward.
import { createHash, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises';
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
import { z } from 'zod';
import { spawnClone } from './clone.js';
import { ConflictError, RequestError } from './errors.js';
import { fileProblem } from './files.js';
import type { FlightRegistry } from './flights.js';
import { GitError, repoGitEnv } from './git.js';
import { writeFlushed } from './json-file.js';
import { JsonStore } from './layouts.js';
import {
  addFiles,
  CannotCarry,
  currentBranch,
  gitPath,
  items0,
  type MoveGitOptions,
  moveGit,
  notAsWritten,
  parseRaw,
  settleIndex,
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
import { FolderSwitch, fileMark, recoverSwitches, type SwitchStep, statOf } from './move-switch.js';
import { BadPackage } from './move-zip.js';
import { isInside, relativeBelow, samePath } from './path-list.js';
import type { ResumeLog } from './resume.js';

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
  /** It is there already, as a file git ignores here. */
  there?: boolean;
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
  /** The folder as it is, as a tree, and what is staged of it. */
  before: string;
  stagedTree: string;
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
  /** The folder is being switched, which is never cut off. */
  switching: boolean;
}

export interface BackHooks {
  /** Names of flights running in a folder. */
  running: (root: string) => Promise<string[]> | string[];
  /** The folder holds the moved work now, packed as this file. */
  onSwitched: (root: string) => void;
  step?: SwitchStep;
}

export class MoveBackService {
  readonly #jobs = new Map<string, Job>();
  readonly #starting = new Set<Promise<unknown>>();
  #closed = false;
  readonly #packed: JsonStore<PackedState[]>;
  readonly #hooks: BackHooks;
  #writes: Promise<unknown> = Promise.resolve();

  readonly #dataDir: string | null;

  constructor(file: string | null, hooks: BackHooks) {
    this.#dataDir = file && path.dirname(file);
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
      switching: false,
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
        // Stopping from here on leaves the branches, so it is another stop than before.
        job.stop = new AbortController();
        if (signal.aborted) job.stop.abort();
        const checked = await this.#check(ready, { signal: job.stop.signal });
        job.status = { ...job.status, plan: checked.plan };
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
    const { root } = ready;
    this.#go(job, async (_signal, phase) => {
      phase('Looking at the folder');
      job.switching = true;
      let folder: FolderSwitch | null = null;
      try {
        // One that was cut off here and could not be taken back yet comes first.
        const before = await this.recover(root);
        if (before.length > 0) throw new RequestError(before.join(' '));
        folder = await FolderSwitch.begin(
          { root, gitDir: (await gitFolders(root, {}))[0], index: await gitPath(root, 'index') },
          this.#dataDir,
          this.#hooks.step,
        );
        const checked = await this.#check(ready, {}, folder.lock);
        job.status = { ...job.status, plan: checked.plan };
        if (checked.plan.why !== null) throw new RequestError(checked.plan.why);
        if (checked.plan.state !== state) {
          throw new ConflictError('The folder changed since you read this. Look again.');
        }
        const switched = await moveForward(ready, checked, phase, folder, async () => {
          if (this.#closed) throw new RequestError('FlightDirector is quitting.');
          const names = await this.#hooks.running(root);
          if (names.length > 0) {
            throw new RequestError(`A flight started in this folder: ${some(names)}.`);
          }
        });
        job.status = { ...job.status, switched };
      } finally {
        // Nothing to do when moveForward ended it.
        await folder?.undo({});
        job.switching = false;
      }
      await this.#switched(root);
    });
    return job.status;
  }

  /** A folder that is being switched, so no flight may start in it now. */
  switching(folder: string): boolean {
    return [...this.#jobs.values()].some((j) => j.switching && isInside(folder, j.status.path));
  }

  /**
   * Take back switches that were cut off, or complete them: all of them at the start, or one
   * project's. What to tell the user of it is kept until they have seen it.
   */
  async recover(only?: string): Promise<string[]> {
    if (!this.#dataDir) return [];
    const told: string[] = [];
    await recoverSwitches(this.#dataDir, {
      options: async (root) => ({ base: await repoGitEnv(root), env: GIT_ENV }),
      blocked: inTheWay,
      only,
      tell: async (text) => {
        told.push(text);
        console.warn(`daemon: ${text}`);
        // At a start nobody is there to read it, so it is kept first, below one not read yet.
        if (only === undefined) {
          const kept = [...(await this.#notices()), text].slice(-20);
          await writeFlushed(this.#noticeFile(), JSON.stringify(kept));
        }
      },
      finished: (root) => this.#switched(root),
    });
    return told;
  }

  /** The folder holds the moved work: it is no longer "as packed", and flights may go on there. */
  async #switched(root: string): Promise<void> {
    await this.#update((list) => list.filter((s) => !samePath(s.root, root))).catch((e: unknown) =>
      console.error('daemon: could not save packed.json:', e),
    );
    this.#hooks.onSwitched(root);
  }

  #noticeFile = () => path.join(this.#dataDir ?? '', 'switching-notice.json');

  async #notices(): Promise<string[]> {
    if (!this.#dataDir) return [];
    const text = await readFile(this.#noticeFile(), 'utf8').catch(() => '[]');
    try {
      return z.array(z.string()).parse(JSON.parse(text));
    } catch {
      return [];
    }
  }

  /** What starts did with switches that were cut off, until the user has seen it. */
  async notice(): Promise<string | null> {
    const told = await this.#notices();
    return told.length > 0 ? told.join(' ') : null;
  }
  async noticeSeen(): Promise<void> {
    if (this.#dataDir) await rm(this.#noticeFile(), { force: true });
  }

  async #stateOf(root: string): Promise<PackedState | undefined> {
    return (await this.#packed.get()).find((s) => samePath(s.root, root));
  }

  async #check(ready: Ready, o: MoveGitOptions, ownLock?: string): Promise<Checked> {
    const { root } = ready;
    return compare(ready, await this.#stateOf(root), await this.#hooks.running(root), o, ownLock);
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
    try {
      await work(job.stop.signal, (phase, percent = null) => {
        job.status = { ...job.status, phase: showHidden(phase).slice(0, 200), percent };
      });
      job.status = { ...job.status, state: 'done', phase: null, percent: null };
    } catch (err) {
      const cancelled = job.stop.signal.aborted;
      const own =
        err instanceof BadPackage || err instanceof RequestError || err instanceof GitError;
      if (!cancelled) console.warn(`daemon: bringing work back failed: ${errorText(err)}`);
      job.status = {
        ...job.status,
        // Once the branches are there, stopping only ends the comparison.
        state: !cancelled ? 'failed' : job.status.added ? 'done' : 'cancelled',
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
   * Stop what runs, and drop the copy of the package. Only a switch is never cut off halfway:
   * this waits for it, and one that the end of the app cuts off is taken back at the next start.
   */
  async close(id: string): Promise<MovedBackStatus | null> {
    const job = this.#jobs.get(id);
    if (!job) return null;
    if (job.status.state === 'running' && !job.switching) job.stop.abort();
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
  // As `setUp` made it from the package. Read from the files it would not always be the same: git
  // takes some for changed over their line endings alone (#692).
  await git('read-tree', m.changes?.currentTree ?? headTree);
  // What the package calls ignored stays out of commits, whatever this computer ignores.
  const fresh = m.files.filter((f) => !f.ignored).map((f) => f.path);
  // One that goes through a filter, such as Git LFS, is kept as it is: the filter would keep its
  // content in this copy, which goes.
  const raw = await withFilter(
    copy,
    fresh.map((p) => ({ path: p })),
    mine,
  );
  await addFiles(
    copy,
    fresh.filter((p) => !raw.includes(p)),
    mine,
  );
  for (const p of raw) {
    const id = await git('hash-object', '-w', '--no-filters', '--', p);
    await git('update-index', '--add', '--cacheinfo', `100644,${id},${p}`);
  }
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
  // On any branch here: the folder can be on one with a history of its own.
  const firsts = async (folder: string, ...from: string[]) =>
    line(await moveGit(folder, ['rev-list', '--max-parents=0', ...from, '--'], o)).split(/\r?\n/);
  const here0 = new Set(await firsts(root, 'HEAD', '--branches'));
  const known = (await firsts(copy, m.head.sha)).filter((sha) => here0.has(sha));
  signal.throwIfAborted();
  if (known.length === 0) {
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
      ? [
          ...m.branches,
          {
            name: freeName(
              'detached-head',
              m.branches.map((b) => b.name),
            ),
            sha: m.head.sha,
          },
        ]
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
    // Work that a branch here already has needs none of its own.
    const has =
      is === 'new' && (await git('branch', '--contains', b.sha, '--format=%(refname)')) !== '';
    const made =
      has || is === 'same' || is === 'behind' ? null : named(`${prefix}/${b.name}`, b.sha);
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
    // Not stopped once it runs: git would leave some of them, and its locks.
    await moveGit(root, ['update-ref', '--no-deref', '--stdin'], {
      env: GIT_ENV,
      stdin: make.map((b) => `create refs/heads/${b.name} ${b.sha}\n`).join(''),
    });
  }
  return {
    ready: { root, copy, manifest: m, tree: work.tree, stagedTree: work.stagedTree, prefix },
    added: { branches, uncommitted, stashes, leftOut: m.leftOut.map(showHidden) },
  };
}

/** A folder that git keeps a repository in: its own, or one without a working folder. */
const holdsRepo = async (dir: string) =>
  (await statOf(path.join(dir, '.git'))) !== null ||
  ((await statOf(path.join(dir, 'HEAD'))) !== null &&
    (await statOf(path.join(dir, 'objects'))) !== null &&
    (await statOf(path.join(dir, 'refs'))) !== null);

/** Why nothing can be written in the folder of a path, or null. No link is followed. */
export async function onTheWay(
  root: string,
  rel: string,
  goes: ReadonlySet<string> = new Set(),
): Promise<string | null> {
  const parts = rel.split('/');
  const name = showHidden(rel);
  let dir = root;
  for (const [i, part] of parts.slice(0, -1).entries()) {
    const above = dir;
    dir = path.join(dir, part);
    const info = await statOf(dir);
    if (!info) return null;
    if (info.isSymbolicLink()) return `${name} is behind a link`;
    if (!info.isDirectory()) {
      const file = parts.slice(0, i + 1).join('/');
      return goes.has(movePathKey(file)) ? null : `${showHidden(file)} is in the way of ${name}`;
    }
    if (!(await byItsName(above, part))) return `${name} has another name here`;
    if (await holdsRepo(dir)) {
      return `${name} is in another repository or worktree inside the project`;
    }
  }
  return null;
}

/**
 * Why nothing can be written at a path, or null: what is on the way there, or there already.
 * `goes` holds the keys of the files the switch takes away first.
 */
export async function inTheWay(
  root: string,
  rel: string,
  goes: ReadonlySet<string> = new Set(),
): Promise<string | null> {
  const way = await onTheWay(root, rel, goes);
  if (way) return way;
  const name = showHidden(rel);
  const info = await statOf(path.join(root, rel));
  if (!info || goes.has(movePathKey(rel))) return null;
  if (!info.isDirectory()) return `A file that git ignores is in the way: ${name}`;
  const stray = await strayIn(root, rel, goes);
  return stray === null ? null : `${showHidden(stray)} is in the way of ${name}`;
}

/** The first thing in a folder that the switch does not take away, or null. */
async function strayIn(
  root: string,
  rel: string,
  goes: ReadonlySet<string>,
): Promise<string | null> {
  const entries = await readdir(path.join(root, rel), { withFileTypes: true });
  if (entries.length === 0) return rel;
  for (const e of entries) {
    const p = `${rel}/${e.name}`;
    const stray = e.isDirectory()
      ? await strayIn(root, p, goes)
      : goes.has(movePathKey(p))
        ? null
        : p;
    if (stray !== null) return stray;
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
  // Each file that is included, there or not, beside the file that names it.
  const lines = (
    await moveGit(
      root,
      [
        ...['config', '--show-origin', '-z', '--type=path', '--includes'],
        ...['--get-regexp', '^include(if\\..*)?\\.path$'],
      ],
      plain,
    ).catch(() => '')
  ).split('\0');
  const included: string[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const from = lines[i] ?? '';
    const value = lines[i + 1] ?? '';
    const target = value.slice(value.indexOf('\n') + 1);
    const beside = from.startsWith('file:')
      ? path.dirname(path.resolve(root, from.slice(5)))
      : root;
    included.push(path.resolve(beside, target));
  }
  const gitDirs = await gitFolders(root, o);
  const settings = new Set(
    [...named, ...included]
      .map(inside)
      .filter((p): p is string => p !== null && !p.startsWith('.git/')),
  );
  const hooksPath = line(
    await moveGit(root, ['config', '--type=path', '--get', 'core.hooksPath'], plain).catch(
      () => '',
    ),
  );
  // Husky's own folder only calls the hooks in the one above it.
  const hooks = hooksPath === '' ? null : (inside(hooksPath)?.replace(/(^|\/)_$/, '') ?? null);
  return {
    settings,
    isHook: (p: string) =>
      movePathKey(p).startsWith('.husky/') ||
      (hooks !== null && (hooks === '' || movePathKey(p).startsWith(`${hooks}/`))),
    /** In git's own folder, which need not be called .git. */
    isGits: (p: string) =>
      gitDirs.some((dir) => {
        const rel = inside(dir);
        return rel !== null && (rel === '' || `${movePathKey(p)}/`.startsWith(`${rel}/`));
      }),
  };
}

/** Git's folder for this checkout, and the one its worktrees share. */
const gitFolders = async (root: string, o: MoveGitOptions): Promise<[string, string]> => {
  const [own = '', common = ''] = line(
    await moveGit(
      root,
      ['rev-parse', '--path-format=absolute', '--absolute-git-dir', '--git-common-dir'],
      o,
    ),
  ).split(/\r?\n/);
  return [path.resolve(own), path.resolve(common)];
};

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
  more: { add: 0, differ: 0, notAdded: 0 },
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
    before: '',
    stagedTree: '',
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
  const headTree = await git('rev-parse', `${head}^{tree}`);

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
  let before: string;
  let filteredThere: string[];
  try {
    const base = await baseIndex(root, shared, path.join(temp, 'index'), o, temp);
    before = line(await moveGit(root, ['write-tree'], base));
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
    // By the package's own attributes: a file here can hide what they say.
    await moveGit(root, ['read-tree', ready.tree], base);
    filteredThere = await withFilter(root, changes, base, ['--cached']);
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
  const goes = new Set(changes.filter((c) => c.old !== null).map((c) => movePathKey(c.path)));
  for (const f of m.files.filter((x) => x.ignored)) {
    o.signal?.throwIfAborted();
    const full = path.join(root, f.path);
    const key = movePathKey(f.path);
    // One the other computer stopped tracking: the switch takes the tracked one away first.
    const info = goes.has(key) ? null : await statOf(full);
    const blocked = await onTheWay(root, f.path, goes);
    if (info && !blocked) {
      const equal =
        info.isFile() &&
        info.size === f.size &&
        (await hashOf(full, o.signal ?? new AbortController().signal).catch(() => '')) === f.sha256;
      if (equal) same++;
      else differ.push(f.path);
    } else if (blocked) notAdded.push(blocked);
    else if (reads.isHook(f.path) || reads.settings.has(key) || reads.isGits(f.path)) {
      notAdded.push(`${showHidden(f.path)} is where git reads settings or hooks from`);
    } else if (/(^|\/)\.gitattributes$/i.test(f.path)) {
      notAdded.push(`${showHidden(f.path)} would change how git reads the files here`);
    } else if ((tracked.has(key) && !goes.has(key)) || comes.has(key)) {
      notAdded.push(`${showHidden(f.path)} is a file git tracks here`);
    } else add.push({ path: f.path, sha256: f.sha256 });
  }

  // Ignored here and tracked there, with the same content: it is already what comes.
  for (const c of changes) {
    if (c.old !== null || c.link || (await onTheWay(root, c.path, goes))) continue;
    if (!(await statOf(path.join(root, c.path)))?.isFile()) continue;
    if (tracked.has(movePathKey(c.path)) || goes.has(movePathKey(c.path))) continue;
    c.there = (await idsOf(root, [c.path], o))[0] === c.now;
  }

  const why = await (async (): Promise<string | null> => {
    if (m.head.branch === null) return 'The package was on no branch, so there is none to move.';
    if (branch !== m.head.branch) {
      return `The package is on ${m.head.branch}, and this folder is ${branch === null ? 'on no branch' : `on ${branch}`}.`;
    }
    if (!was) {
      return 'FlightDirector has no note of this folder from packing it here. A note goes once the work was brought back.';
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
    const links = changes.filter((c) => c.link);
    if (links.length > 0) return `A link changes: ${some(links.map((c) => c.path))}.`;
    const gits = written.filter((c) => reads.isGits(c.path));
    if (gits.length > 0) {
      return `Git keeps its own files where one would go: ${some(gits.map((c) => c.path))}.`;
    }
    for (const c of changes) {
      if (c.there) continue;
      const blocked = await inTheWay(root, c.path, goes);
      if (blocked) return `${blocked}.`;
    }
    const filtered = [
      ...(await withFilter(root, changes, o)),
      ...(await withFilter(copy, changes, { ...given, env: GIT_ENV })),
      ...filteredThere,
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
  // Rules of Claude Code's that go away count too.
  const runs = [...new Set([...hooks, ...claudeList([...writes, ...changes.map((c) => c.path)])])];
  const keeps = before !== headTree || now.stagedTree !== headTree;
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
          notAdded,
          same,
          shared,
          keeps,
          runs,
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
    keeps,
    add: add.slice(0, MAX_LISTED).map((f) => showHidden(f.path)),
    same,
    differ: differ.slice(0, MAX_LISTED).map(showHidden),
    notAdded: notAdded.slice(0, MAX_LISTED),
    runs,
    more: {
      add: Math.max(0, add.length - MAX_LISTED),
      differ: Math.max(0, differ.length - MAX_LISTED),
      notAdded: Math.max(0, notAdded.length - MAX_LISTED),
    },
  };
  return { plan, changes, before, stagedTree: now.stagedTree, shared, add };
}

/** Git's ids of files as `git add` would store them. */
async function idsOf(root: string, files: string[], o: MoveGitOptions): Promise<string[]> {
  if (files.length === 0) return [];
  const stdin = files.map((f) => `${f}\n`).join('');
  return line(await moveGit(root, ['hash-object', '--stdin-paths'], { ...o, stdin })).split('\n');
}

/** Which of these files git would send through a filter driver. */
async function withFilter(
  root: string,
  files: readonly { path: string }[],
  o: MoveGitOptions,
  how: string[] = [],
): Promise<string[]> {
  if (files.length === 0) return [];
  const stdin = files.map((f) => `${f.path}\0`).join('');
  const out = (
    await moveGit(root, ['check-attr', ...how, '-z', '--stdin', 'filter'], { ...o, stdin })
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

/** Step 2, with the index locked and everything `compare` asks for holding. */
async function moveForward(
  ready: Ready,
  { plan, changes, before, stagedTree, shared, add }: Checked,
  phase: (t: string, p?: number | null) => void,
  folder: FolderSwitch,
  /** Throws when it must not start any more: a flight began here, or the app quits. */
  mayStart: () => Promise<void>,
): Promise<NonNullable<MovedBackStatus['switched']>> {
  const { root, copy, manifest: m } = ready;
  const branch = plan.branch as string;
  const o: MoveGitOptions = { base: await repoGitEnv(root), env: GIT_ENV };
  const temp = await mkdtemp(path.join(tmpdir(), 'fd-move-'));
  let kept: string | null = null;
  let shown: string[] = [];
  try {
    const head = line(await moveGit(root, ['rev-parse', 'HEAD'], o));
    const index = path.join(temp, 'index');
    // As they are before git reads them: one that changes from here on is seen when it is moved.
    const old: { path: string; ino: string; size: string; time: string }[] = [];
    for (const c of changes.filter((x) => x.old !== null)) {
      const was = await fileMark(path.join(root, c.path), c.path);
      if (!was) throw new RequestError(`${showHidden(c.path)} changed meanwhile.`);
      old.push(was);
    }
    const mine = await baseIndex(root, shared, index, o, null);
    const git = async (...args: string[]) => line(await moveGit(root, args, mine));
    if ((await git('write-tree')) !== before) {
      throw new RequestError('Files in this folder changed meanwhile.');
    }
    if (plan.keeps) {
      phase('Keeping what is there');
      // Until now what is staged was only looked at: here it becomes a tree of the project's own.
      const staged = path.join(temp, 'staged-index');
      await copyFile(await gitPath(root, 'index', o), staged);
      await moveGit(root, ['write-tree'], { ...o, env: { ...o.env, GIT_INDEX_FILE: staged } });
      kept = await keepWork(ready, branch, head, [stagedTree, before], mine);
    }
    phase('Switching the files');
    // Only the index: git checks out nothing here.
    await git('read-tree', '-i', '-m', before, ready.tree);
    await mayStart();
    await folder.prepare(
      {
        ...{ branch, head, to: m.head.sha, tree: ready.tree, old, copy, add },
        made: changes.filter((c) => c.now !== null && !c.there).map((c) => c.path),
      },
      o,
    );
    await folder.files();
    await git('add', '-u', '--', ':/');
    // One git reads as changed over its line endings alone counts by its bytes (#692).
    const differ = items0(
      await moveGit(root, ['diff-index', '--cached', '--name-only', '-z', ready.tree], mine),
    );
    const attributes = { ...o, env: { ...o.env, GIT_ATTR_SOURCE: ready.tree } };
    if ((await notAsWritten(root, ready.tree, differ, attributes)).length > 0) {
      throw new RequestError('The files did not come out as the package has them.');
    }
    // What was staged on the other computer is staged here; the rest is in the files.
    await git('read-tree', '-m', ready.stagedTree);
    const trees = { staged: ready.stagedTree, tree: ready.tree, files: differ };
    shown = await settleIndex(root, index, trees, o);
    await git(
      'update-ref',
      '-m',
      'FlightDirector: moved work brought back',
      `refs/heads/${branch}`,
      m.head.sha,
      head,
    );
    await folder.finish(index);
  } catch (err) {
    const stuck = await folder.undo(o);
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
      () => {},
    );
    const what =
      err instanceof GitError || err instanceof RequestError ? errorText(err) : fileProblem(err);
    const also = kept ? ` What the files held is also on the branch ${kept}.` : '';
    throw new RequestError(
      stuck.length === 0
        ? `The folder was not switched, and its files are as they were.${also} ${what}`
        : `The folder was not switched, and these could not be put back: ${some(stuck)}. The old files are in ${folder.aside}, where files.txt says which is which.${also} ${what}`,
    );
  }
  await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
    (e: unknown) => console.error('daemon: could not remove a temporary folder:', e),
  );

  phase('Adding the ignored files');
  const notes: string[] = [...shown];
  const { failed, changed, untidy } = await folder.complete(inTheWay);
  if (untidy) {
    notes.push(
      `The folder is switched, but something could not be tidied up, so git may say that another command is at work in it. FlightDirector does the rest at its next start. ${untidy}`,
    );
  }
  if (changed.length > 0) {
    notes.push(
      `Another program still wrote to these while the folder was switched: ${some(changed)}. What it wrote is in ${folder.aside}, where files.txt says which is which.`,
    );
  }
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

/**
 * Keep uncommitted work as a branch: what is staged, then all of it. The one an earlier try made
 * of the same is used again.
 */
async function keepWork(
  ready: Ready,
  branch: string,
  head: string,
  trees: readonly string[],
  mine: MoveGitOptions,
): Promise<string> {
  const { root } = ready;
  const git = async (...args: string[]) =>
    line(await moveGit(root, args, { ...mine, env: { ...mine.env, ...IDENTITY } }));
  const names = await branchesOf(root, mine);
  let last = head;
  let tree = await git('rev-parse', `${head}^{tree}`);
  const steps = trees.filter((t) => {
    const other = t !== tree;
    tree = t;
    return other;
  });
  const chain = async (sha: string) =>
    (await git('log', `-${steps.length}`, '--format=%T %P', sha, '--')).split(/\r?\n/);
  for (const [name, sha] of names) {
    if (!name.startsWith(`${ready.prefix}-before`)) continue;
    const found = await chain(sha).catch(() => []);
    const same = steps.every((t, i) => found[steps.length - 1 - i]?.startsWith(`${t} `));
    if (same && found.at(-1)?.endsWith(` ${head}`)) return name;
  }
  for (const t of steps) {
    const what = t === trees[1] ? '' : ' (staged)';
    last = await git(
      ...['commit-tree', t, '-p', last, '-m'],
      `Before moved work was brought back to ${branch}${what}`,
    );
  }
  let kept = `${ready.prefix}-before`;
  for (let i = 2; names.has(kept); i++) kept = `${ready.prefix}-before-${i}`;
  await git('update-ref', `refs/heads/${kept}`, last, '0'.repeat(head.length));
  return kept;
}

/**
 * Flights running in a folder, by their real folders: one started through a link or a mapped
 * drive is here too.
 */
export async function runningIn(
  registry: Pick<FlightRegistry, 'list'>,
  root: string,
): Promise<string[]> {
  const names: string[] = [];
  for (const f of registry.list()) {
    if (f.exit) continue;
    const folder = await realpath(f.cwd).catch(() => f.cwd);
    if (isInside(folder, root)) names.push(f.name ?? path.basename(f.cwd));
  }
  return names;
}

/** The service for the flights of this registry. */
export function backsFor(
  registry: Pick<FlightRegistry, 'list' | 'clearMoved' | 'refuseStart'>,
  file: string | null,
  resume?: Pick<ResumeLog, 'clearMoved'>,
): MoveBackService {
  const service = new MoveBackService(file, {
    running: (root) => runningIn(registry, root),
    onSwitched: (root) => {
      registry.clearMoved(root);
      void resume
        ?.clearMoved(root)
        .catch((err: unknown) => console.error('daemon: saving flights.json failed:', err));
    },
  });
  registry.refuseStart = (cwd) => {
    let folder = cwd;
    try {
      folder = realpathSync.native(cwd);
    } catch {
      // Not there: the start itself says so.
    }
    return service.switching(folder)
      ? 'Moved work is being brought back into this folder. Try again in a moment.'
      : null;
  };
  return service;
}
