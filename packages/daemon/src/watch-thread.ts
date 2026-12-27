// File watching in a thread of its own (#568). On Windows, for every file that changes, libuv asks
// for its long name (GetLongPathNameW) on the loop that watches, before any of our code runs. On a
// busy hard disk that call waits for the disk, and held the whole daemon for seconds with no CPU
// used: no hook was answered meanwhile. Here only this thread waits.
import { type FSWatcher, watch as fsWatch } from 'node:fs';
import { Worker } from 'node:worker_threads';
import type { WatcherLike, WatchFn } from './git-watch.js';
import { watchAround } from './watch-around.js';

/** What the daemon asks of the thread. */
export type WatchRequest = { open: number; dir: string; skip?: string[] } | { close: number };
/** What the thread tells: names that changed in a watched folder (null: unknown), or its end. */
export type WatchReport = { id: number; names: (string | null)[] } | { id: number; error: string };

/** How long names are gathered before they are sent, each one once: a build changes thousands. */
export const GATHER_MS = 50;

interface Port<In, Out> {
  on(event: 'message', listener: (message: In) => void): unknown;
  postMessage(message: Out): void;
}

/** One recursive watch, or, when folders in it are to be left out, one around them (#727). */
function watchFolder(
  dir: string,
  listener: (name: string | null) => void,
  skip: readonly string[],
  failed: (err: unknown) => void,
): Pick<FSWatcher, 'close'> {
  if (skip.length > 0) return watchAround(dir, skip, listener, failed);
  const watcher = fsWatch(dir, { recursive: true }, (_event, name) => listener(name));
  watcher.on('error', failed);
  return watcher;
}

/** The thread's side: watches the folders it is asked to. */
export function serveWatches(
  port: Port<WatchRequest, WatchReport>,
  watch: (
    dir: string,
    listener: (name: string | null) => void,
    skip: readonly string[],
    failed: (err: unknown) => void,
  ) => Pick<FSWatcher, 'close'> = watchFolder,
): void {
  const open = new Map<number, Pick<FSWatcher, 'close'>>();
  const names = new Map<number, Set<string | null>>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const send = () => {
    timer = null;
    for (const [id, changed] of names) port.postMessage({ id, names: [...changed] });
    names.clear();
  };
  const close = (id: number) => {
    open.get(id)?.close();
    open.delete(id);
    names.delete(id);
  };
  port.on('message', (request) => {
    if ('close' in request) {
      close(request.close);
      return;
    }
    const id = request.open;
    const failed = (err: unknown) => {
      close(id);
      port.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
    };
    try {
      const changed = (name: string | null) => {
        if (!open.has(id)) return;
        const all = names.get(id) ?? new Set();
        names.set(id, all.add(name));
        if (timer === null) timer = setTimeout(send, GATHER_MS);
      };
      open.set(id, watch(request.dir, changed, request.skip ?? [], failed));
    } catch (err) {
      failed(err);
    }
  });
}

type Thread = Port<WatchReport, WatchRequest> & {
  on(event: 'error', listener: (err: Error) => void): unknown;
  on(event: 'exit', listener: () => void): unknown;
  unref(): void;
};

/**
 * A WatchFn whose watchers run in one thread, started with the first. If the thread fails, each of
 * its watchers says so, as a folder that can no longer be watched does, and the next watch starts
 * a new thread.
 */
export function threadWatch(
  start: () => Thread = () => new Worker(new URL('./watch-worker.js', import.meta.url)),
): WatchFn {
  interface Watched {
    listener: Parameters<WatchFn>[1];
    failed: ((err: Error) => void)[];
  }
  let nextId = 1;
  let current: { thread: Thread; watched: Map<number, Watched> } | null = null;
  const running = () => {
    if (current) return current;
    const thread = start();
    const watched = new Map<number, Watched>();
    const mine = { thread, watched };
    const fail = (id: number, err: Error) => {
      const w = watched.get(id);
      watched.delete(id);
      for (const listener of w?.failed ?? []) listener(err);
    };
    const ended = (err: Error) => {
      if (current === mine) current = null;
      if (watched.size > 0) console.error('daemon: the file watching thread ended:', err);
      for (const id of [...watched.keys()]) fail(id, err);
    };
    thread.on('message', (report) => {
      if ('error' in report) fail(report.id, new Error(report.error));
      // Looked up for each name: one can close its own watcher.
      else for (const name of report.names) watched.get(report.id)?.listener('change', name);
    });
    thread.on('error', ended);
    thread.on('exit', () => ended(new Error('it exited')));
    // It never keeps the daemon running.
    thread.unref();
    current = mine;
    return mine;
  };
  return (dir, listener, skip = []): WatcherLike => {
    const { thread, watched } = running();
    const id = nextId++;
    const entry: Watched = { listener, failed: [] };
    watched.set(id, entry);
    thread.postMessage({ open: id, dir, ...(skip.length > 0 ? { skip: [...skip] } : {}) });
    return {
      close: () => {
        if (watched.delete(id)) thread.postMessage({ close: id });
      },
      on: (_event, failed) => entry.failed.push(failed),
    };
  };
}
