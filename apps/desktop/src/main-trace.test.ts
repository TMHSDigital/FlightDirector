import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appMemory, MainTrace } from './main-trace.js';

let sent: unknown[][];
beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
});
afterEach(() => vi.useRealTimers());

it("adds up the app's own memory by kind of process (#709)", () => {
  const of = (type: string, mb: number) => ({ type, memory: { workingSetSize: mb * 1024 } });
  expect(
    appMemory([of('Browser', 100), of('Tab', 200), of('Tab', 50), of('GPU', 80), of('Utility', 9)]),
  ).toEqual({ mainMb: 100, windowsMb: 250, otherMb: 89 });
});

describe("Electron main's trace events", () => {
  it('go to the daemon in one batch every two seconds, marked as main', async () => {
    const t = new MainTrace(async (events) => void sent.push(events));
    t.event('daemon', 'ready', {}, { port: 1 });
    t.event('ipc', 'fd:quit', {}, { allowed: true });
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toEqual([
      [
        expect.objectContaining({ proc: 'main', c: 'daemon', e: 'ready', d: { port: 1 } }),
        expect.objectContaining({ proc: 'main', c: 'ipc', e: 'fd:quit' }),
      ],
    ]);
  });

  it('keeps at most 2000 waiting while the daemon is gone, and sends them once it is back (#429)', async () => {
    let down = true;
    const t = new MainTrace(async (events) => {
      if (down) throw new Error('ECONNREFUSED');
      sent.push(events);
    });
    for (let i = 0; i < 2100; i++) t.event('x', `e${i}`);
    await t.flush();
    expect(sent).toEqual([]);
    // The crash event, while it is still down.
    t.event('daemon', 'exited unexpectedly');
    await vi.advanceTimersByTimeAsync(2000);
    down = false;
    await vi.advanceTimersByTimeAsync(2000);
    const all = sent.flat() as { e: string }[];
    expect(all).toHaveLength(2000);
    expect(all[0]?.e).toBe('e101');
    expect(all.at(-1)?.e).toBe('exited unexpectedly');
  });
});
