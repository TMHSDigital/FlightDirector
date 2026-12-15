import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type FlightConflict, type FlightInfo, MAX_TOUCHED } from '@fd/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  branchStartWith,
  ConflictWatch,
  isAncestorWith,
  parseMergeTree,
  revParseWith,
  runMergeTree,
} from './conflicts.js';
import { GitError, runGit } from './git.js';

describe('parseMergeTree', () => {
  it('reads the conflicted files after the tree id, once each', () => {
    expect(parseMergeTree('abc123\0src/a b.ts\0README.md\0src/a b.ts\0')).toEqual([
      'src/a b.ts',
      'README.md',
    ]);
    expect(parseMergeTree('abc123\0')).toEqual([]);
  });

  it('keeps no more files than the protocol carries', () => {
    const many = Array.from({ length: MAX_TOUCHED + 20 }, (_, i) => `f${i}.ts`);
    expect(parseMergeTree(`abc\0${many.join('\0')}\0`)).toHaveLength(MAX_TOUCHED);
  });
});

// A real repo: main, and branches api, web, and docs from it. api and web both change shared.txt
// differently; docs adds its own file. main then moves on and changes docs.txt.
let repo: string;
const git = (...args: string[]) =>
  execFileSync('git', args, {
    cwd: repo,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
    },
    encoding: 'utf8',
  });
const commit = (file: string, text: string, message: string) => {
  writeFileSync(path.join(repo, file), text);
  git('add', '-A');
  git('commit', '-q', '-m', message);
};

beforeAll(() => {
  repo = mkdtempSync(path.join(os.tmpdir(), 'fd conflicts '));
  git('init', '-q', '-b', 'main');
  commit('shared.txt', 'one\n', 'base');
  for (const b of ['api', 'web', 'docs']) git('branch', `constellation/x/${b}`);
  git('checkout', '-q', 'constellation/x/api');
  commit('shared.txt', 'api\n', 'api');
  git('checkout', '-q', 'constellation/x/web');
  commit('shared.txt', 'web\n', 'web');
  git('checkout', '-q', 'constellation/x/docs');
  commit('docs.txt', 'docs\n', 'docs');
  git('checkout', '-q', 'main');
  commit('docs.txt', 'main\n', 'main moves on');
});

afterAll(() => rmSync(repo, { recursive: true, force: true }));

describe('runMergeTree', () => {
  it('names the conflicted files, and none for a clean merge, without touching the repo', async () => {
    expect(await runMergeTree(repo, 'constellation/x/api', 'constellation/x/web')).toEqual([
      'shared.txt',
    ]);
    expect(await runMergeTree(repo, 'constellation/x/api', 'constellation/x/docs')).toEqual([]);
    expect(git('status', '--porcelain')).toBe('');
    expect(git('branch', '--show-current').trim()).toBe('main');
  });

  it("never runs a merge driver the repo's own config names", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fd merge driver '));
    const marker = path.join(dir, 'ran.txt').replace(/\\/g, '/');
    const run = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        cwd: dir,
        encoding: 'utf8',
        stdio: 'pipe',
      });
    try {
      run('init', '-q', '-b', 'main');
      writeFileSync(path.join(dir, '.gitattributes'), 'f.txt merge=x\n');
      writeFileSync(path.join(dir, 'f.txt'), 'one\ntwo\nthree\n');
      run('add', '-A');
      run('commit', '-q', '-m', 'base');
      run('checkout', '-q', '-b', 'side');
      writeFileSync(path.join(dir, 'f.txt'), 'one\ntwo\nside\n');
      run('commit', '-q', '-am', 'side');
      run('checkout', '-q', 'main');
      writeFileSync(path.join(dir, 'f.txt'), 'main\ntwo\nthree\n');
      run('commit', '-q', '-am', 'main');
      run('config', 'merge.x.driver', `echo hit >> "${marker}"; exit 0`);
      // Plain git runs it, so the check below means something.
      run('merge-tree', '--write-tree', 'main', 'side');
      expect(existsSync(marker)).toBe(true);
      rmSync(marker);
      expect(await runMergeTree(dir, 'main', 'side')).toEqual([]);
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const constellation = { id: '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b', name: 'x' };
const member = (id: string, base = 'main'): FlightInfo => ({
  id,
  cwd: path.join(repo, '..', id),
  args: [],
  pid: 1,
  exit: null,
  status: 'idle',
  statusSince: 0,
  sessionId: null,
  hasConversation: false,
  muted: false,
  notice: null,
  name: id,
  color: '#4e94ce',
  worktree: { repo, path: path.join(repo, '..', id), branch: `constellation/x/${id}`, base },
  constellation,
  stopped: false,
  crashSeen: false,
  hooksMissing: false,
  promptPending: false,
});

describe('ConflictWatch', () => {
  it('finds member pairs and members against the base, and reruns nothing unchanged', async () => {
    const flights = [member('api'), member('web'), member('docs')];
    const published = new Map<string, FlightConflict[]>();
    let runs = 0;
    const watch = new ConflictWatch({
      flights: () => flights,
      publish: (id, c) => published.set(id, c),
      mergeTree: (r, a, b) => {
        runs++;
        return runMergeTree(r, a, b);
      },
      revParse: revParseWith(runGit),
    });
    await watch.check(constellation.id);
    expect(published.get('api')).toEqual([{ with: 'web', files: ['shared.txt'] }]);
    expect(published.get('web')).toEqual([{ with: 'api', files: ['shared.txt'] }]);
    // docs added docs.txt; main added a different docs.txt since docs branched.
    expect(published.get('docs')).toEqual([{ with: null, files: ['docs.txt'] }]);
    const first = runs;
    expect(first).toBeGreaterThan(0);

    await watch.check(constellation.id);
    expect(runs).toBe(first);

    // web moves on: only the pairs with web run again.
    git('checkout', '-q', 'constellation/x/web');
    commit('shared.txt', 'api\n', 'web takes api');
    git('checkout', '-q', 'main');
    await watch.check(constellation.id);
    expect(runs).toBe(first + 3);
    expect(published.get('api')).toEqual([]);
  });

  it('keeps the last result when a check fails, and logs one line with how git ended (#569)', async () => {
    const flights = [member('api', ''), member('web', '')];
    const published = new Map<string, FlightConflict[]>();
    const tips: Record<string, string> = {
      'constellation/x/api': 'a1',
      'constellation/x/web': 'w1',
    };
    let fail = false;
    const watch = new ConflictWatch({
      flights: () => flights,
      publish: (id, c) => published.set(id, c),
      mergeTree: async () => {
        if (!fail) return ['shared.txt'];
        const err = new GitError('Command failed: git merge-tree');
        err.run = { args: ['merge-tree'], code: 'SIGTERM' };
        throw err;
      },
      revParse: async (_repo, ref) => tips[ref] ?? null,
    });
    await watch.check(constellation.id);
    expect(published.get('api')).toEqual([{ with: 'web', files: ['shared.txt'] }]);

    // web moves on and the next check fails: the conflict found before still shows.
    tips['constellation/x/web'] = 'w2';
    fail = true;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await watch.check(constellation.id);
      expect(published.get('api')).toEqual([{ with: 'web', files: ['shared.txt'] }]);
      expect(errors).toHaveBeenCalledTimes(1);
      const [line] = errors.mock.calls[0] as [string];
      expect(line).toBe(
        'daemon: conflict check failed for constellation/x/api and constellation/x/web, git ended with SIGTERM: Command failed: git merge-tree; the last result is kept',
      );
    } finally {
      errors.mockRestore();
    }
  });

  it('asks each member its own repo, in a constellation across two (#487)', async () => {
    const [a, b] = ['D:\\Repos\\one', 'D:\\Repos\\two'];
    const at = (id: string, r: string): FlightInfo => {
      const m = member(id);
      return {
        ...m,
        worktree: { ...(m.worktree as NonNullable<FlightInfo['worktree']>), repo: r },
      };
    };
    const asked: string[] = [];
    const merges: string[] = [];
    const watch = new ConflictWatch({
      flights: () => [at('api', a), at('web', a), at('docs', b)],
      publish: () => {},
      // Both repos have main and the same member branch names, at different commits.
      revParse: async (r, ref) => {
        asked.push(`${r}|${ref}`);
        return `${r === a ? 'a' : 'b'}:${ref}`;
      },
      mergeTree: async (r, x, y) => {
        merges.push(`${r}|${x}|${y}`);
        return [];
      },
      branchStart: async () => null,
      isAncestor: async () => false,
    });
    await watch.check(constellation.id);
    expect(asked).toContain(`${b}|constellation/x/docs`);
    expect(asked).toContain(`${b}|main`);
    expect(asked).not.toContain(`${a}|constellation/x/docs`);
    // docs against main is compared in repo two, with repo two's own commits.
    expect(merges).toContain(`${b}|b:constellation/x/docs|b:main`);
    expect(merges.filter((m) => m.startsWith(`${b}|`))).toHaveLength(1);
  });

  it('skips members of other constellations and branches that do not exist', async () => {
    const other = { ...member('api'), id: 'other', constellation: { ...constellation, id: 'x' } };
    const ghost = { ...member('ghost') };
    const published = new Map<string, FlightConflict[]>();
    const watch = new ConflictWatch({
      flights: () => [ghost, other],
      publish: (id, c) => published.set(id, c),
      revParse: revParseWith(runGit),
    });
    await watch.check(constellation.id);
    expect([...published.keys()]).toEqual(['ghost']);
    expect(published.get('ghost')).toEqual([]);
  });

  it('marks a member merged once its work is in the landing branch, until it moves on', async () => {
    const flights = [member('docs'), member('api')];
    const merged = new Map<string, boolean>();
    const watch = new ConflictWatch({
      flights: () => flights,
      publish: (id, _c, m) => merged.set(id, m),
      revParse: revParseWith(runGit),
      isAncestor: isAncestorWith(runGit),
    });
    await watch.check(constellation.id);
    expect(Object.fromEntries(merged)).toEqual({ docs: false, api: false });

    git('branch', 'constellation/x/landing', 'constellation/x/docs');
    await watch.check(constellation.id);
    expect(Object.fromEntries(merged)).toEqual({ docs: true, api: false });

    git('checkout', '-q', 'constellation/x/docs');
    commit('more.txt', 'more\n', 'docs goes on');
    git('checkout', '-q', 'main');
    await watch.check(constellation.id);
    expect(merged.get('docs')).toBe(false);
    git('branch', '-D', 'constellation/x/landing');
  });

  it('marks a mission member merged by a fast-forward, and never one with no commits (#310)', async () => {
    // Mission members branch from the landing branch: their base is the landing branch itself.
    const landing = 'constellation/x/landing';
    git('branch', landing, 'main');
    git('branch', 'constellation/x/ff', landing);
    const flights = [member('ff', landing)];
    const merged = new Map<string, boolean>();
    const watch = new ConflictWatch({
      flights: () => flights,
      publish: (id, _c, m) => merged.set(id, m),
      revParse: revParseWith(runGit),
      isAncestor: isAncestorWith(runGit),
      branchStart: branchStartWith(runGit),
    });
    try {
      await watch.check(constellation.id);
      expect(merged.get('ff')).toBe(false); // no commits of its own yet

      git('checkout', '-q', 'constellation/x/ff');
      commit('ff.txt', 'ff\n', 'ff work');
      git('checkout', '-q', 'main');
      await watch.check(constellation.id);
      expect(merged.get('ff')).toBe(false);

      // The Director fast-forwards the landing branch to the member's tip.
      git('branch', '-f', landing, 'constellation/x/ff');
      await watch.check(constellation.id);
      expect(merged.get('ff')).toBe(true);

      // A member started after that merge, with nothing of its own, is not merged.
      git('branch', 'constellation/x/late', landing);
      flights.push(member('late', landing));
      await watch.check(constellation.id);
      expect(Object.fromEntries(merged)).toEqual({ ff: true, late: false });
    } finally {
      git('branch', '-D', landing, 'constellation/x/ff', 'constellation/x/late');
    }
  });

  it('clears a member whose worktree is gone, and keeps checking after a failed check', async () => {
    const gone = { ...member('api'), worktree: null, worktreeRemoved: true };
    const published = new Map<string, FlightConflict[]>();
    let fail = true;
    const watch = new ConflictWatch({
      flights: () => [gone, member('web')],
      publish: (id, c) => {
        if (fail) throw new Error('publish failed');
        published.set(id, c);
      },
      revParse: revParseWith(runGit),
    });
    await expect(watch.check(constellation.id)).rejects.toThrow('publish failed');
    fail = false;
    await watch.check(constellation.id);
    expect(published.get('api')).toEqual([]);
  });
});
