// Watching a repo that holds folders nobody wants to hear of (docs/SPEC.md, Git panel; #727): a
// home folder kept in git holds AppData, where programs write all the time. A recursive watch of
// such a root hands over every one of those changes, and each costs CPU even when it is dropped
// right after. So here each folder beside the skipped ones gets a watch of its own, and the
// skipped ones get none.
import { type Dirent, type FSWatcher, watch as fsWatch, lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { isInside, samePath } from './path-list.js';

export type Watcher = Pick<FSWatcher, 'close' | 'on'>;
type Listener = (event: string, name: string | null) => void;

export interface AroundDeps {
  watch: (dir: string, recursive: boolean, listener: Listener) => Watcher;
  /** The folders right in `dir`, links left out. */
  folders: (dir: string) => string[];
  /** Whether this is a folder, and no link. */
  isFolder: (dir: string) => boolean;
}

const real: AroundDeps = {
  watch: (dir, recursive, listener) => fsWatch(dir, { recursive }, listener),
  folders: (dir) =>
    readdirSync(dir, { withFileTypes: true })
      .filter((d: Dirent) => d.isDirectory())
      .map((d) => d.name),
  isFolder: (dir) => lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true,
};

/**
 * Watch everything in `root` but the folders in `skip`, each of which is somewhere below it. Names
 * come relative to `root`, as from one recursive watch of it. Throws when `root` cannot be
 * watched, and says so through `failed` when it no longer can; a folder inside that cannot be
 * watched is left out.
 */
export function watchAround(
  root: string,
  skip: readonly string[],
  listener: (name: string | null) => void,
  failed: (err: unknown) => void,
  { watch, folders, isFolder }: AroundDeps = real,
): { close(): void } {
  /** The watch of each folder, by path from the root in lower case (Windows names). */
  const open = new Map<string, Watcher>();
  let closed = false;
  const keyOf = (rel: string) => (process.platform === 'win32' ? rel.toLowerCase() : rel);
  const drop = (rel: string) => {
    const key = keyOf(rel);
    for (const [at, watcher] of [...open]) {
      if (at !== key && !at.startsWith(`${key}${path.sep}`)) continue;
      open.delete(at);
      watcher.close();
    }
  };
  const start = (rel: string, recursive: boolean, on: Listener) => {
    // It can end when its folder is deleted, most of the time: made again, its parent says so.
    const ended = (err: unknown) => {
      if (closed || open.get(keyOf(rel)) !== watcher) return;
      if (rel === '') failed(err);
      else drop(rel);
    };
    const watcher = watch(path.join(root, rel), recursive, (event, name) => {
      if (closed) return;
      // Windows gives a deleted folder's own full path, again and again, until its watch is closed.
      if (name !== null && path.isAbsolute(name)) ended(new Error('the folder is gone'));
      else on(event, name);
    });
    open.set(keyOf(rel), watcher);
    watcher.on('error', ended);
  };
  /** Watch one folder below the root: whole, around what is skipped in it, or not at all. */
  const add = (rel: string) => {
    const dir = path.join(root, rel);
    if (closed || open.has(keyOf(rel)) || skip.some((s) => samePath(s, dir))) return;
    try {
      if (skip.some((s) => isInside(s, dir))) around(rel);
      else
        start(rel, true, (_event, name) => listener(name === null ? null : path.join(rel, name)));
    } catch {
      // Gone again, or not ours to read.
    }
  };
  /** Watch what is right in a folder, and each folder in it on its own. */
  const around = (rel: string) => {
    start(rel, false, (event, name) => {
      if (name === null) return listener(null);
      const child = path.join(rel, name);
      // Something came, went, or got another name. A folder can be deleted and made again before
      // this is heard, so a watch it already has may be the old one's.
      if (event === 'rename') {
        drop(child);
        if (isFolder(path.join(root, child))) add(child);
      }
      listener(child);
    });
    for (const name of folders(path.join(root, rel))) add(path.join(rel, name));
  };
  const close = () => {
    closed = true;
    for (const watcher of open.values()) watcher.close();
    open.clear();
  };
  try {
    around('');
  } catch (err) {
    close();
    throw err;
  }
  return { close };
}
