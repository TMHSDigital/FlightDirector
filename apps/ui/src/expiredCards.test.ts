import { type FlightInfo, PERMISSION_HOLD_MS, type PermissionCard } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import { timedOutCards, waitingInTile } from './expiredCards';

const card = (id: string, flightId: string, askedAt: number): PermissionCard => ({
  id,
  flightId,
  member: '',
  tool: 'Bash',
  summary: 'npm run migrate',
  askedAt,
});
const flight = (id: string, status: FlightInfo['status'], statusSince: number) =>
  ({ id, status, statusSince }) as FlightInfo;

describe('timedOutCards', () => {
  it('finds a card that went when its hold ran out', () => {
    const old = card('a', 'f', 0);
    expect(timedOutCards([old], [], PERMISSION_HOLD_MS, PERMISSION_HOLD_MS)).toEqual([old]);
  });

  it('leaves out a card answered or dropped before then, and one still shown', () => {
    const early = card('a', 'f', 0);
    const shown = card('b', 'g', 0);
    expect(timedOutCards([early, shown], [shown], 60_000, PERMISSION_HOLD_MS)).toEqual([]);
    expect(timedOutCards([shown], [shown], PERMISSION_HOLD_MS, PERMISSION_HOLD_MS)).toEqual([]);
  });
});

describe('waitingInTile', () => {
  it('keeps the newest timed-out card of a flight still waiting since it was asked', () => {
    const first = card('a', 'f', 100);
    const second = card('b', 'f', 200);
    expect(waitingInTile([first, second], [flight('f', 'needs-you', 50)])).toEqual([second]);
  });

  it('drops it once the flight moved on, or needs you again for something newer', () => {
    const c = card('a', 'f', 100);
    expect(waitingInTile([c], [flight('f', 'working', 300)])).toEqual([]);
    expect(waitingInTile([c], [flight('f', 'needs-you', 300)])).toEqual([]);
    expect(waitingInTile([c], [])).toEqual([]);
  });
});
