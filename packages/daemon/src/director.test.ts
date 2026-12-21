import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AFTER_LANDING, type FlightInfo, type HookPayload } from '@fd/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NoteBoard } from './board.js';
import { CrewState, callDirectorTool, DIRECTOR_INPUTS, type DirectorServices } from './director.js';
import { DirectorInbox, MAX_HELD_NOTE, MAX_QUEUED_NOTES, MemberOutbox } from './director-mail.js';
import type { CreateOptions, FlightRegistry } from './flights.js';
import { GitService, runGit } from './git.js';
import { LandingService, type LandResult } from './landing.js';
import { SettingsStore } from './layouts.js';
import { toolArguments } from './mcp-tools.js';
import {
  MAX_TURN_REPORT,
  type MemberReports,
  tellAskedChanges,
  turnReport,
  wireDirectorNotes,
} from './member-reports.js';
import { abandonMission } from './mission-cleanup.js';
import { startMission } from './mission-start.js';
import { MissionService, missionInfo } from './missions.js';
import { RefusedEdits } from './ownership.js';
import { approvePlan, askPlanChanges, setMissionPaused } from './routes/missions.js';
import { WorktreeRepoStore, WorktreeService } from './worktrees.js';

// Each test here runs many real git commands (worktrees, merges, landings). On a busy machine,
// several pnpm verify runs at once (as a mission's members run), they take well past the 30
// second default set in vitest.config.ts, so this file alone allows more (#472).
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let base: string;
let repo: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    encoding: 'utf8',
  });

beforeAll(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'fd director '));
  repo = path.join(base, 'My Shop');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, 'README.md'), 'shop\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'first');
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** A registry stand-in: flights in a list, prompts and stops recorded, hooks fired by hand. */
function fakeRegistry() {
  const flights: FlightInfo[] = [];
  const prompts: { id: string; text: string }[] = [];
  const changes = new Set<() => void>();
  const hooks = new Set<(id: string, p: HookPayload) => void>();
  const drafts = new Set<string>();
  const registry = {
    list: () => flights.map((f) => ({ ...f })),
    find: (id: string) => {
      const f = flights.find((x) => x.id === id);
      return f ? { ...f } : undefined;
    },
    hasDraft: (id: string) => drafts.has(id),
    drafts,
    // The registry's rule (#426): what FlightDirector types also waits for a first prompt and a draft.
    promptFlights: (ids: string[], text: string, _hold = false, auto = false) => {
      const sent: string[] = [];
      const skipped: { id: string; status: FlightInfo['status'] | null }[] = [];
      for (const id of ids) {
        const f = flights.find((x) => x.id === id);
        const waits = auto && (f?.promptPending || drafts.has(id));
        if (f && !f.exit && (f.status === 'idle' || f.status === 'done') && !waits) {
          prompts.push({ id, text });
          sent.push(id);
        } else skipped.push({ id, status: f?.status ?? null });
      }
      return { sent, skipped };
    },
    typeFor(id: string, text: string) {
      return this.promptFlights([id], text, false, true);
    },
    stop: (id: string) => {
      const f = flights.find((x) => x.id === id);
      if (f) Object.assign(f, { exit: { exitCode: 0 }, status: 'exited', stopped: true });
      for (const l of changes) l();
    },
    onChange: (l: () => void) => changes.add(l),
    onHook: (l: (id: string, p: HookPayload) => void) => hooks.add(l),
  };
  return {
    registry: registry as unknown as FlightRegistry,
    flights,
    prompts,
    change: () => {
      for (const l of changes) l();
    },
    hook: (id: string, p: HookPayload) => {
      for (const l of hooks) l(id, p);
    },
  };
}

const flight = (id: string, options: CreateOptions, cwd: string): FlightInfo => ({
  id,
  cwd,
  args: options.args ?? [],
  pid: 1,
  exit: null,
  status: 'working',
  statusSince: 0,
  sessionId: null,
  hasConversation: false,
  muted: false,
  notice: null,
  name: options.name ?? null,
  color: '#4e94ce',
  worktree: options.worktree ?? null,
  stopped: false,
  crashSeen: false,
  hooksMissing: false,
  promptPending: false,
  ...(options.constellation ? { constellation: options.constellation } : {}),
  ...(options.role ? { role: options.role } : {}),
  ...(options.task ? { task: options.task } : {}),
});

async function setup(name: string, cap = 2) {
  const fake = fakeRegistry();
  const missions = new MissionService(null, null);
  const gitService = new GitService();
  const created: CreateOptions[] = [];
  const create = async (cwd: string, options: CreateOptions) => {
    created.push(options);
    const f = flight(`f${fake.flights.length + 1}`, options, cwd);
    fake.flights.push(f);
    return f;
  };
  const inbox = new DirectorInbox(fake.registry, missions);
  const outbox = new MemberOutbox(fake.registry, missions, inbox, 10);
  const notes = new NoteBoard();
  const refusals = new RefusedEdits();
  const reports: MemberReports = new Map();
  const s: DirectorServices = {
    registry: fake.registry,
    missions,
    worktrees: new WorktreeService(gitService),
    settings: new SettingsStore(null),
    runGit,
    create,
    landing: new LandingService(),
    outbox,
    notes,
    refusals,
    reports,
    resumable: () => [],
    crew: new CrewState(),
  };
  const { mission, director } = await startMission(
    { ...s, git: gitService, worktreeRepos: new WorktreeRepoStore(null) },
    { repo, goal: 'Add refunds.', name, cap },
    create,
  );
  const me = fake.flights.find((f) => f.id === director.id) as FlightInfo;
  const call = (tool: string, args: Record<string, unknown> = {}) =>
    callDirectorTool(s, me, tool, args);
  return {
    ...fake,
    s,
    missions,
    mission,
    me,
    call,
    inbox,
    outbox,
    notes,
    refusals,
    reports,
    created,
  };
}

const plan = {
  summary: 'Two members.',
  members: [
    { name: 'api', task: 'Endpoint.', owns: ['src/api/**'] },
    { name: 'web', task: 'Form.', owns: ['web'] },
    { name: 'docs', task: 'Docs.' },
  ],
};

describe('Director tool arguments (#306)', () => {
  it('refuse a missing or wrong-typed field with what is wrong, for every tool that takes one', async () => {
    const t = await setup('Bad Args', 3);
    const bad: Record<string, Record<string, unknown>> = {
      propose_plan: { members: 'everyone' },
      start_member: { name: 5 },
      send_member: { name: 'api', text: ['hi'] },
      member_report: {},
      set_owner: { path: 7 },
      stop_member: { name: null },
      land: {},
      log: { text: 3 },
    };
    for (const [tool, args] of Object.entries(bad)) {
      const out = await t.call(tool, args);
      expect(out.isError, tool).toBe(true);
      expect(out.text, tool).toMatch(new RegExp(`^${tool} was called with wrong arguments: `));
    }
  });
});

describe('Director tools', () => {
  it('proposes a plan within the cap, and starts nothing before approval', async () => {
    const t = await setup('Plan One', 3);
    expect((await t.call('propose_plan', { members: [] })).isError).toBe(true);
    const tooBig = await setup('Plan Two', 2);
    expect((await tooBig.call('propose_plan', plan)).text).toMatch(/at most 2/);
    expect((await t.call('propose_plan', plan)).isError).toBeFalsy();
    expect(t.missions.get(t.mission.id)).toMatchObject({
      approved: false,
      owners: [
        { path: 'src/api/**', member: 'api' },
        { path: 'web', member: 'web' },
      ],
    });
    expect((await t.call('start_member', { name: 'api' })).text).toMatch(/not approved/);
    expect(await t.missions.readLog(t.mission.id)).toContainEqual(
      expect.objectContaining({
        kind: 'plan',
        text: expect.stringMatching(/^Plan proposed: api, web, docs/),
      }),
    );
  });

  it('approves no plan while changes to it are asked for, and asks again for a replaced one (#556)', async () => {
    const t = await setup('Plan Change', 3);
    const told: string[] = [];
    const svc = {
      missions: t.missions,
      inbox: { tell: (_id: string, text: string) => told.push(text) },
    };
    const approve = () => approvePlan(svc as never, t.mission.id, () => true, 'user');
    await t.call('propose_plan', plan);
    await askPlanChanges(svc as never, t.mission.id, 'Add a docs member.', 'user');
    expect(told.at(-1)).toMatch(/^The user wants changes to the plan: Add a docs member\./);
    // Approving the old plan now would tell the Director both at once (#556).
    expect(await approve()).toEqual({
      status: 409,
      error: expect.stringMatching(/Changes to this plan were asked for/),
    });
    expect(t.missions.get(t.mission.id)?.approved).toBe(false);
    // The board and the Assistant see it waiting (#575).
    const record = t.missions.get(t.mission.id);
    if (!record) throw new Error('no mission');
    expect(missionInfo(record, []).changesAskedAt).toBeTypeOf('number');
    // A restart before the note reached the Director tells it again, with what was asked.
    told.length = 0;
    tellAskedChanges(t.missions, svc.inbox);
    expect(told).toEqual([
      'Before FlightDirector last stopped, the user asked for changes to the plan: Add a docs member.\nPropose the changed plan with propose_plan.',
    ]);
    // The Director's revision answers the request: it can be approved.
    expect((await t.call('propose_plan', plan)).text).not.toMatch(/replaces/);
    expect(t.missions.get(t.mission.id)?.changes).toBeUndefined();
    told.length = 0;
    tellAskedChanges(t.missions, svc.inbox);
    expect(told).toEqual([]);
    expect(await approve()).toBeNull();
    // A revision of an approved plan says the user must approve it, and so does start_member.
    expect((await t.call('propose_plan', plan)).text).toMatch(
      /^This replaces the plan the user had approved/,
    );
    expect((await t.call('start_member', { name: 'api' })).text).toMatch(
      /plan changed after the user approved it/,
    );
    expect(await approve()).toBeNull();
    expect(t.missions.get(t.mission.id)).toMatchObject({ approved: true });
    expect(t.missions.get(t.mission.id)?.reapprove).toBeUndefined();
  });

  it('starts approved members from the Director branch, once each, within the cap', async () => {
    const t = await setup('Crew Run', 2);
    const two = { summary: '', members: plan.members.slice(0, 2) };
    await t.call('propose_plan', two);
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true }));
    expect((await t.call('start_member', { name: 'nobody' })).text).toMatch(
      /not in the approved plan/,
    );
    const started = await t.call('start_member', { name: 'API' });
    expect(started.isError).toBeFalsy();
    const opts = t.created.at(-1) as CreateOptions;
    expect(opts).toMatchObject({
      name: 'api',
      task: 'Endpoint.',
      constellation: { id: t.mission.id, name: 'Crew Run' },
      worktree: { branch: 'constellation/crew-run/api', base: 'constellation/crew-run/landing' },
    });
    expect(opts.role).toBeUndefined();
    expect(opts.prompt).toContain('You own: src/api/**.');
    expect(existsSync(opts.worktree?.path as string)).toBe(true);
    expect((await t.call('start_member', { name: 'api' })).text).toMatch(/already running/);
    await t.call('start_member', { name: 'web' });
    // A new plan while two still run: its member waits for a free place.
    await t.call('propose_plan', { summary: '', members: [plan.members[2]] });
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true }));
    expect((await t.call('start_member', { name: 'docs' })).text).toMatch(
      /the most this mission allows/,
    );
  });

  it("puts the repo's setup step first in each member's prompt, and names what was not copied (#639)", async () => {
    const t = await setup('Set up', 3);
    t.s.repoDefaults = {
      forRepo: async () => ({ setup: 'pnpm install', copyFiles: ['nope.env'] }),
    } as unknown as NonNullable<DirectorServices['repoDefaults']>;
    await t.call('propose_plan', plan);
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true }));
    const res = await t.call('start_member', { name: 'api' });
    expect(res.text).toContain('Not copied into its worktree: nope.env (it is not there)');
    const member = t.created.at(-1);
    expect(member?.prompt).toMatch(/^Before anything else, .*: pnpm install\n\nYou are api/);
    expect(member).toMatchObject({ settingUp: true, notCopied: [{ path: 'nope.env' }] });
  });

  it('starts a member once when asked twice at the same moment, and holds the cap', async () => {
    const t = await setup('At Once', 3);
    await t.call('propose_plan', plan);
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true, cap: 2 }));
    const before = t.created.length;
    const answers = await Promise.all([
      t.call('start_member', { name: 'api' }),
      t.call('start_member', { name: 'api' }),
      t.call('start_member', { name: 'web' }),
      t.call('start_member', { name: 'docs' }),
    ]);
    // A failure shows each answer, so an unexpected one names its reason.
    expect(
      answers.map((a) => Boolean(a.isError)),
      answers.map((a) => a.text).join('\n'),
    ).toEqual([false, true, false, true]);
    expect(answers[1]?.text).toMatch(/already running/);
    expect(answers[3]?.text).toMatch(/the most this mission allows/);
    expect(t.created.length - before).toBe(2);
  });

  it('counts a member whose flight exists once, while its start is still returning (#612)', async () => {
    const t = await setup('Counted Once', 3);
    await t.call('propose_plan', plan);
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true, cap: 2 }));
    expect((await t.call('start_member', { name: 'api' })).isError).toBeFalsy();
    // As in the moment after api's flight is made and before its start_member has returned.
    t.s.crew.starting.set(t.mission.id, new Set(['api']));
    expect((await t.call('start_member', { name: 'web' })).isError).toBeFalsy();
    t.s.crew.starting.delete(t.mission.id);
  });

  it('removes the worktree it made for a member that failed to start, and keeps one it reused (#305)', async () => {
    const t = await setup('Failed Start', 3);
    await t.call('propose_plan', plan);
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true }));
    const tried: string[] = [];
    t.s.create = async (cwd) => {
      // The worktree is there when the flight start fails.
      if (existsSync(cwd)) tried.push(cwd);
      throw new Error('claude is not installed');
    };
    const made = await t.call('start_member', { name: 'api' });
    expect(tried).toHaveLength(1);
    expect(existsSync(tried[0] as string)).toBe(false);
    expect(made).toMatchObject({
      isError: true,
      text: expect.stringMatching(/Could not start api/),
    });
    // The mission's own log says so too, not only the Director (#465).
    expect(await t.missions.readLog(t.mission.id)).toContainEqual(
      expect.objectContaining({
        kind: 'member',
        member: 'api',
        text: expect.stringMatching(/^Could not start api: claude is not installed/),
      }),
    );
    const apiTree = path.join(
      path.dirname(repo),
      '.flights',
      path.basename(repo),
      'failed-start-api',
    );
    expect(existsSync(apiTree)).toBe(false);

    // A worktree that was there already (a member started before) is kept.
    const kept = await t.s.worktrees.ensure(repo, 'failed-start-web', {
      branch: 'constellation/failed-start/web',
      base: 'constellation/failed-start/landing',
    });
    expect((await t.call('start_member', { name: 'web' })).isError).toBe(true);
    expect(existsSync(kept.worktree.path)).toBe(true);
  });

  it('starts a member with the task and files of the plan approved during its checkout (#373)', async () => {
    const t = await setup('Replanned', 3);
    await t.call('propose_plan', plan);
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true }));
    const ensure = t.s.worktrees.ensure.bind(t.s.worktrees);
    t.s.worktrees.ensure = async (...args) => {
      const made = await ensure(...args);
      await t.missions.update(t.mission.id, (r) => ({
        ...r,
        plan: {
          summary: '',
          members: [{ name: 'api', task: 'Webhooks.', owns: ['src/hooks/**'] }],
        },
      }));
      return made;
    };
    expect((await t.call('start_member', { name: 'api' })).isError).toBeFalsy();
    const opts = t.created.at(-1) as CreateOptions;
    expect(opts.task).toBe('Webhooks.');
    expect(opts.prompt).toContain('Webhooks.');
    expect(opts.prompt).toContain('src/hooks/**');
    expect(opts.prompt).not.toContain('Endpoint.');
  });

  it('does not start a member whose mission ended or was re-planned during its checkout', async () => {
    const t = await setup('Slow Checkout', 3);
    await t.call('propose_plan', plan);
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true }));
    const ensure = t.s.worktrees.ensure.bind(t.s.worktrees);
    const remove = t.s.worktrees.remove.bind(t.s.worktrees);
    const removed: string[] = [];
    t.s.worktrees.remove = async (w, force) => {
      removed.push(path.basename(w.path));
      return remove(w, force);
    };
    let during: () => Promise<unknown> = async () => {};
    t.s.worktrees.ensure = async (...args) => {
      const made = await ensure(...args);
      await during();
      return made;
    };
    const before = t.created.length;

    during = () =>
      t.missions.update(t.mission.id, (r) => ({
        ...r,
        plan: { summary: '', members: [{ name: 'web', task: 'Form.', owns: ['web'] }] },
      }));
    expect((await t.call('start_member', { name: 'api' })).text).toMatch(
      /no longer in the approved plan/,
    );
    during = () => t.missions.update(t.mission.id, (r) => ({ ...r, approved: false }));
    expect((await t.call('start_member', { name: 'web' })).text).toMatch(/not approved/);
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true }));
    during = () => t.missions.update(t.mission.id, (r) => ({ ...r, abandonedAt: Date.now() }));
    expect((await t.call('start_member', { name: 'web' })).text).toMatch(/mission is over/);

    expect(t.created.length).toBe(before);
    expect(removed).toEqual(['slow-checkout-api', 'slow-checkout-web', 'slow-checkout-web']);
  });

  it('does not start a member that started meanwhile, or past the cap, during its checkout (#501)', async () => {
    const t = await setup('Busy Checkout', 1);
    await t.missions.update(t.mission.id, (r) => ({
      ...r,
      plan: {
        summary: '',
        members: [
          { name: 'api', task: 'Endpoint.', owns: ['src/api/**'] },
          { name: 'web', task: 'Form.', owns: ['web'] },
        ],
      },
      approved: true,
    }));
    const ensure = t.s.worktrees.ensure.bind(t.s.worktrees);
    let during: () => void = () => {};
    t.s.worktrees.ensure = async (...args) => {
      const made = await ensure(...args);
      during();
      return made;
    };
    const constellation = { id: t.mission.id, name: t.mission.name };
    const before = t.created.length;
    // The user resumed api's old row while its worktree was made.
    during = () => {
      t.flights.push(flight('resumed', { name: 'api', constellation }, 'D:\\x\\api'));
    };
    expect((await t.call('start_member', { name: 'api' })).text).toMatch(/api is already running/);
    // web's check passed with nobody running; by the time its worktree is made, api runs.
    t.flights.splice(
      t.flights.findIndex((f) => f.id === 'resumed'),
      1,
    );
    during = () => {
      t.flights.push(flight('resumed', { name: 'api', constellation }, 'D:\\x\\api'));
    };
    expect((await t.call('start_member', { name: 'web' })).text).toMatch(
      /1 members are running, the most this mission allows/,
    );
    expect(t.created.length).toBe(before);
  });

  it('refuses a plan whose members would share a branch or take the Director folder', async () => {
    const t = await setup('Names', 3);
    const two = (a: string, b: string) => ({
      summary: '',
      members: [
        { name: a, task: 'One.', owns: [] },
        { name: b, task: 'Two.', owns: [] },
      ],
    });
    expect((await t.call('propose_plan', two('api v1', 'api-v1'))).text).toMatch(/share a branch/);
    expect((await t.call('propose_plan', two('api', 'Director'))).text).toMatch(/Flight Director/);
    expect(t.missions.get(t.mission.id)?.plan).toBeNull();
  });

  it('keeps only the newest notes for a Director that cannot take them', async () => {
    const t = await setup('Notes', 2);
    const inbox = new DirectorInbox(
      { list: () => [], onChange: () => undefined } as unknown as FlightRegistry,
      t.missions,
    );
    for (let i = 0; i < MAX_QUEUED_NOTES + 5; i++) inbox.tell(t.mission.id, `note ${i}`);
    const queued = inbox.queued(t.mission.id);
    expect(queued).toHaveLength(MAX_QUEUED_NOTES);
    expect(queued[0]).toBe('note 5');
    inbox.dispose();
  });

  it('sends to an idle or done member, moves ownership, stops, and logs', async () => {
    const t = await setup('Steer', 3);
    await t.call('propose_plan', plan);
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true }));
    await t.call('start_member', { name: 'api' });
    const api = t.flights.at(-1) as FlightInfo;
    api.status = 'done';
    expect((await t.call('send_member', { name: 'api', text: 'Go on.' })).text).toBe(
      'Sent to api.',
    );
    expect(t.prompts).toEqual([{ id: api.id, text: 'Go on.' }]);
    // Never a note Claude Code reads as a command: a `!` line runs with no permission prompt.
    for (const text of ['!whoami', '/permissions', '#remember', ' ​!dir']) {
      const refused = await t.call('send_member', { name: 'api', text });
      expect(refused.isError).toBe(true);
      expect(refused.text).toMatch(/may not start with/);
    }
    expect(t.prompts).toHaveLength(1);
    expect((await t.call('set_owner', { path: '../x', member: 'api' })).isError).toBe(true);
    await t.call('set_owner', { path: 'web', member: 'api' });
    await t.call('set_owner', { path: 'src/api/**' });
    expect(t.missions.get(t.mission.id)?.owners).toEqual([{ path: 'web', member: 'api' }]);
    // A full owner list is an answer the Director can read, not a failed request.
    const full = Array.from({ length: 2400 }, (_, i) => ({ path: `gen/${i}.ts`, member: 'api' }));
    await t.missions.update(t.mission.id, (r) => ({ ...r, owners: full }));
    expect((await t.call('set_owner', { path: 'one/more.ts', member: 'api' })).text).toMatch(
      /already keeps 2400 owned paths/,
    );
    expect((await t.call('set_owner', { path: 'gen/0.ts', member: 'web' })).isError).toBeFalsy();
    await t.missions.update(t.mission.id, (r) => ({
      ...r,
      owners: [{ path: 'web', member: 'api' }],
    }));
    expect((await t.call('stop_member', { name: 'api' })).isError).toBeFalsy();
    expect(api.stopped).toBe(true);
    // Only stop_member marks a flight as left out on purpose, which landing goes by.
    expect(t.missions.get(t.mission.id)?.directorStopped).toEqual([api.id]);
    // And by branch, which outlives its row and a restart (#370).
    expect(t.missions.get(t.mission.id)?.leftOut).toEqual(['constellation/steer/api']);
    await t.call('log', { text: 'Merged api.' });
    const status = JSON.parse((await t.call('crew_status')).text);
    expect(status.members.map((m: { name: string; status: string }) => [m.name, m.status])).toEqual(
      [
        ['api', 'stopped'],
        ['web', 'not started'],
        ['docs', 'not started'],
      ],
    );
    expect(status.members[0]).toMatchObject({ commitsNotInYourBranch: 0, owns: ['web'] });
    // Started again, it is no longer left out.
    expect((await t.call('start_member', { name: 'api' })).isError).toBeFalsy();
    expect(t.missions.get(t.mission.id)?.leftOut).toEqual([]);
  });

  it('tells the Director a member with no edit and no commit is setting up', async () => {
    const t = await setup('Setting Up', 3);
    await t.call('propose_plan', plan);
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true }));
    await t.call('start_member', { name: 'api' });
    const api = t.flights.at(-1) as FlightInfo;
    const status = async () =>
      JSON.parse((await t.call('crew_status')).text).members[0].status as string;
    expect(await status()).toBe('setting up');
    api.touched = ['src/refunds.ts'];
    expect(await status()).toBe('working');
    api.touched = [];
    api.status = 'done';
    expect(await status()).toBe('done');
  });

  it('lists the notes members posted since the last crew_status, once', async () => {
    const t = await setup('New Notes', 3);
    await t.call('propose_plan', plan);
    t.notes.post(
      t.mission.id,
      'f9',
      'web',
      'I need src/api/types.ts opened.',
      Date.UTC(2026, 11, 2),
    );
    t.notes.post(t.mission.id, t.me.id, 'Flight Director', 'Opened.', 0);
    t.notes.post('another-mission', 'f8', 'api', 'Not yours.', 0);
    const first = JSON.parse((await t.call('crew_status')).text);
    expect(first.notesSinceLastCall).toEqual([
      { from: 'web', text: 'I need src/api/types.ts opened.', at: '2026-12-02T00:00:00.000Z' },
    ]);
    expect(JSON.parse((await t.call('crew_status')).text).notesSinceLastCall).toEqual([]);
    t.notes.post(t.mission.id, 'f9', 'web', 'Thanks.', 0);
    expect(JSON.parse((await t.call('crew_status')).text).notesSinceLastCall).toMatchObject([
      { from: 'web', text: 'Thanks.' },
    ]);
  });

  it('tells a member it can retry when set_owner opens a file it was refused', async () => {
    const t = await setup('Reopen', 3);
    await t.call('propose_plan', plan);
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true }));
    await t.call('start_member', { name: 'web' });
    const web = t.flights.at(-1) as FlightInfo;
    await t.call('start_member', { name: 'docs' });
    const docs = t.flights.at(-1) as FlightInfo;
    t.refusals.add(t.mission.id, 'web', 'src/api/types.ts');
    t.refusals.add(t.mission.id, 'docs', 'src/api/types.ts');
    t.refusals.add(t.mission.id, 'docs', 'web/Form.tsx');
    // A change that opens nothing they were refused tells nobody.
    expect((await t.call('set_owner', { path: 'README.md', member: 'api' })).text).toBe(
      'README.md now belongs to api.',
    );
    // web is working, so its note is held for its turn end; docs is idle and is told at once.
    docs.status = 'idle';
    const moved = await t.call('set_owner', { path: 'src/api/**' });
    expect(moved.text).toBe(
      'src/api/** now belongs to nobody. web was refused src/api/types.ts earlier and is told when its turn ends that it can retry. docs was refused src/api/types.ts earlier and has been told that it can retry.',
    );
    expect(t.prompts).toEqual([
      {
        id: docs.id,
        text: expect.stringMatching(/refused an edit to src\/api\/types\.ts; you can/),
      },
    ]);
    expect(t.outbox.held(web.id)).toMatch(/^\[FlightDirector\] .*src\/api\/types\.ts.*try again/);
    // Told once: the same change again says nothing more, and web/Form.tsx is still web's.
    expect((await t.call('set_owner', { path: 'src/api/**' })).text).toBe(
      'src/api/** now belongs to nobody.',
    );
    t.outbox.dispose();
  });

  it('lands only a mission whose plan the user approved, and starts nobody after landing', async () => {
    const t = await setup('Land It', 3);
    const dir = t.me.worktree?.path as string;
    writeFileSync(path.join(dir, 'refunds.txt'), 'refunds\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'refunds');
    const before = git(repo, 'rev-parse', 'main');
    // No plan at all, then a plan the user has not approved: the base stays where it is.
    expect((await t.call('land', { summary: 'Done.' })).text).toMatch(/has not approved a plan/);
    await t.call('propose_plan', plan);
    expect((await t.call('land', { summary: 'Done.' })).text).toMatch(/waiting for the user/);
    expect(git(repo, 'rev-parse', 'main')).toBe(before);
    expect(t.missions.get(t.mission.id)?.landedAt).toBeNull();
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true }));
    // A refusal only the user can clear is kept for the board, until a landing succeeds.
    writeFileSync(path.join(repo, 'README.md'), 'mine\n');
    expect((await t.call('land', { summary: 'Done.' })).text).toMatch(/uncommitted changes/);
    expect(t.missions.get(t.mission.id)?.landRefused).toMatch(/uncommitted changes/);
    git(repo, 'checkout', '-q', '--', 'README.md');
    // The daemon's own git failing is on the board and in the log too, not only told (#589).
    const land = t.s.landing.land.bind(t.s.landing);
    t.s.landing.land = async () => {
      throw new Error('index.lock is held');
    };
    expect((await t.call('land', { summary: 'Done.' })).text).toMatch(
      /^Could not land: index\.lock is held/,
    );
    expect(t.missions.get(t.mission.id)?.landRefused).toMatch(/index\.lock is held/);
    expect((await t.missions.readLog(t.mission.id)).at(-1)?.text).toMatch(/index\.lock is held/);
    t.s.landing.land = land;
    const landed = await t.call('land', { summary: 'Done.' });
    expect(landed.isError).toBeFalsy();
    expect(landed.text).toMatch(/^Landed 1 commit on main/);
    // After landing it says what the brief says: nothing on its own, follow-up on the user's word.
    expect(landed.text).toContain('start nothing on your own');
    expect(landed.text).toContain(AFTER_LANDING);
    expect(landed.text).toContain('on main in the folder where it is checked out');
    expect(landed.text).not.toMatch(/do not change files/);
    expect(t.missions.get(t.mission.id)?.landRefused).toBeUndefined();
    expect((await t.call('propose_plan', plan)).text).toMatch(/already landed/);
    expect((await t.call('crew_status', {})).isError).toBeFalsy();
    expect(git(repo, 'rev-parse', 'main')).toBe(git(dir, 'rev-parse', 'HEAD'));
    expect((await t.call('start_member', { name: 'api' })).text).toMatch(/already landed/);
    expect((await t.call('land', { summary: 'Again.' })).text).toMatch(/already landed/);
    expect(t.created.filter((c) => c.name === 'api')).toEqual([]);
  });

  it('does not let the user abandon a mission while its land call is running (#369)', async () => {
    const t = await setup('Land Race', 3);
    await t.call('propose_plan', plan);
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true }));
    let finish: (v: LandResult) => void = () => {};
    t.s.landing.land = () => new Promise((resolve) => (finish = resolve));
    const landing = t.call('land', { summary: 'Done.' });
    await vi.waitFor(() => expect(t.s.crew.landing.has(t.mission.id)).toBe(true));
    const cleanup = vi.fn(async () => {});
    await expect(abandonMission(t.s, t.mission.id, cleanup)).rejects.toThrow(
      /landing this mission/,
    );
    expect(cleanup).not.toHaveBeenCalled();
    finish({ landed: true, base: 'main', commits: 1, how: 'ref' });
    expect((await landing).text).toMatch(/^Landed 1 commit on main/);
    const record = t.missions.get(t.mission.id);
    expect(record?.landedAt).toEqual(expect.any(Number));
    expect(record?.abandonedAt).toBeUndefined();
    expect(t.s.crew.landing.has(t.mission.id)).toBe(false);
  });

  it('hands a tool only the arguments its schema checked (#343)', () => {
    expect(toolArguments(DIRECTOR_INPUTS, 'log', { text: 'Merged api.', extra: 1 })).toEqual({
      args: { text: 'Merged api.' },
    });
    expect(toolArguments(DIRECTOR_INPUTS, 'log', { text: 7 })).toEqual({
      error: expect.stringMatching(/^log was called with wrong arguments: text:/),
    });
    expect(toolArguments(DIRECTOR_INPUTS, 'no_such_tool', { a: 1 })).toEqual({ args: { a: 1 } });
  });

  it('refuses a member using a Director tool', async () => {
    const t = await setup('Guard', 3);
    const member = { ...t.me, role: undefined, id: 'member' } as FlightInfo;
    const out = await callDirectorTool(t.s, member, 'crew_status', {});
    expect(out).toMatchObject({ isError: true });
  });
});

describe('MemberOutbox', () => {
  const crewOf = async (name: string) => {
    const t = await setup(name, 3);
    wireDirectorNotes(t.registry, t.missions, t.inbox, t.outbox, t.reports);
    await t.call('propose_plan', plan);
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true }));
    await t.call('start_member', { name: 'api' });
    const api = t.flights.at(-1) as FlightInfo;
    const dir = t.flights.find((f) => f.id === t.me.id) as FlightInfo;
    // An idle Director takes its notes at once, so the order they are typed in shows.
    dir.status = 'idle';
    return { ...t, api, dir };
  };

  it("tells the Director when a member's turn ends on an API error (#300)", async () => {
    const t = await crewOf('Limits');
    t.hook(t.api.id, {
      hook_event_name: 'StopFailure',
      error: 'rate_limit',
      error_details: 'resets 3pm',
    });
    const told = [...t.inbox.queued(t.mission.id), ...t.prompts.map((p) => p.text)].join('\n');
    expect(told).toMatch(
      /api's turn ended on an API error, not finished: Usage limit reached: resets 3pm/,
    );
    expect(await t.missions.readLog(t.mission.id)).toContainEqual(
      expect.objectContaining({
        kind: 'member',
        member: 'api',
        text: 'Its turn ended on an API error: Usage limit reached: resets 3pm',
      }),
    );
  });

  it('holds a note for a working member and types it at its turn end, before the Director hears', async () => {
    const t = await crewOf('Hold');
    expect((await t.call('send_member', { name: 'api', text: 'Use v2.' })).text).toBe(
      'held until api finishes its turn',
    );
    expect((await t.call('send_member', { name: 'api', text: 'And v3.' })).text).toBe(
      'held until api finishes its turn, with the note already held for it',
    );
    expect(t.prompts).toEqual([]);
    // The Stop arrives while the member still counts as working; the flight list changes after.
    t.hook(t.api.id, { hook_event_name: 'Stop', last_assistant_message: 'Done.' });
    expect(t.prompts).toEqual([]);
    t.api.status = 'done';
    t.change();
    expect(t.prompts).toEqual([
      { id: t.api.id, text: 'Use v2.\n\nAnd v3.' },
      {
        id: t.dir.id,
        text: '[FlightDirector] api finished a turn and was then given the note held for it, so it is working again: Done.',
      },
    ]);
    expect(t.outbox.held(t.api.id)).toBeUndefined();
    const log = (await t.missions.readLog(t.mission.id)).map((l) => l.text);
    expect(log).toContain('Held until its turn ends: Use v2.');
    expect(log).toContain('Its turn ended, so the held note was sent.');
  });

  it('never types over a prompt in progress, and says so when the turn ends', async () => {
    const t = await crewOf('Draft Hold');
    const drafts = (t.registry as unknown as { drafts: Set<string> }).drafts;
    // Done, but the user is writing in its tile: held, not pasted into their words.
    t.api.status = 'done';
    drafts.add(t.api.id);
    expect((await t.call('send_member', { name: 'api', text: 'Rebase.' })).text).toBe(
      'held until api finishes its turn',
    );
    t.hook(t.api.id, { hook_event_name: 'Stop', last_assistant_message: 'Done.' });
    await vi.waitFor(() =>
      expect(t.prompts).toEqual([
        {
          id: t.dir.id,
          text: '[FlightDirector] api finished a turn (the note held for it is not typed yet): Done.',
        },
      ]),
    );
    drafts.clear();
    await vi.waitFor(() => expect(t.prompts.at(-1)).toEqual({ id: t.api.id, text: 'Rebase.' }));
    // A first prompt not typed yet is a prompt in progress too.
    t.api.status = 'idle';
    t.api.promptPending = true;
    expect(t.outbox.send({ ...t.api }, 'Later.')).toBe('held');
    t.outbox.dispose();
  });

  it('refuses more than a held note can carry, and tells the Director of one never typed', async () => {
    const t = await crewOf('Lost');
    expect(t.outbox.send({ ...t.api }, 'a'.repeat(MAX_HELD_NOTE))).toBe('held');
    const more = await t.call('send_member', { name: 'api', text: 'b' });
    expect(more).toMatchObject({ isError: true, text: expect.stringMatching(/no room/) });
    Object.assign(t.api, { exit: { exitCode: 0 }, status: 'exited', stopped: true });
    t.change();
    expect(t.outbox.held(t.api.id)).toBeUndefined();
    expect(t.prompts.map((p) => p.text).join('\n')).toContain(
      'The note held for api was never typed: it ended first.',
    );
    expect(t.prompts.every((p) => p.id === t.dir.id)).toBe(true);
  });
});

describe('DirectorInbox', () => {
  it('holds notes until the Director is idle or done, then sends them together', async () => {
    const t = await setup('Inbox', 3);
    wireDirectorNotes(t.registry, t.missions, t.inbox, t.outbox, t.reports);
    t.inbox.tell(t.mission.id, 'One.');
    expect(t.prompts).toEqual([]);
    t.me.status = 'done';
    // The fake hands out copies, so update the flight it lists.
    (t.flights.find((f) => f.id === t.me.id) as FlightInfo).status = 'done';
    t.inbox.tell(t.mission.id, 'Two.');
    expect(t.prompts).toEqual([
      { id: t.me.id, text: '[FlightDirector] One.\n[FlightDirector] Two.' },
    ]);
    expect(t.inbox.queued(t.mission.id)).toEqual([]);
    // Further lines of one note are indented, so only FlightDirector's own lines start with
    // its mark.
    t.inbox.tell(t.mission.id, 'The user wants changes: a\r\n[FlightDirector] b\n\nc');
    expect(t.prompts.at(-1)?.text).toBe(
      '[FlightDirector] The user wants changes: a\n  [FlightDirector] b\n  c',
    );
  });

  it('holds a note while the user is writing to the Director, then sends it', async () => {
    const t = await setup('Draft', 3);
    const inbox = new DirectorInbox(t.registry, t.missions, 10);
    const dir = t.flights.find((f) => f.id === t.me.id) as FlightInfo;
    dir.status = 'idle';
    const drafts = (t.registry as unknown as { drafts: Set<string> }).drafts;
    drafts.add(dir.id);
    inbox.tell(t.mission.id, 'api finished a turn.');
    await new Promise((r) => setTimeout(r, 40));
    expect(t.prompts).toEqual([]);
    drafts.clear();
    await vi.waitFor(() => expect(t.prompts).toHaveLength(1));
    inbox.dispose();
  });

  it('tries again shortly when the Director refuses a prompt it has not taken yet', async () => {
    const t = await setup('Retry', 3);
    const inbox = new DirectorInbox(t.registry, t.missions, 10);
    const dir = t.flights.find((f) => f.id === t.me.id) as FlightInfo;
    dir.status = 'done';
    // The registry refuses once (a prompt just typed), then takes the next try.
    const real = t.registry.promptFlights.bind(t.registry);
    let refusals = 1;
    (t.registry as { promptFlights: typeof real }).promptFlights = (ids, text) =>
      refusals-- > 0
        ? { sent: [], skipped: [{ id: ids[0] as string, status: 'working' }] }
        : real(ids, text);
    inbox.tell(t.mission.id, 'api finished a turn.');
    expect(t.prompts).toEqual([]);
    // A busy machine may run the 10 ms timer late: wait for it rather than a fixed time (#623).
    await vi.waitFor(() =>
      expect(t.prompts).toEqual([{ id: dir.id, text: '[FlightDirector] api finished a turn.' }]),
    );
    inbox.dispose();
  });

  it('tells the Director when a member finishes a turn or ends', async () => {
    const t = await setup('Notes', 3);
    wireDirectorNotes(t.registry, t.missions, t.inbox, t.outbox, t.reports);
    await t.call('propose_plan', plan);
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true }));
    await t.call('start_member', { name: 'web' });
    const web = t.flights.at(-1) as FlightInfo;
    t.hook(web.id, { hook_event_name: 'Stop', last_assistant_message: 'Built   the form.' });
    expect(t.inbox.queued(t.mission.id)).toEqual(['web finished a turn: Built the form.']);
    Object.assign(web, { exit: { exitCode: 1 }, status: 'error' });
    t.change();
    expect(t.inbox.queued(t.mission.id)).toContain('web exited (code 1).');
  });

  it('tells a mission that is over nothing more of its crew (#488)', async () => {
    const t = await setup('Over', 3);
    wireDirectorNotes(t.registry, t.missions, t.inbox, t.outbox, t.reports);
    await t.call('propose_plan', plan);
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true }));
    await t.call('start_member', { name: 'web' });
    const web = t.flights.at(-1) as FlightInfo;
    // A note held for web, then the mission lands while web is still on its turn.
    expect((await t.call('send_member', { name: 'web', text: 'Also docs.' })).text).toMatch(
      /^held until web finishes its turn/,
    );
    const logged = (await t.missions.readLog(t.mission.id)).length;
    await t.missions.update(t.mission.id, (r) => ({ ...r, landedAt: 1 }));
    t.inbox.tell(t.mission.id, 'Queued before the landing.');
    t.hook(web.id, { hook_event_name: 'Stop', last_assistant_message: 'Late.' });
    t.hook(web.id, { hook_event_name: 'StopFailure', error: 'rate_limit' });
    web.status = 'done';
    t.change();
    (t.flights.find((f) => f.id === t.me.id) as FlightInfo).status = 'idle';
    t.change();
    expect(t.inbox.queued(t.mission.id)).toEqual([]);
    expect(t.prompts).toEqual([]);
    expect(await t.missions.readLog(t.mission.id)).toHaveLength(logged);
  });

  it('cuts a turn report only when it is very long, and says how much is missing', () => {
    expect(turnReport('  Built\n\nthe   form. ', 'web')).toBe('Built the form.');
    expect(turnReport('a'.repeat(MAX_TURN_REPORT), 'web')).toHaveLength(MAX_TURN_REPORT);
    expect(turnReport(`${'a'.repeat(MAX_TURN_REPORT)}bcd`, 'web')).toBe(
      `${'a'.repeat(MAX_TURN_REPORT)} [cut here: 3 more characters; member_report("web") returns it all]`,
    );
    expect(turnReport('', 'web')).toBe('');
  });

  it('types the Director the whole report, logs a short form, and keeps it all for member_report (#220)', async () => {
    const t = await setup('Reports', 3);
    wireDirectorNotes(t.registry, t.missions, t.inbox, t.outbox, t.reports);
    await t.call('propose_plan', plan);
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true }));
    expect((await t.call('member_report', { name: 'web' })).text).toMatch(/has not been started/);
    expect((await t.call('member_report', { name: 'nobody' })).text).toMatch(/not a member/);
    await t.call('start_member', { name: 'web' });
    const web = t.flights.at(-1) as FlightInfo;
    expect(await t.call('member_report', { name: 'web' })).toMatchObject({
      isError: true,
      text: expect.stringMatching(/has not finished a turn/),
    });
    // Caveats come last in a report: the end must reach the Director.
    const report = `Done.\n\n${'Detail. '.repeat(100)}\nThings to know: the hookup in server.ts is missing.`;
    t.hook(web.id, { hook_event_name: 'Stop', last_assistant_message: report });
    const [typed] = t.inbox.queued(t.mission.id);
    expect(typed).toMatch(/^web finished a turn: Done\. Detail\./);
    expect(typed).toMatch(/Things to know: the hookup in server\.ts is missing\.$/);
    const logged = (await t.missions.readLog(t.mission.id)).at(-1);
    expect(logged?.text).toHaveLength('Finished a turn: '.length + 300);
    expect((await t.call('member_report', { name: 'WEB' })).text).toBe(report);
    // A very long one is cut for the prompt, with what is missing; the tool still has it all.
    const long = `${'x'.repeat(MAX_TURN_REPORT + 50)} The end.`;
    t.hook(web.id, { hook_event_name: 'Stop', last_assistant_message: long });
    expect(t.inbox.queued(t.mission.id).at(-1)).toMatch(
      /x \[cut here: 59 more characters; member_report\("web"\) returns it all\]$/,
    );
    expect((await t.call('member_report', { name: 'web' })).text).toBe(long);
    // Still readable once the mission is over, and gone with the flight's row.
    await t.missions.update(t.mission.id, (r) => ({ ...r, landedAt: 1 }));
    expect((await t.call('member_report', { name: 'web' })).isError).toBeFalsy();
    t.flights.splice(t.flights.indexOf(web), 1);
    t.change();
    expect(t.reports.size).toBe(0);
  });

  it('refuses member_report to a member', async () => {
    const t = await setup('Report Guard', 3);
    const member = { ...t.me, role: undefined, id: 'member' } as FlightInfo;
    expect(await callDirectorTool(t.s, member, 'member_report', { name: 'web' })).toMatchObject({
      isError: true,
      text: expect.stringMatching(/Only a mission's Flight Director/),
    });
  });
});

describe('a paused mission (#510)', () => {
  const pauseWith = (t: Awaited<ReturnType<typeof setup>>, paused: boolean) =>
    setMissionPaused(
      { missions: t.missions, inbox: t.inbox, outbox: t.outbox },
      t.mission.id,
      paused,
    );

  it('refuses start_member, send_member, and land, and lets reading, logging, and stop_member go on', async () => {
    const t = await setup('Paused', 3);
    await t.call('propose_plan', plan);
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true }));
    await t.call('start_member', { name: 'api' });
    const api = t.flights.at(-1) as FlightInfo;
    api.status = 'done';
    expect(await pauseWith(t, true)).toBeNull();
    for (const [tool, args] of [
      ['start_member', { name: 'web' }],
      ['send_member', { name: 'api', text: 'Go on.' }],
      ['land', { summary: 'Done.' }],
    ] as const) {
      const answer = await t.call(tool, args);
      expect([tool, answer.isError]).toEqual([tool, true]);
      expect(answer.text).toMatch(/^The user paused this mission, so \w+ is refused\. Wait/);
    }
    expect(t.prompts).toEqual([]);
    expect(t.created.filter((c) => c.name === 'web')).toEqual([]);
    expect(t.missions.get(t.mission.id)?.landedAt).toBeNull();
    expect((await t.call('crew_status')).isError).toBeFalsy();
    expect((await t.call('log', { text: 'Waiting for the user.' })).isError).toBeFalsy();
    // Stopping only takes work away, so it still works.
    expect((await t.call('stop_member', { name: 'api' })).isError).toBeFalsy();
    expect(api.stopped).toBe(true);

    expect(await pauseWith(t, false)).toBeNull();
    expect((await t.call('start_member', { name: 'web' })).isError).toBeFalsy();
    const log = (await t.missions.readLog(t.mission.id)).map((e) => e.text);
    expect(log).toContain('You paused the mission.');
    expect(log).toContain('You resumed the mission.');
  });

  it('does not start a member when the user pauses during its checkout', async () => {
    const t = await setup('Paused Checkout', 3);
    await t.call('propose_plan', plan);
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true }));
    const starting = t.call('start_member', { name: 'api' });
    await pauseWith(t, true);
    const answer = await starting;
    expect(answer.isError).toBe(true);
    expect(answer.text).toMatch(/api was not started: The user paused this mission/);
    expect(t.created.filter((c) => c.name === 'api')).toEqual([]);
  });

  it("holds the Director's notes and a member's prompt, and types them together on resume", async () => {
    const t = await setup('Held', 3);
    await t.call('propose_plan', plan);
    await t.missions.update(t.mission.id, (r) => ({ ...r, approved: true }));
    await t.call('start_member', { name: 'api' });
    const api = t.flights.at(-1) as FlightInfo;
    const dir = t.flights.find((f) => f.id === t.me.id) as FlightInfo;
    dir.status = 'done';
    api.status = 'done';
    await pauseWith(t, true);
    t.inbox.tell(t.mission.id, 'api finished a turn: Endpoint built.');
    t.inbox.tell(t.mission.id, 'web left a note: Which route?');
    // A note for a member that could take it now is held too: nothing new starts while paused.
    expect(t.outbox.send(api, 'Merge the landing branch.')).toBe('held');
    t.change();
    await new Promise((r) => setTimeout(r, 30));
    expect(t.prompts).toEqual([]);
    expect(t.inbox.queued(t.mission.id)).toHaveLength(2);
    expect(t.outbox.held(api.id)).toBe('Merge the landing branch.');

    await pauseWith(t, false);
    expect(t.prompts).toEqual([
      {
        id: dir.id,
        text: [
          '[FlightDirector] api finished a turn: Endpoint built.',
          '[FlightDirector] web left a note: Which route?',
          '[FlightDirector] The user resumed the mission. The notes above came while it was paused. start_member, send_member, and land work again.',
        ].join('\n'),
      },
      { id: api.id, text: 'Merge the landing branch.' },
    ]);
    expect(t.inbox.queued(t.mission.id)).toEqual([]);
    expect(t.outbox.held(api.id)).toBeUndefined();
  });
});

describe('record_check and the check before landing (#510)', () => {
  /** A mission with one commit on the Director's branch and its plan approved. */
  async function ready(name: string, requireCheck: boolean) {
    const t = await setup(name, 3);
    const dir = t.me.worktree?.path as string;
    // A file of its own: an earlier test's landing put others on main.
    writeFileSync(path.join(dir, `${name}.txt`), 'work\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', name);
    await t.call('propose_plan', plan);
    await t.missions.update(t.mission.id, (r) => ({
      ...r,
      approved: true,
      ...(requireCheck ? { requireCheck: true } : {}),
    }));
    return { ...t, dir, tip: git(dir, 'rev-parse', 'HEAD').trim() };
  }

  it("records a check only of the landing branch's tip, by full sha or a prefix of 7 or more", async () => {
    const t = await ready('Check Tip', false);
    const before = git(repo, 'rev-parse', 'main').trim();
    for (const commit of [before, t.tip.slice(0, 6), 'HEAD', '', `${t.tip}0`]) {
      const answer = await t.call('record_check', { commit, summary: 'pnpm test passed.' });
      expect([commit, answer.isError]).toEqual([commit, true]);
      expect(answer.text).toContain(`is at ${t.tip}`);
    }
    expect(t.missions.get(t.mission.id)?.check).toBeUndefined();
    expect((await t.call('record_check', { commit: t.tip, summary: '' })).isError).toBe(true);

    const short = await t.call('record_check', {
      commit: t.tip.slice(0, 7).toUpperCase(),
      summary: 'pnpm test: 120 passed.',
    });
    expect(short.isError).toBeFalsy();
    expect(t.missions.get(t.mission.id)?.check).toEqual({
      commit: t.tip,
      summary: 'pnpm test: 120 passed.',
      at: expect.any(Number),
    });
    const long = await t.call('record_check', { commit: t.tip, summary: 'x'.repeat(2500) });
    expect(long.text).toContain('cut to 2000 characters');
    expect(t.missions.get(t.mission.id)?.check?.summary).toHaveLength(2000);
    const log = (await t.missions.readLog(t.mission.id)).map((e) => e.text);
    expect(log).toContain(`Check recorded for ${t.tip.slice(0, 7)}: pnpm test: 120 passed.`);
  });

  it('is for the Director only', async () => {
    const t = await ready('Check Role', true);
    await t.call('start_member', { name: 'api' });
    const member = t.flights.at(-1) as FlightInfo;
    const answer = await callDirectorTool(t.s, member, 'record_check', {
      commit: t.tip,
      summary: 'Fine.',
    });
    expect(answer).toMatchObject({
      isError: true,
      text: expect.stringMatching(/Only a mission's/),
    });
    expect(t.missions.get(t.mission.id)?.check).toBeUndefined();
  });

  it('lands a mission that requires a check only with one recorded for the tip it lands', async () => {
    const t = await ready('Check Gate', true);
    const before = git(repo, 'rev-parse', 'main').trim();
    const none = await t.call('land', { summary: 'Done.' });
    expect(none.isError).toBe(true);
    expect(none.text).toMatch(/asked for a recorded check before landing\. No check is recorded/);
    expect(none.text).toContain(`call record_check with commit ${t.tip}`);
    expect(t.missions.get(t.mission.id)?.landRefused).toMatch(/recorded check/);

    expect((await t.call('record_check', { commit: t.tip, summary: 'Tests pass.' })).isError).toBe(
      undefined,
    );
    // A new commit after the check makes it stale.
    writeFileSync(path.join(t.dir, 'check-gate-more.txt'), 'more\n');
    git(t.dir, 'add', '.');
    git(t.dir, 'commit', '-q', '-m', 'more');
    const stale = await t.call('land', { summary: 'Done.' });
    expect(stale.isError).toBe(true);
    expect(stale.text).toContain(`The last check you recorded is of ${t.tip.slice(0, 7)}`);
    expect(git(repo, 'rev-parse', 'main').trim()).toBe(before);

    const tip = git(t.dir, 'rev-parse', 'HEAD').trim();
    expect((await t.call('record_check', { commit: tip, summary: 'Tests pass.' })).isError).toBe(
      undefined,
    );
    const landed = await t.call('land', { summary: 'Done.' });
    expect(landed.isError).toBeFalsy();
    expect(landed.text).toMatch(/^Landed 2 commits on main/);
    expect(git(repo, 'rev-parse', 'main').trim()).toBe(tip);
  });

  it('lands without a check when the mission does not require one', async () => {
    const t = await ready('No Gate', false);
    expect((await t.call('land', { summary: 'Done.' })).isError).toBeFalsy();
  });
});
