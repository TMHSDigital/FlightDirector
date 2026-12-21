// Files a repo's new worktrees get (docs/SPEC.md, Settings, Repos; #639): the gitignored files the
// user listed for the repo (`.env`, a local config), copied from its checkout into a worktree the
// daemon has just made. A write into the user's folders, so its limits are fixed here: only listed
// paths, only ones git ignores in both places, never through a link, never in .git, never over a
// file that is there, and at most MAX_COPIED_FILES files and MAX_COPIED_BYTES in all.
import { lstat, mkdir, open, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { NotCopied } from '@fd/shared';
import { fileProblem } from './files.js';
import { checkRelative, GitError, type RunGit, runGit } from './git.js';
import { isGitPath } from './path-list.js';

/** The most files copied into one new worktree. */
export const MAX_COPIED_FILES = 500;
/** The most bytes copied into one new worktree. */
export const MAX_COPIED_BYTES = 50 * 1024 * 1024;

/** A listed path that is left out, with why in a few words for the flight's row. */
class Skipped extends Error {}

const LINK = 'it is, or goes through, a link';
const TOO_MUCH = `more than ${MAX_COPIED_FILES} files or ${MAX_COPIED_BYTES / 1024 / 1024} MB in all`;

interface Copying {
  /** The checkout copied from and the new worktree, both with every link resolved. */
  from: string;
  to: string;
  run: RunGit;
  files: number;
  bytes: number;
}

/** Whether git ignores `rel` in `root`. A folder's `rel` ends in `/`, or `dist/` would not match. */
async function ignored(run: RunGit, root: string, rel: string): Promise<boolean> {
  try {
    await run(root, ['check-ignore', '-q', '--', rel]);
    return true;
  } catch (err) {
    // Exit 1 is git's "not ignored"; anything else is a failure, and also no reason to copy.
    if (err instanceof GitError && err.run?.code === 1) return false;
    throw err;
  }
}

/** The files under the folder `rel`, repo-relative; refused when one is a link or in a .git. */
async function filesUnder(c: Copying, rel: string): Promise<string[]> {
  const out: string[] = [];
  const folders = [rel];
  for (let dir = folders.pop(); dir !== undefined; dir = folders.pop()) {
    for (const entry of await readdir(path.join(c.from, dir), { withFileTypes: true })) {
      const child = path.join(dir, entry.name);
      if (isGitPath(entry.name)) throw new Skipped('it holds a .git');
      if (entry.isDirectory()) folders.push(child);
      else if (entry.isFile()) out.push(child);
      else throw new Skipped('it holds a link');
      if (c.files + out.length + folders.length > MAX_COPIED_FILES) throw new Skipped(TOO_MUCH);
    }
  }
  return out;
}

/** Make the folder of `rel` in the new worktree, a part at a time, never through a link there. */
async function makeFolderOf(c: Copying, rel: string): Promise<void> {
  let at = c.to;
  for (const part of path.dirname(rel).split(path.sep)) {
    if (part === '.') continue;
    at = path.join(at, part);
    const there = await lstat(at).catch(() => null);
    if (!there) await mkdir(at);
    else if (!there.isDirectory()) throw new Skipped('a link or file is in its place');
  }
}

/** Copy one file, never more of it than is left of the limit, even when it is growing. */
async function copyFile(c: Copying, rel: string): Promise<void> {
  const source = path.join(c.from, rel);
  const file = await open(source, 'r');
  let bytes: Buffer;
  try {
    const left = MAX_COPIED_BYTES - c.bytes;
    const { size } = await file.stat();
    if (size > left) throw new Skipped(TOO_MUCH);
    const buffer = Buffer.alloc(size);
    let read = 0;
    while (read < size) {
      const { bytesRead } = await file.read(buffer, read, size - read, read);
      if (bytesRead === 0) break;
      read += bytesRead;
    }
    bytes = buffer.subarray(0, read);
  } finally {
    await file.close();
  }
  // Checked again now it is open and read: a link put in its place meanwhile is not copied.
  if ((await realpath(source)) !== source) throw new Skipped(LINK);
  await makeFolderOf(c, rel);
  const target = await open(path.join(c.to, rel), 'wx');
  try {
    await target.writeFile(bytes);
  } finally {
    await target.close();
  }
  c.files += 1;
  c.bytes += bytes.length;
}

async function copyListed(c: Copying, listed: string): Promise<void> {
  // The schema refuses these when they are saved; checked again where the write is.
  try {
    checkRelative(listed);
  } catch {
    throw new Skipped('it is not inside the repo');
  }
  if (isGitPath(listed)) throw new Skipped('it is in .git');
  const real = await realpath(path.join(c.from, listed)).catch(() => null);
  if (real === null) throw new Skipped('it is not there');
  // As it is spelled on disk: git tells `.ENV` and `.env` apart, Windows does not.
  const rel = path.relative(c.from, real);
  const same = process.platform === 'win32' ? rel.toLowerCase() : rel;
  const asked = path.normalize(listed);
  if (same !== (process.platform === 'win32' ? asked.toLowerCase() : asked)) {
    throw new Skipped(LINK);
  }
  const folder = (await lstat(real)).isDirectory();
  const gitPath = `${rel.split(path.sep).join('/')}${folder ? '/' : ''}`;
  const tracked = await c.run(c.from, ['--literal-pathspecs', 'ls-files', '--', gitPath]);
  if (tracked.trim() !== '') {
    throw new Skipped(folder ? 'git tracks files in it' : 'git tracks it');
  }
  if (!(await ignored(c.run, c.from, gitPath))) throw new Skipped('git does not ignore it');
  // Its own branch may not ignore it: there it would show as a new file, and could be committed.
  if (!(await ignored(c.run, c.to, gitPath))) {
    throw new Skipped("git does not ignore it on the worktree's branch");
  }
  if (await lstat(path.join(c.to, rel)).catch(() => null)) {
    throw new Skipped('it is already in the worktree');
  }
  const files = folder ? await filesUnder(c, rel) : [rel];
  if (c.files + files.length > MAX_COPIED_FILES) throw new Skipped(TOO_MUCH);
  let size = c.bytes;
  for (const file of files) size += (await lstat(path.join(c.from, file))).size;
  if (size > MAX_COPIED_BYTES) throw new Skipped(TOO_MUCH);
  for (const file of files) await copyFile(c, file);
}

/**
 * Copy each of `listed` from the checkout `repo` into `worktree`, which the daemon has just made.
 * Resolves to the ones left out, each with why; never throws, since a file that cannot be copied
 * must not stop a flight.
 */
export async function copyIntoWorktree(
  repo: string,
  worktree: string,
  listed: readonly string[],
  run: RunGit = runGit,
): Promise<NotCopied[]> {
  const out: NotCopied[] = [];
  if (listed.length === 0) return out;
  let c: Copying;
  try {
    c = { from: await realpath(repo), to: await realpath(worktree), run, files: 0, bytes: 0 };
  } catch (err) {
    return listed.map((p) => ({ path: p, why: fileProblem(err) }));
  }
  for (const p of listed) {
    try {
      await copyListed(c, p);
    } catch (err) {
      out.push({ path: p, why: err instanceof Skipped ? err.message : fileProblem(err) });
    }
  }
  return out;
}
