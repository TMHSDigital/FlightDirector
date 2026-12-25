import { HEALTH, HEALTH_EVERY_MS } from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useBoard } from './store';
import { flushUiTrace, setUiTraceSender, traceUi } from './uiTrace';

let sent: unknown[][];

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  setUiTraceSender(async (events) => {
    sent.push(events);
  });
});
afterEach(() => {
  vi.useRealTimers();
  setUiTraceSender(null);
  useBoard.setState({ settings: {} });
});

describe("the page's own trace events", () => {
  it('are dropped while detailed logging is off or at info', async () => {
    traceUi('board', 'preset', {}, { n: 4 });
    useBoard.setState({ settings: { logging: { level: 'info' } } });
    traceUi('board', 'preset', {}, { n: 4 });
    await flushUiTrace();
    expect(sent).toEqual([]);
  });

  it('go to the daemon in one batch every two seconds at debug and above', async () => {
    useBoard.setState({ settings: { logging: { level: 'debug' } } });
    traceUi('board', 'preset', {}, { n: 4 });
    traceUi('dialog', 'open', {}, { name: 'settings' });
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual([
      expect.objectContaining({ proc: 'renderer', c: 'board', e: 'preset', d: { n: 4 } }),
      expect.objectContaining({ c: 'dialog', e: 'open' }),
    ]);
  });

  it('says every 5 minutes how the page is, at info too (#709)', async () => {
    useBoard.setState({ settings: { logging: { level: 'info' } } });
    await vi.advanceTimersByTimeAsync(HEALTH_EVERY_MS + 2000);
    expect(sent.flat()).toEqual([
      expect.objectContaining({
        c: HEALTH,
        d: expect.objectContaining({ longestTaskMs: 0, longTasks: 0 }),
      }),
    ]);
    setUiTraceSender(null);
    await vi.advanceTimersByTimeAsync(HEALTH_EVERY_MS * 2);
    expect(sent).toHaveLength(1);
  });

  it('never more than 500 at once, and a sender that fails loses only that batch', async () => {
    useBoard.setState({ settings: { logging: { level: 'trace' } } });
    setUiTraceSender(async (events) => {
      sent.push(events);
      throw new Error('offline');
    });
    for (let i = 0; i < 700; i++) traceUi('x', 'y');
    await flushUiTrace();
    expect(sent.map((b) => b.length)).toEqual([500, 200]);
    traceUi('x', 'after');
    await flushUiTrace();
    expect(sent).toHaveLength(3);
  });
});
