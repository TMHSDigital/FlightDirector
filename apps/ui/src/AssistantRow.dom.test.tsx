// @vitest-environment jsdom
import type { AssistantAsk, FlightInfo, PermissionCard } from '@fd/shared';
import { describe, expect, it, vi } from 'vitest';
import { AssistantRow } from './AssistantRow';
import type { AssistantRowState } from './assistant';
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
  ...over,
});

function show(
  state: AssistantRowState,
  at: {
    flight?: FlightInfo | null;
    cards?: PermissionCard[];
    asks?: AssistantAsk[];
    full?: boolean;
    cardsInList?: boolean;
  } = {},
) {
  const on = {
    show: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
    signIn: vi.fn(),
    answerAsk: vi.fn(async () => {}),
  };
  const view = render(
    <AssistantRow
      state={state}
      flight={at.flight === undefined ? flight() : at.flight}
      cards={at.cards ?? []}
      asks={at.asks ?? []}
      full={at.full ?? false}
      onAnswerAsk={on.answerAsk}
      shown={false}
      hotkey="Ctrl+Alt+F11"
      onShow={on.show}
      onStart={on.start}
      onStop={on.stop}
      onSignIn={on.signIn}
      onAnswer={async () => {}}
      cardsInList={at.cardsInList ?? false}
    />,
  );
  const button = (text: string) =>
    [...view.host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  return { ...view, on, button };
}

describe('AssistantRow', () => {
  it('shows nothing while the Assistant is off', () => {
    expect(show('off').host.querySelector('.assistant-row')).toBeNull();
  });

  it('opens its tile and offers Stop while it runs', () => {
    const { host, on, button } = show('running');
    const open = host.querySelector('.assistant-open') as HTMLElement;
    expect(open.textContent).toContain('Assistant');
    expect(open.textContent).toContain('idle');
    click(open);
    expect(on.show).toHaveBeenCalledTimes(1);
    // Nothing to stop at rest (#694).
    expect(button('Stop')).toBeUndefined();
    expect(button('Start Assistant')).toBeUndefined();
    for (const status of ['working', 'needs-you'] as const) {
      const busy = show('running', { flight: flight({ status }) });
      click(busy.button('Stop') as HTMLElement);
      expect(busy.on.stop).toHaveBeenCalledTimes(1);
    }
  });

  it('says what it is doing while it works, and why it stopped (#693)', () => {
    const text = (over: Partial<FlightInfo>) =>
      show('running', { flight: flight(over) }).host.querySelector('.detail-text')?.textContent;
    expect(
      text({ status: 'working', work: { doing: 'Prompting 3 flights', since: Date.now() } }),
    ).toBe('Prompting 3 flights');
    // Before its first step is known, its status as ever.
    expect(text({ status: 'working', statusSince: Date.now() })).toBe('working <1m');
    expect(
      text({ status: 'idle', statusSince: Date.now(), work: { note: 'You stopped it.' } }),
    ).toBe('idle <1m · You stopped it.');
  });

  it('keeps the seconds apart from a long step, the whole text in reach, and Pop out in place (#693)', () => {
    const doing = 'Removing the worktree of a-flight-with-a-very-long-name';
    const { host } = show('running', {
      flight: flight({ status: 'working', work: { doing, since: Date.now() - 65_000 } }),
    });
    expect(host.querySelector('.step-time')?.textContent).toMatch(/^1\u00a0min\u00a0\d+\u00a0s$/);
    expect(host.querySelector('.detail')?.getAttribute('title')).toBe(doing);
    const note = 'You stopped it. Done by then: 2 flights prompted.';
    const stopped = show('running', { flight: flight({ status: 'idle', work: { note } }) }).host;
    expect(stopped.querySelector('.detail')?.getAttribute('title')).toBe(note);
    expect(stopped.querySelector('.step-time')).toBeNull();
  });

  it('offers Start Assistant once it has exited or before it has started', () => {
    for (const state of ['stopped', 'notStarted'] as const) {
      const { host, on, button } = show(state, {
        flight: state === 'stopped' ? flight({ exit: { exitCode: 0 }, status: 'exited' }) : null,
      });
      expect(host.querySelector('.assistant-open')).toBeNull();
      click(button('Start Assistant') as HTMLElement);
      expect(on.start).toHaveBeenCalledTimes(1);
      expect(button('Stop')).toBeUndefined();
    }
  });

  it('offers the sign-in when Claude Code is signed out', () => {
    const { host, on, button } = show('signedOut', { flight: null });
    expect(host.textContent).toContain('Sign in to Claude Code to start it');
    click(button('Sign in') as HTMLElement);
    expect(on.signIn).toHaveBeenCalledTimes(1);
    expect(button('Start Assistant')).toBeUndefined();
  });

  it('shows what it asks under its row, as needing you, and takes the answer', async () => {
    const ask = {
      id: 'a1',
      what: 'Start 1 flight',
      details: ['It asks because C:\\ is a whole drive.', 'Flight 1: mode auto, in C:\\'],
      why: 'It finished.',
      askedAt: 0,
    };
    const { host, on, button } = show('running', { asks: [ask] });
    expect(host.querySelector('.assistant-open .status-dot')?.className).toContain('needs-you');
    expect(host.querySelector('.assistant-open')?.textContent).toContain('asks you');
    const card = host.querySelector('.assistant-asks') as HTMLElement;
    expect(card.textContent).toContain('Start 1 flight');
    // What FlightDirector wrote about the request comes before the Assistant's own words.
    const text = card.textContent ?? '';
    expect(text.indexOf('Flight 1: mode auto, in C:\\')).toBeGreaterThan(-1);
    expect(text.indexOf('Flight 1: mode auto')).toBeLessThan(text.indexOf('The Assistant says:'));
    expect(text).toContain('It finished.');
    click(button('Deny') as HTMLElement);
    expect(on.answerAsk).toHaveBeenCalledWith('a1', false);
  });

  it('leaves its asks and cards to the list view while that shows them, still needing you', () => {
    const ask = { id: 'a1', what: 'Start 1 flight', why: 'y', askedAt: 0 };
    const card: PermissionCard = {
      id: 'c1',
      flightId: 'helper',
      member: 'Assistant',
      tool: 'Bash',
      summary: 'dir',
      askedAt: 0,
    };
    const { host } = show('running', { asks: [ask], cards: [card], cardsInList: true });
    expect(host.querySelector('.assistant-asks')).toBeNull();
    expect(host.querySelector('.permission-card')).toBeNull();
    expect(host.querySelector('.assistant-open')?.textContent).toContain('asks you');
  });

  it('is all protected from window control: its row, its buttons, its cards', () => {
    const ask = { id: 'a1', what: 'w', why: 'y', askedAt: 0 };
    const card: PermissionCard = {
      id: 'c',
      flightId: 'helper',
      member: 'Assistant',
      tool: 'Bash',
      summary: 'dir',
      askedAt: 0,
    };
    for (const state of ['running', 'stopped', 'signedOut'] as const) {
      const flightAt =
        state === 'running'
          ? flight()
          : state === 'stopped'
            ? flight({ exit: { exitCode: 0 } })
            : null;
      const { host } = show(state, { asks: [ask], cards: [card], flight: flightAt });
      const buttons = [...host.querySelectorAll('button')];
      expect(buttons.length).toBeGreaterThan(0);
      for (const b of buttons) {
        expect([state, b.textContent, b.closest('[data-assistant-protected]') !== null]).toEqual([
          state,
          b.textContent,
          true,
        ]);
      }
    }
  });

  it('pops its tile out, unless it is in its own window already', () => {
    const popOut = vi.fn();
    const on = { show: vi.fn(), start: vi.fn(), stop: vi.fn(), signIn: vi.fn() };
    const row = (onPopOut?: () => void) =>
      render(
        <AssistantRow
          state="running"
          flight={flight()}
          cards={[]}
          asks={[]}
          onAnswerAsk={async () => {}}
          full={false}
          shown={false}
          hotkey="Ctrl+Alt+F11"
          onShow={on.show}
          onStart={on.start}
          onStop={on.stop}
          onPopOut={onPopOut}
          onSignIn={on.signIn}
          onAnswer={async () => {}}
        />,
      ).host;
    const find = (host: HTMLElement) =>
      [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Pop out');
    click(find(row(popOut)) as HTMLElement);
    expect(popOut).toHaveBeenCalledTimes(1);
    expect(find(row())).toBeUndefined();
  });

  it('says across its panel when its level is Full, running or not', () => {
    const limited = show('running').host;
    expect(limited.querySelector('.assistant-full-strip')).toBeNull();
    expect(limited.querySelector('.assistant-row')?.getAttribute('data-level')).toBe('limited');
    for (const state of ['running', 'stopped'] as const) {
      const flightAt = state === 'stopped' ? flight({ exit: { exitCode: 0 } }) : flight();
      const { host } = show(state, { full: true, flight: flightAt });
      expect(host.querySelector('.assistant-full-strip')?.textContent).toBe('Full · acts as you');
      expect(host.querySelector('.assistant-row')?.getAttribute('data-level')).toBe('full');
    }
  });

  it('keeps its name and its buttons on one line, and its status under them', () => {
    const { host } = show('running', { full: true });
    const top = host.querySelector('.assistant-open .row-top') as HTMLElement;
    expect(top.textContent).toBe('AssistantAssistant');
    expect(host.querySelector('.assistant-open .detail .status-dot')).not.toBeNull();
    expect(host.querySelector('.assistant-open .detail')?.textContent).toContain('idle');
  });

  it('keeps its own permission cards under its row', () => {
    const card: PermissionCard = {
      id: 'c1',
      flightId: 'helper',
      member: 'Assistant',
      tool: 'Bash',
      summary: 'dir',
      askedAt: 0,
    };
    const { host } = show('running', { cards: [card] });
    const cards = host.querySelector('.assistant-row .permission-cards');
    expect(cards?.getAttribute('aria-label')).toBe('Assistant: permissions waiting on you');
    expect(cards?.textContent).toContain('Bash');
  });
});
