// @vitest-environment jsdom
import type { FlightInfo } from '@fd/shared';
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RowHandlersContext } from './boardContext';
import type { DaemonClient } from './client';
import { FlightRow, sameRowProps } from './FlightRow';
import { arrangeFlights, ENDED_ROW, flightRowKey, listRows } from './flightList';
import { movedOrder } from './flightOrder';
import { CONFIRM_MS } from './InlineConfirm';
import { useListKeys } from './listKeys';
import { useListReorder } from './listReorder';
import { revealFlight } from './reveal';
import { rowFlights } from './selection';
import { click, find, press, render } from './testDom';
import { useSelection } from './useSelection';

// Showing a flight needs the board's tiles; here it is enough to see that it was asked for.
vi.mock('./reveal', () => ({ revealFlight: vi.fn(), popOut: vi.fn() }));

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
  ...over,
});

const FLIGHTS = [
  flight('api', { status: 'needs-you', notice: 'Claude needs your permission to use Bash' }),
  flight('web'),
  flight('old', { status: 'exited', exit: { exitCode: 0 }, stopped: true }),
];

const client = { setName: vi.fn() } as unknown as DaemonClient;
const nothing = () => {};

/** The flight list as the sidebar builds it: rows, an Ended group, and the list's keys. */
function List({
  flights = FLIGHTS,
  sort = 'start',
  onClose = nothing,
  onStop = nothing,
  onRemoveWorktree = nothing,
  onSaveAsLaunch = nothing,
  onShowPr = nothing,
}: {
  flights?: FlightInfo[];
  sort?: 'start' | 'status';
  onClose?: (flight: FlightInfo) => void;
  onStop?: (flight: FlightInfo) => void;
  onRemoveWorktree?: (flight: FlightInfo) => void;
  onSaveAsLaunch?: (flight: FlightInfo) => void;
  onShowPr?: (flight: FlightInfo) => void;
}) {
  const [endedOpen, setEndedOpen] = useState(true);
  const [order, setOrder] = useState<string[]>();
  const listing = arrangeFlights(flights, { sort, query: '', status: null }, undefined, order);
  const rows = listRows(listing, { mission: () => null, endedOpen, filtered: false });
  const keys = useListKeys(rows, () => setEndedOpen((open) => !open));
  const selection = useSelection(rowFlights(rows));
  const reorder = useListReorder(listing, sort === 'start', (id, place) =>
    setOrder(movedOrder(flights, order, id, place)),
  );
  const row = (f: FlightInfo) => (
    <FlightRow
      key={f.id}
      flight={f}
      api={null}
      client={client}
      rowKey={flightRowKey(f.id)}
      tabStop={keys.tabStop === flightRowKey(f.id)}
      selected={selection.has(f.id)}
      onSelect={(picked, how) => selection.select(picked.id, how)}
      onDrag={reorder.onDrag}
      dropLine={reorder.lineOn(f.id)}
    />
  );
  const handlers = {
    onRemoveWorktree,
    onStop,
    onStopClose: () => undefined,
    onPlace: () => undefined,
    onSaveAsLaunch,
    onHandOff: nothing,
    onMove: () => {},
    onRemembered: nothing,
    onShowPr,
    onResume: nothing,
    onRestart: nothing,
    onClose,
  };
  return (
    <RowHandlersContext.Provider value={handlers}>
      <ul
        className="flights"
        data-selected={selection.ids.join(' ')}
        ref={keys.list}
        onKeyDown={(e) => {
          if (!reorder.onKeyDown(e)) keys.onKeyDown(e);
        }}
        onFocus={keys.onFocus}
        onBlur={keys.onBlur}
        onDragOver={reorder.onDragOver}
        onDragLeave={reorder.onDragLeave}
        onDrop={reorder.onDrop}
      >
        {listing.entries.map((e) => (e.group ? null : row(e.flight)))}
        {listing.ended.length > 0 && (
          <li>
            <button
              type="button"
              data-row={ENDED_ROW}
              tabIndex={keys.tabStop === ENDED_ROW ? 0 : -1}
              aria-expanded={endedOpen}
            >
              Ended
            </button>
            {endedOpen && <ul>{listing.ended.map(row)}</ul>}
          </li>
        )}
      </ul>
    </RowHandlersContext.Provider>
  );
}

const rowOf = (id: string) => find(`[data-row="flight:${id}"]`);
const ended = () => find(`[data-row="${ENDED_ROW}"]`);
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.row;
const tabStops = () =>
  [...document.querySelectorAll<HTMLElement>('.flights button, .flights input')]
    .filter((el) => el.tabIndex === 0)
    .map((el) => el.dataset.row);
const key = (name: string) => press(document.activeElement as HTMLElement, name);

it('says how much of the CPU a flight uses, while it runs (#715)', () => {
  const busy = [flight('api', { cpu: 35 }), flight('web')];
  const { host } = render(<List flights={busy} />);
  expect(host.textContent?.match(/CPU \d+%/g)).toEqual(['CPU 35%']);
});

describe("a flight's pull request (#643)", () => {
  const pr = { number: 123, state: 'open', checks: 'failing' } as const;

  it('shows on its row, and a click on it opens the Git view instead of the tile', () => {
    vi.mocked(revealFlight).mockClear();
    const onShowPr = vi.fn();
    render(
      <List flights={[flight('api', { pr }), flight('web', { pr: null })]} onShowPr={onShowPr} />,
    );
    const chip = find('[data-row="flight:api"] .pr-chip');
    expect(chip.textContent).toBe('#123 checks failing');
    expect(rowOf('api').getAttribute('aria-label')).toContain('pull request #123 checks failing');
    expect(rowOf('web').querySelector('.pr-chip')).toBeNull();
    click(chip);
    expect(onShowPr).toHaveBeenCalledWith(expect.objectContaining({ id: 'api' }));
    expect(revealFlight).not.toHaveBeenCalled();
    click(rowOf('api'));
    expect(revealFlight).toHaveBeenCalledTimes(1);
  });
});

describe('the flight list by keyboard', () => {
  it('is one tab stop: the first row, and none of the buttons on the rows', () => {
    render(<List />);
    expect(tabStops()).toEqual(['flight:api']);
  });

  it('moves between rows with Up and Down, and to the ends with Home and End', () => {
    render(<List />);
    click(rowOf('api'));
    expect(key('ArrowDown')).toBe(false);
    expect(focused()).toBe('flight:web');
    key('ArrowDown');
    expect(focused()).toBe(ENDED_ROW);
    key('End');
    expect(focused()).toBe('flight:old');
    // The last row: Down has nowhere to go and is left alone.
    expect(key('ArrowDown')).toBe(true);
    key('Home');
    expect(focused()).toBe('flight:api');
    key('ArrowUp');
    expect(focused()).toBe('flight:api');
  });

  it('makes the row focus was on last the tab stop', () => {
    render(<List />);
    click(rowOf('web'));
    expect(tabStops()).toEqual(['flight:web']);
    key('ArrowDown');
    expect(tabStops()).toEqual([ENDED_ROW]);
  });

  it('closes the Ended group with Left and opens it with Right', () => {
    render(<List />);
    click(ended());
    key('ArrowLeft');
    expect(ended().getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('[data-row="flight:old"]')).toBeNull();
    expect(focused()).toBe(ENDED_ROW);
    key('ArrowRight');
    expect(ended().getAttribute('aria-expanded')).toBe('true');
    // Open, Right goes to its first flight, and Left from there back to the heading.
    key('ArrowRight');
    expect(focused()).toBe('flight:old');
    key('ArrowLeft');
    expect(focused()).toBe(ENDED_ROW);
  });

  it('renames with F2, and keeps the arrow keys for the name while it is typed', () => {
    render(<List />);
    click(rowOf('web'));
    expect(key('F2')).toBe(false);
    const input = find<HTMLInputElement>('input[aria-label="Flight name"]');
    expect(document.activeElement).toBe(input);
    expect(key('ArrowDown')).toBe(true);
    expect(key('Delete')).toBe(true);
    expect(document.activeElement).toBe(input);
    key('Escape');
    expect(focused()).toBe('flight:web');
  });

  it('closes an ended flight with Delete, and leaves a running one alone', () => {
    const onClose = vi.fn();
    render(<List onClose={onClose} />);
    click(rowOf('web'));
    expect(key('Delete')).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    click(rowOf('old'));
    expect(key('Delete')).toBe(false);
    expect(onClose).toHaveBeenCalledExactlyOnceWith(FLIGHTS[2]);
  });

  it('moves focus to the row that takes the place of one that was closed', () => {
    const { rerender } = render(<List />);
    click(rowOf('old'));
    rerender(<List flights={FLIGHTS.slice(0, 2)} />);
    expect(focused()).toBe('flight:web');
    expect(tabStops()).toEqual(['flight:web']);
  });

  it('opens the row menu with the Menu key and hands focus back on Esc', () => {
    render(<List />);
    click(rowOf('web'));
    key('ContextMenu');
    expect(find('[role="menu"]').getAttribute('aria-label')).toBe('Actions for web');
    key('Escape');
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(focused()).toBe('flight:web');
  });

  it('asks before Stop from the menu, with focus on Yes, and stops on Enter there', () => {
    const onStop = vi.fn();
    render(<List onStop={onStop} />);
    click(rowOf('web'));
    key('ContextMenu');
    click(menuItem('Stop'));
    const question = find('.flight-item .confirm-inline');
    expect(question.getAttribute('role')).toBe('group');
    expect(question.getAttribute('aria-label')).toBe(
      'Stop web? It is working now and stops mid-turn. You can resume it from the flight list.',
    );
    expect(find('.confirm-question').textContent).toBe('Stop?');
    expect(document.activeElement?.textContent).toBe('Yes');
    expect(onStop).not.toHaveBeenCalled();
    // Enter on a focused button is its click.
    click(document.activeElement as HTMLElement);
    expect(onStop).toHaveBeenCalledExactlyOnceWith(FLIGHTS[1]);
    expect(document.querySelector('.confirm-inline')).toBeNull();
    expect(focused()).toBe('flight:web');
  });
});

const menuItem = (label: string) => {
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (i) => i.textContent === label,
  );
  if (!item) throw new Error(`no ${label} in the menu`);
  return item;
};
const stopButton = (id: string) =>
  find('.row-quick .row-action:not(.row-more)', rowOf(id).closest('li') as HTMLElement);

describe('a question on a flight row', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('takes the place of the Stop button, and Esc is No', () => {
    const onStop = vi.fn();
    render(<List onStop={onStop} />);
    click(stopButton('web'));
    expect(find('.row-quick.asking .confirm-question').textContent).toBe('Stop?');
    expect(key('Escape')).toBe(false);
    expect(document.querySelector('.confirm-inline')).toBeNull();
    expect(onStop).not.toHaveBeenCalled();
    expect(focused()).toBe('flight:web');
  });

  it('takes No for an answer from its No button', () => {
    const onStop = vi.fn();
    render(<List onStop={onStop} />);
    click(stopButton('web'));
    click(find('.confirm-inline button:last-child'));
    expect(document.querySelector('.confirm-inline')).toBeNull();
    expect(onStop).not.toHaveBeenCalled();
  });

  it('is No when it is not answered within a few seconds', () => {
    const onStop = vi.fn();
    render(<List onStop={onStop} />);
    click(stopButton('web'));
    act(() => {
      vi.advanceTimersByTime(CONFIRM_MS - 1);
    });
    expect(document.querySelector('.confirm-inline')).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(document.querySelector('.confirm-inline')).toBeNull();
    expect(onStop).not.toHaveBeenCalled();
    expect(focused()).toBe('flight:web');
  });

  it('waits while the pointer rests on it', () => {
    render(<List />);
    click(stopButton('web'));
    const question = find('.confirm-inline');
    // React listens for pointerover and pointerout to make its enter and leave events.
    act(() => {
      question.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    });
    act(() => {
      vi.advanceTimersByTime(CONFIRM_MS * 3);
    });
    expect(document.querySelector('.confirm-inline')).not.toBeNull();
    act(() => {
      question.dispatchEvent(
        new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body }),
      );
    });
    act(() => {
      vi.advanceTimersByTime(CONFIRM_MS);
    });
    expect(document.querySelector('.confirm-inline')).toBeNull();
  });

  it('does not take the second click of a double click as Yes', () => {
    const onStop = vi.fn();
    render(<List onStop={onStop} />);
    click(stopButton('web'));
    act(() => {
      find('.confirm-inline button:first-of-type').dispatchEvent(
        new MouseEvent('click', { bubbles: true, detail: 2 }),
      );
    });
    expect(onStop).not.toHaveBeenCalled();
    expect(document.querySelector('.confirm-inline')).not.toBeNull();
  });

  it('asks before Remove worktree, and goes when the flight no longer offers the action', () => {
    const onRemoveWorktree = vi.fn();
    const tree = {
      repo: 'C:\\work\\shop',
      path: 'C:\\work\\.flights\\shop\\old',
      branch: 'fd/old',
    };
    const withTree = [...FLIGHTS.slice(0, 2), { ...(FLIGHTS[2] as FlightInfo), worktree: tree }];
    const { rerender } = render(<List flights={withTree} onRemoveWorktree={onRemoveWorktree} />);
    click(rowOf('old'));
    key('ContextMenu');
    click(menuItem('Remove worktree'));
    expect(find('.confirm-question').textContent).toBe('Remove worktree?');
    expect(find('.confirm-inline').getAttribute('aria-label')).toMatch(
      /^Delete the worktree folder C:\\work\\\.flights\\shop\\old of old\? The branch fd\/old is kept\./,
    );
    // The worktree went another way meanwhile: nothing is left to ask about.
    rerender(<List flights={FLIGHTS} onRemoveWorktree={onRemoveWorktree} />);
    expect(document.querySelector('.confirm-inline')).toBeNull();
    expect(onRemoveWorktree).not.toHaveBeenCalled();
  });

  it('opens Launch filled in with the flight from Save as launch in its menu (#443)', () => {
    const onSaveAsLaunch = vi.fn();
    render(<List onSaveAsLaunch={onSaveAsLaunch} />);
    click(rowOf('web'));
    key('ContextMenu');
    click(menuItem('Save as launch...'));
    expect(onSaveAsLaunch).toHaveBeenCalledExactlyOnceWith(FLIGHTS[1]);
  });

  it('closes an ended flight at once, with no question', () => {
    const onClose = vi.fn();
    render(<List onClose={onClose} />);
    click(rowOf('old'));
    key('ContextMenu');
    click(menuItem('Close'));
    expect(document.querySelector('.confirm-inline')).toBeNull();
    expect(onClose).toHaveBeenCalledExactlyOnceWith(FLIGHTS[2]);
  });
});

const MANY = [flight('a'), flight('b'), flight('c'), flight('d')];
const selectedIds = () => find('.flights').dataset.selected;
/** A click with a modifier key held: the row takes focus first, as in a browser. */
const clickWith = (el: HTMLElement, init: MouseEventInit) =>
  act(() => {
    el.focus();
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
  });

describe('selecting flights in the list', () => {
  beforeEach(() => {
    vi.mocked(revealFlight).mockClear();
  });

  it('shows the flight on a plain click, and selects nothing', () => {
    render(<List flights={MANY} />);
    click(rowOf('b'));
    expect(revealFlight).toHaveBeenCalledExactlyOnceWith(null, MANY[1]);
    expect(selectedIds()).toBe('');
  });

  it('toggles a flight with Ctrl+click without showing it, and marks its row', () => {
    render(<List flights={MANY} />);
    clickWith(rowOf('b'), { ctrlKey: true });
    clickWith(rowOf('d'), { ctrlKey: true });
    expect(selectedIds()).toBe('b d');
    expect(revealFlight).not.toHaveBeenCalled();
    expect(rowOf('b').closest('li')?.classList.contains('selected')).toBe(true);
    expect(rowOf('a').closest('li')?.classList.contains('selected')).toBe(false);
    expect(rowOf('b').getAttribute('aria-label')).toMatch(/, selected$/);
    expect(rowOf('a').getAttribute('aria-label')).not.toMatch(/selected/);
    clickWith(rowOf('b'), { ctrlKey: true });
    expect(selectedIds()).toBe('d');
  });

  it('selects from the row clicked last to the one Shift+clicked, in either direction', () => {
    render(<List flights={MANY} />);
    click(rowOf('b'));
    clickWith(rowOf('d'), { shiftKey: true });
    expect(selectedIds()).toBe('b c d');
    // The anchor stays where it was: another Shift+click selects from it again.
    clickWith(rowOf('a'), { shiftKey: true });
    expect(selectedIds()).toBe('a b');
    expect(revealFlight).toHaveBeenCalledTimes(1);
  });

  it('selects only the row on a Shift+click with no row clicked before', () => {
    render(<List flights={MANY} />);
    clickWith(rowOf('c'), { shiftKey: true });
    expect(selectedIds()).toBe('c');
  });

  it('toggles the focused row with Space, which never clicks it, and ranges with Shift+Space', () => {
    render(<List flights={MANY} />);
    clickWith(rowOf('a'), { ctrlKey: true });
    key('ArrowDown');
    key('ArrowDown');
    expect(press(rowOf('c'), ' ', { shiftKey: true })).toBe(false);
    expect(selectedIds()).toBe('a b c');
    key('ArrowDown');
    expect(key(' ')).toBe(false);
    expect(selectedIds()).toBe('a b c d');
    key(' ');
    expect(selectedIds()).toBe('a b c');
    // The key going up is what clicks a button: it is stopped too.
    let unhandled = true;
    act(() => {
      unhandled = rowOf('d').dispatchEvent(
        new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true }),
      );
    });
    expect(unhandled).toBe(false);
    expect(revealFlight).not.toHaveBeenCalled();
  });

  it('deselects a flight whose row leaves the list, and does not select it again if it returns', () => {
    const { rerender } = render(<List flights={MANY} />);
    clickWith(rowOf('b'), { ctrlKey: true });
    clickWith(rowOf('c'), { ctrlKey: true });
    rerender(<List flights={[MANY[0], MANY[2], MANY[3]] as FlightInfo[]} />);
    expect(selectedIds()).toBe('c');
    rerender(<List flights={MANY} />);
    expect(selectedIds()).toBe('c');
  });

  it('deselects the flights of a group that is closed', () => {
    render(<List />);
    clickWith(rowOf('web'), { ctrlKey: true });
    clickWith(rowOf('old'), { ctrlKey: true });
    expect(selectedIds()).toBe('web old');
    click(ended());
    key('ArrowLeft');
    expect(selectedIds()).toBe('web');
    key('ArrowRight');
    expect(selectedIds()).toBe('web');
  });

  it('keeps the row keys and the menu working on a selected row', () => {
    const onClose = vi.fn();
    render(<List onClose={onClose} />);
    clickWith(rowOf('old'), { ctrlKey: true });
    key('ContextMenu');
    expect(find('[role="menu"]').getAttribute('aria-label')).toBe('Actions for old');
    key('Escape');
    expect(key('Delete')).toBe(false);
    expect(onClose).toHaveBeenCalledExactlyOnceWith(FLIGHTS[2]);
  });
});

describe('reordering the flight list', () => {
  const shown = () =>
    [...document.querySelectorAll<HTMLElement>('.flights [data-row^="flight:"]')].map((el) =>
      el.dataset.row?.slice('flight:'.length),
    );
  /** A drag event as the browser sends it, with what the row put in it. jsdom has no DragEvent. */
  const drag = (type: string, target: Element, clientY = 0) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
    const dataTransfer = { setData: vi.fn(), setDragImage: vi.fn(), dropEffect: 'none' };
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
    let unhandled = true;
    act(() => {
      unhandled = target.dispatchEvent(event);
    });
    return { unhandled, dataTransfer };
  };
  const lineOn = (id: string) =>
    [...(rowOf(id).closest('li')?.classList ?? [])].find((c) => c.startsWith('drop-'));

  beforeEach(() => {
    vi.mocked(revealFlight).mockClear();
  });

  it('moves the focused row with Alt+Down and Alt+Up, and keeps focus on it', () => {
    render(<List flights={MANY} />);
    click(rowOf('a'));
    expect(press(rowOf('a'), 'ArrowDown', { altKey: true })).toBe(false);
    expect(shown()).toEqual(['b', 'a', 'c', 'd']);
    expect(focused()).toBe('flight:a');
    press(rowOf('a'), 'ArrowDown', { altKey: true });
    press(rowOf('a'), 'ArrowUp', { altKey: true });
    press(rowOf('b'), 'ArrowUp', { altKey: true });
    expect(shown()).toEqual(['b', 'a', 'c', 'd']);
    // The plain arrows still move focus, from where the row now is.
    key('ArrowDown');
    expect(focused()).toBe('flight:c');
  });

  it('moves a row among the ended flights only within the Ended group', () => {
    const flights = [...FLIGHTS, flight('older', { status: 'exited', exit: { exitCode: 0 } })];
    render(<List flights={flights} />);
    press(rowOf('older'), 'ArrowUp', { altKey: true });
    expect(shown()).toEqual(['api', 'web', 'older', 'old']);
    press(rowOf('older'), 'ArrowUp', { altKey: true });
    expect(shown()).toEqual(['api', 'web', 'older', 'old']);
  });

  it('takes Alt+Down and moves nothing while the list is sorted by status', () => {
    render(<List flights={MANY} sort="status" />);
    expect(press(rowOf('a'), 'ArrowDown', { altKey: true })).toBe(false);
    expect(shown()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('carries the flight and a drag image, and shows a line where the row would land', () => {
    render(<List flights={MANY} />);
    const { dataTransfer } = drag('dragstart', rowOf('a'));
    expect(dataTransfer.setData).toHaveBeenCalledExactlyOnceWith('application/x-fd-flight', 'a');
    expect(dataTransfer.setDragImage).toHaveBeenCalledTimes(1);
    // jsdom lays nothing out: every row is at 0, so 1 is past its middle and 0 is not.
    expect(drag('dragover', rowOf('c'), 1).unhandled).toBe(false);
    expect(lineOn('c')).toBe('drop-after');
    drag('dragover', rowOf('c'), 0);
    expect(lineOn('c')).toBe('drop-before');
    // Just before the row below is where it is already: no line, and no drop.
    expect(drag('dragover', rowOf('b'), 0).unhandled).toBe(true);
    expect(lineOn('b')).toBeUndefined();
    expect(lineOn('c')).toBeUndefined();
  });

  it('moves the row on drop, and clears the line', () => {
    render(<List flights={MANY} />);
    drag('dragstart', rowOf('a'));
    drag('dragover', rowOf('c'), 1);
    expect(drag('drop', rowOf('c'), 1).unhandled).toBe(false);
    expect(shown()).toEqual(['b', 'c', 'a', 'd']);
    expect(lineOn('c')).toBeUndefined();
    drag('dragend', rowOf('a'));
    // A plain click still shows the flight.
    click(rowOf('a'));
    expect(revealFlight).toHaveBeenCalledExactlyOnceWith(null, MANY[0]);
  });

  it('shows no line once the drag has left the list or ended', () => {
    render(<List flights={MANY} />);
    drag('dragstart', rowOf('a'));
    drag('dragover', rowOf('c'), 1);
    drag('dragleave', find('.flights'));
    expect(lineOn('c')).toBeUndefined();
    drag('dragover', rowOf('d'), 1);
    expect(lineOn('d')).toBe('drop-after');
    drag('dragend', rowOf('a'));
    expect(lineOn('d')).toBeUndefined();
    // With no row being dragged (a file from Explorer, say), the list takes nothing.
    expect(drag('dragover', rowOf('c'), 1).unhandled).toBe(true);
  });

  it('lets a running flight land only among running flights, and never while sorted by status', () => {
    const { rerender } = render(<List />);
    drag('dragstart', rowOf('api'));
    expect(drag('dragover', rowOf('old'), 1).unhandled).toBe(true);
    expect(drag('dragover', rowOf('web'), 1).unhandled).toBe(false);
    drag('dragend', rowOf('api'));
    rerender(<List sort="status" />);
    drag('dragstart', rowOf('web'));
    expect(drag('dragover', rowOf('api'), 0).unhandled).toBe(true);
  });
});

describe('the rows of the flight list', () => {
  it('is a list whose rows say their status in their names', () => {
    render(<List />);
    const row = rowOf('api');
    expect(row.closest('li')?.parentElement?.tagName).toBe('UL');
    expect(row.getAttribute('aria-label')).toMatch(
      /^api, needs you for .+, Claude needs your permission to use Bash, hidden$/,
    );
    expect(rowOf('old').getAttribute('aria-label')).toMatch(/^old, stopped for .+, hidden$/);
  });
});

describe('MemoFlightRow (#294)', () => {
  const a = flight('a');
  const base: {
    flight: FlightInfo;
    tabStop: boolean;
    rowKey: string;
    overlap: { text: string; title: string } | null;
  } = {
    flight: a,
    tabStop: false,
    rowKey: 'f:a',
    overlap: { text: 'x', title: 'y' },
  };

  it('is drawn again only when what it shows changed', () => {
    // The notes are new objects on every render: the same words are the same note.
    expect(sameRowProps(base, { ...base, overlap: { text: 'x', title: 'y' } })).toBe(true);
    expect(sameRowProps(base, { ...base, overlap: { text: 'x', title: 'z' } })).toBe(false);
    expect(sameRowProps(base, { ...base, overlap: null })).toBe(false);
    expect(sameRowProps(base, { ...base, tabStop: true })).toBe(false);
    // A flight the daemon pushed again unchanged keeps its object (pendingClose.keepUnchanged).
    expect(sameRowProps(base, { ...base, flight: { ...a } })).toBe(false);
  });
});
