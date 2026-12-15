import { describe, expect, it } from 'vitest';
import { stallsLine } from './diagnostics.js';
import {
  BusyWork,
  MAX_STALL_LINES_PER_MINUTE,
  routeLabel,
  StallWatch,
  stallLine,
  TICK_MS,
} from './stall-watch.js';

describe('BusyWork (#549)', () => {
  it('names what is in progress, most first, and forgets what is over', () => {
    const busy = new BusyWork();
    expect(busy.summary()).toBe('');
    const a = busy.begin('POST /hooks/:id');
    busy.begin('POST /hooks/:id');
    const tool = busy.begin('tool start_mission');
    expect(busy.summary()).toBe('POST /hooks/:id x2, tool start_mission');
    a();
    a();
    tool();
    expect(busy.summary()).toBe('POST /hooks/:id');
  });

  it('names at most eight kinds', () => {
    const busy = new BusyWork();
    for (let i = 0; i < 10; i++) busy.begin(`tool t${i}`);
    expect(busy.summary()).toMatch(/, 2 more$/);
  });
});

describe('routeLabel', () => {
  it('takes ids out of a path', () => {
    expect(routeLabel('POST', '/hooks/5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b')).toBe(
      'POST /hooks/:id',
    );
    expect(routeLabel('GET', '/missions/5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b/log')).toBe(
      'GET /missions/:id/log',
    );
    expect(routeLabel(undefined, '/issues/42')).toBe('GET /issues/:id');
    expect(routeLabel('GET', '/flights')).toBe('GET /flights');
  });
});

describe('StallWatch', () => {
  const facts = () => ({ flights: 19, rssMb: 240, busy: 'tool start_mission' });

  it('tells a gap in the ticks longer than a second, with what was going on', () => {
    const lines: string[] = [];
    const watch = new StallWatch(facts, (l) => lines.push(l));
    watch.tick(0);
    watch.tick(TICK_MS);
    watch.tick(TICK_MS * 2 + 900);
    expect(lines).toEqual([]);
    watch.tick(TICK_MS * 3 + 900 + 4728);
    expect(lines).toEqual([
      stallLine({ ms: 4728, flights: 19, rssMb: 240, busy: 'tool start_mission' }),
    ]);
    expect(lines[0]).toBe(
      'daemon: the event loop stalled for 4728 ms (19 flights, 240 MB in use; in progress: tool start_mission); hooks were not answered meanwhile',
    );
    expect(watch.summary()).toEqual({ count: 1, longestMs: 4728 });
  });

  it('writes at most a few lines a minute, and counts every stall', () => {
    const lines: string[] = [];
    const watch = new StallWatch(facts, (l) => lines.push(l));
    let now = 0;
    watch.tick(now);
    for (let i = 0; i < 6; i++) {
      now += TICK_MS + 2000;
      watch.tick(now);
    }
    expect(lines).toHaveLength(MAX_STALL_LINES_PER_MINUTE);
    expect(watch.summary()).toEqual({ count: 6, longestMs: 2000 });
    // A minute on, it is told again.
    now += TICK_MS + 60_000;
    watch.tick(now);
    expect(lines).toHaveLength(MAX_STALL_LINES_PER_MINUTE + 1);
  });
});

describe('stallsLine', () => {
  it('says none, or how many and the longest', () => {
    expect(stallsLine({ count: 0, longestMs: 0 })).toBe('Daemon stalls: none past 1000 ms');
    expect(stallsLine({ count: 6, longestMs: 4728 })).toBe(
      'Daemon stalls: 6 past 1000 ms; longest 4728 ms (daemon.log says what was in progress)',
    );
  });
});
