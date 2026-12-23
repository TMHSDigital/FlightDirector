// Open a moved project (docs/SPEC.md, Moving to another computer; #688): check a package made by
// move-pack.ts, then set the project up in a new folder. The package may come from anyone, so
// nothing in it is believed: every part is checked against the manifest before anything is made,
// git reads the commits from it with checks on, the working files are written by git from content
// ids, and the other files only through real folders of the new project. No setting, hook, or
// command comes out of it, and nothing in it is started.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import {
  type FileHandle,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  realpath,
  rm,
  statfs,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  errorText,
  MAX_MOVE_HANDOFF,
  MAX_MOVE_MANIFEST,
  MOVE_FILES,
  MOVE_FORMAT,
  MOVE_HEAD_REF,
  MOVE_PARTS,
  MOVE_STASH_REF,
  MOVE_VERSION,
  type MovedCheck,
  type MovedLook,
  type MovedOpenRequest,
  type MovedStatus,
  MoveManifest,
  movePathClash,
  movePathKey,
  showHidden,
} from '@fd/shared';
import {
  cloneError,
  cloneProgress,
  removeOwnFolder,
  type SpawnClone,
  spawnClone,
} from './clone.js';
import { RequestError } from './errors.js';
import { fileProblem } from './files.js';
import { GitError, NO_REPO_HOOKS } from './git.js';
import {
  changeList,
  currentBranch,
  gitPath,
  items0,
  type MoveGitOptions,
  moveGit,
  notAsWritten,
  parseRaw,
  RAW,
  settleIndex,
  treeSize,
  workState,
} from './move-git.js';
import { BadPackage, ZipReader } from './move-zip.js';
import { isClaudeConfigPath } from './path-list.js';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** The most of Claude Code's own files the page names. */
const MAX_CLAUDE_FILES = 200;

/** git for the new folder: its own config is only what git itself wrote there. */
const BASE = NO_REPO_HOOKS;
export const GIT_ENV = {
  // The contents of LFS files are not in a package, and its own .lfsconfig would say where from.
  GIT_LFS_SKIP_SMUDGE: '1',
  // The bundle is a file; nothing else is fetched by these runs.
  GIT_ALLOW_PROTOCOL: 'file',
  // No single piece of the package may take more memory than this.
  GIT_ALLOC_LIMIT: '2g',
};
/** The first git whose fetch checks the objects of a bundle; an older one is made to look again. */
const CHECKS_BUNDLES = [2, 46] as const;
/**
 * Check every object read from the package. What passes: known harmless slips of old git versions,
 * and author lines git would not write today, which imported histories hold.
 */
const HARMLESS = [
  ...['zeroPaddedFilemode', 'badTimezone', 'missingSpaceBeforeDate', 'missingNameBeforeEmail'],
  ...['missingSpaceBeforeEmail', 'missingEmail', 'badEmail', 'badName', 'badDate'],
  ...['badDateOverflow', 'zeroPaddedDate', 'multipleAuthors'],
];
const FSCK = [
  ...HARMLESS.flatMap((id) => ['-c', `fsck.${id}=ignore`]),
  ...['fsck', '--strict', '--no-dangling', '--no-progress'],
];

/**
 * Claude Code's own files among these, the ones that can run commands first, then the ones nearest
 * the top: a list that is cut says so, and never cuts those.
 */
export function claudeList(paths: Iterable<string>): string[] {
  const rank = (p: string) =>
    /(^|\/)(\.claude\/settings[^/]*\.json|\.mcp\.json)$/i.test(p)
      ? 0
      : /(^|\/)\.claude\//i.test(p)
        ? 1
        : 2;
  const all = [...new Set(paths)]
    .filter(isClaudeConfigPath)
    .map((p) => ({ p, rank: rank(p), depth: p.split('/').length }))
    .sort((a, b) => a.rank - b.rank || a.depth - b.depth || (a.p < b.p ? -1 : 1))
    .map((x) => showHidden(x.p));
  const more = all.length - MAX_CLAUDE_FILES;
  return more > 0 ? [...all.slice(0, MAX_CLAUDE_FILES), `and ${more} more`] : all;
}

export interface Opened {
  handle: FileHandle;
  zip: ZipReader;
  manifest: MoveManifest;
  seal: string;
}

/** Open a package and check its list of contents. The caller closes the handle. */
export async function openPackage(file: string): Promise<Opened> {
  const info = await lstat(file).catch(() => null);
  if (!info?.isFile()) throw new BadPackage('There is no such file.');
  const handle = await open(file, 'r');
  try {
    const zip = await ZipReader.open(handle);
    const { bytes, sha256 } = await zip.text(MOVE_PARTS.manifest, MAX_MOVE_MANIFEST);
    let json: unknown;
    try {
      json = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw new BadPackage("The package's manifest cannot be read.");
    }
    const said = json as { format?: unknown; version?: unknown } | null;
    if (said?.format !== MOVE_FORMAT) {
      throw new BadPackage('This is not a file made by Move to another computer.');
    }
    if (said.version !== MOVE_VERSION) {
      throw new BadPackage(
        'This package was made by another version of FlightDirector. Update the app on both computers, then pack it again.',
      );
    }
    const parsed = MoveManifest.safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue?.path.map(String).join('.') ?? '';
      throw new BadPackage(
        `The package's manifest is not valid${where ? ` (${where})` : ''}: ${issue?.message ?? 'unknown'}.`,
      );
    }
    const manifest = parsed.data;
    // Exactly the parts the manifest lists, each of the size it says.
    const listed = new Map<string, number>([
      ...manifest.parts.map((p): [string, number] => [p.name, p.size]),
      ...manifest.files.map((f): [string, number] => [`${MOVE_FILES}${f.path}`, f.size]),
    ]);
    for (const [name, entry] of zip.entries) {
      if (name === MOVE_PARTS.manifest) continue;
      const size = listed.get(name);
      if (size === undefined) {
        throw new BadPackage(
          `The package holds ${showHidden(name)}, which its manifest does not list.`,
        );
      }
      if (entry.size !== size) {
        throw new BadPackage(`${showHidden(name)} is not the size the manifest says.`);
      }
      listed.delete(name);
    }
    const [missing] = listed.keys();
    if (missing) throw new BadPackage(`The package is missing ${showHidden(missing)}.`);
    return { handle, zip, manifest, seal: sha256 };
  } catch (err) {
    await handle.close();
    throw err;
  }
}

/** What a package holds, for the user to read before anything is written (POST /moved/look). */
export async function lookAtPackage(file: string): Promise<Omit<MovedLook, 'backTo'>> {
  const { handle, zip, manifest, seal } = await openPackage(file).catch(refused);
  try {
    const part = manifest.parts.find((p) => p.name === MOVE_PARTS.handoff);
    const { bytes, sha256 } = await zip.text(MOVE_PARTS.handoff, MAX_MOVE_HANDOFF * 4);
    if (sha256 !== part?.sha256) throw new BadPackage(changed(MOVE_PARTS.handoff));
    const text = showHidden(bytes.toString('utf8').replaceAll('\r\n', '\n'));
    // Claude Code runs a prompt that starts with one of these as a command of its own.
    const handoff = /^\s*[!/#&]/.test(text) ? `From the other computer:\n\n${text}` : text;
    return {
      seal,
      manifest,
      handoff,
      claudeFiles: claudeList([
        ...manifest.files.map((f) => f.path),
        ...(manifest.changes?.files.map((f) => f.path) ?? []),
      ]),
    };
  } catch (err) {
    return refused(err);
  } finally {
    await handle.close();
  }
}

const changed = (name: string) =>
  `${showHidden(name)} in the package is damaged or was changed: its checksum is not the one in the manifest.`;

/** A package's own fault is told to the user as it is. */
export function refused(err: unknown): never {
  if (err instanceof BadPackage) throw new RequestError(err.message);
  if (err instanceof RequestError) throw err;
  throw new RequestError(fileProblem(err));
}

export interface Setup {
  opened: Opened;
  target: string;
  useOrigin: boolean;
  signal: AbortSignal;
  phase: (text: string, percent?: number | null) => void;
  startClone: SpawnClone;
}

/** Read every part against its checksum, keeping the ones git reads in `temp`. */
async function checkParts(s: Setup, temp: string): Promise<void> {
  const { zip, manifest } = s.opened;
  const all = [
    ...manifest.parts.map((p) => ({ entry: p.name as string, sha256: p.sha256, keep: p.name })),
    ...manifest.files.map((f) => ({
      entry: `${MOVE_FILES}${f.path}`,
      sha256: f.sha256,
      keep: null,
    })),
  ];
  for (const [i, part] of all.entries()) {
    s.phase('Checking the package', Math.floor((i / all.length) * 100));
    const sha = await zip.read(
      part.entry,
      async (from) => {
        if (part.keep) {
          await pipeline(from, createWriteStream(path.join(temp, part.keep), { flags: 'wx' }));
        } else for await (const _ of from);
      },
      s.signal,
    );
    if (sha !== part.sha256) throw new BadPackage(changed(part.entry));
  }
}

/** Clone from the package's origin into the empty `target`; why it failed, or null. */
function cloneOrigin(s: Setup, url: string): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    const child = s.startClone(
      [
        'clone',
        '--progress',
        '--no-checkout',
        '--no-recurse-submodules',
        '--origin',
        'origin',
        '--',
        url,
        s.target,
      ],
      path.dirname(s.target),
    );
    const stop = () => child.kill();
    s.signal.addEventListener('abort', stop, { once: true });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (text: string) => {
      stderr = (stderr + text).slice(-16_000);
      const { phase, percent } = cloneProgress(stderr);
      if (phase) s.phase(`Cloning from origin: ${phase}`, percent);
    });
    const end = (why: string | null) => {
      s.signal.removeEventListener('abort', stop);
      if (s.signal.aborted) reject(s.signal.reason);
      else resolve(why);
    };
    child.once('error', (err) => end(`Could not start git: ${err.message}`));
    child.once('close', (code) => end(code === 0 ? null : cloneError(stderr)));
    if (s.signal.aborted) stop();
  });
}

/**
 * Whether `dir` holds `part` by that name. Windows opens a folder by its short name too
 * (`CLAUDE~1`, `CL59A6~1`), so a path could say one name and be written under another.
 */
export async function byItsName(dir: string, part: string): Promise<boolean> {
  if (!/~\d/.test(part)) return true;
  const key = movePathKey(part);
  return (await readdir(dir)).some((n) => movePathKey(n) === key);
}

const otherName = (p: string) =>
  new BadPackage(`${showHidden(p)} would be written under another name than it says.`);

/** Make the folder a file goes into, one real folder at a time: never through a link. */
async function realFolder(root: string, rel: string): Promise<string> {
  const parts = rel.split('/');
  const name = parts.pop() as string;
  let dir = root;
  for (const part of parts) {
    dir = path.join(dir, part);
    await mkdir(dir).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'EEXIST') throw err;
    });
    if (!(await lstat(dir)).isDirectory()) {
      throw new BadPackage(`${showHidden(rel)} would be written through a link.`);
    }
    if (!(await byItsName(path.dirname(dir), part))) throw otherName(rel);
  }
  return path.join(dir, name);
}

export async function hashOf(file: string, signal: AbortSignal): Promise<string> {
  const sha = createHash('sha256');
  await pipeline(createReadStream(file), sha, { signal });
  return sha.digest('hex');
}

interface Finished {
  checks: MovedCheck[];
  notes: string[];
  claudeFiles: string[];
}

/** Set the project up in `target`, a new and empty folder. Throws when anything does not fit. */
export async function setUp(s: Setup, temp: string): Promise<Finished> {
  const { target, signal } = s;
  const { zip, manifest: m } = s.opened;
  const o: MoveGitOptions = { signal, base: BASE, env: GIT_ENV };
  const git = async (...args: string[]) => (await moveGit(target, args, o)).replace(/\r?\n$/, '');
  const notes: string[] = [];
  const room = await statfs(target);
  const needs = [m.checkout.bytes, ...m.parts.map((p) => p.size), ...m.files.map((f) => f.size)];
  if (needs.reduce((a, b) => a + b, 0) > room.bavail * room.bsize) {
    throw new BadPackage('There is not enough room on that drive for what the package holds.');
  }
  await checkParts(s, temp);

  let cloned = false;
  if (m.origin && s.useOrigin) {
    s.phase('Cloning from origin');
    const why = await cloneOrigin(s, m.origin);
    if (why === null) cloned = true;
    else {
      notes.push(
        `Not cloned from origin: ${showHidden(why)} The project was set up from the package alone.`,
      );
      // What a failed clone left; the folder is this setup's own.
      await removeOwnFolder(target);
      await mkdir(target);
    }
  }
  if (!cloned) {
    await git(
      'init',
      '--quiet',
      '--template=',
      `--object-format=${m.head.sha.length === 64 ? 'sha256' : 'sha1'}`,
      '.',
    );
    if (m.origin) await git('remote', 'add', 'origin', m.origin);
  }

  s.phase('Reading the commits');
  const bundle = path.join(temp, MOVE_PARTS.bundle);
  const heads = new Map(
    (await git('bundle', 'list-heads', bundle)).split('\n').map((l): [string, string] => {
      const at = l.indexOf(' ');
      return [l.slice(at + 1), l.slice(0, at)];
    }),
  );
  const wanted = new Map<string, string>([
    ...m.branches.map((b): [string, string] => [`refs/heads/${b.name}`, b.sha]),
    ...m.stashes.map((x, i): [string, string] => [`${MOVE_STASH_REF}${i}`, x.sha]),
    ...(m.head.branch === null ? [[MOVE_HEAD_REF, m.head.sha] as [string, string]] : []),
  ]);
  for (const [ref, sha] of wanted) {
    if (heads.get(ref) !== sha) {
      throw new BadPackage(
        `The package is missing the commit ${sha.slice(0, 12)} its manifest lists.`,
      );
    }
  }
  if (heads.size !== wanted.size) {
    throw new BadPackage('The package holds commits its manifest does not list.');
  }
  // Into a place of their own first, so nothing the clone made is moved by a fetch; kept as one
  // pack, never written out as loose files.
  const fetch = (check: boolean) =>
    git(
      ...['-c', `fetch.fsckObjects=${check}`, '-c', 'fetch.unpackLimit=1'],
      'fetch',
      '--quiet',
      '--no-tags',
      '--no-write-fetch-head',
      '--no-recurse-submodules',
      '--no-auto-maintenance',
      bundle,
      '+refs/heads/*:refs/moved-in/heads/*',
      '+refs/moved/*:refs/moved-in/moved/*',
    );
  const damaged = (err: unknown): never => {
    if (signal.aborted) throw err;
    console.warn(`daemon: a package's commits were refused: ${errorText(err)}`);
    throw new BadPackage('The commits in the package are damaged or not complete.');
  };
  const [major = 0, minor = 0] = (/(\d+)\.(\d+)/.exec(await git('version')) ?? [])
    .slice(1)
    .map(Number);
  let checked =
    major > CHECKS_BUNDLES[0] || (major === CHECKS_BUNDLES[0] && minor >= CHECKS_BUNDLES[1]);
  await fetch(true).catch(async (err: unknown) => {
    if (!/fsck error/.test(errorText(err))) damaged(err);
    signal.throwIfAborted();
    // That check allows nothing, not even an odd author line: git fsck, which is slower, does.
    checked = false;
    await fetch(false).catch(damaged);
  });
  if (!checked) await git(...FSCK).catch(damaged);
  for (const sha of new Set(wanted.values())) {
    await git('cat-file', '-e', `${sha}^{commit}`).catch(() => {
      throw new BadPackage(`The package is missing the commit ${sha.slice(0, 12)}.`);
    });
  }

  s.phase('Making the branches');
  const listRefs = async (under: string) =>
    (await git('for-each-ref', '--format=%(refname)', under)).split('\n').filter(Boolean);
  const taken = new Set(m.branches.map((b) => movePathKey(b.name)));
  // Git keeps no branch beside a folder of branches with the same name.
  const isTaken = (name: string) =>
    taken.has(name) || [...taken].some((t) => t.startsWith(`${name}/`));
  const stashes = m.stashes.map((x, i) => {
    let name = `moved-stash-${i + 1}`;
    while (isTaken(name)) name += '-1';
    taken.add(name);
    return { name, sha: x.sha };
  });
  const made = [...m.branches, ...stashes];
  // HEAD first, so no branch being made or removed is the one checked out.
  await git('update-ref', '--no-deref', 'HEAD', m.head.sha);
  const own = await listRefs('refs/heads');
  const temporary = await listRefs('refs/moved-in');
  // The clone's own branch goes: it is at origin's commit, and origin/<name> still says where.
  await moveGit(target, ['update-ref', '--no-deref', '--stdin'], {
    ...o,
    stdin: [...own, ...temporary].map((r) => `delete ${r}\n`).join(''),
  });
  await moveGit(target, ['update-ref', '--no-deref', '--stdin'], {
    ...o,
    stdin: made.map((b) => `create refs/heads/${b.name} ${b.sha}\n`).join(''),
  });
  if (m.head.branch !== null) await git('symbolic-ref', 'HEAD', `refs/heads/${m.head.branch}`);
  const remote = new Map(
    (await git('for-each-ref', '--format=%(refname:lstrip=3) %(objectname)', 'refs/remotes/origin'))
      .split('\n')
      .map((l) => [l.slice(0, l.lastIndexOf(' ')), l.slice(l.lastIndexOf(' ') + 1)] as const),
  );
  for (const b of m.branches) {
    const theirs = remote.get(b.name);
    if (!theirs) continue;
    await git('branch', '--quiet', `--set-upstream-to=refs/remotes/origin/${b.name}`, b.name);
    const more = Number(await git('rev-list', '--count', `${b.sha}..${theirs}`));
    if (more > 0) {
      notes.push(
        `origin/${b.name} has ${plural(more, 'commit')} that ${b.name} does not have. Both were left as they are.`,
      );
    }
  }

  s.phase('Writing the files');
  // The uncommitted changes become content ids first, in the index alone; then git writes the
  // folder from them. No patch is ever applied to a file on disk.
  const tooMuch = new BadPackage('The commits hold more files than the package says.');
  // Counted before git reads them all into memory: few bytes can name any number of files.
  const most = m.checkout.files + (m.changes?.files.length ?? 0);
  if ((await treeSize(target, m.head.sha, o, most)).files > most) throw tooMuch;
  await git('read-tree', m.head.sha);
  const apply = async (part: string) => {
    if (!m.parts.some((p) => p.name === part && p.size > 0)) return;
    await git('apply', '--cached', '--binary', '--whitespace=nowarn', path.join(temp, part)).catch(
      (err: unknown) => {
        if (signal.aborted) throw err;
        throw new BadPackage('The uncommitted changes in the package do not fit its commits.');
      },
    );
  };
  await apply(MOVE_PARTS.staged);
  const staged = await git('write-tree');
  const rawStaged = parseRaw(await moveGit(target, RAW, o));
  await apply(MOVE_PARTS.unstaged);
  const current = await git('write-tree');
  if (m.changes && (staged !== m.changes.stagedTree || current !== m.changes.currentTree)) {
    throw new BadPackage('The uncommitted changes in the package are not the ones it lists.');
  }
  // The user read this list: exactly these files, and none that git does not track yet, which
  // packing puts with the other files.
  const rawCurrent = parseRaw(await moveGit(target, RAW, o));
  const known = new Set(rawStaged.map((c) => c.path));
  if (
    JSON.stringify(changeList(rawStaged, rawCurrent)) !== JSON.stringify(m.changes?.files ?? []) ||
    rawCurrent.some((c) => c.old === null && !known.has(c.path))
  ) {
    throw new BadPackage('The uncommitted changes in the package are not the ones it lists.');
  }
  const size = await treeSize(target, current, o, m.checkout.files);
  if (size.files !== m.checkout.files || size.bytes !== m.checkout.bytes) throw tooMuch;
  const tracked = items0(await moveGit(target, ['ls-files', '-z'], o));
  const clash = movePathClash(tracked);
  if (clash) {
    throw new BadPackage(
      `The commits hold two files that Windows keeps in one place: ${showHidden(clash)} and the same name in other letters.`,
    );
  }
  const places = new Set(tracked.map(movePathKey));
  const over = m.files.find((f) => places.has(movePathKey(f.path)));
  if (over) {
    throw new BadPackage(`${showHidden(over.path)} is already one of the files in the commits.`);
  }
  const write = async (f: { path: string; sha256: string }) => {
    const full = await realFolder(target, f.path);
    const sha = await zip
      .read(
        `${MOVE_FILES}${f.path}`,
        (from) => pipeline(from, createWriteStream(full, { flags: 'wx' })),
        signal,
      )
      .catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'EEXIST') throw err;
        throw new BadPackage(`${showHidden(f.path)} is already one of the files in the commits.`);
      });
    if (sha !== f.sha256) throw new BadPackage(changed(f.path));
  };
  // These say how git writes the others, so they come first.
  const isAttributes = (f: { path: string }) => /(^|\/)\.gitattributes$/i.test(f.path);
  for (const f of m.files.filter(isAttributes)) await write(f);
  await git('checkout-index', '--all', '--quiet');
  for (const p of tracked) {
    if (!/~\d/.test(p)) continue;
    let dir = target;
    for (const part of p.split('/')) {
      if (!(await byItsName(dir, part))) throw otherName(p);
      dir = path.join(dir, part);
    }
  }
  await git('read-tree', staged);

  for (const [i, f] of m.files.entries()) {
    s.phase('Writing the other files', Math.floor((i / m.files.length) * 100));
    if (!isAttributes(f)) await write(f);
  }

  s.phase('Comparing with the package');
  const checks: MovedCheck[] = [];
  const check = (ok: boolean, good: string, bad: string) =>
    checks.push({ ok, text: (ok ? good : bad).slice(0, 1000) });
  const branchNow = await currentBranch(target, o);
  const headNow = await git('rev-parse', 'HEAD');
  const short = m.head.sha.slice(0, 12);
  check(
    branchNow === m.head.branch && headNow === m.head.sha,
    m.head.branch ? `On ${m.head.branch}, at commit ${short}` : `At commit ${short}, on no branch`,
    `Not at the packed commit ${short}`,
  );
  const refs = new Map(
    (await git('for-each-ref', '--format=%(objectname) %(refname:lstrip=2)', 'refs/heads'))
      .split('\n')
      .map((l) => [l.slice(l.indexOf(' ') + 1), l.slice(0, l.indexOf(' '))] as const),
  );
  const wrong = made.filter((b) => refs.get(b.name) !== b.sha).map((b) => b.name);
  check(
    wrong.length === 0 && refs.size === made.length,
    `${plural(m.branches.length, 'branch', 'branches')} at the packed commits`,
    `Branches that do not match: ${wrong.join(', ') || 'there are more than were packed'}`,
  );
  if (stashes.length > 0) {
    check(
      stashes.every((b) => refs.get(b.name) === b.sha),
      `${plural(stashes.length, 'stash', 'stashes')}, as ${stashes
        .slice(0, 5)
        .map((b) => b.name)
        .join(', ')}${stashes.length > 5 ? ', ...' : ''}`,
      'The stashes do not match',
    );
    notes.push(
      `Each stash is a branch now. git stash apply ${stashes[0]?.name} brings the first one back into the files; delete a branch once you no longer need it.`,
    );
  }
  // Read back from the folder itself, as packing read it on the first PC. The index holds no file
  // times yet, so git reads every file; only then does it note them as unchanged.
  const now = await workState(target, o);
  // Exits with 1 when a file differs from the index, as the uncommitted ones do.
  await git('update-index', '-q', '--refresh').catch(() => {
    signal.throwIfAborted();
  });
  const equal = m.changes
    ? now.stagedTree === m.changes.stagedTree && now.currentTree === m.changes.currentTree
    : now.files.length === 0;
  // Every file the package or git here calls changed, unless both say the same of it.
  const listed = new Map(m.changes?.files.map((f) => [f.path, f]));
  const found = new Map(now.files.map((f) => [f.path, f]));
  const differ = [...new Set([...listed.keys(), ...found.keys()])].filter((p) => {
    const [was, is] = [listed.get(p), found.get(p)];
    return was?.staged !== is?.staged || was?.current !== is?.current;
  });
  const byBytes = !equal && now.stagedTree === staged && differ.length > 0;
  const same = equal || (byBytes && (await notAsWritten(target, current, differ, o)).length === 0);
  if (byBytes && same) {
    const trees = { staged, tree: current, files: differ };
    notes.push(...(await settleIndex(target, await gitPath(target, 'index', o), trees, o)));
  }
  check(
    same,
    m.changes
      ? `${plural(m.changes.files.length, 'file')} with uncommitted changes, the same as packed`
      : 'No uncommitted changes, as packed',
    `Files that are not as packed: ${differ.slice(0, 20).map(showHidden).join(', ') || 'unknown'}`,
  );
  if (m.files.length > 0) {
    const bad: string[] = [];
    for (const f of m.files) {
      const sha = await hashOf(path.join(target, f.path), signal).catch(() => {
        signal.throwIfAborted();
        return '';
      });
      if (sha !== f.sha256) bad.push(f.path);
    }
    const ignored = m.files.filter((f) => f.ignored).length;
    check(
      bad.length === 0,
      `${plural(m.files.length, 'other file')} the same as packed (${ignored} that git ignores)`,
      `Files that are not as packed: ${bad.slice(0, 20).map(showHidden).join(', ')}`,
    );
  }

  if (m.files.length > 0) {
    const still = new Set(
      items0(
        await moveGit(target, ['check-ignore', '-z', '--stdin'], {
          ...o,
          stdin: m.files.map((f) => `${f.path}\0`).join(''),
        }).catch(() => ''),
      ),
    );
    const some = (list: { path: string }[]) =>
      `${list
        .slice(0, 5)
        .map((f) => showHidden(f.path))
        .join(', ')}${list.length > 5 ? ', ...' : ''}`;
    const unseen = m.files.filter((f) => !f.ignored && still.has(f.path));
    if (unseen.length > 0) {
      notes.push(
        `Git ignores ${plural(unseen.length, 'new file')} here through a list of this computer's own, so git status does not show them: ${some(unseen)}.`,
      );
    }
    const seen = m.files.filter((f) => f.ignored && !still.has(f.path));
    if (seen.length > 0) {
      notes.push(
        `Git ignored ${plural(seen.length, 'file')} through a list of the first computer's own, and shows them as new here: ${some(seen)}. Do not commit them by mistake.`,
      );
    }
  }
  const config = (key: string) => git('config', '--get', key).catch(() => '');
  const crlf = (await config('core.autocrlf')) || 'false';
  if (crlf !== m.autocrlf) {
    notes.push(
      `Git's core.autocrlf is ${showHidden(crlf)} here and was ${m.autocrlf} on the first computer, so line endings in the files may differ. Git counts them as the same.`,
    );
  }
  // The app's own runs turn long paths on; the user's git may not have them.
  const long = [...tracked, ...m.files.map((f) => f.path)].filter(
    (p) => path.join(target, p).length > 259,
  );
  const longPaths = moveGit(target, ['config', '--type=bool', '--get', 'core.longpaths'], {
    ...o,
    env: { ...GIT_ENV, GIT_CONFIG_COUNT: '6' },
  }).catch(() => '');
  if (process.platform === 'win32' && long.length > 0 && (await longPaths).trim() !== 'true') {
    notes.push(
      `${plural(long.length, 'path')} here is longer than 260 characters, which git on this computer refuses. Run git config core.longpaths true in the project, or open it in a folder with a shorter path.`.replace(
        /^(\d\d+|[2-9]) paths here is/,
        '$1 paths here are',
      ),
    );
  }
  if (!(await config('user.name')) || !(await config('user.email'))) {
    notes.push('Git has no name and email for commits on this computer yet.');
  }
  if (m.leftOut.length > 0) {
    notes.push(`Left out when it was packed: ${m.leftOut.map(showHidden).join('; ')}.`);
  }
  return {
    checks,
    notes: notes.map((n) => n.slice(0, 2000)),
    claudeFiles: claudeList([...tracked, ...m.files.map((f) => f.path)]),
  };
}

interface Job {
  status: MovedStatus;
  stop: AbortController;
  done: Promise<void>;
}

/**
 * Projects being set up from a package. Like a clone, each goes only into a folder made for it,
 * so one that fails or is cancelled removes that folder and nothing else.
 */
export class MoveOpenService {
  readonly #jobs = new Map<string, Job>();
  /** Requests still reading the package: not jobs yet, but Quit waits for them too. */
  readonly #starting = new Set<Promise<unknown>>();
  #closed = false;
  readonly #onDone: (folder: string) => Promise<void>;
  readonly #startClone: SpawnClone;

  constructor(onDone: (folder: string) => Promise<void>, startClone: SpawnClone = spawnClone) {
    this.#onDone = onDone;
    this.#startClone = startClone;
  }

  async start(body: MovedOpenRequest): Promise<MovedStatus> {
    const begun = this.#begin(body);
    this.#starting.add(begun);
    return begun.finally(() => this.#starting.delete(begun));
  }

  async #begin(body: MovedOpenRequest): Promise<MovedStatus> {
    const opened = await openPackage(body.file).catch(refused);
    let target: string;
    try {
      if (opened.seal !== body.seal) {
        throw new RequestError('The package changed since you looked at it. Open it again.');
      }
      const parent = await realpath(body.parent).catch(() => null);
      if (!parent || !(await lstat(parent)).isDirectory()) {
        throw new RequestError(`The folder ${body.parent} does not exist.`);
      }
      if (this.#closed) throw new RequestError('FlightDirector is quitting.');
      target = path.join(parent, body.folder);
      // Not recursively, as for a clone: a folder that is there already is never this setup's.
      await mkdir(target).catch((err: NodeJS.ErrnoException) => {
        throw new RequestError(
          err.code === 'EEXIST'
            ? `${target} already exists. Choose another name: a moved project only goes into a new folder.`
            : `Could not make ${target}: ${errorText(err)}`,
        );
      });
    } catch (err) {
      await opened.handle.close();
      throw err;
    }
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
        checks: [],
        notes: [],
        claudeFiles: [],
        error: null,
      },
    };
    this.#jobs.set(id, job);
    for (const [old, j] of [...this.#jobs].slice(0, -20)) {
      if (j.status.state !== 'running') this.#jobs.delete(old);
    }
    job.done = this.#run(job, {
      opened,
      target,
      useOrigin: body.useOrigin,
      signal: stop.signal,
      startClone: this.#startClone,
      phase: (phase, percent = null) => {
        job.status = { ...job.status, phase: showHidden(phase).slice(0, 200), percent };
      },
    });
    return job.status;
  }

  async #run(job: Job, setup: Setup): Promise<void> {
    let temp: string | null = null;
    try {
      temp = await mkdtemp(path.join(tmpdir(), 'fd-moved-'));
      const made = await setUp(setup, temp);
      setup.signal.throwIfAborted();
      await this.#onDone(setup.target).catch((e: unknown) =>
        console.error('daemon: could not add a moved project to Recent:', e),
      );
      job.status = { ...job.status, ...made, state: 'done', phase: 'Done', percent: 100 };
    } catch (err) {
      // The folder goes before the failure is told, so the page never sees it left behind.
      await removeOwnFolder(setup.target);
      const cancelled = setup.signal.aborted;
      const own =
        err instanceof BadPackage || err instanceof RequestError || err instanceof GitError;
      if (!cancelled) console.warn(`daemon: opening a moved project failed: ${errorText(err)}`);
      job.status = {
        ...job.status,
        state: cancelled ? 'cancelled' : 'failed',
        phase: null,
        percent: null,
        error: cancelled ? null : (own ? errorText(err) : fileProblem(err)).slice(0, 2000),
      };
    } finally {
      await setup.opened.handle.close().catch(() => {});
      if (temp) {
        await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(
          (e: unknown) => console.error('daemon: could not remove a temporary folder:', e),
        );
      }
    }
  }

  status(id: string): MovedStatus | null {
    return this.#jobs.get(id)?.status ?? null;
  }

  /** Stop one that is running; resolves once its folder is gone. A finished one is left alone. */
  async cancel(id: string): Promise<MovedStatus | null> {
    const job = this.#jobs.get(id);
    if (!job) return null;
    if (job.status.state === 'running') job.stop.abort();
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
