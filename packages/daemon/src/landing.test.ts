import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FlightInfo, FlightRecord } from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CrewState, type DirectorServices } from './director.js';
import { UnknownFlightError } from './flights.js';
import { execGit, type GitExec, GitService } from './git.js';
import { LandingService } from './landing.js';
import { abandonMission, cleanupMission, wireMissionCleanup } from './mission-cleanup.js';
import { type MissionRecord, MissionService, whyKeepMission } from './missions.js';
import { samePath } from './path-list.js';
import { WorktreeService, worktreePath } from './worktrees.js';

// Each test here runs many real git commands (worktrees, merges, landings). On a busy machine,
// several pnpm verify runs at once (as a mission's members run), they take well past the 30
// second default set in vitest.config.ts, so this file alone allows more (#472).
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const ID = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
let base: string;
let repo: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
const commit = (cwd: string, file: string, text: string) => {
  writeFileSync(path.join(cwd, file), `${text}\n`);
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', text);
};

const mission: MissionRecord = {
  id: ID,
  name: 'Refunds',
  goal: 'g',
  repo: '',
  base: 'main',
  args: [],
  cap: 6,
  plan: {
    summary: '',
    members: [
      { name: 'api', task: 't', owns: [] },
      { name: 'web', task: 't', owns: [] },
    ],
  },
  approved: true,
  owners: [],
  createdAt: 0,
  landedAt: null,
};

const flight = (id: string, over: Partial<FlightInfo>): FlightInfo => ({
  id,
  cwd: repo,
  args: [],
  pid: 1,
  exit: { exitCode: 0 },
  status: 'exited',
  statusSince: 0,
  sessionId: null,
  hasConversation: false,
  muted: false,
  notice: null,
  name: id,
  color: '#4e94ce',
  worktree: null,
  stopped: false,
  crashSeen: false,
  hooksMissing: false,
  promptPending: false,
  constellation: { id: ID, name: 'Refunds' },
  ...over,
});

// main, with the Director's branch (landing) in its own worktree, and api merged into it.
let director: string;
beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'fd landing svc '));
  repo = path.join(base, 'shop');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  commit(repo, 'a.txt', 'first');
  git(repo, 'branch', 'constellation/refunds/api');
  director = path.join(base, 'director');
  git(repo, 'worktree', 'add', '-q', '-b', 'constellation/refunds/landing', director, 'main');
  const api = path.join(base, 'api');
  git(repo, 'worktree', 'add', '-q', api, 'constellation/refunds/api');
  commit(api, 'api.txt', 'api work');
  git(director, 'merge', '-q', '--no-ff', '-m', 'Merge api', 'constellation/refunds/api');
  git(repo, 'worktree', 'remove', api);
});
// git may still hold the folder for a moment after a test that timed out on a busy machine.
afterEach(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const m = () => ({ ...mission, repo });
const crew = () => [
  flight('dir', {
    role: 'director',
    worktree: { repo, path: director, branch: 'constellation/refunds/landing' },
  }),
  flight('api', {}),
];

/** Start a rebase in the main folder that stops at its exec step (git says so on stderr). */
const stopRebase = () =>
  expect(() =>
    execFileSync('git', ['rebase', '-q', '-x', 'exit 1', 'HEAD~1'], { cwd: repo, stdio: 'pipe' }),
  ).toThrow();

describe('LandingService', () => {
  it('fast-forwards a clean checkout of the base to the Director branch', async () => {
    const out = await new LandingService().land(m(), crew());
    expect(out).toEqual({ landed: true, commits: 2, base: 'main', how: 'checkout' });
    expect(git(repo, 'rev-parse', 'main')).toBe(
      git(repo, 'rev-parse', 'constellation/refunds/landing'),
    );
    expect(readFileSync(path.join(repo, 'api.txt'), 'utf8')).toBe('api work\n');
    const branches = await new LandingService().deleteBranches(m(), ['api']);
    // The landing branch is still checked out in the Director's worktree, so git keeps it.
    expect(branches.deleted).toEqual(['constellation/refunds/api']);
    expect(branches.kept[0]).toMatch(/^constellation\/refunds\/landing/);
  });

  it('lands past an untracked file in the checkout, which a fast-forward never touches', async () => {
    writeFileSync(path.join(repo, 'scratch.txt'), 'notes\n');
    expect(await new LandingService().land(m(), crew())).toMatchObject({ landed: true });
    expect(readFileSync(path.join(repo, 'scratch.txt'), 'utf8')).toBe('notes\n');
  });

  it('leaves it to git when an untracked file is in the way', async () => {
    writeFileSync(path.join(repo, 'api.txt'), 'mine, never added\n');
    const before = git(repo, 'rev-parse', 'main');
    expect(await new LandingService().land(m(), crew())).toMatchObject({
      landed: false,
      reason: expect.stringMatching(/main could not be moved/),
    });
    expect(git(repo, 'rev-parse', 'main')).toBe(before);
    expect(readFileSync(path.join(repo, 'api.txt'), 'utf8')).toBe('mine, never added\n');
  });

  it('never touches a checkout with uncommitted changes', async () => {
    writeFileSync(path.join(repo, 'a.txt'), 'mine\n');
    const before = git(repo, 'rev-parse', 'main');
    const out = await new LandingService().land(m(), crew());
    expect(out).toMatchObject({
      landed: false,
      reason: expect.stringMatching(/uncommitted changes \(a\.txt\)/),
    });
    expect(git(repo, 'rev-parse', 'main')).toBe(before);
    expect(readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('mine\n');
  });

  it('refuses a base that moved on, an unmerged member, busy members, and its own changes', async () => {
    const svc = new LandingService();
    commit(repo, 'b.txt', 'main moved');
    expect(await svc.land(m(), crew())).toMatchObject({
      reason: expect.stringMatching(/^main has moved on/),
    });
    git(director, 'merge', '-q', '-m', 'Merge main', 'main');

    git(repo, 'branch', 'constellation/refunds/web');
    const web = path.join(base, 'web');
    git(repo, 'worktree', 'add', '-q', web, 'constellation/refunds/web');
    commit(web, 'web.txt', 'web work');
    expect(await svc.land(m(), crew())).toMatchObject({
      reason: expect.stringMatching(/^Not merged into your branch yet: web/),
    });
    // A member the user stopped still holds landing back: its work was not left out on purpose.
    const stopped = [...crew(), flight('web', { stopped: true })];
    expect(await svc.land(m(), stopped)).toMatchObject({
      reason: expect.stringMatching(/^Not merged into your branch yet: web/),
    });
    // Nor does a flight of it the Director stopped earlier count for the one stopped since.
    expect(await svc.land({ ...m(), directorStopped: ['web-1'] }, stopped)).toMatchObject({
      reason: expect.stringMatching(/^Not merged into your branch yet: web/),
    });
    // A member the Director stopped on purpose (stop_member) does not.
    const left = { ...m(), directorStopped: ['web'] };
    expect(
      await svc.land(left, [...stopped, flight('x', { exit: null, status: 'working' })]),
    ).toMatchObject({
      reason: expect.stringMatching(/still working/),
    });
    // Nor while a member resumed after a cut-off turn has not finished it, idle as it looks (#612).
    expect(
      await svc.land(left, [
        ...stopped,
        flight('x', { exit: null, status: 'idle', interrupted: true }),
      ]),
    ).toMatchObject({
      reason: expect.stringMatching(/^x was cut off in the middle of a turn/),
    });
    writeFileSync(path.join(director, 'wip.txt'), 'wip\n');
    expect(await svc.land(left, stopped)).toMatchObject({
      reason: expect.stringMatching(/^You have uncommitted changes \(wip\.txt\)/),
    });
    rmSync(path.join(director, 'wip.txt'));
    expect(await svc.land(left, stopped)).toMatchObject({ landed: true, commits: 3 });
  });

  it('holds back for a started member the plan no longer names', async () => {
    // docs started under an earlier plan; the Director then proposed one without it.
    git(repo, 'branch', 'constellation/refunds/docs');
    const docs = path.join(base, 'docs');
    git(repo, 'worktree', 'add', '-q', docs, 'constellation/refunds/docs');
    commit(docs, 'docs.txt', 'docs work');
    const svc = new LandingService();
    const before = git(repo, 'rev-parse', 'main');
    expect(await svc.land(m(), [...crew(), flight('docs', {})])).toMatchObject({
      landed: false,
      reason: expect.stringMatching(/^Not merged into your branch yet: docs/),
    });
    expect(git(repo, 'rev-parse', 'main')).toBe(before);
    expect(
      await svc.land({ ...m(), directorStopped: ['docs'] }, [
        ...crew(),
        flight('docs', { stopped: true }),
      ]),
    ).toMatchObject({ landed: true });
  });

  it('sees a member the plan no longer names once its row is closed, from git (#370)', async () => {
    git(repo, 'branch', 'constellation/refunds/docs');
    const docs = path.join(base, 'docs');
    git(repo, 'worktree', 'add', '-q', docs, 'constellation/refunds/docs');
    commit(docs, 'docs.txt', 'docs work');
    const svc = new LandingService();
    // No docs flight in the list: its row was closed, or the app restarted.
    expect(await svc.land(m(), crew())).toMatchObject({
      landed: false,
      reason: expect.stringMatching(/^Not merged into your branch yet: docs/),
    });
    // Left out on purpose by the Director, it does not hold the landing back.
    expect(
      await svc.land({ ...m(), leftOut: ['constellation/refunds/docs'] }, crew()),
    ).toMatchObject({ landed: true });
  });

  it('counts a landing cut short after the base moved as landed, not as nothing to land (#374)', async () => {
    const svc = new LandingService();
    expect(await svc.land(m(), crew())).toMatchObject({ landed: true, commits: 2 });
    // The record was never saved as landed: the Director calls land again after a restart.
    expect(await svc.land(m(), crew())).toEqual({
      landed: true,
      commits: 0,
      base: 'main',
      how: 'already',
    });
  });

  it("counts a cut-short landing of the Director's own work as landed, by the tip it recorded (#617)", async () => {
    // No member's work: only the Director's own commit.
    git(director, 'reset', '-q', '--hard', 'main');
    git(repo, 'branch', '-D', 'constellation/refunds/api');
    commit(director, 'own.txt', 'director work');
    const svc = new LandingService();
    let recorded: string | undefined;
    expect(
      await svc.land(m(), crew(), async (tip) => {
        recorded = tip;
      }),
    ).toMatchObject({ landed: true, commits: 1 });
    expect(recorded).toBe(git(repo, 'rev-parse', 'main'));
    // Not saved as landed: without the recorded tip it would look like nothing to land.
    expect(await svc.land(m(), crew())).toMatchObject({ landed: false });
    expect(await svc.land({ ...m(), landingTip: recorded }, crew())).toMatchObject({
      landed: true,
      how: 'already',
    });
  });

  it('still refuses a mission whose branch has no member work on it yet', async () => {
    git(director, 'reset', '-q', '--hard', 'main');
    git(repo, 'branch', '-D', 'constellation/refunds/api');
    expect(await new LandingService().land(m(), crew())).toMatchObject({
      landed: false,
      reason: expect.stringMatching(/nothing that is not in main/),
    });
  });

  it('does not count a member branch that never moved as landed work (#418)', async () => {
    // The Director merged nothing; a member started and committed nothing.
    git(director, 'reset', '-q', '--hard', 'main');
    git(repo, 'branch', '-D', 'constellation/refunds/api');
    git(repo, 'branch', 'constellation/refunds/web', 'main');
    const before = git(repo, 'rev-parse', 'main');
    expect(await new LandingService().land(m(), crew())).toMatchObject({
      landed: false,
      reason: expect.stringMatching(/nothing that is not in main/),
    });
    expect(git(repo, 'rev-parse', 'main')).toBe(before);
  });

  it('moves the base with the write runner, and says so plainly when git is stopped mid-way (#375)', async () => {
    const before = git(repo, 'rev-parse', 'main');
    const killed: GitExec = async () => {
      throw new Error('spawn git ETIMEDOUT');
    };
    const out = await new LandingService(execGit, killed).land(m(), crew());
    expect(out).toMatchObject({
      landed: false,
      reason: expect.stringMatching(/^git was stopped part way through moving main .*index\.lock/),
    });
    expect(git(repo, 'rev-parse', 'main')).toBe(before);

    // Checked out nowhere, the ref is moved by the write runner too.
    git(repo, 'checkout', '-q', '-b', 'elsewhere');
    const writes: string[] = [];
    const write: GitExec = (cwd, args) => {
      writes.push(args[0] as string);
      return execGit(cwd, args);
    };
    expect(await new LandingService(execGit, write).land(m(), crew())).toMatchObject({
      landed: true,
      how: 'ref',
    });
    expect(writes).toEqual(['update-ref']);
  });

  it('refuses, and does not throw, when the base moved before its ref could be (#501)', async () => {
    git(repo, 'checkout', '-q', '-b', 'elsewhere');
    const before = git(repo, 'rev-parse', 'main');
    const raced: GitExec = async (cwd, args) =>
      args[0] === 'update-ref'
        ? { code: 1, stdout: '', stderr: 'fatal: cannot lock ref: is at another value' }
        : execGit(cwd, args);
    expect(await new LandingService(execGit, raced).land(m(), crew())).toMatchObject({
      landed: false,
      reason: expect.stringMatching(/^main could not be moved: fatal: cannot lock ref/),
    });
    expect(git(repo, 'rev-parse', 'main')).toBe(before);
  });

  it('moves the base ref when it is checked out nowhere', async () => {
    git(repo, 'checkout', '-q', '-b', 'elsewhere');
    const out = await new LandingService().land(m(), crew());
    expect(out).toMatchObject({ landed: true, how: 'ref' });
    expect(git(repo, 'rev-parse', 'main')).toBe(
      git(repo, 'rev-parse', 'constellation/refunds/landing'),
    );
    expect(git(repo, 'branch', '--show-current')).toBe('elsewhere');
    // No checkout of main: the branches are judged against main, not the main folder's HEAD
    // (elsewhere, which has none of the work), and deleted from the Director's worktree.
    const branches = await new LandingService().deleteBranches(m(), ['api']);
    expect(branches.deleted).toEqual(['constellation/refunds/api']);
    expect(branches.kept).toHaveLength(1);
    expect(branches.kept[0]).toMatch(/^constellation\/refunds\/landing/);
  });

  it('with the base checked out nowhere, keeps a branch that is not in the base', async () => {
    // The main folder is on a branch that has the work; main, the base, never got it.
    git(repo, 'checkout', '-q', '-b', 'elsewhere', 'constellation/refunds/landing');
    const svc = new LandingService();
    expect(await svc.deleteBranches(m(), ['api'], false)).toEqual({
      deleted: [],
      kept: ['constellation/refunds/api (not fully merged into main)'],
    });
    // Once it is in main, git still only deletes it where it is in HEAD: here, the main folder.
    git(repo, 'update-ref', 'refs/heads/main', 'constellation/refunds/landing');
    expect(await svc.deleteBranches(m(), ['api'], false)).toEqual({
      deleted: ['constellation/refunds/api'],
      kept: [],
    });
  });

  it('with the base checked out nowhere and no folder at its commit, says why a branch is kept', async () => {
    git(repo, 'checkout', '-q', '-b', 'elsewhere');
    expect(await new LandingService().land(m(), crew())).toMatchObject({ landed: true });
    git(repo, 'worktree', 'remove', director);
    const out = await new LandingService().deleteBranches(m(), ['api'], false);
    expect(out.deleted).toEqual([]);
    expect(out.kept).toEqual([
      expect.stringMatching(/^constellation\/refunds\/api \(it is in main, but/),
    ]);
    expect(git(repo, 'branch', '--list', 'constellation/refunds/api')).toContain('api');
  });

  describe('a checkout of the base in the middle of a rebase or a bisect', () => {
    // main gets two more commits, merged into the Director's branch, so only the checkout's
    // state stands between the mission and its landing.
    beforeEach(() => {
      commit(repo, 'b.txt', 'second');
      commit(repo, 'c.txt', 'third');
      git(director, 'merge', '-q', '-m', 'Merge main', 'main');
    });

    it('refuses while a rebase is in progress, and lands once it is over', async () => {
      // The rebase stops at its exec step: HEAD is detached, main is still the branch it writes.
      stopRebase();
      expect(git(repo, 'branch', '--show-current')).toBe('');
      const before = git(repo, 'rev-parse', 'main');
      const svc = new LandingService();
      expect(await svc.land(m(), crew())).toEqual({
        landed: false,
        reason: expect.stringMatching(
          /^The user's checkout of main \(.*shop\) is in the middle of a rebase\./,
        ),
      });
      expect(git(repo, 'rev-parse', 'main')).toBe(before);
      git(repo, 'rebase', '--abort');
      expect(await svc.land(m(), crew())).toMatchObject({ landed: true, how: 'checkout' });
    });

    it('refuses while a bisect is in progress', async () => {
      git(repo, 'bisect', 'start', 'HEAD', 'HEAD~2');
      expect(git(repo, 'branch', '--show-current')).toBe('');
      const before = git(repo, 'rev-parse', 'main');
      expect(await new LandingService().land(m(), crew())).toEqual({
        landed: false,
        reason: expect.stringMatching(/is in the middle of a bisect\./),
      });
      expect(git(repo, 'rev-parse', 'main')).toBe(before);
    });

    it('is not held back by a rebase or a detached HEAD that is not of the base', async () => {
      git(repo, 'checkout', '-q', '-b', 'elsewhere');
      stopRebase();
      const detached = path.join(base, 'detached');
      git(repo, 'worktree', 'add', '-q', '--detach', detached, 'main');
      expect(await new LandingService().land(m(), crew())).toMatchObject({
        landed: true,
        how: 'ref',
      });
    });
  });
});

describe('cleanupMission', () => {
  // By default no flight is on the board: rows were closed, or the daemon restarted after landing.
  const services = (
    missions: MissionService,
    flights: FlightInfo[] = [],
    pending: FlightRecord[] = [],
  ) => {
    const cleared: string[] = [];
    const stopped: string[] = [];
    const changes = new Set<() => void>();
    const s = {
      registry: {
        list: () => flights,
        stop: (id: string) => {
          stopped.push(id);
          const f = flights.find((x) => x.id === id);
          if (f) Object.assign(f, { exit: { exitCode: 1 }, stopped: true, status: 'exited' });
        },
        clearWorktree: (id: string) => cleared.push(id),
        onChange: (l: () => void) => changes.add(l),
      },
      missions,
      settings: { get: async () => ({}) },
      worktrees: new WorktreeService(new GitService()),
      landing: new LandingService(),
      resumable: () => pending,
      crew: new CrewState(),
    } as unknown as DirectorServices;
    const changed = () => {
      for (const l of changes) l();
    };
    return { s, cleared, stopped, changed };
  };
  const landed = async () => {
    const missions = new MissionService(null, null);
    await missions.add({ ...m(), landedAt: 1 });
    await new LandingService().land(m(), crew());
    return missions;
  };
  const lastLog = async (missions: MissionService) => (await missions.readLog(ID)).at(-1)?.text;

  it('keeps a worktree a flight started in while its changes were read (#502)', async () => {
    const missions = await landed();
    const flights: FlightInfo[] = [];
    const { s } = services(missions, flights);
    const changes = s.worktrees.changes.bind(s.worktrees);
    s.worktrees.changes = async (w) => {
      const n = await changes(w);
      flights.push(flight('late', { cwd: w.path, exit: null }));
      return n;
    };
    expect(await cleanupMission(s, ID)).toBe(false);
    expect(existsSync(director)).toBe(true);
    expect(await lastLog(missions)).toMatch(/a flight is running in it/);
  });

  it('removes the mission worktrees and branches it finds in git, with no flight to go by', async () => {
    const missions = await landed();
    const { s } = services(missions);
    expect(await cleanupMission(s, ID)).toBe(true);
    expect(existsSync(director)).toBe(false);
    expect(git(repo, 'branch', '--list', 'constellation/*')).toBe('');
    expect(missions.get(ID)?.cleanedAt).toEqual(expect.any(Number));
    expect(await lastLog(missions)).toBe('Cleaned up: removed 1 worktree and deleted 2 branches.');
  });

  it('never touches what a later mission of the same name in the repo has (#419)', async () => {
    const missions = await landed();
    // A newer record with the same name, in the same repo, holds those branch names now.
    await missions.add({
      ...m(),
      id: 'a1b2c3d4-0000-4000-8000-000000000002',
      createdAt: 2_000_000_000_000,
    });
    const { s } = services(missions);
    expect(await cleanupMission(s, ID)).toBe(true);
    expect(existsSync(director)).toBe(true);
    expect(git(repo, 'branch', '--list', 'constellation/*')).not.toBe('');
    // Done as far as this record goes, so it can be removed from history.
    expect(missions.get(ID)?.cleanedAt).toEqual(expect.any(Number));
  });

  it('finishes the cleanup of a mission whose repo folder is gone', async () => {
    const missions = await landed();
    await missions.update(ID, (r) => ({ ...r, repo: path.join(base, 'moved away') }));
    const { s } = services(missions);
    expect(await cleanupMission(s, ID)).toBe(true);
    expect(missions.get(ID)?.cleanedAt).toEqual(expect.any(Number));
    expect(whyKeepMission(missions.get(ID) as MissionRecord, [])).toBeNull();
    expect(await lastLog(missions)).toMatch(/^Cleanup stopped: the repo folder .* is gone/);
  });

  it("removes a replaced plan's member it knows only from git (#370)", async () => {
    git(repo, 'branch', 'constellation/refunds/docs', 'main');
    const docs = path.join(base, 'docs');
    git(repo, 'worktree', 'add', '-q', docs, 'constellation/refunds/docs');
    const missions = await landed();
    const { s } = services(missions);
    expect(await cleanupMission(s, ID)).toBe(true);
    expect(existsSync(docs)).toBe(false);
    expect(git(repo, 'branch', '--list', 'constellation/*')).toBe('');
  });

  it('counts a worktree removed when its flight was closed while it went (#459)', async () => {
    const missions = await landed();
    const { s } = services(missions, crew());
    // The Director's row was closed meanwhile: the registry no longer knows it.
    (s.registry as { clearWorktree: (id: string) => void }).clearWorktree = (id) => {
      throw new UnknownFlightError(`unknown flight: ${id}`);
    };
    expect(await cleanupMission(s, ID)).toBe(true);
    expect(existsSync(director)).toBe(false);
    expect(await lastLog(missions)).toBe('Cleaned up: removed 1 worktree and deleted 2 branches.');
  });

  it('comes back for a folder git dropped while a held file kept it (#559)', async () => {
    // A member's worktree where launches and missions put them, beside the repo.
    git(repo, 'branch', 'constellation/refunds/docs', 'main');
    const docs = worktreePath(repo, 'refunds docs');
    git(repo, 'worktree', 'add', '-q', docs, 'constellation/refunds/docs');
    const missions = await landed();
    const { s } = services(missions);
    const real = s.worktrees.removeAll.bind(s.worktrees);
    // EBUSY: git drops its record of the worktree, and the folder stays, empty, with no .git.
    s.worktrees.removeAll = async (w, root, wait) => {
      if (!samePath(w.path, docs)) return real(w, root, wait);
      git(repo, 'worktree', 'remove', '--force', w.path);
      mkdirSync(w.path);
      throw new Error(`EBUSY: resource busy or locked, rmdir '${w.path}'`);
    };
    expect(await cleanupMission(s, ID)).toBe(false);
    expect(existsSync(docs)).toBe(true);
    expect(missions.get(ID)?.leftovers).toEqual([docs]);
    expect(missions.get(ID)?.cleanedAt).toBeUndefined();
    // The handle is let go: the next pass finds the folder by the record, git no longer lists it.
    s.worktrees.removeAll = real;
    expect(await cleanupMission(s, ID)).toBe(true);
    expect(existsSync(docs)).toBe(false);
    expect(missions.get(ID)?.leftovers).toBeUndefined();
    expect(missions.get(ID)?.cleanedAt).toEqual(expect.any(Number));
    expect(await lastLog(missions)).toMatch(/removed 1 worktree/);
  });

  it('keeps a worktree with uncommitted changes, and says so', async () => {
    const missions = await landed();
    writeFileSync(path.join(director, 'wip.txt'), 'wip\n');
    const { s, cleared } = services(missions, crew());
    // Nothing more can be done about it, so cleanup is finished.
    expect(await cleanupMission(s, ID)).toBe(true);
    expect(existsSync(director)).toBe(true);
    expect(cleared).toEqual([]);
    expect(await lastLog(missions)).toMatch(
      /removed 0 worktrees and deleted 1 branch\. Kept: dir's worktree \(1 uncommitted file\)/,
    );
  });

  it('leaves a landed mission its Director, and finishes once the Director has ended', async () => {
    const missions = await landed();
    const api = path.join(base, 'api again');
    git(repo, 'worktree', 'add', '-q', api, 'constellation/refunds/api');
    const flights = [
      flight('dir', {
        role: 'director',
        exit: null,
        status: 'done',
        worktree: { repo, path: director, branch: 'constellation/refunds/landing' },
      }),
      flight('api', {
        exit: null,
        status: 'done',
        worktree: { repo, path: api, branch: 'constellation/refunds/api' },
      }),
    ];
    const { s, stopped, changed } = services(missions, flights);
    const { cleanup } = wireMissionCleanup(s, 10);
    await cleanup(ID);
    // The member is stopped and gone; the Director, its worktree, and its branch stay. Under load
    // a file held for a moment can leave the member's folder to the next pass, which comes on its
    // own (#661), so this waits for it rather than looking once.
    expect(stopped).toEqual(['api']);
    await vi.waitFor(
      async () => {
        expect(existsSync(api)).toBe(false);
        expect(await lastLog(missions)).toBe(
          'Cleaned up the crew: removed 1 worktree and deleted 1 branch. The Flight Director stays so you can talk to it; its worktree and branch go when its session ends.',
        );
      },
      { timeout: 20_000 },
    );
    expect(existsSync(director)).toBe(true);
    expect(git(repo, 'branch', '--list', 'constellation/*')).toContain('landing');
    expect(missions.get(ID)?.cleanedAt).toBeUndefined();
    // The user closes the Director: the rest goes.
    changed();
    Object.assign(flights[0] as FlightInfo, { exit: { exitCode: 0 }, status: 'exited' });
    changed();
    await vi.waitFor(() => expect(missions.get(ID)?.cleanedAt).toEqual(expect.any(Number)), {
      timeout: 20_000,
    });
    expect(existsSync(director)).toBe(false);
    expect(git(repo, 'branch', '--list', 'constellation/*')).toBe('');
  });

  it('says what it kept when the first pass after landing removes nothing (#550)', async () => {
    const missions = await landed();
    const api = path.join(base, 'api again');
    git(repo, 'worktree', 'add', '-q', api, 'constellation/refunds/api');
    writeFileSync(path.join(api, 'wip.txt'), 'wip\n');
    const flights = [
      flight('dir', {
        role: 'director',
        exit: null,
        status: 'done',
        worktree: { repo, path: director, branch: 'constellation/refunds/landing' },
      }),
      flight('api', {
        exit: { exitCode: 0 },
        status: 'exited',
        worktree: { repo, path: api, branch: 'constellation/refunds/api' },
      }),
    ];
    const { s } = services(missions, flights);
    const { cleanup } = wireMissionCleanup(s, 10);
    await cleanup(ID);
    expect(existsSync(api)).toBe(true);
    expect(await lastLog(missions)).toMatch(
      /^Cleaned up the crew: removed 0 worktrees and deleted 0 branches\. Kept: api's worktree \(1 uncommitted file\).*The Flight Director stays/,
    );
    // Another pass with nothing new to say stays quiet.
    const before = (await missions.readLog(ID)).length;
    await cleanupMission(s, ID);
    expect((await missions.readLog(ID)).length).toBe(before);
  });

  it('cleans up once the Director exits, with no board change between landing and exit (#504)', async () => {
    const missions = await landed();
    // Before the landing: the Director runs, and the board last changed then.
    await missions.update(ID, (r) => ({ ...r, landedAt: null }));
    const flights = [
      flight('dir', {
        role: 'director',
        exit: null,
        status: 'done',
        worktree: { repo, path: director, branch: 'constellation/refunds/landing' },
      }),
    ];
    const { s, changed } = services(missions, flights);
    const { cleanup } = wireMissionCleanup(s, 10);
    changed();
    // It lands, and the first pass keeps the Director; nothing on the board changes after.
    await missions.update(ID, (r) => ({ ...r, landedAt: 1 }));
    await cleanup(ID);
    expect(existsSync(director)).toBe(true);
    // The Director exits (/exit in its tile): the rest goes.
    Object.assign(flights[0] as FlightInfo, { exit: { exitCode: 0 }, status: 'exited' });
    changed();
    await vi.waitFor(() => expect(missions.get(ID)?.cleanedAt).toEqual(expect.any(Number)), {
      timeout: 20_000,
    });
    expect(existsSync(director)).toBe(false);
  });

  it('keeps the Director of a landed mission while it is offered for resume', async () => {
    const missions = await landed();
    // The app was quit with the Director running: at the next start no flight is on the board,
    // and its record waits in the resume banner.
    const pending: FlightRecord[] = [
      {
        id: 'dir',
        cwd: director,
        args: [],
        sessionId: 'deadbeef-0000-4000-8000-000000000001',
        savedAt: 1,
        role: 'director',
        constellation: { id: ID, name: 'Refunds' },
        worktree: { repo, path: director, branch: 'constellation/refunds/landing' },
      },
    ];
    const { s } = services(missions, [], pending);
    const { cleanup, cleanupEnded } = wireMissionCleanup(s, 10);
    await cleanup(ID);
    expect(existsSync(director)).toBe(true);
    expect(git(repo, 'branch', '--list', 'constellation/*')).toContain('landing');
    expect(missions.get(ID)?.cleanedAt).toBeUndefined();
    // The offer is dismissed, and its route asks for another pass: the rest goes.
    pending.length = 0;
    cleanupEnded();
    await vi.waitFor(() => expect(missions.get(ID)?.cleanedAt).toEqual(expect.any(Number)), {
      timeout: 20_000,
    });
    expect(existsSync(director)).toBe(false);
    expect(git(repo, 'branch', '--list', 'constellation/*')).toBe('');
    expect(missions.get(ID)?.cleanedAt).toEqual(expect.any(Number));
  });

  it('deletes the folder git left behind when a file in it was held open', async () => {
    const missions = await landed();
    // Git has dropped the worktree but could not delete its folder: what a session that is
    // still letting go of its files leaves behind.
    const left = path.join(path.dirname(repo), '.flights', 'shop', 'refunds-api');
    git(repo, 'worktree', 'add', '-q', left, 'constellation/refunds/api');
    const svc = new WorktreeService(new GitService());
    rmSync(path.join(left, '.git'));
    git(repo, 'worktree', 'prune');
    expect(existsSync(left)).toBe(true);
    await svc.removeAll({ repo, path: left }, undefined, 1);
    expect(existsSync(left)).toBe(false);
    // A folder that is not in the worktree folder is never deleted this way.
    const elsewhere = path.join(base, 'not a worktree');
    mkdirSync(elsewhere);
    await expect(svc.removeAll({ repo, path: elsewhere }, undefined, 1)).rejects.toThrow();
    expect(existsSync(elsewhere)).toBe(true);
    expect(missions.get(ID)).toBeDefined();
  });

  it('cleans up at start a mission that landed but was never cleaned', async () => {
    const missions = await landed();
    const { s } = services(missions);
    wireMissionCleanup(s);
    // Cleanup runs several git commands; on a busy machine that takes more than a second.
    await vi.waitFor(() => expect(missions.get(ID)?.cleanedAt).toEqual(expect.any(Number)), {
      timeout: 20_000,
    });
    expect(existsSync(director)).toBe(false);
  });

  it('abandons a mission: everything stops, merged branches go, unmerged work stays', async () => {
    const missions = new MissionService(null, null);
    await missions.add(m());
    // web has work that was never merged.
    const web = path.join(base, 'web');
    git(repo, 'worktree', 'add', '-q', '-b', 'constellation/refunds/web', web, 'main');
    commit(web, 'web.txt', 'web work');
    const flights = [
      flight('dir', {
        role: 'director',
        exit: null,
        status: 'working',
        worktree: { repo, path: director, branch: 'constellation/refunds/landing' },
      }),
      flight('web', {
        exit: null,
        status: 'working',
        worktree: { repo, path: web, branch: 'constellation/refunds/web' },
      }),
    ];
    const { s, stopped } = services(missions, flights);
    const { cleanup } = wireMissionCleanup(s, 10);
    await abandonMission(s, ID, cleanup);
    expect(stopped.sort()).toEqual(['dir', 'web']);
    expect(missions.get(ID)).toMatchObject({ abandonedAt: expect.any(Number), landedAt: null });
    expect(existsSync(web)).toBe(false);
    expect(existsSync(director)).toBe(false);
    // main never moved, and the unmerged branches are still there to pick up.
    expect(git(repo, 'log', '--format=%s', 'main')).toBe('first');
    expect(git(repo, 'branch', '--list', 'constellation/refunds/web')).toContain('web');
    expect(await lastLog(missions)).toMatch(
      /Kept: .*constellation\/refunds\/web \(.*not fully merged/,
    );
    await expect(abandonMission(s, 'nope', cleanup)).rejects.toThrow(/unknown mission/);
  });
});
