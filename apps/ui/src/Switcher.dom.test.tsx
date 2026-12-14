// @vitest-environment jsdom
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Switcher } from './Switcher';
import { useBoard } from './store';
import { find, press, render } from './testDom';

const noSearch = async () => [];

describe('Switcher', () => {
  beforeEach(() => {
    // jsdom has no scrollIntoView, which keeps the picked row in view.
    Element.prototype.scrollIntoView = () => undefined;
  });

  it('opens with focus in its input, and Esc there closes it', () => {
    const onClose = vi.fn();
    render(
      <Switcher
        onPick={vi.fn()}
        onClose={onClose}
        commands={[]}
        onSearch={noSearch}
        onFind={vi.fn()}
      />,
    );
    const input = find('input');
    expect(document.activeElement).toBe(input);
    press(input, 'Escape');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('closes on Esc when focus is on the dialog itself, as after a click beside the input', () => {
    const onClose = vi.fn();
    render(
      <Switcher
        onPick={vi.fn()}
        onClose={onClose}
        commands={[]}
        onSearch={noSearch}
        onFind={vi.fn()}
      />,
    );
    const dialog = find('[role="dialog"]');
    dialog.focus();
    press(dialog, 'Escape');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('runs a command typed after ">", with its hotkey shown (#251)', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame'] });
    const run = vi.fn();
    const onClose = vi.fn();
    const commands = [
      { id: 'a', label: 'Layout: 4 tiles', hotkey: 'Ctrl+Alt+4', run },
      { id: 'b', label: 'Settings', run: vi.fn() },
    ];
    render(
      <Switcher
        onPick={vi.fn()}
        onClose={onClose}
        commands={commands}
        onSearch={noSearch}
        onFind={vi.fn()}
      />,
    );
    const input = find<HTMLInputElement>('input');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    act(() => {
      set?.call(input, '> lay');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect([...document.querySelectorAll('.command')].map((b) => b.textContent)).toEqual([
      'Layout: 4 tilesCtrl+Alt+4',
    ]);
    press(input, 'Enter');
    expect(onClose).toHaveBeenCalledOnce();
    vi.runAllTimers();
    expect(run).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it('marks the user-only commands, and runs none while the Assistant uses the window (#496)', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame'] });
    const mine = vi.fn();
    const commands = [
      { id: 'assistant:today', label: 'Assistant: Today', protected: true, run: mine },
      { id: 'app:settings', label: 'Settings', run: vi.fn() },
    ];
    render(
      <Switcher
        onPick={vi.fn()}
        onClose={vi.fn()}
        commands={commands}
        onSearch={noSearch}
        onFind={vi.fn()}
      />,
    );
    const input = find<HTMLInputElement>('input');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    act(() => {
      set?.call(input, '> assistant');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('.command')];
    expect(buttons.map((b) => b.hasAttribute('data-assistant-protected'))).toEqual([true]);
    useBoard.setState({ assistantDriving: true });
    press(input, 'Enter');
    vi.runAllTimers();
    expect(mine).not.toHaveBeenCalled();
    useBoard.setState({ assistantDriving: false });
    vi.useRealTimers();
  });

  it("searches every flight's text after ?, and finds it in the chosen flight (#331)", async () => {
    vi.useFakeTimers();
    const flight = {
      id: 'f1',
      cwd: 'C:\\work\\shop',
      name: 'shop',
      status: 'done',
      exit: null,
    } as unknown as import('@fd/shared').FlightInfo;
    useBoard.setState({ flights: [flight] });
    const onSearch = vi.fn(async (q: string) => [{ flightId: 'f1', line: 3, text: `x ${q} y` }]);
    const onFind = vi.fn();
    const onClose = vi.fn();
    render(
      <Switcher
        onPick={vi.fn()}
        onClose={onClose}
        commands={[]}
        onSearch={onSearch}
        onFind={onFind}
      />,
    );
    const input = find<HTMLInputElement>('input');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    act(() => {
      set?.call(input, '?TypeError');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(onSearch).toHaveBeenCalledWith('TypeError');
    expect(document.querySelector('.search-hit')?.textContent).toContain('x TypeError y');
    press(input, 'Enter');
    expect(onClose).toHaveBeenCalledOnce();
    vi.runAllTimers();
    expect(onFind).toHaveBeenCalledWith(flight, 'TypeError');
    vi.useRealTimers();
    useBoard.setState({ flights: [] });
  });
});
