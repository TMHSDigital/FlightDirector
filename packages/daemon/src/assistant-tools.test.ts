import type { FlightInfo, GitSummary, MissionInfo, PermissionCard } from '@fd/shared';
import { SIGN_IN_UNKNOWN } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import {
  ASSISTANT_INPUTS,
  ASSISTANT_TOOLS,
  type AssistantToolServices,
  callAssistantTool,
  DETAIL_LINES,
} from './assistant-tools.js';
import { UnknownFlightError } from './flights.js';
import { IssuesUnreadable } from './issues.js';

const flight = (id: string, more: Partial<FlightInfo> = {}): FlightInfo => ({
  id,
  cwd: 'C:\\work\\shop',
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
  ...more,
});

const ME = flight('me', { role: 'assistant', name: 'Assistant' });
const MISSION_ID = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
const card = (id: string, flightId: string): PermissionCard => ({
  id,
  flightId,
  member: flightId,
  tool: 'Bash',
  summary: 'pnpm test',
  askedAt: 0,
});
const mission = (permissions: PermissionCard[] = []): MissionInfo =>
  ({
    id: MISSION_ID,
    name: 'Refunds',
    goal: 'Add refunds',
    repo: 'C:\\work\\shop',
    phase: 'working',
    permissions,
  }) as MissionInfo;

function services(over: Partial<AssistantToolServices> = {}): AssistantToolServices {
  return {
    flights: () => [ME, flight('a', { name: 'api', summary: 'Done with the API.' })],
    tail: (id, lines) => {
      if (id !== 'a') throw new UnknownFlightError(`unknown flight: ${id}`);
      return ['one', 'two', 'three'].slice(-lines);
    },
    missions: () => [],
    flightCards: () => [],
    settings: async () => ({ toastOnDone: true }),
    launches: async () => ({ launches: [] }),
    knownFolders: async () => ['C:\\work\\shop'],
    gitRoot: async (cwd) => (cwd.startsWith('C:\\work') ? 'C:\\work\\shop' : null),
    gitGlance: async () => ({ git: null }),
    issues: async () => [{ number: 3, title: 'Refunds fail', labels: ['bug'] }],
    issueDetail: async (_root, n) =>
      n === 3
        ? {
            number: 3,
            title: 'Refunds fail',
            state: 'OPEN',
            labels: ['bug'],
            assignees: [],
            body: 'x'.repeat(5000),
          }
        : null,
    changes: (cursor) => ({
      cursor: 11,
      truncated: cursor === undefined ? false : cursor < 10,
      finished: ['a'],
      needsYou: [],
      failed: [],
      exited: ['gone'],
      started: [],
      idle: ['a'],
      missions: [],
      cardsWaiting: 0,
      asksWaiting: 0,
      more: {},
    }),
    signIn: () => ({ ...SIGN_IN_UNKNOWN, known: true, loggedIn: true }),
    update: async () => ({ state: 'idle' }),
    ...over,
  };
}

const run = async (tool: string, args: Record<string, unknown> = {}, s = services()) => {
  const out = await callAssistantTool(s, ME, tool, args);
  return { ...out, json: out.isError ? null : JSON.parse(out.text) };
};

describe('the Assistant tools', () => {
  it('describes every tool with the arguments it checks', () => {
    expect(Object.keys(ASSISTANT_INPUTS).sort()).toEqual(ASSISTANT_TOOLS.map((t) => t.name).sort());
    for (const tool of ASSISTANT_TOOLS) {
      const told = Object.keys(tool.inputSchema.properties).sort();
      const checked = Object.keys(ASSISTANT_INPUTS[tool.name].shape).sort();
      expect([tool.name, checked]).toEqual([tool.name, told]);
    }
  });

  it('app_status lists the flights but not the Assistant itself or the sign-in flight', async () => {
    const s = services({
      flights: () => [
        ME,
        flight('a', { name: 'api', constellation: { id: MISSION_ID, name: 'c' } }),
        flight('s', { signIn: true }),
      ],
      missions: () => [mission([card('1', 'a')])],
      flightCards: () => [card('2', 'me'), card('3', 'b')],
    });
    const { json } = await run('app_status', {}, s);
    expect(json.flights.map((f: { id: string }) => f.id)).toEqual(['a']);
    expect(json.flights[0]).toMatchObject({ name: 'api', status: 'working', mission: 'Refunds' });
    expect(json.missions).toEqual([
      { id: MISSION_ID, name: 'Refunds', repo: 'C:\\work\\shop', phase: 'working' },
    ]);
    // Its own card is not one it reports.
    expect(json.cardsWaiting).toBe(2);
    expect(json.claudeCodeSignedIn).toBe(true);
  });

  it("app_status gives each flight's pull request, none yet, or nothing when not known (#643)", async () => {
    const s = services({
      flights: () => [
        ME,
        flight('a', { pr: { number: 12, state: 'open', checks: 'failing', failedAt: 5 } }),
        flight('b', { pr: null }),
        flight('c'),
      ],
    });
    const { json } = await run('app_status', {}, s);
    expect(json.flights[0].pullRequest).toEqual({ number: 12, state: 'open', checks: 'failing' });
    expect(json.flights[1].pullRequest).toBeNull();
    expect(json.flights[2]).not.toHaveProperty('pullRequest');
  });

  it('app_status lists the missions not over, and only counts the ended ones unless asked (#537)', async () => {
    const ended = { ...mission(), id: 'old', phase: 'landed' } as MissionInfo;
    const s = services({ missions: () => [mission(), ended] });
    const { json } = await run('app_status', {}, s);
    expect(json.missions.map((m: { id: string }) => m.id)).toEqual([MISSION_ID]);
    expect(json.endedMissions).toBe(1);
    const all = await run('app_status', { missions: 'all' }, s);
    expect(all.json.missions.map((m: { id: string }) => m.id)).toEqual([MISSION_ID, 'old']);
  });

  it('app_status says why a flight is idle when it is not simply waiting (#531)', async () => {
    const s = services({
      flights: () => [
        ME,
        flight('a', { status: 'done', turnError: 'Usage limit', continueAt: Date.UTC(2026, 0, 1) }),
        flight('b', { status: 'idle', promptPending: true, queued: true }),
        flight('c', { status: 'needs-you', notice: 'Allow Bash: pnpm test?' }),
        flight('d', { status: 'idle' }),
      ],
    });
    const [a, b, c, d] = (await run('app_status', {}, s)).json.flights;
    expect(a).toMatchObject({ turnError: 'Usage limit', continuesAt: '2026-01-01T00:00:00.000Z' });
    expect(b).toMatchObject({ promptQueued: true, firstPromptPending: true });
    expect(c).toMatchObject({ waitsOn: 'Allow Bash: pnpm test?' });
    expect(Object.keys(d)).not.toContain('waitsOn');
  });

  it('app_status and changes_since mark a flight the user keeps hands off (#538)', async () => {
    const s = services({
      flights: () => [
        ME,
        flight('a', { handsOff: true }),
        flight('b', { cwd: 'C:\\work\\billing\\web' }),
        flight('c', { cwd: 'C:\\work\\shop' }),
      ],
      settings: async () => ({ assistant: { handsOff: ['C:\\work\\billing'] } }),
    });
    const [a, b, c] = (await run('app_status', {}, s)).json.flights;
    expect([a.handsOff, b.handsOff, c.handsOff]).toEqual([true, true, undefined]);
  });

  it('board_digest reads the same journal as changes_since, grouped for a decision (#541)', async () => {
    const { json } = await run('board_digest', { cursor: 0 });
    expect(json.cursor).toBeTypeOf('number');
    expect(Object.keys(json.next)).toEqual([
      'failed',
      'usageLimit',
      'finishedIssue',
      'finished',
      'idle',
      'exited',
    ]);
    expect(json.waitsOnYou).toMatchObject({ flights: [], flightCards: 0 });
  });

  it('app_status says when the sign-in is not known', async () => {
    const { json } = await run('app_status', {}, services({ signIn: () => SIGN_IN_UNKNOWN }));
    expect(json.claudeCodeSignedIn).toBe('unknown');
  });

  it('flight_detail gives the output tail, and says when git is missing (#729)', async () => {
    const s = services({ gitGlance: async () => ({ git: null, note: 'Git is slow right now' }) });
    const { json } = await run('flight_detail', { flight: 'a', lines: 2 }, s);
    expect(json).toMatchObject({ id: 'a', output: ['two', 'three'], git: null, exited: false });
    expect(json.gitNote).toBe('Git is slow right now');
    // No note for a folder that simply is no repo.
    expect((await run('flight_detail', { flight: 'a' })).json).not.toHaveProperty('gitNote');
    expect((await run('flight_detail', { flight: 'a' })).json.output).toHaveLength(3);
    expect(DETAIL_LINES.default).toBe(40);
  });

  it('flight_detail gives three commits where none are ahead, and little of each (#785)', async () => {
    const commits = Array.from({ length: 20 }, (_, i) => ({
      sha: `${i}`.padStart(40, 'a'),
      short: `a${i}`,
      author: 'Jane Doe',
      time: i,
      subject: `change ${i}`,
    }));
    const detail = async (ahead: boolean) => {
      const git = { root: 'C:\\work\\shop', base: 'origin/main', ahead, commits };
      const s = services({ gitGlance: async () => ({ git: git as unknown as GitSummary }) });
      return (await run('flight_detail', { flight: 'a' }, s)).json.git;
    };
    expect(await detail(false)).toMatchObject({
      base: 'origin/main',
      commits: [
        { short: 'a0', subject: 'change 0' },
        { short: 'a1', subject: 'change 1' },
        { short: 'a2', subject: 'change 2' },
      ],
    });
    const ahead = await detail(true);
    expect(ahead.commits).toHaveLength(20);
    expect(Object.keys(ahead.commits[0])).toEqual(['short', 'subject']);
    // The panel's own summary is left as it is.
    expect(commits[0]).toHaveProperty('sha');
  });

  it('refuses wrong arguments and unknown ids as errors the model can read', async () => {
    for (const [tool, args] of [
      ['flight_detail', {}],
      ['flight_detail', { flight: 'a', lines: 0 }],
      ['flight_detail', { flight: 'a', lines: 201 }],
      ['mission_detail', {}],
      ['list_issues', { repo: 'work\\shop' }],
    ] as const) {
      const out = await run(tool, args);
      expect([tool, out.isError]).toEqual([tool, true]);
      expect(out.text).toMatch(/was called with wrong arguments/);
    }
    expect((await run('flight_detail', { flight: 'nope' })).text).toMatch(/No flight has the id/);
    // Its own flight is not one it can look into.
    expect((await run('flight_detail', { flight: 'me' })).isError).toBe(true);
    expect((await run('mission_detail', { mission: 'nope' })).text).toMatch(/No mission/);
    expect((await run('start_launch')).text).toBe('Unknown tool: start_launch');
    expect((await run('constructor')).isError).toBe(true);
  });

  it('mission_detail, list_cards, get_settings, and list_launches read the app', async () => {
    const s = services({
      missions: () => [mission([card('1', 'a')])],
      flightCards: () => [card('2', 'me'), card('3', 'b')],
    });
    expect((await run('mission_detail', { mission: MISSION_ID }, s)).json.name).toBe('Refunds');
    const { json } = await run('list_cards', {}, s);
    expect(json.cards.map((c: { flight: string }) => c.flight).sort()).toEqual(['a', 'b']);
    expect(json.cards[0]).toMatchObject({ tool: 'Bash', wants: 'pnpm test' });
    // Each with the id answer_card takes, and a mission's with its mission.
    const byFlight = Object.fromEntries(
      json.cards.map((c: { flight: string }) => [c.flight, c]),
    ) as Record<string, { id: string; mission?: string }>;
    expect(byFlight.b).toMatchObject({ id: '3' });
    expect(byFlight.b?.mission).toBeUndefined();
    expect(byFlight.a).toMatchObject({ id: '1', mission: MISSION_ID });
    expect((await run('get_settings')).json).toEqual({ toastOnDone: true });
    expect((await run('list_launches')).json).toEqual({ launches: [] });
  });

  it("get_settings leaves out the Remote Control settings, the user's alone (#637)", async () => {
    const s = services({
      settings: async () => ({
        assistant: { model: 'opus', remoteControl: true, remoteName: 'Home', remoteFlights: true },
      }),
    });
    expect((await run('get_settings', {}, s)).json).toEqual({ assistant: { model: 'opus' } });
  });

  it('list_issues reads the repo that holds the folder, and says when there is none', async () => {
    const { json } = await run('list_issues', { repo: 'C:\\work\\shop\\src' });
    expect(json).toEqual({
      repo: 'C:\\work\\shop',
      issues: [{ number: 3, title: 'Refunds fail', labels: ['bug'] }],
    });
    const s = services({ knownFolders: async () => ['C:\\work\\shop', 'D:\\plain'] });
    const out = await run('list_issues', { repo: 'D:\\plain' }, s);
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/not in a git repo/);
    // gh that could not be asked is an error, never "no open issues" (#590).
    const down = services({
      issues: async () => {
        throw new IssuesUnreadable('gh could not list the issues');
      },
    });
    const failed = await run('list_issues', { repo: 'C:\\work\\shop' }, down);
    expect(failed.isError).toBe(true);
    expect(failed.text).toMatch(/gh could not list the issues/);
  });

  it('list_issues runs nothing in a folder the app does not already know', async () => {
    const ran: string[] = [];
    const s = services({
      gitRoot: async (cwd) => {
        ran.push(cwd);
        return cwd;
      },
    });
    for (const repo of [
      'D:\\elsewhere',
      'C:\\work',
      'C:\\work\\shop-two',
      '\\\\evil\\share\\repo',
    ]) {
      const out = await run('list_issues', { repo }, s);
      expect([repo, out.isError]).toEqual([repo, true]);
    }
    expect(ran).toEqual([]);
    // A folder inside a known one is that repo's.
    expect((await run('list_issues', { repo: 'c:\\WORK\\shop\\src' }, s)).isError).toBeUndefined();
  });
});

const API_DIR = String.raw`D:\api`;
const SHOP_DIR = String.raw`C:\work\shop`;
const OTHER_DIR = String.raw`E:\other`;

describe('reading the board at scale', () => {
  const many = Array.from({ length: 250 }, (_, i) =>
    flight(`f${i}`, { status: i % 2 ? 'done' : 'working', cwd: i < 10 ? API_DIR : SHOP_DIR }),
  );
  const big = services({ flights: () => [ME, ...many] });

  it('app_status pages the flights and says how many there are', async () => {
    const first = await run('app_status', {}, big);
    expect(first.json.total).toBe(250);
    expect(first.json.flights).toHaveLength(100);
    const page = await run('app_status', { offset: 200, limit: 200 }, big);
    expect(page.json.flights).toHaveLength(50);
    expect(page.json.flights[0].id).toBe('f200');
  });

  it('app_status filters by status and by repo', async () => {
    const done = await run('app_status', { status: ['done'], limit: 200 }, big);
    expect(done.json.total).toBe(125);
    expect(done.json.flights.every((f: { status: string }) => f.status === 'done')).toBe(true);
    const api = await run('app_status', { repo: API_DIR }, big);
    expect(api.json.total).toBe(10);
    expect((await run('app_status', { limit: 201 }, big)).isError).toBe(true);
  });

  it("app_status gives each flight's issue", async () => {
    const s = services({ flights: () => [ME, flight('a', { issue: 7 })] });
    expect((await run('app_status', {}, s)).json.flights[0].issue).toBe(7);
  });

  it('changes_since gives what changed as flights, and the cursor to read from next', async () => {
    const out = await run('changes_since', { cursor: 10 });
    expect(out.json.cursor).toBe(11);
    expect(out.json.truncated).toBe(false);
    expect(out.json.finished[0]).toMatchObject({ id: 'a', status: 'working' });
    expect(out.json.idle[0]).toMatchObject({ id: 'a' });
    // A flight closed since is named by its id alone.
    expect(out.json.exited).toEqual([{ id: 'gone' }]);
    expect((await run('changes_since', { cursor: 5 })).json.truncated).toBe(true);
    expect((await run('changes_since', {})).json.cursor).toBe(11);
  });

  it("changes_since names a running mission's crew as flights under the mission (#530)", async () => {
    const base = services();
    const s = services({
      changes: (cursor) => ({
        ...base.changes(cursor),
        finished: [],
        idle: [],
        missions: [
          { id: 'm', name: 'Refunds', from: 'working', to: 'working', crew: { finished: ['a'] } },
        ],
      }),
    });
    const out = await run('changes_since', { cursor: 10 }, s);
    expect(out.json.finished).toEqual([]);
    expect(out.json.missions[0]).toMatchObject({
      id: 'm',
      crew: { finished: [{ id: 'a', name: 'api' }] },
    });
  });

  it('issue_detail reads one issue, its body cut to 4000 characters', async () => {
    const out = await run('issue_detail', { repo: SHOP_DIR, issue: 3 });
    expect(out.json).toMatchObject({ number: 3, labels: ['bug'], state: 'OPEN' });
    expect(out.json.body).toHaveLength(4000);
    expect((await run('issue_detail', { repo: SHOP_DIR, issue: 4 })).isError).toBe(true);
    // Never in a folder the app does not work in.
    expect((await run('issue_detail', { repo: OTHER_DIR, issue: 3 })).isError).toBe(true);
  });

  it('list_issues passes on a label and a limit, and gives each issue its labels', async () => {
    const asked: unknown[] = [];
    const s = services({
      issues: async (_root, opts) => {
        asked.push(opts);
        return [{ number: 3, title: 'Refunds fail', labels: ['bug'] }];
      },
    });
    const out = await run('list_issues', { repo: SHOP_DIR, label: 'bug', limit: 100 }, s);
    expect(out.json.issues[0].labels).toEqual(['bug']);
    expect(asked).toEqual([{ label: 'bug', limit: 100 }]);
    expect((await run('list_issues', { repo: SHOP_DIR, label: '-x' }, s)).isError).toBe(true);
    expect((await run('list_issues', { repo: SHOP_DIR, limit: 101 }, s)).isError).toBe(true);
  });
});
