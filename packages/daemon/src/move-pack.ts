// Move to another computer (docs/SPEC.md, Moving to another computer; #687): list what a second PC
// needs to go on with a flight's work, and pack it into one zip. The repo is only read: the bundle
// is made in a temporary repository that borrows its objects, so no ref, stash, index, or file of
// the user's is written.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  errorText,
  looksCached,
  looksSecret,
  MAX_MOVE_BRANCHES,
  MAX_MOVE_BYTES,
  MAX_MOVE_CHANGES,
  MAX_MOVE_FILES,
  MAX_MOVE_STASHES,
  MOVE_FILES,
  MOVE_FORMAT,
  MOVE_HEAD_REF,
  MOVE_PARTS,
  MOVE_STASH_REF,
  MOVE_VERSION,
  MoveBranchName,
  type MoveDraft,
  type MoveItem,
  MoveManifest,
  type MoveRequest,
  type MoveStatus,
  movePathClash,
  movePathKey,
  movePathProblem,
  type PackedState,
  validFolderName,
  validMoveOrigin,
  withoutPassword,
} from '@fd/shared';
import { ConflictError, RequestError } from './errors.js';
import { fileProblem } from './files.js';
import {
  CannotCarry,
  currentBranch,
  gitPath,
  items0,
  type MoveGitOptions,
  moveGit,
  streamGit,
  treeSize,
  type WorkState,
  wholeState,
  workState,
} from './move-git.js';
import { ZipWriter } from './move-zip.js';
import { isGitPath, isInside } from './path-list.js';
import { mapLimit } from './worktrees.js';

/** How many files are looked at in all when the ignored folders are measured, and how long. */
const MAX_WALK = 200_000;
const WALK_MS = 15_000;
/** The most lines each list of the dialog has; the rest is named as left out. */
const MAX_ITEMS = 2000;
const MAX_SHOWN_CHANGES = 500;
/** How many names a "left out" line gives before it only counts. */
const NAMED = 5;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const shorter = (s: string) => (s.length > 45 ? `${s.slice(0, 20)}...${s.slice(-22)}` : s);
const named = (names: readonly string[]) =>
  names.length > NAMED
    ? `${names.slice(0, NAMED).map(shorter).join(', ')}, and ${names.length - NAMED} more`
    : names.map(shorter).join(', ');
const cut = (s: string) => (s.length > 300 ? `${s.slice(0, 297)}...` : s);

interface FoundFile {
  path: string;
  size: number;
  /** When it was last changed: one written to while it is packed is noticed. */
  time: number;
}
/** One line of the lists, with the files it stands for. */
interface Found extends MoveItem {
  ignored: boolean;
  list: FoundFile[];
}

/** A flight's repo as it is now: the draft, and what packing it needs besides. */
export interface Listing {
  draft: Omit<MoveDraft, 'handoff' | 'running'>;
  found: Map<string, Found>;
  work: WorkState | null;
}

/** What walking folders has used up, over all of them. */
interface Budget {
  files: number;
  until: number;
}

/** Whether a path of the project is where it says, and not reached through a link or junction. */
async function isPlain(root: string, rel: string): Promise<boolean> {
  const [real, base] = await Promise.all([
    realpath(path.join(root, rel)).catch(() => ''),
    realpath(root),
  ]);
  return real === path.join(base, rel).replace(/[\\/]+$/, '');
}

/**
 * The files under a folder, never through a link. Links and folders with a repository of their own
 * are not in it but named in `skipped`. Null when it is too much to list.
 */
async function walk(
  root: string,
  rel: string,
  budget: Budget,
  skipped: string[],
): Promise<FoundFile[] | null> {
  const out: FoundFile[] = [];
  if (!(await isPlain(root, rel))) {
    skipped.push(rel);
    return out;
  }
  const folders = [rel];
  for (let dir = folders.pop(); dir !== undefined; dir = folders.pop()) {
    if (Date.now() > budget.until) return null;
    const entries = await readdir(path.join(root, dir), { withFileTypes: true }).catch(() => null);
    if (!entries) {
      skipped.push(dir);
      continue;
    }
    if (entries.some((e) => isGitPath(e.name))) {
      skipped.push(`${dir} (a repository of its own)`);
      continue;
    }
    const files: string[] = [];
    for (const e of entries) {
      const p = `${dir}${e.name}`;
      if (e.isDirectory()) folders.push(`${p}/`);
      else if (e.isFile() && !movePathProblem(p)) files.push(p);
      else skipped.push(p);
    }
    budget.files -= files.length;
    if (budget.files < 0 || out.length + files.length > MAX_MOVE_FILES) return null;
    const sizes = await mapLimit(files, 16, async (p) => {
      const info = await lstat(path.join(root, p)).catch(() => null);
      return info?.isFile() ? { path: p, size: info.size, time: info.mtimeMs } : null;
    });
    for (const [i, f] of sizes.entries()) {
      if (f) out.push(f);
      else skipped.push(files[i] as string);
    }
  }
  return out;
}

const totalSize = (files: readonly FoundFile[]) => files.reduce((n, f) => n + f.size, 0);

/** An entry of the lists as lines: a file whose name says it is a secret gets a line of its own. */
function lines(entry: string, files: FoundFile[], ignored: boolean): Found[] {
  const line = (p: string, list: FoundFile[], secret: boolean): Found => ({
    path: p,
    files: list.length,
    size: totalSize(list),
    secret,
    cache: ignored && looksCached(p),
    tooBig: totalSize(list) > MAX_MOVE_BYTES,
    ignored,
    list,
  });
  const secrets = files.filter((f) => looksSecret(f.path));
  // A cache is full of names that only look like it, and is no use without them: one line.
  if (!entry.endsWith('/') || looksCached(entry)) return [line(entry, files, secrets.length > 0)];
  const rest = files.filter((f) => !looksSecret(f.path));
  return [
    ...(rest.length > 0 ? [line(entry, rest, false)] : []),
    ...secrets.map((f) => line(f.path, [f], true)),
  ];
}

const STATUS = [
  'status',
  '--porcelain=v1',
  '-z',
  '--untracked-files=normal',
  '--ignored=matching',
  '--no-renames',
];

/** Read everything the dialog shows. Nothing is written into the repo. */
export async function listMove(cwd: string): Promise<Listing> {
  const temp = await mkdtemp(path.join(tmpdir(), 'fd-move-'));
  try {
    return await list(cwd, { timeout: 60_000, lfs: path.join(temp, 'lfs') });
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
      (err: unknown) => console.error('daemon: could not remove a temporary folder:', err),
    );
  }
}

async function list(cwd: string, o: MoveGitOptions): Promise<Listing> {
  const ask = async (...args: string[]) => (await moveGit(root, args, o)).replace(/\r?\n$/, '');
  let root = cwd;
  try {
    root = path.resolve(await ask('rev-parse', '--show-toplevel'));
  } catch {
    throw new RequestError('This flight is not in a git repository, so there is nothing to pack.');
  }
  let head: string;
  try {
    head = await ask('rev-parse', '--verify', 'HEAD^{commit}');
  } catch {
    throw new RequestError('This repository has no commit yet. Make one first.');
  }
  if ((await ask('rev-parse', '--is-shallow-repository')) === 'true') {
    throw new RequestError(
      'This clone holds only part of its history. Run git fetch --unshallow first.',
    );
  }
  const partial = await moveGit(
    root,
    ['config', '--get-regexp', '^(remote\\..*\\.promisor|extensions\\.partialclone)$'],
    o,
  ).catch(() => '');
  if (partial.trim() !== '') {
    throw new RequestError('This is a partial clone, without all of its files. Clone it in full.');
  }

  const leftOut: string[] = [];
  const branch = await currentBranch(root, o);
  if (branch !== null && !MoveBranchName.safeParse(branch).success) {
    throw new RequestError(`A package cannot hold a branch named ${branch}. Rename it first.`);
  }
  // Independent reads, side by side: the dialog waits for all of them.
  // Folders git could not open: it only warns of them.
  let warned = '';
  const heard = {
    ...o,
    onStderr: (text: string) => {
      warned = text;
    },
  };
  const [url, refs, stashText, state, status, others0, index0, lfs0, quiet0, allRefs, trees0] =
    await Promise.all([
      ask('config', '--get', 'remote.origin.url').catch(() => ''),
      ask('for-each-ref', '--format=%(refname:lstrip=2)%00%(objectname)', 'refs/heads'),
      ask('stash', 'list', '--format=%H%x09%gs').catch(() => ''),
      workState(root, o).catch((err: unknown) => {
        if (err instanceof CannotCarry) return err;
        throw err;
      }),
      moveGit(root, STATUS, heard),
      moveGit(root, ['ls-files', '-z', '--others', '--exclude-standard'], o),
      moveGit(root, ['ls-files', '-s', '-z'], o),
      moveGit(root, ['ls-files', '-z', '--', ':(top,attr:filter=lfs)'], o).catch(() => ''),
      moveGit(root, ['ls-files', '-v', '-z'], o),
      ask('for-each-ref', '--format=%(refname)'),
      ask('worktree', 'list', '--porcelain'),
    ]);
  const clean = withoutPassword(url.trim());
  const origin = validMoveOrigin(clean) ? clean : null;
  if (url && !origin) leftOut.push('The address of origin, which is not a plain https or ssh one');
  else if (clean !== url.trim()) leftOut.push('The sign-in that was in the address of origin');

  const allBranches = (refs === '' ? [] : refs.split('\n')).map((l) => {
    const [name = '', sha = ''] = l.split('\0');
    return { name, sha };
  });
  const others = allBranches.filter((b) => b.name !== branch);
  const usable = others.filter((b) => MoveBranchName.safeParse(b.name).success);
  const unusable = others.filter((b) => !usable.includes(b)).map((b) => b.name);
  // Names Windows would keep in one place: only the first can go in.
  const places = new Set(branch === null ? [] : [movePathKey(branch)]);
  const kept = usable.filter((b) => {
    if (places.size > 200 || places.has(movePathKey(b.name))) return false;
    places.add(movePathKey(b.name));
    return true;
  });
  unusable.push(...usable.filter((b) => !kept.includes(b)).map((b) => b.name));
  if (unusable.length > 0) leftOut.push(`Branches a package cannot hold: ${named(unusable)}`);
  const ahead = async (sha: string) =>
    Number(await ask('rev-list', '--count', sha, '--not', '--remotes'));
  const branches = await mapLimit(kept, 4, async (b) => ({ ...b, unpushed: await ahead(b.sha) }));

  const stashLines = stashText === '' ? [] : stashText.split('\n');
  const stashes = await mapLimit(stashLines.slice(0, MAX_MOVE_STASHES), 4, async (l) => {
    const [sha = '', message = ''] = l.split('\t');
    const names = [
      ...items0(await moveGit(root, ['diff', '--name-only', '-z', `${sha}^1`, sha, '--'], o)),
      ...items0(
        await moveGit(root, ['ls-tree', '-r', '-z', '--name-only', `${sha}^3`], o).catch(() => ''),
      ),
    ];
    return { sha, message: cut(message), secret: names.some(looksSecret) };
  });
  if (stashLines.length > MAX_MOVE_STASHES) {
    leftOut.push(`${stashLines.length - MAX_MOVE_STASHES} older stashes`);
  }

  let work = state instanceof CannotCarry ? null : state;
  let changesProblem = state instanceof CannotCarry ? state.message : null;
  const bad = work?.files.find((f) => movePathProblem(f.path));
  if (bad) changesProblem = `${bad.path} ${movePathProblem(bad.path)}. Commit it first.`;
  else if ((work?.files.length ?? 0) > MAX_MOVE_CHANGES) {
    changesProblem = 'There are too many of them. Commit them first.';
  }
  if (changesProblem !== null) work = null;

  const found = new Map<string, Found>();
  const skipped: string[] = [];
  const budget = { files: MAX_WALK, until: Date.now() + WALK_MS };
  const entries = items0(status).filter((e) => /^(\?\?|!!) /.test(e));
  const untracked = items0(others0);
  // git status leaves out what is in a folder that took a tracked file's place.
  const covered = new Set(entries.map((e) => e.slice(3)));
  for (const u of untracked) {
    let at = u.length;
    while (at > 0 && !covered.has(u.slice(0, at))) at = u.lastIndexOf('/', at - 2) + 1;
    if (at <= 0) entries.push(`?? ${u}`);
  }
  // Untracked files first: they are the work, and get what there is of the walk's limits.
  entries.sort((a, b) => Number(a.startsWith('!!')) - Number(b.startsWith('!!')));
  for (const entry of entries.slice(0, MAX_ITEMS)) {
    const ignored = entry.startsWith('!!');
    const p = entry.slice(3);
    let files: FoundFile[] | null;
    if (p.endsWith('/') && ignored) files = await walk(root, p, budget, skipped);
    else {
      // Never the ignored files of an untracked folder: they are listed on their own.
      const names = p.endsWith('/') ? untracked.filter((u) => u.startsWith(p) && u !== p) : [p];
      if (p.endsWith('/') && names.length === 0) skipped.push(`${p} (a repository of its own)`);
      files = [];
      const plain = new Map<string, boolean>();
      for (const n of names) {
        const dir = path.posix.dirname(n.replace(/\/$/, ''));
        if (!plain.has(dir)) plain.set(dir, await isPlain(root, dir === '.' ? '' : dir));
        if (!plain.get(dir)) {
          skipped.push(n);
          continue;
        }
        const info = await lstat(path.join(root, n)).catch(() => null);
        if (info?.isFile() && !movePathProblem(n))
          files.push({ path: n, size: info.size, time: info.mtimeMs });
        else skipped.push(n.endsWith('/') ? `${n} (a repository of its own)` : n);
      }
      if (files.length > MAX_MOVE_FILES) files = null;
    }
    if (files === null) {
      found.set(p, {
        path: p,
        files: 0,
        size: 0,
        secret: false,
        cache: ignored && looksCached(p),
        tooBig: true,
        ignored,
        list: [],
      });
    } else if (files.length > 0) for (const l of lines(p, files, ignored)) found.set(l.path, l);
  }
  if (entries.length > MAX_ITEMS) {
    leftOut.push(`${entries.length - MAX_ITEMS} more untracked or ignored files, too many to list`);
  }
  for (const m of warned.matchAll(/could not open directory '([^']*)'/g)) skipped.push(m[1] ?? '');
  const tracked = items0(index0);
  const trackedPaths = tracked.map((l) => l.slice(l.indexOf('\t') + 1));
  const clash = movePathClash([...new Set(trackedPaths)]);
  if (clash) {
    throw new RequestError(
      `This repository has two files that Windows keeps in one place: ${clash} and the same name in other letters. Rename one and commit it first.`,
    );
  }
  // A tracked file whose name only changed its case on disk can be listed as untracked too.
  const seen = new Set(trackedPaths.map(movePathKey));
  for (const f of found.values()) {
    f.list = f.list.filter((x) => {
      const place = movePathKey(x.path);
      if (seen.has(place)) skipped.push(x.path);
      return !seen.has(place) && seen.add(place);
    });
    f.files = f.list.length;
    f.size = totalSize(f.list);
    if (f.files === 0 && !f.tooBig) found.delete(f.path);
  }
  if (skipped.length > 0) {
    leftOut.push(`Links, other repositories, and files that cannot be read: ${named(skipped)}`);
  }

  const submodules = tracked
    .filter((l) => l.startsWith('160000'))
    .map((l) => l.split('\t')[1] ?? '');
  if (submodules.length > 0) leftOut.push(`Submodules: ${named(submodules)}`);
  const lfs = items0(lfs0);
  if (lfs.length > 0) {
    leftOut.push(`The contents of ${plural(lfs.length, 'Git LFS file')}: ${named(lfs)}`);
  }
  const quiet = items0(quiet0)
    .filter((l) => /^([a-z]|S) /.test(l))
    .map((l) => l.slice(2));
  if (quiet.length > 0) {
    leftOut.push(`Changes to files git was told not to look at: ${named(quiet)}`);
  }
  const changedLfs = (work?.files ?? []).filter((f) => lfs.includes(f.path)).map((f) => f.path);
  if (changedLfs.length > 0) {
    leftOut.push(`Your changes to Git LFS files, which stay here: ${named(changedLfs)}`);
  }
  const others1 = allRefs.split('\n').filter((r) => r && !/^refs\/(heads|remotes|stash)/.test(r));
  const tags = others1.filter((r) => r.startsWith('refs/tags/'));
  if (tags.length > 0) {
    leftOut.push(`${plural(tags.length, 'tag')}; those that are on origin come with a clone`);
    const only = await ask(
      ...['log', '--tags', '--simplify-by-decoration', '--decorate=full', '--format=%D'],
      ...['--not', '--remotes', '--branches'],
    );
    const names = [...only.matchAll(/refs\/tags\/([^,\n]+)/g)].map((m) => m[1] ?? '');
    if (names.length > 0) {
      leftOut.push(`Commits that only a tag here has, on no branch or remote: ${named(names)}`);
    }
  }
  const rest = others1.filter((r) => !r.startsWith('refs/tags/'));
  if (rest.length > 0) leftOut.push(`Git notes and other refs: ${named(rest)}`);
  if (existsSync(await gitPath(root, 'BISECT_LOG', o))) leftOut.push('The bisect under way');
  const trees = trees0.match(/^worktree /gm)?.length ?? 1;
  if (trees > 1) {
    leftOut.push(
      `Uncommitted work, and commits on no branch, in this repository's ${plural(trees - 1, 'other worktree folder')}`,
    );
  }
  leftOut.push(
    "Claude's conversation, and Claude Code's settings and memory outside the project folder",
    "Git settings, hooks, and this clone's own list of ignored files (.git/info/exclude)",
  );

  // Files in commits no remote has: the bundle holds them, so the user hears of a likely secret.
  const committed = items0(
    await moveGit(
      root,
      ['log', '--format=', '--name-only', '-z', '--branches', 'HEAD', '--not', '--remotes'],
      o,
    ),
  ).map((n) => n.trim());
  const committedSecrets = [...new Set(committed.filter(looksSecret))].slice(0, 50);

  const project = path.basename(root);
  const folder = validFolderName(project) ? project : 'project';
  const day = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  const mine = [...found.values()];
  const item = ({ list: _l, ignored: _i, ...rest }: Found): MoveItem => rest;
  return {
    work,
    found,
    draft: {
      state: createHash('sha256')
        .update(JSON.stringify([head, branch, refs, stashText, status, untracked, work, url]))
        .digest('hex'),
      root,
      project: folder,
      file: `${folder.slice(0, 60)}-move-${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}.zip`,
      origin,
      branch,
      head,
      unpushed: await ahead(head),
      branches,
      stashes,
      committedSecrets,
      // Likely secrets first, so a long list never cuts one off.
      changes: (work?.files ?? [])
        .map((f) => ({ path: f.path, secret: looksSecret(f.path) }))
        .sort((a, b) => Number(b.secret) - Number(a.secret))
        .slice(0, MAX_SHOWN_CHANGES),
      changed: work?.files.length ?? 0,
      changesProblem,
      untracked: mine.filter((f) => !f.ignored).map(item),
      ignored: mine.filter((f) => f.ignored).map(item),
      leftOut: leftOut.map(cut),
    },
  };
}

interface Packing {
  listing: Listing;
  body: MoveRequest;
  name: string;
  signal: AbortSignal;
  phase: (text: string, percent?: number | null) => void;
}

/** The largest patch git applies, less a little. */
const MAX_PATCH = 1023 * 1024 * 1024 - 1024;

/** A patch as it comes, refused once git on the other side could not take it. */
export async function* patchLimit(
  from: AsyncIterable<Buffer>,
  most = MAX_PATCH,
): AsyncGenerator<Buffer> {
  let size = 0;
  for await (const b of from) {
    size += b.length;
    if (size > most) {
      throw new RequestError(
        'The uncommitted changes are too large for a package. Commit the large files first.',
      );
    }
    yield b;
  }
}

/** The patches' fixed form, whatever the user's own diff settings say. */
const PATCH = [
  'diff',
  '--binary',
  '--full-index',
  '--no-renames',
  '--no-ext-diff',
  '--no-textconv',
  '--no-color',
  '--ignore-submodules=all',
  '-U3',
  '--src-prefix=a/',
  '--dst-prefix=b/',
];

/**
 * Write the package into `target`, which must not exist. Resolves to its size, checksum, and what
 * is not in it. A file that could not be finished is removed: it was this function's own.
 */
export async function writeMove(
  target: string,
  p: Packing,
): Promise<{ size: number; sha256: string; leftOut: string[]; packed: Packed | null }> {
  const { draft, found, work } = p.listing;
  const { body, signal } = p;
  const o: MoveGitOptions = { signal };
  const branches = [
    ...(draft.branch ? [{ name: draft.branch, sha: draft.head }] : []),
    ...body.branches.map((name) => {
      const b = draft.branches.find((x) => x.name === name);
      if (!b) throw new RequestError(`There is no branch ${name} any more. Look again.`);
      return { name: b.name, sha: b.sha };
    }),
  ];
  if (branches.length > MAX_MOVE_BRANCHES) throw new RequestError('That is too many branches.');
  const stashes = draft.stashes.filter((s) => body.stashes.includes(s.sha));
  const picked = body.items.map((i) => {
    const f = found.get(i);
    if (!f || f.tooBig) throw new RequestError(`${i} cannot be packed. Look again.`);
    return f;
  });
  const files = picked.flatMap((f) => f.list.map((x) => ({ ...x, ignored: f.ignored })));
  if (files.length > MAX_MOVE_FILES) {
    throw new RequestError(
      `That is ${files.length} files. A package holds ${MAX_MOVE_FILES}: untick a folder a tool can make again.`,
    );
  }
  if (totalSize(files) > MAX_MOVE_BYTES) {
    throw new RequestError('That is more than the 4 GB a package holds. Untick something.');
  }
  if (body.changes && !work) throw new RequestError(draft.changesProblem ?? 'Look again.');
  const changes = body.changes && work && work.files.length > 0 ? work : null;
  const leftOut = [
    ...branchesLeft(draft, body),
    ...(work?.files.length && !changes
      ? [`Uncommitted changes to ${plural(work.files.length, 'file')}`]
      : draft.changesProblem
        ? [`Uncommitted changes: ${draft.changesProblem}`]
        : []),
    ...itemsLeft(found, body),
    ...draft.leftOut,
  ].map(cut);

  const temp = await mkdtemp(path.join(tmpdir(), 'fd-move-'));
  o.lfs = path.join(temp, 'lfs');
  let file: Awaited<ReturnType<typeof open>> | null = null;
  try {
    file = await open(target, 'wx+').catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'EEXIST') throw new RequestError(`${target} already exists.`);
      throw new RequestError(fileProblem(err));
    });
    const zip = new ZipWriter(file);
    const parts: MoveManifest['parts'] = [];
    let left = MAX_MOVE_BYTES;
    const add = async (
      name: (typeof parts)[number]['name'],
      from: AsyncIterable<Buffer> | Buffer[],
    ) => {
      const store = name === MOVE_PARTS.bundle;
      const made = await zip.add(name, from, { most: left, store, signal });
      left -= made.size;
      parts.push({ name, ...made });
    };

    p.phase('Packing the commits');
    const bare = path.join(temp, 'repo');
    await mkdir(bare);
    const format = (await moveGit(draft.root, ['rev-parse', '--show-object-format'], o)).trim();
    await moveGit(
      bare,
      ['init', '--quiet', '--bare', '--template=', `--object-format=${format}`, '.'],
      o,
    );
    const objects = (await gitPath(draft.root, 'objects', o)).replaceAll('\\', '/');
    await mkdir(path.join(bare, 'objects', 'info'), { recursive: true });
    await writeFile(path.join(bare, 'objects', 'info', 'alternates'), `${objects}\n`);
    const refs = [
      ...branches.map((b) => `create refs/heads/${b.name} ${b.sha}`),
      ...stashes.map((s, i) => `create ${MOVE_STASH_REF}${i} ${s.sha}`),
      ...(draft.branch ? [] : [`create ${MOVE_HEAD_REF} ${draft.head}`]),
    ];
    await moveGit(bare, ['update-ref', '--stdin'], { ...o, stdin: `${refs.join('\n')}\n` });
    await add(
      MOVE_PARTS.bundle,
      streamGit(bare, ['bundle', 'create', '--quiet', '-', '--branches', '--glob=refs/moved'], o),
    );

    if (changes) {
      p.phase('Packing the uncommitted changes');
      const patch = (...args: string[]) =>
        patchLimit(streamGit(draft.root, [...PATCH, ...args, '--'], o));
      await add(MOVE_PARTS.staged, patch('--cached', 'HEAD'));
      await add(MOVE_PARTS.unstaged, patch());
    }
    await add(MOVE_PARTS.handoff, [Buffer.from(body.handoff, 'utf8')]);

    const listed: MoveManifest['files'] = [];
    const real = await realpath(draft.root);
    for (const [i, f] of files.entries()) {
      p.phase('Packing the other files', Math.floor((i / files.length) * 100));
      const full = path.join(draft.root, f.path);
      // Where it is now, not where a link put there since would lead.
      if ((await realpath(full).catch(() => '')) !== path.join(real, f.path)) {
        throw new RequestError(`${f.path} is gone, or is a link now. Look again.`);
      }
      const made = await zip.add(`${MOVE_FILES}${f.path}`, createReadStream(full), {
        most: left,
        signal,
      });
      left -= made.size;
      listed.push({ path: f.path, ignored: f.ignored, ...made });
    }

    p.phase('Checking');
    const packed = await packedState(p.listing, body, o);
    // The folder and the repo as they were when the list was made: nothing slipped in between.
    const after = await listMove(draft.root);
    if (
      after.draft.state !== draft.state ||
      pickedState(after, body.items) !== pickedState(p.listing, body.items)
    ) {
      throw new ConflictError(CHANGED);
    }
    const crlf = (
      await moveGit(draft.root, ['config', '--get', 'core.autocrlf'], o).catch(() => '')
    ).trim();
    const manifest = MoveManifest.parse({
      format: MOVE_FORMAT,
      version: MOVE_VERSION,
      made: Date.now(),
      project: draft.project,
      name: p.name.slice(0, 80),
      origin: draft.origin,
      autocrlf: crlf === 'true' || crlf === 'input' ? crlf : 'false',
      head: { branch: draft.branch, sha: draft.head },
      branches,
      stashes: stashes.map((s) => ({ sha: s.sha, message: s.message })),
      changes: changes
        ? {
            stagedTree: changes.stagedTree,
            currentTree: changes.currentTree,
            files: changes.files,
          }
        : null,
      checkout: changes?.checkout ?? (await treeSize(draft.root, draft.head, o)),
      files: listed,
      parts,
      leftOut: leftOut.slice(0, 200),
    } satisfies MoveManifest);
    await zip.add(MOVE_PARTS.manifest, [Buffer.from(JSON.stringify(manifest, null, 1), 'utf8')], {
      most: left,
      signal,
    });
    const size = await zip.end();
    await file.sync();
    const sha = createHash('sha256');
    for await (const b of file.createReadStream({ start: 0, autoClose: false })) sha.update(b);
    signal.throwIfAborted();
    await file.close();
    return { size, sha256: sha.digest('hex'), leftOut, packed };
  } catch (err) {
    if (file) {
      await file.close().catch(() => {});
      await rm(target, { force: true, maxRetries: 10, retryDelay: 100 }).catch((e: unknown) =>
        console.error('daemon: could not remove an unfinished package:', e),
      );
    }
    throw err;
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(
      (err: unknown) => console.error('daemon: could not remove a temporary folder:', err),
    );
  }
}

type Packed = Omit<PackedState, 'at' | 'file'>;

/**
 * How the folder is now, for the day its work comes back (#690). Null when it cannot be said: then
 * the folder is never switched, only given branches.
 */
async function packedState(
  { draft, found, work }: Listing,
  body: MoveRequest,
  o: MoveGitOptions,
): Promise<Packed | null> {
  if (!work || draft.branch === null) return null;
  try {
    const { tree, stagedTree } = await wholeState(draft.root, { ...o, timeout: 60_000 });
    return {
      root: draft.root,
      branch: draft.branch,
      head: draft.head,
      stagedTree,
      tree,
      changes: body.changes || work.files.length === 0,
      files: body.items
        .map((i) => found.get(i))
        .flatMap((f) => (f && !f.ignored ? f.list.map((x) => x.path) : [])),
    };
  } catch (err) {
    if (o.signal?.aborted) throw err;
    console.warn(`daemon: the state of a packed folder was not noted: ${errorText(err)}`);
    return null;
  }
}

/** The picked files as they are: another size, time, or file in a picked folder is a change. */
const pickedState = (l: Listing, items: readonly string[]) =>
  JSON.stringify(items.map((i) => l.found.get(i)?.list));

const CHANGED = 'The project changed since this list was made. Look again, then pack it.';

function branchesLeft(draft: Listing['draft'], body: MoveRequest): string[] {
  const out: string[] = [];
  const not = draft.branches.filter((b) => !body.branches.includes(b.name));
  if (not.length > 0) {
    out.push(
      `Branches: ${named(not.map((b) => (b.unpushed > 0 ? `${b.name} (${plural(b.unpushed, 'unpushed commit')})` : b.name)))}`,
    );
  }
  const stashes = draft.stashes.filter((s) => !body.stashes.includes(s.sha));
  if (stashes.length > 0) out.push(`Stashes: ${named(stashes.map((s) => s.message))}`);
  return out;
}

function itemsLeft(found: Listing['found'], body: MoveRequest): string[] {
  const picked = new Set(body.items);
  const left = [...found.values()].filter((f) => !picked.has(f.path));
  const say = (what: string, some: Found[]) =>
    some.length > 0 ? [`${what}: ${named(some.map((f) => f.path))}`] : [];
  return [
    ...say(
      'Untracked files',
      left.filter((f) => !f.ignored),
    ),
    ...say(
      'Ignored files',
      left.filter((f) => f.ignored && !f.cache),
    ),
    ...say(
      'Caches and build output',
      left.filter((f) => f.ignored && f.cache),
    ),
  ];
}

interface Job {
  status: MoveStatus;
  stop: AbortController;
  done: Promise<void>;
}

/** Packages being made and just made. One at a time per target; each is cancelled at Quit. */
export class MovePackService {
  readonly #jobs = new Map<string, Job>();
  /** Requests still reading the project: not jobs yet, but Quit waits for them too. */
  readonly #starting = new Set<Promise<unknown>>();
  #closed = false;

  /** Everything that would refuse the request, so nothing is stopped for one that cannot be met. */
  async check(cwd: string, body: MoveRequest): Promise<{ listing: Listing; target: string }> {
    const parent = await realpath(body.parent).catch(() => null);
    if (!parent || !(await stat(parent)).isDirectory()) {
      throw new RequestError(`The folder ${body.parent} does not exist.`);
    }
    const target = path.join(parent, body.file);
    if (existsSync(target)) throw new RequestError(`${target} already exists.`);
    const listing = await listMove(cwd);
    if (listing.draft.state !== body.state) throw new ConflictError(CHANGED);
    // Inside the repo it would be an untracked file of the work it holds.
    if (isInside(parent, await realpath(listing.draft.root))) {
      throw new RequestError('Choose a folder outside the project for the package.');
    }
    return { listing, target };
  }

  /**
   * Start packing. Throws a RequestError when the request cannot be met; what goes wrong later is
   * in the job's status. `onDone` marks the flight.
   */
  async start(
    cwd: string,
    name: string,
    body: MoveRequest,
    onDone: (file: string, packed: PackedState | null) => void | Promise<void>,
  ): Promise<MoveStatus> {
    const checking = this.check(cwd, body);
    this.#starting.add(checking);
    const { listing, target } = await checking.finally(() => this.#starting.delete(checking));
    if (this.#closed) throw new RequestError('FlightDirector is quitting.');
    const id = randomUUID();
    const stop = new AbortController();
    const job: Job = {
      stop,
      done: Promise.resolve(),
      status: {
        id,
        state: 'running',
        phase: 'Starting',
        percent: null,
        path: target,
        size: null,
        sha256: null,
        leftOut: [],
        error: null,
      },
    };
    this.#jobs.set(id, job);
    for (const [old, j] of [...this.#jobs].slice(0, -20)) {
      if (j.status.state !== 'running') this.#jobs.delete(old);
    }
    job.done = writeMove(target, {
      listing,
      body,
      name,
      signal: stop.signal,
      phase: (phase, percent = null) => {
        job.status = { ...job.status, phase, percent };
      },
    }).then(
      async ({ packed, ...made }) => {
        const at = Date.now();
        await onDone(body.file, packed && { ...packed, at, file: body.file });
        job.status = { ...job.status, ...made, state: 'done', phase: 'Done', percent: 100 };
      },
      (err: unknown) => {
        if (stop.signal.aborted) {
          job.status = { ...job.status, state: 'cancelled', phase: null, percent: null };
          return;
        }
        const known = err instanceof RequestError;
        if (!known) console.warn(`daemon: packing a project failed: ${errorText(err)}`);
        const error = known ? err.message : fileProblem(err);
        job.status = { ...job.status, state: 'failed', percent: null, error };
      },
    );
    return job.status;
  }

  status(id: string): MoveStatus | null {
    return this.#jobs.get(id)?.status ?? null;
  }

  /** Stop one that is running; resolves once its unfinished file is gone. */
  async cancel(id: string): Promise<MoveStatus | null> {
    const job = this.#jobs.get(id);
    if (!job) return null;
    job.stop.abort();
    await job.done;
    return job.status;
  }

  running(): boolean {
    return (
      this.#starting.size > 0 || [...this.#jobs.values()].some((j) => j.status.state === 'running')
    );
  }

  async dispose(): Promise<void> {
    this.#closed = true;
    await Promise.allSettled(this.#starting);
    await Promise.all([...this.#jobs.keys()].map((id) => this.cancel(id)));
  }
}
