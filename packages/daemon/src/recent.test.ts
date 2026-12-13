import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MAX_RECENT_FOLDERS } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import { isDirectoryWithin } from './folder-check.js';
import { RecentStore, recentFolder } from './recent.js';

const repo = path.join('D:', 'work', 'My Repo');
const tree = path.join('D:', 'work', '.flights', 'My Repo', 'api');

describe('recentFolder', () => {
  it('is the flight folder, or the same folder in the repo for a worktree flight', () => {
    expect(recentFolder({ cwd: repo, worktree: null })).toBe(repo);
    const worktree = { repo, path: tree, branch: 'flight/api' };
    expect(recentFolder({ cwd: tree, worktree })).toBe(repo);
    expect(recentFolder({ cwd: path.join(tree, 'web'), worktree })).toBe(path.join(repo, 'web'));
    expect(recentFolder({ cwd: path.join('C:', 'elsewhere'), worktree })).toBe(repo);
  });
});

describe('RecentStore', () => {
  const folder = (i: number) => path.join('C:', 'src', `app ${i}`);

  it('puts the newest folder first, once, and keeps at most the cap', async () => {
    const store = new RecentStore(null);
    for (let i = 0; i < MAX_RECENT_FOLDERS + 2; i++) await store.add(folder(i));
    await store.add(`${folder(5)}${path.sep}`);
    const list = await store.get();
    expect(list).toHaveLength(MAX_RECENT_FOLDERS);
    expect(list[0]).toBe(`${folder(5)}${path.sep}`);
    expect(list[1]).toBe(folder(MAX_RECENT_FOLDERS + 1));
    expect(list.filter((p) => p.startsWith(folder(5)))).toHaveLength(1);
    expect(list).not.toContain(folder(0));
  });

  it('removes a folder and says which ones are gone', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fd recent '));
    try {
      const store = new RecentStore(null);
      const gone = path.join(dir, 'gone');
      await store.add(gone);
      await store.add(dir);
      await store.add(folder(1));
      await store.remove(folder(1).toUpperCase());
      const expected = [
        { path: dir, exists: true },
        { path: gone, exists: false },
      ];
      // Paths are compared ignoring case only on Windows.
      expect(await store.list()).toEqual(
        process.platform === 'win32' ? expected : [{ path: folder(1), exists: false }, ...expected],
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('counts a folder that never answers as not there, without holding up the rest (#452)', async () => {
    const store = new RecentStore(null);
    await store.add(folder(1));
    await store.add(folder(2));
    // folder(2) is on a share that has gone: its stat never comes back.
    const started = Date.now();
    const list = await store.list((p) =>
      isDirectoryWithin(p, 30, (q) =>
        q === folder(2) ? new Promise(() => {}) : Promise.resolve({ isDirectory: () => true }),
      ),
    );
    expect(list).toEqual([
      { path: folder(2), exists: false },
      { path: folder(1), exists: true },
    ]);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
