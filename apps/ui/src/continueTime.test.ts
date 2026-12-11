import { describe, expect, it } from 'vitest';
import { nextClockTime } from './FlightRow';

// 2026-12-11 13:20 local time.
const now = new Date(2026, 11, 11, 13, 20).getTime();

describe('nextClockTime (#363)', () => {
  it('is the next time the clock shows it', () => {
    expect(nextClockTime('15:00', now)).toBe(new Date(2026, 11, 11, 15, 0).getTime());
    expect(nextClockTime('09:30', now)).toBe(new Date(2026, 11, 12, 9, 30).getTime());
    expect(nextClockTime('13:20', now)).toBe(new Date(2026, 11, 12, 13, 20).getTime());
  });

  it('is null for a time it cannot read', () => {
    for (const v of ['', '25:00', '3pm', '12:60']) expect(nextClockTime(v, now), v).toBeNull();
  });
});
