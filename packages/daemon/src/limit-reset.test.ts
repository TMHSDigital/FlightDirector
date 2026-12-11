import { describe, expect, it } from 'vitest';
import { limitResetAt } from './limit-reset.js';

// 2026-12-11 13:20 local time.
const now = new Date(2026, 11, 11, 13, 20).getTime();
const local = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime();

describe('limitResetAt (#363)', () => {
  it('reads a clock time, as the next time it comes round', () => {
    expect(limitResetAt('5-hour limit reached \n resets 3pm', now)).toBe(local(11, 15));
    expect(limitResetAt('Your limit will reset at 3:30 PM (Europe/London).', now)).toBe(
      local(11, 15, 30),
    );
    expect(limitResetAt('resets 15:05', now)).toBe(local(11, 15, 5));
    // Already past today: tomorrow.
    expect(limitResetAt('resets 9am', now)).toBe(local(12, 9));
    expect(limitResetAt('resets 12am', now)).toBe(local(12, 0));
  });

  it('reads a Unix time after a bar', () => {
    const at = Math.floor(local(11, 18) / 1000);
    expect(limitResetAt(`Claude AI usage limit reached|${at}`, now)).toBe(at * 1000);
    expect(limitResetAt(`usage limit reached|${Math.floor(now / 1000) - 60}`, now)).toBeNull();
  });

  it('is null when it names no time it can act on', () => {
    for (const text of [
      undefined,
      '',
      'Usage limit reached',
      'resets 3',
      'resets 25:00',
      'resets 13pm',
    ]) {
      expect(limitResetAt(text, now), String(text)).toBeNull();
    }
  });
});
