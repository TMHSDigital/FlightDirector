import { type FlightInfo, promptable } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import {
  bulkActions,
  bulkStopConfirm,
  keepShown,
  rowFlights,
  selectRange,
  toggleSelected,
} from './selection';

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
const ended = (id: string, over: Partial<FlightInfo> = {}) =>
  flight(id, { status: 'exited', exit: { exitCode: 0 }, stopped: true, ...over });

const ORDER = ['a', 'b', 'c', 'd', 'e'];

describe('rowFlights', () => {
  it('lists the flights of the rows in order, without the headings', () => {
    expect(
      rowFlights([
        { key: 'flight:a' },
        { key: 'mission:m1', open: true },
        { key: 'flight:b', parent: 'mission:m1' },
        { key: 'ended', open: true },
        { key: 'flight:c', parent: 'ended' },
      ]),
    ).toEqual(['a', 'b', 'c']);
  });
});

describe('toggleSelected', () => {
  it('adds a flight, and takes it out again', () => {
    const one = toggleSelected(new Set(), 'a');
    expect([...one]).toEqual(['a']);
    expect([...toggleSelected(toggleSelected(one, 'b'), 'a')]).toEqual(['b']);
  });

  it('leaves the set it was given alone', () => {
    const before = new Set(['a']);
    toggleSelected(before, 'a');
    expect([...before]).toEqual(['a']);
  });
});

describe('selectRange', () => {
  it('selects from the anchor to the row, both included, downward and upward', () => {
    expect(selectRange(ORDER, 'b', 'd')).toEqual(['b', 'c', 'd']);
    expect(selectRange(ORDER, 'd', 'a')).toEqual(['a', 'b', 'c', 'd']);
    expect(selectRange(ORDER, 'c', 'c')).toEqual(['c']);
  });

  it('selects only the row when there is no anchor, or its row no longer shows', () => {
    expect(selectRange(ORDER, null, 'd')).toEqual(['d']);
    expect(selectRange(ORDER, 'gone', 'd')).toEqual(['d']);
  });

  it('selects nothing for a row that does not show', () => {
    expect(selectRange(ORDER, 'a', 'gone')).toEqual([]);
  });
});

describe('keepShown', () => {
  it('deselects the flights whose rows no longer show', () => {
    expect([...keepShown(new Set(['a', 'c', 'gone']), ORDER)]).toEqual(['a', 'c']);
    expect([...keepShown(new Set(['a', 'c']), ['c'])]).toEqual(['c']);
    expect(keepShown(new Set(['a']), []).size).toBe(0);
  });

  it('is the same set when every selected row still shows', () => {
    const selected = new Set(['a', 'c']);
    expect(keepShown(selected, ORDER)).toBe(selected);
  });
});

describe('promptable', () => {
  it('is a running flight that is idle or done', () => {
    expect(promptable(flight('a', { status: 'idle' }))).toBe(true);
    expect(promptable(flight('a', { status: 'done' }))).toBe(true);
    expect(promptable(flight('a'))).toBe(false);
    expect(promptable(flight('a', { status: 'needs-you' }))).toBe(false);
    expect(promptable(ended('a'))).toBe(false);
  });
});

describe('bulkActions', () => {
  const none = (_id: string) => false;
  const offered = (flights: FlightInfo[], isPopped = none) =>
    bulkActions(flights, isPopped).map((a) => `${a.label}: ${a.flights.map((f) => f.id)}`);

  it('gives each action only the selected flights it is valid for, with their count', () => {
    const selected = [
      flight('work'),
      flight('idle', { status: 'idle' }),
      flight('done', { status: 'done', muted: true }),
      ended('old'),
    ];
    expect(offered(selected)).toEqual([
      'Stop 3: work,idle,done',
      'Stop and close 2: idle,done',
      'Close 1: old',
      'Mute 2: work,idle',
      'Show 4: work,idle,done,old',
      'Save as launch 4: work,idle,done,old',
      'Prompt 2: idle,done',
    ]);
  });

  it('leaves out an action that is valid for none of them', () => {
    expect(offered([ended('old'), ended('older')])).toEqual([
      'Close 2: old,older',
      'Show 2: old,older',
      'Save as launch 2: old,older',
    ]);
    expect(offered([flight('work')])).toEqual([
      'Stop 1: work',
      'Mute 1: work',
      'Show 1: work',
      'Save as launch 1: work',
    ]);
    expect(offered([])).toEqual([]);
  });

  it('offers Unmute once every running flight in the selection is muted', () => {
    const muted = [flight('a', { muted: true }), flight('b', { muted: true }), ended('old')];
    expect(bulkActions(muted, none).find((a) => a.id === 'unmute')).toMatchObject({
      label: 'Unmute 2',
      flights: [muted[0], muted[1]],
    });
    expect(bulkActions(muted, none).some((a) => a.id === 'mute')).toBe(false);
  });

  it('does not show a flight that is in its own window in a tile', () => {
    expect(offered([flight('a'), flight('b')], (id) => id === 'a')).toContain('Show 1: b');
  });

  it('offers Save as launch only for flights a launch may start (#443)', () => {
    const constellation = { id: '11111111-1111-4111-8111-111111111111', name: 'Refunds' };
    const selected = [
      flight('keep'),
      flight('assistant', { role: 'assistant' }),
      flight('director', { role: 'director', constellation }),
      flight('member', { constellation }),
      flight('sign-in', { signIn: true }),
    ];
    const save = bulkActions(selected, none).find((a) => a.id === 'saveAsLaunch');
    expect(save).toMatchObject({ label: 'Save as launch 1' });
    expect(save?.flights.map((f) => f.id)).toEqual(['keep']);
    expect(save?.title).toBe(
      'Open Launch with the 1 selected flight filled in, ready to save as a launch',
    );
    expect(bulkActions(selected.slice(1), none).some((a) => a.id === 'saveAsLaunch')).toBe(false);
    const two = bulkActions([flight('a'), flight('b'), ended('old')], none).find(
      (a) => a.id === 'saveAsLaunch',
    );
    expect(two?.title).toBe(
      'Open Launch with the 3 selected flights filled in, ready to save as a launch',
    );
  });

  it('says in its tooltips how many flights each reaches', () => {
    const [stop] = bulkActions([flight('a'), flight('b'), ended('old')], none);
    expect(stop?.title).toBe('End the 2 selected flights that are running. Asks once first.');
    const [one] = bulkActions([flight('a')], none);
    expect(one?.title).toBe('End the 1 selected flight that is running. Asks once first.');
  });
});

describe('bulkStopConfirm', () => {
  it('asks once for all of them, naming them', () => {
    expect(bulkStopConfirm([flight('api', { status: 'idle' }), flight('web')])).toEqual({
      question: 'Stop 2?',
      detail:
        'Stop 2 flights (api, web)? 1 is working now and stops mid-turn. You can resume them from the flight list.',
    });
  });

  it('says nothing of mid-turn when none is working', () => {
    expect(bulkStopConfirm([flight('api', { status: 'idle' })]).detail).toBe(
      'Stop 1 flight (api)? You can resume it from the flight list.',
    );
  });
});
