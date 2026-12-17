import type { FlightInfo } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import { missionTokens } from './MissionPanel';

const t = (n: number) => ({ input: n, output: n, cacheRead: n, cacheWrite: n });

describe('missionTokens (#611)', () => {
  it("adds up the Director's and the crew's tokens, and only that mission's", () => {
    const flights = [
      { id: 'd', constellation: { id: 'm1', name: 'A' }, tokens: t(1) },
      { id: 'a', constellation: { id: 'm1', name: 'A' }, tokens: t(2) },
      { id: 'b', constellation: { id: 'm1', name: 'A' } },
      { id: 'x', constellation: { id: 'm2', name: 'B' }, tokens: t(50) },
      { id: 'y', tokens: t(70) },
    ] as unknown as FlightInfo[];
    expect(missionTokens('m1', flights)).toEqual(t(3));
    expect(missionTokens('m3', flights)).toBeNull();
  });
});
