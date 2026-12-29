// @vitest-environment jsdom
import type { FlightInfo, Settings } from '@fd/shared';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RestartAssistant, useAssistantStart } from './RestartAssistant';
import { useBoard } from './store';
import { click, render } from './testDom';

const initial = useBoard.getState();
afterEach(() => useBoard.setState(initial, true));

const running = (more = {}) =>
  ({ id: 'a', role: 'assistant', pid: 1, exit: null, ...more }) as FlightInfo;

/** The board, which notes what the Assistant starts with, and the row in Settings. */
function Both({ settings, onRestart }: { settings: Settings; onRestart: () => Promise<unknown> }) {
  useAssistantStart();
  return <RestartAssistant settings={settings} onRestart={onRestart} />;
}

function show(settings: Settings, flights: FlightInfo[]) {
  useBoard.setState({ settings, flights });
  const onRestart = vi.fn(async () => ({}));
  const view = render(<Both settings={settings} onRestart={onRestart} />);
  const save = (next: Settings) => {
    act(() => useBoard.setState({ settings: next }));
    view.rerender(<Both settings={next} onRestart={onRestart} />);
  };
  return { ...view, onRestart, save, button: () => view.host.querySelector('button') };
}

describe('RestartAssistant (#743)', () => {
  it('shows only while a change waits for the next start, and goes when it is taken back', () => {
    const { save, button, host } = show({ assistant: { model: 'opus' } }, [running()]);
    expect(host.textContent).toBe('');
    save({ assistant: { model: 'opus', notes: 'Be short.' } });
    expect(button()?.textContent).toBe('Restart the Assistant');
    expect(button()?.hasAttribute('data-assistant-protected')).toBe(true);
    save({ assistant: { model: 'opus' } });
    expect(button()).toBeNull();
    // Its quick actions, hands-off folders, and level apply at once.
    save({ assistant: { model: 'opus', handsOff: ['D:\\work'] } });
    expect(button()).toBeNull();
  });

  it('restarts it, and goes once the new session has what was saved', async () => {
    const { save, button, host, onRestart } = show({ assistant: {} }, [running()]);
    save({ assistant: { notes: 'Be short.' } });
    await act(async () => click(button() as HTMLElement));
    expect(onRestart).toHaveBeenCalledOnce();
    act(() => useBoard.setState({ flights: [running({ pid: 2 })] }));
    save({ assistant: { notes: 'Be short.' } });
    expect(button()).toBeNull();
    expect(host.textContent).toBe('The Assistant started again.');
  });

  it('goes by the session itself for dictation and Remote Control', () => {
    expect(show({ assistant: { voice: true } }, [running({ pid: 11 })]).button()).not.toBeNull();
    expect(show({ assistant: {} }, [running({ pid: 12, remote: 'Home' })]).button()).not.toBeNull();
    const both = { assistant: { voice: true, remoteControl: true } };
    expect(show(both, [running({ pid: 13, voice: true, remote: 'Home' })]).button()).toBeNull();
  });

  it('is not there while the Assistant does not run: it starts with what is saved', () => {
    expect(show({ assistant: { voice: true } }, []).button()).toBeNull();
  });
});
