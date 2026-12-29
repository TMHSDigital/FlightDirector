import type { FlightInfo, FlightStatus } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import {
  focusedNow,
  fuzzyScore,
  MAX_RECENT_FLIGHTS,
  previousFlight,
  rankFlights,
  rankPaths,
} from './fuzzy';

const flight = (id: string, cwd: string, status: FlightStatus = 'idle'): FlightInfo => ({
  id,
  cwd,
  args: [],
  pid: 1,
  exit: null,
  status,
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
});

describe('fuzzyScore', () => {
  it('matches letters in order, case-insensitively, and rejects the rest', () => {
    expect(fuzzyScore('fd', 'FlightDirector')).not.toBeNull();
    expect(fuzzyScore('df', 'FlightDirector')).toBeNull();
    expect(fuzzyScore('', 'anything')).toBe(0);
  });

  it('prefers consecutive letters and word starts', () => {
    const tight = fuzzyScore('api', 'api-server') as number;
    const loose = fuzzyScore('api', 'a-p-i') as number;
    expect(tight).toBeGreaterThan(loose);
    const start = fuzzyScore('ser', 'my-server') as number;
    const middle = fuzzyScore('erv', 'my-server') as number;
    expect(start).toBeGreaterThan(middle);
  });
});

describe('rankFlights', () => {
  const flights = [
    flight('a', 'D:\\work\\web-app', 'idle'),
    flight('b', 'D:\\work\\api-server', 'done'),
    flight('c', 'C:\\Users\\Jane Doe\\notes', 'needs-you'),
    flight('d', 'D:\\work\\api-client', 'working'),
  ];

  it('lists blocked, then finished, then the rest when the query is empty', () => {
    expect(rankFlights(flights, '').map((f) => f.id)).toEqual(['c', 'b', 'd', 'a']);
  });

  it('has one order: needs you, crashed or stopped, done, working, background, the rest (#739)', () => {
    const list = [
      flight('exited', 'D:\\w\\a', 'exited'),
      flight('asleep', 'D:\\w\\b', 'asleep'),
      flight('idle', 'D:\\w\\c', 'idle'),
      flight('scheduled', 'D:\\w\\d', 'scheduled'),
      flight('background', 'D:\\w\\e', 'background'),
      flight('working', 'D:\\w\\f', 'working'),
      flight('done', 'D:\\w\\g', 'done'),
      { ...flight('stopped', 'D:\\w\\h', 'done'), turnError: 'Usage limit reached' },
      { ...flight('seen', 'D:\\w\\i', 'idle'), turnError: 'Overloaded' },
      flight('crashed', 'D:\\w\\j', 'error'),
      flight('needs', 'D:\\w\\k', 'needs-you'),
    ];
    expect(rankFlights(list, '').map((f) => f.id)).toEqual([
      'needs',
      'stopped',
      'seen',
      'crashed',
      'done',
      'working',
      'background',
      'idle',
      'scheduled',
      'asleep',
      'exited',
    ]);
  });

  it('filters by folder name and path, best match first', () => {
    expect(rankFlights(flights, 'api').map((f) => f.id)).toEqual(['b', 'd']);
    expect(rankFlights(flights, 'jane').map((f) => f.id)).toEqual(['c']);
    expect(rankFlights(flights, 'zzz')).toEqual([]);
  });

  it('lists the recent ones after the blocked ones, in their order, with no query (#606)', () => {
    expect(rankFlights(flights, '', ['a', 'c', 'd']).map((f) => f.id)).toEqual([
      'c',
      'a',
      'd',
      'b',
    ]);
    // A query ranks by match alone.
    expect(rankFlights(flights, 'api', ['d']).map((f) => f.id)).toEqual(['b', 'd']);
  });
});

describe('focusedNow and previousFlight (#606)', () => {
  const flights = [flight('a', 'D:\\a'), flight('b', 'D:\\b'), flight('c', 'D:\\c')];

  it('keeps each flight once, most recent first, and at most MAX_RECENT_FLIGHTS', () => {
    let recent: string[] = [];
    for (const id of ['a', 'b', 'a', 'c']) recent = focusedNow(recent, id);
    expect(recent).toEqual(['c', 'a', 'b']);
    for (let i = 0; i < 20; i++) recent = focusedNow(recent, `x${i}`);
    expect(recent).toHaveLength(MAX_RECENT_FLIGHTS);
    expect(recent[0]).toBe('x19');
  });

  it('goes back to the flight before, and pressed again comes back', () => {
    let recent = focusedNow(focusedNow([], 'a'), 'b');
    const back = previousFlight(recent, flights, 'b');
    expect(back?.id).toBe('a');
    recent = focusedNow(recent, 'a');
    expect(previousFlight(recent, flights, 'a')?.id).toBe('b');
  });

  it('skips flights that are gone, and goes to the last one when no flight tile is focused', () => {
    expect(previousFlight(['c', 'gone', 'a'], flights, 'c')?.id).toBe('a');
    expect(previousFlight(['c', 'a'], flights, null)?.id).toBe('c');
    expect(previousFlight(['c'], flights, 'c')).toBeNull();
  });
});

describe('rankPaths', () => {
  const paths = [
    'src/app.ts',
    'docs/apple/notes.md',
    'packages/daemon/src/app.test.ts',
    'README.md',
  ];

  it('ranks a file name match first, then shorter paths, and drops non-matches', () => {
    expect(rankPaths(paths, 'app')).toEqual([
      'src/app.ts',
      'packages/daemon/src/app.test.ts',
      'docs/apple/notes.md',
    ]);
    expect(rankPaths(paths, 'zzz')).toEqual([]);
    expect(rankPaths(paths, '  ')).toEqual([]);
  });

  it('matches folders, takes backslashes as slashes, and caps the list', () => {
    expect(rankPaths(paths, 'daemon\\src\\app')).toEqual(['packages/daemon/src/app.test.ts']);
    expect(rankPaths(paths, 'a', 2)).toHaveLength(2);
  });
});
