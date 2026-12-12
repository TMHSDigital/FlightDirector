import { describe, expect, it } from 'vitest';
import { continueTime, nextClockTime } from './FlightRow';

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

describe('continueTime (#429)', () => {
  it('keeps the date of a reset days away, rounded up to the minute, while the field shows it', () => {
    const reset = new Date(2026, 11, 13, 15, 0, 30).getTime();
    expect(continueTime('15:00', reset, now)).toBe(new Date(2026, 11, 13, 15, 1).getTime());
    // The user picked another time: the next time it comes round.
    expect(continueTime('16:00', reset, now)).toBe(new Date(2026, 11, 11, 16, 0).getTime());
    // No reset time, or one already past: the clock time.
    expect(continueTime('15:00', undefined, now)).toBe(new Date(2026, 11, 11, 15, 0).getTime());
  });
});
