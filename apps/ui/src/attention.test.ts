import {
  type FlightInfo,
  type FlightStatus,
  type MissionInfo,
  PERMISSION_HOLD_MS,
  REMIND_BEFORE_MS,
  SIGN_IN_SOON_MS,
  SIGN_IN_UNKNOWN,
  type SignInState,
} from '@fd/shared';
import { describe, expect, it } from 'vitest';
import {
  announcement,
  houstonState,
  missionNews,
  nextFlight,
  prNews,
  signInNews,
  unseen,
} from './attention';

const flight = (id: string, status: FlightStatus, statusSince: number): FlightInfo => ({
  id,
  cwd: `C:\\Users\\Jane Doe\\${id}`,
  args: [],
  pid: 1,
  exit: null,
  status,
  statusSince,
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

describe('nextFlight', () => {
  const flights = [
    flight('idle', 'idle', 1),
    flight('done-new', 'done', 50),
    flight('needs-new', 'needs-you', 40),
    flight('done-old', 'done', 10),
    flight('needs-old', 'needs-you', 30),
    flight('working', 'working', 5),
  ];

  it('picks needs-you first, oldest first', () => {
    expect(nextFlight(flights, null)?.id).toBe('needs-old');
  });

  it('skips the focused flight', () => {
    expect(nextFlight(flights, 'needs-old')?.id).toBe('needs-new');
  });

  it('falls back to done flights, oldest first', () => {
    const noNeeds = flights.filter((f) => f.status !== 'needs-you');
    expect(nextFlight(noNeeds, null)?.id).toBe('done-old');
    expect(nextFlight(noNeeds, 'done-old')?.id).toBe('done-new');
  });

  it('visits the Assistant when it needs the user, never for a finished reply', () => {
    const replied = { ...flight('helper', 'done', 1), role: 'assistant' as const };
    expect(nextFlight([replied], null)).toBeNull();
    expect(nextFlight([replied, flight('done', 'done', 9)], null)?.id).toBe('done');
    const asking = { ...replied, status: 'needs-you' as const };
    expect(nextFlight([asking], null)?.id).toBe('helper');
    const state = houstonState([replied, asking, flight('own', 'done', 2)]);
    // A reply is no news, and the Assistant is not one of the flights Houston counts.
    expect(state.done.map((f) => f.id)).toEqual(['own']);
    expect(state.blocked.map((f) => f.id)).toEqual(['helper']);
    expect(state.active).toBe(1);
  });

  it('counts the Assistant as needing you while one of its asks waits', () => {
    const helper = { ...flight('helper', 'working', 1), role: 'assistant' as const };
    const ask = { id: 'a', what: 'Close the flight api', why: 'Done.', askedAt: 1 };
    const quiet = houstonState([helper], false, [], 0, SIGN_IN_UNKNOWN, []);
    expect(quiet.blocked).toEqual([]);
    const asking = houstonState([helper], false, [], 0, SIGN_IN_UNKNOWN, [ask]);
    expect(asking.blocked).toEqual([
      { id: 'helper', name: 'helper', notice: 'The Assistant asks: Close the flight api' },
    ]);
    // An ask is the Assistant's alone, and goes with it.
    const gone = { ...helper, exit: { exitCode: 0 }, status: 'exited' as const };
    expect(
      houstonState([gone, flight('own', 'working', 2)], false, [], 0, SIGN_IN_UNKNOWN, [ask])
        .blocked,
    ).toEqual([]);
  });

  it('never visits idle, working, or exited flights', () => {
    const quiet = [flight('a', 'idle', 1), flight('b', 'working', 2), flight('c', 'exited', 3)];
    expect(nextFlight(quiet, null)).toBeNull();
    expect(nextFlight([flight('only', 'needs-you', 1)], 'only')).toBeNull();
  });

  it('visits crashed flights before done ones until they are seen (#739)', () => {
    const crashed = { ...flight('crash', 'error', 9), exit: { exitCode: 1 } };
    expect(nextFlight([flight('done', 'done', 1), crashed], null)?.id).toBe('crash');
    expect(nextFlight([crashed, flight('needs', 'needs-you', 10)], null)?.id).toBe('needs');
    expect(nextFlight([crashed, flight('idle', 'idle', 9)], null)?.id).toBe('crash');
    expect(nextFlight([{ ...crashed, crashSeen: true }], null)).toBeNull();
  });

  it('visits a run stopped on an error with the crashes, until it is looked at (#731)', () => {
    const stopped = { ...flight('stopped', 'done', 9), turnError: 'Usage limit reached' };
    expect(nextFlight([flight('done', 'done', 1), stopped], null)?.id).toBe('stopped');
    expect(nextFlight([{ ...stopped, status: 'idle' }], null)).toBeNull();
    const reply = { ...stopped, role: 'assistant' as const };
    expect(nextFlight([reply], null)).toBeNull();
  });
});

describe('unseen', () => {
  it('is true for done flights and crashes not yet seen', () => {
    expect(unseen(flight('a', 'done', 1))).toBe(true);
    expect(unseen(flight('b', 'error', 1))).toBe(true);
    expect(unseen({ ...flight('c', 'error', 1), crashSeen: true })).toBe(false);
    expect(unseen(flight('d', 'idle', 1))).toBe(false);
    expect(unseen(flight('e', 'exited', 1))).toBe(false);
  });
});

describe('houstonState', () => {
  it('counts one asleep as nothing: not running, not finished, not next (#641)', () => {
    const asleep = { ...flight('api', 'asleep', 1), unseen: true as const };
    const state = houstonState([asleep, flight('web', 'idle', 1)]);
    expect([state.active, state.done, state.blocked]).toEqual([1, [], []]);
    expect(nextFlight([asleep], null)).toBeNull();
    expect(unseen(asleep)).toBe(false);
  });

  it('reminds once of a flight whose card is about to close (#349)', () => {
    const api = { ...flight('api', 'needs-you', 1), notice: 'Allow Bash?' };
    const card = {
      id: 'c1',
      flightId: 'api',
      member: 'api',
      tool: 'Bash',
      summary: 'npm test',
      askedAt: 0,
    };
    const at = (ms: number) => houstonState([api], false, [], ms, undefined, [], [card]).blocked;
    expect(at(PERMISSION_HOLD_MS - REMIND_BEFORE_MS - 1)).toEqual([
      { id: 'api', name: 'api', notice: 'Allow Bash?' },
    ]);
    expect(at(PERMISSION_HOLD_MS - REMIND_BEFORE_MS)).toEqual([
      { id: 'api', name: 'api', notice: 'Allow Bash?', remind: true },
    ]);
    // Another flight's card says nothing of this one.
    const other = { ...card, flightId: 'web' };
    expect(
      houstonState([api], false, [], PERMISSION_HOLD_MS, undefined, [], [other]).blocked[0],
    ).not.toHaveProperty('remind');
  });

  it('leaves muted flights out and counts only flights still running as active', () => {
    const blocked = { ...flight('blocked', 'needs-you', 1), notice: 'Allow Bash?' };
    const mutedBlocked = { ...flight('muted', 'needs-you', 2), muted: true };
    const crashed = { ...flight('crashed', 'error', 3), exit: { exitCode: 3 } };
    const seenCrash = { ...flight('seen', 'error', 4), exit: { exitCode: 1 }, crashSeen: true };
    const done = flight('done', 'done', 5);
    const mutedDone = { ...flight('quiet', 'done', 6), muted: true };
    const exited = { ...flight('exited', 'exited', 7), exit: { exitCode: 0 } };
    expect(
      houstonState([blocked, mutedBlocked, crashed, seenCrash, done, mutedDone, exited]),
    ).toEqual({
      blocked: [{ id: 'blocked', name: 'blocked', notice: 'Allow Bash?' }],
      lapsed: [],
      crashed: [{ id: 'crashed', name: 'crashed', exitCode: 3 }],
      done: [{ id: 'done', name: 'done' }],
      // Muted flights still run; the two crashes and the exited flight do not.
      active: 4,
      missions: [],
      signIn: null,
      usage: null,
      prs: [],
    });
  });

  it('asks for done toasts only when the setting is on, with the run summary', () => {
    const done = { ...flight('done', 'done', 5), summary: 'Fixed the tests.' };
    expect(houstonState([done])).not.toHaveProperty('toastDone');
    expect(houstonState([done], true)).toMatchObject({
      toastDone: true,
      done: [{ id: 'done', name: 'done', summary: 'Fixed the tests.' }],
    });
  });
});

describe('prNews (#643)', () => {
  const pr = { number: 12, state: 'open', checks: 'failing', failedAt: 1_000 } as const;
  const on = (id: string, more: Partial<FlightInfo> = {}) =>
    ({
      id,
      cwd: 'C:\\work\\shop',
      name: id,
      muted: false,
      worktree: null,
      pr,
      ...more,
    }) as FlightInfo;

  it('tells once of checks that just failed, however many flights are on the branch', () => {
    expect(prNews([on('api'), on('web')], 2_000)).toEqual([
      {
        key: 'api:12:1000',
        flightId: 'api',
        title: 'api: checks failed on #12',
        body: 'Its Git view names the checks that fail.',
      },
    ]);
  });

  it('says nothing of a muted flight, old news, or checks not seen to fail', () => {
    expect(prNews([on('api', { muted: true })], 2_000)).toEqual([]);
    expect(prNews([on('api')], 1_000 + 10 * 60_000)).toEqual([]);
    expect(prNews([on('api', { pr: { ...pr, failedAt: undefined } })], 2_000)).toEqual([]);
    expect(prNews([on('api', { pr: null })], 2_000)).toEqual([]);
  });

  it('is sent only when the user asked for it', () => {
    const now = Date.now();
    const flights = [
      { ...on('api'), status: 'idle', exit: null, pr: { ...pr, failedAt: now } },
    ] as FlightInfo[];
    const prs = (asked: boolean) =>
      houstonState(flights, false, [], now, undefined, [], [], null, asked).prs;
    expect(prs(false)).toEqual([]);
    expect(prs(true)).toHaveLength(1);
  });
});

describe('missionNews', () => {
  const mission = (over: object) =>
    ({
      id: 'm1',
      name: 'Refunds',
      base: 'main',
      directorId: 'd1',
      phase: 'approval',
      plan: { summary: '', members: [{ name: 'api', task: 't', owns: [] }] },
      landedAt: null,
      ...over,
    }) as unknown as MissionInfo;

  it('tells of a plan to approve, and of a recent landing only', () => {
    expect(missionNews([mission({})], 0)).toEqual([
      {
        key: expect.stringMatching(/^m1:plan:[0-9a-z]+$/),
        directorId: 'd1',
        title: 'Refunds: a plan is ready',
        body: 'The Flight Director proposed a crew. Approve it, or ask for changes, in the app.',
      },
    ]);
    const landed = mission({ phase: 'landed', landedAt: 1_000 });
    expect(missionNews([landed], 2_000)[0]).toMatchObject({
      key: 'm1:landed',
      title: 'Refunds landed',
    });
    expect(missionNews([landed], 1_000 + 11 * 60_000)).toEqual([]);
    expect(missionNews([mission({ phase: 'working' })], 0)).toEqual([]);
    expect(missionNews([mission({ directorId: null })], 0)).toEqual([]);
  });

  it('tells of a changed plan again, a Director that ended early, and a landing that waits', () => {
    const key = (m: MissionInfo) => missionNews([m], 0)[0]?.key;
    const first = mission({});
    const changed = mission({
      plan: { summary: 'Other.', members: first.plan?.members ?? [] },
    });
    // The same member names with another plan is news again.
    expect(key(changed)).not.toBe(key(first));
    expect(missionNews([mission({ phase: 'stopped' })], 0)[0]).toMatchObject({
      key: 'm1:stopped',
      title: 'Refunds stopped before landing',
    });
    const waiting = mission({ phase: 'integrating', landRefused: 'Your checkout has changes.' });
    expect(missionNews([waiting], 0)[0]).toMatchObject({
      title: 'Refunds: landing is waiting',
      body: 'Your checkout has changes.',
    });
    // Once landed or abandoned, an old refusal says nothing.
    expect(missionNews([{ ...waiting, phase: 'abandoned' }], 0)).toEqual([]);
  });
});

describe('lapsedNews', () => {
  it('tells once of each call that was not run, but never for a muted flight (#705)', () => {
    const lapsed = { tool: 'Bash', summary: 'rm -rf a/*', at: 7 };
    const one = { ...flight('one', 'working', 1), lapsed };
    const two = { ...flight('two', 'idle', 1), lapsed: { ...lapsed, allowed: true as const } };
    const quiet = { ...flight('quiet', 'working', 1), lapsed, muted: true };
    expect(houstonState([one, two, quiet, flight('own', 'working', 2)]).lapsed).toEqual([
      expect.objectContaining({
        key: 'lapsed:one:7',
        flightId: 'one',
        title: expect.stringMatching(/ went on without your answer$/),
        body: 'Not run: Bash rm -rf a/*',
      }),
      expect.objectContaining({ title: expect.stringMatching(/ did not run what you allowed$/) }),
    ]);
  });
});

describe('signInNews (#335)', () => {
  const NOW = Date.UTC(2026, 11, 7, 12);
  const signedIn = (expiresAt: number | null): SignInState => ({
    known: true,
    loggedIn: true,
    method: 'claude.ai',
    provider: null,
    expiresAt,
  });

  it('says once, by the end time, that the sign-in ends soon', () => {
    const ends = NOW + 5 * 3_600_000;
    expect(signInNews(signedIn(ends), 0, NOW)).toEqual({
      key: `soon:${ends}`,
      title: "Claude Code's sign-in ends soon",
      body: 'It ends in 5 h. Sign in again from the foot of the flight list so flights keep working.',
    });
    // The same key an hour on, so it is not toasted again.
    expect(signInNews(signedIn(ends), 0, NOW + 3_600_000)?.key).toBe(`soon:${ends}`);
  });

  it('says a sign-in is needed only while flights run', () => {
    const out = { ...SIGN_IN_UNKNOWN, known: true };
    expect(signInNews(out, 0, NOW)).toBeNull();
    expect(signInNews(out, 2, NOW)?.key).toBe('now:signed-out');
    expect(signInNews(signedIn(NOW - 1), 1, NOW)?.key).toBe(`now:${NOW - 1}`);
  });

  it('says nothing while the sign-in is good, or not known', () => {
    expect(signInNews(signedIn(NOW + SIGN_IN_SOON_MS + 1), 3, NOW)).toBeNull();
    expect(signInNews(signedIn(null), 3, NOW)).toBeNull();
    expect(signInNews(SIGN_IN_UNKNOWN, 3, NOW)).toBeNull();
  });

  it('leaves the sign-in flight out of what Houston counts', () => {
    const signIn = { ...flight('s', 'starting', 1), signIn: true as const };
    const ended = { ...flight('t', 'error', 1), signIn: true as const, exit: { exitCode: 1 } };
    const state = houstonState([signIn, ended, flight('a', 'working', 1)], false, [], NOW);
    expect(state).toMatchObject({ active: 1, crashed: [], signIn: null });
  });
});

describe('announcement (#441)', () => {
  const none = { blocked: new Set<string>(), done: new Set<string>() };
  const blocked = (id: string, notice: string | null = null) => ({ id, name: id, notice });

  it('says a flight that newly needs you, with what it waits on, and nothing already said', () => {
    const state = houstonState([]);
    const one = { ...state, blocked: [blocked('api', 'Allow Bash: pnpm test?')] };
    expect(announcement(none, one)).toBe('api needs you: Allow Bash: pnpm test?');
    expect(announcement({ ...none, blocked: new Set(['api']) }, one)).toBe('');
    expect(announcement(none, { ...state, blocked: [blocked('web')] })).toBe(
      'web needs you: Claude is waiting for you.',
    );
  });

  it('says a burst in one line, and finished flights only when done toasts are on', () => {
    const state = houstonState([]);
    const many = { ...state, blocked: ['a', 'b', 'c', 'd', 'e'].map((id) => blocked(id)) };
    expect(announcement(none, many)).toBe('5 flights need you: a, b, c, and 2 more.');
    const done = { ...state, done: [{ id: 'x', name: 'x' }] };
    expect(announcement(none, done)).toBe('');
    expect(announcement(none, { ...done, toastDone: true })).toBe('x finished.');
  });

  it('says nothing for a muted flight, as Houston does', () => {
    const muted = { ...flight('m', 'needs-you', 1), muted: true };
    expect(announcement(none, houstonState([muted]))).toBe('');
  });
});
