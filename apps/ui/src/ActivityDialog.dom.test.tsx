// @vitest-environment jsdom
import type { ActivityFeed, ActivityLine, ActivityShow, FlightInfo, MissionInfo } from '@fd/shared';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActivityDialog } from './ActivityDialog';
import { useBoard } from './store';
import { click, find, render } from './testDom';

const line = (cursor: number, more: Partial<ActivityLine> = {}): ActivityLine => ({
  cursor,
  at: cursor,
  kind: 'finished',
  id: 'a',
  name: 'api',
  ...more,
});

const setup = async (feed: Partial<ActivityFeed>) => {
  const read = vi.fn(async (_show: ActivityShow, _limit: number) => ({
    lines: [],
    more: false,
    since: 1,
    ...feed,
  }));
  const onFlight = vi.fn();
  const onMission = vi.fn();
  const view = render(
    <ActivityDialog read={read} onFlight={onFlight} onMission={onMission} onClose={() => {}} />,
  );
  await act(async () => {});
  const button = (text: string) =>
    [...view.host.querySelectorAll('button')].find((b) => b.textContent === text);
  return { ...view, read, onFlight, onMission, button };
};

afterEach(() => {
  localStorage.clear();
  act(() => useBoard.setState({ flights: [], missions: [] }));
});

describe('the Activity view (#506)', () => {
  it('goes to a flight or mission still there, and only names one that is gone', async () => {
    const flight = { id: 'a', name: 'api', cwd: 'C:\\api' } as FlightInfo;
    const mission = { id: 'm', name: 'Refunds', base: 'main' } as MissionInfo;
    useBoard.setState({ flights: [flight], missions: [mission] });
    const t = await setup({
      lines: [
        line(3, { kind: 'mission', id: 'm', name: 'Refunds', phase: 'landed' }),
        line(2),
        line(1, { id: 'gone', name: 'web', kind: 'failed' }),
      ],
    });
    click(t.button('api finished') as HTMLButtonElement);
    expect(t.onFlight).toHaveBeenCalledWith(flight);
    click(t.button('Refunds mission: landed on main') as HTMLButtonElement);
    expect(t.onMission).toHaveBeenCalledWith('m', 'Refunds');
    expect(t.button('web stopped on an error')).toBeUndefined();
    expect(find('.activity-failed > span:not(.activity-new)').textContent).toBe(
      'web stopped on an error',
    );
  });

  it('marks what is new since it was last opened, for as long as it shows', async () => {
    localStorage.setItem('fd:activity-read', '1');
    const t = await setup({ lines: [line(2), line(1)] });
    expect(t.host.querySelectorAll('.activity-new')).toHaveLength(1);
    expect(localStorage.getItem('fd:activity-read')).toBe('2');
  });

  it('filters, and reads further back with Older', async () => {
    const t = await setup({ lines: [line(1)], more: true });
    expect(t.read).toHaveBeenLastCalledWith('all', 200);
    await act(async () => t.button('Older')?.click());
    expect(t.read).toHaveBeenLastCalledWith('all', 400);
    await act(async () => t.button('Errors')?.click());
    expect(t.read).toHaveBeenLastCalledWith('errors', 200);
  });
});
