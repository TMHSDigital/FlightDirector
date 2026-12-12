import type { FlightInfo, FlightRecord } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import { resumeRefusal } from '../flight-start.js';
import type { MissionRecord } from '../missions.js';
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
