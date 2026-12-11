import { type FlightInfo, MAX_MISSIONS_COLLAPSED, type MissionInfo } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import {
  appendLog,
  collapsedMissionLine,
  conflictNote,
  crewRows,
  filterLog,
  groupByConstellation,
  logKinds,
  logLabel,
  MISSION_LOG_KEEP,
  mergeLog,
  missionCollapsed,
  missionFlightsToClose,
  missionOnBoard,
  missionRowName,
  missionWhen,
  overlapCount,
  overlapNote,
  overlapsBesideConflicts,
  pastMissions,
  toggleMissionCollapsed,
} from './constellation';

const flight = (id: string, over: Partial<FlightInfo> = {}): FlightInfo => ({
  id,
  cwd: `C:\\Users\\Jane Doe\\.flights\\shop\\${id}`,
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

const checkout = { id: '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b', name: 'Checkout' };
const search = { id: '0b6c1d2e-3f4a-4b5c-8d6e-7f8091a2b3c4', name: 'Search' };
const wt = (branch: string, base?: string) => ({
  repo: 'C:\\Users\\Jane Doe\\shop',
  path: `C:\\Users\\Jane Doe\\.flights\\shop\\${branch}`,
  branch,
  ...(base ? { base } : {}),
});

describe('groupByConstellation', () => {
  it('puts each constellation first, in order, then the flights in none', () => {
    const groups = groupByConstellation([
      flight('loose'),
      flight('api', { constellation: checkout, worktree: wt('c/api', 'develop') }),
      flight('find', { constellation: search }),
      flight('web', { constellation: checkout, worktree: wt('c/web', 'develop') }),
    ]);
    expect(
      groups.map((g) => [g.constellation?.name ?? null, g.base, g.flights.map((f) => f.id)]),
    ).toEqual([
      ['Checkout', 'develop', ['api', 'web']],
      ['Search', null, ['find']],
      [null, null, ['loose']],
    ]);
  });

  it('takes the base from any member that has one, and leaves out an empty loose group', () => {
    const groups = groupByConstellation([
      flight('a', { constellation: checkout }),
      flight('b', { constellation: checkout, worktree: wt('c/b', 'main') }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.base).toBe('main');
    expect(groupByConstellation([])).toEqual([]);
  });
});

describe('overlapNote and overlapCount', () => {
  const names: Record<string, string> = { api: 'api', web: 'web', docs: 'docs' };
  const nameOf = (id: string) => names[id] ?? id;

  it('names the first file and who else edited it, with the rest counted and in the title', () => {
    const note = overlapNote(
      [
        { file: 'src/refund.ts', with: ['web'] },
        { file: 'README.md', with: ['web', 'docs'] },
      ],
      nameOf,
    );
    expect(note?.text).toBe('Also edited by web: src/refund.ts +1 more');
    expect(note?.title).toBe(
      'Files another flight also edited:\nsrc/refund.ts (also web)\nREADME.md (also web, docs)',
    );
    expect(overlapNote([], nameOf)).toBeNull();
    expect(overlapNote(undefined, nameOf)).toBeNull();
  });

  it('says which branch a member would conflict with, base by name', () => {
    const api = flight('api', {
      worktree: wt('c/api', 'develop'),
      conflicts: [
        { with: 'web', files: ['src/refund.ts'] },
        { with: null, files: ['a.ts', 'b.ts'] },
      ],
    });
    expect(conflictNote(api, nameOf)).toEqual({
      text: 'Would conflict with web: src/refund.ts +1 more',
      title:
        'Committed work that would conflict if merged today:\nweb: src/refund.ts\ndevelop: a.ts, b.ts',
    });
    const onlyBase = flight('api', { conflicts: [{ with: null, files: ['a.ts', 'b.ts'] }] });
    expect(conflictNote(onlyBase, nameOf)?.text).toBe('Would conflict with the base: 2 files');
    expect(conflictNote(flight('api'), nameOf)).toBeNull();
    expect(conflictNote({ ...api, merged: true }, nameOf)).toBeNull();
  });

  it('counts each shared file once across the constellation', () => {
    const members = [flight('api'), flight('web')];
    const overlaps = new Map([
      ['api', [{ file: 'src/Refund.ts', with: ['web'] }]],
      ['web', [{ file: 'src\\refund.ts', with: ['api'] }]],
    ]);
    expect(overlapCount(members, overlaps)).toBe(1);
  });
});

describe('a member on the board', () => {
  it('does not warn about a shared file twice when it also conflicts there', () => {
    const api = flight('api', { conflicts: [{ with: 'web', files: ['src/Login.ts'] }] });
    const overlaps = [
      { file: 'src\\login.ts', with: ['web'] },
      { file: 'README.md', with: ['web'] },
    ];
    expect(overlapsBesideConflicts(overlaps, api)).toEqual([{ file: 'README.md', with: ['web'] }]);
    expect(overlapsBesideConflicts(undefined, api)).toEqual([]);
  });
});

describe('the mission view', () => {
  it('lists every plan member with its newest flight, in words', () => {
    const mission = {
      plan: {
        summary: '',
        members: [
          { name: 'api', task: 'Endpoint.', owns: [] },
          { name: 'web', task: 'Form.', owns: [] },
          { name: 'docs', task: 'Docs.', owns: [] },
        ],
      },
      started: [
        { name: 'api', flightId: 'a1' },
        { name: 'api', flightId: 'a2' },
        { name: 'web', flightId: 'w1' },
      ],
      owners: [{ path: 'src/**', member: 'API' }],
    } as unknown as Parameters<typeof crewRows>[0];
    const rows = crewRows(mission, [
      flight('a1', { exit: { exitCode: 0 }, stopped: true, status: 'exited' }),
      flight('a2', { status: 'needs-you' }),
      flight('w1', { exit: { exitCode: 1 }, status: 'error' }),
    ]);
    expect(rows.map((r) => [r.name, r.flight?.id ?? null, r.state, r.owns])).toEqual([
      ['api', 'a2', 'needs you', ['src/**']],
      ['web', 'w1', 'ended', []],
      ['docs', null, 'not started', []],
    ]);
  });

  it('says a member whose flight was closed is closed, not that it never started', () => {
    const mission = {
      plan: { summary: '', members: ['api', 'web'].map((name) => ({ name, task: '', owns: [] })) },
      started: [{ name: 'api', flightId: 'a' }],
      owners: [],
    } as unknown as Parameters<typeof crewRows>[0];
    expect(crewRows(mission, []).map((r) => r.state)).toEqual(['closed', 'not started']);
  });

  it('shows a member as setting up until its first edit, never as a stall', () => {
    const mission = {
      plan: {
        summary: '',
        members: ['api', 'web', 'docs', 'qa'].map((name) => ({ name, task: '', owns: [] })),
      },
      started: [
        { name: 'api', flightId: 'a' },
        { name: 'web', flightId: 'w' },
        { name: 'docs', flightId: 'd' },
        { name: 'qa', flightId: 'q' },
      ],
      owners: [],
    } as unknown as Parameters<typeof crewRows>[0];
    const rows = crewRows(mission, [
      flight('a', { status: 'working' }),
      flight('w', { status: 'working', touched: ['src/form.tsx'] }),
      flight('d', { status: 'working', merged: true }),
      flight('q', { status: 'done' }),
    ]);
    expect(rows.map((r) => r.state)).toEqual(['setting up', 'working', 'working', 'done']);
  });

  it('names each kind of log line', () => {
    expect(logLabel('refused')).toBe('Refused');
    expect(logLabel('git')).toBe('Branch');
  });

  it('filters the log by kind, newest first, keeping each line’s place', () => {
    const log = [
      { at: 1, kind: 'mission' as const, text: 'Started.' },
      { at: 2, kind: 'permission' as const, text: 'Asks.' },
      { at: 3, kind: 'git' as const, text: 'abc Merge api' },
      { at: 4, kind: 'permission' as const, text: 'You allowed.' },
    ];
    expect(logKinds(log)).toEqual([
      { kind: 'mission', count: 1 },
      { kind: 'permission', count: 2 },
      { kind: 'git', count: 1 },
    ]);
    expect(filterLog(log, null).map((l) => l.index)).toEqual([3, 2, 1, 0]);
    expect(filterLog(log, 'permission').map((l) => [l.index, l.entry.text])).toEqual([
      [3, 'You allowed.'],
      [1, 'Asks.'],
    ]);
    expect(filterLog(log, 'refused')).toEqual([]);
    expect(logKinds([])).toEqual([]);
  });
});

describe('Mission history', () => {
  const mission = (id: string, phase: MissionInfo['phase'], createdAt: number, landedAt = 0) =>
    ({ id, name: id, phase, createdAt, landedAt: landedAt || null }) as unknown as MissionInfo;

  it('lists missions that are over or have no flight left, newest first', () => {
    const missions = [
      mission('running', 'working', 50),
      mission('landed-open', 'landed', 10, 40),
      mission('closed', 'stopped', 30),
      mission('abandoned', 'abandoned', 20),
      mission('landed-old', 'landed', 1, 5),
      mission('stopped-open', 'stopped', 45),
    ];
    const flights = [
      flight('a', { constellation: { id: 'running', name: 'x' } }),
      flight('b', { constellation: { id: 'landed-open', name: 'x' }, exit: { exitCode: 0 } }),
      flight('c', { constellation: { id: 'stopped-open', name: 'x' }, exit: { exitCode: 0 } }),
      flight('d'),
    ];
    // A stopped mission whose flights are still listed is reached through its group, and can
    // still be resumed there, so it is not history yet.
    expect(pastMissions(missions, flights).map((m) => m.id)).toEqual([
      'landed-open',
      'closed',
      'abandoned',
      'landed-old',
    ]);
    expect(pastMissions([], flights)).toEqual([]);
    expect(missionOnBoard('closed', flights)).toBe(false);
    expect(missionOnBoard('landed-open', flights)).toBe(true);
    expect(missionWhen({ createdAt: 10, landedAt: 40 })).toBe(40);
    expect(missionWhen({ createdAt: 10, landedAt: null })).toBe(10);
  });
});

describe('appendLog', () => {
  const line = (at: number) => ({ at, kind: 'director' as const, text: `line ${at}` });

  it('adds the new line at the end', () => {
    expect(appendLog([line(1)], line(2))).toEqual([line(1), line(2)]);
    expect(appendLog([], line(1))).toEqual([line(1)]);
  });

  it('drops the oldest lines once the log is full', () => {
    expect(appendLog([line(1), line(2), line(3)], line(4), 3)).toEqual([line(2), line(3), line(4)]);
  });

  it('keeps as many lines as the daemon reads back', () => {
    const full = Array.from({ length: MISSION_LOG_KEEP }, (_, i) => line(i));
    const next = appendLog(full, line(MISSION_LOG_KEEP));
    expect(next).toHaveLength(MISSION_LOG_KEEP);
    expect(next[0]).toEqual(line(1));
    expect(next.at(-1)).toEqual(line(MISSION_LOG_KEEP));
  });
});

describe('mergeLog', () => {
  const line = (at: number, text: string) => ({ at, kind: 'director' as const, text });

  it('adds the lines that arrived while the log was being read, once each', () => {
    const read = [line(1, 'a'), line(2, 'b')];
    expect(mergeLog(read, [line(2, 'b'), line(3, 'c')])).toEqual([...read, line(3, 'c')]);
    expect(mergeLog(read)).toEqual(read);
    // Lines from before the read are in the file already, or were cut from it on purpose.
    expect(mergeLog(read, [line(0, 'old')])).toEqual(read);
    expect(mergeLog([], [line(5, 'first')])).toEqual([line(5, 'first')]);
  });
});

describe('a collapsed mission', () => {
  const working = { id: checkout.id, phase: 'working' as const };
  const landed = { id: search.id, phase: 'landed' as const };

  it('is open while it runs and collapses by itself once landed or abandoned', () => {
    expect(missionCollapsed(undefined, working)).toBe(false);
    expect(missionCollapsed({}, { ...working, phase: 'stopped' })).toBe(false);
    expect(missionCollapsed({}, landed)).toBe(true);
    expect(missionCollapsed({}, { ...landed, phase: 'abandoned' })).toBe(true);
  });

  it('follows what the user chose for it', () => {
    expect(missionCollapsed({ [working.id]: true }, working)).toBe(true);
    expect(missionCollapsed({ [landed.id]: false }, landed)).toBe(false);
  });

  it('remembers a toggle only while it differs from what the mission does by itself', () => {
    const collapsed = toggleMissionCollapsed(undefined, working, null);
    expect(collapsed).toEqual({ [working.id]: true });
    // Opened again: nothing to remember, so it still collapses when it lands.
    expect(toggleMissionCollapsed(collapsed, working, null)).toEqual({});
    const opened = toggleMissionCollapsed({}, landed, null);
    expect(opened).toEqual({ [landed.id]: false });
    expect(toggleMissionCollapsed(opened, landed, null)).toEqual({});
  });

  it('forgets missions the daemon no longer has, once it has sent them', () => {
    const saved = { gone: true, [landed.id]: false };
    expect(toggleMissionCollapsed(saved, working, null)).toEqual({ ...saved, [working.id]: true });
    expect(toggleMissionCollapsed(saved, working, [working.id, landed.id])).toEqual({
      [landed.id]: false,
      [working.id]: true,
    });
  });

  it('keeps no more choices than the schema allows, the newest ones', () => {
    const saved = Object.fromEntries(
      Array.from({ length: MAX_MISSIONS_COLLAPSED }, (_, i) => [`m${i}`, true]),
    );
    const out = toggleMissionCollapsed(saved, working, null);
    expect(Object.keys(out)).toHaveLength(MAX_MISSIONS_COLLAPSED);
    expect(out).not.toHaveProperty('m0');
    expect(out[working.id]).toBe(true);
  });

  it('says its phase and how many of its running flights need you', () => {
    const mission = {
      phase: 'working' as const,
      base: 'main',
      started: [{ name: 'a', flightId: 'a' }],
    };
    const exit = { exitCode: 0 };
    expect(collapsedMissionLine(mission, [flight('a'), flight('b')])).toEqual({
      phase: 'The crew is working',
      needsYou: 0,
      needs: null,
    });
    expect(
      collapsedMissionLine(mission, [
        flight('a', { status: 'needs-you' }),
        flight('b', { status: 'needs-you', exit }),
      ]).needs,
    ).toBe('1 needs you');
    expect(
      collapsedMissionLine({ ...mission, phase: 'landed' }, [
        flight('a', { status: 'needs-you' }),
        flight('b', { status: 'needs-you' }),
      ]),
    ).toEqual({ phase: 'Landed on main', needsYou: 2, needs: '2 need you' });
  });

  it('names its heading for a screen reader, with its phase and whether it is open', () => {
    const mission = {
      name: 'Checkout',
      phase: 'working' as const,
      base: 'main',
      started: [{ name: 'a', flightId: 'a' }],
    };
    expect(missionRowName(mission, [flight('a'), flight('b')], false)).toBe(
      'Mission Checkout, The crew is working, 2 flights, expanded',
    );
    expect(missionRowName(mission, [flight('a', { status: 'needs-you' })], true)).toBe(
      'Mission Checkout, The crew is working, 1 needs you, 1 flight, collapsed',
    );
  });

  it('closes only its own exited flights', () => {
    const exit = { exitCode: 0 };
    const flights = [
      flight('director', { constellation: checkout }),
      flight('api', { constellation: checkout, exit }),
      flight('other', { constellation: search, exit }),
      flight('loose', { exit }),
    ];
    expect(missionFlightsToClose(checkout.id, flights).map((f) => f.id)).toEqual(['api']);
  });
});
