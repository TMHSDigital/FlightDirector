import { describe, expect, it } from 'vitest';
import { stallsLine } from './diagnostics.js';
import {
  BusyWork,
  GcPauses,
  LoopTime,
  MAX_STALL_LINES_PER_MINUTE,
  routeLabel,
  SLEEP_NOTICE_MS,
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

  it('leaves out a request held waiting on the user, and counts it apart (#568)', () => {
    const busy = new BusyWork();
    const held = {};
    const other = {};
    busy.begin('POST /hooks/:id', held);
    const end = busy.begin('hook PermissionRequest', held);
    busy.begin('POST /hooks/:id', other);
    busy.hold(held);
    expect(busy.summary()).toBe('POST /hooks/:id');
    expect(busy.heldCount()).toBe(1);
    end();
    busy.hold(other);
    expect(busy.summary()).toBe('');
    expect(busy.heldCount()).toBe(2);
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
    // A minute on, it is told again, with the stalls the cap held back meanwhile (#568).
    now += TICK_MS + 60_000;
    watch.tick(now);
    expect(lines).toHaveLength(MAX_STALL_LINES_PER_MINUTE + 1);
    expect(lines.at(-1)).toMatch(
      /hooks were not answered meanwhile\. Before it, 3 more stalls went unwritten \(longest 2000 ms, 6 s in all\)$/,
    );
    // And the count starts again.
    now += TICK_MS + 61_000;
    watch.tick(now);
    expect(lines.at(-1)).toMatch(/meanwhile$/);
  });

  it('says where the loop spent its time during a stall (#568)', () => {
    const lines: string[] = [];
    let spent = { kinds: '', ms: 0 };
    const watch = new StallWatch(
      facts,
      (l) => lines.push(l),
      () => spent,
    );
    watch.tick(0);
    spent = { kinds: 'terminal output 3000 ms x900, snapshots 1200 ms x11', ms: 4200 };
    watch.tick(TICK_MS + 4500);
    expect(lines).toEqual([
      'daemon: the event loop stalled for 4500 ms (19 flights, 240 MB in use; in progress: tool start_mission; time went to: terminal output 3000 ms x900, snapshots 1200 ms x11); hooks were not answered meanwhile',
    ]);
  });
});

describe('StallWatch with garbage collection (#568)', () => {
  it('tells a stall a tick late, with the collection inside it and the requests held', () => {
    const lines: string[] = [];
    const gc = new GcPauses();
    const watch = new StallWatch(
      () => ({ flights: 8, rssMb: 126, busy: '', held: 2 }),
      (l) => lines.push(l),
      () => ({ kinds: '', ms: 0 }),
      (from, to) => gc.within(from, to),
    );
    watch.tick(1000);
    watch.tick(1000 + TICK_MS + 3000);
    expect(lines).toEqual([]);
    // Node tells the collection after the stall is over.
    gc.add(1500, 1200);
    gc.add(3000, 600);
    gc.add(9000, 400);
    watch.tick(1000 + TICK_MS * 2 + 3000);
    expect(lines).toEqual([
      'daemon: the event loop stalled for 3000 ms (8 flights, 126 MB in use; no request in progress; 2 requests held waiting on the user; garbage collection 1800 ms x2, longest 1200 ms); hooks were not answered meanwhile',
    ]);
    expect(watch.summary()).toEqual({ count: 1, longestMs: 3000 });
  });

  it('says how much CPU the process used during the stall, and its page faults', () => {
    const lines: string[] = [];
    let usage = { cpuMs: 1000, faults: 500 };
    const watch = new StallWatch(
      () => ({ flights: 8, rssMb: 126, busy: '' }),
      (l) => lines.push(l),
      () => ({ kinds: '', ms: 0 }),
      null,
      () => usage,
    );
    watch.tick(0);
    // Waiting, not computing: little CPU across a long stall.
    usage = { cpuMs: 1040.4, faults: 92_500 };
    watch.tick(TICK_MS + 46_000);
    // Held a moment: it could have been the PC's sleep (#721).
    expect(lines).toEqual([]);
    watch.tick(TICK_MS + 46_000 + SLEEP_NOTICE_MS);
    expect(lines).toEqual([
      'daemon: the event loop stalled for 46000 ms (8 flights, 126 MB in use; no request in progress; CPU 40 ms, 92000 page faults; it was waiting, not working: Windows held it up, as on a busy PC or disk); hooks were not answered meanwhile',
    ]);
  });

  it('says so when nothing accounts for a stall, and only then', () => {
    const line = (over: Partial<Parameters<typeof stallLine>[0]>) =>
      stallLine({ ms: 4000, flights: 8, rssMb: 126, busy: '', cpuMs: 30, faults: 2, ...over });
    // Output that only waited behind the stall is no cause of it.
    const waited = 'output to parse 0.0 MB from 3 flights, parsed up to 4100 ms after it came';
    expect(line({ spent: { kinds: waited, ms: 0 } })).toMatch(/Windows held it up/);
    expect(line({ cpuMs: 3900 })).toMatch(/what used the CPU is not known/);
    expect(line({ busy: 'GET /flights' })).toMatch(/in progress: GET \/flights;.*Windows held/);
    for (const known of [
      line({ spent: { kinds: 'start a terminal 3900 ms x1', ms: 3900 } }),
      line({ gc: 'garbage collection 3900 ms x1, longest 3900 ms' }),
    ]) {
      expect(known).toMatch(/no request in progress;/);
      expect(known).not.toMatch(/Windows|not known/);
    }
  });

  it('names no collection when there was little or none', () => {
    const gc = new GcPauses();
    expect(gc.within(0, 5000)).toBe('');
    gc.add(100, 20);
    expect(gc.within(0, 5000)).toBe('');
    gc.add(200, 40);
    expect(gc.within(0, 5000)).toBe('garbage collection 60 ms x2, longest 40 ms');
    // Kept for a minute only.
    gc.add(70_000, 10);
    expect(gc.within(0, 5000)).toBe('');
  });
});

describe("the PC's sleep (#721)", () => {
  const setup = () => {
    const lines: string[] = [];
    let cpuMs = 0;
    let now = 0;
    const watch = new StallWatch(
      () => ({ flights: 2, rssMb: 115, busy: '' }),
      (l) => lines.push(l),
      () => ({ kinds: '', ms: 0 }),
      () => '',
      () => ({ cpuMs, faults: 0 }),
    );
    watch.tick(0);
    /** The loop is held up this long, using this much CPU. */
    const gap = (ms: number, cpu = 0) => {
      cpuMs += cpu;
      now += TICK_MS + ms;
      watch.tick(now);
    };
    const run = (ms: number) => {
      for (const end = now + ms; now < end; ) {
        now += TICK_MS;
        watch.tick(now);
      }
    };
    return { watch, lines, gap, run, power: (asleep: boolean) => watch.power(asleep, now) };
  };
  const nothing = { count: 0, longestMs: 0 };

  it('is told as sleep, and is no stall, when the PC said so', () => {
    const t = setup();
    // Heard before it slept; then only after it woke, both at once.
    t.power(true);
    t.gap(25_075_774);
    t.power(false);
    t.run(SLEEP_NOTICE_MS * 2);
    expect(t.lines).toEqual(['daemon: the PC slept for 6 h 58 min']);
    t.gap(9000);
    t.run(1000);
    t.power(true);
    t.power(false);
    t.run(SLEEP_NOTICE_MS * 2);
    expect(t.lines.slice(1)).toEqual(['daemon: the PC slept for 9 s']);
    expect(t.watch.summary()).toEqual(nothing);
    expect(t.watch.takeLongestDelay()).toBeLessThan(TICK_MS);
  });

  it('is known by a gap of minutes with no CPU used when nothing was said', () => {
    const t = setup();
    t.gap(3_639_228);
    t.run(SLEEP_NOTICE_MS * 2);
    expect(t.lines).toEqual(['daemon: the PC slept for 1 h 1 min']);
    expect(t.watch.summary()).toEqual(nothing);
  });

  it('covers each stretch of one sleep with short wakes between them', () => {
    const t = setup();
    t.power(true);
    t.gap(60_000);
    t.run(20_000);
    t.gap(40_000);
    t.power(false);
    t.run(SLEEP_NOTICE_MS * 2);
    expect(t.lines).toEqual(['daemon: the PC slept for 1 min', 'daemon: the PC slept for 40 s']);
  });

  it('leaves real stalls as they were: before a sleep, after it, or busy during it', () => {
    const t = setup();
    t.gap(46_000, 40);
    t.run(SLEEP_NOTICE_MS * 2);
    t.power(true);
    t.gap(600_000);
    t.power(false);
    t.run(1000);
    t.gap(3000);
    t.run(SLEEP_NOTICE_MS * 2);
    t.power(true);
    t.gap(4000, 3900);
    t.run(TICK_MS);
    expect(t.lines.map((l) => l.replace(/ms \(.*/, 'ms'))).toEqual([
      'daemon: the event loop stalled for 46000 ms',
      'daemon: the PC slept for 10 min',
      'daemon: the event loop stalled for 3000 ms',
      'daemon: the event loop stalled for 4000 ms',
    ]);
    expect(t.watch.summary()).toEqual({ count: 3, longestMs: 46_000 });
    expect(t.watch.takeLongestDelay()).toBe(46_000);
  });

  it('does not take stalls for sleep for good when the notice of waking was lost', () => {
    const t = setup();
    t.power(true);
    t.gap(600_000);
    t.run(11 * 60_000);
    t.gap(3000);
    t.run(SLEEP_NOTICE_MS * 2);
    expect(t.lines.at(-1)).toMatch(/stalled for 3000 ms/);
  });
});

describe('LoopTime (#568)', () => {
  it('adds up each kind of work, names the largest, and starts again when read', () => {
    let now = 0;
    const loop = new LoopTime(() => now);
    const work = (label: string, ms: number) =>
      loop.time(label, () => {
        now += ms;
        return label;
      });
    expect(work('terminal output', 40)).toBe('terminal output');
    work('terminal output', 40);
    work('snapshots', 300);
    work('window resize', 10);
    expect(loop.take()).toEqual({
      kinds: 'snapshots 300 ms x1, terminal output 80 ms x2',
      ms: 390,
    });
    expect(loop.take()).toEqual({ kinds: '', ms: 0 });
  });

  it('counts work that throws', () => {
    let now = 0;
    const loop = new LoopTime(() => now);
    expect(() =>
      loop.time('hook listeners', () => {
        now += 70;
        throw new Error('no');
      }),
    ).toThrow('no');
    expect(loop.take().kinds).toBe('hook listeners 70 ms x1');
  });

  it('names terminal output when there was much of it, or it waited long to be parsed', () => {
    let now = 0;
    const loop = new LoopTime(() => now);
    loop.terminalWrite('a', 1000)();
    expect(loop.take().kinds).toBe('');
    const parsedA = loop.terminalWrite('a', 2 * 1024 * 1024);
    const parsedB = loop.terminalWrite('b', 1024 * 1024 + 300 * 1024);
    now += 30;
    parsedA();
    now += 870;
    parsedB();
    loop.time('snapshots', () => {
      now += 60;
    });
    expect(loop.take().kinds).toBe(
      'snapshots 60 ms x1; output to parse 3.3 MB from 2 flights, parsed up to 900 ms after it came',
    );
    // A short burst that sat long in the queue is named too.
    const parsed = loop.terminalWrite('c', 10);
    now += 200;
    parsed();
    expect(loop.take().kinds).toBe(
      'output to parse 0.0 MB from 1 flight, parsed up to 200 ms after it came',
    );
    expect(loop.take().kinds).toBe('');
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
