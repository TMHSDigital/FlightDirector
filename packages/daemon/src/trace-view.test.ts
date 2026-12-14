import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DAEMON_LOG_TAIL, readDaemonLog, readTrace } from './trace-view.js';

let dir: string | null = null;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = null;
});

const event = (seq: number, more: Record<string, unknown> = {}) =>
  JSON.stringify({
    t: 1_000 + seq,
    seq,
    lvl: 'info',
    proc: 'daemon',
    c: 'flights',
    e: 'status',
    id: { flightId: seq % 2 ? 'odd' : 'even' },
    ...more,
  });

async function logs() {
  dir = await mkdtemp(path.join(os.tmpdir(), 'fd trace view '));
  const lines = (from: number, to: number) =>
    `${Array.from({ length: to - from + 1 }, (_, i) => event(from + i)).join('\n')}\n`;
  await writeFile(path.join(dir, 'trace-2026-12-01T09-00-00.jsonl'), lines(1, 3));
  // The newest run, in two parts, and a line that is not an event.
  await writeFile(path.join(dir, 'trace-2026-12-02T09-00-00.jsonl'), lines(1, 5));
  await writeFile(path.join(dir, 'trace-2026-12-02T09-00-00.1.jsonl'), `${lines(6, 9)}not json\n`);
  await writeFile(path.join(dir, 'notes.txt'), 'not a trace');
  return dir;
}

describe('the trace in the app (#520)', () => {
  it('reads the newest run, newest first, across its parts', async () => {
    const view = await readTrace(await logs(), {});
    expect(view.runs).toEqual(['2026-12-01T09-00-00', '2026-12-02T09-00-00']);
    expect(view.run).toBe('2026-12-02T09-00-00');
    expect(view.lines.map((l) => l.seq)).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(view.more).toBe(false);
  });

  it('filters as pnpm logs does, and pages back by sequence', async () => {
    const at = await logs();
    const odd = await readTrace(at, { flight: 'odd', limit: 2 });
    expect([odd.lines.map((l) => l.seq), odd.more]).toEqual([[9, 7], true]);
    const older = await readTrace(at, { flight: 'odd', limit: 2, before: 7 });
    expect(older.lines.map((l) => l.seq)).toEqual([5, 3]);
    const first = await readTrace(at, { run: '2026-12-01T09-00-00' });
    expect(first.lines.map((l) => l.seq)).toEqual([3, 2, 1]);
    // A run it does not have reads the newest.
    expect((await readTrace(at, { run: 'nope' })).run).toBe('2026-12-02T09-00-00');
  });

  it('has nothing to show without a logs folder or a trace', async () => {
    expect(await readTrace(null, {})).toEqual({ runs: [], run: null, lines: [], more: false });
    dir = await mkdtemp(path.join(os.tmpdir(), 'fd trace view '));
    expect((await readTrace(dir, {})).run).toBeNull();
    expect(await readDaemonLog(dir)).toEqual({ text: '', cut: false });
  });

  it('gives the end of daemon.log from the start of a line', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'fd trace view '));
    await writeFile(path.join(dir, 'daemon.log'), 'one\ntwo\n');
    expect(await readDaemonLog(dir)).toEqual({ text: 'one\ntwo\n', cut: false });
    const long = `${'x'.repeat(DAEMON_LOG_TAIL)}\nlast line\n`;
    await writeFile(path.join(dir, 'daemon.log'), long);
    expect(await readDaemonLog(dir)).toEqual({ text: 'last line\n', cut: true });
  });
});
