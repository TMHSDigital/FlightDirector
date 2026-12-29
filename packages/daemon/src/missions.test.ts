import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type FlightInfo, type FlightRecord, MAX_MISSION_CARDS, MissionInfo } from '@fd/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type CreateOptions, FlightError, type FlightRegistry } from './flights.js';
import { GitService } from './git.js';
import { LandingService } from './landing.js';
import { SettingsStore } from './layouts.js';
import { tellCutOffCrews } from './member-reports.js';
import { DIRECTOR_NAME, MissionConflict, missionList, startMission } from './mission-start.js';
import {
  MAX_LOG_BYTES,
  MAX_LOG_READ,
  type MissionRecord,
  MissionService,
  missionAgain,
  missionEnded,
  missionFlightsKey,
  missionInfo,
  missionPhase,
  missionRules,
  missionsToForget,
  parseLogTail,
  repoMissionDefaults,
  salvageRecord,
  whyKeepMission,
} from './missions.js';
import { isInside } from './path-list.js';
import { RepoDefaultsStore } from './repo-defaults.js';
import { handleForget, setMissionPaused } from './routes/missions.js';
import type { Call } from './routes/types.js';
import { trace } from './trace.js';
import { WorktreeRepoStore, WorktreeService } from './worktrees.js';

const ID = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';

const flight = (id: string, over: Partial<FlightInfo> = {}): FlightInfo => ({
  id,
  cwd: `D:\\My Work\\shop-${id}`,
  args: [],
  pid: 1,
  exit: null,
  status: 'idle',
  statusSince: 0,
  sessionId: null,
  hasConversation: false,
  muted: false,
  notice: null,
  name: id,
  color: '#4e94ce',
  worktree: null,
  stopped: false,
  crashSeen: false,
  hooksMissing: false,
  promptPending: false,
  constellation: { id: ID, name: 'Refunds' },
  ...over,
});

const record = (over: Partial<MissionRecord> = {}): MissionRecord => ({
  id: ID,
  name: 'Refunds',
  goal: 'Add refunds.',
  repo: 'D:\\My Work\\shop',
  base: 'main',
  args: [],
  cap: 6,
  plan: null,
  approved: false,
  owners: [],
  createdAt: 1,
  landedAt: null,
  ...over,
});

const plan = { summary: '', members: [{ name: 'api', task: 'Endpoint.', owns: ['src/api'] }] };

describe('missionAgain (#429)', () => {
  it('gives the crew only when the user wrote it, whatever the goal', () => {
    expect(missionAgain(record({ plan, crewWritten: true, goal: 'Add refunds.' })).crew).toEqual(
      plan,
    );
    // Its Director planned it: the next one is planned again.
    expect(missionAgain(record({ plan, goal: 'Add refunds.' })).crew).toBeUndefined();
  });

  it('carries Require a recorded check (#510), and the board shows it and the last check', () => {
    expect(missionAgain(record({ requireCheck: true })).requireCheck).toBe(true);
    expect(missionAgain(record())).not.toHaveProperty('requireCheck');
    const check = { commit: 'b'.repeat(40), summary: 'pnpm test passed.', at: 9 };
    const info = MissionInfo.parse(missionInfo(record({ requireCheck: true, check }), []));
    expect(info).toMatchObject({ requireCheck: true, check });
    expect(missionInfo(record(), [])).not.toHaveProperty('requireCheck');
  });
});

describe('missionFlightsKey (#292)', () => {
  it('changes only with what the missions are made of', () => {
    const director = flight('d', { role: 'director' });
    const api = flight('api', { status: 'working' });
    const solo = flight('solo', { constellation: undefined });
    const key = missionFlightsKey([director, api, solo]);
    // A flight in no mission, or a mission flight's other fields, leave it as it is.
    expect(missionFlightsKey([director, api, { ...solo, status: 'working' }])).toBe(key);
    expect(missionFlightsKey([director, { ...api, touched: ['a.ts'], notice: 'x' }, solo])).toBe(
      key,
    );
    // Its status, exit, name, or a new member change it.
    expect(missionFlightsKey([director, { ...api, status: 'done' }, solo])).not.toBe(key);
    expect(missionFlightsKey([director, { ...api, exit: { exitCode: 0 } }, solo])).not.toBe(key);
    expect(missionFlightsKey([director, { ...api, name: 'API 2' }, solo])).not.toBe(key);
    expect(missionFlightsKey([director, api, flight('web'), solo])).not.toBe(key);
  });
});

describe('missionPhase', () => {
  const director = flight('dir', { role: 'director', name: DIRECTOR_NAME });

  it('follows the mission from planning to landed', () => {
    expect(missionPhase(record(), [director])).toBe('planning');
    expect(missionPhase(record({ plan }), [director])).toBe('approval');
    expect(missionPhase(record({ plan, approved: true }), [director])).toBe('working');
    const api = flight('api', { status: 'working' });
    expect(missionPhase(record({ plan, approved: true }), [director, api])).toBe('working');
    const done = flight('api', { status: 'done' });
    expect(missionPhase(record({ plan, approved: true }), [director, done])).toBe('integrating');
    expect(missionPhase(record({ landedAt: 5 }), [])).toBe('landed');
  });

  it('is still working while a member resumed after its turn was cut off waits (#553)', () => {
    const cut = flight('api', { status: 'idle', interrupted: true });
    expect(missionPhase(record({ plan, approved: true }), [director, cut])).toBe('working');
    // Sent on and done: integrating, as usual.
    const sent = flight('api', { status: 'done' });
    expect(missionPhase(record({ plan, approved: true }), [director, sent])).toBe('integrating');
    // The board hears when it is sent on.
    expect(missionFlightsKey([director, cut])).not.toBe(
      missionFlightsKey([director, { ...cut, interrupted: undefined }]),
    );
  });

  it('logs and tells the Director which members a run cut off, once each mission (#553)', async () => {
    const missions = new MissionService(null, null);
    await missions.add(record({ plan, approved: true }));
    const told: [string, string][] = [];
    const offer = (name: string, over: Partial<FlightRecord> = {}): FlightRecord => ({
      id: name,
      cwd: `D:\\work\\${name}`,
      args: [],
      sessionId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
      savedAt: 1,
      name,
      constellation: { id: ID, name: 'Refunds' },
      busy: true,
      ...over,
    });
    const marked = await tellCutOffCrews(missions, { tell: (id, text) => told.push([id, text]) }, [
      offer('api'),
      offer('web'),
      offer('docs', { busy: undefined }),
      offer('Flight Director', { role: 'director' }),
      offer('other', { constellation: { id: 'gone', name: 'Gone' } }),
      // Told at an earlier start (#612): not again.
      offer('ui', { cutOffTold: true }),
    ]);
    expect(marked).toEqual(['api', 'web']);
    expect(told).toEqual([
      [ID, expect.stringMatching(/in the middle of a turn: api, web\. .*send_member/)],
    ]);
    expect((await missions.readLog(ID)).at(-1)?.text).toMatch(
      /^FlightDirector stopped while api, web were in the middle of a turn/,
    );
  });

  it('is abandoned once the user gave it up, whatever its flights do', () => {
    const director = flight('d', { role: 'director', constellation: { id: ID, name: 'Refunds' } });
    const r = record({ plan, approved: true, abandonedAt: 5 });
    expect(missionPhase(r, [director])).toBe('abandoned');
    expect(missionPhase(r, [])).toBe('abandoned');
    expect(missionEnded(r)).toBe(true);
    expect(missionEnded(record())).toBe(false);
    // A refused landing shows on the board until the mission lands.
    expect(missionInfo(record({ landRefused: 'Dirty.' }), [director]).landRefused).toBe('Dirty.');
    expect(
      missionInfo(record({ landRefused: 'Dirty.', landedAt: 9 }), [director]),
    ).not.toHaveProperty('landRefused');
  });

  it('carries no more permission cards than the board accepts, oldest first (#236)', () => {
    const cards = Array.from({ length: MAX_MISSION_CARDS + 1 }, (_, i) => ({
      id: `c${i}`,
      flightId: 'm',
      member: 'api',
      tool: 'Bash',
      summary: 'npm test',
      askedAt: i,
    }));
    const info = missionInfo(record(), [], cards);
    expect(info.permissions).toHaveLength(MAX_MISSION_CARDS);
    expect(info.permissions[0]?.id).toBe('c0');
    expect(MissionInfo.safeParse(info).success).toBe(true);
  });

  it('is stopped once its Director has ended without landing', () => {
    expect(missionPhase(record(), [])).toBe('stopped');
    const ended = flight('dir', { role: 'director', exit: { exitCode: 0 }, status: 'exited' });
    expect(missionPhase(record(), [ended])).toBe('stopped');
    // A resumed Director (a new flight) takes over from the one that ended.
    const resumed = flight('dir2', { role: 'director' });
    expect(missionInfo(record(), [ended, resumed])).toMatchObject({
      phase: 'planning',
      directorId: 'dir2',
    });
  });

  it('lists started members by name, never the Director or another mission', () => {
    const other = flight('x', { constellation: { id: 'other', name: 'Other' } });
    expect(missionInfo(record(), [director, flight('api'), other]).started).toEqual([
      { name: 'api', flightId: 'api' },
    ]);
  });

  it('lists a member started many times once, by its running flight or else its newest', () => {
    // api was stopped and started 60 times: 61 flights, far more than the board accepts.
    const stops = Array.from({ length: 60 }, (_, i) =>
      flight(`api-${i}`, { name: 'api', exit: { exitCode: 0 }, status: 'exited', stopped: true }),
    );
    const running = flight('api-live', { name: 'API' });
    const web = [
      flight('web-1', { name: 'web', exit: { exitCode: 0 }, status: 'exited' }),
      flight('web-2', { name: 'web', exit: { exitCode: 1 }, status: 'error' }),
    ];
    const info = missionInfo(record(), [
      director,
      ...stops.slice(0, 30),
      running,
      ...web,
      ...stops.slice(30),
    ]);
    expect(info.started).toEqual([
      { name: 'API', flightId: 'api-live' },
      { name: 'web', flightId: 'web-2' },
    ]);
    expect(MissionInfo.safeParse(info).success).toBe(true);
  });
});

describe('repoMissionDefaults', () => {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

  it('offers what the newest mission in the repo used, without its base', () => {
    const id = (n: number) => `5f0c2a8e-3b1d-4e6f-9a7b-00000000000${n}`;
    const records = [
      record({ id: id(1), repo: 'D:\\shop', createdAt: 1, cap: 2, testCommand: 'old' }),
      record({
        id: id(2),
        repo: 'd:\\Shop',
        createdAt: 5,
        cap: 4,
        base: 'develop',
        args: ['--permission-mode', 'acceptEdits', '--model', 'opus'],
        testCommand: 'pnpm verify',
        instructions: 'Small commits.',
      }),
      record({ id: id(3), repo: 'D:\\other', createdAt: 9, cap: 9 }),
    ];
    expect(repoMissionDefaults(records, 'D:\\shop', same)).toEqual({
      mode: 'acceptEdits',
      model: 'opus',
      cap: 4,
      testCommand: 'pnpm verify',
      instructions: 'Small commits.',
    });
    expect(repoMissionDefaults(records, 'D:\\never', same)).toEqual({});
  });
});

describe('missionsToForget', () => {
  it('forgets the oldest ended missions past the limit, never one with a flight', () => {
    const id = (n: number) => `5f0c2a8e-3b1d-4e6f-9a7b-00000000000${n}`;
    const records = [
      record({ id: id(1), createdAt: 1 }),
      record({ id: id(2), createdAt: 2, landedAt: 5, cleanedAt: 6 }),
      record({ id: id(3), createdAt: 3 }),
      record({ id: id(4), createdAt: 4 }),
    ];
    const running = flight('d', { constellation: { id: id(1), name: 'Refunds' } });
    expect(missionsToForget(records, [running], [], 1)).toEqual([id(3), id(2)]);
    expect(missionsToForget(records, [running])).toEqual([]);
  });

  it('keeps one whose cleanup has not finished, or whose flights wait to be resumed (#576)', () => {
    const id = (n: number) => `5f0c2a8e-3b1d-4e6f-9a7b-00000000000${n}`;
    const records = [
      // Landed, cleanup not finished: its worktrees and branches go by this record.
      record({ id: id(1), createdAt: 1, landedAt: 2 }),
      // Stopped, its Director waiting in the resume banner.
      record({ id: id(2), createdAt: 2 }),
      record({ id: id(3), createdAt: 3, landedAt: 4, cleanedAt: 5 }),
      record({ id: id(4), createdAt: 4 }),
    ];
    const offers = [{ constellation: { id: id(2), name: 'Refunds' } }];
    expect(missionsToForget(records, [], offers, 1)).toEqual([id(3)]);
    // Once it may be forgotten, it is.
    const cleaned = records.map((r) => (r.id === id(1) ? { ...r, cleanedAt: 9 } : r));
    expect(missionsToForget(cleaned, [], [], 1)).toEqual([id(3), id(2), id(1)]);
  });
});

describe('Remove from history (#444)', () => {
  const ended = { exit: { exitCode: 0 }, status: 'exited' as const };
  const director = (over: Partial<FlightInfo> = {}) =>
    flight('dir', { role: 'director', name: DIRECTOR_NAME, ...over });

  it('lets only a mission that has ended, with no flight running, be removed', () => {
    expect(whyKeepMission(record({ landedAt: 5, cleanedAt: 6 }), [])).toBeNull();
    expect(whyKeepMission(record({ abandonedAt: 5, cleanedAt: 6 }), [director(ended)])).toBeNull();
    // Stopped: its Director ended without landing.
    expect(whyKeepMission(record(), [director(ended), flight('api', ended)])).toBeNull();
    expect(whyKeepMission(record(), [])).toBeNull();
    // Still running: planning, waiting for approval, or working.
    expect(whyKeepMission(record(), [director()])).toMatch(/still running/);
    expect(whyKeepMission(record({ plan }), [director()])).toMatch(/still running/);
    // Over, but a flight of it has not stopped yet.
    expect(whyKeepMission(record({ landedAt: 5 }), [director()])).toMatch(/Stop it first/);
    expect(whyKeepMission(record(), [director(ended), flight('api')])).toMatch(/Stop it first/);
    // Another mission's running flight does not count.
    const other = flight('x', { constellation: { id: 'other', name: 'Other' } });
    expect(whyKeepMission(record({ landedAt: 5, cleanedAt: 6 }), [other])).toBeNull();
  });

  it('keeps a mission whose cleanup has not finished, or whose flight waits to resume (#561)', () => {
    // Landed or abandoned, but cleanup still owes a worktree or branch.
    expect(whyKeepMission(record({ landedAt: 5 }), [])).toMatch(/cleanup has not finished/);
    expect(whyKeepMission(record({ abandonedAt: 5 }), [])).toMatch(/cleanup has not finished/);
    // A landed mission's Director in the resume banner: its worktree stays while it is offered.
    const offer = { constellation: { id: ID } };
    expect(whyKeepMission(record({ landedAt: 5, cleanedAt: 6 }), [], [offer])).toMatch(
      /waiting to be resumed/,
    );
    // A stopped mission (never landed or abandoned) has no cleanup, but its offers still count.
    expect(whyKeepMission(record(), [], [offer])).toMatch(/waiting to be resumed/);
    // Another mission's offer does not.
    expect(
      whyKeepMission(record({ landedAt: 5, cleanedAt: 6 }), [], [{ constellation: { id: 'x' } }]),
    ).toBeNull();
  });

  it('forgets the mission and deletes its log through the route, and refuses otherwise', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fd forget '));
    try {
      const logs = path.join(dir, 'missions');
      const m = new MissionService(path.join(dir, 'missions.json'), logs);
      await m.load();
      const running = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
      await m.add(record({ abandonedAt: 5, cleanedAt: 6 }));
      await m.add(record({ id: running, name: 'Live' }));
      await m.log(ID, { kind: 'plan', text: 'a' });
      await m.log(running, { kind: 'plan', text: 'b' });
      const flights = [director({ constellation: { id: running, name: 'Live' } })];
      const forget = async (id: string) => {
        const answer: { status?: number; body?: unknown } = {};
        const res = {
          headersSent: false,
          writeHead: (status: number) => {
            answer.status = status;
          },
          end: (text: string) => {
            answer.body = JSON.parse(text);
          },
        };
        const call = {
          res,
          services: {
            missions: m,
            registry: { list: () => flights },
            resume: { pending: () => [] },
          },
        } as unknown as Call;
        const match = /^\/missions\/([^/]+)\/forget$/.exec(`/missions/${id}/forget`);
        await handleForget(call, match as RegExpExecArray);
        return answer;
      };

      expect(await forget('not-a-uuid')).toEqual({
        status: 400,
        body: { error: 'That is not a mission id.' },
      });
      expect((await forget('11111111-1111-4111-8111-111111111111')).status).toBe(404);
      const refused = await forget(running);
      expect(refused.status).toBe(409);
      expect(refused.body).toEqual({ error: expect.stringMatching(/still running/) });
      expect(m.get(running)).toBeDefined();
      expect(existsSync(path.join(logs, `${running}.jsonl`))).toBe(true);

      expect(await forget(ID)).toEqual({ status: 200, body: { forgotten: ID } });
      expect(m.get(ID)).toBeUndefined();
      expect(existsSync(path.join(logs, `${ID}.jsonl`))).toBe(false);
      expect(JSON.parse(readFileSync(path.join(dir, 'missions.json'), 'utf8'))).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Pause and resume (#510)', () => {
  it('keeps the pause in missions.json across a restart, logs it, and shows it until it ends', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fd pause '));
    try {
      const file = path.join(dir, 'missions.json');
      const a = new MissionService(file, null, () => 42);
      await a.load();
      await a.add(record());
      const told: string[] = [];
      const flush = vi.fn();
      const services = {
        missions: a,
        inbox: { queued: () => [], tell: (_id: string, text: string) => told.push(text) },
        outbox: { flush },
      } as unknown as Parameters<typeof setMissionPaused>[0];
      expect(await setMissionPaused(services, ID, true)).toBeNull();
      // Pausing twice changes nothing more.
      expect(await setMissionPaused(services, ID, true)).toBeNull();
      expect(
        await setMissionPaused(services, '7c9e6679-7425-40de-944b-e07fc1f90ae7', true),
      ).toEqual({ status: 404, error: expect.any(String) });
      await a.settled();
      const b = new MissionService(file, null);
      await b.load();
      const pausedAt = b.get(ID)?.pausedAt;
      expect(pausedAt).toEqual(expect.any(Number));
      expect(MissionInfo.parse(missionInfo(b.get(ID) as MissionRecord, [])).pausedAt).toBe(
        pausedAt,
      );
      // Over, it is no longer shown as paused.
      expect(missionInfo(record({ pausedAt: 5, landedAt: 6 }), []).pausedAt).toBeUndefined();
      expect(told).toEqual([]);

      expect(await setMissionPaused(services, ID, false)).toBeNull();
      expect(a.get(ID)?.pausedAt).toBeUndefined();
      expect(told).toEqual([expect.stringMatching(/^The user resumed the mission\./)]);
      expect(flush).toHaveBeenCalledOnce();
      expect((await a.readLog(ID)).map((e) => [e.kind, e.text])).toEqual([
        ['mission', 'You paused the mission.'],
        ['mission', 'You resumed the mission.'],
      ]);
      // A mission that is over is neither paused nor resumed.
      await a.update(ID, (r) => ({ ...r, abandonedAt: 7 }));
      expect(await setMissionPaused(services, ID, true)).toEqual({
        status: 409,
        error: 'This mission is over.',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('MissionService', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'fd missions '));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('puts each line of a mission log in the detailed trace, by mission (#466)', async () => {
    trace.setLevel({ level: 'info', content: false });
    try {
      const since = Date.now();
      const m = new MissionService(null, null);
      await m.log(ID, { kind: 'member', member: 'api', text: 'Started on constellation/x/api.' });
      const lines = trace.recent(Date.now() - since + 1000).filter((l) => l.c === 'missions');
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ e: 'member', id: { missionId: ID } });
      expect(lines[0]?.d).toMatchObject({ member: 'api' });
      // What was written, as its length unless Include content is on.
      expect(JSON.stringify(lines[0]?.d)).not.toContain('Started on');
    } finally {
      trace.setLevel(undefined);
    }
  });

  it('saves records and logs, and reads them back after a restart', async () => {
    const file = path.join(dir, 'missions.json');
    const logs = path.join(dir, 'missions');
    let changes = 0;
    const a = new MissionService(file, logs, () => 42);
    a.onChange(() => changes++);
    await a.load();
    await a.add(record());
    await a.update(ID, (r) => ({ ...r, plan, approved: true }));
    await a.log(ID, { kind: 'plan', text: 'Approved.' });
    await a.settled();
    // Log lines go to onLog listeners, not to record changes.
    expect(changes).toBe(2);

    const b = new MissionService(file, logs);
    await b.load();
    expect(b.get(ID)).toMatchObject({ approved: true, plan });
    expect(await b.readLog(ID)).toEqual([{ at: 42, kind: 'plan', text: 'Approved.' }]);
    // A damaged line is skipped, not fatal.
    writeFileSync(
      path.join(logs, `${ID}.jsonl`),
      `{nope\n${JSON.stringify({ at: 1, kind: 'git', text: 'x' })}\n`,
    );
    expect(await b.readLog(ID)).toEqual([{ at: 1, kind: 'git', text: 'x' }]);
    await expect(b.update('missing', (r) => r)).rejects.toThrow(/unknown mission/);
  });

  it('deletes a forgotten mission’s own log, and no other file (#240)', async () => {
    const file = path.join(dir, 'forget.json');
    const logs = path.join(dir, 'forget-logs');
    const other = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
    const m = new MissionService(file, logs);
    await m.load();
    await m.add(record());
    await m.add(record({ id: other }));
    await m.log(ID, { kind: 'plan', text: 'a' });
    await m.log(other, { kind: 'plan', text: 'b' });
    writeFileSync(path.join(logs, 'notes.txt'), 'keep');
    await m.remove([ID, 'not-a-mission']);
    expect(m.get(ID)).toBeUndefined();
    expect(existsSync(path.join(logs, `${ID}.jsonl`))).toBe(false);
    expect(existsSync(path.join(logs, `${other}.jsonl`))).toBe(true);
    expect(existsSync(path.join(logs, 'notes.txt'))).toBe(true);
  });

  it('never saves over a missions.json it could not read, and keeps its missions once it can', async () => {
    const file = path.join(dir, 'held.json');
    const other = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
    const original = JSON.stringify([record()]);
    writeFileSync(file, original);
    // Another program holds the file while the daemon starts, and through the first save.
    let held = true;
    const read = (f: string) =>
      held
        ? Promise.reject(Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' }))
        : Promise.resolve(readFileSync(f, 'utf8'));
    const m = new MissionService(file, null, Date.now, read);
    await m.load();
    expect(m.list()).toEqual([]);
    await m.add(record({ id: other, name: 'Started meanwhile' }));
    await m.settled();
    expect(readFileSync(file, 'utf8')).toBe(original);
    held = false;
    await m.update(other, (r) => ({ ...r, approved: true }));
    await m.settled();
    expect(m.list().map((r) => r.id)).toEqual([ID, other]);
    expect(JSON.parse(readFileSync(file, 'utf8')).map((r: { id: string }) => r.id)).toEqual([
      ID,
      other,
    ]);
  }, 30_000);

  it('keeps a mission’s "Allow like this" rules across a restart, until it ends', async () => {
    const file = path.join(dir, 'rules.json');
    const rules = [
      { tool: 'Bash', words: ['npm', 'install'] },
      { tool: 'Edit', scope: 'worktree' as const },
    ];
    const a = new MissionService(file, null);
    await a.load();
    await a.add(record());
    await a.update(ID, (r) => ({ ...r, rules }));
    await a.settled();
    const b = new MissionService(file, null);
    await b.load();
    expect(b.get(ID)?.rules).toEqual(rules);
    expect(missionRules(b.get(ID) as MissionRecord)).toEqual(rules);
    // A rule wider than any the daemon makes is refused, not saved.
    await expect(
      b.update(ID, (r) => ({ ...r, rules: [...rules, { tool: 'Bash' }] })),
    ).rejects.toThrow();
    expect(b.get(ID)?.rules).toEqual(rules);
    // Landing (or abandoning) ends them.
    const landed = await b.update(ID, (r) => ({ ...r, landedAt: 9 }));
    expect(landed.rules).toBeUndefined();
    await b.settled();
    expect(JSON.parse(readFileSync(file, 'utf8'))[0].rules).toBeUndefined();
    expect(missionRules(record({ rules, abandonedAt: 5 }))).toEqual([]);
    expect(missionRules(record())).toEqual([]);
  });

  /**
   * A log append that waits on the first line for mission ID until `release`, then writes as
   * usual. Only ID's: which mission's line comes first depends on when each one's mkdir settles,
   * and holding another mission's first line would wait forever.
   */
  const heldAppend = () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const append = async (file: string, text: string) => {
      if (file.includes(ID) && calls++ === 0) await held;
      appendFileSync(file, text);
    };
    return { append, release: () => release() };
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
  const OTHER = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

  it('writes log lines, and tells listeners, in the order they were logged (#386)', async () => {
    const { append, release } = heldAppend();
    const m = new MissionService(null, path.join(dir, 'ordered logs'), () => 42, undefined, append);
    const seen: string[] = [];
    m.onLog((id, entry) => seen.push(`${id === ID ? 'a' : 'b'} ${entry.text}`));
    // Not waited for, as the Director's own lines are: the second must not pass the first.
    const first = m.log(ID, { kind: 'member', text: 'first' });
    const second = m.log(ID, { kind: 'member', text: 'second' });
    // Another mission's log is its own queue.
    await m.log(OTHER, { kind: 'member', text: 'elsewhere' });
    await tick();
    expect(seen).toEqual(['b elsewhere']);
    expect(await m.readLog(ID)).toEqual([]);
    release();
    await Promise.all([first, second]);
    expect(seen).toEqual(['b elsewhere', 'a first', 'a second']);
    expect((await m.readLog(ID)).map((e) => e.text)).toEqual(['first', 'second']);
  });

  it('a log line that cannot be written does not hold up the next', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      let calls = 0;
      const m = new MissionService(
        null,
        path.join(dir, 'failing logs'),
        () => 42,
        undefined,
        async (file, text) => {
          if (calls++ === 0) throw new Error('ENOSPC: no space left on device');
          appendFileSync(file, text);
        },
      );
      const seen: string[] = [];
      m.onLog((_id, entry) => seen.push(entry.text));
      await Promise.all([
        m.log(ID, { kind: 'member', text: 'lost' }),
        m.log(ID, { kind: 'member', text: 'kept' }),
      ]);
      expect(seen).toEqual(['lost', 'kept']);
      expect((await m.readLog(ID)).map((e) => e.text)).toEqual(['kept']);
      expect(errors).toHaveBeenCalledTimes(1);
    } finally {
      errors.mockRestore();
    }
  });

  it('waits for log lines still being written before settling or deleting a log', async () => {
    const logs = path.join(dir, 'pending logs');
    const { append, release } = heldAppend();
    const m = new MissionService(null, logs, () => 42, undefined, append);
    await m.add(record());
    void m.log(ID, { kind: 'member', text: 'late' });
    let settled = false;
    const settling = m.settled().then(() => {
      settled = true;
    });
    let removed = false;
    const removing = m.remove([ID]).then(() => {
      removed = true;
    });
    await tick();
    expect([settled, removed]).toEqual([false, false]);
    release();
    await Promise.all([settling, removing]);
    // The late line was written first, so it did not bring the deleted file back.
    expect(existsSync(path.join(logs, `${ID}.jsonl`))).toBe(false);
  });

  it('writes no line for a mission once it is forgotten (#561)', async () => {
    const logs = path.join(dir, 'forgotten logs');
    const m = new MissionService(null, logs, () => 42);
    await m.add(record());
    await m.log(ID, { kind: 'plan', text: 'kept' });
    await m.remove([ID]);
    // A cleanup pass that was already running logs what it did after the remove.
    await m.log(ID, { kind: 'landing', text: 'Cleaned up' });
    expect(existsSync(path.join(logs, `${ID}.jsonl`))).toBe(false);
  });

  it('reads back only the saved rules that pass, and keeps the mission', async () => {
    const file = path.join(dir, 'damaged-rules.json');
    const other = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
    writeFileSync(
      file,
      JSON.stringify([
        {
          ...record(),
          rules: [{ tool: 'Bash' }, { tool: 'Bash', words: ['ls'] }, { tool: 'Edit' }, 'x'],
        },
        { ...record({ id: other }), rules: 'all' },
        { ...record({ id: '00000000-0000-4000-8000-000000000000' }), goal: '' },
      ]),
    );
    const m = new MissionService(file, null);
    await m.load();
    expect(m.list().map((r) => [r.id, r.rules])).toEqual([
      [ID, [{ tool: 'Bash', words: ['ls'] }]],
      [other, undefined],
    ]);
    expect(salvageRecord(null)).toBeNull();
    expect(salvageRecord({ ...record(), rules: [{ tool: 'Write' }] })?.rules).toBeUndefined();
    // One optional field that does not pass is left out, the mission kept (#587).
    const kept = salvageRecord({
      ...record(),
      check: { commit: 'abc', summary: 's', at: 1 },
      pausedAt: 'yesterday',
    });
    expect(kept?.id).toBe(ID);
    expect(kept?.check).toBeUndefined();
    expect(kept?.pausedAt).toBeUndefined();
    // A required one still drops it.
    expect(salvageRecord({ ...record(), goal: '' })).toBeNull();
  });

  it('reads only the end of a long log, by lines and by size', async () => {
    const logs = path.join(dir, 'long logs');
    mkdirSync(logs, { recursive: true });
    const m = new MissionService(null, logs);
    const line = (at: number, text = 'x') => JSON.stringify({ at, kind: 'git', text });
    const lines = Array.from({ length: MAX_LOG_READ + 50 }, (_, i) => line(i));
    writeFileSync(path.join(logs, `${ID}.jsonl`), `${lines.join('\n')}\n`);
    const read = await m.readLog(ID);
    expect(read).toHaveLength(MAX_LOG_READ);
    expect([read[0]?.at, read.at(-1)?.at]).toEqual([50, MAX_LOG_READ + 49]);
    // A file past the size limit is read from its end; the line the cut falls in is left out.
    const big = Array.from({ length: 1500 }, (_, i) => line(i, 'é'.repeat(2000)));
    writeFileSync(path.join(logs, `${ID}.jsonl`), `${big.join('\n')}\n`);
    const tail = await m.readLog(ID);
    expect(tail.length).toBeGreaterThan(0);
    expect(tail.length).toBeLessThan(1500);
    expect(tail.at(-1)?.at).toBe(1499);
    expect(tail.every((e) => e.text === 'é'.repeat(2000))).toBe(true);
    expect(Buffer.byteLength(big.slice(-tail.length).join('\n'))).toBeLessThanOrEqual(
      MAX_LOG_BYTES,
    );
    // No log yet, and anything that is not a mission id (a path, say), read as empty.
    expect(await m.readLog('7c9e6679-7425-40de-944b-e07fc1f90ae7')).toEqual([]);
    writeFileSync(path.join(dir, 'outside.jsonl'), `${line(1)}\n`);
    expect(await m.readLog('..\\outside')).toEqual([]);
    expect(await m.readLog('../outside')).toEqual([]);
    expect(await m.readLog('')).toEqual([]);
  });

  it('parses the end of a log, leaving out a first line that was cut', () => {
    const a = JSON.stringify({ at: 1, kind: 'plan', text: 'a' });
    const b = JSON.stringify({ at: 2, kind: 'git', text: 'b' });
    expect(parseLogTail(`${a}\n${b}\n`, false).map((e) => e.at)).toEqual([1, 2]);
    expect(parseLogTail(`${a}\n${b}\n`, true).map((e) => e.at)).toEqual([2]);
    expect(parseLogTail(`"text":"half"}\n${a}\n{nope\n${b}`, true).map((e) => e.at)).toEqual([
      1, 2,
    ]);
    expect(parseLogTail('no line break at all', true)).toEqual([]);
    expect(parseLogTail(`${a}\n${b}\n`, false, 1).map((e) => e.at)).toEqual([2]);
    expect(parseLogTail('', false)).toEqual([]);
  });

  it('keeps logs in memory without a folder', async () => {
    const m = new MissionService(null, null, () => 7);
    await m.add(record());
    await m.log(ID, { kind: 'mission', text: 'Started.' });
    expect(await m.readLog(ID)).toEqual([{ at: 7, kind: 'mission', text: 'Started.' }]);
  });
});

describe('startMission', () => {
  let base: string;
  let repo: string;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd,
      encoding: 'utf8',
    });

  beforeAll(() => {
    base = mkdtempSync(path.join(os.tmpdir(), 'fd missions repo '));
    repo = path.join(base, 'My Shop');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(repo, 'README.md'), 'shop\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'first');
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  // A registry that records what would start, instead of running claude.
  const services = () => {
    const flights: FlightInfo[] = [];
    const created: { cwd: string; options: CreateOptions }[] = [];
    const registry = { list: () => flights } as unknown as FlightRegistry;
    const git = new GitService();
    const s = {
      registry,
      missions: new MissionService(null, null),
      git,
      settings: new SettingsStore(null),
      worktrees: new WorktreeService(git),
      worktreeRepos: new WorktreeRepoStore(null),
      landing: new LandingService(),
    };
    const create = async (cwd: string, options: CreateOptions) => {
      created.push({ cwd, options });
      const f = flight(`f${created.length}`, {
        cwd,
        name: options.name ?? null,
        ...(options.role ? { role: options.role } : {}),
        ...(options.constellation ? { constellation: options.constellation } : {}),
      });
      flights.push(f);
      return f;
    };
    return { s, create, created, flights };
  };

  it('starts the Director in its own worktree on the landing branch, with its brief', async () => {
    const { s, create, created } = services();
    const out = await startMission(s, { repo, goal: 'Add refunds to the shop.', cap: 3 }, create);
    expect(out.mission).toMatchObject({
      name: 'Add refunds to the shop',
      base: 'main',
      cap: 3,
      phase: 'planning',
      directorId: out.director.id,
      approved: false,
    });
    const [director] = created;
    expect(director?.options).toMatchObject({
      name: DIRECTOR_NAME,
      role: 'director',
      constellation: { id: out.mission.id, name: 'Add refunds to the shop' },
    });
    expect(director?.options.worktree?.branch).toBe(
      'constellation/add-refunds-to-the-shop/landing',
    );
    expect(existsSync(director?.cwd as string)).toBe(true);
    expect(director?.options.prompt).toContain('The goal: Add refunds to the shop.');
    expect(await s.missions.readLog(out.mission.id)).toMatchObject([
      { kind: 'mission', text: 'Mission started on main: Add refunds to the shop.' },
    ]);
    expect(missionList(s)).toHaveLength(1);
    expect(readFileSync(path.join(repo, 'README.md'), 'utf8')).toBe('shop\n');
  });

  it("briefs the Director with the repo's standing instructions, and puts its worktree in the repo's folder (#511)", async () => {
    const { s, create, created } = services();
    const repoDefaults = new RepoDefaultsStore(null);
    const trees = path.join(base, 'Shop Trees');
    // Saved under another spelling of the root: found all the same on Windows.
    const key = process.platform === 'win32' ? repo.toUpperCase() : repo;
    await repoDefaults.set(key, {
      worktreeRoot: trees,
      instructions: 'Run the checkout tests before landing.',
    });
    await startMission({ ...s, repoDefaults }, { repo, goal: 'x', name: 'Briefed' }, create);
    const director = created.at(-1);
    expect(director?.options.args ?? []).toEqual([]);
    expect(director?.options.prompt).toContain(
      'From the user, for every mission in this repo: Run the checkout tests before landing.',
    );
    expect(isInside(director?.cwd as string, path.join(trees, 'My Shop'))).toBe(true);
    // Without the user's MCP servers (#777): the Director, and through the record its members.
    await repoDefaults.set(key, { worktreeRoot: trees, noMcp: true });
    const args = ['--model', 'opus'];
    await startMission({ ...s, repoDefaults }, { repo, goal: 'x', name: 'Lean', args }, create);
    expect(created.at(-1)?.options.args).toEqual([...args, '--strict-mcp-config']);
    expect(s.missions.list().find((m) => m.name === 'Lean')?.args).toEqual([
      ...args,
      '--strict-mcp-config',
    ]);
    // A repo with none: the brief and the worktree folder as before.
    const other = services();
    await startMission(other.s, { repo, goal: 'x', name: 'Plain' }, other.create);
    expect(other.created.at(-1)?.options.prompt).not.toContain('in this repo:');
    expect(isInside(other.created.at(-1)?.cwd as string, path.join(base, '.flights'))).toBe(true);
  });

  it('takes back the worktree and landing branch when the Director fails to start (#179)', async () => {
    const { s, create } = services();
    const failing = async () => {
      throw new FlightError('claude was not found on PATH');
    };
    await expect(startMission(s, { repo, goal: 'x', name: 'Stalled' }, failing)).rejects.toThrow(
      /claude was not found/,
    );
    expect(git(repo, 'branch', '--list', 'constellation/stalled/*')).toBe('');
    expect(git(repo, 'worktree', 'list')).not.toMatch(/stalled/);
    // So a retry keeps the name instead of becoming "Stalled 2".
    const out = await startMission(s, { repo, goal: 'x', name: 'Stalled' }, create);
    expect(out.mission.name).toBe('Stalled');
  });

  it('refuses a second running mission under the same name, and a repo not on a branch', async () => {
    const { s, create } = services();
    await startMission(s, { repo, goal: 'One.', name: 'Twins' }, create);
    await expect(startMission(s, { repo, goal: 'Two.', name: 'twins' }, create)).rejects.toThrow(
      MissionConflict,
    );
    const detached = path.join(base, 'Detached');
    mkdirSync(detached);
    git(detached, 'init', '-q', '-b', 'main');
    git(detached, 'commit', '-q', '--allow-empty', '-m', 'one');
    git(detached, 'checkout', '-q', '--detach');
    await expect(startMission(s, { repo: detached, goal: 'x' }, create)).rejects.toThrow(
      /not on a branch/,
    );
  });

  it('never gives two starts at the same moment one name, branch, or worktree (#314)', async () => {
    const { s, create } = services();
    const both = await Promise.allSettled([
      startMission(s, { repo, goal: 'One.', name: 'Racing' }, create),
      startMission(s, { repo, goal: 'Two.', name: 'Racing' }, create),
    ]);
    const started = both.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    for (const r of both) {
      if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(MissionConflict);
    }
    expect(started.length).toBeGreaterThan(0);
    const names = started.map((o) => o.mission.name.toLowerCase());
    const folders = started.map((o) => o.director.cwd);
    expect(new Set(names).size).toBe(started.length);
    expect(new Set(folders).size).toBe(started.length);
  });

  it('keeps two starts apart when both wait on the branch check at once (#486)', async () => {
    const { s, create } = services();
    // Both starts are inside left() before either has reserved the name; then both go on.
    const real = s.worktrees.branches.bind(s.worktrees);
    const waiting: (() => void)[] = [];
    let held = 0;
    s.worktrees.branches = async (r: string, prefix: string) => {
      if (prefix.startsWith('constellation/held-together') && held < 2) {
        held++;
        await new Promise<void>((go) => {
          waiting.push(go);
          if (waiting.length === 2) for (const g of waiting) g();
        });
      }
      return real(r, prefix);
    };
    const both = await Promise.allSettled([
      startMission(s, { repo, goal: 'One.', name: 'Held together' }, create),
      startMission(s, { repo, goal: 'Two.', name: 'Held together' }, create),
    ]);
    const started = both.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    // Neither fails: a failure names its reason here.
    expect(both.flatMap((r) => (r.status === 'rejected' ? [String(r.reason)] : []))).toEqual([]);
    expect(held).toBe(2);
    expect(started.map((o) => o.mission.name).sort()).toEqual(['Held together', 'Held together 2']);
    expect(new Set(started.map((o) => o.director.cwd)).size).toBe(2);
  });

  it('takes the next free name when an earlier mission left its branch behind', async () => {
    const { s, create, flights } = services();
    const first = await startMission(s, { repo, goal: 'One.', name: 'Again' }, create);
    // Its Director ended without landing: the mission is stopped, its branch is still there.
    flights.splice(0, flights.length);
    const second = await startMission(s, { repo, goal: 'Two.', name: 'Again' }, create);
    expect(first.mission.name).toBe('Again');
    expect(second.mission.name).toBe('Again 2');
    expect(second.director.constellation?.name).toBe('Again 2');
    expect(git(repo, 'rev-parse', 'constellation/again-2/landing')).toBe(
      git(repo, 'rev-parse', 'main'),
    );
    flights.splice(0, flights.length);
    const third = await startMission(s, { repo, goal: 'Three.', name: 'Again' }, create);
    expect(third.mission.name).toBe('Again 3');
  });

  it('takes the next free name while an ended mission of that name is not cleaned up (#419)', async () => {
    const { s, create, flights } = services();
    const first = await startMission(s, { repo, goal: 'One.', name: 'Held' }, create);
    // Abandoned, its branches gone, but its cleanup never finished (a folder held open).
    await s.missions.update(first.mission.id, (r) => ({ ...r, abandonedAt: 1 }));
    flights.splice(0, flights.length);
    git(repo, 'worktree', 'remove', '--force', first.director.cwd);
    git(repo, 'branch', '-D', 'constellation/held/landing');
    const second = await startMission(s, { repo, goal: 'Two.', name: 'Held' }, create);
    expect(second.mission.name).toBe('Held 2');
  });

  it("takes the next free name when only a member's branch is left", async () => {
    const { s, create } = services();
    // A landed mission was cleaned up, but one member's unmerged branch was kept.
    git(repo, 'branch', 'constellation/leftover/api', 'main');
    const out = await startMission(s, { repo, goal: 'One.', name: 'Leftover' }, create);
    expect(out.mission.name).toBe('Leftover 2');
  });

  it('refuses a base that is not a local branch, in its own spelling', async () => {
    const { s, create, created } = services();
    git(repo, 'tag', 'v1', 'main');
    for (const base of ['v1', 'origin/main', 'Main', 'HEAD']) {
      await expect(
        startMission(s, { repo, goal: 'x', name: `Base ${base}`, base }, create),
      ).rejects.toThrow(/is not a branch in this repo/);
    }
    expect(created).toHaveLength(0);
    expect(git(repo, 'branch', '--list', 'constellation/base-*')).toBe('');
    git(repo, 'branch', 'release/1.x', 'main');
    const out = await startMission(
      s,
      { repo, goal: 'x', name: 'Based', base: 'release/1.x' },
      create,
    );
    expect(out.mission.base).toBe('release/1.x');
  });

  it('refuses a written crew whose members would share a branch', async () => {
    const { s, create, created } = services();
    const crew = {
      summary: '',
      members: [
        { name: 'api v1', task: 'One.', owns: [] },
        { name: 'api-v1', task: 'Two.', owns: [] },
      ],
    };
    await expect(
      startMission(s, { repo, goal: 'x', name: 'Shared', crew }, create),
    ).rejects.toThrow(/share a branch/);
    expect(created).toHaveLength(0);
  });

  it('starts a written crew already approved, with its owners', async () => {
    const { s, create, created } = services();
    const crew = { summary: 'Written by you.', members: plan.members };
    const out = await startMission(s, { repo, goal: 'Crew.', name: 'Crew', crew }, create);
    expect(out.mission).toMatchObject({
      approved: true,
      plan: crew,
      owners: [{ path: 'src/api', member: 'api' }],
    });
    expect(created[0]?.options.prompt).toContain('The user wrote the crew themselves');
  });
});
