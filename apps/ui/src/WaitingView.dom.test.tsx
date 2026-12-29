// @vitest-environment jsdom
import type { FlightInfo, PermissionCard, QuestionCard } from '@fd/shared';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useBoard } from './store';
import { click, find, press, render } from './testDom';
import { WaitingLines } from './WaitingLines';
import { WaitingView } from './WaitingView';
import { type QueueItem, queueItems } from './waitingQueue';

vi.mock('./uiTrace', () => ({ traceUi: vi.fn() }));

const permission = (id: string, askedAt: number, over: Partial<PermissionCard> = {}) =>
  ({
    id,
    flightId: `f-${id}`,
    member: `flight ${id}`,
    tool: 'Bash',
    summary: `run ${id}`,
    askedAt,
    ...over,
  }) as PermissionCard;
const question: QuestionCard = {
  id: 'q',
  flightId: 'f-q',
  member: 'flight q',
  askedAt: 50,
  questions: [{ question: 'Which way?', options: [{ label: 'Left' }, { label: 'Right' }] }],
};
const queue = (over: Partial<Parameters<typeof queueItems>[0]>): QueueItem[] =>
  queueItems({
    permissions: [],
    missions: [],
    questions: [],
    asks: [],
    permissionsInTile: [],
    questionsInTile: [],
    ...over,
  });
const cards = (...ids: string[]) => queue({ permissions: ids.map((id, i) => permission(id, i)) });

let clock = 0;
/** Long enough for a card that came up to take an answer. */
const settle = () => {
  clock += 5000;
};
beforeEach(() => {
  clock = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
});
afterEach(() => {
  vi.restoreAllMocks();
  useBoard.setState({ flights: [] });
});

function show(first: QueueItem[], start: string | null = null) {
  const on = {
    permission: vi.fn(async () => {}),
    question: vi.fn(async () => {}),
    ask: vi.fn(async () => {}),
    show: vi.fn(),
    close: vi.fn(),
  };
  const ui = (items: QueueItem[]) => (
    <WaitingView
      items={items}
      start={start}
      back="the tiles"
      hotkey="Ctrl+Alt+P"
      answers={on}
      readDid={async () => ({
        kept: true,
        lines: [{ at: 1, tool: 'Bash', text: 'pnpm test', failed: true }],
      })}
      onShow={on.show}
      onClose={on.close}
    />
  );
  const view = render(ui(first));
  return { on, next: (items: QueueItem[]) => view.rerender(ui(items)) };
}
const name = () => document.querySelector('.waiting-who strong')?.textContent;
const card = () => find('.waiting-card');
const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('.waiting-bar button')].find((b) =>
    b.textContent?.startsWith(text),
  ) as HTMLButtonElement;
const flush = () => act(async () => {});

describe('WaitingView (#770)', () => {
  it('shows the oldest with the queue beside it, and the keys on the card', async () => {
    show(cards('a', 'b', 'c'));
    await flush();
    expect(name()).toBe('flight a');
    expect(document.querySelectorAll('.waiting-queue-line')).toHaveLength(3);
    expect(find('.waiting-steps').textContent).toContain('1 of 3');
    expect(document.activeElement).toBe(card());
    expect(find('.waiting-did').textContent).toContain('pnpm test failed');
  });

  it('starts on the one that was picked in the list', () => {
    show(cards('a', 'b', 'c'), 'p:b');
    expect(name()).toBe('flight b');
  });

  it('allows with A, says so, and goes on to the next', async () => {
    const { on, next } = show(cards('a', 'b'));
    settle();
    press(card(), 'a');
    await flush();
    expect(on.permission).toHaveBeenCalledWith(null, 'a', { decision: 'allow' });
    next(cards('b').map((i) => ({ ...i })));
    expect(name()).toBe('flight b');
    expect(find('.waiting-said').textContent).toBe('Allowed flight a: run a');
    expect(document.activeElement).toBe(card());
  });

  it('takes no key, repeat, or click meant for the card before', async () => {
    const { on, next } = show(cards('a', 'b'));
    settle();
    click(button('Allow'));
    await flush();
    next(cards('b'));
    on.permission.mockClear();
    // The second click of a double-click, a second A, and an A held down.
    click(button('Allow'));
    press(card(), 'a');
    press(card(), 'd');
    settle();
    press(card(), 'a', { repeat: true });
    // A press that began in that moment, let go after it.
    next(cards('b', 'c'));
    expect(on.permission).not.toHaveBeenCalled();
    expect(button('Deny...')).toBeTruthy();
    press(card(), 'a');
    expect(on.permission).toHaveBeenCalledWith(null, 'b', { decision: 'allow' });
  });

  it('keeps ignoring keys while the user types on, when a card came up by itself', () => {
    const { on, next } = show(cards('a', 'b'));
    settle();
    next(cards('b'));
    expect(find('.waiting-said').textContent).toBe('flight a no longer waits on you.');
    for (let i = 0; i < 10; i++) {
      clock += 500;
      press(card(), 'a');
    }
    expect(on.permission).not.toHaveBeenCalled();
    clock += 1000;
    press(card(), 'a');
    expect(on.permission).toHaveBeenCalledTimes(1);
  });

  it('never replaces the card on screen, or what is typed in it, with one that arrives', () => {
    const { next } = show(cards('b'));
    settle();
    press(card(), 'd');
    const box = find<HTMLInputElement>('.waiting-deny input');
    expect(document.activeElement).toBe(box);
    next(queue({ permissions: [permission('b', 5), permission('a', 1)] }));
    expect(name()).toBe('flight b');
    expect(find('.waiting-deny input')).toBe(box);
    expect(document.activeElement).toBe(box);
    expect(
      [...document.querySelectorAll('.waiting-queue-line strong')].map((s) => s.textContent),
    ).toEqual(['flight b', 'flight a']);
  });

  it('has Allow, Deny, and the steps in one place, whether or not Allow like this is there', () => {
    const items = queue({
      permissions: [permission('a', 0), permission('b', 1, { like: 'pnpm test' })],
    });
    show(items);
    settle();
    const order = () =>
      [...document.querySelectorAll('.waiting-bar button')].map((b) => b.textContent);
    expect(order()).toEqual(['Allow A', 'Deny... D', 'Previous', 'Next']);
    click(button('Next'));
    expect(order()).toEqual(['Allow A', 'Deny... D', 'Allow like this', 'Previous', 'Next']);
    expect(button('Allow like this').hasAttribute('data-assistant-protected')).toBe(true);
  });

  it('denies with a reason; Esc there goes back to the card, and Esc on it leaves', async () => {
    const { on } = show(cards('a'));
    settle();
    press(card(), 'd');
    press(find('.waiting-deny input'), 'Escape');
    expect(on.close).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(card());
    press(card(), 'd');
    const box = find<HTMLInputElement>('.waiting-deny input');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(box, ' no ');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    click(button('Deny'));
    await flush();
    expect(on.permission).toHaveBeenCalledWith(null, 'a', { decision: 'deny', reason: 'no' });
    press(find('.waiting-view'), 'Escape');
    expect(on.close).toHaveBeenCalledTimes(1);
  });

  it('picks a choice by its number and answers with Enter', async () => {
    const { on } = show(queue({ questions: [question] }));
    settle();
    expect(button('Answer').disabled).toBe(true);
    press(card(), 'Enter');
    expect(on.question).not.toHaveBeenCalled();
    press(card(), '2');
    press(card(), 'Enter');
    await flush();
    expect(on.question).toHaveBeenCalledWith('q', {
      answers: { 'Which way?': { labels: ['Right'] } },
    });
  });

  it("answers a mission's card through its mission", async () => {
    const mission = { id: 'm1', name: 'Tax', permissions: [permission('x', 0, { like: 'git' })] };
    const { on } = show(queue({ missions: [mission as never] }));
    settle();
    click(button('Allow like this'));
    await flush();
    expect(on.permission).toHaveBeenCalledWith('m1', 'x', { decision: 'allow-mission' });
  });

  it('says why an answer was not taken, and takes another', async () => {
    const { on } = show(cards('a'));
    settle();
    on.permission.mockRejectedValueOnce(new Error('The daemon is busy.'));
    press(card(), 'a');
    await flush();
    expect(find('.waiting-card .error').textContent).toBe('The daemon is busy.');
    press(card(), 'a');
    expect(on.permission).toHaveBeenCalledTimes(2);
  });

  it('ends by saying that nothing waits, and takes what comes next', () => {
    const { on, next } = show(cards('a'));
    next([]);
    expect(find('.waiting-none').textContent).toContain('Nothing is waiting on you');
    click(find('.waiting-none button'));
    expect(on.close).toHaveBeenCalled();
    next(cards('n'));
    expect(name()).toBe('flight n');
  });

  it('keeps the cards that are the user alone from window control, their lines too', () => {
    const flight = (id: string, over: Partial<FlightInfo>) =>
      ({
        id,
        cwd: 'C:\\x',
        worktree: null,
        exit: null,
        status: 'needs-you',
        ...over,
      }) as FlightInfo;
    useBoard.setState({
      flights: [
        flight('f-own', { role: 'assistant' }),
        flight('f-off', { handsOff: true }),
        flight('f-rule', {}),
        flight('f-any', {}),
      ],
    });
    const items = queue({
      permissions: [
        permission('own', 0),
        permission('off', 1),
        permission('rule', 2, { rule: 'Your rule asks first' }),
        permission('any', 3),
      ],
      asks: [{ id: 's', what: 'Start 1 flight', why: 'x', askedAt: 4 }],
    });
    const { on } = show(items);
    render(
      <WaitingLines
        items={items}
        open={false}
        max={9}
        hotkey=""
        onOpen={() => {}}
        onClose={() => {}}
        onShow={() => {}}
        onDismiss={() => {}}
      />,
    );
    settle();
    const marked = (selector: string) =>
      [...document.querySelectorAll(selector)].map((el) =>
        el.hasAttribute('data-assistant-protected'),
      );
    const alone = [true, true, true, false, true];
    expect(marked('.waiting-queue-line')).toEqual(alone);
    expect(marked('.waiting-line')).toEqual(alone);
    for (const [i, own] of alone.entries()) {
      expect([i, card().hasAttribute('data-assistant-protected')]).toEqual([i, own]);
      if (i < 4) click(button('Next'));
    }
    // What the Assistant asks takes no letter: only its buttons answer it.
    settle();
    press(card(), 'a');
    expect(on.ask).not.toHaveBeenCalled();
  });
});

describe('WaitingLines (#770)', () => {
  const lines = (items: QueueItem[], open = false) => {
    const on = { open: vi.fn(), close: vi.fn() };
    render(
      <WaitingLines
        items={items}
        open={open}
        max={2}
        hotkey="Ctrl+Alt+P"
        onOpen={on.open}
        onClose={on.close}
        onShow={() => {}}
        onDismiss={() => {}}
      />,
    );
    return on;
  };

  it('has a line for each up to its room, each opening the view on it', () => {
    const on = lines(cards('a', 'b', 'c', 'd'));
    expect(find('.waiting-head').textContent).toBe('Waiting on you 4Open');
    const each = document.querySelectorAll<HTMLElement>('.waiting-line');
    expect(each).toHaveLength(2);
    click(each[1] as HTMLElement);
    click(find('.waiting-more'));
    click(find('.waiting-head'));
    expect(on.open.mock.calls).toEqual([['p:b'], ['p:c'], [null]]);
  });

  it('is one line while the view shows them, which closes it, and none when nothing waits', () => {
    const on = lines(cards('a', 'b'), true);
    expect(document.querySelector('.waiting-line')).toBeNull();
    click(find('.waiting-head'));
    expect(on.close).toHaveBeenCalled();
    render(<div className="empty" />);
    lines([]);
    expect(document.querySelectorAll('.waiting-head')).toHaveLength(1);
  });
});
