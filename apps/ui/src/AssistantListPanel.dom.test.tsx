// @vitest-environment jsdom
import type { FlightInfo } from '@fd/shared';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { type AssistantInList, AssistantListPanel } from './AssistantListPanel';
import { click, render } from './testDom';

const flight = (over: Partial<FlightInfo> = {}): FlightInfo => ({
  id: 'helper',
  cwd: 'C:\\Users\\Jane Doe\\AppData\\Roaming\\FlightDirector\\assistant',
  args: [],
  pid: 1,
  exit: null,
  status: 'idle',
  statusSince: 0,
  sessionId: null,
  hasConversation: false,
  muted: false,
  notice: null,
  name: 'Assistant',
  color: '#9aa3ad',
  worktree: null,
  stopped: false,
  crashSeen: false,
  hooksMissing: false,
  promptPending: false,
  role: 'assistant',
  summary: 'Two flights need you.',
  ...over,
});

function show(over: Partial<AssistantInList> = {}) {
  const assistant: AssistantInList = {
    state: 'running',
    flight: flight(),
    asks: [],
    cards: [],
    full: false,
    onShow: vi.fn(),
    onStart: vi.fn(),
    onStop: vi.fn(),
    onEnd: vi.fn(),
    onSignIn: vi.fn(),
    onAsk: vi.fn(async () => null),
    fill: vi.fn((action) => ({ text: action.prompt, send: !action.prompt.endsWith('...') })),
    onAnswerAsk: vi.fn(async () => {}),
    onAnswerCard: vi.fn(async () => {}),
    ...over,
  };
  const view = render(<AssistantListPanel assistant={assistant} />);
  const button = (text: string) =>
    [...view.host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  const input = () => view.host.querySelector('.assistant-ask input') as HTMLInputElement;
  /** Type into the box as React sees it. */
  const type = (text: string) =>
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      set?.call(input(), text);
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });
  return { ...view, assistant, button, input, type };
}

describe('the Assistant in the list view', () => {
  it('shows nothing while the Assistant is off', () => {
    expect(show({ state: 'off' }).host.querySelector('.assistant-list')).toBeNull();
  });

  it('says what it is doing and the start of its last reply, and opens its tile', () => {
    const { host, assistant, button } = show();
    const panel = host.querySelector('.assistant-list') as HTMLElement;
    expect(panel.textContent).toContain('Assistant');
    expect(panel.textContent).toContain('idle');
    expect(panel.textContent).toContain('Two flights need you.');
    // Its whole reply when the daemon kept one, not only its first line.
    const whole = show({ flight: flight({ reply: 'Two flights need you.\n- api\n- web' }) });
    expect(whole.host.querySelector('.assistant-reply')?.textContent).toBe(
      'Two flights need you.\n- api\n- web',
    );
    click(button('Open') as HTMLElement);
    expect(assistant.onShow).toHaveBeenCalledTimes(1);
    // At rest there is nothing to stop, only its session to end.
    expect(button('Stop')).toBeUndefined();
    expect(button('End session')).toBeDefined();
  });

  it('never lets a late click on Stop end the session (#694)', async () => {
    vi.useFakeTimers();
    try {
      const base = show({ flight: flight({ status: 'working' }) });
      const buttons = () =>
        [...base.host.querySelectorAll<HTMLButtonElement>('.assistant-list-actions button')].map(
          (b) => b.textContent?.trim(),
        );
      expect(buttons().slice(0, 2)).toEqual(['Stop', 'Open']);
      base.rerender(
        <AssistantListPanel
          assistant={{ ...base.assistant, flight: flight({ status: 'idle' }) }}
        />,
      );
      expect(buttons().slice(0, 2)).toEqual(['End session', 'Open']);
      click(base.button('End session') as HTMLElement);
      expect(base.assistant.onEnd).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(2000));
      click(base.button('End session') as HTMLElement);
      expect(base.assistant.onEnd).toHaveBeenCalledTimes(1);
      expect(base.assistant.onStop).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes a message while it works, and Stop ends only that work (#694)', async () => {
    const { host, assistant, button, input, type } = show({
      flight: flight({ status: 'working' }),
    });
    expect(button('End session')).toBeUndefined();
    click(button('Stop') as HTMLElement);
    expect(assistant.onStop).toHaveBeenCalledTimes(1);
    expect(assistant.onEnd).not.toHaveBeenCalled();
    type('Only the api repo');
    await act(async () => {
      (button('Send') as HTMLElement).click();
    });
    expect(assistant.onAsk).toHaveBeenCalledExactlyOnceWith('Only the api repo');
    expect(input().value).toBe('');
    expect(host.querySelector('[role="status"]')?.textContent).toMatch(/^Sent\./);
  });

  it('says which step it is on and for how long, and why it stopped (#693)', () => {
    const since = Date.now() - 65_000;
    const working = show({
      flight: flight({ status: 'working', work: { doing: 'Reading api', since } }),
    });
    expect(working.host.querySelector('.assistant-reply')?.textContent).toMatch(
      /^Reading api, 1\u00a0min\u00a0\d+\u00a0s$/,
    );
    const stopped = show({
      flight: flight({ summary: undefined, work: { note: 'You stopped it.' } }),
    });
    expect(stopped.host.querySelector('.assistant-note')?.textContent).toBe('You stopped it.');
    expect(stopped.host.querySelector('.assistant-reply')).toBeNull();
    // An API error says more than the note.
    const limit = show({
      flight: flight({ turnError: 'Usage limit reached', work: { note: 'You stopped it.' } }),
    });
    expect(limit.host.textContent).toContain('Usage limit reached');
    expect(limit.host.textContent).not.toContain('You stopped it.');
  });

  it('asks it something from the list, and clears the box once it was taken', async () => {
    const { assistant, button, input, type } = show();
    expect((button('Ask') as HTMLButtonElement).disabled).toBe(true);
    type('  What needs me?  ');
    await act(async () => {
      (button('Ask') as HTMLElement).click();
    });
    expect(assistant.onAsk).toHaveBeenCalledExactlyOnceWith('What needs me?');
    expect(input().value).toBe('');
  });

  it('keeps what was typed and says so when the Assistant is busy', async () => {
    const { host, button, input, type } = show({
      onAsk: vi.fn(async () => 'The Assistant is busy.'),
    });
    type('Summarize today');
    await act(async () => {
      (button('Ask') as HTMLElement).click();
    });
    expect(input().value).toBe('Summarize today');
    expect(host.querySelector('.error')?.textContent).toMatch(/busy/);
  });

  it('sends a quick action at once, and puts one that ends with ... in the box to finish', async () => {
    const { assistant, button, input } = show();
    const item = (text: string) =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (b) => b.textContent?.trim() === text,
      );
    click(button('Board') as HTMLElement);
    await act(async () => {
      (item('What needs me?') as HTMLElement).click();
    });
    expect(assistant.onAsk).toHaveBeenCalledTimes(1);
    expect(vi.mocked(assistant.onAsk).mock.calls[0]?.[0]).toMatch(/^What needs me right now\?/);
    click(button('Missions') as HTMLElement);
    await act(async () => {
      (item('Plan a mission for...') as HTMLElement).click();
    });
    expect(assistant.onAsk).toHaveBeenCalledTimes(1);
    expect(input().value).toMatch(/^Start a mission in /);
  });

  it('says when a quick action needs a flight to work from', async () => {
    const { host, assistant, button } = show({ fill: vi.fn(() => null) });
    click(button('Missions') as HTMLElement);
    await act(async () => {
      (
        [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
          (b) => b.textContent?.trim() === 'Plan a mission for...',
        ) as HTMLElement
      ).click();
    });
    expect(assistant.onAsk).not.toHaveBeenCalled();
    expect(host.querySelector('.error')?.textContent).toMatch(/works from a flight/);
  });

  it('offers Start Assistant or the sign-in when it is not running, and no box to ask in', () => {
    const stopped = show({ state: 'stopped', flight: flight({ exit: { exitCode: 0 } }) });
    click(stopped.button('Start Assistant') as HTMLElement);
    expect(stopped.assistant.onStart).toHaveBeenCalledTimes(1);
    expect(stopped.host.querySelector('.assistant-ask')).toBeNull();
    const out = show({ state: 'signedOut', flight: null });
    click(out.button('Sign in') as HTMLElement);
    expect(out.assistant.onSignIn).toHaveBeenCalledTimes(1);
    expect(out.host.textContent).toContain('Sign in to Claude Code to start it');
  });

  it('shows what it asks, as needing you, and its level when Full', () => {
    const ask = { id: 'a1', what: 'Close the flight api', why: 'It finished.', askedAt: 0 };
    const { host, assistant, button } = show({ asks: [ask], full: true });
    expect(host.querySelector('.list-name .status-dot')?.className).toContain('needs-you');
    expect(host.querySelector('.assistant-full-mark')?.textContent).toBe('Full');
    expect(host.textContent).toContain('asks you');
    click(button('Allow') as HTMLElement);
    expect(assistant.onAnswerAsk).toHaveBeenCalledWith('a1', true);
  });

  it("is all the user's alone: window control refuses every control in it", () => {
    const { host } = show();
    const controls = [...host.querySelectorAll('button, input')];
    expect(controls.length).toBeGreaterThan(5);
    for (const el of controls) {
      expect(el.closest('[data-assistant-protected]')).not.toBeNull();
    }
  });
});
