import type { FlightInfo } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import {
  arrangeFlights,
  ENDED_ROW,
  flightBucket,
  flightRowKey,
  holdBuckets,
  type ListChoice,
  type ListRow,
  listRows,
  matchesFilter,
  missionOfRow,
  missionRowKey,
  rowAfter,
  rowKeyAction,
  statusChips,
} from './flightList';

const flight = (id: string, over: Partial<FlightInfo> = {}): FlightInfo => ({
  id,
  cwd: `C:\\Users\\Jane Doe\\work\\${id}`,
  args: [],
  pid: 1,
  exit: null,
  status: 'idle',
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
  flight(id, { status: 'exited', exit: { exitCode: 0 }, ...over });
const mission = { id: 'm1', name: 'Checkout' };
const BY_START: ListChoice = { sort: 'start', query: '', status: null };
const BY_STATUS: ListChoice = { sort: 'status', query: '', status: null };

/** A listing as ids: a constellation as its id with its shown members. */
const ids = (listing: ReturnType<typeof arrangeFlights>) => ({
  entries: listing.entries.map((e) =>
    e.group ? `${e.group.constellation.id}[${e.shown.map((f) => f.id).join(',')}]` : e.flight.id,
  ),
  ended: listing.ended.map((f) => f.id),
});

describe('flightBucket', () => {
  it('is the status of a running flight, and ended for one that exited or crashed', () => {
    expect(flightBucket(flight('a', { status: 'needs-you' }))).toBe('needs-you');
    expect(flightBucket(flight('a', { status: 'starting' }))).toBe('starting');
    const failed = { turnError: 'Usage limit reached' };
    expect(flightBucket(flight('a', { status: 'done', ...failed }))).toBe('stopped');
    expect(flightBucket(flight('a', { status: 'idle', ...failed }))).toBe('stopped');
    expect(flightBucket(flight('a', { status: 'working', ...failed }))).toBe('working');
    expect(flightBucket(ended('a'))).toBe('ended');
    expect(flightBucket(flight('a', { status: 'error', exit: { exitCode: 1 } }))).toBe('ended');
  });
});

describe('stopped and crashed flights (#731, #739)', () => {
  const failed = { turnError: 'Usage limit reached' };
  it('count apart from done, and filter apart', () => {
    const flights = [flight('a', { status: 'done' }), flight('b', { status: 'done', ...failed })];
    expect(statusChips(flights, null).map((c) => c.label)).toEqual(['1 stopped', '1 done']);
    expect(ids(arrangeFlights(flights, { ...BY_START, status: 'done' })).entries).toEqual(['a']);
    expect(ids(arrangeFlights(flights, { ...BY_START, status: 'stopped' })).entries).toEqual(['b']);
  });

  it('sort after needs you and before done, a crashed member of a mission too', () => {
    const flights = [
      flight('done', { status: 'done' }),
      flight('stopped', { status: 'done', ...failed }),
      flight('needs', { status: 'needs-you' }),
      flight('m-done', { status: 'done', constellation: mission }),
      flight('m-crash', { status: 'error', exit: { exitCode: 1 }, constellation: mission }),
      ended('m-ended', { constellation: mission }),
    ];
    expect(ids(arrangeFlights(flights, BY_STATUS)).entries).toEqual([
      'needs',
      'm1[m-crash,m-done,m-ended]',
      'stopped',
      'done',
    ]);
  });
});

describe('statusChips', () => {
  it('counts each status that has flights, flights that need you first', () => {
    const chips = statusChips(
      [
        flight('a', { status: 'working' }),
        flight('b', { status: 'needs-you' }),
        flight('c', { status: 'working' }),
        ended('d'),
      ],
      null,
    );
    expect(chips.map((c) => c.label)).toEqual(['1 needs you', '2 working', '1 ended']);
    expect(
      statusChips(
        [flight('a', { status: 'needs-you' }), flight('b', { status: 'needs-you' })],
        null,
      )[0]?.label,
    ).toBe('2 need you');
  });

  it('keeps the chip the list is filtered to once no flight has that status', () => {
    expect(statusChips([flight('a')], 'working').map((c) => c.label)).toEqual([
      '0 working',
      '1 idle',
    ]);
    expect(statusChips([], null)).toEqual([]);
  });
});

describe('matchesFilter', () => {
  const f = flight('api', {
    name: 'Payments',
    cwd: 'D:\\Work Repos\\shop\\.flights\\api',
    worktree: {
      repo: 'D:\\Work Repos\\shop',
      path: 'D:\\Work Repos\\shop\\.flights\\api',
      branch: 'fd/fix-login',
    },
  });

  it('matches the name, the folder, and the branch, ignoring case', () => {
    expect(matchesFilter(f, 'pay')).toBe(true);
    expect(matchesFilter(f, 'work repos\\shop')).toBe(true);
    expect(matchesFilter(f, 'FIX-LOGIN')).toBe(true);
    expect(matchesFilter(f, 'checkout')).toBe(false);
  });

  it('wants every word, and matches everything when empty', () => {
    expect(matchesFilter(f, 'shop login')).toBe(true);
    expect(matchesFilter(f, 'shop checkout')).toBe(false);
    expect(matchesFilter(f, '  ')).toBe(true);
  });
});

describe('arrangeFlights', () => {
  const flights = [
    flight('a', { status: 'idle' }),
    flight('m-dir', { status: 'working', constellation: mission }),
    ended('x'),
    flight('b', { status: 'working' }),
    flight('m-api', { status: 'needs-you', constellation: mission }),
    flight('c', { status: 'needs-you' }),
    ended('m-old', { constellation: mission }),
    flight('d', { status: 'done' }),
  ];

  it('by start: constellations first, then the rest as they started, ended flights apart', () => {
    expect(ids(arrangeFlights(flights, BY_START))).toEqual({
      entries: ['m1[m-dir,m-api,m-old]', 'a', 'b', 'c', 'd'],
      ended: ['x'],
    });
  });

  it('by status: needs you, done, working, idle; a constellation moves as one block', () => {
    expect(ids(arrangeFlights(flights, BY_STATUS))).toEqual({
      entries: ['m1[m-api,m-dir,m-old]', 'c', 'd', 'b', 'a'],
      ended: ['x'],
    });
    // A constellation with nothing urgent comes after a flight that needs you.
    const calm = flights.map((f) => (f.id === 'm-api' ? { ...f, status: 'working' as const } : f));
    expect(ids(arrangeFlights(calm, BY_STATUS)).entries).toEqual([
      'c',
      'd',
      'm1[m-dir,m-api,m-old]',
      'b',
      'a',
    ]);
  });

  it('ranks a mission with a plan to approve as needing you (#239)', () => {
    const calm = flights.map((f) => (f.id === 'm-api' ? { ...f, status: 'working' as const } : f));
    expect(
      ids(arrangeFlights(calm, BY_STATUS, undefined, undefined, new Set(['m1']))).entries,
    ).toEqual(['m1[m-dir,m-api,m-old]', 'c', 'd', 'b', 'a']);
  });

  it('keeps the start order among flights of one status', () => {
    const same = [flight('z', { status: 'working' }), flight('a', { status: 'working' })];
    expect(ids(arrangeFlights(same, BY_STATUS)).entries).toEqual(['z', 'a']);
  });

  it('filters by status, keeping a constellation only while a member matches', () => {
    expect(ids(arrangeFlights(flights, { ...BY_START, status: 'needs-you' }))).toEqual({
      entries: ['m1[m-api]', 'c'],
      ended: [],
    });
    expect(ids(arrangeFlights(flights, { ...BY_START, status: 'ended' }))).toEqual({
      entries: ['m1[m-old]'],
      ended: ['x'],
    });
    expect(ids(arrangeFlights(flights, { ...BY_START, status: 'done' })).entries).toEqual(['d']);
  });

  it('filters by text, and keeps the whole constellation for its heading', () => {
    const listing = arrangeFlights(flights, { ...BY_START, query: 'm-a' });
    expect(ids(listing)).toEqual({ entries: ['m1[m-api]'], ended: [] });
    const entry = listing.entries[0];
    expect(entry?.group?.flights.map((f) => f.id)).toEqual(['m-dir', 'm-api', 'm-old']);
  });

  it('places a flight by its held bucket, not its own', () => {
    const now = flights.map((f) =>
      f.id === 'a' ? { ...f, status: 'needs-you' as const } : f.id === 'b' ? ended('b') : f,
    );
    const held = holdBuckets(null, flights, false);
    expect(ids(arrangeFlights(now, BY_STATUS, held))).toEqual(
      ids(arrangeFlights(flights, BY_STATUS)),
    );
    // Once let go, they move: a needs you, b has ended.
    expect(ids(arrangeFlights(now, BY_STATUS))).toEqual({
      entries: ['m1[m-api,m-dir,m-old]', 'a', 'c', 'd'],
      ended: ['x', 'b'],
    });
  });
});

describe('holdBuckets', () => {
  const before = [flight('a', { status: 'working' }), flight('b', { status: 'idle' })];
  const after = [flight('a', { status: 'done' }), flight('c', { status: 'starting' })];

  it('follows the flights while nothing is held', () => {
    const prev = holdBuckets(null, before, false);
    expect([...holdBuckets(prev, after, false)]).toEqual([
      ['a', 'done'],
      ['c', 'starting'],
    ]);
  });

  it('keeps what a flight had while held, adds new flights, and drops gone ones', () => {
    const prev = holdBuckets(null, before, false);
    expect([...holdBuckets(prev, after, true)]).toEqual([
      ['a', 'working'],
      ['c', 'starting'],
    ]);
    expect([...holdBuckets(null, after, true)]).toEqual([
      ['a', 'done'],
      ['c', 'starting'],
    ]);
  });
});

describe('listRows', () => {
  const flights = [
    flight('d', { constellation: mission }),
    flight('m', { constellation: mission }),
    flight('loose', { constellation: { id: 'c2', name: 'Pair' } }),
    flight('a'),
    ended('x'),
  ];
  const listing = arrangeFlights(flights, BY_START);
  const at = (over: Partial<Parameters<typeof listRows>[1]> = {}) => ({
    mission: (id: string) => (id === 'm1' ? ('open' as const) : null),
    endedOpen: true,
    filtered: false,
    ...over,
  });

  it('lists headings and flights from top to bottom, each flight under its heading', () => {
    expect(listRows(listing, at())).toEqual([
      { key: 'mission:m1', open: true },
      { key: 'flight:d', parent: 'mission:m1' },
      { key: 'flight:m', parent: 'mission:m1' },
      // A constellation with no mission: its heading is no row.
      { key: 'flight:loose', parent: undefined },
      { key: 'flight:a' },
      { key: 'ended', open: true },
      { key: 'flight:x', parent: 'ended' },
    ]);
  });

  it('leaves out the flights of a collapsed group', () => {
    const rows = listRows(listing, at({ mission: () => 'collapsed', endedOpen: false }));
    expect(rows.map((r) => r.key)).toEqual(['mission:m1', 'mission:c2', 'flight:a', 'ended']);
    expect(rows[0]?.open).toBe(false);
  });

  it('knows a mission heading from its key', () => {
    expect(missionOfRow(missionRowKey('m1'))).toBe('m1');
    expect(missionOfRow(flightRowKey('m1'))).toBeNull();
    expect(missionOfRow(ENDED_ROW)).toBeNull();
  });

  it('has no Ended heading while a filter holds the group open', () => {
    const rows = listRows(listing, at({ endedOpen: false, filtered: true }));
    expect(rows.at(-1)).toEqual({ key: 'flight:x', parent: undefined });
    expect(rows.some((r) => r.key === ENDED_ROW)).toBe(false);
  });
});

describe('rowKeyAction', () => {
  const rows: ListRow[] = [
    { key: 'mission:m1', open: true },
    { key: 'flight:d', parent: 'mission:m1' },
    { key: 'flight:a' },
    { key: 'ended', open: false },
  ];

  it('moves by one with Up and Down and stops at the ends', () => {
    expect(rowKeyAction(rows, 'flight:d', 'ArrowDown')).toEqual({ focus: 'flight:a' });
    expect(rowKeyAction(rows, 'flight:d', 'ArrowUp')).toEqual({ focus: 'mission:m1' });
    expect(rowKeyAction(rows, 'mission:m1', 'ArrowUp')).toBeNull();
    expect(rowKeyAction(rows, 'ended', 'ArrowDown')).toBeNull();
  });

  it('goes to the ends with Home and End', () => {
    expect(rowKeyAction(rows, 'flight:a', 'Home')).toEqual({ focus: 'mission:m1' });
    expect(rowKeyAction(rows, 'flight:a', 'End')).toEqual({ focus: 'ended' });
    expect(rowKeyAction(rows, 'ended', 'End')).toBeNull();
  });

  it('closes an open group with Left and opens a closed one with Right', () => {
    expect(rowKeyAction(rows, 'mission:m1', 'ArrowLeft')).toEqual({ toggle: 'mission:m1' });
    expect(rowKeyAction(rows, 'ended', 'ArrowRight')).toEqual({ toggle: 'ended' });
    expect(rowKeyAction(rows, 'ended', 'ArrowLeft')).toBeNull();
  });

  it('goes from a flight to its heading with Left, and into an open group with Right', () => {
    expect(rowKeyAction(rows, 'flight:d', 'ArrowLeft')).toEqual({ focus: 'mission:m1' });
    expect(rowKeyAction(rows, 'mission:m1', 'ArrowRight')).toEqual({ focus: 'flight:d' });
    expect(rowKeyAction(rows, 'flight:a', 'ArrowLeft')).toBeNull();
    expect(rowKeyAction(rows, 'flight:a', 'ArrowRight')).toBeNull();
  });

  it('does nothing for other keys or a row that is not in the list', () => {
    expect(rowKeyAction(rows, 'flight:a', 'Enter')).toBeNull();
    expect(rowKeyAction(rows, 'flight:gone', 'ArrowDown')).toBeNull();
    expect(rowKeyAction([], 'flight:a', 'Home')).toBeNull();
  });
});

describe('rowAfter', () => {
  const before = ['a', 'b', 'c'];

  it('is the next row that is still there, else the one before', () => {
    expect(rowAfter(before, ['a', 'c'], 'b')).toBe('c');
    expect(rowAfter(before, ['a', 'b'], 'c')).toBe('b');
    expect(rowAfter(before, ['a'], 'b')).toBe('a');
  });

  it('is null when no row is left, and the first row for one it never knew', () => {
    expect(rowAfter(before, [], 'b')).toBeNull();
    expect(rowAfter(before, ['a', 'c'], 'z')).toBe('a');
  });
});
