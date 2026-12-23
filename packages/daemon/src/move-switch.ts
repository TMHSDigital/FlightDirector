// The file step of bringing moved work back (docs/SPEC.md, Moving to another computer; #690).
// Git's own checkout deletes ignored files that are in its way, whole folders of them and through
// junctions, so it never writes here. Each old file is moved aside as it is, each new one is made
// ready aside and then linked in whole, only where nothing is, and only empty folders are removed.
//
// The app can end at any moment, so what is about to happen is on disk first (the journal), and
// the switch is finished at one point only: when the folder's index is the new one. Before that it
// is taken back whole, now or at the next start; after it, it is completed. Taking back needs
// proof that nobody else was at work since: git's lock still has our own mark in it, and the index
// and the branch are as we left them. Without it nothing is touched, and the old files stay aside.
import { createHash, randomUUID } from 'node:crypto';
import {
  copyFile,
  link,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { errorText, movePathKey } from '@fd/shared';
import { z } from 'zod';
import { RequestError } from './errors.js';
import { withRetry, writeFlushed } from './json-file.js';
import { type MoveGitOptions, moveGit } from './move-git.js';
import { byItsName, hashOf } from './move-open.js';
import { pathKey } from './path-list.js';

const RETRY = { maxRetries: 5, retryDelay: 100 };

/** One file as it is on the disk now: the same mark later is the same file, untouched. */
const Mark = z.object({ path: z.string(), ino: z.string(), size: z.string(), time: z.string() });
type Mark = z.infer<typeof Mark>;

/** What a switch is about to do, in the app's data while it runs (`switching-<id>.json`). */
export const SwitchJournal = z.object({
  id: z.uuid(),
  root: z.string(),
  gitDir: z.string(),
  index: z.string(),
  branch: z.string(),
  head: z.string(),
  to: z.string(),
  /** `start`: nothing is changed yet. `files`: the old files may move. `index`: the last step. */
  phase: z.enum(['start', 'files', 'index']),
  /** The index before, and in the last step the new one, by their SHA-256. */
  oldIndex: z.string(),
  newIndex: z.string(),
  /** Files that go or change; the place of each in the list is its name in `old`. */
  old: z.array(Mark),
  /** Files it makes, as they are ready in `new`. */
  made: z.array(Mark),
  /** Folders that were not there, the outer ones first. */
  folders: z.array(z.string()),
  /** Ignored files to add at the end; the place of each is its name in `ignored`. */
  add: z.array(z.string()),
  /** The user knows that its folder cannot be reached: said once, not at every start. */
  told: z.boolean().optional(),
});
export type SwitchJournal = z.infer<typeof SwitchJournal>;

/** Its folder in git's own folder, and what our lock holds. */
const asideOf = (j: SwitchJournal) => path.join(j.gitDir, `fd-switch-${j.id}`);
/** Where the mark is written, before it becomes the lock in one step. */
const markFileOf = (j: SwitchJournal) => `${asideOf(j)}.lock`;
const lockOf = (j: SwitchJournal) => `${j.index}.lock`;
const markOf = (j: SwitchJournal) => `FlightDirector ${j.id}\n`;
const keptOf = (j: SwitchJournal, i: number) => path.join(asideOf(j), 'old', String(i));

export const statOf = (p: string) =>
  lstat(p).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  });
/** The mark of a plain file, or null when there is none. */
export async function fileMark(full: string, rel: string): Promise<Mark | null> {
  const s = await lstat(full, { bigint: true }).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  });
  if (!s?.isFile()) return null;
  return { path: rel, ino: `${s.ino}`, size: `${s.size}`, time: `${s.mtimeNs}` };
}
const same = (a: Mark | undefined, b: Mark | null) =>
  a !== undefined && b !== null && a.ino === b.ino && a.size === b.size && a.time === b.time;

/** A file's content, or null when there is none. Any other trouble says nothing, so it throws. */
const contentOf = (file: string) =>
  withRetry(() => readFile(file)).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  });
const indexHash = async (file: string) =>
  createHash('sha256')
    .update((await contentOf(file)) ?? '')
    .digest('hex');
const ours = async (j: SwitchJournal) => (await contentOf(lockOf(j)))?.toString() === markOf(j);

const above = (rel: string) => {
  const parts = rel.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
};

/** Put a file where nothing is, whole: it fails when anything is there. */
async function place(from: string, to: string): Promise<void> {
  await withRetry(() => link(from, to));
  await withRetry(() => unlink(from));
}

/** Put an old file back. One that cannot be linked is moved, if nothing is there. */
async function putBack(from: string, to: string): Promise<void> {
  try {
    await place(from, to);
  } catch (err) {
    if (!(await statOf(from)) || (await statOf(to))) throw err;
    await withRetry(() => rename(from, to));
  }
}

/** Make the folders a file is in, each a plain one under its own name: never through a link. */
async function makeFolders(root: string, rel: string): Promise<void> {
  for (const dir of above(rel)) {
    const full = path.join(root, dir);
    await mkdir(full).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'EEXIST') throw err;
    });
    if (
      !(await statOf(full))?.isDirectory() ||
      !(await byItsName(path.dirname(full), path.basename(full)))
    ) {
      throw new Error(`${rel} would not be written where it says.`);
    }
  }
}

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

const JOURNAL = /^switching-[0-9a-f-]{36}\.json$/;

/** Called at each step with its name, so a test can stop there as if the app had ended. */
export type SwitchStep = (name: string) => Promise<void>;

/** One switch, from the lock to its end. */
export class FolderSwitch {
  readonly journal: SwitchJournal;
  readonly #file: string | null;
  readonly #step: SwitchStep;
  #ended = false;

  private constructor(journal: SwitchJournal, file: string | null, step: SwitchStep) {
    this.journal = journal;
    this.#file = file;
    this.#step = step;
  }

  /** Take git's lock on the folder, with our mark in it: no other git command changes it. */
  static async begin(
    at: { root: string; gitDir: string; index: string },
    dataDir: string | null,
    step: SwitchStep = async () => {},
  ): Promise<FolderSwitch> {
    const id = randomUUID();
    const journal: SwitchJournal = {
      ...{ id, ...at, branch: '', head: '', to: '', phase: 'start', oldIndex: '', newIndex: '' },
      ...{ old: [], made: [], folders: [], add: [] },
    };
    const file = dataDir && path.join(dataDir, `switching-${id}.json`);
    const s = new FolderSwitch(journal, file, step);
    await s.#write();
    await step('journal');
    try {
      await writeFlushed(markFileOf(journal), markOf(journal));
      await step('mark');
      // In one step, so the lock is never there without our mark. A drive that cannot do this
      // cannot take the files either, and nothing has changed yet.
      await link(markFileOf(journal), lockOf(journal));
      await rm(markFileOf(journal), { force: true });
    } catch (err) {
      await rm(markFileOf(journal), { force: true }).catch(() => {});
      await s.#forget();
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new RequestError('Another git command is at work in this folder.');
      }
      throw new RequestError(
        `Files cannot be put in place safely on this drive, so nothing was changed. ${errorText(err)}`,
      );
    }
    await step('lock');
    return s;
  }

  get lock(): string {
    return lockOf(this.journal);
  }
  get aside(): string {
    return asideOf(this.journal);
  }

  async #write(): Promise<void> {
    if (!this.#file) return;
    await writeFlushed(`${this.#file}.tmp`, JSON.stringify(this.journal));
    await withRetry(() => rename(`${this.#file}.tmp`, this.#file as string));
  }
  async #forget(): Promise<void> {
    if (this.#file) await withRetry(() => rm(this.#file as string, { force: true }));
  }

  /** Get everything ready aside. Nothing of the project changes yet. */
  async prepare(
    s: {
      branch: string;
      head: string;
      to: string;
      tree: string;
      old: Mark[];
      made: string[];
      copy: string;
      add: { path: string; sha256: string }[];
    },
    o: MoveGitOptions,
  ): Promise<void> {
    const j = this.journal;
    for (const dir of ['', 'old', 'new', 'ignored', 'undone']) {
      await mkdir(path.join(this.aside, dir));
    }
    await this.#step('aside');
    if ((await lstat(this.aside)).dev !== (await lstat(j.root)).dev) {
      throw new RequestError(
        "This folder is on another drive than its repository's own folder, so it cannot be switched safely.",
      );
    }
    // The new files as git writes them for this project, its line endings among it.
    const mine: MoveGitOptions = {
      ...o,
      env: {
        ...o.env,
        GIT_INDEX_FILE: path.join(this.aside, 'new-index'),
        GIT_ATTR_SOURCE: s.tree,
      },
    };
    await moveGit(j.root, ['read-tree', s.tree], mine);
    if (s.made.length > 0) {
      const prefix = `${path.join(this.aside, 'new').replaceAll('\\', '/')}/`;
      await moveGit(j.root, ['checkout-index', '-z', '--stdin', `--prefix=${prefix}`], {
        ...mine,
        stdin: s.made.map((p) => `${p}\0`).join(''),
      });
    }
    for (const rel of s.made) {
      const mark = await fileMark(path.join(this.aside, 'new', rel), rel);
      if (!mark) throw new Error(`${rel} could not be made.`);
      j.made.push(mark);
    }
    for (const [i, f] of s.add.entries()) {
      const to = path.join(this.aside, 'ignored', String(i));
      await copyFile(path.join(s.copy, f.path), to);
      if ((await hashOf(to, new AbortController().signal)) !== f.sha256) {
        throw new Error(`${f.path} changed meanwhile.`);
      }
      j.add.push(f.path);
    }
    const old = s.old.map((f) => f.path);
    Object.assign(j, {
      ...{ branch: s.branch, head: s.head, to: s.to, old: s.old, phase: 'files' },
      folders: await missingFolders(j.root, s.made, old),
      oldIndex: await indexHash(j.index),
    });
    await this.#write();
    await this.#step('files');
  }

  /** Move the old files aside and put the new ones in. Throws at the first that is not as expected. */
  async files(): Promise<void> {
    const j = this.journal;
    for (const [i, was] of j.old.entries()) {
      const full = path.join(j.root, was.path);
      await makeFolders(j.root, was.path);
      await withRetry(() => rename(full, keptOf(j, i)));
      await this.#step(`aside ${was.path}`);
      // Looked at once it is out of reach: an edit made until now is seen here.
      if (!same(was, await fileMark(keptOf(j, i), was.path))) {
        throw new Error(`${was.path} changed meanwhile.`);
      }
    }
    // Folders the old files leave empty go, as git does it: rmdir removes nothing else.
    const emptied = [...new Set(j.old.flatMap((f) => above(f.path)))];
    for (const dir of emptied.sort((a, b) => b.length - a.length)) {
      await rmdir(path.join(j.root, dir)).catch(() => {});
    }
    for (const f of j.made) {
      await makeFolders(j.root, f.path);
      await place(path.join(this.aside, 'new', f.path), path.join(j.root, f.path));
      await this.#step(`put ${f.path}`);
    }
  }

  /** Make this the folder's index: from here on the switch is finished, whatever comes. */
  async finish(index: string): Promise<void> {
    const next = path.join(this.aside, 'index');
    await copyFile(index, next);
    this.journal.phase = 'index';
    this.journal.newIndex = await indexHash(next);
    await this.#write();
    await this.#step('last');
    await withRetry(() => rename(next, this.journal.index));
    await this.#step('finished');
  }

  /** After `finish`: the ignored files, and tidying up. */
  async complete(blocked: Blocked) {
    const failed = await addIgnored(this.journal, blocked, this.#step);
    return { failed, ...(await this.#end()) };
  }

  /** Before `finish`: put everything back. Resolves to what could not be. */
  async undo(o: MoveGitOptions): Promise<string[]> {
    if (this.#ended) return [];
    if (this.journal.phase === 'index') {
      // Not finished after all: a next start must go on taking it back.
      this.journal.phase = 'files';
      await this.#write();
    }
    const left = this.journal.phase === 'start' ? [] : await takeBack(this.journal, o);
    await this.#end(left);
    return left;
  }

  /** Tidy up. What cannot be removed now is no failure: the journal stays for the next start. */
  async #end(left: string[] = []): Promise<{ changed: string[]; untidy: string | null }> {
    this.#ended = true;
    try {
      const changed = await tidy(this.journal, left, this.#step);
      await this.#forget();
      return { changed, untidy: null };
    } catch (err) {
      console.error('daemon: a switch could not be tidied up:', err);
      return { changed: [], untidy: errorText(err) };
    }
  }
}

/** Why a file cannot be written at a path, or null (`inTheWay` of move-back.ts). */
type Blocked = (root: string, rel: string) => Promise<string | null>;

/** Put the ignored files in where nothing is. Resolves to the ones that were not added. */
async function addIgnored(j: SwitchJournal, blocked: Blocked, step?: SwitchStep) {
  const failed: string[] = [];
  for (const [i, rel] of j.add.entries()) {
    const from = path.join(asideOf(j), 'ignored', String(i));
    try {
      const mark = await fileMark(from, rel);
      // Already in, by a run that ended before it could tidy up.
      if (!mark || same(mark, await fileMark(path.join(j.root, rel), rel))) continue;
      if (await blocked(j.root, rel)) throw new Error('something is in the way');
      await makeFolders(j.root, rel);
      await place(from, path.join(j.root, rel));
      await step?.(`add ${rel}`);
    } catch (err) {
      console.warn(`daemon: an ignored file was not added: ${errorText(err)}`);
      failed.push(rel);
    }
  }
  return failed;
}

/**
 * Take back what of it was done; safe to run again. Resolves to what could not be put back, since
 * someone else changed it or holds it: the old files of those stay aside.
 */
async function takeBack(j: SwitchJournal, o: MoveGitOptions): Promise<string[]> {
  const left: string[] = [];
  const ref = `refs/heads/${j.branch}`;
  if (j.to !== j.head) {
    // Moved near the end, so it goes back first; only from where the switch left it.
    await moveGit(j.root, ['update-ref', ref, j.head, j.to], o).catch(() => {});
    const at = await moveGit(j.root, ['rev-parse', ref], o).catch(() => '');
    if (at.trim() !== j.head) left.push(`the branch ${j.branch}`);
  }
  for (const [i, f] of [...j.made.entries()].reverse()) {
    const full = path.join(j.root, f.path);
    const undone = path.join(asideOf(j), 'undone', String(i));
    try {
      const here = await fileMark(full, f.path);
      if (here?.ino !== f.ino) {
        // Gone, not put in yet, or taken back before; or another file took its place.
        const placed = !(await statOf(path.join(asideOf(j), 'new', f.path)));
        if (here && placed && !(await statOf(undone))) throw new Error('it was replaced since');
        continue;
      }
      if (!same(f, here)) throw new Error('it was changed since');
      await withRetry(() => rename(full, undone));
      if (!same(f, await fileMark(undone, f.path))) {
        await putBack(undone, full);
        throw new Error('it was changed since');
      }
    } catch (err) {
      console.warn(`daemon: a new file was not taken back: ${errorText(err)}`);
      left.push(f.path);
    }
  }
  for (const dir of [...j.folders].reverse()) {
    await rmdir(path.join(j.root, dir)).catch(() => {});
  }
  for (const [i, f] of j.old.entries()) {
    const kept = keptOf(j, i);
    const full = path.join(j.root, f.path);
    try {
      const mark = await fileMark(kept, f.path);
      if (!mark) continue;
      if (same(mark, await fileMark(full, f.path))) await withRetry(() => unlink(kept));
      else {
        await makeFolders(j.root, f.path);
        await putBack(kept, full);
      }
    } catch (err) {
      console.error(`daemon: a file could not be put back: ${errorText(err)}`);
      if (!left.includes(f.path)) left.push(f.path);
    }
  }
  return left;
}

/** Say in the folder aside which file each one is: by number they say nothing. */
async function nameFiles(j: SwitchJournal): Promise<void> {
  const list = [
    ...j.old.map((f, i) => `old/${i}: ${f.path}`),
    ...j.add.map((p, i) => `ignored/${i}: ${p}`),
  ];
  await writeFile(path.join(asideOf(j), 'files.txt'), `${list.join('\n')}\n`).catch(() => {});
}

/** Old files that someone still wrote to after they were moved aside. */
async function changedOld(j: SwitchJournal): Promise<string[]> {
  const changed: string[] = [];
  for (const [i, was] of j.old.entries()) {
    const now = await fileMark(keptOf(j, i), was.path);
    if (now && !same(was, now)) changed.push(was.path);
  }
  return changed;
}

/** Give git's lock back, if it is still ours. */
async function unlock(j: SwitchJournal): Promise<void> {
  await withRetry(() => rm(markFileOf(j), { force: true }));
  if (await ours(j)) await withRetry(() => rm(lockOf(j), { force: true }));
}

/**
 * Remove what the switch kept aside, then give the lock back. An old file someone still wrote to
 * after it was moved is kept, with all of the folder: resolves to those.
 */
async function tidy(j: SwitchJournal, left: string[], step?: SwitchStep): Promise<string[]> {
  const changed = await changedOld(j);
  if (left.length > 0 || changed.length > 0) await nameFiles(j);
  else {
    await rm(asideOf(j), { recursive: true, force: true, ...RETRY }).catch((err: unknown) =>
      console.error('daemon: could not remove a temporary folder:', err),
    );
  }
  await step?.('tidied');
  await unlock(j);
  await step?.('unlocked');
  return changed;
}

export interface Recovery {
  options: (root: string) => Promise<MoveGitOptions>;
  blocked: Blocked;
  /** Only the switches of this project. */
  only?: string | undefined;
  /** What the user should know; kept by the caller before the journal goes. */
  tell: (text: string) => Promise<void>;
  /** This folder holds the moved work now. */
  finished: (root: string) => Promise<void>;
}

/** Take back each switch that was cut off, or complete it when it had finished. */
export async function recoverSwitches(dataDir: string, r: Recovery): Promise<void> {
  const names = await readdir(dataDir).catch(() => []);
  for (const name of names) {
    const file = path.join(dataDir, name);
    // Cut off while it was written: the one before it, if any, still counts.
    if (!r.only && name.endsWith('.tmp') && JOURNAL.test(name.slice(0, -4))) {
      await rm(file, { force: true }).catch(() => {});
    }
    if (!JOURNAL.test(name)) continue;
    let journal: SwitchJournal | null = null;
    try {
      const text = await withRetry(() => readFile(file, 'utf8'));
      journal = parseJournal(text);
      if (!journal) {
        // Another version's, or damaged. Kept under another name, and not in the way of others.
        if (r.only) continue;
        await r.tell(
          `Switching a folder to moved work was cut off, and FlightDirector cannot read its notes on it. They are kept as ${file}.unreadable.`,
        );
        await withRetry(() => rename(file, `${file}.unreadable`));
        continue;
      }
      if (r.only && pathKey(journal.root) !== pathKey(r.only)) continue;
      const keep = await recoverOne(journal, r);
      if (keep) {
        await writeFlushed(`${file}.tmp`, JSON.stringify(keep));
        await withRetry(() => rename(`${file}.tmp`, file));
      } else await withRetry(() => rm(file, { force: true }));
    } catch (err) {
      console.error('daemon: a switch that was cut off could not be taken back:', err);
      await r.tell(
        `Switching ${journal?.root ?? 'a folder'} to moved work was cut off, and could not be looked after now: ${errorText(err)} FlightDirector tries again at its next start.`,
      );
    }
  }
}

function parseJournal(text: string): SwitchJournal | null {
  try {
    return SwitchJournal.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}

/** Resolves to the journal to keep for the next start, or null when it is dealt with. */
async function recoverOne(j: SwitchJournal, r: Recovery): Promise<SwitchJournal | null> {
  const begin = `Switching ${j.root} to moved work was cut off`;
  const list = 'where files.txt says which is which';
  if (!(await statOf(j.gitDir)) || !(await statOf(j.root))) {
    if (!j.told || r.only) {
      await r.tell(
        `${begin}, and the folder cannot be reached now. FlightDirector takes care of it at the next start that finds it.`,
      );
    }
    return { ...j, told: true };
  }
  if (j.phase === 'start') {
    await tidy(j, []);
    return null;
  }
  const index = await indexHash(j.index);
  const there = (await statOf(asideOf(j)))?.isDirectory() === true;
  if (j.phase === 'index' && index === j.newIndex) {
    const failed = there ? await addIgnored(j, r.blocked) : [];
    await r.finished(j.root);
    const kept = [...(await changedOld(j)), ...failed];
    if (there) {
      await r.tell(
        kept.length > 0
          ? `${begin} at its end. The folder is switched, but these files are only in ${asideOf(j)}, ${list}: ${named(kept)}.`
          : `${begin} at its end. The folder is switched, and it is complete now.`,
      );
    }
    await tidy(j, failed);
    return null;
  }
  const o = await r.options(j.root);
  // It lists nothing for a branch that is gone, and fails only when git cannot answer.
  const ref = `refs/heads/${j.branch}`;
  const found = (
    await moveGit(j.root, ['for-each-ref', '--format=%(objectname) %(refname)', ref], o)
  )
    .split('\n')
    .find((l) => l.trim().endsWith(` ${ref}`))
    ?.split(' ')[0];
  const untouched = (await ours(j)) && index === j.oldIndex && (found === j.head || found === j.to);
  if (!untouched) {
    // Someone went on in the folder: it is theirs now, whatever state it is in.
    if (there) {
      await nameFiles(j);
      const add = j.add.length > 0 ? ', and the ignored files it was to add,' : '';
      await r.tell(
        `${begin}, and someone worked in the folder since, so FlightDirector changed no file. The files as they were before${add} are in ${asideOf(j)}, ${list}.`,
      );
    }
    await unlock(j);
    return null;
  }
  const left = await takeBack(j, o);
  const kept = [...new Set([...left, ...(await changedOld(j))])];
  await r.tell(
    kept.length === 0
      ? `${begin}, so the folder was put back as it was.`
      : `${begin}. These could not be put back: ${named(kept)}. The old files are in ${asideOf(j)}, ${list}.`,
  );
  await tidy(j, left);
  return null;
}

const named = (files: readonly string[]) =>
  files.length > 5
    ? `${files.slice(0, 5).join(', ')}, and ${files.length - 5} more`
    : files.join(', ');
