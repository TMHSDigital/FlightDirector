import { HEALTH, HEALTH_EVERY_MS } from '@fd/shared';
import { afterEach, expect, it, vi } from 'vitest';
import { watchHealth } from './health.js';
import { StallWatch, TICK_MS } from './stall-watch.js';
import { trace } from './trace.js';

afterEach(() => {
  trace.setLevel(undefined);
  vi.useRealTimers();
});

it('says every 5 minutes how the daemon is doing, with the version (#709)', () => {
  vi.useFakeTimers();
  trace.setLevel({ level: 'info' });
  const delays = [120, 3];
  const timer = watchHealth({
    version: '1.2.3',
    flights: () => [{ status: 'working' }, { status: 'done' }],
    longestDelay: () => delays.shift() ?? 0,
  });
  vi.advanceTimersByTime(HEALTH_EVERY_MS * 2);
  clearInterval(timer);
  const lines = trace.recent(HEALTH_EVERY_MS * 3).filter((l) => l.c === HEALTH);
  expect(lines).toHaveLength(2);
  expect(lines[0]).toMatchObject({
    lvl: 'info',
    d: {
      version: '1.2.3',
      rssMb: expect.any(Number),
      heapMb: expect.any(Number),
      cpuMs: expect.any(Number),
      longestDelayMs: 120,
      flights: 2,
      working: 1,
    },
  });
  expect(lines[1]?.d).toMatchObject({ longestDelayMs: 3 });
});

it('knows the longest delay since it was last read, a stall or not', () => {
  const watch = new StallWatch(
    () => ({ flights: 0, rssMb: 0, busy: '' }),
    () => {},
  );
  let now = 0;
  for (const late of [0, 40, 10]) {
    now += TICK_MS + late;
    watch.tick(now);
  }
  expect(watch.takeLongestDelay()).toBe(40);
  expect(watch.takeLongestDelay()).toBe(0);
});
