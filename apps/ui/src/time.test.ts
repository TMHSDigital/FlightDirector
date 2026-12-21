import { describe, expect, it } from 'vitest';
import {
  elapsed,
  flightActivity,
  relativeTime,
  shortElapsed,
  tokensText,
  tokensTitle,
} from './time';

describe('elapsed', () => {
  it('says how long to the minute', () => {
    expect(elapsed(0)).toBe('under 1 min');
    expect(elapsed(59_999)).toBe('under 1 min');
    expect(elapsed(12 * 60_000 + 30_000)).toBe('12 min');
    expect(elapsed(60 * 60_000)).toBe('1 h');
    expect(elapsed(65 * 60_000)).toBe('1 h 5 min');
    // A turn that started after the clock last ticked.
    expect(elapsed(-5000)).toBe('under 1 min');
  });
});

describe('shortElapsed', () => {
  it('says how long in a few characters', () => {
    expect(shortElapsed(0)).toBe('<1m');
    expect(shortElapsed(59_999)).toBe('<1m');
    expect(shortElapsed(4 * 60_000 + 30_000)).toBe('4m');
    expect(shortElapsed(59 * 60_000)).toBe('59m');
    expect(shortElapsed(60 * 60_000)).toBe('1h');
    expect(shortElapsed(65 * 60_000)).toBe('1h 5m');
    expect(shortElapsed(23 * 3_600_000 + 59 * 60_000)).toBe('23h 59m');
    expect(shortElapsed(3 * 86_400_000 + 5 * 3_600_000)).toBe('3d');
    // A status that changed after the clock last ticked.
    expect(shortElapsed(-5000)).toBe('<1m');
  });
});

describe('flightActivity', () => {
  const now = 10 * 60_000;

  it('names the tool and the turn while a turn runs', () => {
    expect(
      flightActivity({ exit: null, turnSince: now - 3 * 60_000, tool: 'Bash', turns: 4 }, now),
    ).toEqual({ tool: 'Bash', turn: 'Turn 4, 3 min' });
    expect(flightActivity({ exit: null, turnSince: now, turns: 1 }, now)).toEqual({
      tool: null,
      turn: 'Turn 1, under 1 min',
    });
  });

  it('counts the turns between turns, and says nothing before the first', () => {
    expect(flightActivity({ exit: null, turns: 1 }, now)).toEqual({ tool: null, turn: '1 turn' });
    expect(flightActivity({ exit: { exitCode: 0 }, turns: 7 }, now).turn).toBe('7 turns');
    expect(flightActivity({ exit: null }, now)).toEqual({ tool: null, turn: null });
  });

  it('says how long its turns took in all, and the last one (#507)', () => {
    expect(
      flightActivity({ exit: null, turns: 3, workedMs: 25 * 60_000, lastTurnMs: 4 * 60_000 }, now)
        .turn,
    ).toBe('3 turns, 25 min of work, the last 4 min');
    expect(
      flightActivity({ exit: null, turns: 1, workedMs: 2 * 60_000, lastTurnMs: 2 * 60_000 }, now)
        .turn,
    ).toBe('1 turn, 2 min of work');
  });
});

describe('relativeTime', () => {
  const now = Date.UTC(2026, 10, 29, 12, 0, 0);
  const ago = (s: number) => now - s * 1000;

  it('reads like a commit list', () => {
    expect(relativeTime(ago(5), now)).toBe('just now');
    expect(relativeTime(ago(90), now)).toBe('1 min ago');
    expect(relativeTime(ago(60 * 59), now)).toBe('59 min ago');
    expect(relativeTime(ago(3600 * 2), now)).toBe('2 h ago');
    expect(relativeTime(ago(86400), now)).toBe('yesterday');
    expect(relativeTime(ago(86400 * 6), now)).toBe('6 days ago');
  });

  it('shows older dates in local time, in any time zone', () => {
    // Late evening local time, which is already the next day in UTC west of Greenwich.
    const then = new Date(2026, 9, 20, 23, 30).getTime();
    expect(relativeTime(then, new Date(2026, 10, 29, 12).getTime())).toBe('Oct 20, 2026');
    const early = new Date(2026, 9, 21, 0, 30).getTime();
    expect(relativeTime(early, new Date(2026, 10, 29, 12).getTime())).toBe('Oct 21, 2026');
  });

  it('treats the future as just now (clock skew)', () => {
    expect(relativeTime(now + 60_000, now)).toBe('just now');
  });
});

describe('tokensText (#611)', () => {
  it('says a count of tokens briefly', () => {
    expect([
      tokensText(950),
      tokensText(12_400),
      tokensText(1_300_000),
      tokensText(2_000_000),
    ]).toEqual(['950', '12k', '1.3M', '2M']);
  });

  it('never says 1000k (#652)', () => {
    expect([tokensText(999_499), tokensText(999_500), tokensText(1_000_000)]).toEqual([
      '999k',
      '1M',
      '1M',
    ]);
  });

  it('says whose tokens a tooltip counts (#652)', () => {
    const t = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 };
    expect(tokensTitle(t).split('\n')[0]).toBe(
      'Tokens its replies used since FlightDirector started it: 10',
    );
    expect(tokensTitle(t, 'Tokens the Director and crew used together').split('\n')[0]).toBe(
      'Tokens the Director and crew used together: 10',
    );
  });
});
