// @vitest-environment jsdom
import type { ActsState } from '@fd/shared';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectedActs, leftText } from './ConnectedActs';
import type { AppsApi } from './daemon';
import { useBoard } from './store';
import { click as press, render } from './testDom';

const click = async (el: HTMLElement) => {
  press(el);
  await act(async () => {});
};

const NONE: ActsState = { ask: null, open: null, note: null, last: null };
const ASK = {
  ...{ name: 'Helper', file: 'C:\\Apps\\Helper.exe', runsSince: 1, left: 120_000 },
  ...{ triesLeft: 3, otherFile: false },
};
afterEach(() => useBoard.setState({ appActs: null }));

function show(state: Partial<ActsState>) {
  useBoard.setState({ appActs: { ...NONE, ...state } });
  const api = {
    allowActs: vi.fn(async (_digits: string) => {}),
    endActs: vi.fn(async () => {}),
    actsFieldFocused: vi.fn(async (_focused: boolean) => {}),
    letAskAgain: vi.fn(async () => {}),
  };
  const open = vi.fn();
  const { host } = render(<ConnectedActs api={api as unknown as AppsApi} open={open} />);
  const button = (text: string) =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;
  return { api, open, host, button };
}

describe('what a connected app may do (#691)', () => {
  it('shows nothing while no app may act or asks', () => {
    expect(show({}).host.querySelector('button')).toBeNull();
  });

  it('keeps everything from the Assistant', () => {
    const { host } = show({ ask: ASK, open: { name: 'Helper', left: 1, done: 0 } });
    for (const b of host.querySelectorAll('button, input')) {
      expect(b.closest('[data-assistant-protected]')).not.toBeNull();
    }
  });

  it('asks with the program that asks, and never shows the digits', async () => {
    const { host, api, button } = show({ ask: { ...ASK, otherFile: true } });
    const dialog = host.querySelector('[role=dialog]') as HTMLElement;
    expect(dialog.textContent).toContain('C:\\Apps\\Helper.exe');
    expect(dialog.textContent).toContain('This is not the program that you allowed last time.');
    expect(dialog.textContent).toContain('It can never answer a permission.');
    const input = host.querySelector('input') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(api.actsFieldFocused).toHaveBeenLastCalledWith(true);
    expect(button('Allow').disabled).toBe(true);
    await click(button("Don't allow"));
    expect(api.endActs).toHaveBeenCalled();
    expect(api.allowActs).not.toHaveBeenCalled();
  });

  it('says how long is left and what was done, and ends at once', async () => {
    const { host, api, button } = show({
      open: { name: 'Helper', left: 7.5 * 60 * 60_000, done: 2 },
      last: { n: 1, text: 'Through Helper: prompted api', flight: 'f1' },
    });
    expect(host.textContent).toContain('Helper may act. 7 h 30 min left. 2 things done.');
    await click(button('End now'));
    expect(api.endActs).toHaveBeenCalled();
  });

  it('opens the flight of what was just done', async () => {
    const { open, button } = show({
      last: { n: 4, text: 'Through Helper: prompted api', flight: 'f1' },
    });
    await act(async () => {});
    await click(button('Open'));
    expect(open).toHaveBeenCalledWith('f1');
  });

  it('keeps the note of an Allow that ended wrong until the user lets it ask again', async () => {
    const { host, api, button } = show({
      note: { name: 'Helper', text: 'Helper may not act: x.' },
    });
    expect(host.querySelector('[role=alert]')?.textContent).toContain('Helper may not act: x.');
    await click(button('Let it ask again'));
    expect(api.letAskAgain).toHaveBeenCalled();
  });

  it('writes what is left in words', () => {
    expect([1, 60_000, 3_600_000, 8 * 3_600_000, 5_400_000].map(leftText)).toEqual([
      '1 min',
      '1 min',
      '1 h',
      '8 h',
      '1 h 30 min',
    ]);
  });
});
