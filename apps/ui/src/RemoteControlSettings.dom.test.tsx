// @vitest-environment jsdom
import type { FlightInfo } from '@fd/shared';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RemoteControlSettings } from './RemoteControlSettings';
import { useBoard } from './store';
import { click, render } from './testDom';

const initial = useBoard.getState();
afterEach(() => useBoard.setState(initial, true));

function show(settings = {}) {
  const saveAssistant = vi.fn();
  const onRestart = vi.fn(async () => ({}));
  const view = render(
    <RemoteControlSettings
      settings={settings}
      saveAssistant={saveAssistant}
      onRestart={onRestart}
    />,
  );
  const box = (text: string) =>
    [...view.host.querySelectorAll('label')]
      .find((l) => l.textContent?.includes(text))
      ?.querySelector('input') as HTMLInputElement;
  return { ...view, saveAssistant, onRestart, box };
}

describe('RemoteControlSettings (#637)', () => {
  it("turns the Assistant and every flight on and off, all marked as the user's", () => {
    const { host, saveAssistant, box } = show();
    expect(host.querySelector('.remote-control')?.hasAttribute('data-assistant-protected')).toBe(
      true,
    );
    for (const input of host.querySelectorAll('input, button')) {
      expect(input.hasAttribute('data-assistant-protected')).toBe(true);
    }
    click(box('Reachable from Claude Duet'));
    expect(saveAssistant).toHaveBeenLastCalledWith({ remoteControl: true });
    click(box('Also every flight'));
    expect(saveAssistant).toHaveBeenLastCalledWith({ remoteFlights: true });
  });

  it('refuses a name with characters a command line could misread', () => {
    const { host, saveAssistant, box } = show();
    const name = box('Session name');
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      set?.call(name, 'Home & away');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      name.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(host.querySelector('.error')?.textContent).toMatch(/letters, digits/);
    expect(saveAssistant).not.toHaveBeenCalled();
  });

  it('says when the sign-in cannot use Remote Control, and what the running Assistant has', () => {
    useBoard.setState({
      signIn: {
        known: true,
        loggedIn: true,
        method: 'api_key',
        provider: 'firstParty',
        expiresAt: null,
      },
      flights: [{ id: 'a', role: 'assistant', exit: null, remote: 'Home' } as FlightInfo],
    });
    const { host } = show({ assistant: { remoteControl: true } });
    expect(host.querySelector('.remote-ineligible')?.textContent).toMatch(/claude.ai plan/);
    expect(host.textContent).toContain('Running with Remote Control as "Home".');
  });
});
