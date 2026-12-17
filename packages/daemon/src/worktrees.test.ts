import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BranchName } from '@fd/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GitError, GitService } from './git.js';
import { isInside } from './path-list.js';
import {
  atDriveRoot,
  folderName,
  inWorktreeFolder,
  MAX_FOLDER_NAME,
  mapLimit,
  parseWorktreeList,
  runGitWrite,
  startInWorktree,
  WorktreeRepoStore,
  WorktreeService,
  worktreePath,
} from './worktrees.js';

describe('mapLimit', () => {
  it('keeps the order and never runs more than the limit at once', async () => {
    let running = 0;
    let most = 0;
    const out = await mapLimit([5, 1, 4, 2, 3], 2, async (n) => {
      running++;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, n));
      running--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30]);
    expect(most).toBe(2);
    expect(await mapLimit([], 4, async () => 1)).toEqual([]);
  });
});

describe('WorktreeRepoStore', () => {
  const a = path.join('D:', 'work', 'My Repo');
  const b = path.join('C:', 'src', 'web');

  it('remembers each repo once and forgets the ones not kept', async () => {
    const store = new WorktreeRepoStore(null);
    await store.add(a);
    await store.add(`${a}${path.sep}`);
    await store.add(b);
    expect(await store.get()).toEqual([a, b]);
    await store.prune([b], store.mark());
    expect(await store.get()).toEqual([b]);
  });

  it('keeps a repo added after the listing that prunes it started', async () => {
    const store = new WorktreeRepoStore(null);
    await store.add(a);
    const mark = store.mark();
    await store.add(b);
    await store.prune([], mark);
    expect(await store.get()).toEqual([b]);
  });
});

describe('worktree helpers', () => {
  it('makes safe folder names', () => {
    expect(folderName('api: fix/tests?')).toBe('api- fix-tests-');
    expect(folderName('web...')).toBe('web');
    expect(folderName('CON')).toBe('CON-flight');
    // Reserved with an extension too (#401); a longer name that only starts like one is not.
    expect(folderName('aux.js')).toBe('aux-flight.js');
    expect(folderName('nul.x')).toBe('nul-flight.x');
    expect(folderName('com1.tar.gz')).toBe('com1-flight.tar.gz');
    expect(folderName('auxiliary')).toBe('auxiliary');
    expect(folderName('console.log')).toBe('console.log');
    // Superscript digits and the console devices are reserved too (#615).
    expect(folderName('COM\u00b9')).toBe('COM\u00b9-flight');
    expect(folderName('lpt\u00b2.txt')).toBe('lpt\u00b2-flight.txt');
    expect(folderName('CONIN$')).toBe('CONIN$-flight');
    expect(folderName('conout$.x')).toBe('conout$-flight.x');
    expect(folderName('com10')).toBe('com10');
  });

  it('knows a repo at a drive or share root, and names its worktrees by the drive (#615)', () => {
    expect(atDriveRoot('P:\\')).toBe(true);
    expect(atDriveRoot('\\\\server\\share\\')).toBe(true);
    expect(atDriveRoot(path.join('D:', 'work', 'My Repo'))).toBe(false);
    expect(worktreePath('P:\\', 'api', path.join('E:', 'trees'))).toBe(
      path.join('E:', 'trees', 'P', 'api'),
    );
  });

  it('cuts a long name, keeping two that start alike apart (#581)', () => {
    const mission = 'add-rate-limiting-to-the-public-api-endpoints';
    const api = folderName(`${mission}-api-tests`);
    const web = folderName(`${mission}-web-tests`);
    expect(api.length).toBeLessThanOrEqual(MAX_FOLDER_NAME);
    expect(api).not.toBe(web);
    expect(api.startsWith('add-rate-limiting-to-the-publi')).toBe(true);
    expect(folderName(`${mission}-api-tests`)).toBe(api);
    // Short names are as before.
    expect(folderName('refunds-api')).toBe('refunds-api');
    expect(folderName('x'.repeat(MAX_FOLDER_NAME))).toBe('x'.repeat(MAX_FOLDER_NAME));
  });

  it('puts worktrees in .flights beside the repo, or under a chosen root', () => {
    const repo = path.join('D:', 'work', 'My Repo');
    expect(worktreePath(repo, 'api')).toBe(path.join('D:', 'work', '.flights', 'My Repo', 'api'));
    expect(worktreePath(repo, 'api', path.join('E:', 'trees'))).toBe(
      path.join('E:', 'trees', 'My Repo', 'api'),
    );
  });

  it('knows launch worktree folders, under the chosen root or beside the repo', () => {
    const repo = path.join('D:', 'work', 'My Repo');
    const root = path.join('E:', 'trees');
    expect(inWorktreeFolder(path.join('D:', 'work', '.flights', 'My Repo', 'api'), repo)).toBe(
      true,
    );
    expect(inWorktreeFolder(path.join(root, 'My Repo', 'api'), repo, root)).toBe(true);
    expect(
      inWorktreeFolder(path.join('D:', 'work', '.flights', 'My Repo', 'api'), repo, root),
    ).toBe(true);
    expect(inWorktreeFolder(path.join(root, 'My Repo', 'api'), repo)).toBe(false);
    expect(inWorktreeFolder(path.join('D:', 'work', 'elsewhere'), repo)).toBe(false);
    expect(inWorktreeFolder(path.join('D:', 'work', '.flights', 'Other', 'api'), repo)).toBe(false);
    expect(inWorktreeFolder(repo, repo)).toBe(false);
    // A `..` is resolved first: the worktree folder itself, or a way out of it, is not in it (#297).
    const flights = path.join('D:', 'work', '.flights', 'My Repo');
    expect(inWorktreeFolder(`${flights}${path.sep}..`, repo)).toBe(false);
    expect(inWorktreeFolder(`${flights}${path.sep}api${path.sep}..`, repo)).toBe(false);
    expect(inWorktreeFolder(`${flights}${path.sep}..${path.sep}x`, repo)).toBe(false);
    expect(inWorktreeFolder(`${flights}${path.sep}x${path.sep}..${path.sep}api`, repo)).toBe(true);
  });

  it('tells whether a path is inside a folder', () => {
    const tree = path.join('D:', 'work', '.flights', 'My Repo', 'api');
    expect(isInside(tree, tree)).toBe(true);
    expect(isInside(path.join(tree, 'packages', 'web'), tree)).toBe(true);
    expect(isInside(`${tree} two`, tree)).toBe(false);
    expect(isInside(path.join('D:', 'work'), tree)).toBe(false);
    expect(isInside(path.join(tree, '..', '..api'), tree)).toBe(false);
  });

  it('parses git worktree list', () => {
    const out =
      'worktree D:/work/repo\nHEAD abc\nbranch refs/heads/main\n\nworktree D:/work/.flights/repo/api\nHEAD def\nbranch refs/heads/flight/api\n\nworktree D:/x\nHEAD 123\ndetached\n';
    expect(parseWorktreeList(out)).toEqual([
      { path: path.normalize('D:/work/repo'), branch: 'main' },
      { path: path.normalize('D:/work/.flights/repo/api'), branch: 'flight/api' },
      { path: path.normalize('D:/x'), branch: null },
    ]);
    // A lock, and why (#585): an add stopped part way is locked "initializing".
    const locked =
      'worktree D:/work/repo\nbranch refs/heads/main\n\nworktree D:/w/a\nbranch refs/heads/a\nlocked initializing\n\nworktree D:/w/b\nbranch refs/heads/b\nlocked\n';
    expect(parseWorktreeList(locked).map((w) => w.locked)).toEqual([undefined, 'initializing', '']);
  });

  it('accepts ordinary branch names and refuses option-like or malformed ones', () => {
    for (const ok of ['main', 'flight/api', 'fix-1.2', 'origin/main', 'a_b']) {
      expect(BranchName.safeParse(ok).success).toBe(true);
    }
    for (const bad of ['-b', '--force', 'a..b', 'a//b', 'a/', '/a', 'a.lock', 'a b', 'a~1', '.x']) {
      expect(BranchName.safeParse(bad).success).toBe(false);
    }
  });
});

let base: string;
let repo: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    encoding: 'utf8',
  });

beforeAll(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'fd worktrees '));
  repo = path.join(base, 'My Repo');
  mkdirSync(path.join(repo, 'packages', 'api'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, 'packages', 'api', 'index.ts'), 'export {};\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'first');
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('WorktreeService', () => {
  const trees = new WorktreeService(new GitService());

  it('makes no folder of its own when git cannot add the worktree (#389)', async () => {
    // A name no other test uses: Windows would take "Chosen Root" for the same folder (#566).
    const root = path.join(base, 'root git never got');
    await expect(
      trees.ensure(repo, 'bad base', { branch: 'flight/bad-base', base: 'no-such-commit' }, root),
    ).rejects.toThrow(GitError);
    expect(existsSync(root)).toBe(false);
  });

  it('creates a worktree and branch beside the repo, starting in the same subfolder', async () => {
    const { cwd, worktree } = await trees.ensure(path.join(repo, 'packages', 'api'), 'api one', {
      branch: 'flight/api',
    });
    const expected = path.join(base, '.flights', 'My Repo', 'api one');
    expect(worktree.path).toBe(expected);
    expect(cwd).toBe(path.join(expected, 'packages', 'api'));
    expect(existsSync(path.join(cwd, 'index.ts'))).toBe(true);
    expect(git(expected, 'branch', '--show-current').trim()).toBe('flight/api');
  });

  it('starts in the same subfolder when the repo is reached through a junction', async () => {
    // git answers with the repo's real folder, whatever path the flight was launched from.
    const link = path.join(base, 'linked repo');
    symlinkSync(repo, link, 'junction');
    const sub = await trees.ensure(path.join(link, 'packages', 'api'), 'linked api', {
      branch: 'flight/linked-api',
    });
    expect(sub.cwd).toBe(path.join(sub.worktree.path, 'packages', 'api'));
    expect(existsSync(path.join(sub.cwd, 'index.ts'))).toBe(true);
    const top = await trees.ensure(link, 'linked top', { branch: 'flight/linked-top' });
    expect(top.cwd).toBe(top.worktree.path);
  });

  it('adds one worktree at a time in a repo, and goes on after one fails', async () => {
    let now = 0;
    let most = 0;
    const counted = new WorktreeService(new GitService(), async (cwd, args) => {
      const adding = args[0] === 'worktree' && args[1] === 'add';
      if (adding) most = Math.max(most, ++now);
      try {
        return await runGitWrite(cwd, args);
      } finally {
        if (adding) now--;
      }
    });
    const all = await Promise.allSettled([
      counted.ensure(repo, 'queued one', { branch: 'flight/queued-one' }),
      counted.ensure(repo, 'queued bad', { branch: 'flight/queued-bad', base: 'no-such-commit' }),
      counted.ensure(path.join(repo, 'packages'), 'queued two', { branch: 'flight/queued-two' }),
    ]);
    expect(all.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(most).toBe(1);
  });

  it('reuses the worktree on the same branch and refuses a different one', async () => {
    const first = await trees.ensure(repo, 'reused', { branch: 'flight/reused' });
    const again = await trees.ensure(repo, 'reused', { branch: 'flight/reused' });
    expect([first.created, again.created]).toEqual([true, false]);
    expect(again.worktree.path).toBe(first.worktree.path);
    expect(again.worktree.path).toBe(path.join(base, '.flights', 'My Repo', 'reused'));
    await expect(trees.ensure(repo, 'reused', { branch: 'other' })).rejects.toThrow(GitError);
  });

  it('never starts in a worktree git never finished making, nor removes a locked one (#585)', async () => {
    const made = await trees.ensure(repo, 'half made', { branch: 'flight/half-made' });
    // What a git worktree add stopped part way leaves: the worktree locked "initializing".
    git(repo, 'worktree', 'lock', '--reason', 'initializing', made.worktree.path);
    await expect(trees.ensure(repo, 'half made', { branch: 'flight/half-made' })).rejects.toThrow(
      /never finished making/,
    );
    await expect(trees.remove(made.worktree, false)).rejects.toThrow(/is locked \(initializing\)/);
    git(repo, 'worktree', 'unlock', made.worktree.path);
    await trees.remove(made.worktree, false);
  });

  it('checks out an existing branch, and uses a chosen root', async () => {
    git(repo, 'branch', 'existing');
    const root = path.join(base, 'trees');
    const { worktree } = await trees.ensure(repo, 'web', { branch: 'existing' }, root);
    expect(worktree.path).toBe(path.join(root, 'My Repo', 'web'));
    expect(git(worktree.path, 'branch', '--show-current').trim()).toBe('existing');
  });

  it('starts a new branch at the given base', async () => {
    git(repo, 'branch', 'start');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'later');
    const { worktree } = await trees.ensure(repo, 'based', {
      branch: 'flight/based',
      base: 'start',
    });
    const head = git(worktree.path, 'rev-parse', 'HEAD').trim();
    expect(head).toBe(git(repo, 'rev-parse', 'start').trim());
    expect(head).not.toBe(git(repo, 'rev-parse', 'main').trim());
    expect(worktree.base).toBe('start');
  });

  it("keeps the repo's checked-out branch as the base when none is given", async () => {
    const { worktree } = await trees.ensure(repo, 'from head', { branch: 'flight/head' });
    expect(worktree.base).toBe('main');
  });

  it('counts changes, refuses a dirty remove without force, and keeps the branch', async () => {
    const { worktree } = await trees.ensure(repo, 'docs', { branch: 'flight/docs' });
    expect(await trees.changes(worktree)).toBe(0);
    writeFileSync(path.join(worktree.path, 'notes.md'), 'draft\n');
    expect(await trees.changes(worktree)).toBe(1);
    await expect(trees.remove(worktree, false)).rejects.toThrow(GitError);
    await trees.remove(worktree, true);
    expect(existsSync(worktree.path)).toBe(false);
    expect(git(repo, 'branch', '--list', 'flight/docs').trim()).toContain('flight/docs');
  });

  it('recovers a worktree whose folder was deleted by hand', async () => {
    const first = await trees.ensure(repo, 'gone', { branch: 'flight/gone' });
    rmSync(first.worktree.path, { recursive: true, force: true });
    // Nothing in a missing folder can be lost, so removal needs no force.
    expect(await trees.changes(first.worktree)).toBe(0);
    const again = await trees.ensure(repo, 'gone', { branch: 'flight/gone' });
    expect(again.created).toBe(true);
    expect(existsSync(path.join(again.worktree.path, 'packages', 'api', 'index.ts'))).toBe(true);

    rmSync(again.worktree.path, { recursive: true, force: true });
    await trees.remove(again.worktree, false);
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain('gone');
    expect(git(repo, 'branch', '--list', 'flight/gone')).toContain('flight/gone');
  });

  it('never removes the main worktree or an unknown folder', async () => {
    await expect(trees.remove({ repo, path: repo }, true)).rejects.toThrow(/not a worktree/);
    await expect(trees.remove({ repo, path: path.join(base, 'elsewhere') }, true)).rejects.toThrow(
      /not a worktree/,
    );
  });

  it('refuses a folder that is in the way, and a repo-less folder', async () => {
    mkdirSync(path.join(base, '.flights', 'My Repo', 'taken'), { recursive: true });
    await expect(trees.ensure(repo, 'taken', { branch: 'flight/taken' })).rejects.toThrow(
      /already exists/,
    );
    const before = process.env.GIT_CEILING_DIRECTORIES;
    process.env.GIT_CEILING_DIRECTORIES = base;
    try {
      const plain = path.join(base, 'plain');
      mkdirSync(plain);
      await expect(trees.ensure(plain, 'x', { branch: 'x' })).rejects.toThrow(/not in a git repo/);
    } finally {
      if (before === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
      else process.env.GIT_CEILING_DIRECTORIES = before;
    }
  });
});

describe('WorktreeService.removeAll guards (#297)', () => {
  const trees = new WorktreeService(new GitService());
  const flights = () => path.join(base, '.flights', 'My Repo');

  it('keeps a folder in the worktree folder that holds a .git folder or file', async () => {
    for (const [name, make] of [
      ['has git folder', (dir: string) => mkdirSync(path.join(dir, '.git'))],
      ['has git file', (dir: string) => writeFileSync(path.join(dir, '.git'), 'gitdir: x\n')],
    ] as const) {
      const dir = path.join(flights(), name);
      mkdirSync(dir, { recursive: true });
      make(dir);
      writeFileSync(path.join(dir, 'mine.txt'), 'keep me');
      await expect(trees.removeAll({ repo, path: dir }, undefined, 1)).rejects.toThrow();
      expect(existsSync(path.join(dir, 'mine.txt'))).toBe(true);
    }
  });

  it('never deletes a worktree git still lists, with changes in it', async () => {
    const { worktree } = await trees.ensure(repo, 'still listed', {
      branch: 'flight/still-listed',
    });
    writeFileSync(path.join(worktree.path, 'work.txt'), 'uncommitted');
    await expect(trees.removeAll(worktree, undefined, 1)).rejects.toThrow();
    expect(existsSync(path.join(worktree.path, 'work.txt'))).toBe(true);
    expect(git(repo, 'worktree', 'list')).toContain('still listed');
  });

  it('deletes a leftover under a chosen root with spaces, and never a sibling of the root', async () => {
    const root = path.join(base, 'Chosen Root');
    const left = path.join(root, 'My Repo', 'left over');
    mkdirSync(left, { recursive: true });
    writeFileSync(path.join(left, 'held.txt'), 'x');
    await trees.removeAll({ repo, path: left }, root, 1);
    expect(existsSync(left)).toBe(false);
    const sibling = path.join(base, 'Chosen Root Sibling', 'My Repo', 'other');
    mkdirSync(sibling, { recursive: true });
    await expect(trees.removeAll({ repo, path: sibling }, root, 1)).rejects.toThrow();
    expect(existsSync(sibling)).toBe(true);
  });

  it.runIf(process.platform === 'win32')(
    'knows its worktrees under a chosen root written with 8.3 short names (#483)',
    async () => {
      const root = path.join(base, 'A Long Chosen Root');
      const { worktree } = await trees.ensure(repo, 'short root', { branch: 'flight/short' }, root);
      // The 8.3 short form Windows gives the root (none on a volume without short names).
      const short = spawnSync('cmd', ['/d', '/c', `for %I in ("${root}") do @echo %~sI`], {
        encoding: 'utf8',
        windowsVerbatimArguments: true,
      }).stdout.trim();
      if (short === root) return;
      expect(short).toMatch(/~\d/);
      expect((await trees.list([repo], short)).map((w) => w.path)).toContain(worktree.path);
      // A leftover git no longer lists is still found under the short root, and deleted.
      const left = path.join(root, 'My Repo', 'short left over');
      mkdirSync(left, { recursive: true });
      await trees.removeAll({ repo, path: left }, short, 1);
      expect(existsSync(left)).toBe(false);
    },
  );

  it('never deletes the worktree folder itself, named with a ..', async () => {
    const kept = path.join(flights(), 'kept.txt');
    mkdirSync(flights(), { recursive: true });
    writeFileSync(kept, 'x');
    // `.flights\My Repo\..` is `.flights`, with every worktree of every repo in it.
    const sneaky = `${flights()}${path.sep}..`;
    await expect(trees.removeAll({ repo, path: sneaky }, undefined, 1)).rejects.toThrow();
    expect(existsSync(kept)).toBe(true);
  });
});

describe('startInWorktree (#305)', () => {
  const worktree = {
    repo: String.raw`C:\Users\Jane Doe\shop`,
    path: String.raw`C:\Users\Jane Doe\.flights\shop\api`,
    branch: 'flight/api',
    base: 'main',
  };
  const fake = (created: boolean) => {
    const removed: string[] = [];
    return {
      removed,
      worktrees: {
        ensure: async () => ({ cwd: worktree.path, worktree, created }),
        remove: async (w: { path: string }) => {
          removed.push(w.path);
        },
      },
    };
  };
  const where = {
    repo: worktree.repo,
    flight: 'api',
    spec: { branch: 'flight/api', base: 'main' },
  };

  it('starts in the worktree and gives back what the start gave', async () => {
    const { worktrees, removed } = fake(true);
    await expect(startInWorktree(worktrees, where, async (made) => made.cwd)).resolves.toBe(
      worktree.path,
    );
    expect(removed).toEqual([]);
  });

  it('takes a worktree it made back out when the start fails, then rolls back the rest', async () => {
    const { worktrees, removed } = fake(true);
    const order: string[] = [];
    const failing = startInWorktree(
      worktrees,
      where,
      async () => {
        throw new Error('claude was not found on PATH');
      },
      async () => {
        order.push(`rolled back after ${removed.length} removal`);
      },
    );
    await expect(failing).rejects.toThrow('claude was not found on PATH');
    expect(removed).toEqual([worktree.path]);
    expect(order).toEqual(['rolled back after 1 removal']);
  });

  it('keeps a worktree it found, and rolls back nothing', async () => {
    const { worktrees, removed } = fake(false);
    let rolledBack = false;
    await expect(
      startInWorktree(
        worktrees,
        where,
        async () => {
          throw new Error('no');
        },
        async () => {
          rolledBack = true;
        },
      ),
    ).rejects.toThrow('no');
    expect(removed).toEqual([]);
    expect(rolledBack).toBe(false);
  });
});
