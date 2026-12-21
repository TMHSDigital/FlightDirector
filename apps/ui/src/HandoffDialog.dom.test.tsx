// @vitest-environment jsdom
import type { FlightInfo, HandoffRequest } from '@fd/shared';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HandoffDialog } from './HandoffDialog';
import { useBoard } from './store';
import { click, find, render } from './testDom';

const flight = {
  id: 'a',
  name: 'cart',
  cwd: 'C:\\shop',
  status: 'working',
  exit: null,
} as FlightInfo;

const setup = async (worktree: string | null = 'for a worktree') => {
  useBoard.setState({ flights: [flight] });
  const start = vi.fn(async (_id: string, _r: HandoffRequest) => ({ ...flight, id: 'b' }));
  const onStarted = vi.fn();
  render(
    <HandoffDialog
      flight={flight}
      draft={async () => ({ same: 'for the folder', worktree, uncommitted: 2 })}
      start={start}
      onStarted={onStarted}
      onClose={() => {}}
    />,
  );
  await act(async () => {});
  const radios = () => [...document.querySelectorAll<HTMLInputElement>('input[type=radio]')];
  const go = () => find<HTMLButtonElement>('button[type=submit]');
  const prompt = () => find<HTMLTextAreaElement>('textarea');
  return { start, onStarted, radios, go, prompt };
};

afterEach(() => act(() => useBoard.setState({ flights: [] })));

describe('Hand off to a new flight (#508)', () => {
  it('says it stops the flight first, and starts with the prompt shown', async () => {
    const t = await setup();
    expect(t.go().textContent).toBe('Stop it and hand off');
    expect(document.body.textContent).toContain('in the middle of what it is doing now');
    await act(async () => click(t.go()));
    expect(t.start).toHaveBeenCalledWith('a', { name: 'cart 2', prompt: 'for the folder' });
    expect(t.onStarted).toHaveBeenCalled();
  });

  it('leaves it running for a new worktree, and says which changes that does not get', async () => {
    const t = await setup();
    click(t.radios()[1] as HTMLElement);
    expect(t.go().textContent).toBe('Hand off');
    expect(find('.handoff-warning').textContent).toContain('2 files have uncommitted changes');
    await act(async () => click(t.go()));
    expect(t.start).toHaveBeenCalledWith('a', {
      name: 'cart 2',
      prompt: 'for a worktree',
      branch: 'flight/cart-2',
    });
  });

  it('offers no worktree where there is no commit to cut one from', async () => {
    const t = await setup(null);
    expect(t.radios()[1]?.disabled).toBe(true);
  });
});
