import { describe, expect, it } from 'vitest';
import {
  branchSlug,
  capFiles,
  constellationOverlaps,
  landingBranch,
  memberBranch,
  overlapsMemo,
  settingUp,
} from './constellation.js';
import { BranchName, FlightWorktree, MAX_TOUCHED } from './protocol.js';

describe('settingUp', () => {
  const working = { exit: null, status: 'working' };

  it('is a running turn with no edit and no commit yet', () => {
    expect(settingUp(working)).toBe(true);
    expect(settingUp({ ...working, touched: [], conflicts: [], merged: false })).toBe(true);
  });

  it('ends at the first edit, or the first commit anyone knows of', () => {
    expect(settingUp({ ...working, touched: ['src/a.ts'] })).toBe(false);
    expect(settingUp({ ...working, merged: true })).toBe(false);
    expect(settingUp({ ...working, conflicts: [{ with: null, files: ['a'] }] })).toBe(false);
    expect(settingUp(working, 2)).toBe(false);
  });

  it('never stands in for another status, or for an ended flight', () => {
    for (const status of ['starting', 'needs-you', 'done', 'idle', 'exited', 'error']) {
      expect(settingUp({ exit: null, status }), status).toBe(false);
    }
    expect(settingUp({ exit: { exitCode: 0 }, status: 'working' })).toBe(false);
  });
});

describe('branch names', () => {
  it('gives names in other scripts their own branch (#578)', () => {
    const names = ['修复测试', '認証の修正', 'Перевести интерфейс', 'Исправить тесты', 'Café'];
    const landings = names.map((n) => landingBranch(n));
    expect(new Set(landings).size).toBe(names.length);
    expect(landingBranch('修复测试')).toBe('constellation/group-fd8f2fe8/landing');
    // The same name gives the same branch, however its accents are composed.
    expect(branchSlug('Café', 'group')).toBe(branchSlug('Café', 'group'));
    expect(branchSlug('Café', 'group')).not.toBe(branchSlug('Caf', 'group'));
    expect(memberBranch('m', 'Фронтенд')).not.toBe(memberBranch('m', 'Бэкенд'));
    for (const n of names) {
      expect(BranchName.safeParse(landingBranch(n)).success, n).toBe(true);
    }
    // An ASCII name, or one with only symbols past ASCII, is as before.
    expect(branchSlug('Refunds', 'group')).toBe('refunds');
    expect(branchSlug('a — b', 'group')).toBe('a-b');
  });

  it('makes a branch git accepts from any member or mission name', () => {
    expect(branchSlug('API v1', 'member')).toBe('api-v1');
    expect(branchSlug('...', 'member')).toBe('member');
    // git refuses a branch whose name, or a part of it between slashes, ends in ".lock".
    expect(memberBranch('Refunds', 'notes.lock')).toBe('constellation/refunds/notes-lock');
    expect(landingBranch('Fix yarn.lock')).toBe('constellation/fix-yarn-lock/landing');
    for (const name of ['notes.lock', 'a.LOCK', '.lock', 'x..lock', 'landing', 'ok']) {
      expect(BranchName.safeParse(memberBranch(name, name)).success, name).toBe(true);
      expect(BranchName.safeParse(landingBranch(name)).success, name).toBe(true);
    }
  });

  it('refuses what git refuses in a part of a branch name', () => {
    for (const ok of ['main', 'feature/login', 'constellation/a.b/landing', 'v1.2', 'a/b.locked']) {
      expect(BranchName.safeParse(ok).success, ok).toBe(true);
    }
    // Letters of any script, as git takes them (#579), accents composed or not.
    for (const ok of ['développement', 'feature/café', 'разработка', '功能/登录', 'Café']) {
      expect(BranchName.safeParse(ok).success, ok).toBe(true);
    }
    // Never a space, a control, a quote, or a symbol, of any script.
    for (const bad of ['a b', 'a​b', '—x', 'a“b', '-разработка']) {
      expect(BranchName.safeParse(bad).success, bad).toBe(false);
    }
    for (const bad of [
      '-x',
      'a..b',
      'a//b',
      'a/',
      'a.',
      'a.lock',
      'a.lock/b',
      'a/.b',
      '.a',
      'a b',
      'a@{1}',
    ]) {
      expect(BranchName.safeParse(bad).success, bad).toBe(false);
    }
  });

  it("keeps a flight's worktree branch to a branch name, since it is read back from disk", () => {
    const worktree = { repo: 'C:\\r', path: 'C:\\.flights\\r\\a', branch: 'feature/a' };
    expect(FlightWorktree.safeParse(worktree).success).toBe(true);
    expect(FlightWorktree.safeParse({ ...worktree, branch: '--upload-pack=x' }).success).toBe(
      false,
    );
  });
});

describe('capFiles', () => {
  it('cuts a file list to what the protocol carries', () => {
    const files = capFiles([...Array.from({ length: MAX_TOUCHED + 1 }, () => 'a'), 'b']);
    expect(files).toHaveLength(MAX_TOUCHED);
    expect(capFiles(['x'.repeat(2000)])[0]).toHaveLength(1024);
  });
});

const c1 = { id: 'c1' };
const c2 = { id: 'c2' };

describe('overlapsMemo (#421)', () => {
  it('works the overlaps out again only when edited files or a tree changed', () => {
    const overlapsOf = overlapsMemo();
    const shop = 'D:\\shop';
    const list = (bTouched: string[], status = 'working') => [
      { id: 'a', cwd: shop, touched: ['x.ts'], status },
      { id: 'b', cwd: shop, touched: bTouched, status },
    ];
    const first = overlapsOf(list(['x.ts']));
    expect(first.get('a')).toEqual([{ file: 'x.ts', with: ['b'] }]);
    // A new list, new objects, the same files: the same answer, not worked out again.
    expect(overlapsOf(list(['x.ts'], 'done'))).toBe(first);
    const next = overlapsOf(list(['y.ts']));
    expect(next).not.toBe(first);
    expect(next.size).toBe(0);
  });
});

describe('constellationOverlaps', () => {
  it('warns flights in no mission that edit the same file in one folder or worktree (#346)', () => {
    const shop = 'D:\\Work Repos\\shop';
    const flights = [
      { id: 'a', cwd: shop, touched: ['src/app.ts', 'README.md'] },
      // The same folder, written another way.
      { id: 'b', cwd: 'd:\\work repos\\SHOP\\', touched: ['src\\App.ts'] },
      // Its own worktree: its copy of src/app.ts is not theirs.
      { id: 'c', cwd: shop, worktree: { path: 'D:\\.flights\\shop\\c' }, touched: ['src/app.ts'] },
      // Another folder.
      { id: 'd', cwd: 'D:\\other', touched: ['src/app.ts'] },
      // Never counted: the Assistant and the sign-in.
      { id: 'helper', cwd: shop, role: 'assistant', touched: ['src/app.ts'] },
      { id: 'login', cwd: shop, signIn: true, touched: ['src/app.ts'] },
    ];
    const out = constellationOverlaps(flights);
    expect(out.get('a')).toEqual([{ file: 'src/app.ts', with: ['b'] }]);
    expect(out.get('b')).toEqual([{ file: 'src\\App.ts', with: ['a'] }]);
    expect([...out.keys()].sort()).toEqual(['a', 'b']);
  });

  it("warns worktree flights of one repo, and a flight at that repo's root, that edit one file (#440)", () => {
    const shop = 'D:\\Work Repos\\shop';
    const tree = (name: string) => ({ path: `D:\\.flights\\shop\\${name}`, repo: shop });
    const out = constellationOverlaps([
      {
        id: 'issue-1',
        cwd: tree('issue-1').path,
        worktree: tree('issue-1'),
        touched: ['src/a.ts'],
      },
      {
        id: 'issue-2',
        cwd: tree('issue-2').path,
        worktree: tree('issue-2'),
        touched: ['SRC\\A.ts'],
      },
      // In the main checkout, written another way.
      { id: 'main', cwd: 'd:\\work repos\\SHOP\\', touched: ['src/a.ts', 'b.ts'] },
      // A subfolder of the repo: its paths are relative to that folder, so it is not compared.
      { id: 'sub', cwd: `${shop}\\src`, touched: ['src/a.ts'] },
      // Another repo's worktree.
      {
        id: 'other',
        cwd: 'D:\\.flights\\blog\\x',
        worktree: { path: 'D:\\.flights\\blog\\x', repo: 'D:\\blog' },
        touched: ['src/a.ts'],
      },
    ]);
    expect(out.get('issue-1')).toEqual([{ file: 'src/a.ts', with: ['issue-2', 'main'] }]);
    expect(out.get('main')).toEqual([{ file: 'src/a.ts', with: ['issue-1', 'issue-2'] }]);
    expect([...out.keys()].sort()).toEqual(['issue-1', 'issue-2', 'main']);
  });

  it('finds files two members of one constellation both edited, ignoring case and slashes', () => {
    const map = constellationOverlaps([
      { id: 'api', constellation: c1, touched: ['src/Refund.ts', 'README.md', 'src/api.ts'] },
      { id: 'web', constellation: c1, touched: ['src\\refund.ts', 'web/form.tsx', 'README.md'] },
      { id: 'docs', constellation: c1, touched: ['README.md'] },
      { id: 'other', constellation: c2, touched: ['src/api.ts'] },
      { id: 'loose', touched: ['README.md'] },
    ]);
    expect(map.get('api')).toEqual([
      { file: 'src/Refund.ts', with: ['web'] },
      { file: 'README.md', with: ['web', 'docs'] },
    ]);
    expect(map.get('docs')).toEqual([{ file: 'README.md', with: ['api', 'web'] }]);
    expect(map.has('other')).toBe(false);
    expect(map.has('loose')).toBe(false);
  });

  it('does not count a file a member edited twice as an overlap with itself', () => {
    const map = constellationOverlaps([
      { id: 'api', constellation: c1, touched: ['a.ts', 'A.ts'] },
      { id: 'web', constellation: c1, touched: [] },
    ]);
    expect(map.size).toBe(0);
  });
});
