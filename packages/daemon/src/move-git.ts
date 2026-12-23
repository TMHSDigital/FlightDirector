// Git for moving a project (docs/SPEC.md, Moving to another computer; #687, #688): runs that can be
// long, streamed, and cancelled, and the exact state of a checkout's uncommitted changes, worked
// out without writing anything into the repo.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { errorText, type MoveChange, showHidden } from '@fd/shared';
import { failedRun, gitEnv, repoGitEnv } from './git.js';
import { loopTime } from './stall-watch.js';

export interface MoveGitOptions {
  /** On top of the cleaned environment; the repo's own hooks and filters are off without it. */
  env?: Record<string, string>;
  /** Used in place of what repoGitEnv works out for the folder. */
  base?: Record<string, string>;
  signal?: AbortSignal | undefined;
  /** How long it may take; 10 minutes when omitted. */
  timeout?: number;
  stdin?: string;
  onStderr?: (text: string) => void;
  /** Where Git LFS keeps what it reads in this run: any look at a file may start its filter. */
  lfs?: string;
}

/**
 * The branch that is checked out, or null. Never git's own short form of it, which is longer when a
 * tag has the same name.
 */
export async function currentBranch(cwd: string, o: MoveGitOptions = {}): Promise<string | null> {
  const ref = (await moveGit(cwd, ['symbolic-ref', '--quiet', 'HEAD'], o).catch(() => '')).trim();
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null;
}

/**
 * On every run: git writes no refreshed or split index beside the user's own (a plain `git diff`
 * would, whatever GIT_OPTIONAL_LOCKS says), does not refuse a file over its line endings, takes
 * the temporary bare repository of a package, and on Windows reads no executable bit from a file,
 * which has none there (a clone made in WSL says it has).
 */
const CONFIG = [
  'diff.autoRefreshIndex=false',
  'core.splitIndex=false',
  'core.safecrlf=false',
  'safe.bareRepository=all',
  ...(process.platform === 'win32' ? ['core.fileMode=false'] : []),
].flatMap((c) => ['-c', c]);

const TEN_MINUTES = 600_000;
/** The most output held in memory at once: names and ids, never file contents. */
const MAX_TEXT = 64 * 1024 * 1024;

/** One git run, its output as it comes. Ends in a GitError when git fails, is stopped, or is late. */
export async function* streamGit(
  cwd: string,
  args: readonly string[],
  o: MoveGitOptions = {},
): AsyncGenerator<Buffer> {
  o.signal?.throwIfAborted();
  const base = o.base ?? (await repoGitEnv(cwd));
  const child = loopTime.time('start git', () =>
    spawn('git', [...CONFIG, ...(o.lfs ? ['-c', `lfs.storage=${o.lfs}`] : []), ...args], {
      cwd,
      windowsHide: true,
      env: {
        ...gitEnv(),
        ...base,
        GIT_OPTIONAL_LOCKS: '0',
        GIT_TERMINAL_PROMPT: '0',
        LC_ALL: 'C',
        ...o.env,
      },
    }),
  );
  let stderr = '';
  let late = false;
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (t: string) => {
    stderr = (stderr + t).slice(-16_000);
    o.onStderr?.(stderr);
  });
  const ended = new Promise<{ code: number | null; signal: string | null; error?: Error }>((r) => {
    child.once('error', (error) => r({ code: null, signal: null, error }));
    child.once('close', (code, signal) => r({ code, signal }));
  });
  const stop = () => child.kill();
  const timer = setTimeout(() => {
    late = true;
    stop();
  }, o.timeout ?? TEN_MINUTES);
  o.signal?.addEventListener('abort', stop, { once: true });
  child.stdin.on('error', () => {});
  child.stdin.end(o.stdin ?? '');
  try {
    for await (const part of child.stdout) yield part as Buffer;
    const { code, signal, error } = await ended;
    o.signal?.throwIfAborted();
    if (error) throw error;
    if (code !== 0) {
      const message = late ? 'git took too long and was stopped.' : 'git failed.';
      throw failedRun(args, { message, code, signal }, late ? '' : stderr);
    }
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', stop);
    // Read only part of the way, or cancelled: git does not outlive its caller.
    if (child.exitCode === null && child.signalCode === null) {
      stop();
      await ended;
    }
  }
}

/** One git run's whole output, as text. */
export async function moveGit(
  cwd: string,
  args: readonly string[],
  o: MoveGitOptions = {},
): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const p of streamGit(cwd, args, o)) {
    size += p.length;
    if (size > MAX_TEXT) throw new Error('git listed more than can be read.');
    parts.push(p);
  }
  return Buffer.concat(parts).toString('utf8');
}

/** The items of a `-z` listing. */
export const items0 = (out: string): string[] => out.split('\0').filter((s) => s !== '');

/** One line of `git diff-index --raw -z`: modes and ids before and after. */
interface RawChange {
  path: string;
  oldMode: string;
  mode: string;
  old: string | null;
  now: string | null;
  status: string;
}

export function parseRaw(out: string): RawChange[] {
  const parts = out.split('\0');
  const rows: RawChange[] = [];
  const id = (s: string) => (/^0+$/.test(s) ? null : s);
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const m = /^:(\d+) (\d+) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])/.exec(parts[i] ?? '');
    if (!m) break;
    const [, oldMode = '', mode = '', old = '', now = '', status = ''] = m;
    rows.push({ path: parts[i + 1] ?? '', oldMode, mode, old: id(old), now: id(now), status });
  }
  return rows;
}

/** A checkout's uncommitted changes to tracked files, by git's own content ids. */
export interface WorkState {
  stagedTree: string;
  currentTree: string;
  files: MoveChange[];
  /** How much git writes when it checks `currentTree` out. */
  checkout: { files: number; bytes: number };
}

/** Changes git can describe but a package cannot carry; the message is for the user. */
export class CannotCarry extends Error {}

/** Quote a folder for GIT_ALTERNATE_OBJECT_DIRECTORIES, where `;` or `:` would end it. */
const quoted = (p: string) => `"${p.replaceAll('\\', '/').replaceAll('"', '\\"')}"`;

/** What git keeps while a merge, rebase, or the like is under way, and what to call it. */
const UNDER_WAY: readonly [string, string][] = [
  ['MERGE_HEAD', 'A merge'],
  ['CHERRY_PICK_HEAD', 'A cherry-pick'],
  ['REVERT_HEAD', 'A revert'],
  ['rebase-merge', 'A rebase'],
  ['rebase-apply', 'A rebase'],
];

export async function gitPath(cwd: string, name: string, o: MoveGitOptions = {}): Promise<string> {
  const out = await moveGit(cwd, ['rev-parse', '--path-format=absolute', '--git-path', name], o);
  return path.resolve(out.replace(/\r?\n$/, ''));
}

/**
 * Which of these files are not, byte for byte, what git writes for `tree` in this folder. Git reads
 * a file whose line endings are not what .gitattributes asks for as changed even where it has just
 * written it itself (#692), so for one that differs from its id this is the check that counts.
 */
export async function notAsWritten(
  root: string,
  tree: string,
  files: readonly string[],
  o: MoveGitOptions,
): Promise<string[]> {
  if (files.length === 0) return [];
  const temp = await mkdtemp(path.join(tmpdir(), 'fd-move-'));
  try {
    const mine = { ...o, env: { ...o.env, GIT_INDEX_FILE: path.join(temp, 'index') } };
    await moveGit(root, ['read-tree', tree], mine);
    const held = new Set(items0(await moveGit(root, ['ls-files', '-z'], mine)));
    const prefix = `${path.join(temp, 'new').replaceAll('\\', '/')}/`;
    await moveGit(root, ['checkout-index', '-z', '--stdin', `--prefix=${prefix}`], {
      ...mine,
      stdin: files
        .filter((p) => held.has(p))
        .map((p) => `${p}\0`)
        .join(''),
    });
    const bad: string[] = [];
    for (const p of files) {
      o.signal?.throwIfAborted();
      const [want, has] = [path.join(temp, 'new', p), path.join(root, p)];
      if (!(await sameFile(want, has, o.signal))) bad.push(p);
    }
    return bad;
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
      () => {},
    );
  }
}

/** Two plain files with the same bytes and the same executable bit, or neither there. */
async function sameFile(one: string, two: string, signal?: AbortSignal): Promise<boolean> {
  const look = (file: string) =>
    lstat(file).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
      throw err;
    });
  const [a, b] = [await look(one), await look(two)];
  if (!a || !b) return a === b;
  if (!a.isFile() || !b.isFile() || a.size !== b.size) return false;
  if ((a.mode & 0o100) !== (b.mode & 0o100)) return false;
  // One that cannot be read, or is gone by now, is not the same.
  const hash = async (file: string) => {
    const sha = createHash('sha256');
    await pipeline(createReadStream(file), sha, { signal });
    return sha.digest('hex');
  };
  const [x, y] = [await hash(one).catch(() => 1), await hash(two).catch(() => 2)];
  signal?.throwIfAborted();
  return x === y;
}

/**
 * Let git take these files as unchanged where their bytes are exactly the index's, as it does with
 * files it checked out itself, although .gitattributes asks for another form of them (#692). Only
 * the index's notes of file times change, never an id or a file. Resolves to notes for the user on
 * what git shows otherwise than the package has it: `staged` is the index, `tree` the files.
 */
export async function settleIndex(
  root: string,
  index: string,
  { staged, tree, files }: { staged: string; tree: string; files: readonly string[] },
  o: MoveGitOptions,
): Promise<string[]> {
  if (files.length === 0) return [];
  const mine = { ...o, env: { ...o.env, GIT_INDEX_FILE: index } };
  // Git reads a file again that is not older than the index, so that no edit in the same moment is
  // missed. So the files get older first, and git writes the index after that with its own time.
  let newest = 0;
  const started = Date.now();
  for (const p of files) {
    const at = (await stat(path.join(root, p)).catch(() => null))?.mtimeMs ?? 0;
    if (at <= started) newest = Math.max(newest, at);
  }
  const wait = newest + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  // With no attributes and no conversion, git compares the bytes as they are. It exits with 1 when
  // a file differs.
  const none = (await moveGit(root, ['hash-object', '-t', 'tree', '--stdin'], mine)).trim();
  const refresh = ['update-index', '-q', '--refresh'];
  await moveGit(root, ['-c', 'core.autocrlf=false', ...refresh], {
    ...mine,
    env: { ...mine.env, GIT_ATTR_SOURCE: none },
  }).catch(() => o.signal?.throwIfAborted());
  await moveGit(root, refresh, mine).catch(() => o.signal?.throwIfAborted());
  const names = async (...args: string[]) =>
    new Set(items0(await moveGit(root, [...args, '--name-only', '-z'], mine)));
  const shown = await names('diff-files');
  // Without the new files, which git shows as untracked.
  const changed = await names('diff-tree', '-r', '--no-renames', '--diff-filter=a', staged, tree);
  const some = (list: string[]) =>
    `${list.slice(0, 5).map(showHidden).join(', ')}${list.length > 5 ? ', ...' : ''}`;
  const notes: string[] = [];
  const extra = files.filter((p) => shown.has(p) && !changed.has(p));
  if (extra.length > 0) {
    notes.push(
      `Git may show these as changed although they are as packed: ${some(extra)}. .gitattributes asks for another form of them, such as other line endings, than the commits hold.`,
    );
  }
  const missing = files.filter((p) => !shown.has(p) && changed.has(p));
  if (missing.length > 0) {
    notes.push(
      `Git does not show the change in these here: ${some(missing)}. It is only in how they are stored, such as line endings, which this computer's git settings take as the same.`,
    );
  }
  return notes;
}

/** What the index holds against the last commit. */
export const RAW = [
  'diff-index',
  '--cached',
  '--raw',
  '-z',
  '--no-renames',
  '--no-abbrev',
  'HEAD',
] as const;

type Raw = ReturnType<typeof parseRaw>;

/** Each changed file once, from what is staged and what is in the folder. Pure. */
export function changeList(staged: Raw, current: Raw): MoveChange[] {
  const files = new Map<string, MoveChange>();
  // What only one side changed is, on the other, as the last commit has it.
  for (const c of staged) files.set(c.path, { path: c.path, staged: c.now, current: c.old });
  for (const c of current) {
    files.set(c.path, {
      path: c.path,
      staged: files.has(c.path) ? (files.get(c.path)?.staged ?? null) : c.old,
      current: c.now,
    });
  }
  return [...files.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * How many files a tree holds, folders in it included, and their size. Stops early, with what it
 * counted so far, once there are more than `most` files.
 */
export async function treeSize(
  root: string,
  tree: string,
  o: MoveGitOptions = {},
  most = Number.POSITIVE_INFINITY,
): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  let rest = '';
  for await (const b of streamGit(root, ['ls-tree', '-r', '-l', '-z', tree], o)) {
    // Only the ASCII before each name is read, so any split of the bytes will do.
    const lines = (rest + b.toString('latin1')).split('\0');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      files++;
      bytes += Number(/^\d+ \w+ \w+ +(\d+)\t/.exec(line)?.[1] ?? 0);
    }
    if (files > most) break;
  }
  return { files, bytes };
}

/**
 * The state of `root`'s tracked files: what is staged, and what is in the folder. Git hashes the
 * changed files as `git add -u` would, but with a copy of the index and into a temporary object
 * folder, so the repo itself is only read. Two checkouts with the same ids hold the same content.
 */
/** The same for several names, in one run of git. */
async function gitPaths(cwd: string, names: readonly string[], o: MoveGitOptions) {
  const asked = names.flatMap((n) => ['--git-path', n]);
  const out = await moveGit(cwd, ['rev-parse', '--path-format=absolute', ...asked], o);
  return out.split(/\r?\n/).map((p) => path.resolve(p));
}

export async function workState(root: string, o: MoveGitOptions = {}): Promise<WorkState> {
  return inspect(root, o, async (state) => state);
}

/** The same, and the id of everything git does not ignore: the new files in the folder too. */
export async function wholeState(
  root: string,
  o: MoveGitOptions = {},
): Promise<WorkState & { tree: string; fresh: string[] }> {
  return inspect(root, o, async (state, mine) => {
    const fresh = await newFiles(root, mine);
    await addFiles(root, fresh, mine);
    return { ...state, fresh, tree: (await moveGit(root, ['write-tree'], mine)).trim() };
  });
}

/** Files git neither tracks nor ignores. A folder with a repository of its own is not one. */
export const newFiles = async (root: string, o: MoveGitOptions): Promise<string[]> =>
  items0(await moveGit(root, ['ls-files', '-z', '--others', '--exclude-standard'], o)).filter(
    (p) => !p.endsWith('/'),
  );

/** Put files of the folder into the index `o` names. */
export async function addFiles(
  root: string,
  files: readonly string[],
  o: MoveGitOptions,
): Promise<void> {
  if (files.length === 0) return;
  const stdin = files.map((p) => `${p}\0`).join('');
  await moveGit(root, ['update-index', '--add', '-z', '--stdin'], { ...o, stdin });
}

async function inspect<T>(
  root: string,
  o: MoveGitOptions,
  then: (state: WorkState, mine: MoveGitOptions) => Promise<T>,
): Promise<T> {
  const temp = await mkdtemp(path.join(tmpdir(), 'fd-move-'));
  try {
    const [realIndex = '', objects = '', ...busy] = await gitPaths(
      root,
      ['index', 'objects', ...UNDER_WAY.map(([name]) => name)],
      o,
    );
    for (const [i, [, what]] of UNDER_WAY.entries()) {
      if (existsSync(busy[i] as string)) {
        throw new CannotCarry(`${what} is under way. Finish or abort it first.`);
      }
    }
    const index = path.join(temp, 'index');
    await copyFile(realIndex, index).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err;
      throw new CannotCarry('The files of this project were never checked out.');
    });
    await mkdir(path.join(temp, 'objects'));
    const mine: MoveGitOptions = {
      ...o,
      lfs: path.join(temp, 'lfs'),
      env: {
        ...o.env,
        GIT_INDEX_FILE: index,
        GIT_OBJECT_DIRECTORY: path.join(temp, 'objects'),
        GIT_ALTERNATE_OBJECT_DIRECTORIES: quoted(objects),
      },
    };
    if ((await moveGit(root, ['ls-files', '--unmerged', '-z'], mine)) !== '') {
      throw new CannotCarry('A merge, rebase, or cherry-pick has conflicts. Finish it first.');
    }
    const promised = await moveGit(root, ['diff-files', '--raw', '-z', '--no-renames'], mine);
    if (parseRaw(promised).some((c) => c.status === 'A')) {
      throw new CannotCarry('A file was added with git add -N. Add it, or take it back, first.');
    }
    const stagedTree = (await moveGit(root, ['write-tree'], mine)).trim();
    const staged = parseRaw(await moveGit(root, RAW, mine));
    await moveGit(root, ['add', '-u', '--', ':/'], mine).catch((err: unknown) => {
      if (o.signal?.aborted) throw err;
      throw new CannotCarry(`Git could not read them: ${errorText(err).slice(0, 200)}`);
    });
    const currentTree = (await moveGit(root, ['write-tree'], mine)).trim();
    const current = parseRaw(await moveGit(root, RAW, mine));
    for (const c of [...staged, ...current]) {
      const what =
        c.mode === '120000' || c.oldMode === '120000'
          ? 'a link'
          : c.mode === '160000' || c.oldMode === '160000'
            ? 'a submodule'
            : null;
      if (what) throw new CannotCarry(`${c.path} is ${what} with a change. Commit it first.`);
    }
    const state = {
      stagedTree,
      currentTree,
      files: changeList(staged, current),
      checkout: await treeSize(root, currentTree, mine),
    };
    return await then(state, mine);
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
      (err: unknown) => console.error('daemon: could not remove a temporary folder:', err),
    );
  }
}
