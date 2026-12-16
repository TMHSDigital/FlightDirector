import { spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MAX_RECENT_FOLDERS } from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  isClaudeConfigPath,
  isGitPath,
  isInside,
  longPath,
  pathKey,
  relativeBelow,
  samePath,
} from './path-list.js';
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
      // An NTFS stream suffix opens the folder itself.
      '.git::$INDEX_ALLOCATION\\hooks\\pre-commit',
      'C:\\w\\.git:x\\config',
    ]) {
      expect(isGitPath(p), p).toBe(true);
    }
    for (const p of ['a/.gitignore', '..git/x', 'x.git/y', 'src/git/x.ts', 'docs/.github/x.yml']) {
      expect(isGitPath(p), p).toBe(false);
    }
  });
});

describe('isClaudeConfigPath', () => {
  it("finds Claude Code's own files however Windows spells them", () => {
    for (const p of [
      '.claude/settings.json',
      '.claude::$INDEX_ALLOCATION\\settings.json',
      '.mcp.json::$DATA',
      'sub/CLAUDE.md.',
      'CLAUDE~1/x',
      'C:\\w\\.mcp.json',
    ]) {
      expect(isClaudeConfigPath(p), p).toBe(true);
    }
    for (const p of ['src/claude.ts', 'docs/CLAUDE.mdx', 'C:\\w\\src\\x.ts', '.claudeignore']) {
      expect(isClaudeConfigPath(p), p).toBe(false);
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

describe('relativeBelow', () => {
  it("gives the path below the folder, '' for the folder, and null outside it", () => {
    const drive = path.parse(process.cwd()).root;
    const root = path.join(drive, 'a');
    for (const [p, expected] of [
      [root, ''],
      [path.join(root, 'b', 'c.ts'), path.join('b', 'c.ts')],
      [path.join(root, '..notes.md'), '..notes.md'],
      [path.join(drive, 'ab'), null],
      [path.join(root, '..', 'x'), null],
      [drive, null],
    ] as const) {
      expect(relativeBelow(root, p), p).toBe(expected);
    }
    // A drive root holds everything on its drive.
    expect(relativeBelow(drive, path.join(drive, 'x', 'y'))).toBe(path.join('x', 'y'));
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

describe('longPath (#337)', () => {
  /** The 8.3 short form Windows gives a path, or the path itself where it makes none. */
  const shortOf = (p: string) =>
    spawnSync('cmd', ['/d', '/c', `for %I in ("${p}") do @echo %~sI`], {
      encoding: 'utf8',
      windowsVerbatimArguments: true,
    }).stdout.trim();

  it('leaves a path with no short name in it, and anything off Windows, as it is', async () => {
    expect(await longPath('C:\\Work Repos\\shop')).toBe('C:\\Work Repos\\shop');
    expect(await longPath('/home/jane/RUNNER~1', 'linux')).toBe('/home/jane/RUNNER~1');
  });

  it.runIf(process.platform === 'win32')(
    'writes short names out long, and keeps a junction as itself, not where it leads',
    async () => {
      const base = await mkdtemp(path.join(os.tmpdir(), 'fd long path '));
      try {
        const long = path.join(base, 'A Long Folder Name', 'Another Long Name');
        mkdirSync(long, { recursive: true });
        const target = path.join(base, 'Somewhere Else Entirely');
        mkdirSync(target);
        const link = path.join(base, 'A Long Junction Name');
        symlinkSync(target, link, 'junction');
        const short = shortOf(long);
        const shortLink = shortOf(link);
        // Without 8.3 names on this volume there is nothing to expand.
        if (short === long) return;
        expect(short).toMatch(/~\d/);
        expect(await longPath(short)).toBe(long);
        expect(await longPath(shortLink)).toBe(link);
        // A short name that is not there yet is kept as written.
        expect(await longPath(path.join(base, 'NOTHER~9'))).toBe(path.join(base, 'NOTHER~9'));
      } finally {
        await rm(base, { recursive: true, force: true });
      }
    },
  );
});
