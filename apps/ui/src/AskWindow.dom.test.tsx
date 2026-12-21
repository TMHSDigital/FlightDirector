// @vitest-environment jsdom
import type { AssistantAsk, QuestionCard } from '@fd/shared';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AskWindow } from './AskWindow';
import {
  noteTerminalKey,
  TYPING_PAUSE_MS,
  typingWait,
  useAskWindow,
  type WaitingItem,
  waitingItems,
} from './askQueue';
import { click, find, press, render } from './testDom';
import { traceUi } from './uiTrace';

vi.mock('./uiTrace', () => ({ traceUi: vi.fn() }));

const question = (id: string, askedAt: number): QuestionCard => ({
  id,
  flightId: `f-${id}`,
  member: `flight ${id}`,
  askedAt,
  questions: [{ question: `Which way, ${id}?`, options: [{ label: 'Left' }, { label: 'Right' }] }],
});
const ask = (id: string, askedAt: number): AssistantAsk => ({
  id,
  what: `Start ${id}`,
  why: 'You asked for it.',
  askedAt,
});

const answers = {
  question: vi.fn(async () => {}),
  ask: vi.fn(async () => {}),
  show: vi.fn(),
};

let windowApi: ReturnType<typeof useAskWindow>;
function Board({
  items,
  enabled = true,
  held = false,
}: {
  items: WaitingItem[];
  enabled?: boolean;
  held?: boolean;
}) {
  windowApi = useAskWindow(items, enabled, held);
  return windowApi.open ? (
    <AskWindow
      items={items}
      onAnswerQuestion={answers.question}
      onAnswerAsk={answers.ask}
      onShow={answers.show}
      onCollapse={windowApi.collapse}
    />
  ) : null;
}

const shown = () => document.querySelector('.ask-window') !== null;
const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('.ask-window button')].find(
    (b) => b.textContent === text,
  ) as HTMLButtonElement;

beforeEach(() => {
  noteTerminalKey(0);
  vi.clearAllMocks();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the ask window', () => {
  it('lists questions and asks together, oldest first', () => {
    const items = waitingItems([question('b', 30), question('a', 10)], [ask('x', 20)]);
    expect(items.map((i) => i.key)).toEqual(['q:a', 'a:x', 'q:b']);
  });

  it('waits out a pause in typing', () => {
    expect(typingWait(0, 50_000)).toBe(0);
    expect(typingWait(10_000, 10_500)).toBe(TYPING_PAUSE_MS - 500);
    expect(typingWait(10_000, 10_000 + TYPING_PAUSE_MS)).toBe(0);
  });

  it('opens at once with nothing typed, focused on itself and not a button, and protected', () => {
    render(<Board items={waitingItems([question('a', 1)], [])} />);
    expect(shown()).toBe(true);
    expect(document.activeElement?.classList.contains('ask-window')).toBe(true);
    expect(find('.ask-window-backdrop').hasAttribute('data-assistant-protected')).toBe(true);
    expect(find('#ask-window-title').textContent).toBe('The Assistant: a flight asks you');
  });

  it('does not open while a key just went to a terminal, then opens after the pause', () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    noteTerminalKey(Date.now());
    render(<Board items={waitingItems([question('a', 1)], [])} />);
    expect(shown()).toBe(false);
    act(() => vi.advanceTimersByTime(TYPING_PAUSE_MS - 100));
    expect(shown()).toBe(false);
    act(() => vi.advanceTimersByTime(100));
    expect(shown()).toBe(true);
  });

  it('keeps waiting while the typing goes on', () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    noteTerminalKey(Date.now());
    render(<Board items={waitingItems([question('a', 1)], [])} />);
    act(() => vi.advanceTimersByTime(1500));
    noteTerminalKey(Date.now());
    act(() => vi.advanceTimersByTime(600));
    expect(shown()).toBe(false);
    act(() => vi.advanceTimersByTime(TYPING_PAUSE_MS));
    expect(shown()).toBe(true);
  });

  it('stays put away after Answer later until something new asks, and reopens on request', () => {
    const one = waitingItems([question('a', 1)], []);
    const { rerender } = render(<Board items={one} />);
    click(button('Answer later'));
    expect(shown()).toBe(false);
    rerender(<Board items={[...one]} />);
    expect(shown()).toBe(false);
    act(() => {
      expect(windowApi.reopen()).toBe(true);
    });
    expect(shown()).toBe(true);
    press(find('.ask-window'), 'Escape');
    expect(shown()).toBe(false);
    rerender(<Board items={waitingItems([question('a', 1)], [ask('x', 2)])} />);
    expect(shown()).toBe(true);
    expect(find('.ask-window-head .muted').textContent).toBe('1 of 2');
  });

  it('never opens when turned off, and reopen says so', () => {
    render(<Board items={waitingItems([question('a', 1)], [])} enabled={false} />);
    expect(shown()).toBe(false);
    act(() => {
      expect(windowApi.reopen()).toBe(false);
    });
    expect(shown()).toBe(false);
  });

  it('waits for another dialog to close', () => {
    const items = waitingItems([], [ask('x', 1)]);
    const { rerender } = render(<Board items={items} held />);
    expect(shown()).toBe(false);
    rerender(<Board items={items} />);
    expect(shown()).toBe(true);
    expect(find('#ask-window-title').textContent).toBe('The Assistant asks you');
  });

  it('tells the trace what it does with each question, once each, by its card (#680)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const items = waitingItems([question('a', 1)], []);
    const { rerender } = render(<Board items={items} held />);
    rerender(<Board items={items} held />);
    noteTerminalKey(9_500);
    rerender(<Board items={items} />);
    act(() => {
      vi.advanceTimersByTime(TYPING_PAUSE_MS);
    });
    click(button('Answer later'));
    act(() => {
      windowApi.reopen();
    });
    expect(vi.mocked(traceUi).mock.calls.map(([c, e, id]) => [c, e, id])).toEqual([
      ['cards', 'ask window held by a dialog', { cardId: 'a' }],
      ['cards', 'ask window waits for a pause in typing', { cardId: 'a' }],
      ['cards', 'ask window opened', { cardId: 'a' }],
      ['cards', 'ask window put away', { cardId: 'a' }],
      ['cards', 'ask window reopened', { cardId: 'a' }],
    ]);
    // Never anything the user typed: counts, a kind, and a wait.
    expect(vi.mocked(traceUi).mock.calls[1]?.[3]).toEqual({ waiting: 1, ms: 1500 });
  });

  it('steps through what waits and answers each with the right id', () => {
    render(<Board items={waitingItems([question('a', 1)], [ask('x', 2)])} />);
    expect(button('Previous').disabled).toBe(true);
    click(button('Next'));
    expect(find('#ask-window-title').textContent).toBe('The Assistant asks you');
    click(button('Allow'));
    expect(answers.ask).toHaveBeenCalledWith('x', true);
    click(button('Previous'));
    const left = [...document.querySelectorAll('.ask-window label')]
      .find((l) => l.textContent?.startsWith('Left'))
      ?.querySelector('input') as HTMLInputElement;
    click(left);
    click(button('Answer'));
    expect(answers.question).toHaveBeenCalledWith('a', {
      answers: { 'Which way, a?': { labels: ['Left'] } },
    });
  });

  it('closes once everything is answered elsewhere, and opens for the next', () => {
    const { rerender } = render(<Board items={waitingItems([question('a', 1)], [])} />);
    rerender(<Board items={[]} />);
    expect(shown()).toBe(false);
    rerender(<Board items={waitingItems([question('b', 2)], [])} />);
    expect(shown()).toBe(true);
  });
});
