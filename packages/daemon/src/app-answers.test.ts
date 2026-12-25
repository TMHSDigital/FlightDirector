import { readFile } from 'node:fs/promises';
import type { MissionInfo, QuestionCard } from '@fd/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppAnswers, answersFor } from './app-answers.js';
import { pairedApp } from './connected-app.fixture.js';

const undo: (() => unknown)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const step of undo.splice(0).reverse()) await step();
});

const setUp = (options?: { on?: boolean }) => pairedApp(undo, options);
const allowed = (answer: unknown) => JSON.stringify(answer).includes('"behavior":"allow"');

describe('answering cards by voice (#712)', () => {
  it('allows one call, once, and lists what was read out and heard', async () => {
    const t = await setUp();
    expect(t.link.hello.answers).toBe('on');
    const id = await t.flight();
    const { held, wait } = await t.ask(id, 'Bash', { command: 'git push origin main' });
    expect(wait.ask).toEqual({
      say: ['Careful, it publishes your work. checkout wants to push to origin, branch main.'],
      ...{ warnings: ['publishes', 'git-writes', 'network'], cut: false, full: null },
      ...{ until: null, by: 'voice' },
    });
    expect(await t.say(wait.id, { do: 'allow', heard: 'yes, do it', voice: 'unsure' })).toBe(
      'done',
    );
    expect(allowed(await held)).toBe(true);
    // Sent again after a broken connection, it is the same answer; another one comes too late.
    expect(await t.say(wait.id, { do: 'allow' })).toBe('done');
    expect(await t.say(wait.id, { do: 'deny' })).toBe('gone');
    expect(await t.list()).toEqual([
      {
        ...{ at: expect.any(Number), app: 'Helper', text: 'yes to checkout' },
        ...{ read: wait.ask.say[0], heard: 'yes, do it', voice: 'unsure' },
      },
    ]);
    // The same call asks again: the yes was for that one.
    const again = await t.ask(id, 'Bash', { command: 'git push origin main' });
    expect(again.wait.id).not.toBe(wait.id);
    await t.say(again.wait.id, { do: 'deny' });
    expect((await t.api('DELETE', '/apps/acts/log')).status).toBe(200);
    expect(await t.list()).toEqual([]);
    expect(await readFile(t.logFile, 'utf8')).toBe('');
  });

  it('denies with the words after no, and takes none that hide something', async () => {
    const t = await setUp();
    const { held, wait } = await t.ask(await t.flight(), 'Bash', { command: 'npm test' });
    expect(await t.say(wait.id, { do: 'deny', note: 'use\u202e that' })).toBe('unfit');
    expect(await t.say(wait.id, { do: 'deny', note: 'x'.repeat(1001) })).toBe('unfit');
    expect(await t.say(wait.id, { do: 'pick', answers: [{ picks: [0] }] })).toBe('unfit');
    expect(await t.say(wait.id, { do: 'deny', note: ' use the staging server ' })).toBe('done');
    const answer = await held;
    expect(allowed(answer)).toBe(false);
    expect(JSON.stringify(answer)).toContain('"use the staging server"');
  });

  it('answers the card it names, with two waiting, and says when one is gone', async () => {
    const t = await setUp();
    const [one, two] = [await t.flight(), await t.flight({ name: 'api' })];
    const first = await t.ask(one, 'Bash', { command: 'npm test' });
    const second = await t.ask(two, 'Bash', { command: 'rm -rf dist' });
    expect(await t.say(second.wait.id, { do: 'deny' })).toBe('done');
    expect(allowed(await second.held)).toBe(false);
    // The first one's turn ends: answered in its tile, or moved on.
    await t.hook(one, { hook_event_name: 'Stop' });
    expect(await first.held).toEqual({});
    expect(await t.say(first.wait.id, { do: 'allow' })).toBe('gone');
    expect((await t.list())[0]).toMatchObject({ refused: 'the card no longer waited' });
  });

  it('takes a no to a plan with what to change, and leaves the yes to a click', async () => {
    const t = await setUp();
    const { held, wait } = await t.ask(await t.flight(), 'ExitPlanMode', { plan: '# Do it' });
    expect(wait).toMatchObject({ kind: 'plan', ask: { by: 'click' } });
    expect(await t.say(wait.id, { do: 'allow' })).toBe('click');
    expect(await t.say(wait.id, { do: 'deny', note: 'keep the old page' })).toBe('done');
    expect(JSON.stringify(await held)).toContain('keep the old page');
  });

  it('answers a question by its options or in the user\u2019s own words', async () => {
    const t = await setUp();
    const options = [
      { label: 'Card', description: '' },
      { label: 'Invoice', description: '' },
    ];
    const questions = [
      { question: 'Which first?', header: 'a', multiSelect: false, options },
      { question: 'And why?', header: 'b', multiSelect: false, options },
    ];
    const { held, wait } = await t.ask(await t.flight(), 'AskUserQuestion', { questions });
    expect(wait.ask.say).toHaveLength(2);
    expect(wait.ask).toMatchObject({ by: 'voice', warnings: [] });
    expect(await t.say(wait.id, { do: 'allow' })).toBe('unfit');
    expect(await t.say(wait.id, { do: 'pick', answers: [{ picks: [5] }, { picks: [0] }] })).toBe(
      'unfit',
    );
    const answers = [{ picks: [1] }, { other: 'It is paid later ' }];
    expect(await t.say(wait.id, { do: 'pick', answers })).toBe('done');
    const answer = JSON.stringify(await held);
    expect(answer).toContain('"Which first?":"Invoice"');
    expect(answer).toContain('"And why?":"It is paid later"');
  });

  it('is off until the user turns it on, and off again at once, over a restart too', async () => {
    const t = await setUp({ on: false });
    expect(t.link.hello.answers).toBe('off');
    const { held, wait } = await t.ask(await t.flight(), 'Bash', { command: 'npm test' });
    expect(await t.say(wait.id, { do: 'allow' })).toBe('off');
    await t.turn(true);
    expect(await t.link.next('answers')).toEqual({ type: 'answers', on: true });
    expect(JSON.parse(await readFile(t.file, 'utf8')).apps[0].answers).toBe(true);
    // Halfway: the card was read out, and then the user turned it off.
    await t.turn(false);
    expect(await t.link.next('answers')).toEqual({ type: 'answers', on: false });
    expect(await t.say(wait.id, { do: 'allow' })).toBe('off');
    expect(await t.list()).toEqual([]);
    await t.turn(true);
    expect(await t.say(wait.id, { do: 'allow' })).toBe('done');
    expect(allowed(await held)).toBe(true);
    expect((await t.api('POST', '/apps/paired/nobody/answers', { on: true })).status).toBe(404);
  });

  it('works for a flight the user keeps hands off, and never for the Assistant\u2019s own', async () => {
    const t = await setUp();
    const mine = await t.ask(await t.flight({ handsOff: true }), 'Bash', { command: 'npm test' });
    expect(await t.say(mine.wait.id, { do: 'allow' })).toBe('done');
    const id = await t.flight({ name: 'other' });
    const own = await t.ask(id, 'Bash', { command: 'npm test' });
    const flight = t.registry.list().find((f) => f.id === id);
    if (!flight) throw new Error('no flight');
    vi.spyOn(t.registry, 'list').mockReturnValue([{ ...flight, role: 'assistant' }]);
    expect(await t.say(own.wait.id, { do: 'allow' })).toBe('click');
  });

  it('says the same again after the connection broke, and tells of a call that did not run', async () => {
    const t = await setUp();
    const id = await t.flight();
    const { held, wait } = await t.ask(id, 'Bash', { command: 'npm test' });
    expect(await t.say(wait.id, { do: 'allow' })).toBe('done');
    await held;
    t.link.socket.destroy();
    await vi.waitFor(() => expect(t.apps.state().apps[0]?.connected).toBe(false));
    const link = await t.connect();
    expect(await t.say(wait.id, { do: 'allow' }, link)).toBe('done');
    // The batch ends, and the allowed call was not among those that ran.
    await t.hook(id, { hook_event_name: 'PostToolBatch', tool_calls: [] });
    expect(await link.next('not-run')).toEqual({
      ...{ type: 'not-run', card: wait.id },
      say: 'What you allowed for checkout did not run.',
    });
  });
});

it('is no mission too many: a member\u2019s card is answered under its mission', async () => {
  const card = {
    id: 'c',
    flightId: 'f',
    member: 'm',
    tool: 'Bash',
    summary: 'npm test',
    askedAt: 1,
  };
  const answer = vi.fn(() => ({ missionId: 'x', card, rule: null }));
  const log = vi.fn(async () => {});
  const services = {
    registry: { list: () => [{ id: 'f', name: 'api', cwd: '/a', role: 'member' }] },
    permissions: {
      ...{ allCards: () => [card], cards: () => [card], missionOf: () => 'x', answer },
      speech: () => undefined,
    },
    ...{ questions: { card: () => undefined }, asks: { cards: () => [{ id: 'ask' }] } },
    missions: { log, get: () => ({}) as MissionInfo },
  };
  const answers = new AppAnswers(services as never, () => true, vi.fn());
  const send = vi.fn();
  const from = { app: 'a', name: 'Helper', send };
  const given = { type: 'answer', heard: 'yes', voice: 'off', do: 'allow' } as const;
  await answers.answer(from, { ...given, card: 'c' });
  expect(send).toHaveBeenLastCalledWith({ type: 'answered', card: 'c', result: 'done' });
  expect(answer).toHaveBeenCalledWith('c', { decision: 'allow' }, 'by voice');
  expect(log).toHaveBeenCalledWith(
    'x',
    expect.objectContaining({ text: 'You, by voice, allowed: Bash npm test' }),
  );
  // What the Assistant asks, and a landing, are no cards of a flight.
  await answers.answer(from, { ...given, card: 'ask' });
  expect(send).toHaveBeenLastCalledWith({ type: 'answered', card: 'ask', result: 'click' });
});

describe('answersFor', () => {
  const options = [{ label: 'A' }, { label: 'B' }];
  const card = (questions: object[]) => ({ questions }) as Pick<QuestionCard, 'questions'>;
  it('takes only what fits the card exactly', () => {
    const one = card([{ question: 'Q', options }]);
    const many = card([{ question: 'Q', multiSelect: true, options }]);
    expect(answersFor(one, [{ picks: [1] }])).toEqual({ answers: { Q: { labels: ['B'] } } });
    expect(answersFor(many, [{ picks: [1, 0] }])).toEqual({
      answers: { Q: { labels: ['B', 'A'] } },
    });
    expect(answersFor(one, [{ picks: [0, 1] }])).toBeNull();
    expect(answersFor(many, [{ picks: [0, 0] }])).toBeNull();
    expect(answersFor(one, [{ picks: [0] }, { picks: [0] }])).toBeNull();
    expect(answersFor(one, [{ other: ' x' }])).toEqual({ answers: { Q: { other: 'x' } } });
    expect(answersFor(one, [{ other: '  ' }])).toBeNull();
    expect(answersFor(one, [{ other: 'x\u001b' }])).toBeNull();
    const twice = [
      { question: 'Q', options },
      { question: 'Q', options },
    ];
    expect(answersFor(card(twice), [{ picks: [0] }, { picks: [1] }])).toBeNull();
    const alike = card([{ question: 'Q', options: [{ label: 'A' }, { label: 'A' }] }]);
    expect(answersFor(alike, [{ picks: [0] }])).toBeNull();
    expect(answersFor(card([{ question: '__proto__', options }]), [{ picks: [0] }])).toBeNull();
  });
});
