import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FlightInfo, HookPayload } from '@fd/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runGit } from './git.js';
import { LandingWatch, parseCommitLines, wireLandingWatch } from './landing-watch.js';
import { MissionService } from './missions.js';

const ID = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
let repo: string;
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd: repo,
    encoding: 'utf8',
  });
const commit = (file: string, message: string) => {
  writeFileSync(path.join(repo, file), `${message}\n`);
  git('add', '-A');
  git('commit', '-q', '-m', message);
};

beforeAll(() => {
  repo = mkdtempSync(path.join(os.tmpdir(), 'fd landing '));
  git('init', '-q', '-b', 'main');
  commit('a.txt', 'first');
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

describe('parseCommitLines', () => {
  it('reads git log lines oldest first', () => {
    expect(parseCommitLines('b2 Second\n\na1 First\n')).toEqual(['a1 First', 'b2 Second']);
  });
});

describe('LandingWatch', () => {
  it('logs each new commit on the Director branch, the Director’s own line only', async () => {
    const missions = new MissionService(null, null);
    await missions.add({
      id: ID,
      name: 'Refunds',
      goal: 'g',
      repo,
      base: 'main',
      args: [],
      cap: 6,
      plan: null,
      approved: true,
      owners: [],
      createdAt: 0,
      landedAt: null,
    });
    const watch = new LandingWatch(missions, runGit, 0);
    // No branch yet: nothing to log.
    await watch.check(ID);
    git('branch', 'constellation/refunds/landing');
    git('branch', 'constellation/refunds/api');
    git('checkout', '-q', 'constellation/refunds/api');
    commit('api.txt', 'api work');
    git('checkout', '-q', 'constellation/refunds/landing');
    git('merge', '-q', '--no-ff', '-m', 'Merge api', 'constellation/refunds/api');
    git('checkout', '-q', 'main');
    await watch.check(ID);
    await watch.check(ID);
    const lines = (await missions.readLog(ID)).map((e) => [
      e.kind,
      e.text.replace(/[0-9a-f]{7,} /, ''),
    ]);
    expect(lines).toEqual([['git', 'Your branch: Merge api']]);
    watch.dispose();
    // After a restart the watch starts from where the branch is: nothing is logged twice.
    const restarted = new LandingWatch(missions, runGit, 0);
    await restarted.prime();
    await restarted.check(ID);
    expect(await missions.readLog(ID)).toHaveLength(1);
  });
});

describe('LandingWatch looks (#491)', () => {
  const mission = (id: string, name: string) => ({
    id,
    name,
    goal: 'g',
    repo,
    base: 'main',
    args: [],
    cap: 6,
    plan: null,
    approved: true,
    owners: [],
    createdAt: 0,
    landedAt: null,
  });

  it('logs the commits again after a git log that failed', async () => {
    const id = '6f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    const missions = new MissionService(null, null);
    await missions.add(mission(id, 'Retry'));
    git('checkout', '-q', '-b', 'constellation/retry/landing');
    commit('retry.txt', 'retry work');
    git('checkout', '-q', 'main');
    let fail = true;
    const flaky: typeof runGit = (cwd, args) => {
      if (args[0] === 'log' && fail) {
        fail = false;
        return Promise.reject(new Error('index.lock exists'));
      }
      return runGit(cwd, args);
    };
    const watch = new LandingWatch(missions, flaky, 0);
    await expect(watch.check(id)).rejects.toThrow('index.lock');
    await watch.check(id);
    expect((await missions.readLog(id)).map((e) => e.text.replace(/[0-9a-f]{7,} /, ''))).toEqual([
      'Your branch: retry work',
    ]);
    watch.dispose();
  });

  it('logs each commit once when looks overlap', async () => {
    const id = '7f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    const missions = new MissionService(null, null);
    await missions.add(mission(id, 'Overlap'));
    git('checkout', '-q', '-b', 'constellation/overlap/landing');
    commit('overlap.txt', 'overlap work');
    git('checkout', '-q', 'main');
    const watch = new LandingWatch(missions, runGit, 0);
    await Promise.all([watch.check(id), watch.check(id), watch.check(id)]);
    expect(await missions.readLog(id)).toHaveLength(1);
    watch.dispose();
  });
});

describe('LandingWatch priming (#400)', () => {
  it('lets the daemon go on while it primes, and a look waits for it', async () => {
    const missions = new MissionService(null, null);
    const record = {
      name: 'Refunds',
      goal: 'g',
      repo: 'C:\\Work Repos\\shop',
      base: 'main',
      args: [],
      cap: 6,
      plan: null,
      approved: true,
      owners: [],
      createdAt: 0,
      landedAt: null,
    };
    await missions.add({ ...record, id: ID });
    let answer: () => void = () => {};
    const asked: string[] = [];
    const run = async (_cwd: string, args: string[]) => {
      asked.push(args[0] as string);
      if (args[0] === 'rev-parse' && asked.length === 1) {
        await new Promise<void>((r) => (answer = r));
      }
      return args[0] === 'rev-parse' ? 'abc1234\n' : 'abc1234 Merge api\n';
    };
    const watch = new LandingWatch(missions, run, 0);
    const priming = watch.prime();
    const looked = watch.check(ID);
    await Promise.resolve();
    // The look has not gone ahead of the priming.
    expect(asked).toEqual(['rev-parse']);
    answer();
    await priming;
    await looked;
    // Primed at abc1234, the look finds nothing new: no commit is logged twice.
    expect(asked).toEqual(['rev-parse', 'rev-parse']);
    expect(await missions.readLog(ID)).toEqual([]);
    watch.dispose();
  });
});

describe('wireLandingWatch', () => {
  it("looks at the Director's branch after either shell tool, and at the end of a turn", () => {
    let listener: (flightId: string, payload: HookPayload) => void = () => {};
    const director = {
      id: 'd1',
      role: 'director',
      constellation: { id: 'm1', name: 'M' },
    } as FlightInfo;
    const scheduled: string[] = [];
    const onHook = (l: typeof listener) => {
      listener = l;
    };
    wireLandingWatch({ onHook, find: (id) => (id === director.id ? director : undefined) }, {
      schedule: (id: string) => void scheduled.push(id),
    } as unknown as LandingWatch);
    const hook = (payload: Partial<HookPayload>) =>
      listener('d1', { session_id: 's', ...payload } as HookPayload);
    hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash' });
    hook({ hook_event_name: 'PostToolUse', tool_name: 'PowerShell' });
    hook({ hook_event_name: 'PostToolUse', tool_name: 'Edit' });
    hook({ hook_event_name: 'Stop' });
    expect(scheduled).toEqual(['m1', 'm1', 'm1']);
  });
});
