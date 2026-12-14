// @vitest-environment jsdom
import { formatLine, type TraceQuery, type TraceView } from '@fd/shared';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { TraceViewer, traceQuery } from './TraceViewer';
import { render } from './testDom';

const event = (seq: number) => ({
  t: 1_000 + seq,
  seq,
  lvl: 'info',
  proc: 'daemon',
  c: 'flights',
  e: 'status',
  id: { flightId: 'f1' },
});

function setup(pages: TraceView[], log = { text: 'daemon: started\n', cut: false }) {
  const queries: TraceQuery[] = [];
  const readTrace = vi.fn(async (q: TraceQuery) => {
    queries.push(q);
    return pages[queries.length - 1] as TraceView;
  });
  const view = render(<TraceViewer readTrace={readTrace} readDaemonLog={async () => log} />);
  const button = (text: string) =>
    [...view.host.querySelectorAll('button')].find((b) => b.textContent === text);
  return { ...view, queries, button };
}

describe('reading the trace in the app (#520)', () => {
  it('shows the timeline pnpm logs prints, and pages back', async () => {
    const t = setup([
      { runs: ['r1'], run: 'r1', lines: [event(9), event(8)], more: true },
      { runs: ['r1'], run: 'r1', lines: [event(7)], more: false },
    ]);
    await act(async () => t.button('Show the trace')?.click());
    expect(t.host.querySelector('pre')?.textContent).toBe(
      [formatLine(event(9)), formatLine(event(8))].join('\n'),
    );
    await act(async () => t.button('Older')?.click());
    expect(t.queries).toEqual([{}, { before: 8 }]);
    expect(t.host.querySelector('pre')?.textContent?.split('\n')).toHaveLength(3);
    expect(t.button('Older')).toBeUndefined();
  });

  it('checks the filters as pnpm logs does before asking', () => {
    expect(traceQuery({ id: ' f1 ', c: '', level: 'DEBUG', since: '10m', run: '' })).toEqual({
      query: { id: 'f1', level: 'debug', since: '10m' },
    });
    expect(traceQuery({ id: '', c: '', level: '', since: 'yesterday', run: '' })).toEqual({
      error: expect.stringMatching(/^since must be like 10m/),
    });
  });

  it("shows the end of daemon.log, and is the user's alone", async () => {
    const t = setup([], { text: 'daemon: listening\n', cut: true });
    await act(async () => t.button('Show daemon.log')?.click());
    expect(t.host.textContent).toContain('daemon: listening');
    expect(t.host.textContent).toMatch(/Its last 64 KB/);
    for (const el of t.host.querySelectorAll('button, input, select')) {
      expect(el.closest('[data-assistant-protected]')).not.toBeNull();
    }
  });
});
