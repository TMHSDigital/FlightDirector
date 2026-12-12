import { describe, expect, it } from 'vitest';
import { latestOnce, latestOnly, saveQueue } from './inOrder';

/** A promise settled from outside, to control when a save ends. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('saveQueue', () => {
  it('starts a save only when the one before it has ended', async () => {
    const enqueue = saveQueue();
    const first = deferred<void>();
    const order: string[] = [];
    const a = enqueue(async () => {
      order.push('first starts');
      await first.promise;
      order.push('first ends');
    });
    const b = enqueue(async () => {
      order.push('second starts');
    });
    await Promise.resolve();
    expect(order).toEqual(['first starts']);
    first.resolve();
    await Promise.all([a, b]);
    expect(order).toEqual(['first starts', 'first ends', 'second starts']);
  });

  it('resolves each save to its own result', async () => {
    const enqueue = saveQueue();
    expect(await Promise.all([enqueue(async () => 1), enqueue(async () => 'two')])).toEqual([
      1,
      'two',
    ]);
  });

  it('runs the next save after one that failed, which still rejects', async () => {
    const enqueue = saveQueue();
    const failed = enqueue(async () => {
      throw new Error('disk full');
    });
    const next = enqueue(async () => 'saved');
    await expect(failed).rejects.toThrow('disk full');
    await expect(next).resolves.toBe('saved');
  });
});

describe('latestOnly', () => {
  it('keeps only the latest request for a key', () => {
    const begin = latestOnly<string>();
    const first = begin('src');
    expect(first()).toBe(true);
    const second = begin('src');
    expect(first()).toBe(false);
    expect(second()).toBe(true);
  });

  it('tracks each key on its own', () => {
    const begin = latestOnly<string>();
    const src = begin('src');
    const docs = begin('docs');
    begin('docs');
    expect(src()).toBe(true);
    expect(docs()).toBe(false);
  });
});

describe('latestOnce (#421)', () => {
  it('runs once for a burst, with the latest value, and again for the next burst', () => {
    const runs: number[] = [];
    const queued: (() => void)[] = [];
    const push = latestOnce<number>(
      (n) => runs.push(n),
      (run) => queued.push(run),
    );
    push(1);
    push(2);
    push(3);
    expect(queued).toHaveLength(1);
    queued.shift()?.();
    expect(runs).toEqual([3]);
    push(4);
    queued.shift()?.();
    expect(runs).toEqual([3, 4]);
  });
});
