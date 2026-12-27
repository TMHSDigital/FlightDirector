import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchAround } from './watch-around.js';

describe('watchAround, with watches of its own (#727)', () => {
  /** The watches it opens, by folder below the root, and what each is told. */
  const fake = () => {
    const root = path.resolve('home');
    const opened: { rel: string; closed: boolean; tell: (e: string, n: string | null) => void }[] =
      [];
    const names: (string | null)[] = [];
    const failed = vi.fn();
    watchAround(root, [path.join(root, 'AppData')], (name) => names.push(name), failed, {
      watch: (dir, _recursive, tell) => {
        const one = { rel: path.relative(root, dir), closed: false, tell };
        opened.push(one);
        return { close: () => (one.closed = true), on: () => undefined } as never;
      },
      folders: (dir) => (dir === root ? ['AppData', 'notes'] : []),
      isFolder: () => true,
    });
    const live = () => opened.filter((o) => !o.closed).map((o) => o.rel);
    return { root, opened, names, failed, live };
  };

  it('watches a folder anew that was deleted and made again before it heard', () => {
    const { opened, live } = fake();
    expect(live()).toEqual(['', 'notes']);
    opened[0]?.tell('rename', 'notes');
    expect([opened[1]?.closed, opened.length, live()]).toEqual([true, 3, ['', 'notes']]);
    opened[0]?.tell('rename', 'AppData');
    expect(live()).toEqual(['', 'notes']);
  });

  it('ends a watch that says its own folder is gone, which Windows repeats without end', () => {
    const { root, opened, names, failed, live } = fake();
    opened[1]?.tell('rename', path.join(root, 'notes'));
    expect([live(), names]).toEqual([[''], []]);
    expect(failed).not.toHaveBeenCalled();
    opened[0]?.tell('rename', root);
    expect(failed).toHaveBeenCalledTimes(1);
  });
});

// Real folders and the real change feed; Windows only, as the watch of a whole tree is there.
describe.runIf(process.platform === 'win32')('watchAround (#727)', () => {
  let root = '';
  let watch: { close(): void } | null = null;
  const at = (...parts: string[]) => path.join(root, ...parts);
  const write = (...parts: string[]) => writeFileSync(at(...parts), String(Math.random()));

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'fd around '));
    for (const dir of ['AppData/Local/Temp', 'notes/deep', 'Users/jane/AppData', 'Users/jane/shop'])
      mkdirSync(at(dir), { recursive: true });
  });
  afterEach(() => {
    watch?.close();
    watch = null;
    rmSync(root, { recursive: true, force: true });
  });

  const start = () => {
    const names: (string | null)[] = [];
    const failed = vi.fn();
    watch = watchAround(
      root,
      [at('AppData'), at('Users', 'jane', 'AppData')],
      (name) => names.push(name),
      failed,
    );
    return { names, failed };
  };
  const seen = (names: (string | null)[], ...parts: string[]) =>
    vi.waitFor(() => expect(names).toContain(path.join(...parts)), { timeout: 5000 });

  it('hears of every change but those in a skipped folder', async () => {
    const { names } = start();
    write('AppData', 'Local', 'Temp', 'x.tmp');
    write('Users', 'jane', 'AppData', 'y.tmp');
    write('top.txt');
    write('notes', 'deep', 'a.md');
    write('Users', 'jane', 'shop', 'app.ts');
    await seen(names, 'top.txt');
    await seen(names, 'notes', 'deep', 'a.md');
    await seen(names, 'Users', 'jane', 'shop', 'app.ts');
    expect(names.filter((n) => n?.includes('.tmp'))).toEqual([]);
  });

  it('follows folders that are made, renamed, deleted, and made again', async () => {
    const { names, failed } = start();
    mkdirSync(at('new'));
    await seen(names, 'new');
    write('new', 'one.txt');
    await seen(names, 'new', 'one.txt');
    renameSync(at('new'), at('other'));
    await seen(names, 'other');
    write('other', 'two.txt');
    await seen(names, 'other', 'two.txt');
    rmSync(at('notes'), { recursive: true });
    await seen(names, 'notes');
    names.length = 0;
    mkdirSync(at('notes'));
    await seen(names, 'notes');
    write('notes', 'three.txt');
    await seen(names, 'notes', 'three.txt');
    expect(failed).not.toHaveBeenCalled();
  });

  it('cannot watch a root that is not there', () => {
    expect(() => watchAround(at('none'), [at('none', 'x')], vi.fn(), vi.fn())).toThrow();
  });
});
