import { CONTINUE_WITHIN_MS } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import { continueAtReset, continueFieldStart, continueTime, nextClockTime } from './FlightRow';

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

describe('a reset time that has passed (#451)', () => {
  it('opens Continue at... a minute from now, not at a time that is now tomorrow', () => {
    const past = new Date(2026, 11, 11, 11, 0).getTime();
    expect(continueFieldStart(past, now)).toBe('13:21');
    expect(continueTime('13:21', past, now)).toBe(new Date(2026, 11, 11, 13, 21).getTime());
    // Still ahead: the reset time, as before; none given: an hour from now.
    expect(continueFieldStart(new Date(2026, 11, 11, 15, 0).getTime(), now)).toBe('15:00');
    expect(continueFieldStart(undefined, now)).toBe('14:20');
  });

  it('continues at once from the palette, and leaves out a reset the daemon would refuse', () => {
    expect(continueAtReset(new Date(2026, 11, 11, 11, 0).getTime(), now)).toBe(now);
    expect(continueAtReset(new Date(2026, 11, 11, 15, 0, 30).getTime(), now)).toBe(
      new Date(2026, 11, 11, 15, 1).getTime(),
    );
    expect(continueAtReset(now + CONTINUE_WITHIN_MS + 120_000, now)).toBeNull();
  });
});
