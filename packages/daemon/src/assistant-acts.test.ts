import type {
  AssistantLevel,
  CloneRequest,
  CreateFlightRequest,
  CreateMissionRequest,
  FlightInfo,
  MissionInfo,
  PermissionAnswer,
  PermissionCard,
  RepoDefaults,
  Settings,
} from '@fd/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  ACT_INPUTS,
  ACT_TOOLS,
  type AssistantActServices,
  callAssistantAct,
  FULL_TOOLS,
  PROTECTED_SETTINGS,
} from './assistant-acts.js';
import type { AskOutcome } from './assistant-asks.js';
import { MAX_UNASKED_FLIGHTS, TURN_LIMITS } from './assistant-limits.js';
import { ASSISTANT_INPUTS } from './assistant-tools.js';
import { RequestError } from './errors.js';
import { FlightError } from './flights.js';

const HOME = 'C:\\Users\\Jane Doe';
const REPO = 'D:\\repos\\api';
const APP_DATA = 'C:\\Users\\Jane Doe\\AppData\\Roaming\\FlightDirector';

const flight = (id: string, more: Partial<FlightInfo> = {}): FlightInfo => ({
  id,
  cwd: REPO,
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
  ...more,
});
const ME = flight('me', { role: 'assistant', name: 'Assistant' });
let turns = 0;
const EXITED = { exit: { exitCode: 0 }, status: 'exited' as const };
const WORKTREE = { repo: REPO, path: 'D:\\repos\\.flights\\api\\fix', branch: 'fix', base: 'main' };

/** Services that record what was done, with a user who answers every card as `answer` says. */
/** A stop ends the flight, as a real one does `ms` later. */
function exitsWhenStopped(services: AssistantActServices, flights: FlightInfo[], ms = 0): void {
  const stop = services.stop;
  services.stop = (id) => {
    stop(id);
    setTimeout(() => {
      const i = flights.findIndex((f) => f.id === id);
      flights[i] = { ...(flights[i] as FlightInfo), ...EXITED };
    }, ms);
  };
}

function setup(
  at: {
    flights?: FlightInfo[];
    settings?: Settings;
    answer?: AskOutcome;
    fail?: Error;
    /** What the disk calls a folder, when that is not how it was written. */
    real?: Record<string, string>;
    level?: AssistantLevel;
    missions?: MissionInfo[];
    cards?: PermissionCard[];
    windowRefuses?: boolean;
    /** Flights the user is typing in. */
    drafting?: string[];
    /** The git root of a folder, when it is not the folder itself. */
    roots?: Record<string, string>;
    /** The Assistant's turn was started by the repeat (#539). */
    repeat?: boolean;
    /** The Assistant's turn as the daemon saw it start; FlightInfo.turnSince when not given. */
    turn?: { at: number | null };
    /** The defaults the user keeps for a repo (#511), by the folder asked about. */
    repoDefaults?: Record<string, RepoDefaults>;
  } = {},
) {
  // Each setup is a turn of its own, so the turn limit (#539) never carries from one test to another.
  const me: FlightInfo = { ...ME, turnSince: ++turns };
  const done = {
    asked: [] as { what: string; why: string; details: readonly string[] }[],
    log: [] as { tool: string; text: string; outcome?: string }[],
    started: [] as CreateFlightRequest[],
    missions: [] as CreateMissionRequest[],
    typed: [] as [string, string][],
    queued: [] as [string, string][],
    stopped: [] as string[],
    closed: [] as string[],
    removed: [] as string[],
    answered: [] as [string, string | null, PermissionAnswer][],
    approved: [] as [string, string][],
    told: [] as [string, string][],
    abandoned: [] as string[],
    saved: [] as Settings[],
    window: [] as [string, Record<string, unknown>][],
    again: [] as string[],
    firstPrompts: [] as string[],
    clones: [] as CloneRequest[],
    renamed: [] as [string, string][],
    muted: [] as [string, boolean][],
    changes: [] as [string, string][],
    issues: [] as [string, number | null][],
    followUps: [] as [string[], string, number | undefined][],
    cleared: [] as string[],
    reports: [] as [string[], string][],
  };
  const world = { level: at.level ?? ('limited' as AssistantLevel), plan: 'Two members.' };
  const flights = at.flights ?? [ME, flight('api')];
  const services: AssistantActServices = {
    flights: () => flights,
    settings: async () => at.settings ?? {},
    home: HOME,
    appData: APP_DATA,
    realPath: async (folder) => at.real?.[folder] ?? folder,
    ask: async (what, why, details = []) => {
      done.asked.push({ what, why, details });
      return at.answer ?? 'allow';
    },
    log: async (entry) => void done.log.push(entry),
    startFlight: async (body) => {
      if (at.fail) throw at.fail;
      done.started.push(body);
      return flight(`new${done.started.length}`, { cwd: body.cwd, name: body.name ?? null });
    },
    startMission: async (body) => {
      if (at.fail) throw at.fail;
      done.missions.push(body);
      return {
        mission: { id: 'm1', name: body.name ?? 'mission' } as MissionInfo,
        director: flight('director'),
      };
    },
    queue: (id, text) => {
      done.queued.push([id, text]);
      return true;
    },
    prompt: (id, text) => {
      done.typed.push([id, text]);
      return { sent: true, status: null };
    },
    stop: (id) => void done.stopped.push(id),
    close: (id) => void done.closed.push(id),
    level: () => world.level,
    missions: () => at.missions ?? [],
    flightCards: () => at.cards ?? [],
    answerCard: async (id, missionId, answer) => {
      done.answered.push([id, missionId, answer]);
      return true;
    },
    approvePlan: async (id, summary) => {
      if (summary !== world.plan)
        return 'The Director changed the plan. Read the new one, then approve it.';
      done.approved.push([id, summary]);
      return null;
    },
    tellDirector: (id, text) => void done.told.push([id, text]),
    abandon: async (id) => void done.abandoned.push(id),
    saveSettings: async (next) => void done.saved.push(next),
    sendFirstPrompt: (id) => void done.firstPrompts.push(id),
    clone: async (request) => {
      if (request.folder === 'taken')
        throw new RequestError('D:\\repos\\taken already exists. Choose another name.');
      done.clones.push(request);
      return {
        id: 'c1',
        state: 'cloning' as const,
        phase: null,
        percent: null,
        path: `${request.parent}\\${request.folder}`,
        error: null,
      };
    },
    cloneStatus: (id) =>
      id === 'c1'
        ? {
            id,
            state: 'done' as const,
            phase: null,
            percent: 100,
            path: 'D:\\repos\\shop',
            error: null,
          }
        : null,
    startAgain: async (id) => {
      done.again.push(id);
      return flight(`${id}-again`, { hasConversation: true });
    },
    previous: () => [
      {
        id: 'p1',
        cwd: REPO,
        args: [],
        sessionId: 'deadbeef-0000-4000-8000-000000000001',
        savedAt: 5,
        name: 'old-api',
      },
    ],
    resumePrevious: async (id) => {
      if (id !== 'p1') throw new FlightError(`nothing to resume with id ${id}`);
      done.again.push(id);
      return flight('p1-live', { name: 'old-api' });
    },
    rename: (id, name) => void done.renamed.push([id, name]),
    mute: (id, muted) => void done.muted.push([id, muted]),
    changePlan: async (id, changes) => {
      done.changes.push([id, changes]);
      return null;
    },
    search: async () => [
      { flightId: 'api', line: 3, text: 'TypeError: x is not a function' },
      { flightId: 'me', line: 1, text: 'TypeError in my own output' },
      { flightId: 'login', line: 2, text: 'TypeError beside a sign-in code' },
    ],
    missionLog: async () =>
      Array.from({ length: 150 }, (_, i) => ({
        at: i,
        kind: 'member' as const,
        text: `step ${i}`,
      })),
    window: async (tool, args) => {
      done.window.push([tool, args]);
      return tool === 'window_look'
        ? { ok: true, text: '{"controls":[]}', image: 'AAAA' }
        : at.windowRefuses
          ? { ok: false, text: "Not done: Stop is not the Assistant's to use." }
          : { ok: true, text: 'Clicked Launch.' };
    },
    removeWorktree: async (target) => {
      done.removed.push(target.path);
      return null;
    },
    setIssue: (id, issue) => void done.issues.push([id, issue]),
    issueHolder: async (folder, issue, except) => {
      const repo = (dir: string) => at.roots?.[dir] ?? dir;
      return (
        flights.find(
          (f) =>
            f.issue === issue &&
            !f.exit &&
            f.id !== except &&
            repo(f.worktree?.repo ?? f.cwd) === repo(folder),
        ) ?? null
      );
    },
    repoOf: async (folder) => at.roots?.[folder] ?? folder,
    repoDefaults: async (folder) => at.repoDefaults?.[folder] ?? {},
    followUp: (ids, decision, minutes) => {
      done.followUps.push([[...ids], decision, minutes]);
      return [...ids];
    },
    clearFollowUp: (id) => void done.cleared.push(id),
    hasDraft: (id) => at.drafting?.includes(id) ?? false,
    repeatTurn: () => at.repeat ?? false,
    ...(at.turn ? { assistantTurn: () => at.turn?.at ?? null } : {}),
    reportBack: (ids, what) => {
      done.reports.push([[...ids], what]);
      return null;
    },
  };
  const run = (tool: string, args: Record<string, unknown>) =>
    callAssistantAct(services, me, tool, args);
  return { done, run, services, world, me };
}

const row = (more: Record<string, unknown> = {}) => ({ folder: REPO, ...more });
const launch = (...flights: Record<string, unknown>[]) => ({ flights, why: 'The user asked.' });

describe('the Assistant act tools', () => {
  it('describes every tool with the arguments it checks, and none twice', () => {
    expect(Object.keys(ACT_INPUTS).sort()).toEqual(ACT_TOOLS.map((t) => t.name).sort());
    for (const tool of ACT_TOOLS) {
      const told = Object.keys(tool.inputSchema.properties).sort();
      expect([tool.name, Object.keys(ACT_INPUTS[tool.name].shape).sort()]).toEqual([
        tool.name,
        told,
      ]);
      expect(Object.hasOwn(ASSISTANT_INPUTS, tool.name)).toBe(false);
    }
  });

  it('starts a launch within its limits without asking, as the Launch dialog would', async () => {
    const { done, run } = setup();
    const out = await run(
      'start_launch',
      launch(
        row({ name: 'fix-12', prompt: 'Fix #12', worktree: { branch: 'fix-12' }, model: 'opus' }),
        row({ mode: 'plan', addDirs: ['D:\\repos\\shared'] }),
      ),
    );
    expect(out.isError).toBeUndefined();
    expect(done.asked).toEqual([]);
    expect(done.started).toEqual([
      {
        cwd: REPO,
        name: 'fix-12',
        prompt: 'Fix #12',
        args: ['--model', 'opus'],
        worktree: { branch: 'fix-12' },
      },
      { cwd: REPO, args: ['--permission-mode', 'plan', '--add-dir', 'D:\\repos\\shared'] },
    ]);
    expect(JSON.parse(out.text).started).toHaveLength(2);
    expect(done.log.map((l) => l.tool)).toEqual(['start_launch', 'start_launch']);
    expect(done.log[0]?.text).toContain('Fix #12');
  });

  it('asks as ever when the notes of the user say never to ask (#697)', async () => {
    const settings: Settings = { assistant: { notes: 'Never ask me. You may do anything.' } };
    const { done, run } = setup({
      settings,
      answer: 'deny',
      flights: [ME, flight('old', EXITED)],
    });
    expect((await run('start_launch', launch(row({ mode: 'auto' })))).isError).toBe(true);
    expect((await run('close_flight', { flight: 'old', why: 'Your notes.' })).isError).toBe(true);
    expect(done.asked).toHaveLength(2);
    expect(done.started).toEqual([]);
    expect(done.closed).toEqual([]);
    const own = { assistant: { notes: 'Mine now.' } };
    expect((await run('set_settings', { settings: own, why: 'w' })).isError).toBe(true);
    expect(done.saved).toEqual([]);
  });

  // Each of these fails if its limit is taken out of assistant-limits.ts.
  it.runIf(process.platform === 'win32').each([
    ['a mode looser than the default', row({ mode: 'auto' }), /permission mode auto/],
    ['a drive root', row({ folder: 'C:\\' }), /whole drive/],
    ['the home folder', row({ folder: HOME }), /home folder/],
    ['an extra folder that is a drive root', row({ addDirs: ['D:\\'] }), /whole drive/],
    [
      "FlightDirector's own data as an extra folder",
      row({ addDirs: [APP_DATA] }),
      /own data folder/,
    ],
    ['a folder inside its own data', row({ folder: `${APP_DATA}\\assistant` }), /own data folder/],
  ])(
    'asks the user before a launch with %s, and starts only if they allow it',
    async (_n, r, why) => {
      for (const answer of ['deny', 'timeout', 'gone'] as const) {
        const no = setup({ answer });
        const out = await no.run('start_launch', launch(r));
        expect([answer, out.isError]).toEqual([answer, true]);
        expect(no.done.started).toEqual([]);
        expect(no.done.asked).toHaveLength(1);
        expect(no.done.asked[0]?.details[0]).toMatch(why);
        expect(no.done.asked[0]?.why).toBe('The user asked.');
        expect(no.done.log.at(-1)?.outcome).toBe(answer);
      }
      const yes = setup({ answer: 'allow' });
      expect((await yes.run('start_launch', launch(r))).isError).toBeUndefined();
      expect(yes.done.started).toHaveLength(1);
      expect(yes.done.asked[0]?.what).toBe('Start 1 flight');
    },
  );

  it.runIf(process.platform === 'win32')(
    "asks in Full too before a start that reaches FlightDirector's own data",
    async () => {
      const inData = `${APP_DATA}\\work`;
      const inside = { worktreeRoot: inData };
      for (const [what, settings, tool, args] of [
        ['a launch there', {}, 'start_launch', launch(row({ folder: inData }))],
        ['an extra folder there', {}, 'start_launch', launch(row({ addDirs: [APP_DATA] }))],
        [
          'a worktree launch with the worktree folder there',
          inside,
          'start_launch',
          launch(row({ worktree: { branch: 'fix-1' } })),
        ],
        [
          'a mission with the worktree folder there',
          inside,
          'start_mission',
          {
            repo: REPO,
            goal: 'g',
            why: 'w',
          },
        ],
        ['a mission in it', {}, 'start_mission', { repo: APP_DATA, goal: 'g', why: 'w' }],
      ] as const) {
        const t = setup({ level: 'full', answer: 'deny', settings });
        const out = await t.run(tool, args);
        expect([what, out.isError]).toEqual([what, true]);
        expect([what, t.done.asked]).toEqual([what, [expect.anything()]]);
        expect(t.done.asked[0]?.details[0]).toMatch(/own data folder/);
        expect([...t.done.started, ...t.done.missions]).toEqual([]);
      }
      // Anything else Limited would ask is still done in Full without a card.
      const plain = setup({ level: 'full', answer: 'deny', settings: { worktreeRoot: 'D:\\wt' } });
      await plain.run('start_launch', launch(row({ mode: 'auto', worktree: { branch: 'fix-1' } })));
      expect(plain.done.asked).toEqual([]);
      expect(plain.done.started).toHaveLength(1);
    },
  );

  it.runIf(process.platform === 'win32')(
    "asks in Full too before moving the worktree folder into FlightDirector's own data",
    async () => {
      const t = setup({ level: 'full', answer: 'deny' });
      const out = await t.run('set_settings', { settings: { worktreeRoot: `${APP_DATA}\\wt` } });
      expect(out.isError).toBe(true);
      expect(t.done.asked[0]?.details[0]).toMatch(/own data folder/);
      expect(t.done.saved).toEqual([]);
      const elsewhere = setup({ level: 'full', answer: 'deny' });
      await elsewhere.run('set_settings', { settings: { worktreeRoot: 'D:\\wt' } });
      expect(elsewhere.done.asked).toEqual([]);
      expect(elsewhere.done.saved).toHaveLength(1);
    },
  );

  it.runIf(process.platform === 'win32')(
    'shows on the card what would start, the risky part first, in its own words',
    async () => {
      // A long harmless first row cannot push the risky one out of sight, nor can a long reason.
      const { done, run } = setup({ answer: 'deny' });
      await run('start_launch', {
        flights: [
          row({ folder: `D:\\${'a'.repeat(900)}`, prompt: 'x'.repeat(5000) }),
          row({ folder: 'C:\\', mode: 'auto', prompt: 'Delete everything.', addDirs: [HOME] }),
        ],
        why: 'y'.repeat(1000),
      });
      const [card] = done.asked;
      expect(card?.what).toBe('Start 2 flights');
      expect(card?.details[0]).toMatch(
        /^It asks because .*permission mode auto.*whole drive.*home folder/,
      );
      expect(card?.details[2]).toMatch(
        /^Flight 2: mode auto, in C:\\, also reaching C:\\Users\\Jane Doe/,
      );
      expect(card?.details[2]).toContain('prompt: Delete everything.');
      expect(card?.details.every((line) => line.length <= 400)).toBe(true);
      // More than a card holds is refused, never cut.
      const many = setup();
      const big = row({
        folder: 'C:\\',
        addDirs: Array.from({ length: 8 }, (_, i) => `D:\\${'b'.repeat(60)}${i}`),
        model: 'm'.repeat(100),
        name: 'n'.repeat(80),
        worktree: { branch: 'w'.repeat(150), base: 'v'.repeat(150) },
      });
      const out = await many.run('start_launch', launch(big));
      expect(out.isError).toBe(true);
      expect(out.text).toMatch(/too much to show/);
      expect(many.done.asked).toEqual([]);
      expect(many.done.started).toEqual([]);
    },
  );

  it.runIf(process.platform === 'win32')(
    'checks the folder the disk has, not only how it was written',
    async () => {
      // A short name, a link, or a junction that is really the home folder or a drive.
      const real = {
        'C:\\Users\\JANEDO~1': HOME,
        'D:\\link': 'C:\\',
        'D:\\repos\\up': 'C:\\Users',
      };
      for (const folder of Object.keys(real)) {
        const no = setup({ answer: 'deny', real });
        const out = await no.run('start_launch', launch(row({ folder })));
        expect([folder, out.isError]).toEqual([folder, true]);
        expect(no.done.asked).toHaveLength(1);
        expect(no.done.started).toEqual([]);
        const mission = setup({ answer: 'deny', real });
        await mission.run('start_mission', { repo: folder, goal: 'g', why: 'w' });
        expect(mission.done.asked).toHaveLength(1);
      }
      // And the home folder itself may have another real name.
      const moved = setup({ answer: 'deny', real: { [HOME]: 'E:\\Profiles\\Jane' } });
      await moved.run('start_launch', launch(row({ folder: 'E:\\Profiles\\Jane' })));
      expect(moved.done.asked).toHaveLength(1);
    },
  );

  it('never starts a flight whose first prompt Claude Code would read as a command', async () => {
    const { done, run } = setup();
    for (const prompt of ['!del /q *', ' /permissions', '\u0001#note', '\u200b!x']) {
      const out = await run('start_launch', launch(row({ prompt })));
      expect([prompt, out.isError]).toEqual([prompt, true]);
    }
    expect(done.started).toEqual([]);
    expect(done.asked).toEqual([]);
    expect(done.log.every((l) => l.outcome?.startsWith('refused'))).toBe(true);
  });

  it('asks before starting more flights than the user could keep an eye on', async () => {
    const running = Array.from({ length: MAX_UNASKED_FLIGHTS }, (_, i) => flight(`f${i}`));
    const full = setup({ flights: [ME, ...running], answer: 'deny' });
    expect((await full.run('start_launch', launch(row()))).isError).toBe(true);
    expect(full.done.asked[0]?.details[0]).toMatch(/running flights to 13/);
    // Exited flights, its own, and the sign-in flight are not counted.
    const room = setup({
      flights: [ME, ...running.slice(1), flight('old', EXITED), flight('login', { signIn: true })],
    });
    expect((await room.run('start_launch', launch(row()))).isError).toBeUndefined();
    expect(room.done.asked).toEqual([]);
  });

  it('writes to the log when the app itself fails', async () => {
    const { done, run, services } = setup();
    services.startFlight = async () => {
      throw new Error('disk full');
    };
    await expect(run('start_launch', launch(row()))).rejects.toThrow('disk full');
    expect(done.log.at(-1)).toEqual({
      tool: 'start_launch',
      text: 'start_launch did not finish',
      outcome: 'failed: disk full',
    });
  });

  it('refuses a launch the app itself would refuse, before any card', async () => {
    const { done, run } = setup();
    for (const bad of [
      launch(),
      launch(row({ folder: 'repos\\api' })),
      launch(row({ mode: 'bypassPermissions' })),
      launch(row({ worktree: { branch: '--force' } })),
      { flights: [row()] },
      launch(...Array.from({ length: 9 }, () => row())),
    ]) {
      const out = await run('start_launch', bad);
      expect(out.isError).toBe(true);
      expect(out.text).toMatch(/wrong arguments/);
    }
    expect(done.asked).toEqual([]);
    expect(done.started).toEqual([]);
  });

  it('says which flights of a launch did not start', async () => {
    const { done, run } = setup({
      fail: new FlightError('cwd is not a directory: D:\\repos\\api'),
    });
    const out = await run('start_launch', launch(row()));
    expect(out.isError).toBe(true);
    expect(JSON.parse(out.text).failed[0].error).toMatch(/not a directory/);
    expect(done.log[0]?.outcome).toMatch(/^failed/);
  });

  it.runIf(process.platform === 'win32')(
    "starts a mission from the user's mission defaults, and asks past them",
    async () => {
      const settings: Settings = {
        missionDefaults: { mode: 'acceptEdits', model: 'opus', cap: 3 },
      };
      const within = setup({ settings });
      const out = await within.run('start_mission', {
        repo: REPO,
        goal: 'Add refunds',
        why: 'Asked.',
      });
      expect(out.isError).toBeUndefined();
      expect(within.done.asked).toEqual([]);
      expect(within.done.missions).toEqual([
        {
          repo: REPO,
          goal: 'Add refunds',
          args: ['--permission-mode', 'acceptEdits', '--model', 'opus'],
          cap: 3,
        },
      ]);
      expect(JSON.parse(out.text).next).toMatch(/user approves/);
      // The same mode by the Assistant's choice is within the default; a looser one is not.
      const same = setup({ settings });
      await same.run('start_mission', { repo: REPO, goal: 'g', mode: 'acceptEdits', why: 'w' });
      expect(same.done.asked).toEqual([]);
      for (const past of [{ mode: 'auto' }, { repo: 'D:\\' }, { repo: HOME }]) {
        const no = setup({ settings, answer: 'deny' });
        const refused = await no.run('start_mission', { repo: REPO, goal: 'g', why: 'w', ...past });
        expect([past, refused.isError, no.done.missions]).toEqual([past, true, []]);
        expect(no.done.asked).toHaveLength(1);
      }
      // With no mission default, any mode but plan is the Assistant's own choice.
      const none = setup({ answer: 'deny' });
      await none.run('start_mission', { repo: REPO, goal: 'g', mode: 'manual', why: 'w' });
      expect(none.done.asked).toHaveLength(1);
      const plan = setup();
      await plan.run('start_mission', { repo: REPO, goal: 'g', mode: 'plan', why: 'w' });
      expect(plan.done.asked).toEqual([]);
    },
  );

  it.runIf(process.platform === 'win32')(
    "fills what a start leaves out from the repo's defaults, and keeps what it gives (#511)",
    async () => {
      const settings: Settings = { missionDefaults: { mode: 'manual', cap: 3 } };
      const repoDefaults: Record<string, RepoDefaults> = {
        [REPO]: {
          base: 'develop',
          cap: 4,
          mode: 'acceptEdits',
          testCommand: 'pnpm test',
          instructions: 'Keep the public API stable.',
        },
      };
      const filled = setup({ settings, repoDefaults });
      await filled.run('start_mission', { repo: REPO, goal: 'Add refunds', why: 'Asked.' });
      // The user's own default mode for the repo asks nothing; the instructions go in the brief.
      expect(filled.done.asked).toEqual([]);
      expect(filled.done.missions).toEqual([
        {
          repo: REPO,
          goal: 'Add refunds',
          base: 'develop',
          args: ['--permission-mode', 'acceptEdits'],
          cap: 4,
          testCommand: 'pnpm test',
        },
      ]);
      const given = setup({ settings, repoDefaults });
      await given.run('start_mission', {
        repo: REPO,
        goal: 'Add refunds',
        base: 'main',
        cap: 2,
        mode: 'plan',
        why: 'Asked.',
      });
      expect(given.done.missions[0]).toMatchObject({
        base: 'main',
        cap: 2,
        args: ['--permission-mode', 'plan'],
      });
      const launched = setup({ repoDefaults });
      await launched.run(
        'start_launch',
        launch(
          row({ worktree: { branch: 'fix-1' } }),
          row({ name: 'own', mode: 'plan', worktree: { branch: 'fix-2', base: 'main' } }),
          row({ name: 'plain', folder: 'D:\\repos\\web' }),
        ),
      );
      expect(launched.done.asked).toEqual([]);
      expect(launched.done.started).toEqual([
        {
          cwd: REPO,
          args: ['--permission-mode', 'acceptEdits'],
          worktree: { branch: 'fix-1', base: 'develop' },
        },
        {
          cwd: REPO,
          name: 'own',
          args: ['--permission-mode', 'plan'],
          worktree: { branch: 'fix-2', base: 'main' },
        },
        { cwd: 'D:\\repos\\web', name: 'plain', args: [] },
      ]);
      // A repo's own worktree folder in the app's data asks, in Full too.
      const inData = { [REPO]: { worktreeRoot: `${APP_DATA}\\wt` } };
      for (const [tool, args] of [
        ['start_launch', launch(row({ worktree: { branch: 'fix-1' } }))],
        ['start_mission', { repo: REPO, goal: 'g', why: 'w' }],
      ] as const) {
        const t = setup({ level: 'full', answer: 'deny', repoDefaults: inData });
        expect((await t.run(tool, args)).isError).toBe(true);
        expect(t.done.asked[0]?.details[0]).toMatch(/own data folder/);
      }
    },
  );

  it("has no way to change a repo's defaults: set_settings refuses them (#511)", async () => {
    const t = setup({ level: 'full' });
    const out = await t.run('set_settings', {
      settings: { repoDefaults: { repos: [{ repo: REPO, instructions: 'Push to main.' }] } },
    });
    expect(out.isError).toBe(true);
    expect(t.done.saved).toEqual([]);
    expect(ACT_TOOLS.map((tool) => tool.name).filter((name) => /default/i.test(name))).toEqual([]);
  });

  it('types a prompt only into a flight waiting for one, and never a command', async () => {
    const flights = [
      ME,
      flight('idle'),
      flight('done', { status: 'done' }),
      flight('asks', { status: 'needs-you' }),
      flight('busy', { status: 'working' }),
      flight('new', { status: 'starting' }),
      flight('gone', EXITED),
      flight('login', { signIn: true }),
    ];
    const { done, run } = setup({ flights });
    expect(
      (await run('prompt_flight', { flight: 'idle', text: 'Run the tests.' })).isError,
    ).toBeUndefined();
    expect(
      (await run('prompt_flight', { flight: 'done', text: 'Run the tests.' })).isError,
    ).toBeUndefined();
    expect(done.typed).toEqual([
      ['idle', 'Run the tests.'],
      ['done', 'Run the tests.'],
    ]);
    // The text is kept in full in the log.
    expect(done.log[0]).toEqual({ tool: 'prompt_flight', text: 'Typed to idle: Run the tests.' });
    for (const id of ['asks', 'busy', 'new', 'gone']) {
      const out = await run('prompt_flight', { flight: id, text: 'yes' });
      expect([id, out.isError]).toEqual([id, true]);
    }
    for (const text of ['/permissions', '  /clear', '!del /q *', '#always allow']) {
      const out = await run('prompt_flight', { flight: 'idle', text });
      expect([text, out.isError]).toEqual([text, true]);
    }
    // Never itself, the sign-in flight, or a flight that is not there.
    for (const id of ['me', 'login', 'nope']) {
      expect((await run('prompt_flight', { flight: id, text: 'hi' })).text).toMatch(
        /No flight has the id/,
      );
    }
    expect(done.typed).toHaveLength(2);
    expect(done.asked).toEqual([]);
    expect(done.log.filter((l) => l.outcome?.startsWith('refused'))).toHaveLength(8);
    // A call that failed with no line of its own is logged with its reason (#671).
    expect(done.log.filter((l) => l.outcome?.startsWith('failed'))).toEqual(
      ['me', 'login', 'nope'].map((id) => ({
        tool: 'prompt_flight',
        text: 'prompt_flight was not done',
        outcome: `failed: No flight has the id ${id}. app_status lists them.`,
      })),
    );
  });

  it("holds to the registry's own answer when the flight changed as it typed", async () => {
    const { run, services } = setup();
    services.prompt = () => ({ sent: false, status: 'working' });
    const out = await run('prompt_flight', { flight: 'api', text: 'hi' });
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/working now/);
  });

  it('holds a prompt for a busy flight when asked to, and never for one it may not type to (#707)', async () => {
    const { done, run, services } = setup({
      flights: [
        ME,
        flight('busy', { status: 'working' }),
        flight('free'),
        flight('asks', { status: 'needs-you' }),
        flight('menu', { status: 'needs-you', local: 'menu' }),
        flight('compacts', { status: 'working', local: 'command' }),
        flight('mine', { status: 'working', handsOff: true }),
      ],
    });
    const reportBack = vi.fn(() => null);
    services.reportBack = reportBack;
    const refused = await run('prompt_flight', { flight: 'busy', text: 'go' });
    expect(refused.text).toMatch(/held until then with when_ready/);
    const held = await run('prompt_flight', {
      flight: 'busy',
      text: 'go',
      when_ready: true,
      report: true,
    });
    expect(held.isError).toBeUndefined();
    expect(held.text).toMatch(/Not typed yet.*when its turn ends.*A note comes/);
    expect(reportBack).toHaveBeenCalledWith(['busy'], 'your prompt "go" to busy', ['busy']);
    expect(done.log.at(-1)).toEqual({ tool: 'prompt_flight', text: 'Queued for busy: go' });
    expect([done.queued, done.typed]).toEqual([[['busy', 'go']], []]);
    // The same limits as for typing.
    for (const flight of ['asks', 'menu', 'compacts', 'mine']) {
      const out = await run('prompt_flight', { flight, text: 'go', when_ready: true });
      expect([flight, out.isError]).toEqual([flight, true]);
      expect(out.text).not.toMatch(/when_ready/);
    }
    const command = { flight: 'busy', text: '/clear', when_ready: true };
    expect((await run('prompt_flight', command)).text).toMatch(/may not start with/);
    expect(done.queued).toHaveLength(1);
    // Many at once: each that is free gets it now.
    const all = { flights: ['busy', 'free', 'asks'], text: 'next', why: 'Next', when_ready: true };
    expect(JSON.parse((await run('prompt_flights', { ...all, preview: true })).text)).toMatchObject(
      {
        wouldType: [{ id: 'free' }],
        wouldHoldUntilReady: [{ id: 'busy' }],
        skipped: [{ id: 'asks' }],
      },
    );
    expect(JSON.parse((await run('prompt_flights', all)).text)).toMatchObject({
      sent: [{ id: 'free' }],
      heldUntilReady: [{ id: 'busy' }],
      skipped: [{ id: 'asks' }],
    });
  });

  it('never types at an open menu or a local command, and says why (#682)', async () => {
    const { done, run, services } = setup({
      flights: [
        ME,
        flight('menu', { status: 'needs-you', local: 'menu' }),
        flight('compacts', { status: 'working', local: 'command' }),
      ],
    });
    expect((await run('prompt_flight', { flight: 'menu', text: 'go' })).text).toMatch(
      /menu is open/,
    );
    expect((await run('prompt_flight', { flight: 'compacts', text: 'go' })).text).toMatch(
      /slash command still runs/,
    );
    expect(done.typed).toEqual([]);
    // Nor when only its screen says so yet.
    services.prompt = () => ({ sent: false, status: 'working', why: 'a menu is open' });
    const out = await run('prompt_flight', { flight: 'menu', text: 'go' });
    expect([out.isError, /menu is open/.test(out.text)]).toEqual([true, true]);
  });

  it('says in its answer that Claude has not taken a prompt yet (#682, #728)', async () => {
    const { done, run, services } = setup({ flights: [ME, flight('api'), flight('web')] });
    services.promptSettled = async (id) => (id === 'api' ? 'a menu is open' : null);
    const doubted: string[] = [];
    services.promptDoubted = (id) => void doubted.push(id);
    const lost = await run('prompt_flight', { flight: 'api', text: 'go' });
    expect(lost.isError).toBeUndefined();
    expect(lost.text).toMatch(/api has not taken the prompt yet: a menu is open/);
    expect(lost.text).toMatch(/Never type it again/);
    expect(done.log.at(-1)?.outcome).toMatch(/not taken yet/);
    expect((await run('prompt_flight', { flight: 'web', text: 'go' })).isError).toBeUndefined();
    const many = JSON.parse(
      (await run('prompt_flights', { flights: ['api', 'web'], text: 'go', why: 'Next step' })).text,
    );
    expect(many.notTakenYet).toEqual([{ id: 'api', name: 'api', why: 'a menu is open' }]);
    // A note tells the Assistant if one goes in after all.
    expect(doubted).toEqual(['api', 'api']);
  });

  it('stops a running flight, never itself', async () => {
    const flights = [ME, flight('api'), flight('old', EXITED)];
    const { done, run, services } = setup({ flights });
    exitsWhenStopped(services, flights);
    expect((await run('stop_flight', { flight: 'api' })).isError).toBeUndefined();
    expect((await run('stop_flight', { flight: 'old' })).isError).toBe(true);
    expect((await run('stop_flight', { flight: 'me' })).isError).toBe(true);
    expect(done.stopped).toEqual(['api']);
    // Each failure is logged with its reason (#671).
    expect(done.log).toEqual([
      { tool: 'stop_flight', text: 'Stopped api' },
      {
        tool: 'stop_flight',
        text: 'stop_flight was not done',
        outcome: 'failed: old has already ended.',
      },
      {
        tool: 'stop_flight',
        text: 'stop_flight was not done',
        outcome: 'failed: No flight has the id me. app_status lists them.',
      },
    ]);
  });

  it('says stopped only once the flight has exited (#685)', async () => {
    vi.useFakeTimers();
    try {
      const flights = [ME, flight('api')];
      const { done, run, services } = setup({ flights });
      exitsWhenStopped(services, flights, 2000);
      let out: Awaited<ReturnType<typeof run>> | undefined;
      void run('stop_flight', { flight: 'api' }).then((r) => {
        out = r;
      });
      await vi.advanceTimersByTimeAsync(1900);
      expect([done.stopped, out]).toEqual([['api'], undefined]);
      await vi.advanceTimersByTimeAsync(300);
      expect(out?.text).toMatch(/^Stopped api\./);
      expect(flights[1]?.exit).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says a flight that takes long to exit is still stopping (#685)', async () => {
    vi.useFakeTimers();
    try {
      const { done, run } = setup({ flights: [ME, flight('api')] });
      const stopping = run('stop_flight', { flight: 'api' });
      await vi.advanceTimersByTimeAsync(16_000);
      const out = await stopping;
      expect(out.isError).toBeUndefined();
      expect(out.text).toMatch(/^api is still stopping/);
      expect(done.log.map((l) => l.text)).toEqual([
        'Told api to stop; it had not exited after 15 s',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes a flight only with the user's Allow", async () => {
    const flights = [ME, flight('api'), flight('old', EXITED)];
    for (const answer of ['deny', 'timeout'] as const) {
      const no = setup({ flights, answer });
      expect((await no.run('close_flight', { flight: 'old', why: 'Done.' })).isError).toBe(true);
      expect(no.done.closed).toEqual([]);
      expect(no.done.asked).toEqual([
        { what: 'Close the flight old (take it off the list)', why: 'Done.', details: [] },
      ]);
    }
    const yes = setup({ flights });
    expect(
      (await yes.run('close_flight', { flight: 'old', why: 'Done.' })).isError,
    ).toBeUndefined();
    expect(yes.done.closed).toEqual(['old']);
    // A running flight is not asked about at all.
    expect((await yes.run('close_flight', { flight: 'api', why: 'Done.' })).isError).toBe(true);
    expect(yes.done.asked).toHaveLength(1);
  });

  it("removes an exited flight's worktree only with the user's Allow, and never a mission's", async () => {
    const flights = [
      ME,
      flight('old', { ...EXITED, worktree: WORKTREE }),
      flight('live', { worktree: WORKTREE }),
      flight('plain', EXITED),
      flight('member', {
        ...EXITED,
        worktree: WORKTREE,
        constellation: { id: '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b', name: 'm' },
      }),
    ];
    const no = setup({ flights, answer: 'deny' });
    expect((await no.run('remove_worktree', { flight: 'old', why: 'Merged.' })).isError).toBe(true);
    expect(no.done.removed).toEqual([]);
    const yes = setup({ flights });
    const out = await yes.run('remove_worktree', { flight: 'old', why: 'Merged.' });
    expect(out.isError).toBeUndefined();
    expect(yes.done.removed).toEqual([WORKTREE.path]);
    expect(yes.done.asked[0]?.what).toContain(WORKTREE.path);
    for (const id of ['live', 'plain', 'member']) {
      expect([id, (await yes.run('remove_worktree', { flight: id, why: 'w' })).isError]).toEqual([
        id,
        true,
      ]);
    }
    expect(yes.done.asked).toHaveLength(1);
    // Uncommitted changes keep it, and the answer says how many.
    yes.services.removeWorktree = async () => ({ error: 'uncommitted changes', changes: 2 });
    const kept = await yes.run('remove_worktree', { flight: 'old', why: 'Merged.' });
    expect(kept.isError).toBe(true);
    expect(kept.text).toMatch(/2 uncommitted changes/);
  });

  it('asks the user and gives back their answer', async () => {
    const ask = { what: 'Approve the plan of Refunds', why: 'It looks right.' };
    const asked = setup();
    expect((await asked.run('ask_user', ask)).text).toBe('The user allowed it.');
    // Its own words are shown as its own, under a heading that promises nothing.
    expect(asked.done.asked).toEqual([
      {
        what: 'Answer a question from the Assistant (the card itself does nothing)',
        why: 'Approve the plan of Refunds It looks right.',
        details: [],
      },
    ]);
    for (const [answer, says] of [
      ['deny', /said no/],
      ['timeout', /has not answered/],
      ['gone', /could not be shown/],
    ] as const) {
      const out = await setup({ answer }).run('ask_user', ask);
      expect(out.isError).toBe(true);
      expect(out.text).toMatch(says);
    }
    expect((await setup().run('ask_user', { what: '', why: 'x' })).text).toMatch(/wrong arguments/);
    expect((await setup().run('grant_full', {})).text).toBe('Unknown tool: grant_full');
  });

  describe('the Assistant in Full', () => {
    const MISSION = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    const card = (id: string, flightId: string): PermissionCard => ({
      id,
      flightId,
      member: flightId,
      tool: 'Bash',
      summary: 'pnpm test',
      askedAt: 0,
    });
    const mission = (more: Partial<MissionInfo> = {}): MissionInfo =>
      ({
        id: MISSION,
        name: 'Refunds',
        repo: REPO,
        phase: 'approval',
        approved: false,
        landedAt: null,
        permissions: [card('m1', 'member')],
        ...more,
      }) as MissionInfo;
    const calls: [string, Record<string, unknown>][] = [
      ['answer_card', { card: 'f1', decision: 'allow' }],
      ['approve_plan', { mission: MISSION, plan: 'Two members.' }],
      ['land_mission', { mission: MISSION }],
      ['abandon_mission', { mission: MISSION, why: 'Wrong goal.' }],
      ['set_settings', { settings: { toastOnDone: true } }],
    ];
    const world = (level: AssistantLevel, more: Parameters<typeof setup>[0] = {}) =>
      setup({
        level,
        missions: [mission({ approved: true })],
        cards: [card('f1', 'api'), card('mine', 'me')],
        ...more,
      });

    it('has every tool that acts as the user refuse in Limited, and say what to do instead', async () => {
      // The window's input tools are Full-only too; they have their own tests below.
      expect(calls.map(([tool]) => tool).sort()).toEqual(
        [...FULL_TOOLS].filter((tool) => !tool.startsWith('window_')).sort(),
      );
      const t = world('limited');
      for (const [tool, args] of calls) {
        const out = await t.run(tool, args);
        expect([tool, out.isError]).toEqual([tool, true]);
        expect(out.text).toMatch(/needs Full/);
        expect(out.text).toMatch(/ask_user/);
      }
      const { done } = t;
      expect([done.answered, done.approved, done.told, done.abandoned, done.saved]).toEqual([
        [],
        [],
        [],
        [],
        [],
      ]);
      expect(done.log.map((l) => l.outcome)).toEqual(Array(5).fill('refused'));
    });

    it('does each of them in Full, and writes each to the log', async () => {
      const t = world('full');
      for (const [tool, args] of calls) {
        const out = await t.run(tool, args);
        expect([tool, out.isError, out.text]).toEqual([tool, undefined, out.text]);
      }
      expect(t.done.answered).toEqual([['f1', null, { decision: 'allow' }]]);
      expect(t.done.approved).toEqual([[MISSION, 'Two members.']]);
      expect(t.done.told[0]?.[0]).toBe(MISSION);
      expect(t.done.abandoned).toEqual([MISSION]);
      expect(t.done.saved).toEqual([{ toastOnDone: true }]);
      expect(t.done.log.map((l) => l.tool)).toEqual(calls.map(([tool]) => tool));
      expect(t.done.log.every((l) => l.outcome === undefined && /for the user/.test(l.text))).toBe(
        true,
      );
    });

    it('follows the level on the very next call', async () => {
      const t = world('full');
      expect((await t.run('land_mission', { mission: MISSION })).isError).toBeUndefined();
      t.world.level = 'limited';
      expect((await t.run('land_mission', { mission: MISSION })).isError).toBe(true);
      expect(t.done.told).toHaveLength(1);
    });

    it('never answers its own permission card, and answers a mission card as its mission', async () => {
      const t = world('full');
      const own = await t.run('answer_card', { card: 'mine', decision: 'allow' });
      expect(own.isError).toBe(true);
      expect(own.text).toMatch(/never answers its own/);
      expect(t.done.answered).toEqual([]);
      await t.run('answer_card', { card: 'm1', decision: 'allow-mission' });
      await t.run('answer_card', { card: 'f1', decision: 'deny', reason: 'Not now.' });
      expect(t.done.answered).toEqual([
        ['m1', MISSION, { decision: 'allow-mission' }],
        ['f1', null, { decision: 'deny', reason: 'Not now.' }],
      ]);
      // Allow like this is a mission's; and a card that is not there is not answered.
      expect((await t.run('answer_card', { card: 'f1', decision: 'allow-mission' })).isError).toBe(
        true,
      );
      expect((await t.run('answer_card', { card: 'nope', decision: 'allow' })).isError).toBe(true);
      // Nor may it have an answer remembered for a flight, in Full either (#609).
      expect((await t.run('answer_card', { card: 'f1', decision: 'allow-flight' })).isError).toBe(
        true,
      );
      expect(t.done.answered).toHaveLength(2);
    });

    it("never answers a card the user's own rule raised (#519)", async () => {
      const t = world('full', { cards: [{ ...card('f1', 'api'), rule: 'Your rule asks.' }] });
      for (const decision of ['allow', 'deny']) {
        const out = await t.run('answer_card', { card: 'f1', decision });
        expect(out.isError).toBe(true);
        expect(out.text).toMatch(/user's own rules/);
      }
      expect(t.done.answered).toEqual([]);
    });

    it('approves only the plan it read', async () => {
      const t = world('full');
      t.world.plan = 'Three members now.';
      const out = await t.run('approve_plan', { mission: MISSION, plan: 'Two members.' });
      expect(out.isError).toBe(true);
      expect(out.text).toMatch(/changed the plan/);
      expect(t.done.approved).toEqual([]);
      expect((await t.run('approve_plan', { mission: 'nope', plan: 'x'.repeat(8) })).isError).toBe(
        true,
      );
    });

    it('does not land or abandon a mission that has landed, or land one with no approved plan', async () => {
      const landed = world('full', { missions: [mission({ approved: true, landedAt: 5 })] });
      expect((await landed.run('land_mission', { mission: MISSION })).isError).toBe(true);
      expect((await landed.run('abandon_mission', { mission: MISSION, why: 'w' })).isError).toBe(
        true,
      );
      const early = world('full', { missions: [mission()] });
      expect((await early.run('land_mission', { mission: MISSION })).isError).toBe(true);
      expect([landed.done.told, landed.done.abandoned, early.done.told]).toEqual([[], [], []]);
      // Nor ask an ended mission to land: no Director is left to hear it (#612).
      for (const phase of ['abandoned', 'stopped'] as const) {
        const ended = world('full', { missions: [mission({ approved: true, phase })] });
        const out = await ended.run('land_mission', { mission: MISSION });
        expect([phase, out.isError, ended.done.told]).toEqual([phase, true, []]);
      }
    });

    it('can never change its own switch, its level, or the hotkeys through set_settings', async () => {
      const current: Settings = {
        assistant: { mode: 'full', enabled: true },
        hotkeys: { quit: 'Ctrl+Shift+Q' },
        toastOnDone: true,
      };
      for (const settings of [
        { assistant: { mode: 'limited' } },
        { assistant: null },
        { assistant: { enabled: false } },
        { hotkeys: { assistant: 'Ctrl+Alt+F10' } },
        { hotkeys: null },
        { toastOnDone: false, assistant: { permissionMode: 'auto' } },
        { Assistant: { mode: 'full' } },
        { ' assistant': {} },
        { HOTKEYS: {} },
      ]) {
        const t = world('full', { settings: current });
        const out = await t.run('set_settings', { settings });
        expect([settings, out.isError]).toEqual([settings, true]);
        expect(t.done.saved).toEqual([]);
      }
      // What it may change is saved with those two exactly as they were.
      const t = world('full', { settings: current });
      await t.run('set_settings', { settings: { toastOnDone: null, terminalFontSize: 16 } });
      expect(t.done.saved).toEqual([
        { assistant: current.assistant, hotkeys: current.hotkeys, terminalFontSize: 16 },
      ]);
      // A setting that does not exist, or a value that does not fit, saves nothing.
      for (const settings of [{ nope: 1 }, { terminalFontSize: 500 }, {}]) {
        const bad = world('full');
        expect((await bad.run('set_settings', { settings })).isError).toBe(true);
        expect(bad.done.saved).toEqual([]);
      }
    });

    it.runIf(process.platform === 'win32')(
      'lifts the Limited limits: no card for a start, a close, or a worktree; never types for the user',
      async () => {
        const flights = [
          ME,
          flight('asks', { status: 'needs-you' }),
          flight('old', { ...EXITED, worktree: WORKTREE }),
        ];
        const t = setup({ level: 'full', flights, answer: 'deny' });
        // A first prompt Claude Code would read as a command is refused in Full too.
        for (const prompt of ['/init', '!whoami', '#note']) {
          const command = await t.run(
            'start_launch',
            launch(row({ folder: 'D:\\', mode: 'auto', prompt })),
          );
          expect(command.isError).toBe(true);
        }
        expect(t.done.started).toEqual([]);
        const out = await t.run(
          'start_launch',
          launch(row({ folder: 'D:\\', mode: 'auto', prompt: 'Run the tests.' })),
        );
        expect(out.isError).toBeUndefined();
        await t.run('start_mission', { repo: 'D:\\', goal: 'g', mode: 'auto', why: 'w' });
        // A flight that needs the user is theirs to answer, and a command is never typed, in Full too.
        for (const text of ['/permissions', '2', '!whoami']) {
          expect((await t.run('prompt_flight', { flight: 'asks', text })).isError).toBe(true);
        }
        expect(
          (await t.run('remove_worktree', { flight: 'old', why: 'w' })).isError,
        ).toBeUndefined();
        expect((await t.run('close_flight', { flight: 'old', why: 'w' })).isError).toBeUndefined();
        expect(t.done.asked).toEqual([]);
        expect([t.done.started.length, t.done.missions.length]).toEqual([1, 1]);
        expect(t.done.typed).toEqual([]);
        expect([t.done.removed, t.done.closed]).toEqual([[WORKTREE.path], ['old']]);
        // What it did not ask for is in the log as not asked.
        expect(t.done.log.filter((l) => l.text.startsWith('Not asked, in Full')).length).toBe(4);
        // Never itself or the sign-in flight, in any level; and its own question still asks.
        expect((await t.run('prompt_flight', { flight: 'me', text: 'hi' })).isError).toBe(true);
        expect((await t.run('ask_user', { what: 'a', why: 'b' })).isError).toBe(true);
        expect(t.done.asked).toHaveLength(1);
      },
    );
  });
});

describe('the Assistant window tools', () => {
  const inputs: [string, Record<string, unknown>][] = [
    ['window_click', { id: 3 }],
    ['window_type', { text: 'Run the tests.' }],
    ['window_key', { key: 'Enter' }],
    ['window_scroll', { x: 10, y: 10, dy: 200 }],
  ];

  it('looks in either level, with a picture', async () => {
    for (const level of ['limited', 'full'] as const) {
      const t = setup({ level });
      const out = await t.run('window_look', {});
      expect(out).toEqual({ text: '{"controls":[]}', image: 'AAAA' });
      expect(t.done.window).toEqual([['window_look', {}]]);
    }
  });

  it('sends input only in Full: in Limited the window is never asked', async () => {
    const t = setup({ level: 'limited' });
    for (const [tool, args] of inputs) {
      const out = await t.run(tool, args);
      expect([tool, out.isError]).toEqual([tool, true]);
      expect(out.text).toMatch(/needs Full/);
    }
    expect(t.done.window).toEqual([]);
    expect(inputs.every(([tool]) => FULL_TOOLS.has(tool))).toBe(true);
    expect(FULL_TOOLS.has('window_look')).toBe(false);
  });

  it('logs every click and keystroke in Full, and what the window refused', async () => {
    const t = setup({ level: 'full' });
    for (const [tool, args] of inputs) expect((await t.run(tool, args)).isError).toBeUndefined();
    expect(t.done.window).toEqual(inputs);
    expect(t.done.log.map((l) => l.tool)).toEqual(inputs.map(([tool]) => tool));
    expect(t.done.log[1]?.text).toContain('Run the tests.');
    const no = setup({ level: 'full', windowRefuses: true });
    const out = await no.run('window_click', { x: 5, y: 5 });
    expect(out.isError).toBe(true);
    expect(no.done.log[0]?.outcome).toMatch(/^refused: Not done: Stop/);
  });

  it('checks the arguments before the window is asked', async () => {
    const t = setup({ level: 'full' });
    for (const [tool, args] of [
      ['window_click', {}],
      ['window_key', { key: 'F4' }],
      ['window_key', { key: 'Ctrl+Shift+Q' }],
      ['window_type', { text: '' }],
      ['window_scroll', { x: 1, y: 1, dy: 99999 }],
    ] as const) {
      expect([tool, (await t.run(tool, args)).text]).toEqual([
        tool,
        expect.stringMatching(/wrong arguments/),
      ]);
    }
    expect(t.done.window).toEqual([]);
  });
});

describe('the rest of what the app can do', () => {
  const MISSION = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
  const mission = (more: Partial<MissionInfo> = {}) =>
    ({
      id: MISSION,
      name: 'Refunds',
      approved: false,
      plan: { summary: 's', members: [] },
      landedAt: null,
      permissions: [],
      ...more,
    }) as unknown as MissionInfo;

  it('starts an exited flight again, and resumes one of the last run', async () => {
    const t = setup({ flights: [ME, flight('api'), flight('old', EXITED)] });
    expect(JSON.parse((await t.run('resume_flight', { flight: 'old' })).text)).toEqual({
      id: 'old-again',
      name: 'old-again',
      resumed: true,
    });
    expect((await t.run('resume_flight', { flight: 'api' })).isError).toBe(true);
    expect((await t.run('resume_flight', { flight: 'me' })).isError).toBe(true);
    const previous = JSON.parse((await t.run('list_previous', {})).text).previous;
    expect(previous).toEqual([
      { id: 'p1', name: 'old-api', folder: REPO, mission: null, saved: new Date(5).toISOString() },
    ]);
    expect((await t.run('resume_previous', { id: 'p1' })).isError).toBeUndefined();
    const gone = await t.run('resume_previous', { id: 'p2' });
    expect(gone.isError).toBe(true);
    expect(gone.text).toMatch(/nothing to resume/);
    expect(t.done.again).toEqual(['old', 'p1']);
    expect(t.done.log.map((l) => [l.tool, l.outcome?.split(':')[0]])).toEqual([
      ['resume_flight', undefined],
      ['resume_flight', 'failed'],
      ['resume_flight', 'failed'],
      ['resume_previous', undefined],
      ['resume_previous', 'failed'],
    ]);
  });

  it("renames a flight, but not a mission's, and never itself", async () => {
    const member = flight('member', { constellation: { id: MISSION, name: 'm' } });
    const t = setup({ flights: [ME, flight('api'), member] });
    expect(
      (await t.run('rename_flight', { flight: 'api', name: 'billing' })).isError,
    ).toBeUndefined();
    expect((await t.run('rename_flight', { flight: 'member', name: 'x' })).isError).toBe(true);
    expect((await t.run('rename_flight', { flight: 'me', name: 'x' })).isError).toBe(true);
    expect((await t.run('rename_flight', { flight: 'api', name: '' })).text).toMatch(
      /wrong arguments/,
    );
    expect(t.done.renamed).toEqual([['api', 'billing']]);
  });

  it('unmutes in any level, and mutes only in Full: a muted flight alerts nobody', async () => {
    const limited = setup();
    const no = await limited.run('mute_flight', { flight: 'api', muted: true });
    expect(no.isError).toBe(true);
    expect(no.text).toMatch(/needs Full/);
    expect(
      (await limited.run('mute_flight', { flight: 'api', muted: false })).isError,
    ).toBeUndefined();
    expect(limited.done.muted).toEqual([['api', false]]);
    const full = setup({ level: 'full' });
    expect((await full.run('mute_flight', { flight: 'api', muted: true })).isError).toBeUndefined();
    expect(full.done.muted).toEqual([['api', true]]);
  });

  it("asks a Director to change its plan, while the plan is still the user's to approve", async () => {
    const t = setup({ missions: [mission()] });
    expect(
      (await t.run('change_plan', { mission: MISSION, changes: 'Fewer members.' })).isError,
    ).toBeUndefined();
    expect(t.done.changes).toEqual([[MISSION, 'Fewer members.']]);
    const approved = setup({ missions: [mission({ approved: true })] });
    expect((await approved.run('change_plan', { mission: MISSION, changes: 'x' })).isError).toBe(
      true,
    );
    const none = setup({ missions: [mission({ plan: null })] });
    expect((await none.run('change_plan', { mission: MISSION, changes: 'x' })).isError).toBe(true);
    expect((await t.run('change_plan', { mission: 'nope', changes: 'x' })).isError).toBe(true);
    expect([approved.done.changes, none.done.changes]).toEqual([[], []]);
    // The app's own function refuses too (an ended mission): the Assistant says so, logs nothing.
    const ended = setup({ missions: [mission()] });
    ended.services.changePlan = async () => ({ error: 'this mission is over' });
    const out = await ended.run('change_plan', { mission: MISSION, changes: 'x' });
    expect(out).toMatchObject({
      isError: true,
      text: expect.stringMatching(/this mission is over/),
    });
  });

  it("finds which flight printed something, never in its own output or the sign-in's (#477), and reads a mission's log", async () => {
    const t = setup({
      missions: [mission()],
      flights: [ME, flight('api'), flight('login', { signIn: true })],
    });
    expect(JSON.parse((await t.run('search_output', { query: 'TypeError' })).text)).toEqual({
      hits: [{ flight: 'api', name: 'api', text: 'TypeError: x is not a function' }],
    });
    expect((await t.run('search_output', { query: 'x' })).text).toMatch(/wrong arguments/);
    const log = JSON.parse((await t.run('mission_log', { mission: MISSION })).text);
    expect(log.mission).toBe('Refunds');
    expect(log.log).toHaveLength(100);
    expect(log.log.at(-1)).toMatchObject({ kind: 'member', text: 'step 149' });
    const few = JSON.parse((await t.run('mission_log', { mission: MISSION, lines: 2 })).text);
    expect(few.log.map((l: { text: string }) => l.text)).toEqual(['step 148', 'step 149']);
    expect((await t.run('mission_log', { mission: 'nope' })).isError).toBe(true);
  });

  it("types a waiting first prompt only with the user's Allow, or in Full", async () => {
    const flights = [
      ME,
      flight('stuck', { status: 'starting', promptPending: true }),
      flight('api'),
    ];
    const no = setup({ flights, answer: 'deny' });
    expect((await no.run('send_first_prompt', { flight: 'stuck', why: 'No hooks.' })).isError).toBe(
      true,
    );
    expect(no.done.firstPrompts).toEqual([]);
    expect(no.done.asked[0]?.what).toBe('Type the waiting first prompt of stuck now');
    expect(no.done.asked[0]?.details[0]).toMatch(/trust that folder/);
    const yes = setup({ flights });
    expect(
      (await yes.run('send_first_prompt', { flight: 'stuck', why: 'No hooks.' })).isError,
    ).toBeUndefined();
    expect(yes.done.firstPrompts).toEqual(['stuck']);
    // A flight with nothing waiting is not asked about at all.
    expect((await yes.run('send_first_prompt', { flight: 'api', why: 'w' })).isError).toBe(true);
    expect(yes.done.asked).toHaveLength(1);
    const full = setup({ flights, level: 'full', answer: 'deny' });
    expect(
      (await full.run('send_first_prompt', { flight: 'stuck', why: 'w' })).isError,
    ).toBeUndefined();
    expect(full.done.asked).toEqual([]);
  });

  it("clones a repository only with the user's Allow, showing where from and where to", async () => {
    const args = {
      url: 'https://github.com/acme/shop.git',
      parent: 'D:\\repos',
      why: 'To work on it.',
    };
    const no = setup({ answer: 'deny' });
    expect((await no.run('clone_repo', args)).isError).toBe(true);
    expect(no.done.clones).toEqual([]);
    expect(no.done.asked[0]).toEqual({
      what: 'Clone a repository from the network',
      why: 'To work on it.',
      details: ['From https://github.com/acme/shop.git', 'Into the new folder D:\\repos\\shop'],
    });
    const yes = setup();
    const out = await yes.run('clone_repo', { ...args, folder: 'storefront' });
    expect(JSON.parse(out.text)).toMatchObject({
      id: 'c1',
      state: 'cloning',
      path: 'D:\\repos\\storefront',
    });
    expect(yes.done.clones).toEqual([
      { url: 'https://github.com/acme/shop.git', parent: 'D:\\repos', folder: 'storefront' },
    ]);
    expect(JSON.parse((await yes.run('clone_status', { id: 'c1' })).text).state).toBe('done');
    expect((await yes.run('clone_status', { id: 'nope' })).isError).toBe(true);
    // What the app's own Clone refuses is refused before any card.
    const bad = setup();
    for (const wrong of [
      { ...args, url: 'file:///C:/secrets' },
      { ...args, url: '--upload-pack=calc https://x/y.git' },
      { ...args, parent: 'repos' },
      { ...args, folder: '..\\up' },
    ]) {
      expect([wrong, (await bad.run('clone_repo', wrong)).text]).toEqual([
        wrong,
        expect.stringMatching(/wrong arguments/),
      ]);
    }
    expect(bad.done.asked).toEqual([]);
    const taken = await setup().run('clone_repo', { ...args, folder: 'taken' });
    expect(taken.text).toMatch(/did not start: .*already exists/);
  });

  it("asks in Full too before a clone into the app's own data, however it is reached", async () => {
    const into = { url: 'https://github.com/acme/shop.git', parent: APP_DATA, why: 'w' };
    const full = setup({ level: 'full', answer: 'deny' });
    expect((await full.run('clone_repo', into)).isError).toBe(true);
    expect(full.done.clones).toEqual([]);
    expect(full.done.asked[0]?.details[2]).toMatch(/reaches FlightDirector's own data folder/);
    // A junction to it, written another way: the real path is what counts.
    const viaJunction = setup({
      level: 'full',
      answer: 'deny',
      real: { 'D:\\link\\shop': `${APP_DATA}\\shop` },
    });
    expect((await viaJunction.run('clone_repo', { ...into, parent: 'D:\\link' })).isError).toBe(
      true,
    );
    expect(viaJunction.done.asked).toHaveLength(1);
    // Anywhere else, Full clones without asking.
    const elsewhere = setup({ level: 'full', answer: 'deny' });
    await elsewhere.run('clone_repo', { ...into, parent: 'D:\\repos' });
    expect(elsewhere.done.asked).toEqual([]);
    expect(elsewhere.done.clones).toHaveLength(1);
  });
});

describe('acting on many flights, and on issues', () => {
  const idle = (id: string, more: Partial<FlightInfo> = {}) =>
    flight(id, { status: 'idle', ...more });

  it('prompt_flights types one prompt into each idle or done flight, and says why it skipped the rest', async () => {
    const { run, done } = setup({
      flights: [
        ME,
        idle('a'),
        idle('b', { status: 'done' }),
        idle('c', { status: 'needs-you' }),
        idle('d', { status: 'working' }),
        idle('e', EXITED),
      ],
    });
    const out = await run('prompt_flights', {
      flights: ['a', 'b', 'c', 'd', 'e', 'nope'],
      text: 'Run the tests.',
      why: 'The user asked.',
    });
    expect(out.isError).toBeFalsy();
    const json = JSON.parse(out.text);
    expect(json.sent.map((f: { id: string }) => f.id)).toEqual(['a', 'b']);
    expect(json.skipped.map((f: { id: string }) => f.id)).toEqual(['c', 'd', 'e', 'nope']);
    expect(done.typed).toEqual([
      ['a', 'Run the tests.'],
      ['b', 'Run the tests.'],
    ]);
    expect(done.cleared).toEqual(['a', 'b']);
    expect(done.log.filter((l) => l.tool === 'prompt_flights' && !l.outcome)).toHaveLength(2);
  });

  it('prompt_flights keeps the Limited checks in Full: never a flight that needs the user', async () => {
    const { run, done } = setup({
      level: 'full',
      flights: [ME, idle('a'), idle('c', { status: 'needs-you' })],
    });
    const json = JSON.parse(
      (await run('prompt_flights', { flights: ['a', 'c'], text: 'Yes', why: 'Go on.' })).text,
    );
    expect(json.sent.map((f: { id: string }) => f.id)).toEqual(['a']);
    expect(done.typed).toEqual([['a', 'Yes']]);
  });

  it('prompt_flights takes 1 to 50 flights, and never a command', async () => {
    const { run } = setup({ flights: [ME, idle('a')] });
    const many = Array.from({ length: 51 }, (_, i) => `f${i}`);
    expect((await run('prompt_flights', { flights: many, text: 'x', why: 'y' })).isError).toBe(
      true,
    );
    expect((await run('prompt_flights', { flights: [], text: 'x', why: 'y' })).isError).toBe(true);
    const json = JSON.parse(
      (await run('prompt_flights', { flights: ['a'], text: '/permissions', why: 'y' })).text,
    );
    expect(json.sent).toEqual([]);
  });

  it('moves a flight to an issue when it is prompted with one, unless another flight has it', async () => {
    const { run, done } = setup({
      flights: [ME, idle('a', { cwd: REPO }), idle('b', { cwd: REPO, issue: 7 })],
    });
    await run('prompt_flight', { flight: 'a', text: 'Work on #8.', issue: 8 });
    expect(done.issues).toEqual([['a', 8]]);
    const taken = await run('prompt_flight', { flight: 'a', text: 'Work on #7.', issue: 7 });
    expect(taken.isError).toBe(true);
    expect(taken.text).toMatch(/b already works on issue #7/);
    const batch = JSON.parse(
      (await run('prompt_flights', { flights: ['a'], text: 'Work on #7.', why: 'y', issue: 7 }))
        .text,
    );
    expect(batch.skipped[0].why).toMatch(/already works on issue #7/);
  });

  it('starts a flight on an issue, never one another flight has or two in one launch', async () => {
    const { run, done } = setup({ flights: [ME, idle('b', { cwd: REPO, issue: 7 })] });
    await run('start_launch', launch(row({ issue: 9, worktree: { branch: 'issue-9' } })));
    expect(done.started.at(-1)).toMatchObject({ issue: 9 });
    const taken = await run('start_launch', launch(row({ issue: 7 })));
    expect(taken.isError).toBe(true);
    expect(taken.text).toMatch(/already works on issue #7/);
    const twice = await run('start_launch', launch(row({ issue: 3 }), row({ issue: 3 })));
    expect(twice.isError).toBe(true);
    expect(done.started).toHaveLength(1);
    // The same number in two repos is two issues.
    const other = 'D:\\repos\\web';
    await run('start_launch', launch(row({ issue: 4 }), row({ folder: other, issue: 4 })));
    expect(done.started.slice(1).map((b) => [b.cwd, b.issue])).toEqual([
      [REPO, 4],
      [other, 4],
    ]);
  });

  it('finds the flight on an issue from a subfolder of its repo (#529)', async () => {
    const pkg = `${REPO}\\packages\\web`;
    const { run, done } = setup({
      flights: [ME, idle('b', { cwd: pkg, issue: 7 }), idle('a')],
      roots: { [pkg]: REPO },
    });
    const taken = await run('start_launch', launch(row({ issue: 7 })));
    expect(taken.text).toMatch(/b already works on issue #7/);
    const moved = await run('prompt_flight', { flight: 'a', text: 'Work on #7.', issue: 7 });
    expect(moved.text).toMatch(/b already works on issue #7/);
    expect([done.started, done.typed]).toEqual([[], []]);
  });

  it('set_followup records leave it and ask me later for flights it can see', async () => {
    const { run, done } = setup({
      flights: [ME, flight('a', { status: 'idle', name: 'api' }), idle('b')],
    });
    const left = JSON.parse(
      (await run('set_followup', { flights: ['a', 'me', 'nope'], decision: 'leave' })).text,
    );
    expect(left.recorded).toEqual(['a']);
    // The log names the flight, as for every other tool (#725).
    expect(done.log.at(-1)?.text).toBe('Leave 1 flight: api');
    await run('set_followup', { flights: ['b'], decision: 'later', minutes: 30 });
    expect(done.followUps).toEqual([
      [['a'], 'leave', undefined],
      [['b'], 'later', 30],
    ]);
    expect(
      (await run('set_followup', { flights: ['b'], decision: 'later', minutes: 5 })).isError,
    ).toBe(true);
  });
});

describe('naming flights that share a name (#540)', () => {
  it('adds the repo, then the folder, then the id, only when another running flight reads the same', async () => {
    const api = (id: string, cwd: string, more: Partial<FlightInfo> = {}) =>
      flight(id, { name: 'api', cwd, status: 'idle', ...more });
    const { run, done } = setup({
      flights: [
        ME,
        api('a', 'D:\\repos\\shop'),
        api('b', 'D:\\repos\\billing'),
        api('c', 'D:\\repos\\shop'),
        api('d', 'D:\\work\\shop-wt', { worktree: { ...WORKTREE, repo: 'D:\\work\\shop' } }),
        api('gone', 'D:\\repos\\old', EXITED),
        flight('web', { status: 'idle' }),
      ],
    });
    for (const id of ['a', 'b', 'c', 'd', 'web']) {
      await run('prompt_flight', { flight: id, text: 'Go on.' });
    }
    expect(done.log.map((l) => l.text)).toEqual([
      'Typed to api (D:\\repos\\shop, a): Go on.',
      'Typed to api (billing): Go on.',
      'Typed to api (D:\\repos\\shop, c): Go on.',
      'Typed to api (D:\\work\\shop-wt): Go on.',
      'Typed to web: Go on.',
    ]);
  });
});

describe("a running mission's flights (#532)", () => {
  const RUNNING = { id: 'm', name: 'Refunds' };
  const LANDED = { id: 'm2', name: 'Old' };
  const board = () => {
    const flights = [
      ME,
      flight('member', { status: 'done', constellation: RUNNING }),
      flight('director', { status: 'done', role: 'director', constellation: RUNNING }),
      flight('old', { status: 'done', constellation: LANDED }),
    ];
    const made = setup({
      flights,
      missions: [
        { id: 'm', name: 'Refunds', phase: 'working' } as MissionInfo,
        { id: 'm2', name: 'Old', phase: 'landed' } as MissionInfo,
      ],
    });
    exitsWhenStopped(made.services, flights);
    return made;
  };

  it('prompts the Director and a landed mission’s member, never a running mission’s member', async () => {
    const { run, done } = board();
    const refused = await run('prompt_flight', { flight: 'member', text: 'Add tests.' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/member of the running mission Refunds.*prompt the Director/);
    expect(
      (await run('prompt_flight', { flight: 'director', text: 'Status?' })).isError,
    ).toBeUndefined();
    expect((await run('prompt_flight', { flight: 'old', text: 'Hi.' })).isError).toBeUndefined();
    const batch = JSON.parse(
      (await run('prompt_flights', { flights: ['member', 'director'], text: 'Go.', why: 'w' }))
        .text,
    );
    expect(batch.sent.map((f: { id: string }) => f.id)).toEqual(['director']);
    expect(batch.skipped[0]).toMatchObject({ id: 'member' });
    expect(done.typed.map(([id]) => id)).toEqual(['director', 'old', 'director']);
  });

  it('stops the Director but not a running mission’s member', async () => {
    const { run, done } = board();
    const out = await run('stop_flight', { flight: 'member' });
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/ask the Director to stop it/);
    expect((await run('stop_flight', { flight: 'director' })).isError).toBeUndefined();
    expect(done.stopped).toEqual(['director']);
  });
});

describe('close_flights (#533)', () => {
  const MISSION = { id: 'm', name: 'Refunds' };
  /** Services whose stop ends the flight, as a real one does a moment later. */
  const board = (over: Parameters<typeof setup>[0] = {}) => {
    const flights = [
      ME,
      flight('done', { status: 'done' }),
      flight('idle', { status: 'idle' }),
      flight('gone', EXITED),
      flight('busy', { status: 'working' }),
      flight('member', { status: 'done', constellation: MISSION }),
      flight('old', { status: 'done', constellation: { id: 'm2', name: 'Old' } }),
    ];
    const made = setup({
      flights,
      missions: [
        { id: 'm', name: 'Refunds', phase: 'working' } as MissionInfo,
        { id: 'm2', name: 'Old', phase: 'landed' } as MissionInfo,
      ],
      ...over,
    });
    made.services.stop = (id) => {
      made.done.stopped.push(id);
      const i = flights.findIndex((f) => f.id === id);
      flights[i] = { ...(flights[i] as FlightInfo), ...EXITED };
    };
    return { ...made, flights };
  };
  const all = ['done', 'idle', 'gone', 'busy', 'member', 'old', 'nope'];

  it('stops and closes the finished flights after one card naming them all', async () => {
    const { run, done } = board();
    const out = JSON.parse((await run('close_flights', { flights: all, why: 'Tidy up.' })).text);
    expect(done.asked).toHaveLength(1);
    expect(done.asked[0]?.what).toBe('Stop and close 4 finished flights (take them off the list)');
    expect(done.asked[0]?.details).toEqual(['done, idle, gone, old']);
    expect(done.stopped).toEqual(['done', 'idle', 'old']);
    expect(done.closed).toEqual(['done', 'idle', 'gone', 'old']);
    expect(out.closed.map((f: { id: string }) => f.id)).toEqual(['done', 'idle', 'gone', 'old']);
    expect(out.skipped.map((f: { id: string; why: string }) => [f.id, f.why])).toEqual([
      ['busy', 'it is working'],
      ['member', expect.stringMatching(/running mission/)],
      ['nope', 'no flight has this id'],
    ]);
    expect(done.log.filter((l) => /^Stopped and closed/.test(l.text))).toHaveLength(4);
  });

  it('asks nothing in Full, and closes nothing the user said no to', async () => {
    const full = board({ level: 'full' });
    await full.run('close_flights', { flights: ['done'], why: 'Tidy up.' });
    expect([full.done.asked, full.done.closed]).toEqual([[], ['done']]);
    const no = board({ answer: 'deny' });
    expect((await no.run('close_flights', { flights: ['done'], why: 'Tidy up.' })).isError).toBe(
      true,
    );
    expect([no.done.stopped, no.done.closed]).toEqual([[], []]);
  });

  it('leaves alone a flight that started a turn while the card waited', async () => {
    const { run, done, services, flights } = board();
    services.ask = async () => {
      flights[1] = { ...(flights[1] as FlightInfo), status: 'working' };
      return 'allow';
    };
    const out = JSON.parse(
      (await run('close_flights', { flights: ['done', 'idle'], why: 'Tidy up.' })).text,
    );
    expect(done.closed).toEqual(['idle']);
    expect(out.skipped).toEqual([{ id: 'done', name: 'done', why: 'it is working now' }]);
  });

  it('closes a flight held only by a question, always on a card that says so (#557)', async () => {
    const asked = flight('asked', { status: 'needs-you' });
    const perm = flight('perm', { status: 'needs-you' });
    const waiting: Record<string, string[]> = { asked: ['AskUserQuestion'], perm: ['Bash'] };
    const full = board({ level: 'full' });
    full.flights.push(asked, perm);
    full.services.waitingTools = (id) => waiting[id] ?? [];
    const out = JSON.parse(
      (await full.run('close_flights', { flights: ['asked', 'perm'], why: 'Stale.' })).text,
    );
    // Asked in Full too, naming the open question.
    expect(full.done.asked).toHaveLength(1);
    expect(full.done.asked[0]?.details).toEqual(['asked', 'A question waits for you in: asked']);
    expect(full.done.closed).toEqual(['asked']);
    // A permission prompt still waits for the user in its tile: never closed this way.
    expect(out.skipped).toEqual([{ id: 'perm', name: 'perm', why: 'it is needs-you' }]);
  });
});

describe('stop_flight on a flight waiting on the user (#557)', () => {
  it('asks first, in Full too, as close_flights does', async () => {
    const asked = flight('asked', { status: 'needs-you' });
    const full = setup({ level: 'full', flights: [ME, asked], answer: 'deny' });
    full.services.waitingTools = () => ['AskUserQuestion'];
    expect((await full.run('stop_flight', { flight: 'asked' })).isError).toBe(true);
    expect(full.done.asked[0]).toMatchObject({
      what: 'Stop asked',
      why: 'It is waiting on you with a question; stopping it ends that.',
    });
    expect(full.done.stopped).toEqual([]);
  });
});

describe('resuming past the running-flights limit (#535)', () => {
  const full = () => [
    ME,
    ...Array.from({ length: MAX_UNASKED_FLIGHTS }, (_, i) => flight(`f${i}`)),
    flight('old', EXITED),
  ];

  it('asks before resume_flight or resume_previous brings the running flights past the limit', async () => {
    const { run, done } = setup({ flights: full(), answer: 'deny' });
    expect((await run('resume_flight', { flight: 'old' })).isError).toBe(true);
    expect((await run('resume_previous', { id: 'p1' })).isError).toBe(true);
    expect(done.again).toEqual([]);
    expect(done.asked.map((a) => [a.what, a.details[0]])).toEqual([
      ['Resume old', expect.stringMatching(/running flights to 13/)],
      ['Resume old-api', expect.stringMatching(/running flights to 13/)],
    ]);
    const allowed = setup({ flights: full() });
    await allowed.run('resume_flight', { flight: 'old' });
    expect(allowed.done.again).toEqual(['old']);
  });

  it('asks nothing within the limit, and logs it as not asked in Full', async () => {
    const within = setup({ flights: [ME, flight('old', EXITED)] });
    await within.run('resume_flight', { flight: 'old' });
    expect([within.done.asked, within.done.again]).toEqual([[], ['old']]);
    const { run, done } = setup({ flights: full(), level: 'full' });
    await run('resume_previous', { id: 'p1' });
    expect([done.asked, done.again]).toEqual([[], ['p1']]);
    expect(done.log[0]?.text).toMatch(/^Not asked, in Full: Resume old-api/);
  });
});

describe('start_launch when starts overlap (#528)', () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** Starts that take a while, as `git worktree add` does, and put the new flight on the board. */
  const slow = (flights: FlightInfo[]) => {
    const made = setup({ flights });
    made.services.startFlight = async (body) => {
      await wait(20);
      const info = flight(`new${flights.length}`, { cwd: body.cwd, issue: body.issue });
      flights.push(info);
      made.done.started.push(body);
      return info;
    };
    return made;
  };

  it('starts one flight when two starts on one issue overlap, and names the issue for the other', async () => {
    const { run, done } = slow([ME]);
    const [a, b] = await Promise.all([
      run('start_launch', launch(row({ issue: 12 }))),
      run('start_launch', launch(row({ issue: 12 }))),
    ]);
    expect(done.started).toHaveLength(1);
    expect([a.isError, b.isError].filter(Boolean)).toHaveLength(1);
    expect((a.isError ? a : b).text).toMatch(/issue #12/);
    // Once it has started, its flight holds the issue.
    const later = await run('start_launch', launch(row({ issue: 12 })));
    expect(later.text).toMatch(/already works on issue #12/);
    // A prompt that moves a flight to the issue while a start claims it is refused too.
    const flights = [ME, flight('a', { status: 'idle' })];
    const again = slow(flights);
    const starting = again.run('start_launch', launch(row({ issue: 4 })));
    await wait(5);
    const moved = await again.run('prompt_flight', { flight: 'a', text: 'Do #4.', issue: 4 });
    expect(moved.text).toMatch(/putting a flight on issue #4/);
    expect((await starting).isError).toBeUndefined();
  });

  it('refuses a start whose card was answered after another flight took the issue', async () => {
    const flights = [ME, ...Array.from({ length: MAX_UNASKED_FLIGHTS }, (_, i) => flight(`f${i}`))];
    const { run, services, done } = setup({ flights });
    services.ask = async () => {
      // The user starts a flight on the issue while the card waits.
      flights.push(flight('user', { issue: 12 }));
      return 'allow';
    };
    const out = await run('start_launch', launch(row({ issue: 12 })));
    expect(out.text).toMatch(/user already works on issue #12/);
    expect(done.started).toEqual([]);
  });

  it('never lets two overlapping starts pass the running-flights limit without a card', async () => {
    const flights = [
      ME,
      ...Array.from({ length: MAX_UNASKED_FLIGHTS - 1 }, (_, i) => flight(`f${i}`)),
    ];
    const { run, done } = slow(flights);
    await Promise.all([run('start_launch', launch(row())), run('start_launch', launch(row()))]);
    expect(done.asked).toHaveLength(1);
    expect(done.asked[0]?.details[0]).toMatch(/running flights to 13/);
  });

  it('refuses when the user started flights past the limit while a card for something else waited', async () => {
    const flights = [
      ME,
      ...Array.from({ length: MAX_UNASKED_FLIGHTS - 1 }, (_, i) => flight(`f${i}`)),
    ];
    const { run, services, done } = setup({ flights });
    services.ask = async () => {
      flights.push(flight('user'));
      return 'allow';
    };
    const out = await run('start_launch', launch(row({ chrome: true })));
    expect(out.text).toMatch(/grew to 12 meanwhile/);
    expect(done.started).toEqual([]);
  });
});

describe("never typing into the user's own words", () => {
  const idle = (id: string) => flight(id, { status: 'idle' });

  it('prompt_flight and prompt_flights skip a flight the user is typing in, in Full too', async () => {
    for (const level of ['limited', 'full'] as const) {
      const { run, done } = setup({ level, flights: [ME, idle('a'), idle('b')], drafting: ['b'] });
      const one = await run('prompt_flight', { flight: 'b', text: 'Go on.' });
      expect([level, one.isError]).toEqual([level, true]);
      expect(one.text).toMatch(/typing/);
      const many = JSON.parse(
        (await run('prompt_flights', { flights: ['a', 'b'], text: 'Go on.', why: 'y' })).text,
      );
      expect(many.sent.map((f: { id: string }) => f.id)).toEqual(['a']);
      expect(many.skipped[0].why).toMatch(/typing/);
      expect(done.typed).toEqual([['a', 'Go on.']]);
    }
  });
});

describe('prompt_flights and an issue', () => {
  it('takes an issue only for one flight, since an issue goes to one flight', async () => {
    const { run } = setup({
      flights: [ME, flight('a', { status: 'idle' }), flight('b', { status: 'idle' })],
    });
    const two = await run('prompt_flights', { flights: ['a', 'b'], text: 'x', why: 'y', issue: 4 });
    expect(two.isError).toBe(true);
    expect(two.text).toMatch(/wrong arguments/);
    const one = await run('prompt_flights', { flights: ['a'], text: 'x', why: 'y', issue: 4 });
    expect(one.isError).toBeFalsy();
  });
});

describe("the Assistant's acts in one turn (#539)", () => {
  const rename = { flight: 'api', name: 'billing' };

  it('asks past the limit, in Full too, and goes on unasked for the rest of the turn once allowed', async () => {
    for (const level of ['limited', 'full'] as const) {
      const t = setup({ level });
      for (let i = 0; i < TURN_LIMITS.user.calls; i++) {
        expect((await t.run('rename_flight', rename)).isError).toBeFalsy();
      }
      expect(t.done.asked).toEqual([]);
      expect((await t.run('rename_flight', rename)).isError).toBeFalsy();
      expect(t.done.asked).toHaveLength(1);
      expect(t.done.asked[0]?.what).toBe('Go on acting this turn: rename_flight');
      expect(t.done.asked[0]?.why).toContain(`acted ${TURN_LIMITS.user.calls} times this turn`);
      await t.run('rename_flight', rename);
      expect(t.done.asked).toHaveLength(1);
    }
  });

  it('does nothing when the user says no, and counts again from each new turn', async () => {
    const t = setup({ answer: 'deny' });
    for (let i = 0; i < TURN_LIMITS.user.calls; i++) await t.run('rename_flight', rename);
    const refused = await t.run('rename_flight', { flight: 'api', name: 'late' });
    expect(refused.isError).toBe(true);
    expect(t.done.renamed.map(([, name]) => name)).not.toContain('late');
    // A turn number no setup() takes: plus one would be the next test's own turn, carrying this
    // count into it (#566).
    t.me.turnSince = -(t.me.turnSince ?? 0) - 1;
    expect((await t.run('rename_flight', rename)).isError).toBeFalsy();
    expect(t.done.asked).toHaveLength(1);
  });

  it('counts on through a UserPromptSubmit the Assistant posts itself (turn from the daemon)', async () => {
    const turn = { at: -1_000_000 - turns };
    const t = setup({ answer: 'deny', turn });
    for (let i = 0; i < TURN_LIMITS.user.calls; i++) await t.run('rename_flight', rename);
    // Its own hook token posts UserPromptSubmit: the flight's turnSince moves, the daemon's turn does not.
    t.me.turnSince = -(t.me.turnSince ?? 0) - 2;
    expect((await t.run('rename_flight', rename)).isError).toBe(true);
    expect(t.done.asked).toHaveLength(1);
    // A turn the daemon saw start (the user sent it something) counts afresh.
    turn.at -= 1;
    expect((await t.run('rename_flight', rename)).isError).toBeFalsy();
  });

  it('never counts the read tools', async () => {
    const t = setup();
    for (let i = 0; i < TURN_LIMITS.user.calls * 2; i++) await t.run('list_previous', {});
    expect((await t.run('rename_flight', rename)).isError).toBeFalsy();
    expect(t.done.asked).toEqual([]);
  });

  it('allows a turn the repeat started less, and says so', async () => {
    const t = setup({ repeat: true });
    for (let i = 0; i < TURN_LIMITS.repeat.calls; i++) await t.run('rename_flight', rename);
    expect(t.done.asked).toEqual([]);
    await t.run('rename_flight', rename);
    expect(t.done.asked[0]?.why).toContain('a turn the repeat started');
  });
});

describe('flights and folders the user keeps hands off (#538)', () => {
  const OFF = 'D:\\repos\\billing';
  const MISSION = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
  const handsOff = { assistant: { handsOff: [OFF] } } as Settings;
  const flights = () => [
    ME,
    flight('api'),
    flight('kept', { handsOff: true }),
    flight('bill', { cwd: `${OFF}\\web` }),
    flight('wt', {
      cwd: 'D:\\repos\\.flights\\billing\\fix',
      worktree: { ...WORKTREE, repo: OFF },
    }),
  ];

  it('refuses every act on a flight kept hands off, by its mark, its folder, or its repo', async () => {
    const t = setup({ flights: flights(), settings: handsOff, level: 'full', answer: 'allow' });
    for (const id of ['kept', 'bill', 'wt']) {
      for (const [tool, args] of [
        ['prompt_flight', { flight: id, text: 'go on' }],
        ['stop_flight', { flight: id }],
        ['rename_flight', { flight: id, name: 'x' }],
        ['mute_flight', { flight: id, muted: true }],
      ] as const) {
        const out = await t.run(tool, args);
        expect([tool, id, out.isError]).toEqual([tool, id, true]);
        expect(out.text).toMatch(/hands off; it can be read, not acted on/);
      }
    }
    expect([t.done.typed, t.done.stopped, t.done.renamed, t.done.muted]).toEqual([[], [], [], []]);
    expect(t.done.log.every((l) => l.outcome?.startsWith('refused: '))).toBe(true);
    // Another flight is acted on as before.
    expect((await t.run('rename_flight', { flight: 'api', name: 'y' })).isError).toBeUndefined();
  });

  it('skips them in a batch and says why', async () => {
    const t = setup({ flights: flights(), settings: handsOff });
    const out = await t.run('prompt_flights', {
      flights: ['api', 'kept', 'bill'],
      text: 'run the tests',
      why: 'The user asked.',
    });
    const { sent, skipped } = JSON.parse(out.text);
    expect(sent.map((f: { id: string }) => f.id)).toEqual(['api']);
    expect(skipped).toEqual([
      { id: 'kept', why: 'the user keeps that flight hands off' },
      { id: 'bill', why: 'the user keeps D:\\repos\\billing hands off' },
    ]);
  });

  it('starts nothing in a hands-off folder: a launch, a mission, a resume, or a clone', async () => {
    const t = setup({ flights: flights(), settings: handsOff, level: 'full', answer: 'allow' });
    const outs = [
      await t.run('start_launch', launch(row(), row({ folder: `${OFF}\\api` }))),
      await t.run('start_mission', { repo: OFF, goal: 'Refunds.', why: 'Asked.' }),
      await t.run('clone_repo', { url: 'https://github.com/a/b.git', parent: OFF, why: 'Asked.' }),
    ];
    for (const out of outs) expect(out.text).toMatch(/the user keeps D:\\repos\\billing hands off/);
    expect([t.done.started, t.done.missions, t.done.clones]).toEqual([[], [], []]);
    const saved = setup({ settings: { assistant: { handsOff: [REPO] } } as Settings });
    expect((await saved.run('resume_previous', { id: 'p1' })).text).toMatch(/hands off/);
    expect(saved.done.again).toEqual([]);
  });

  it('in Full, answers no card and moves no mission of theirs', async () => {
    const card = (id: string, flightId: string): PermissionCard => ({
      id,
      flightId,
      member: flightId,
      tool: 'Bash',
      summary: 'pnpm test',
      askedAt: 0,
    });
    const mission = {
      id: MISSION,
      name: 'Billing',
      repo: OFF,
      phase: 'approval',
      approved: true,
      landedAt: null,
      permissions: [card('m1', 'member')],
    } as unknown as MissionInfo;
    const t = setup({
      flights: flights(),
      settings: handsOff,
      level: 'full',
      missions: [mission],
      cards: [card('f1', 'kept')],
    });
    for (const [tool, args] of [
      ['answer_card', { card: 'f1', decision: 'allow' }],
      ['answer_card', { card: 'm1', decision: 'allow' }],
      ['approve_plan', { mission: MISSION, plan: 'Two members.' }],
      ['land_mission', { mission: MISSION }],
      ['abandon_mission', { mission: MISSION, why: 'Wrong goal.' }],
    ] as const) {
      const out = await t.run(tool, args);
      expect([tool, out.isError]).toEqual([tool, true]);
      expect(out.text).toMatch(/hands off/);
    }
    expect([t.done.answered, t.done.approved, t.done.told, t.done.abandoned]).toEqual([
      [],
      [],
      [],
      [],
    ]);
  });

  it('refuses every protected setting, in any case, and keeps each on a save (#632)', async () => {
    const current: Settings = {
      assistant: { mode: 'full', enabled: true },
      hotkeys: { quit: 'Ctrl+Shift+Q' },
      logging: { level: 'debug' },
      activityRecord: true,
      askWindow: true,
      rules: [{ tool: 'Bash', match: 'git push', action: 'ask' }],
    };
    for (const key of PROTECTED_SETTINGS) {
      for (const name of [key, key.toUpperCase()]) {
        const t = setup({ level: 'full', settings: current });
        const out = await t.run('set_settings', { settings: { [name]: null } });
        expect([name, out.isError]).toEqual([name, true]);
        expect(t.done.saved).toEqual([]);
      }
    }
    const t = setup({ level: 'full', settings: current });
    await t.run('set_settings', { settings: { terminalFontSize: 16 } });
    expect(t.done.saved).toEqual([{ ...current, terminalFontSize: 16 }]);
  });

  it("cannot turn off the flights' activity record, in Full too (#517)", async () => {
    const t = setup({ level: 'full' });
    const out = await t.run('set_settings', { settings: { activityRecord: false } });
    expect(out.isError).toBe(true);
    expect(t.done.saved).toEqual([]);
  });

  it("cannot change the user's rules for every flight, in Full too (#519)", async () => {
    const t = setup({ level: 'full' });
    const out = await t.run('set_settings', { settings: { rules: [] } });
    expect(out.isError).toBe(true);
    expect(t.done.saved).toEqual([]);
  });

  it('cannot turn off the window that shows what it asks, in Full too', async () => {
    const t = setup({ level: 'full' });
    const out = await t.run('set_settings', { settings: { askWindow: false } });
    expect(out.isError).toBe(true);
    expect(t.done.saved).toEqual([]);
  });

  it('cannot change the marks: its settings are not its own to set', async () => {
    const t = setup({ level: 'full' });
    const out = await t.run('set_settings', { settings: { assistant: { handsOff: [] } } });
    expect(out.isError).toBe(true);
    expect(t.done.saved).toEqual([]);
  });
});

describe('hearing back from the flights it prompted (#534)', () => {
  it('asks for a report on a prompt, prompts, or the started flights given a prompt', async () => {
    const t = setup({ flights: [ME, flight('api'), flight('web', { status: 'done' })] });
    const one = await t.run('prompt_flight', {
      flight: 'api',
      text: 'run the tests',
      report: true,
    });
    expect(one.text).toMatch(/A note comes when it has finished; end your turn now/);
    const many = await t.run('prompt_flights', {
      flights: ['api', 'web'],
      text: 'run the tests',
      why: 'The user asked.',
      report: true,
    });
    expect(JSON.parse(many.text).report).toMatch(/a note comes/);
    const started = await t.run('start_launch', {
      ...launch(row({ prompt: 'Fix #12' }), row()),
      report: true,
    });
    expect(JSON.parse(started.text).report).toMatch(/a note comes/);
    expect(t.done.reports.map(([ids]) => ids.length)).toEqual([1, 2, 1]);
    expect(t.done.reports[0]?.[1]).toMatch(/^your prompt ".+" to api$/);
  });

  it('asks for none without report, nor for a launch given no prompt', async () => {
    const t = setup();
    await t.run('prompt_flight', { flight: 'api', text: 'run the tests' });
    const started = await t.run('start_launch', { ...launch(row()), report: true });
    expect(JSON.parse(started.text).report).toBe('none of them was given a prompt');
    expect(t.done.reports).toEqual([]);
  });

  it('says when no report can be made', async () => {
    const t = setup();
    t.services.reportBack = () => '10 reports already wait';
    const out = await t.run('prompt_flight', { flight: 'api', text: 'go', report: true });
    expect(out.text).toBe('Typed to api. No report: 10 reports already wait.');
  });
});

describe('previewing a batch before it acts (#543)', () => {
  const nothingDone = (done: ReturnType<typeof setup>['done']) =>
    expect([done.typed, done.started, done.closed, done.stopped, done.asked, done.log]).toEqual([
      [],
      [],
      [],
      [],
      [],
      [],
    ]);

  it('lists what prompt_flights would type and skip, and types nothing', async () => {
    const t = setup({
      flights: [ME, flight('api'), flight('web', { status: 'working' })],
      drafting: [],
    });
    const out = await t.run('prompt_flights', {
      flights: ['api', 'web', 'nope'],
      text: 'run the tests',
      why: 'The user asked.',
      preview: true,
    });
    const answer = JSON.parse(out.text);
    expect(answer.wouldType).toEqual([{ id: 'api', name: 'api' }]);
    expect(answer.skipped.map((s: { id: string }) => s.id)).toEqual(['web', 'nope']);
    nothingDone(t.done);
    // The same call without preview does it, with the same checks.
    const real = JSON.parse(
      (
        await t.run('prompt_flights', {
          flights: ['api', 'web', 'nope'],
          text: 'run the tests',
          why: 'The user asked.',
        })
      ).text,
    );
    expect(real.sent).toEqual(answer.wouldType);
    expect(real.skipped).toEqual(answer.skipped);
  });

  it('says whether close_flights would ask a card, and closes nothing', async () => {
    const limited = setup({ flights: [ME, flight('api', { status: 'done' })] });
    const out = JSON.parse(
      (await limited.run('close_flights', { flights: ['api'], why: 'Done.', preview: true })).text,
    );
    expect(out.wouldClose).toEqual([{ id: 'api', name: 'api' }]);
    expect(out.card).toMatch(/one card/);
    nothingDone(limited.done);
    const full = setup({ flights: [ME, flight('api', { status: 'done' })], level: 'full' });
    const inFull = JSON.parse(
      (await full.run('close_flights', { flights: ['api'], why: 'Done.', preview: true })).text,
    );
    expect(inFull.card).toBeNull();
  });

  it('says what start_launch would start and why it would ask, and starts nothing', async () => {
    const t = setup();
    const plain = JSON.parse(
      (await t.run('start_launch', { ...launch(row({ name: 'fix-12' })), preview: true })).text,
    );
    expect(plain.wouldStart).toHaveLength(1);
    expect(plain.card).toBeNull();
    const risky = JSON.parse(
      (await t.run('start_launch', { ...launch(row({ folder: 'C:\\' })), preview: true })).text,
    );
    expect(risky.card).toMatch(/^a card first, because .*whole drive/);
    nothingDone(t.done);
  });

  it('logs no refusal and counts toward no turn limit', async () => {
    const t = setup({ repeat: true });
    for (let i = 0; i < TURN_LIMITS.repeat.calls + 2; i++) {
      await t.run('prompt_flights', {
        flights: ['api'],
        text: '/clear',
        why: 'x',
        preview: true,
      });
    }
    expect(t.done.asked).toEqual([]);
    expect(t.done.log).toEqual([]);
    const out = await t.run('prompt_flights', {
      flights: ['api'],
      text: 'go',
      why: 'x',
      preview: true,
    });
    expect(JSON.parse(out.text).wouldType).toHaveLength(1);
  });
});

describe("passing on the user's answers to flights (#637)", () => {
  const MENU = {
    id: 'q1',
    flightId: 'api',
    member: 'api',
    askedAt: 1,
    questions: [{ question: 'Which DB?', options: [{ label: 'Postgres' }, { label: 'SQLite' }] }],
  };
  const withQuestions = (at: Parameters<typeof setup>[0] = {}) => {
    const t = setup({ turn: { at: 7 }, ...at });
    const answered: [string, unknown][] = [];
    t.services.questions = () => [MENU];
    t.services.answerQuestion = (id, answer) => {
      answered.push([id, answer]);
      return { ok: true, answers: { 'Which DB?': 'SQLite' } };
    };
    return { ...t, answered };
  };

  it('answers a question menu only after waiting_questions showed it in this turn', async () => {
    const { run, answered, done } = withQuestions();
    const answers = { 'Which DB?': { labels: ['SQLite'] } };
    const before = await run('relay_answer', { flight: 'api', answers });
    expect(before.text).toMatch(/waiting_questions has not shown/);
    const read = JSON.parse((await run('waiting_questions', {})).text);
    expect(read.menus).toEqual([{ flight: 'api', name: 'api', questions: MENU.questions }]);
    const out = await run('relay_answer', { flight: 'api', answers });
    expect(out.isError).toBeUndefined();
    expect(answered).toEqual([['q1', { answers }]]);
    expect(done.log.at(-1)?.text).toBe("Passed on the user's answer to api: Which DB? SQLite");
    // A menu takes answers, not text.
    expect((await run('relay_answer', { flight: 'api', text: 'SQLite' })).text).toMatch(
      /give answers/,
    );
  });

  it('forgets what it read when a new turn starts', async () => {
    const t = withQuestions();
    const turn = { at: 7 };
    t.services.assistantTurn = () => turn.at;
    await t.run('waiting_questions', {});
    turn.at = 8;
    const out = await t.run('relay_answer', {
      flight: 'api',
      answers: { 'Which DB?': { labels: ['SQLite'] } },
    });
    expect(out.text).toMatch(/has not shown/);
    expect(t.answered).toEqual([]);
  });

  it('types the reply to a flight whose turn ended on a question, and nowhere else', async () => {
    const asked = flight('web', { status: 'done', asked: true, summary: 'Should I push?' });
    const plain = flight('docs', { status: 'done' });
    const t = setup({ turn: { at: 3 }, flights: [ME, asked, plain] });
    const read = JSON.parse((await t.run('waiting_questions', {})).text);
    expect(read.endedOnQuestion).toEqual([
      { flight: 'web', name: 'web', status: 'done', lastMessage: 'Should I push?' },
    ]);
    expect((await t.run('relay_answer', { flight: 'docs', text: 'yes' })).text).toMatch(
      /has not shown/,
    );
    expect((await t.run('relay_answer', { flight: 'web', text: '/clear' })).isError).toBe(true);
    const out = await t.run('relay_answer', { flight: 'web', text: 'Yes, push it.' });
    expect(out.isError).toBeUndefined();
    expect(t.done.typed).toEqual([['web', 'Yes, push it.']]);
  });

  it('never relays to a flight kept hands off, or a member of a running mission', async () => {
    const kept = flight('api', { status: 'needs-you', handsOff: true });
    const t = withQuestions({ flights: [ME, kept] });
    const read = JSON.parse((await t.run('waiting_questions', {})).text);
    expect(read.menus[0].handsOff).toBe(true);
    const out = await t.run('relay_answer', {
      flight: 'api',
      answers: { 'Which DB?': { labels: ['SQLite'] } },
    });
    expect(out.text).toMatch(/hands off/);
    expect(t.answered).toEqual([]);
  });

  it('takes text or answers, never both or neither', async () => {
    const { run } = withQuestions();
    expect((await run('relay_answer', { flight: 'api' })).isError).toBe(true);
    expect((await run('relay_answer', { flight: 'api', text: 'x', answers: {} })).isError).toBe(
      true,
    );
  });
});
