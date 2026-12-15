import type { SavedLaunch } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import {
  CREW_GOAL,
  EMPTY_MISSION,
  formFromRequest,
  formLikePast,
  type MissionForm,
  missionFromSavedConstellation,
  missionRequest,
  missionTexts,
  parseOwns,
  repoFillOf,
  repoStart,
  withDefaults,
  withoutRepoFill,
  withRepoDefaults,
  withTemplate,
} from './missionRequest';

const form = (over: Partial<MissionForm> = {}): MissionForm => ({
  ...EMPTY_MISSION,
  repo: 'D:\\My Work\\shop',
  goal: 'Add refunds.',
  ...over,
});

describe('missionTexts', () => {
  it('lists the goal, the instructions, and the tasks that have text', () => {
    expect(missionTexts(EMPTY_MISSION)).toEqual([]);
    expect(
      missionTexts(
        form({
          instructions: ' Keep the API. ',
          crew: [
            { key: 1, name: 'api', task: 'Add the endpoint', owns: 'src/api/**' },
            { key: 2, name: 'docs', task: '  ', owns: 'docs' },
          ],
        }),
      ),
    ).toEqual(['Add refunds.', 'Keep the API.', 'Add the endpoint']);
  });
});

describe('missionRequest', () => {
  it('needs a repo and a goal, and sends only what was filled in', () => {
    expect(missionRequest(form({ repo: null }))).toMatch(/Choose the repo/);
    expect(missionRequest(form({ goal: '  ' }))).toMatch(/Say what the crew should do/);
    expect(missionRequest(form())).toEqual({ repo: 'D:\\My Work\\shop', goal: 'Add refunds.' });
    expect(
      missionRequest(
        form({
          name: ' Refunds ',
          base: 'develop',
          mode: 'acceptEdits',
          model: 'opus',
          cap: '4',
          testCommand: 'pnpm test',
          instructions: 'Keep it small.',
        }),
      ),
    ).toEqual({
      repo: 'D:\\My Work\\shop',
      goal: 'Add refunds.',
      name: 'Refunds',
      base: 'develop',
      args: ['--permission-mode', 'acceptEdits', '--model', 'opus'],
      cap: 4,
      testCommand: 'pnpm test',
      instructions: 'Keep it small.',
    });
  });

  it('checks the member cap', () => {
    expect(missionRequest(form({ cap: '0' }))).toMatch(/from 1 to 12/);
    expect(missionRequest(form({ cap: '13' }))).toMatch(/from 1 to 12/);
    expect(missionRequest(form({ cap: '2.5' }))).toMatch(/from 1 to 12/);
  });

  it('sends a written crew as an approved plan, with a default goal', () => {
    const crew = [
      { key: 1, name: 'api', task: 'Add the endpoint.', owns: 'src/api, src/routes/refunds.ts' },
      { key: 2, name: 'docs', task: 'Document it.', owns: '' },
    ];
    expect(missionRequest(form({ goal: '', writeCrew: true, crew }))).toEqual({
      repo: 'D:\\My Work\\shop',
      goal: CREW_GOAL,
      crew: {
        summary: 'Written by you.',
        members: [
          { name: 'api', task: 'Add the endpoint.', owns: ['src/api', 'src/routes/refunds.ts'] },
          { name: 'docs', task: 'Document it.', owns: [] },
        ],
      },
    });
    expect(missionRequest(form({ writeCrew: true, crew: [] }))).toMatch(/Add a member/);
    expect(
      missionRequest(form({ writeCrew: true, crew: [{ ...crew[0], task: '' } as never] })),
    ).toBe('Give api a task.');
    expect(
      missionRequest(
        form({ writeCrew: true, crew: [crew[0], { ...crew[1], name: 'API' }] as never }),
      ),
    ).toMatch(/its own name/);
    expect(missionRequest(form({ writeCrew: true, crew, cap: '1' }))).toMatch(/more than Members/);
  });

  it('splits owned files on commas and lines', () => {
    expect(parseOwns(' a.ts,\nsrc/**\n\n, b ')).toEqual(['a.ts', 'src/**', 'b']);
  });
});

describe('missionFromSavedConstellation', () => {
  it('opens a saved constellation as a mission with its crew written', () => {
    const saved: SavedLaunch = {
      name: 'Checkout',
      constellation: { name: 'Checkout rework', base: 'develop', brief: 'Stay in your lane.' },
      flights: [
        {
          name: 'api',
          repoPath: 'D:\\shop',
          prompt: 'Add the endpoint.',
          claudeArgs: ['--permission-mode', 'acceptEdits'],
          worktree: { branch: 'constellation/checkout-rework/api', base: 'develop' },
        },
        { name: 'web', repoPath: 'D:\\shop', prompt: 'Build the form.' },
      ],
    };
    let key = 0;
    const f = missionFromSavedConstellation(saved, () => ++key);
    expect(f).toMatchObject({
      repo: 'D:\\shop',
      name: 'Checkout rework',
      base: 'develop',
      mode: 'acceptEdits',
      instructions: 'Stay in your lane.',
      writeCrew: true,
    });
    expect(f.crew.map((m) => [m.key, m.name, m.task])).toEqual([
      [1, 'api', 'Add the endpoint.'],
      [2, 'web', 'Build the form.'],
    ]);
  });
});

describe('Require a recorded check before landing (#510)', () => {
  it('is off unless ticked, and is sent only when it is', () => {
    expect(EMPTY_MISSION.requireCheck).toBe(false);
    expect(missionRequest(form())).not.toHaveProperty('requireCheck');
    expect(missionRequest(form({ requireCheck: true }))).toMatchObject({ requireCheck: true });
    expect(formFromRequest({ repo: 'D:\\shop', goal: 'g' }, () => 1).requireCheck).toBe(false);
  });
});

describe('formFromRequest', () => {
  it('reopens a saved mission as it was filled in', () => {
    let key = 0;
    const f = form({
      name: 'Refunds',
      base: 'develop',
      mode: 'auto',
      model: 'opus',
      cap: '3',
      testCommand: 'pnpm test',
      instructions: 'Small.',
      requireCheck: true,
      writeCrew: true,
      crew: [{ key: 9, name: 'api', task: 'Endpoint.', owns: 'src/api, docs' }],
    });
    const req = missionRequest(f);
    if (typeof req === 'string') throw new Error(req);
    expect(formFromRequest(req, () => ++key)).toEqual({ ...f, crew: [{ ...f.crew[0], key: 1 }] });
    // A written crew's default goal stays out of the box.
    const crewOnly = missionRequest({ ...f, goal: '' });
    if (typeof crewOnly === 'string') throw new Error(crewOnly);
    expect(formFromRequest(crewOnly, () => 1).goal).toBe('');
  });
});

describe('withDefaults', () => {
  it('fills only the fields still empty with the Settings defaults', () => {
    expect(withDefaults(form(), { cap: 3, mode: 'auto', model: 'opus' })).toMatchObject({
      cap: '3',
      mode: 'auto',
      model: 'opus',
    });
    expect(withDefaults(form({ mode: 'plan' }), { mode: 'auto' }).mode).toBe('plan');
    expect(withDefaults(form(), undefined)).toEqual(form());
  });
});

describe('withRepoDefaults', () => {
  const last = {
    mode: 'auto',
    model: 'opus',
    cap: 4,
    testCommand: 'pnpm verify',
    instructions: 'Small.',
  };

  it('starts a new mission from what the repo last used, over the Settings defaults', () => {
    const settings = { cap: 6, mode: 'acceptEdits' as const };
    const fresh = withDefaults(form(), settings);
    expect(withRepoDefaults(fresh, last, settings)).toMatchObject({
      mode: 'auto',
      model: 'opus',
      cap: '4',
      testCommand: 'pnpm verify',
      instructions: 'Small.',
    });
  });

  it('never changes a field the user already set, and says when nothing changed', () => {
    const settings = { cap: 6 };
    const typed = form({ cap: '2', mode: 'plan', testCommand: 'npm test', instructions: 'Mine.' });
    expect(withRepoDefaults(typed, last, settings)).toMatchObject({
      cap: '2',
      mode: 'plan',
      model: 'opus',
      testCommand: 'npm test',
      instructions: 'Mine.',
    });
    const untouched = form();
    expect(withRepoDefaults(untouched, {}, undefined)).toBe(untouched);
    // A mode this version does not offer is left out.
    expect(withRepoDefaults(form(), { mode: 'bypassPermissions' }, undefined).mode).toBe('');
  });
  it("takes the repo's own defaults over its last mission's, never its instructions (#511)", () => {
    const own = { base: 'develop', mode: 'plan' as const, cap: 2, instructions: 'For the brief.' };
    const start = repoStart(last, own);
    expect(start).toEqual({ ...last, base: 'develop', mode: 'plan', cap: 2 });
    expect(withRepoDefaults(form(), start, undefined)).toMatchObject({
      base: 'develop',
      mode: 'plan',
      cap: '2',
      testCommand: 'pnpm verify',
      instructions: 'Small.',
    });
    // A base the user typed stays.
    expect(withRepoDefaults(form({ base: 'main' }), start, undefined).base).toBe('main');
    expect(repoStart(last, {})).toEqual(last);
  });

  it('fills from another repo as if the first had not, keeping what the user changed (#577)', () => {
    const settings = { cap: 6 };
    const a = { base: 'develop', testCommand: 'npm test', instructions: 'From A.', cap: 2 };
    const b = { base: 'main', mode: 'plan' };
    const fresh = withDefaults(form(), settings);
    const fromA = withRepoDefaults(fresh, a, settings);
    const filled = repoFillOf(fresh, fromA);
    expect(filled).toEqual({
      base: 'develop',
      testCommand: 'npm test',
      instructions: 'From A.',
      cap: '2',
    });
    // Repo B: A's values go, B's come, and the Settings default is back where B has none.
    const cleared = withoutRepoFill(fromA, filled, settings);
    expect(withRepoDefaults(cleared, b, settings)).toMatchObject({
      base: 'main',
      mode: 'plan',
      testCommand: '',
      instructions: '',
      cap: '6',
    });
    // What the user changed after A filled it stays.
    const edited = { ...fromA, testCommand: 'pnpm verify' };
    expect(
      withRepoDefaults(withoutRepoFill(edited, filled, settings), b, settings).testCommand,
    ).toBe('pnpm verify');
  });
});

describe('withTemplate', () => {
  const own = [
    { name: 'Release prep', goal: 'Get ready.' },
    { name: 'Triage', goal: 'Sort the issues.' },
  ];

  it('adds a template, replaces one of the same name, and edits one in place', () => {
    expect(withTemplate(own, { name: ' Cleanup ', goal: ' Tidy. ' })).toEqual([
      ...own,
      { name: 'Cleanup', goal: 'Tidy.' },
    ]);
    expect(withTemplate(own, { name: 'triage', goal: 'New text.' })).toEqual([
      own[0],
      { name: 'triage', goal: 'New text.' },
    ]);
    expect(withTemplate(own, { name: 'First', goal: 'Changed.' }, 0)).toEqual([
      { name: 'First', goal: 'Changed.' },
      own[1],
    ]);
  });

  it('says what is wrong instead of saving', () => {
    expect(withTemplate(own, { name: ' ', goal: 'x' })).toMatch(/name/);
    expect(withTemplate(own, { name: 'x', goal: ' ' })).toMatch(/goal/);
    expect(withTemplate(own, { name: 'x'.repeat(41), goal: 'g' })).toMatch(/at most 40/);
    expect(withTemplate(own, { name: 'x', goal: 'g'.repeat(8001) })).toMatch(/at most 8000/);
    const full = Array.from({ length: 30 }, (_, i) => ({ name: `t${i}`, goal: 'g' }));
    expect(withTemplate(full, { name: 'one more', goal: 'g' })).toMatch(/30 templates/);
    // Replacing one of the thirty is fine.
    expect(withTemplate(full, { name: 't3', goal: 'changed' })).toHaveLength(30);
  });
});

describe('formLikePast (#362)', () => {
  const crew = { summary: '', members: [{ name: 'api', task: 'Endpoint.', owns: ['src/api'] }] };
  const past = {
    repo: 'D:\\Work Repos\\shop',
    goal: 'Add refunds.',
    args: ['--permission-mode', 'auto', '--model', 'opus'],
    cap: 3,
    testCommand: 'pnpm test',
    crew,
  };

  it('fills in the goal and options, and lets the Director plan again', () => {
    // The daemon gives no crew for a mission its Director planned.
    const { crew: _planned, ...planned } = past;
    const f = formLikePast(planned, () => 1);
    expect(f).toMatchObject({
      repo: past.repo,
      goal: 'Add refunds.',
      mode: 'auto',
      model: 'opus',
      cap: '3',
      testCommand: 'pnpm test',
      name: '',
      base: '',
      writeCrew: false,
      crew: [],
    });
  });

  it('keeps a crew the user wrote, with a goal of its own or none (#429)', () => {
    const f = formLikePast({ ...past, goal: CREW_GOAL }, () => 7);
    expect(f.writeCrew).toBe(true);
    expect(f.crew).toEqual([{ key: 7, name: 'api', task: 'Endpoint.', owns: 'src/api' }]);
    const withGoal = formLikePast(past, () => 8);
    expect(withGoal).toMatchObject({ goal: 'Add refunds.', writeCrew: true });
    expect(withGoal.crew).toHaveLength(1);
  });
});
