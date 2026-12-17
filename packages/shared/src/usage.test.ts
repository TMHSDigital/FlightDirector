import { describe, expect, it } from 'vitest';
import { pctText, usageFromStatusLine, usageLine, usageWindows } from './usage.js';

const now = 1_800_000_000_000;
const inAnHour = now / 1000 + 3600;

describe('usageFromStatusLine (#640)', () => {
  it('reads only the windows, in ms, clamped, leaving out what does not fit or has reset', () => {
    expect(
      usageFromStatusLine(
        {
          session_id: 's',
          workspace: { current_dir: 'C:\\x' },
          rate_limits: {
            five_hour: { used_percentage: 23.5, resets_at: inAnHour },
            seven_day: { used_percentage: 140, resets_at: inAnHour + 86_400 },
            spend_limit: { used_percentage: 'lots', resets_at: inAnHour },
          },
        },
        now,
      ),
    ).toEqual({
      windows: {
        fiveHour: { usedPct: 23.5, resetsAt: inAnHour * 1000 },
        sevenDay: { usedPct: 100, resetsAt: (inAnHour + 86_400) * 1000 },
      },
      at: now,
    });
    const past = { five_hour: { used_percentage: 50, resets_at: now / 1000 - 1 } };
    expect(usageFromStatusLine({ rate_limits: past }, now)).toBeNull();
    expect(usageFromStatusLine({ model: { id: 'x' } }, now)).toBeNull();
    expect(usageFromStatusLine('not json', now)).toBeNull();
    expect(usageFromStatusLine(null, now)).toBeNull();
  });
});

describe('usageWindows and usageLine', () => {
  const usage = {
    windows: {
      fiveHour: { usedPct: 12, resetsAt: now + 3_600_000 },
      sevenDay: { usedPct: 85.4, resetsAt: now + 86_400_000 },
    },
    at: now,
  };

  it('lists the windows still to reset, the most used first', () => {
    expect(usageWindows(usage, now).map((w) => w.name)).toEqual(['sevenDay', 'fiveHour']);
    expect(usageWindows(usage, now + 7_200_000).map((w) => w.name)).toEqual(['sevenDay']);
    expect(usageWindows(null, now)).toEqual([]);
  });

  it('says every window in one line, and nothing with no reading', () => {
    expect(usageLine(usage, now)).toBe('Plan usage: Weekly 85%, 5-hour 12%');
    expect(usageLine(null, now)).toBe('');
    expect([pctText(0), pctText(0.4), pctText(99.6)]).toEqual(['0%', '<1%', '100%']);
  });
});
