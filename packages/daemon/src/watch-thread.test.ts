import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GATHER_MS, serveWatches, threadWatch, type WatchReport } from './watch-thread.js';

afterEach(() => vi.useRealTimers());

function fakeThread() {
  const events = new EventEmitter();
  const sent: unknown[] = [];
  const thread = {
    on: (event: string, listener: (...args: never[]) => void) =>
      events.on(event, listener as (...args: unknown[]) => void),
    postMessage: (message: unknown) => void sent.push(message),
    unref: vi.fn(),
  };
  return { events, sent, thread };
}

describe('threadWatch (#568)', () => {
  it('watches every folder in one thread, which never keeps the daemon running', () => {
    const { events, sent, thread } = fakeThread();
    const start = vi.fn(() => thread);
    const watch = threadWatch(start);
    expect(start).not.toHaveBeenCalled();
    const a: (string | null)[] = [];
    const b: (string | null)[] = [];
    const first = watch('C:\\a', (_e, name) => a.push(name));
    watch('C:\\b', (_e, name) => b.push(name));
    expect(start).toHaveBeenCalledTimes(1);
    expect(thread.unref).toHaveBeenCalled();
    expect(sent).toEqual([
      { open: 1, dir: 'C:\\a' },
      { open: 2, dir: 'C:\\b' },
    ]);
    events.emit('message', { id: 1, names: ['x', null] });
    events.emit('message', { id: 2, names: ['y'] });
    first.close();
    first.close();
    // One already on its way when it closed is dropped.
    events.emit('message', { id: 1, names: ['late'] });
    expect([a, b]).toEqual([['x', null], ['y']]);
    expect(sent.slice(2)).toEqual([{ close: 1 }]);
  });

  it('says a folder can no longer be watched, and starts a new thread after one ends', () => {
    const threads = [fakeThread(), fakeThread()];
    const start = vi.fn(() => (threads[start.mock.calls.length - 1] ?? fakeThread()).thread);
    const watch = threadWatch(start);
    const failed: string[] = [];
    watch('C:\\a', () => {}).on('error', (err) => failed.push(`a ${err.message}`));
    watch('C:\\b', () => {}).on('error', (err) => failed.push(`b ${err.message}`));
    threads[0]?.events.emit('message', { id: 1, error: 'gone' });
    expect(failed).toEqual(['a gone']);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    threads[0]?.events.emit('error', new Error('broke'));
    threads[0]?.events.emit('exit');
    expect(failed).toEqual(['a gone', 'b broke']);
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
    watch('C:\\c', () => {});
    expect(threads[1]?.sent).toEqual([{ open: 3, dir: 'C:\\c' }]);
  });
});

describe('serveWatches', () => {
  it('sends each changed name once a while, and nothing after a close or an error', () => {
    vi.useFakeTimers();
    const { events, sent, thread } = fakeThread();
    const changed = new Map<string, (name: string | null) => void>();
    const watchers = new Map<string, EventEmitter & { close: () => void }>();
    serveWatches(thread, (dir, listener, _skip, failed) => {
      if (dir === 'missing') throw new Error('not there');
      changed.set(dir, listener);
      const watcher = Object.assign(new EventEmitter(), { close: vi.fn() });
      watcher.on('error', failed);
      watchers.set(dir, watcher);
      return watcher;
    });
    events.emit('message', { open: 1, dir: 'a' });
    events.emit('message', { open: 2, dir: 'missing' });
    expect(sent).toEqual([{ id: 2, error: 'not there' }] satisfies WatchReport[]);
    for (const name of ['x', 'x', 'y', null]) changed.get('a')?.(name);
    vi.advanceTimersByTime(GATHER_MS);
    expect(sent.slice(1)).toEqual([{ id: 1, names: ['x', 'y', null] }]);
    changed.get('a')?.('z');
    watchers.get('a')?.emit('error', new Error('unplugged'));
    changed.get('a')?.('z');
    vi.advanceTimersByTime(GATHER_MS);
    expect(sent.slice(2)).toEqual([{ id: 1, error: 'unplugged' }]);
    expect(watchers.get('a')?.close).toHaveBeenCalled();
  });
});
