import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { HEALTH } from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Tracer } from './trace.js';

let dir: string;
let now: number;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'fd trace '));
  now = Date.UTC(2026, 11, 10, 9, 0, 0);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const lines = async (file: string) =>
  (await readFile(file, 'utf8'))
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));

describe('the trace', () => {
  it('says once when it cannot be written, and once when it can again (#618)', async () => {
    let full = true;
    const t = new Tracer({
      dir,
      now: () => now,
      append: async () => {
        if (full) throw new Error('ENOSPC: no space left on device');
      },
    });
    t.setLevel({ level: 'info' });
    const said = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      for (let i = 0; i < 3; i++) {
        t.info('flights', 'status', { flightId: 'a' }, { i });
        await t.flush();
      }
      expect(t.writeFailed()).toBe(true);
      full = false;
      t.info('flights', 'status', { flightId: 'a' }, { i: 4 });
      await t.flush();
      expect(t.writeFailed()).toBe(false);
      expect(said.mock.calls.map((c) => String(c[0]))).toEqual([
        expect.stringMatching(/^daemon: the detailed trace could not be written \(ENOSPC/),
        'daemon: the detailed trace is being written again\n',
      ]);
    } finally {
      said.mockRestore();
    }
  });

  it('writes nothing while off, and never builds what it would have written', async () => {
    const t = new Tracer({ dir, now: () => now });
    let built = 0;
    t.info('flights', 'status', { flightId: 'a' }, () => {
      built++;
      return { to: 'done' };
    });
    await t.flush();
    expect(built).toBe(0);
    expect(await readdir(dir)).toEqual([]);
  });

  it('writes one JSON line per event at or above its level, in order, with a sequence', async () => {
    const t = new Tracer({ dir, now: () => now });
    t.setLevel({ level: 'debug' });
    t.info('flights', 'status', { flightId: 'a' }, { from: 'working', to: 'done' });
    t.debug('ws', 'message', { connId: 'c1' }, () => ({ type: 'attach' }));
    t.trace('ws', 'frame', {}, { size: 10 });
    await t.flush();
    const file = t.file() as string;
    expect(path.basename(file)).toBe('trace-2026-12-10T09-00-00.jsonl');
    const read = await lines(file);
    expect(read.map((l) => [l.seq, l.lvl, l.proc, l.c, l.e])).toEqual([
      [1, 'info', 'daemon', 'flights', 'status'],
      [2, 'debug', 'daemon', 'ws', 'message'],
    ]);
    expect(read[0]).toMatchObject({
      t: now,
      id: { flightId: 'a' },
      d: { from: 'working', to: 'done' },
    });
  });

  it('never writes a token or what was typed, unless content is on for what was typed', async () => {
    const t = new Tracer({ dir, now: () => now });
    t.setLevel({ level: 'trace' });
    t.trace('ws', 'input', { flightId: 'a' }, { data: 'my password is hunter2', token: 'abc' });
    t.setLevel({ level: 'trace', content: true });
    t.trace('ws', 'input', { flightId: 'a' }, { data: 'visible now', token: 'abc' });
    await t.flush();
    const text = await readFile(t.file() as string, 'utf8');
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('"abc"');
    expect(text).toContain('[22 chars]');
    expect(text).toContain('visible now');
  });

  it('drops what was written with content from the recent lines once content is off (#596)', () => {
    const t = new Tracer({ dir, now: () => now });
    t.setLevel({ level: 'debug', content: true });
    t.debug('ws', 'input', { flightId: 'a' }, { data: 'my password is hunter2' });
    expect(JSON.stringify(t.recent(60_000))).toContain('hunter2');
    // A settings save that keeps content on keeps them.
    t.setLevel({ level: 'debug', content: true });
    expect(t.recent(60_000)).toHaveLength(1);
    t.setLevel({ level: 'debug' });
    expect(JSON.stringify(t.recent(60_000))).not.toContain('hunter2');
    // Logging turned off drops the rest; a save while it stays off (a recording runs) keeps them.
    t.debug('ws', 'input', { flightId: 'a' }, { data: 'x' });
    t.setLevel({ level: 'off' });
    expect(t.recent(60_000)).toEqual([]);
    t.setFloor('debug');
    t.debug('flights', 'status', { flightId: 'a' }, { to: 'done' });
    t.setLevel({ level: 'off' });
    expect(t.recent(60_000)).toHaveLength(1);
  });

  it("writes the windows' and Electron main's events, at debug and above", async () => {
    const t = new Tracer({ dir, now: () => now });
    const event = { t: 5, proc: 'renderer' as const, c: 'board', e: 'preset', d: { n: 4 } };
    t.setLevel({ level: 'info' });
    t.accept([event]);
    t.setLevel({ level: 'debug' });
    t.accept([event, { ...event, proc: 'main' as const, c: 'ipc', e: 'fd:quit' }]);
    await t.flush();
    const read = await lines(t.file() as string);
    expect(read.map((l) => [l.proc, l.c, l.e, l.at])).toEqual([
      ['renderer', 'board', 'preset', 5],
      ['main', 'ipc', 'fd:quit', 5],
    ]);
  });

  it('takes the regular line of main and the windows at info too (#709)', () => {
    const t = new Tracer({ dir: null, now: () => now });
    const event = { t: 5, proc: 'main' as const, c: HEALTH, e: 'app', d: { mainMb: 90 } };
    t.accept([event]);
    t.setLevel({ level: 'info' });
    t.accept([event, { ...event, c: 'ipc' }]);
    expect(t.recent(1000).map((l) => [l.lvl, l.c, l.d])).toEqual([
      ['info', HEALTH, { mainMb: 90 }],
    ]);
  });

  it('starts a new file past its size, and keeps only the last runs', async () => {
    for (const run of ['2026-12-01T00-00-00', '2026-12-02T00-00-00', '2026-12-03T00-00-00']) {
      await writeFile(path.join(dir, `trace-${run}.jsonl`), '{}\n');
      await writeFile(path.join(dir, `trace-${run}.1.jsonl`), '{}\n');
    }
    await writeFile(path.join(dir, 'daemon.log'), 'not mine');
    const t = new Tracer({ dir, now: () => now, maxBytes: 200, keepRuns: 2 });
    t.setLevel({ level: 'info' });
    for (let i = 0; i < 10; i++) {
      t.info('x', 'y', {}, { i, pad: 'z'.repeat(40) });
      await t.flush();
    }
    const files = (await readdir(dir)).sort();
    // This run, and the newest one before it; never a file that is not a trace.
    expect(files.filter((f) => f.startsWith('trace-2026-12-0'))).toEqual([
      'trace-2026-12-03T00-00-00.1.jsonl',
      'trace-2026-12-03T00-00-00.jsonl',
    ]);
    expect(files).toContain('daemon.log');
    const mine = files.filter((f) => f.startsWith('trace-2026-12-10'));
    expect(mine.length).toBeGreaterThan(1);
  });

  it("deletes every trace when the user asks, this run's too, and nothing else (#622)", async () => {
    await writeFile(path.join(dir, 'trace-2026-12-09T00-00-00.jsonl'), '{}\n');
    await writeFile(path.join(dir, 'trace-2026-12-09T00-00-00.1.jsonl'), '{}\n');
    await writeFile(path.join(dir, 'daemon.log'), 'not mine');
    await writeFile(path.join(dir, 'trace-notes.txt'), 'not mine');
    const t = new Tracer({ dir, now: () => now });
    t.setLevel({ level: 'info', content: true });
    t.info('x', 'typed', {}, { text: 'secret' });
    await t.flush();
    t.info('x', 'queued', {}, {});
    expect(await t.deleteAll()).toBe(3);
    expect((await readdir(dir)).sort()).toEqual(['daemon.log', 'trace-notes.txt']);
    // Nothing kept for Copy diagnostics, and the next line starts this run's file again.
    expect(t.recent(60_000)).toEqual([]);
    t.info('x', 'after', {}, {});
    await t.flush();
    const [file] = (await readdir(dir)).filter((f) => f.endsWith('.jsonl'));
    expect((await lines(path.join(dir, file as string))).map((l) => l.e)).toEqual(['after']);
  });

  it('deletes traces older than 14 days at start, with logging off (#622)', async () => {
    // now is 2026-12-10: the 11-25 run is past 14 days, the 12-01 run is not.
    for (const run of ['2026-11-25T00-00-00', '2026-12-01T00-00-00']) {
      await writeFile(path.join(dir, `trace-${run}.jsonl`), '{}\n');
    }
    const t = new Tracer({ dir: null, now: () => now });
    t.configure(dir);
    await t.flush();
    expect((await readdir(dir)).sort()).toEqual(['trace-2026-12-01T00-00-00.jsonl']);
  });

  it('keeps only its last parts in a long run, dropping the oldest (#453)', async () => {
    const t = new Tracer({ dir, now: () => now, maxBytes: 100, keepParts: 3 });
    t.setLevel({ level: 'info' });
    // Words, not one long run, which the trace would take for a token and cut short.
    for (let i = 0; i < 12; i++) {
      t.info('x', 'y', {}, { i, pad: 'word '.repeat(30) });
      await t.flush();
    }
    const parts = (await readdir(dir))
      .filter((f) => f.startsWith('trace-2026-12-10'))
      .map((f) => Number(/\.(\d+)\.jsonl$/.exec(f)?.[1] ?? 0))
      .sort((a, b) => a - b);
    // Each write passes the size, so each is a part of its own: 12 were written (0 to 11), and
    // with the next part begun, the two before it are all that is left.
    expect(parts).toEqual([10, 11]);
  });

  it('keeps the recent events in memory for diagnostics', async () => {
    const t = new Tracer({ dir: null, now: () => now });
    t.setLevel({ level: 'info' });
    t.info('a', 'old', {}, {});
    now += 20 * 60_000;
    t.info('a', 'new', {}, {});
    expect(t.recent(10 * 60_000).map((l) => l.e)).toEqual(['new']);
  });

  it('never throws, even when it cannot write', async () => {
    const t = new Tracer({
      dir,
      now: () => now,
      append: async () => {
        throw new Error('ENOSPC');
      },
    });
    t.setLevel({ level: 'info' });
    t.info('a', 'b', {}, {});
    await expect(t.flush()).resolves.toBeUndefined();
  });
});
