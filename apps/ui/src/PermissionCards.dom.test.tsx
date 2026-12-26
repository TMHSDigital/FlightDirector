// @vitest-environment jsdom
import type { FlightInfo, PermissionAnswer, PermissionCard } from '@fd/shared';
import { act } from 'react';
import { describe, expect, it } from 'vitest';
import { focusFirstCard, PermissionCards } from './PermissionCards';
import { FlightRail, permissionsWaiting } from './Sidebar';
import { click, find, render } from './testDom';

const card = (over: Partial<PermissionCard> = {}): PermissionCard => ({
  id: 'card-1',
  flightId: 'flight-1',
  member: 'billing-service',
  tool: 'Bash',
  summary: 'npm install',
  askedAt: 1,
  ...over,
});

const button = (text: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);

describe('PermissionCards', () => {
  it('draws nothing when no permission waits', () => {
    const { host } = render(
      <PermissionCards name="Flights" cards={[]} onAnswer={async () => {}} />,
    );
    expect(host.innerHTML).toBe('');
  });

  it('says how long is left only where the call is blocked without an answer (#718)', () => {
    const cards = [card(), card({ id: 'card-2', waitsUntil: Date.now() + 9 * 60_000 + 30_500 })];
    render(<PermissionCards name="Flights" cards={cards} onAnswer={async () => {}} />);
    const [free, limited] = document.querySelectorAll('.permission-card');
    expect(free?.textContent).not.toContain('Blocked');
    expect(limited?.textContent?.replaceAll('\u00a0', ' ')).toContain('Blocked in 9 min 30 s');
  });

  it("answers a flight's card with Allow or Deny, and no Allow like this where none can cover it (#193)", async () => {
    const answers: [string, PermissionAnswer][] = [];
    const shown: string[] = [];
    render(
      <PermissionCards
        name="Flights"
        cards={[card(), card({ id: 'card-2', member: 'web', summary: 'rm -rf build' })]}
        onAnswer={async (id, answer) => {
          answers.push([id, answer]);
        }}
        onShow={(flightId) => shown.push(flightId)}
      />,
    );
    expect(find('ul').getAttribute('aria-label')).toBe('Flights: permissions waiting on you');
    expect(document.querySelectorAll('.permission-card')).toHaveLength(2);
    expect(button('Allow like this')).toBeUndefined();
    const first = find('.permission-card:first-child');
    expect(first.textContent).toContain('billing-service wants to use Bash');
    expect(find('.permission-what', first).textContent).toBe('npm install');
    // The name goes to the flight, where Claude Code's own prompt is.
    click(find('.permission-flight', first));
    expect(shown).toEqual(['flight-1']);
    await act(async () => find<HTMLButtonElement>('button.primary', first).click());
    expect(answers).toEqual([['card-1', { decision: 'allow' }]]);
  });

  it("says when one of the flight's agents asked, by its kind (#681)", () => {
    render(
      <PermissionCards
        name="Flights"
        cards={[
          card({ agent: 'general-purpose' }),
          card({ id: 'card-2', agent: '' }),
          card({ id: 'card-3' }),
        ]}
        onAnswer={async () => {}}
      />,
    );
    const [one, two, three] = [...document.querySelectorAll('.permission-card')];
    expect(one?.querySelector('.permission-agent')?.textContent).toBe(
      'Asked by its general-purpose agent, which waits in the tile until you answer.',
    );
    expect(one?.getAttribute('aria-label')).toBe(
      'billing-service wants to use Bash, for its general-purpose agent. A to allow, D to deny.',
    );
    expect(two?.querySelector('.permission-agent')?.textContent).toContain('one of its agents');
    // The main agent's card says nothing of agents.
    expect(three?.querySelector('.permission-agent')).toBeNull();
  });

  it('shows a command whole, broken into lines only at its spaces (#670)', () => {
    const summary = 'npm run migrate -- --env=local\n  && echo  done';
    render(
      <PermissionCards name="Flights" cards={[card({ summary })]} onAnswer={async () => {}} />,
    );
    const what = find('.permission-what');
    // The text, and what a copy takes, is the command as it is.
    expect(what.textContent).toBe(summary);
    expect([...what.querySelectorAll('.word')].map((w) => w.textContent)).toEqual([
      'npm',
      'run',
      'migrate',
      '--',
      '--env=local',
      '&&',
      'echo',
      'done',
    ]);
  });

  it("shows an edit's change as a diff, folded when it is long (#439)", () => {
    render(
      <PermissionCards
        name="Flights"
        cards={[
          card({
            tool: 'Edit',
            summary: 'src/a.ts',
            change: { before: 'a = 1', after: 'a = 2\nb = 3' },
          }),
          card({
            id: 'card-2',
            tool: 'Write',
            summary: 'src/big.ts',
            change: {
              before: '',
              after: Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n'),
              cut: true,
            },
          }),
        ]}
        onAnswer={async () => {}}
      />,
    );
    const [edit, write] = [...document.querySelectorAll<HTMLDetailsElement>('.permission-change')];
    expect(edit?.querySelector('summary')?.textContent).toBe('The change: 1 line out, 2 in');
    expect(edit?.querySelector('pre')?.textContent).toBe('- a = 1\n+ a = 2\n+ b = 3');
    expect(edit?.open).toBe(true);
    expect(write?.querySelector('summary')?.textContent).toBe('The change: 20 lines');
    expect(write?.open).toBe(false);
    expect(write?.textContent).toContain("Cut short here; the flight's tile shows all of it.");
  });

  it("keeps Allow like this on a mission's card, and names its member in plain text", async () => {
    const answers: PermissionAnswer[] = [];
    render(
      <PermissionCards
        name="Refunds"
        mission
        cards={[card({ like: 'every plain npm install command' })]}
        onAnswer={async (_id, answer) => {
          answers.push(answer);
        }}
      />,
    );
    expect(document.querySelector('.permission-flight')).toBeNull();
    expect(find('.permission-like').textContent).toContain('every plain npm install command');
    const like = button('Allow like this');
    await act(async () => like?.click());
    expect(answers).toEqual([{ decision: 'allow-mission' }]);
    expect(like?.hasAttribute('data-assistant-protected')).toBe(false);
  });

  it("offers it on another flight's card until the flight ends, never to window control (#609)", async () => {
    const answers: PermissionAnswer[] = [];
    render(
      <PermissionCards
        name="Flights"
        cards={[card({ tool: 'WebFetch', like: 'the whole WebFetch tool (all)' })]}
        onAnswer={async (_id, answer) => {
          answers.push(answer);
        }}
        onShow={() => {}}
      />,
    );
    expect(find('.permission-like').textContent).toBe(
      'Allow like this covers the whole WebFetch tool (all). It lasts until this flight ends.',
    );
    // The button says what it covers, so it is read before the choice.
    const like = find<HTMLButtonElement>('.permission-remember');
    expect(like.textContent).toBe('Allow like thisthe whole WebFetch tool');
    expect(like?.hasAttribute('data-assistant-protected')).toBe(true);
    await act(async () => like?.click());
    expect(answers).toEqual([{ decision: 'allow-flight' }]);
  });
});

describe('FlightRail', () => {
  const flight = { id: 'flight-1', cwd: 'C:\\repos\\billing', status: 'needs-you' } as FlightInfo;

  it('shows the Assistant first, red while it asks, and goes to it on a click', () => {
    let shown = 0;
    const assistant = { status: 'idle' as const, asking: false, onShow: () => shown++ };
    const { rerender } = render(<FlightRail flights={[flight]} onShow={() => {}} />);
    expect(document.querySelector('.rail-assistant')).toBeNull();
    rerender(<FlightRail flights={[flight]} onShow={() => {}} assistant={assistant} />);
    const dot = document.querySelector('.rail-assistant') as HTMLElement;
    expect(dot.getAttribute('aria-label')).toBe('Show the Assistant: idle');
    expect(dot.querySelector('.status-dot')?.className).toContain('status-idle');
    expect(dot.hasAttribute('data-assistant-protected')).toBe(true);
    // Not one of the flights' dots.
    expect(document.querySelectorAll('.rail .rail-flight')).toHaveLength(1);
    click(dot);
    expect(shown).toBe(1);
    rerender(
      <FlightRail
        flights={[flight]}
        onShow={() => {}}
        assistant={{ ...assistant, asking: true }}
      />,
    );
    expect(document.querySelector('.rail-assistant .status-dot')?.className).toContain(
      'status-needs-you',
    );
  });

  it('counts the permissions waiting in the flight list, and opens it (#193)', () => {
    let opened = 0;
    const { rerender } = render(<FlightRail flights={[flight]} onShow={() => {}} />);
    expect(document.querySelector('.rail-permissions')).toBeNull();
    rerender(
      <FlightRail
        flights={[flight]}
        onShow={() => {}}
        permissions={3}
        onShowList={() => opened++}
      />,
    );
    const count = find('.rail-permissions');
    expect(count.textContent).toBe('3');
    expect(count.getAttribute('aria-label')).toBe(
      '3 cards are waiting on you. Show the flight list to answer.',
    );
    click(count);
    expect(opened).toBe(1);
    expect(document.querySelectorAll('.rail-flight')).toHaveLength(1);
    expect(permissionsWaiting(1)).toBe('1 card is waiting on you');
  });
});

describe('answering cards from the keyboard (#527)', () => {
  const key = (el: Element, k: string, more: KeyboardEventInit = {}) =>
    act(async () => {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...more }));
    });
  const setup = () => {
    const answers: [string, PermissionAnswer][] = [];
    render(
      <PermissionCards
        name="Flights"
        cards={[card(), card({ id: 'card-2', member: 'web' }), card({ id: 'card-3' })]}
        onAnswer={async (id, answer) => {
          answers.push([id, answer]);
        }}
      />,
    );
    const cards = [...document.querySelectorAll<HTMLElement>('.permission-card')];
    return { answers, cards };
  };

  it('focuses the first card, moves with Up and Down, and allows with A', async () => {
    const { answers, cards } = setup();
    expect(focusFirstCard()).toBe(true);
    expect(document.activeElement).toBe(cards[0]);
    await key(cards[0] as HTMLElement, 'ArrowDown');
    expect(document.activeElement).toBe(cards[1]);
    await key(cards[1] as HTMLElement, 'ArrowUp');
    await key(cards[0] as HTMLElement, 'ArrowUp');
    expect(document.activeElement).toBe(cards[0]);
    await key(cards[0] as HTMLElement, 'a');
    expect(answers).toEqual([['card-1', { decision: 'allow' }]]);
    // The answered card goes; focus is on the next one.
    expect(document.activeElement).toBe(cards[1]);
  });

  it('opens Deny with D, and Esc goes back to the card', async () => {
    const { answers, cards } = setup();
    const first = cards[0] as HTMLElement;
    first.focus();
    await key(first, 'd');
    const input = find<HTMLInputElement>('input', first);
    expect(document.activeElement).toBe(input);
    await key(input, 'Escape');
    expect(first.querySelector('input')).toBeNull();
    expect(document.activeElement).toBe(first);
    expect(answers).toEqual([]);
  });

  it('acts only on a focused card itself: not from a button in it, nor with a modifier', async () => {
    const { answers, cards } = setup();
    const first = cards[0] as HTMLElement;
    await key(find('button.primary', first), 'a');
    await key(first, 'a', { ctrlKey: true });
    await key(first, 'A', { shiftKey: true });
    expect(answers).toEqual([]);
  });

  it('finds no card to focus when none waits, and never one of the Assistant asks', () => {
    render(<PermissionCards name="Flights" cards={[]} onAnswer={async () => {}} />);
    document.body.insertAdjacentHTML(
      'beforeend',
      '<ul id="outside-host"><li class="permission-card">ask</li></ul>',
    );
    try {
      expect(focusFirstCard()).toBe(false);
    } finally {
      // Not a render host, so the shared afterEach would leave it for later tests (#566).
      document.getElementById('outside-host')?.remove();
    }
  });
});

describe('what a shell command may do (#505)', () => {
  it('shows each tag, and none when the card has none', () => {
    render(
      <PermissionCards
        name="Flights"
        cards={[card({ signals: ['deletes', 'network'] }), card({ id: 'card-2' })]}
        onAnswer={async () => {}}
      />,
    );
    const lists = document.querySelectorAll('.permission-signals');
    expect(lists).toHaveLength(1);
    expect([...(lists[0]?.querySelectorAll('li') ?? [])].map((li) => li.textContent)).toEqual([
      'deletes or overwrites',
      'network',
    ]);
  });
});
