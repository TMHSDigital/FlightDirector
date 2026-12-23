// The file step of bringing moved work back (docs/SPEC.md, Moving to another computer; #690).
// Git's own checkout deletes ignored files that are in its way, whole folders of them and through
// junctions, so it never writes here. Each old file is moved aside as it is, each new one is only
// ever made where nothing is, and only empty folders are removed. What is about to happen is
// written down first, so a step that fails, or a daemon that ends halfway, is taken back whole.
import { constants, type Stats } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { errorText, movePathKey } from '@fd/shared';
import { z } from 'zod';
import { writeFlushed } from './json-file.js';
import { items0, type MoveGitOptions, moveGit } from './move-git.js';
import { byItsName } from './move-open.js';

const RETRY = { maxRetries: 5, retryDelay: 100 };

/** What a switch is about to do, in the app's data while it runs. */
export const SwitchJournal = z.object({
  root: z.string(),
  /** A folder in the project's git folder: `old/<n>` and `new/<path>`. */
  aside: z.string(),
  lock: z.string(),
  branch: z.string(),
  head: z.string(),
  to: z.string(),
  stagedTree: z.string(),
  /** Files that go or change; the place of each in the list is its name in `old`. */
  old: z.array(z.string()),
  /** Files it makes. */
  made: z.array(z.string()),
  /** Folders that were not there, the outer ones first. */
  folders: z.array(z.string()),
});
export type SwitchJournal = z.infer<typeof SwitchJournal>;

export const statOf = (p: string): Promise<Stats | null> =>
  lstat(p).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  });
/** The same file, untouched. */
const sameFile = (a: Stats, b: Stats | null) =>
  b?.isFile() === true && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;

const above = (rel: string) => {
  const parts = rel.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
};

/** Folders that new files need and that are not there once the old files are gone. */
async function missingFolders(root: string, made: readonly string[], old: readonly string[]) {
  const goes = new Set(old.map(movePathKey));
  const missing: string[] = [];
  for (const dir of new Set(made.flatMap(above))) {
    const info = await statOf(path.join(root, dir));
    if (!info || (!info.isDirectory() && goes.has(movePathKey(dir)))) missing.push(dir);
  }
  return missing.sort((a, b) => a.split('/').length - b.split('/').length);
}

/** The folder a file is in, each part a plain folder under its own name: never through a link. */
async function plainFolder(root: string, rel: string): Promise<void> {
  let dir = root;
  for (const part of rel.split('/').slice(0, -1)) {
    const parent = dir;
    dir = path.join(dir, part);
    const info = await statOf(dir);
    if (!info?.isDirectory() || !(await byItsName(parent, part))) {
      throw new Error(`${rel} would not be written where it says.`);
    }
  }
}

export interface SwitchFiles {
  root: string;
  gitDir: string;
  lock: string;
  branch: string;
  head: string;
  to: string;
  tree: string;
  stagedTree: string;
  old: { path: string; was: Stats }[];
  made: string[];
  /** journal file in the app's data, or null to keep none (tests). */
  journal: string | null;
}

/** Everything ready, and nothing of the project changed yet. */
export async function prepareSwitch(s: SwitchFiles, o: MoveGitOptions): Promise<SwitchJournal> {
  const aside = await mkdtemp(path.join(s.gitDir, 'fd-switch-'));
  try {
    await mkdir(path.join(aside, 'old'));
    // The new files as git writes them for this project, its line endings among it, made aside.
    const mine: MoveGitOptions = {
      ...o,
      env: { ...o.env, GIT_INDEX_FILE: path.join(aside, 'new-index'), GIT_ATTR_SOURCE: s.tree },
    };
    await moveGit(s.root, ['read-tree', s.tree], mine);
    if (s.made.length > 0) {
      const prefix = `${path.join(aside, 'new').replaceAll('\\', '/')}/`;
      await moveGit(s.root, ['checkout-index', '-z', '--stdin', `--prefix=${prefix}`], {
        ...mine,
        stdin: s.made.map((p) => `${p}\0`).join(''),
      });
    }
    const journal: SwitchJournal = {
      root: s.root,
      aside,
      lock: s.lock,
      branch: s.branch,
      head: s.head,
      to: s.to,
      stagedTree: s.stagedTree,
      old: s.old.map((f) => f.path),
      made: s.made,
      folders: await missingFolders(
        s.root,
        s.made,
        s.old.map((f) => f.path),
      ),
    };
    if (s.journal) await writeFlushed(s.journal, JSON.stringify(journal));
    return journal;
  } catch (err) {
    await rm(aside, { recursive: true, force: true, ...RETRY }).catch(() => {});
    throw err;
  }
}

/** Move the old files aside and make the new ones. Throws at the first that is not as expected. */
export async function switchFiles(j: SwitchJournal, was: readonly Stats[]): Promise<void> {
  for (const [i, rel] of j.old.entries()) {
    await plainFolder(j.root, rel);
    const kept = path.join(j.aside, 'old', String(i));
    await rename(path.join(j.root, rel), kept);
    // Looked at once it is out of reach: an edit made until now is seen here.
    if (!sameFile(was[i] as Stats, await statOf(kept))) {
      throw new Error(`${rel} changed meanwhile.`);
    }
  }
  // Folders the old files leave empty go, as git does it: rmdir removes nothing else.
  const emptied = [...new Set(j.old.flatMap(above))].sort((a, b) => b.length - a.length);
  for (const dir of emptied) await rmdir(path.join(j.root, dir)).catch(() => {});
  const made = new Set<string>();
  for (const rel of j.made) {
    for (const dir of above(rel)) {
      if (made.has(dir)) continue;
      made.add(dir);
      await mkdir(path.join(j.root, dir)).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'EEXIST') throw err;
      });
    }
    await plainFolder(j.root, rel);
    await copyFile(path.join(j.aside, 'new', rel), path.join(j.root, rel), constants.COPYFILE_EXCL);
  }
}

/**
 * Take back what of it was done; safe to run again. Resolves to the files that could not be put
 * back, since something else is there now: they stay in `aside`.
 */
export async function takeBack(j: SwitchJournal, o: MoveGitOptions): Promise<string[]> {
  const stuck: string[] = [];
  // Moved last, so it goes back first; only from where the switch left it.
  await moveGit(j.root, ['update-ref', `refs/heads/${j.branch}`, j.head, j.to], o).catch(() => {});
  for (const rel of [...j.made].reverse()) {
    const full = path.join(j.root, rel);
    try {
      const info = await statOf(full);
      if (!info?.isFile()) continue;
      const mine = await readFile(path.join(j.aside, 'new', rel));
      const here = await readFile(full);
      // One that a stop cut off while it was written, or that nobody touched since.
      if (here.length <= mine.length && here.equals(mine.subarray(0, here.length))) {
        // An old file that was not moved yet is not one this made.
        const at = j.old.findIndex((p) => movePathKey(p) === movePathKey(rel));
        if (at === -1 || (await statOf(path.join(j.aside, 'old', String(at))))) {
          await rm(full, RETRY);
        }
      }
    } catch (err) {
      console.warn(`daemon: a new file was not taken back: ${errorText(err)}`);
    }
  }
  for (const dir of [...j.folders].reverse()) {
    await rmdir(path.join(j.root, dir)).catch(() => {});
  }
  for (const [i, rel] of j.old.entries()) {
    const kept = path.join(j.aside, 'old', String(i));
    try {
      if (!(await statOf(kept))) continue;
      for (const dir of above(rel)) {
        await mkdir(path.join(j.root, dir)).catch((err: NodeJS.ErrnoException) => {
          if (err.code !== 'EEXIST') throw err;
        });
      }
      await plainFolder(j.root, rel);
      const full = path.join(j.root, rel);
      if (await statOf(full)) throw new Error('something else is there');
      await rename(kept, full);
    } catch (err) {
      console.error(`daemon: a file could not be put back: ${errorText(err)}`);
      stuck.push(rel);
    }
  }
  return stuck;
}

/** The switch is over: nothing of it is needed, unless files are still aside. */
export async function endSwitch(j: SwitchJournal, file: string | null, stuck: string[] = []) {
  if (stuck.length === 0) {
    await rm(j.aside, { recursive: true, force: true, ...RETRY }).catch((err: unknown) =>
      console.error('daemon: could not remove a temporary folder:', err),
    );
  } else {
    // By number they say nothing: which file each one is.
    const list = j.old.map((p, i) => `old/${i}: ${p}`).join('\n');
    await writeFile(path.join(j.aside, 'files.txt'), list).catch(() => {});
  }
  if (file) await rm(file, { force: true, ...RETRY });
}

/**
 * At the start: a switch that was cut off, by a crash or a power cut, is taken back, or only
 * cleaned up when it had finished. Resolves to what to tell the user, or null.
 */
export async function recoverSwitch(
  file: string,
  options: (root: string) => Promise<MoveGitOptions>,
): Promise<string | null> {
  const text = await readFile(file, 'utf8').catch(() => null);
  if (text === null) return null;
  let j: SwitchJournal;
  try {
    j = SwitchJournal.parse(JSON.parse(text));
  } catch {
    // Written whole before anything else is done, so nothing was done yet.
    await rm(file, { force: true, ...RETRY });
    return null;
  }
  // Only a folder of its own making is ever written to or removed.
  const inGit = path.basename(j.aside).startsWith('fd-switch-');
  if (!inGit || !(await statOf(j.aside))?.isDirectory()) {
    await rm(file, { force: true, ...RETRY });
    return null;
  }
  const o = await options(j.root);
  const at = await moveGit(j.root, ['rev-parse', `refs/heads/${j.branch}`], o).catch(() => '');
  const staged = await moveGit(
    j.root,
    ['diff-index', '--cached', '--name-only', '-z', j.stagedTree],
    o,
  ).then(items0, () => null);
  if (at.trim() === j.to && staged?.length === 0) {
    await endSwitch(j, file);
    return null;
  }
  const stuck = await takeBack(j, o);
  await rm(j.lock, { force: true, ...RETRY });
  await endSwitch(j, file, stuck);
  return stuck.length === 0
    ? `Switching ${j.root} to moved work was cut off, so the folder was put back as it was.`
    : `Switching ${j.root} to moved work was cut off. ${stuck.length} files could not be put back: they are in ${j.aside}, and files.txt there says which is which.`;
}
