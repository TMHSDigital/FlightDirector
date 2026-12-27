import type { FlightInfo } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import type { GridNode } from './layout';
import {
  assignSlots,
  flightTitle,
  hiddenFlights,
  initialPreset,
  pathTail,
  presetOfGrid,
  presetPlacements,
  presetShape,
  railOrder,
  SECTION_MIN,
  SIDE_PANEL_MIN,
  SIDEBAR_MIN,
  scrollEdges,
  sectionHeight,
  sidebarMax,
  sidebarWidth,
  sidePanelMax,
  sidePanelWidth,
  unplaced,
} from './layout';

describe('sidePanelWidth', () => {
  it('keeps a width that fits the window', () => {
    expect(sidePanelWidth(360, 1600)).toBe(360);
  });

  it('brings a width saved in a wider window down to 60% of this one', () => {
    expect(sidePanelWidth(1500, 2000)).toBe(1200);
    expect(sidePanelMax(2000)).toBe(1200);
  });

  it("leaves the board's centre 500 px beside the sidebar (#672)", () => {
    // 1024 - 232 - 500
    expect(sidePanelMax(1024)).toBe(292);
    expect(sidePanelWidth(360, 1024)).toBe(292);
    expect(sidePanelWidth(360, 1384)).toBe(360);
    expect(sidePanelMax(1384)).toBe(652);
  });

  it('never goes under the minimum, even in a very narrow window', () => {
    expect(sidePanelWidth(100, 1600)).toBe(SIDE_PANEL_MIN);
    expect(sidePanelWidth(900, 300)).toBe(SIDE_PANEL_MIN);
    expect(sidePanelMax(300)).toBe(SIDE_PANEL_MIN);
  });

  it('answers a whole number of pixels', () => {
    expect(sidePanelWidth(360.4, 1601)).toBe(360);
    expect(sidePanelWidth(1500, 2001)).toBe(1201);
  });
});

describe('scrollEdges', () => {
  it('has no more either way when everything fits', () => {
    expect(scrollEdges(0, 400, 400)).toEqual({ above: false, below: false });
  });

  it('has more below at the top, both in the middle, and more above at the end', () => {
    expect(scrollEdges(0, 400, 1000)).toEqual({ above: false, below: true });
    expect(scrollEdges(300, 400, 1000)).toEqual({ above: true, below: true });
    expect(scrollEdges(600, 400, 1000)).toEqual({ above: true, below: false });
  });

  it('ignores a fraction of a pixel at either end', () => {
    expect(scrollEdges(0.5, 400, 1000.5)).toEqual({ above: false, below: true });
    expect(scrollEdges(599.5, 400, 1000)).toEqual({ above: true, below: false });
  });
});

const flight = (id: string, exited = false): FlightInfo => ({
  id,
  cwd: `C:\\Users\\Jane Doe\\${id}`,
  args: [],
  pid: 1,
  exit: exited ? { exitCode: 0 } : null,
  status: exited ? 'exited' : 'idle',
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

describe('sectionHeight', () => {
  it('keeps a height that fits, as a whole number of pixels', () => {
    expect(sectionHeight(200.4, 1000)).toBe(200);
  });

  it('stays between the minimum and 80% of the window', () => {
    expect(sectionHeight(10, 1000)).toBe(SECTION_MIN);
    expect(sectionHeight(5000, 1000)).toBe(800);
    expect(sectionHeight(5000, 40)).toBe(SECTION_MIN);
  });
});

describe('sidebarWidth', () => {
  it('keeps a width that fits the window, as a whole number of pixels', () => {
    expect(sidebarWidth(300, 1600)).toBe(300);
    expect(sidebarWidth(300.6, 1600)).toBe(301);
  });

  it('brings a width saved in a wider window down to 40% of this one', () => {
    expect(sidebarWidth(600, 1000)).toBe(400);
    expect(sidebarMax(1000)).toBe(400);
  });

  it('never goes under the minimum, even in a very narrow window', () => {
    expect(sidebarWidth(50, 1600)).toBe(SIDEBAR_MIN);
    expect(sidebarWidth(600, 300)).toBe(SIDEBAR_MIN);
    expect(sidebarMax(300)).toBe(SIDEBAR_MIN);
  });
});

describe('railOrder', () => {
  it('puts the flights that need you first and keeps the order of the rest', () => {
    const flights = [
      flight('a'),
      { ...flight('b'), status: 'needs-you' as const },
      flight('c', true),
      { ...flight('d'), status: 'needs-you' as const },
      { ...flight('e'), status: 'working' as const },
    ];
    expect(railOrder(flights).map((f) => f.id)).toEqual(['b', 'd', 'a', 'c', 'e']);
  });

  it('has one entry per flight', () => {
    expect(railOrder([])).toEqual([]);
    expect(railOrder([flight('a'), flight('b')]).map((f) => f.id)).toEqual(['a', 'b']);
  });
});

describe('presetShape', () => {
  it('maps each preset to columns and rows', () => {
    expect(presetShape(1)).toEqual({ cols: 1, rows: 1 });
    expect(presetShape(2)).toEqual({ cols: 2, rows: 1 });
    expect(presetShape(4)).toEqual({ cols: 2, rows: 2 });
    expect(presetShape(8)).toEqual({ cols: 4, rows: 2 });
  });
});

describe('initialPreset', () => {
  it('picks the smallest preset that shows every live flight, up to 8', () => {
    expect(initialPreset(0)).toBe(1);
    expect(initialPreset(1)).toBe(1);
    expect(initialPreset(2)).toBe(2);
    expect(initialPreset(3)).toBe(4);
    expect(initialPreset(5)).toBe(8);
    expect(initialPreset(12)).toBe(8);
  });
});

describe('flightTitle', () => {
  it('uses the last folder name of a Windows or POSIX path', () => {
    expect(flightTitle('C:\\Users\\Jane Doe\\My Repo')).toBe('My Repo');
    expect(flightTitle('D:\\work\\api\\')).toBe('api');
    expect(flightTitle('/home/jane/repo')).toBe('repo');
    expect(flightTitle('C:\\')).toBe('C:\\');
  });
});

describe('presetPlacements', () => {
  it('builds the first row left to right, then each column downward', () => {
    expect(presetPlacements(1)).toEqual([{ slot: 0 }]);
    expect(presetPlacements(4)).toEqual([
      { slot: 0 },
      { slot: 1, reference: 0, direction: 'right' },
      { slot: 2, reference: 0, direction: 'below' },
      { slot: 3, reference: 1, direction: 'below' },
    ]);
    const eight = presetPlacements(8);
    expect(eight).toHaveLength(8);
    expect(eight[3]).toEqual({ slot: 3, reference: 2, direction: 'right' });
    expect(eight[7]).toEqual({ slot: 7, reference: 3, direction: 'below' });
  });
});

describe('assignSlots', () => {
  const flights = [flight('a'), flight('b'), flight('c'), flight('d', true), flight('e')];

  it('keeps visible flights in order, then fills with hidden live flights oldest first', () => {
    expect(assignSlots(4, ['c', 'a'], flights)).toEqual(['c', 'a', 'b', 'e']);
  });

  it('leaves slots empty when there are not enough live flights', () => {
    expect(assignSlots(8, [], flights)).toEqual(['a', 'b', 'c', 'e', null, null, null, null]);
  });

  it('never fills with one asleep, which showing it would wake (#641)', () => {
    const asleep = { ...flight('a'), status: 'asleep' as const };
    expect(assignSlots(2, [], [asleep, flight('b')])).toEqual(['b', null]);
    expect(assignSlots(2, ['a'], [asleep, flight('b')])).toEqual(['a', 'b']);
  });

  it('keeps a visible exited flight but never fills with one', () => {
    expect(assignSlots(2, ['d'], flights)).toEqual(['d', 'a']);
  });

  it('drops visible flights the daemon no longer has and extra visible flights', () => {
    expect(assignSlots(2, ['gone', 'e', 'b', 'c'], flights)).toEqual(['e', 'b']);
  });
});

describe('hiddenFlights', () => {
  it('is the flights in no tile and in no pop-out window', () => {
    const flights = [flight('a'), flight('b'), flight('c'), flight('d')];
    const inTiles = new Set(['a', 'empty:1', 'diff:c']);
    expect(hiddenFlights(flights, inTiles, ['d']).map((f) => f.id)).toEqual(['b', 'c']);
    expect(hiddenFlights(flights, new Set(['a', 'b', 'c', 'd']), [])).toEqual([]);
  });
});

describe('unplaced', () => {
  const flights = [flight('other'), flight('director'), flight('member')];

  it('is only the flights the board has not seen, so hidden ones do not take tiles kept for a crew', () => {
    const placed = new Set(['other', 'director']);
    expect(unplaced(flights, placed).map((f) => f.id)).toEqual(['member']);
  });

  it('is a flight again once its pop-out closed and it came back to the board', () => {
    // While popped out, a flight is not among the board's flights, so it is not in placed.
    const placed = new Set(['director', 'member']);
    expect(unplaced(flights, placed).map((f) => f.id)).toEqual(['other']);
  });

  it('is nothing when no flight is new', () => {
    expect(unplaced(flights, new Set(flights.map((f) => f.id)))).toEqual([]);
  });
});

describe('presetOfGrid', () => {
  const leaf = { type: 'leaf' } as const;
  const branch = (...data: GridNode[]): GridNode => ({ type: 'branch', data });
  const column = (rows: number): GridNode =>
    rows === 1 ? leaf : branch(...Array(rows).fill(leaf));
  const grid = (cols: number, rows: number) =>
    branch(...Array.from({ length: cols }, () => column(rows)));

  it('knows each preset as presetPlacements builds it', () => {
    expect(presetOfGrid(branch(leaf), 'HORIZONTAL')).toBe(1);
    expect(presetOfGrid(grid(2, 1), 'HORIZONTAL')).toBe(2);
    expect(presetOfGrid(grid(2, 2), 'HORIZONTAL')).toBe(4);
    expect(presetOfGrid(grid(4, 2), 'HORIZONTAL')).toBe(8);
  });

  it('is null for a shape no preset makes', () => {
    expect(presetOfGrid(grid(3, 1), 'HORIZONTAL')).toBeNull();
    expect(presetOfGrid(branch(leaf, branch(leaf, leaf)), 'HORIZONTAL')).toBeNull();
    expect(presetOfGrid(grid(2, 1), 'VERTICAL')).toBeNull();
    expect(
      presetOfGrid(branch(branch(leaf, branch(leaf, leaf)), column(2)), 'HORIZONTAL'),
    ).toBeNull();
  });
});

describe('presetOfGrid with side tiles (#256)', () => {
  const tile = (...views: string[]): GridNode => ({ type: 'leaf', data: { views } });
  const branch = (...data: GridNode[]): GridNode => ({ type: 'branch', data });
  const side = (views: string[]) => views.every((v) => v.startsWith('mission:'));

  it('leaves out a mission column at the right', () => {
    expect(presetOfGrid(branch(tile('a'), tile('mission:m')), 'HORIZONTAL', side)).toBe(1);
    const columns = [branch(tile('a'), tile('c')), branch(tile('b'), tile('d'))];
    expect(presetOfGrid(branch(...columns, tile('mission:m')), 'HORIZONTAL', side)).toBe(4);
  });

  it('keeps track of which way a split goes once a side tile is gone', () => {
    // One column of two tiles beside a mission column: two rows, not two columns.
    const stacked = branch(branch(tile('a'), tile('b')), tile('mission:m'));
    expect(presetOfGrid(stacked, 'HORIZONTAL', side)).toBeNull();
  });

  it('is null when only side tiles are left', () => {
    expect(presetOfGrid(branch(tile('mission:m')), 'HORIZONTAL', side)).toBeNull();
  });
});

describe('pathTail (#250)', () => {
  it('keeps the last two folders of a long path, with its own separator', () => {
    expect(pathTail('C:\\Users\\Jane Doe\\AppData\\Local\\Temp\\repos\\docs site')).toBe(
      '...\\repos\\docs site',
    );
    expect(pathTail('/home/jane/code/shop/api')).toBe('.../shop/api');
  });

  it('leaves a short path whole', () => {
    expect(pathTail('D:\\shop\\api')).toBe('D:\\shop\\api');
    expect(pathTail('C:\\')).toBe('C:\\');
  });
});
