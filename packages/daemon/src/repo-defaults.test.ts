import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MAX_REPO_DEFAULTS, RepoDefaults } from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RequestError } from './errors.js';
import { GitService, type RunGit } from './git.js';
import { SettingsStore } from './layouts.js';
import {
  canonicalRepo,
  defaultsFor,
  RepoDefaultsStore,
  salvageRepoDefaults,
  worktreeRootFor,
} from './repo-defaults.js';

const SHOP = 'D:\\Work Repos\\Shop';

describe('canonicalRepo', () => {
  it("keys a folder by its repo's root, and nothing outside a repo", async () => {
    const run: RunGit = async (cwd) => {
      if (cwd.startsWith(SHOP)) return `${SHOP}\n`;
      throw new Error('fatal: not a git repository');
    };
    const git = new GitService(run);
    expect(await canonicalRepo(git, path.join(SHOP, 'src', 'cart'))).toBe(SHOP);
    expect(await canonicalRepo(git, SHOP)).toBe(SHOP);
    expect(await canonicalRepo(git, 'D:\\Downloads')).toBeNull();
  });
});

describe('RepoDefaultsStore', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'fd repo defaults '));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('keeps one entry per repo, replaced as a whole, and drops one that sets nothing', async () => {
    const store = new RepoDefaultsStore(null);
    expect(await store.forRepo(SHOP)).toBeNull();
    await store.set(SHOP, { base: 'develop', testCommand: 'pnpm test', cap: 3 });
    expect(await store.forRepo(SHOP)).toEqual({
      base: 'develop',
      testCommand: 'pnpm test',
      cap: 3,
    });
    await store.set(SHOP, { mode: 'acceptEdits' });
    expect(await store.list()).toEqual([{ repo: SHOP, mode: 'acceptEdits' }]);
    expect(await store.set(SHOP, {})).toEqual([]);
    expect(await store.forRepo(SHOP)).toBeNull();
  });

  it.runIf(process.platform === 'win32')(
    'finds a repo however its path is spelled: any case, a trailing slash, either slash',
    async () => {
      const store = new RepoDefaultsStore(null);
      await store.set(SHOP, { base: 'develop' });
      for (const spelled of [
        'd:\\work repos\\shop',
        'D:\\WORK REPOS\\SHOP\\',
        'D:/Work Repos/Shop',
      ]) {
        expect(await store.forRepo(spelled), spelled).toEqual({ base: 'develop' });
      }
      // Set again in another case: still one entry, under the spelling it was first saved with.
      await store.set('d:\\work repos\\shop', { base: 'main' });
      expect(await store.list()).toEqual([{ repo: SHOP, base: 'main' }]);
      await store.remove('D:\\WORK REPOS\\SHOP');
      expect(await store.list()).toEqual([]);
    },
  );

  it('keeps at most MAX_REPO_DEFAULTS repos, and still changes those it has', async () => {
    const store = new RepoDefaultsStore(null);
    for (let i = 0; i < MAX_REPO_DEFAULTS; i++) await store.set(`D:\\repos\\r${i}`, { cap: 2 });
    await expect(store.set('D:\\repos\\one more', { cap: 2 })).rejects.toBeInstanceOf(RequestError);
    await store.set('D:\\repos\\r0', { cap: 5 });
    expect(await store.forRepo('D:\\repos\\r0')).toEqual({ cap: 5 });
    expect(await store.list()).toHaveLength(MAX_REPO_DEFAULTS);
  });

  it('refuses fields past their limits', () => {
    expect(RepoDefaults.safeParse({ instructions: 'x'.repeat(4000) }).success).toBe(true);
    for (const bad of [
      { instructions: 'x'.repeat(4001) },
      { cap: 0 },
      { cap: 13 },
      { mode: 'bypassPermissions' },
      { worktreeRoot: 'relative\\wt' },
      { base: '-delete' },
      { testCommand: '' },
      { other: 1 },
    ]) {
      expect(RepoDefaults.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('saves to repo-defaults.json and reads it back in a new store', async () => {
    const file = path.join(dir, 'repo-defaults.json');
    const first = new RepoDefaultsStore(file);
    await first.set(SHOP, { base: 'develop', instructions: 'Keep the public API stable.' });
    await first.settled();
    const again = new RepoDefaultsStore(file);
    expect(await again.forRepo(SHOP)).toEqual({
      base: 'develop',
      instructions: 'Keep the public API stable.',
    });
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
      repos: [{ base: 'develop', instructions: 'Keep the public API stable.', repo: SHOP }],
    });
  });

  it('keeps a repo whose entry has a field a newer build wrote (#621)', async () => {
    const file = path.join(dir, 'repo-defaults.json');
    const root = 'E:\\trees';
    await writeFile(
      file,
      JSON.stringify({ repos: [{ repo: SHOP, worktreeRoot: root, futureSetting: true }] }),
    );
    expect(await new RepoDefaultsStore(file).forRepo(SHOP)).toEqual({ worktreeRoot: root });
  });

  it('holds what it read: a file written behind its back changes nothing while it runs', async () => {
    const file = path.join(dir, 'repo-defaults.json');
    const store = new RepoDefaultsStore(file);
    await store.set(SHOP, { mode: 'manual' });
    await store.settled();
    await writeFile(file, JSON.stringify({ repos: [{ repo: SHOP, mode: 'auto' }] }));
    expect(await store.forRepo(SHOP)).toEqual({ mode: 'manual' });
    // A change through the store still goes through.
    await store.set(SHOP, { mode: 'plan' });
    expect(await store.forRepo(SHOP)).toEqual({ mode: 'plan' });
  });

  it('keeps the valid entries of a file that does not match its schema', async () => {
    const file = path.join(dir, 'repo-defaults.json');
    await writeFile(
      file,
      JSON.stringify({
        repos: [
          { repo: SHOP, cap: 2 },
          { repo: 'relative', cap: 2 },
        ],
      }),
    );
    expect(await new RepoDefaultsStore(file).list()).toEqual([{ repo: SHOP, cap: 2 }]);
    expect(
      salvageRepoDefaults({ repos: [{ repo: SHOP, cap: 2 }, { repo: SHOP, cap: 3 }, null] }),
    ).toEqual({ repos: [{ repo: SHOP, cap: 2 }] });
  });
});

describe('worktreeRootFor', () => {
  it("takes the repo's own folder first, then Settings', then none", async () => {
    const settings = new SettingsStore(null);
    const repoDefaults = new RepoDefaultsStore(null);
    expect(await worktreeRootFor({ settings, repoDefaults }, SHOP)).toBeUndefined();
    await settings.put({ worktreeRoot: 'E:\\Flights' });
    expect(await worktreeRootFor({ settings, repoDefaults }, SHOP)).toBe('E:\\Flights');
    expect(await worktreeRootFor({ settings }, SHOP)).toBe('E:\\Flights');
    await repoDefaults.set(SHOP, { worktreeRoot: 'F:\\Shop Trees' });
    expect(await worktreeRootFor({ settings, repoDefaults }, SHOP)).toBe('F:\\Shop Trees');
    expect(await worktreeRootFor({ settings, repoDefaults }, 'D:\\Other')).toBe('E:\\Flights');
  });

  it('counts a store that cannot be read as none', async () => {
    const busy = async () => Promise.reject(new Error('busy'));
    const broken = { forRepo: busy, list: busy };
    const errors: unknown[] = [];
    const log = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      expect(await defaultsFor({ repoDefaults: broken }, SHOP)).toEqual({});
    } finally {
      console.error = log;
    }
    expect(errors).toHaveLength(1);
  });
});
