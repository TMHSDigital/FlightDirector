// @vitest-environment jsdom
import type { ActsLogLine, AppsState } from '@fd/shared';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AppsSettings } from './AppsSettings';
import { click as press, render } from './testDom';

const click = async (el: HTMLElement | undefined) => {
  if (!el) throw new Error('nothing to click');
  press(el);
  await act(async () => {});
};
const typeInto = (box: HTMLInputElement, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });

const OFF: AppsState = {
  on: false,
  listening: false,
  error: null,
  label: 'This PC',
  apps: [],
  pairing: null,
  ended: null,
  notice: null,
};
const ON: AppsState = { ...OFF, on: true, listening: true };

const HELPER = {
  id: 'a',
  name: 'Helper',
  pairedAt: 1,
  lastSeenAt: null,
  connected: true,
  answers: false,
  steers: false,
};

const show = async (state: AppsState, log: ActsLogLine[] = []) => {
  let now = state;
  const to = (next: Partial<AppsState>) =>
    vi.fn(async () => {
      now = { ...now, ...next };
      return now;
    });
  const api = {
    get: vi.fn(async () => now),
    setOn: to({ on: true, listening: true }),
    setLabel: to({ label: 'Desk' }),
    startPairing: to({ pairing: { endsAt: 1, app: null, triesLeft: 3 } }),
    cancelPairing: to({ pairing: null }),
    digits: vi.fn(async (digits: string): Promise<AppsState> => {
      if (digits !== '250101') throw new Error('Those are not the digits that Helper shows.');
      now = { ...now, pairing: null, apps: [HELPER] };
      return now;
    }),
    remove: to({ apps: [] }),
    setSwitch: vi.fn(async (_id: string, what: 'answers' | 'steers', on: boolean) => {
      now = { ...now, apps: now.apps.map((a) => ({ ...a, [what]: on })) };
      return now;
    }),
    clearActsLog: vi.fn(async () => {}),
    dismissNotice: to({ notice: null }),
    actsLog: vi.fn(async () => log),
  };
  const { host } = render(<AppsSettings api={api} shown />);
  await act(async () => {});
  const button = (text: string) =>
    [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  return { api, host, button };
};

describe('Settings, Connected apps (#691)', () => {
  it('shows only the switch while it is off', async () => {
    const { api, host, button } = await show(OFF);
    expect(button('Connect an app')).toBeUndefined();
    await click(host.querySelector('input[type=checkbox]') as HTMLInputElement);
    expect(api.setOn).toHaveBeenCalledWith(true);
    expect(button('Connect an app')).toBeDefined();
  });

  it('lets one app answer cards by voice, off until the user turns it on (#712)', async () => {
    const { api, host } = await show({ ...ON, apps: [HELPER] });
    const box = host.querySelector('.app-answers input') as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(host.textContent).not.toContain('reads out what a flight asks');
    await click(box);
    expect(api.setSwitch).toHaveBeenCalledWith('a', 'answers', true);
    expect((host.querySelector('.app-answers input') as HTMLInputElement).checked).toBe(true);
    expect(host.textContent).toContain('it trusts Helper to send only what you said');
  });

  it('lets one app message, start, and stop flights with a switch of its own (#716)', async () => {
    const { api, host } = await show({ ...ON, apps: [{ ...HELPER, answers: true }] });
    const boxes = () => [...host.querySelectorAll<HTMLInputElement>('.app-answers input')];
    expect(boxes().map((b) => b.checked)).toEqual([true, false]);
    await click(boxes()[1]);
    expect(api.setSwitch).toHaveBeenCalledWith('a', 'steers', true);
    expect(boxes().map((b) => b.checked)).toEqual([true, true]);
    expect(host.textContent).toContain('Helper passes on what you tell a flight');
  });

  it('keeps the focus on the switch while it saves, so Escape still closes Settings', async () => {
    const { api, host } = await show({ ...ON, apps: [HELPER] });
    vi.mocked(api.setSwitch).mockReturnValue(new Promise(() => {}));
    const box = host.querySelector('.app-answers input') as HTMLInputElement;
    await click(box);
    expect(box.disabled).toBe(false);
    await click(box);
    expect(api.setSwitch).toHaveBeenCalledTimes(1);
  });

  it('lists what was read out and heard, and clears the list', async () => {
    const line = { at: 2, app: 'Helper', text: 'yes to api', read: 'Api wants to run npm test.' };
    const refused = 'the card no longer waited';
    const { api, host, button } = await show(ON, [
      { ...line, heard: 'do it', voice: 'unsure' },
      { ...line, at: 1, heard: 'yes', voice: 'user', refused },
    ]);
    expect(host.querySelector('summary')?.textContent).toBe('What apps did (2)');
    const [item, late] = [...host.querySelectorAll('.app-acts-list li')];
    expect(late?.textContent).toContain('(not done: the card no longer waited)');
    expect(item?.textContent).toContain('Api wants to run npm test.');
    expect(item?.textContent).toContain('Heard: "do it" (not sure whose voice)');
    await click(button('Clear'));
    expect(api.clearActsLog).toHaveBeenCalled();
    expect(host.querySelector('.app-acts-list')).toBeNull();
  });

  it('asks for the digits the app shows, and never shows any itself', async () => {
    const { api, host, button } = await show({
      ...ON,
      pairing: { endsAt: 1, app: 'Helper', triesLeft: 3 },
    });
    expect(host.textContent).toContain('A program that says it is Helper');
    const input = host.querySelector('#apps-digits') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect((button('Connect') as HTMLButtonElement).disabled).toBe(true);
    typeInto(input, '12a3456');
    await click(button('Connect'));
    await act(async () => {});
    expect(api.digits).toHaveBeenCalledWith('123456');
    expect(host.querySelector('[role=alert]')?.textContent).toContain('not the digits');
    expect(input.value).toBe('');
    // Ready for the next try.
    expect(document.activeElement).toBe(input);
  });

  it('takes pasted digits with spaces, and says where to go once it is connected', async () => {
    const { api, host, button } = await show({
      ...ON,
      pairing: { endsAt: 1, app: 'Helper', triesLeft: 3 },
    });
    expect(host.textContent).not.toMatch(/keyboard/i);
    const input = host.querySelector('#apps-digits') as HTMLInputElement;
    // A paste is cut to maxLength before the page sees it.
    expect(input.maxLength).toBe(-1);
    typeInto(input, ' 250 101\n');
    expect(input.value).toBe('250101');
    // What Enter in the field does.
    await act(async () => input.form?.requestSubmit());
    expect(api.digits).toHaveBeenCalledWith('250101');
    expect(host.querySelector('[role=status]')?.textContent).toBe(
      'Helper is connected. Go back to Helper.',
    );
    await click(button('Remove'));
    expect(host.textContent).not.toContain('Go back');
  });

  it('says why when the app could not be kept after the right digits', async () => {
    const pairing = { endsAt: 1, app: 'Helper', triesLeft: 3 };
    const { api, host, button } = await show({ ...ON, pairing });
    api.digits.mockImplementationOnce(async () => {
      // As the daemon does when connected-apps.json cannot be written.
      await api.cancelPairing();
      throw new Error('The disk is full.');
    });
    typeInto(host.querySelector('#apps-digits') as HTMLInputElement, '250101');
    await click(button('Connect'));
    await act(async () => {});
    expect(button('Connect an app')).toBeDefined();
    expect(host.querySelector('[role=alert]')?.textContent).toBe('The disk is full.');
    expect(host.textContent).not.toContain('Go back');
  });

  it('names a program that tried to be an app, and removes an app', async () => {
    const { api, host, button } = await show({
      ...ON,
      notice: 'Another program tried to connect as Helper.',
      apps: [HELPER],
    });
    expect(host.textContent).toContain('connected now');
    await click(button('Dismiss'));
    expect(host.textContent).not.toContain('Another program');
    await click(button('Remove'));
    expect(api.remove).toHaveBeenCalledWith('a');
  });
});
