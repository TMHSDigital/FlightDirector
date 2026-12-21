// @vitest-environment jsdom
import { ASSISTANT_DECISION_TOOLS, type AssistantLogEntry } from '@fd/shared';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssistantLogView, groupByTurn, LOG_PAGE, type LogQuery } from './AssistantLogView';
import { render } from './testDom';

const line = (at: number, more: Partial<AssistantLogEntry> = {}): AssistantLogEntry => ({
  at,
  by: 'Assistant',
  tool: 'prompt_flight',
  text: `Typed ${at}`,
  ...more,
});

afterEach(() => localStorage.clear());

describe('the Assistant log by turn (#542)', () => {
  it('groups each run of lines of one turn, with who started it and what it came to', () => {
    const groups = groupByTurn([
      line(9, { turn: 8, startedBy: 'repeat', outcome: 'refused: busy' }),
      line(8, { turn: 8, startedBy: 'repeat', text: 'Asked: close api' }),
      line(5, { turn: 4, startedBy: 'user' }),
      line(2),
      line(1),
    ]);
    expect(groups.map((g) => [g.turn, g.startedBy, g.lines.length, g.refused, g.asked])).toEqual([
      [8, 'repeat', 2, 1, 1],
      [4, 'user', 1, 0, 0],
      [null, undefined, 2, 0, 0],
    ]);
  });
});

describe('reading the Assistant log (#442)', () => {
  const setup = (pages: AssistantLogEntry[][]) => {
    const queries: (LogQuery | undefined)[] = [];
    const readLog = vi.fn(async (q?: LogQuery) => {
      queries.push(q);
      return pages[queries.length - 1] ?? [];
    });
    const view = render(<AssistantLogView readLog={readLog} />);
    const button = (text: string) =>
      [...view.host.querySelectorAll('button')].find((b) => b.textContent === text) as
        | HTMLButtonElement
        | undefined;
    return { ...view, queries, button };
  };

  it('shows turns newest first, and lines from before turns as a plain list', async () => {
    const t = setup([[line(1), line(5, { turn: 4, startedBy: 'user' })]]);
    await act(async () => t.button('Show the log')?.click());
    const turn = t.host.querySelector('details.assistant-turn');
    expect(turn?.querySelector('summary')?.textContent).toMatch(/a turn you started, 1 line/);
    expect(turn?.hasAttribute('open')).toBe(true);
    expect(t.host.querySelectorAll('ol li')).toHaveLength(2);
  });

  it("gives a line under a turn its time alone on the turn's day, and others the date (#670)", async () => {
    const day = new Date(2026, 11, 20, 9, 0).getTime();
    const nextDay = new Date(2026, 11, 21, 9, 0).getTime();
    const t = setup([
      [line(day - 86_400_000), line(day + 60_000, { turn: day }), line(nextDay, { turn: day })],
    ]);
    await act(async () => t.button('Show the log')?.click());
    const times = [...t.host.querySelectorAll('ol li time')].map((el) => el.textContent);
    expect(times).toEqual([
      new Date(nextDay).toLocaleString(),
      new Date(day + 60_000).toLocaleTimeString(),
      new Date(day - 86_400_000).toLocaleString(),
    ]);
  });

  it('filters to the decisions in Full, refusals, or failures', async () => {
    const t = setup([[], [], []]);
    const select = t.host.querySelector('select') as HTMLSelectElement;
    for (const value of ['decisions', 'refused']) {
      await act(async () => {
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    expect(t.queries).toEqual([{ tools: ASSISTANT_DECISION_TOOLS }, { outcome: 'refused' }]);
    // A filter that finds nothing says so, not "Nothing yet." (#654).
    expect(t.host.textContent).toMatch(/No line matches: Refused\./);
    expect(t.host.textContent).not.toMatch(/Nothing yet\./);
  });

  it('says it is reading until the lines come, and Nothing yet. for an empty log (#654)', async () => {
    let answer: (lines: AssistantLogEntry[]) => void = () => {};
    const readLog = vi.fn(
      () =>
        new Promise<AssistantLogEntry[]>((resolve) => {
          answer = resolve;
        }),
    );
    const { host } = render(<AssistantLogView readLog={readLog} />);
    const show = [...host.querySelectorAll('button')].find(
      (b) => b.textContent === 'Show the log',
    ) as HTMLButtonElement;
    await act(async () => show.click());
    expect(host.textContent).toContain('Reading the log...');
    await act(async () => answer([]));
    expect(host.textContent).not.toContain('Reading the log...');
    expect(host.textContent).toContain('Nothing yet.');
  });

  it('reads older lines from before the oldest shown, when a page was full', async () => {
    const page = Array.from({ length: LOG_PAGE }, (_, i) => line(100 + i));
    const t = setup([page, [line(50)]]);
    await act(async () => t.button('Show the log')?.click());
    await act(async () => t.button('Older')?.click());
    expect(t.queries[1]).toEqual({ before: 100 });
    expect(t.host.querySelectorAll('li')).toHaveLength(LOG_PAGE + 1);
    expect(t.button('Older')).toBeUndefined();
  });

  it('marks the lines new since it was last read, and only those', async () => {
    localStorage.setItem('fd:assistant-log-read', '5');
    const t = setup([
      [line(4), line(6)],
      [line(4), line(6)],
    ]);
    await act(async () => t.button('Show the log')?.click());
    expect(
      [...t.host.querySelectorAll('li.assistant-log-new')].map((li) => li.textContent),
    ).toEqual([expect.stringContaining('Typed 6')]);
    expect(localStorage.getItem('fd:assistant-log-read')).toBe('6');
  });
});
