import type { FlightInfo, FlightRecord } from '@fd/shared';
import { describe, expect, it, vi } from 'vitest';
import { createFlight, resumeOffer, resumeRefusal } from '../flight-start.js';
import type { MissionRecord } from '../missions.js';
import { RepoDefaultsStore } from '../repo-defaults.js';
import type { WorktreeRoot } from '../worktrees.js';
import { takeWorktreeOut } from './git.js';
import type { Services } from './types.js';

const MISSION_ID = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
const cwd = 'C:\\Work Repos\\.flights\\api\\refunds-api';

const record: FlightRecord = {
  id: 'old-api',
  cwd,
  args: [],
  sessionId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
  savedAt: 1,
  name: 'api',
  constellation: { id: MISSION_ID, name: 'Refunds' },
  worktree: { repo: 'C:\\Work Repos\\api', path: cwd, branch: 'constellation/refunds/api' },
};

function services(mission: Partial<MissionRecord> | null, running: Partial<FlightInfo>[] = []) {
  return {
    registry: {
      isDirectory: async () => true,
      list: () => running as FlightInfo[],
    },
    missions: {
      get: (id: string) =>
        mission && id === MISSION_ID
          ? ({ name: 'Refunds', landedAt: null, ...mission } as MissionRecord)
          : undefined,
    },
  } as unknown as Pick<Services, 'registry' | 'missions'>;
}

describe('resumeRefusal (#371)', () => {
  it('lets a member of a mission still under way resume', async () => {
    expect(await resumeRefusal(services({}), record)).toBeNull();
  });

  it('refuses a member of a mission that landed or was abandoned', async () => {
    expect(await resumeRefusal(services({ landedAt: 5 }), record)).toMatch(/Refunds is over/);
    expect(await resumeRefusal(services({ abandonedAt: 5 }), record)).toMatch(/Refunds is over/);
  });

  it('refuses a member or Director of a mission no longer kept (#561)', async () => {
    expect(await resumeRefusal(services(null), record)).toMatch(/no longer kept/);
    const director = { ...record, role: 'director' as const, name: 'Flight Director' };
    expect(await resumeRefusal(services(null), director)).toMatch(/no longer kept/);
  });

  it("lets a landed mission's Director resume, but not an abandoned one's (#485)", async () => {
    const director = {
      ...record,
      role: 'director' as const,
      name: 'Flight Director',
      cwd: 'C:\\Work Repos\\.flights\\api\\refunds-director',
    };
    expect(await resumeRefusal(services({ landedAt: 5 }), director)).toBeNull();
    expect(await resumeRefusal(services({ abandonedAt: 5 }), director)).toMatch(/Refunds is over/);
  });

  it('finds a flight in a folder of the worktree, or in the same worktree from a folder of it (#485)', async () => {
    const inside = { name: 'web', cwd: `${cwd}\\src`, exit: null };
    expect(await resumeRefusal(services({}, [inside]), record)).toMatch(/web is running/);
    const sub = { ...record, cwd: `${cwd}\\src` };
    const same = { name: 'api2', cwd, worktree: record.worktree, exit: null };
    expect(await resumeRefusal(services({}, [same]), sub)).toMatch(/api2 is running/);
    // A plain flight in a folder above the worktree is not in it.
    const above = { name: 'repo', cwd: 'C:\\Work Repos', exit: null };
    expect(await resumeRefusal(services({}, [above]), record)).toBeNull();
  });

  it('refuses a worktree another flight runs in, but not a plain folder two flights share', async () => {
    const other = { name: 'api', cwd, exit: null };
    expect(await resumeRefusal(services({}, [other]), record)).toMatch(/api is running/);
    const plain = { ...record, constellation: undefined, worktree: undefined };
    expect(await resumeRefusal(services(null, [other]), plain)).toBeNull();
    expect(
      await resumeRefusal(services({}, [{ ...other, exit: { exitCode: 0 } }]), record),
    ).toBeNull();
  });
});

describe('resumeOffer (#485)', () => {
  it('does not start when another flight started in its worktree while its folder was checked', async () => {
    const running: Partial<FlightInfo>[] = [];
    const create = vi.fn();
    const base = services({}, running);
    const all = {
      ...base,
      registry: {
        ...base.registry,
        // Another start lands in the worktree during the wait.
        requireFolder: async () => void running.push({ name: 'api', cwd, exit: null }),
        create,
      },
      recent: { add: async () => undefined },
      resume: { pending: () => [record], take: vi.fn() },
    } as unknown as Parameters<typeof resumeOffer>[0];
    await expect(resumeOffer(all, record.id)).rejects.toThrow(/api is running/);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('worktree checks across a wait (#502)', () => {
  const wt = 'C:\\Work Repos\\.flights\\api\\fix';
  const worktree = { repo: 'C:\\Work Repos\\api', path: wt, branch: 'fix' };

  it('does not start a second flight in a worktree another start reused meanwhile', async () => {
    const running: Partial<FlightInfo>[] = [];
    const create = vi.fn();
    const all = {
      registry: {
        list: () => running as FlightInfo[],
        // The other start lands in the worktree while this one checks its folder.
        requireFolder: async () => void running.push({ name: 'api', cwd: wt, exit: null }),
        create,
      },
      recent: { add: async () => undefined },
      settings: { get: async () => ({}) },
      worktrees: {
        ensure: async () => ({ cwd: wt, worktree, created: false }),
        remove: async () => undefined,
      },
      worktreeRepos: { add: async () => undefined },
    } as unknown as Parameters<typeof createFlight>[0];
    await expect(
      createFlight(all, { cwd: worktree.repo, worktree: { branch: 'fix' } }),
    ).rejects.toThrow(/api is already running in the worktree/);
    expect(create).not.toHaveBeenCalled();
  });

  it("makes a launch worktree in the repo's own folder, else in Settings' (#511)", async () => {
    const roots: (string | undefined)[] = [];
    const all = {
      registry: { list: () => [] },
      recent: { add: async () => undefined },
      settings: { get: async () => ({ worktreeRoot: 'E:\\Flights' }) },
      repoDefaults: new RepoDefaultsStore(null),
      worktrees: {
        // As the real one does: asks for the root once it knows the repo's.
        ensure: async (_cwd: string, _flight: string, _spec: unknown, root: WorktreeRoot) => {
          roots.push(typeof root === 'function' ? await root(worktree.repo) : root);
          throw new Error('stop here');
        },
        remove: async () => undefined,
      },
      worktreeRepos: { add: async () => undefined },
    } as unknown as Parameters<typeof createFlight>[0] & { repoDefaults: RepoDefaultsStore };
    const start = () => createFlight(all, { cwd: worktree.repo, worktree: { branch: 'fix' } });
    await expect(start()).rejects.toThrow('stop here');
    await all.repoDefaults.set(worktree.repo, { worktreeRoot: 'F:\\Api Trees' });
    await expect(start()).rejects.toThrow('stop here');
    expect(roots).toEqual(['E:\\Flights', 'F:\\Api Trees']);
  });

  it('does not remove a worktree a flight started in while its changes were read', async () => {
    const running: Partial<FlightInfo>[] = [];
    const remove = vi.fn();
    const all = {
      registry: { list: () => running as FlightInfo[], clearWorktree: vi.fn() },
      worktrees: {
        changes: async () => {
          running.push({ name: 'api', cwd: wt, exit: null });
          return 0;
        },
        remove,
      },
    } as unknown as Parameters<typeof takeWorktreeOut>[0];
    expect(await takeWorktreeOut(all, worktree, false)).toEqual({
      error: 'api is running in this worktree',
    });
    expect(remove).not.toHaveBeenCalled();
  });
});
