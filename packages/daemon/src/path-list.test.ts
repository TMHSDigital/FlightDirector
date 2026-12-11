import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MAX_RECENT_FOLDERS } from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isGitPath, isInside, pathKey, samePath } from './path-list.js';
import { RecentStore } from './recent.js';
import { WorktreeRepoStore } from './worktrees.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'fd path list '));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const folder = (i: number) => `C:\\src\\app ${i}`;

describe('PathListStore', () => {
  it('keeps every change when several arrive at once (each reads and rewrites the file)', async () => {
    const file = path.join(dir, 'recent.json');
    const store = new RecentStore(file);
    await Promise.all([store.add(folder(1)), store.add(folder(2)), store.add(folder(3))]);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual([folder(3), folder(2), folder(1)]);
  });

  it('keeps a repo added while a prune runs', async () => {
    const repos = new WorktreeRepoStore(path.join(dir, 'worktree-repos.json'));
    const mark = repos.mark();
    await Promise.all([repos.add(folder(1)), repos.prune([], mark)]);
    expect(await repos.get()).toEqual([folder(1)]);
  });

  it('salvages the valid paths of an invalid file, keeping the old one aside', async () => {
    const file = path.join(dir, 'recent.json');
    const paths = Array.from({ length: MAX_RECENT_FOLDERS + 2 }, (_, i) => folder(i));
    await writeFile(file, JSON.stringify([1, '', ...paths]));
    expect(await new RecentStore(file).get()).toEqual(paths.slice(0, MAX_RECENT_FOLDERS));
    expect((await readdir(dir)).some((f) => f.startsWith('recent.corrupt-'))).toBe(true);
  });
});

describe('isGitPath (#360)', () => {
  it('finds a .git folder at any depth, as Windows names it', () => {
    for (const p of [
      '.git/x',
      '.git./x',
      '.GIT /x',
      'GIT~1/x',
      'a/.git/x',
      'a\\.git\\hooks\\pre-commit',
      '.git',
    ]) {
      expect(isGitPath(p), p).toBe(true);
    }
    for (const p of ['a/.gitignore', '..git/x', 'x.git/y', 'src/git/x.ts', 'docs/.github/x.yml']) {
      expect(isGitPath(p), p).toBe(false);
    }
  });
});

describe('isInside', () => {
  it('is true for the folder and what is in it, and false for siblings and parents', () => {
    const root = path.join('C:', 'a');
    for (const [child, expected] of [
      [root, true],
      [path.join(root, 'b', 'c.ts'), true],
      [path.join(root, '..notes.md'), true],
      [path.join('C:', 'ab'), false],
      [path.join('C:', 'a', '..', 'x'), false],
      [path.join('C:'), false],
    ] as const) {
      expect(isInside(child, root)).toBe(expected);
    }
  });
});

describe('pathKey and samePath', () => {
  it('ignore a trailing separator, and case on Windows', () => {
    expect(samePath('C:\\Src\\App\\', 'C:\\Src\\App')).toBe(true);
    if (process.platform === 'win32') {
      expect(pathKey('C:\\Src\\App\\')).toBe(pathKey('c:\\src\\app'));
    }
  });
});
