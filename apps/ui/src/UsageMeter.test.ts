import { describe, expect, it } from 'vitest';
import { usageNews } from './attention';
import { resetText, shownUsage, usageMeter } from './UsageMeter';

const now = new Date(2026, 11, 16, 12, 0).getTime();
const usage = (fiveHour: number, sevenDay: number) => ({
  windows: {
    fiveHour: { usedPct: fiveHour, resetsAt: now + 2 * 3_600_000 },
    sevenDay: { usedPct: sevenDay, resetsAt: now + 3 * 86_400_000 },
  },
  at: now - 5 * 60_000,
});

describe('usageMeter (#640)', () => {
  it('says the most used window, every window in its title, and warns past 80%', () => {
    const quiet = usageMeter(usage(23.5, 41), now);
    expect(quiet?.text).toMatch(/^Weekly: 41% used, resets /);
    expect(quiet?.title).toContain('5 min ago');
    expect(quiet?.title).toMatch(/Weekly: 41% used, resets .*\n5-hour: 24% used, resets /);
    expect(quiet?.warn).toBe(false);
    expect(usageMeter(usage(80, 12), now)).toMatchObject({ warn: true, pct: 80 });
    expect(usageMeter(null, now)).toBeNull();
  });

  it('keeps a reset time in one piece, so PM never starts a line (#670)', () => {
    for (const at of [now + 2 * 3_600_000, now + 3 * 86_400_000]) {
      const text = resetText(at, now);
      expect(text).toMatch(/\d/);
      expect(text).not.toMatch(/[ \t\u202f]/);
    }
  });

  it("shows nothing once the plan's usage is turned off, though a reading is kept (#652)", () => {
    const reading = usage(23.5, 41);
    expect(shownUsage(reading, true)).toBe(reading);
    expect(shownUsage(reading, false)).toBeNull();
  });
});

describe('usageNews (#640)', () => {
  it('raises one toast per window and reset, past 90% only', () => {
    expect(usageNews(usage(89.9, 10), now)).toBeNull();
    const news = usageNews(usage(92, 10), now);
    expect(news).toEqual({
      key: `fiveHour:${now + 2 * 3_600_000}`,
      title: '5-hour plan usage at 92%',
      body: expect.stringMatching(/^It resets in 2 h\. Flights stop when it runs out/),
    });
    expect(usageNews(null, now)).toBeNull();
  });
});
