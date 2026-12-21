// @vitest-environment jsdom
import type { FlightInfo, MissionInfo } from '@fd/shared';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MissionContext } from './boardContext';
import { ConstellationHead } from './ConstellationHead';
import type { MissionActions } from './MissionPanel';
import { useBoard } from './store';
import { click, find, press, render } from './testDom';

const ID = '11111111-1111-4111-8111-111111111111';

const mission = (over: Partial<MissionInfo> = {}): MissionInfo => ({
  id: ID,
  name: 'Checkout',
  goal: 'Add refunds',
  repo: 'C:\\Users\\Jane Doe\\work\\shop',
  base: 'main',
  directorId: 'd1',
  cap: 4,
  phase: 'working',
  plan: null,
  approved: true,
  started: [{ name: 'api', flightId: 'a1' }],
  owners: [],
  permissions: [],
  createdAt: 0,
  landedAt: null,
  ...over,
});

const flight = (id: string, over: Partial<FlightInfo> = {}): FlightInfo => ({
  id,
  cwd: `C:\\Users\\Jane Doe\\work\\${id}`,
  args: [],
  pid: 1,
  exit: null,
  status: 'working',
  statusSince: 0,
  sessionId: null,
  hasConversation: false,
  muted: false,
  notice: null,
  name: null,
  color: '#4e94ce',
  worktree: null,
  stopped: false,
  crashSeen: false,
  hooksMissing: false,
  promptPending: false,
  constellation: { id: ID, name: 'Checkout' },
  ...over,
});

type Props = ComponentProps<typeof ConstellationHead>;

const abandon = vi.fn(async (_id: string) => {});

function head(over: Partial<Props> = {}, missions: MissionInfo[] = [mission()]) {
  useBoard.setState({ missions });
  abandon.mockClear();
  const props: Props = {
    constellation: { id: ID, name: 'Checkout' },
    base: 'main',
    members: [flight('d1'), flight('a1')],
    overlaps: new Map(),
    onAnswerPermission: async () => {},
    onOpenMission: vi.fn(),
    collapsed: false,
    onToggleCollapsed: vi.fn(),
    onCloseMission: vi.fn(),
    onError: vi.fn(),
    tabStop: false,
    ...over,
  };
  render(
    <MissionContext.Provider value={{ abandon } as unknown as MissionActions}>
      <ConstellationHead {...props} />
    </MissionContext.Provider>,
  );
  return props;
}

const pickAbandon = () => {
  click(find('.row-more'));
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (i) => i.textContent === 'Abandon mission...',
  );
  if (!item) throw new Error('no Abandon in the menu');
  click(item);
};
const answer = (text: string) => {
  const button = [...document.querySelectorAll<HTMLElement>('.confirm-inline button')].find(
    (b) => b.textContent === text,
  );
  if (!button) throw new Error(`no ${text} to answer with`);
  click(button);
};

afterEach(() => useBoard.setState({ missions: [] }));

describe('ConstellationHead', () => {
  it('gives a collapsed mission both the heading and the collapsed class', () => {
    head({ collapsed: true });
    const el = find('.constellation-head');
    // Two classes, not one run together: a missing space once left the heading unstyled.
    expect([...el.classList]).toEqual(['constellation-head', 'collapsed']);
    expect(find('.collapsed-phase').textContent).toBe('The crew is working');
    // Collapsed is one line: the phase line and the status row below it are gone.
    expect(document.querySelector('.mission-phase')).toBeNull();
    expect(document.querySelector('.constellation-status')).toBeNull();
  });

  it('marks a collapsed mission that has a flight waiting on you', () => {
    head({ collapsed: true, members: [flight('d1'), flight('a1', { status: 'needs-you' })] });
    expect([...find('.constellation-head').classList]).toEqual([
      'constellation-head',
      'collapsed',
      'needs-you',
    ]);
    expect(find('.collapsed-needs').textContent).toBe('1 needs you');
  });

  it('shows an open mission with its phase below and no collapsed class', () => {
    head();
    expect([...find('.constellation-head').classList]).toEqual(['constellation-head']);
    expect(find('.mission-phase').textContent).toBe('The crew is working');
    expect(find('.constellation-base').textContent).toBe('on main');
  });

  it('says on its toggle whether the flights are shown, and toggles on a click', () => {
    const open = head();
    const toggle = find<HTMLButtonElement>('.mission-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-label')).toBe('Checkout: hide its flights');
    click(toggle);
    expect(open.onToggleCollapsed).toHaveBeenCalledOnce();
  });

  it('says a collapsed mission is not expanded', () => {
    head({ collapsed: true });
    const toggle = find('.mission-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toBe('Checkout: show its flights');
  });

  it('turns the toggle off, and drops Collapse from the menu, while the list is filtered', () => {
    head({ onToggleCollapsed: null });
    expect(find<HTMLButtonElement>('.mission-toggle').disabled).toBe(true);
    click(find('.row-more'));
    expect([...document.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent)).toEqual([
      'Open mission view',
      'Abandon mission...',
    ]);
  });

  it('opens the mission view from its name and from its menu', () => {
    const props = head();
    click(find('.mission-open'));
    expect(props.onOpenMission).toHaveBeenLastCalledWith(ID, 'Checkout');

    const more = find('.row-more');
    expect(more.getAttribute('aria-expanded')).toBe('false');
    click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    click(find('[role="menuitem"]:first-child', find('[role="menu"] [role="group"]:first-child')));
    expect(props.onOpenMission).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it('offers Close mission in its menu, not on the row, once it has exited flights (#668)', () => {
    const props = head(
      { members: [flight('d1'), flight('a1', { status: 'exited', exit: { exitCode: 0 } })] },
      [mission({ phase: 'landed', landedAt: 1 })],
    );
    expect(document.querySelector('.mission-close')).toBeNull();
    click(find('.row-more'));
    const close = [...document.querySelectorAll('[role="menuitem"]')].find(
      (item) => item.textContent === 'Close mission',
    );
    click(close as HTMLElement);
    expect(props.onCloseMission).toHaveBeenCalledExactlyOnceWith(ID);
  });

  it('asks on the heading before Abandon, and abandons only on Yes', () => {
    const confirm = vi.spyOn(window, 'confirm');
    head();
    pickAbandon();
    const question = find('.constellation-head .confirm-inline');
    expect(question.getAttribute('aria-label')).toMatch(/^Abandon the mission Checkout\? /);
    expect(document.activeElement?.textContent).toBe('Yes');
    // The question takes the place of the heading's count and "more" button.
    expect(document.querySelector('.constellation-head .row-more')).toBeNull();
    expect(abandon).not.toHaveBeenCalled();
    answer('Yes');
    expect(abandon).toHaveBeenCalledExactlyOnceWith(ID);
    expect(document.querySelector('.confirm-inline')).toBeNull();
    expect(document.activeElement).toBe(find('.mission-open'));
    expect(confirm).not.toHaveBeenCalled();
  });

  it('abandons nothing on No or Esc', () => {
    head();
    pickAbandon();
    answer('No');
    expect(document.querySelector('.confirm-inline')).toBeNull();
    pickAbandon();
    press(document.activeElement as HTMLElement, 'Escape');
    expect(document.querySelector('.confirm-inline')).toBeNull();
    expect(abandon).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(find('.mission-open'));
  });

  it('says at the foot of the list when the mission could not be abandoned', async () => {
    const props = head();
    abandon.mockRejectedValueOnce(new Error('the daemon said no'));
    pickAbandon();
    answer('Yes');
    await vi.waitFor(() =>
      expect(props.onError).toHaveBeenCalledExactlyOnceWith(
        'Could not abandon the mission: the daemon said no',
      ),
    );
  });

  it("makes a mission's name the heading's only tab stop, and names it with its phase", () => {
    head({ tabStop: true });
    const name = find('.mission-open');
    expect(name.tabIndex).toBe(0);
    expect(name.dataset.row).toBe(`mission:${ID}`);
    expect(name.getAttribute('aria-label')).toBe(
      'Mission Checkout, The crew is working, 2 flights, expanded',
    );
    const stops = [...document.querySelectorAll<HTMLElement>('.constellation-head button')].filter(
      (b) => b.tabIndex === 0,
    );
    expect(stops).toEqual([name]);
  });

  it('leaves the tab stop to another row of the list', () => {
    head();
    expect(find('.mission-open').tabIndex).toBe(-1);
  });

  it('shows a constellation without a mission as a plain heading', () => {
    head({}, []);
    expect([...find('.constellation-head').classList]).toEqual(['constellation-head']);
    expect(document.querySelector('.mission-toggle')).toBeNull();
    expect(document.querySelector('.row-more')).toBeNull();
    expect(find('.constellation-name').tagName).toBe('SPAN');
  });
});
