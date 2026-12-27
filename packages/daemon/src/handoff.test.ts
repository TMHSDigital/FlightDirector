import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FlightInfo, GitSummary } from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startExitedAgain } from './flight-start.js';
import { FlightRegistry, type PtyLike } from './flights.js';
import { GitService } from './git.js';
import { handOff, handoffDraft, handoffPrompt } from './handoff.js';
import { RecentStore } from './recent.js';
import { RepoDefaultsStore } from './repo-defaults.js';
import { WorktreeRepoStore, WorktreeService } from './worktrees.js';

const commit = (short: string, subject: string) => ({
  sha: short.padEnd(40, '0'),
  short,
  author: 'Test',
  time: 1,
  subject,
});
const summary = (more: Partial<GitSummary> = {}): GitSummary => ({
  root: 'C:\\Work Repos\\shop',
  status: {
    branch: 'flight/cart',
    detached: false,
    upstream: null,
    ahead: 0,
    behind: 0,
    staged: [{ path: 'a.ts', kind: 'modified' }],
    unstaged: [
      { path: 'a.ts', kind: 'modified' },
      { path: 'b c.ts', kind: 'added' },
    ],
  },
  base: 'origin/main',
  commits: [commit('bbb', 'second'), commit('aaa', 'first')],
  ahead: true,
  mergeBase: 'x',
  branchFiles: [],
  totals: { staged: 1, unstaged: 2, branchFiles: 0 },
  ...more,
});

describe('the first prompt of a handoff (#508)', () => {
  const flight = { cwd: 'C:\\Work Repos\\shop', name: 'cart', issue: 12, touched: ['a.ts'] };

  it('says where the work stands: branch, commits, changes, files, and the last message', () => {
    const text = handoffPrompt(flight, summary(), 'Done with step 1.\n\nNext: step 2.', 'same');
    expect(text).toContain('earlier Claude Code session ("cart") in this folder');
    expect(text).toContain('GitHub issue #12');
    expect(text).toContain('Branch: flight/cart, 2 commits ahead of origin/main.');
    expect(text).toContain('Its commits, newest first:\n- bbb second\n- aaa first');
    expect(text).toContain('Uncommitted changes:\n- a.ts (modified)\n- b c.ts (added)');
    expect(text).toContain('Files it edited:\n- a.ts');
    expect(text).toContain('> Done with step 1.\n>\n> Next: step 2.');
    expect(text).toMatch(/wait for my go-ahead\.$/);
  });

  it('tells a new worktree that the uncommitted changes are not in it', () => {
    const text = handoffPrompt(flight, summary(), undefined, 'worktree');
    expect(text).toContain('new worktree cut from its last commit');
    expect(text).toContain(
      'Uncommitted changes left in C:\\Work Repos\\shop, not in this worktree:',
    );
    expect(text).not.toContain('Its last message');
  });

  it('works outside a repo, and lists no more than a prompt should hold', () => {
    const plain = handoffPrompt(
      { cwd: 'C:\\x', name: null, summary: 'All set.' },
      null,
      '',
      'same',
    );
    expect(plain).not.toMatch(/Branch|commits/);
    expect(plain).toContain('> All set.');
    const many = Array.from({ length: 50 }, (_, i) => commit(`c${i}`, 'x'));
    const text = handoffPrompt(flight, summary({ commits: many }), '', 'same');
    expect(text).toContain('- and 30 more');
    expect(text).not.toContain('- c20 ');
  });
});

describe('handing a flight off (#508)', () => {
  let dir: string;
  let repo: string;
  let spawned: { cwd: string; args: string[] }[];
  /** Whether a killed terminal exits; one that hangs does not. */
  let exits: boolean;
  let services: Parameters<typeof handOff>[0];
  let registry: FlightRegistry;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd,
      encoding: 'utf8',
    }).trim();

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'fd handoff '));
    repo = path.join(dir, 'My Repo');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(repo, 'README.md'), 'hi\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'first');
    spawned = [];
    exits = true;
    registry = new FlightRegistry(({ cwd, args }) => {
      spawned.push({ cwd, args });
      let onExit: ((e: { exitCode: number }) => void) | undefined;
      const pty: PtyLike = {
        pid: 1,
        onData: () => ({ dispose: () => {} }),
        onExit: (fn) => {
          onExit = fn;
          return { dispose: () => {} };
        },
        write: () => {},
        resize: () => {},
        kill: () => {
          if (exits) setTimeout(() => onExit?.({ exitCode: 1 }), 5);
        },
      };
      return pty;
    });
    const gitService = new GitService();
    services = {
      registry,
      git: gitService,
      worktrees: new WorktreeService(gitService),
      worktreeRepos: new WorktreeRepoStore(null),
      recent: new RecentStore(null),
      repoDefaults: new RepoDefaultsStore(null),
      settings: { get: async () => ({}) },
    } as unknown as typeof services;
  });
  afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));

  const start = (more: Partial<FlightInfo> = {}) =>
    registry.create(repo, { args: ['--model', 'opus'], name: 'cart', ...more } as never);

  it('stops the old flight, keeps it in the list, and starts a fresh one in its folder', async () => {
    const old = start();
    const next = await handOff(services, old.id, { prompt: 'Go on', name: 'cart 2' });
    expect(registry.info(old.id).exit).not.toBeNull();
    expect(registry.info(old.id).stopped).toBe(true);
    expect(next).toMatchObject({ cwd: repo, name: 'cart 2', promptPending: true });
    // The same flags, and never the old conversation.
    expect(spawned[1]).toEqual({ cwd: repo, args: ['--model', 'opus'] });
  });

  it('starts nothing when the old flight does not stop', async () => {
    exits = false;
    const old = start();
    await expect(
      handOff(services, old.id, { prompt: 'Go on', name: 'cart 2' }, 60),
    ).rejects.toThrow(/did not stop in time/);
    expect(spawned).toHaveLength(1);
  });

  it('leaves the old flight running when the new one gets a worktree, cut from its last commit', async () => {
    const tree = path.join(dir, 'cart');
    git(repo, 'worktree', 'add', '-q', '-b', 'flight/cart', tree);
    writeFileSync(path.join(tree, 'cart.ts'), 'x\n');
    git(tree, 'add', '.');
    git(tree, 'commit', '-q', '-m', 'the cart');
    const old = registry.create(tree, {
      name: 'cart',
      worktree: { repo, path: tree, branch: 'flight/cart', base: 'main' },
    });
    const draft = await handoffDraft(services, old.id);
    expect(draft.uncommitted).toBe(0);
    expect(draft.worktree).toContain('the cart');
    const next = await handOff(services, old.id, {
      prompt: 'Go on',
      name: 'cart 2',
      branch: 'flight/cart-2',
    });
    expect(registry.info(old.id).exit).toBeNull();
    // Beside the repo as any launch worktree, not beside the old flight's.
    expect(next.worktree?.path).toBe(path.join(dir, '.flights', 'My Repo', 'cart 2'));
    expect(git(next.cwd, 'rev-parse', 'HEAD')).toBe(git(tree, 'rev-parse', 'HEAD'));
    expect(git(next.cwd, 'branch', '--show-current')).toBe('flight/cart-2');
    // A branch that is there already would be checked out without the old flight's commits.
    await expect(
      handOff(services, old.id, { prompt: 'Go on', name: 'cart 3', branch: 'main' }),
    ).rejects.toThrow(/already exists/);
  });

  it('will not resume the old flight in a worktree the new one runs in', async () => {
    const tree = path.join(dir, 'cart');
    git(repo, 'worktree', 'add', '-q', '-b', 'flight/cart', tree);
    const old = registry.create(tree, {
      name: 'cart',
      worktree: { repo, path: tree, branch: 'flight/cart' },
    });
    const next = await handOff(services, old.id, { prompt: 'Go on', name: 'cart 2' });
    // The worktree goes on with the new flight, so its row can remove it later.
    expect(next.worktree?.path).toBe(tree);
    await expect(startExitedAgain(services, old.id)).rejects.toThrow(/cart 2 is running/);
    registry.stop(next.id);
    await expect.poll(() => registry.info(next.id).exit).not.toBeNull();
    expect((await startExitedAgain(services, old.id)).cwd).toBe(tree);
  });

  it('starts a flight that cannot be woken again in its place, with the kept prompt (#641)', async () => {
    const old = registry.create(repo, { name: 'cart' });
    const hook = (payload: object) =>
      registry.hook(old.id, {
        ...payload,
        session_id: 'deadbeef-0000-4000-8000-000000000001',
      } as never);
    hook({ hook_event_name: 'UserPromptSubmit', prompt: 'x' });
    hook({ hook_event_name: 'Stop', last_assistant_message: 'Done.' });
    registry.sleep(old.id);
    await expect(startExitedAgain(services, old.id, 'restart')).rejects.toThrow(/Wake the flight/);
    registry.promptFlights([old.id], 'run the tests');
    // Its program ends a moment after it is told to.
    await new Promise((resolve) => setTimeout(resolve, 50));
    vi.spyOn(registry, 'info').mockImplementationOnce((id) => ({
      ...(registry.find(id) as FlightInfo),
      wakeFailed: 'its conversation is gone',
    }));
    const next = await startExitedAgain(services, old.id, 'restart');
    expect(next).toMatchObject({ name: 'cart', promptPending: true, cwd: repo });
    await expect.poll(() => registry.find(old.id)?.exit).not.toBeNull();
  });

  it("refuses the Assistant, a mission's flight, and the sign-in, before anything stops", async () => {
    const own = [
      start({ role: 'assistant' }),
      start({
        constellation: { id: '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b', name: 'Refunds' },
      }),
      registry.create(repo, { signIn: true }),
    ];
    for (const f of own) {
      await expect(handoffDraft(services, f.id)).rejects.toThrow(/your own flights/);
      await expect(handOff(services, f.id, { prompt: 'x', name: 'y' })).rejects.toThrow(
        /your own flights/,
      );
      expect(registry.info(f.id).exit).toBeNull();
    }
  });

  it("quotes Claude's whole last message, not only its first line", async () => {
    const old = start();
    registry.hook(old.id, {
      hook_event_name: 'Stop',
      last_assistant_message: 'Step 1 is done.\nStep 2 is next.',
    });
    expect((await handoffDraft(services, old.id)).same).toContain('> Step 2 is next.');
  });
});
