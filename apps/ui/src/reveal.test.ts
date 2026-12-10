import type { FlightInfo } from '@fd/shared';
import type { DockviewApi } from 'dockview-react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyPreset } from './dock';
import { layOutApprovedPlan } from './reveal';
import { useBoard } from './store';

vi.mock('./dock', async (actual) => ({
  ...(await actual<typeof import('./dock')>()),
  applyPreset: vi.fn(),
}));

const director = { id: 'dir', exit: null } as FlightInfo;
const api = {} as DockviewApi;

describe('layOutApprovedPlan', () => {
  beforeEach(() => {
    vi.mocked(applyPreset).mockClear();
    useBoard.setState({ poppedOut: [] });
  });

  it('puts the Director in the first tile of a layout for the whole crew', () => {
    expect(layOutApprovedPlan(api, director, 3, () => true)).toBe(true);
    expect(applyPreset).toHaveBeenCalledWith(api, 4, [director]);
  });

  it('leaves the board as it is for a Director in its own window (#382)', () => {
    useBoard.setState({ poppedOut: ['dir'] });
    const confirm = vi.fn(() => true);
    expect(layOutApprovedPlan(api, director, 3, confirm)).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    expect(applyPreset).not.toHaveBeenCalled();
  });

  it('changes nothing when the user keeps the unsaved layout', () => {
    expect(layOutApprovedPlan(api, director, 3, () => false)).toBe(false);
    expect(applyPreset).not.toHaveBeenCalled();
  });
});
