import path from 'node:path';
import { FlightInfo, type MissionInfo, type PermissionCard, type QuestionCard } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import { appBoard, type BoardFacts, cutText, FlightRevs, projectId } from './app-board.js';
import { cardSpeech } from './card-speech.js';

const at = (...parts: string[]) => path.resolve('/work', ...parts);
const flight = (more: Partial<FlightInfo> = {}): FlightInfo => ({
  ...{ id: 'f1', cwd: at('site'), args: [], pid: 1, exit: null, status: 'idle', statusSince: 10 },
  ...{ sessionId: null, hasConversation: false, muted: false, notice: null, name: null },
  ...{ color: 'blue', worktree: null, stopped: false, crashSeen: false, hooksMissing: false },
  promptPending: false,
  ...more,
});
const facts = (more: Partial<BoardFacts> = {}): BoardFacts => ({
  ...{ front: false, flights: [], missions: [], permissions: [], questions: [], asks: [] },
  ...{ handsOff: [], folders: [], secret: Buffer.alloc(32, 7), now: 1000 },
  marks: () => ({ startedAt: 5, prompts: 0 }),
  rev: () => 3,
  speech: () => undefined,
  ...more,
});
// biome-ignore lint/suspicious/noExplicitAny: the view is read as an app reads it, as plain JSON.
const see = (more: Partial<BoardFacts>): any => JSON.parse(JSON.stringify(appBoard(facts(more))));
const card = (more: Partial<PermissionCard> = {}): PermissionCard => ({
  ...{ id: 'c1', flightId: 'f1', member: 'm', tool: 'Bash', summary: 'npm test', askedAt: 20 },
  ...more,
});
const question = (more: Partial<QuestionCard> = {}): QuestionCard => ({
  ...{ id: 'q1', flightId: 'f1', member: 'm', askedAt: 30 },
  questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B', description: 'b' }] }],
  ...more,
});

const FIELDS = [
  ...['id', 'name', 'project', 'branch', 'status', 'since', 'startedAt', 'turnSince', 'turns'],
  ...['rev', 'mode', 'handsOff', 'muted', 'mission', 'by', 'moved', 'asked', 'error', 'resumable'],
  ...['remembered', 'noPrompt', 'noStop', 'waits'],
].sort();

describe('what a connected app sees', () => {
  it('has a flight asleep as idle, and says so beside it (#641)', () => {
    expect(see({ flights: [flight({ status: 'asleep' })] }).flights[0]).toMatchObject({
      ...{ status: 'idle', asleep: true },
    });
    expect(see({ flights: [flight()] }).flights[0]).not.toHaveProperty('asleep');
  });

  it('is only the listed fields, whatever a flight holds', () => {
    const secret = 'SHOULD-NOT-SHOW';
    // Every field a flight can have, each text one a leak would show, and one that is new.
    const full = { ...flight(), aNewField: secret } as Record<string, unknown>;
    for (const key of Object.keys(FlightInfo.shape)) full[key] ??= secret;
    Object.assign(full, {
      ...{
        cwd: at(secret, 'site'),
        args: ['--add-dir', secret],
        sessionId: secret,
        notice: secret,
      },
      worktree: { path: at(secret, 'wt'), branch: 'fix/x', repo: at(secret, 'site') },
      ...{ role: undefined, signIn: undefined, constellation: undefined, local: undefined },
      ...{
        name: 'checkout',
        turnSince: 1,
        turns: 2,
        moved: { at: 4, file: secret },
        remembered: [{ text: secret }],
        background: [],
      },
      ...{ startedBy: undefined, limit: undefined, continueAt: undefined, handsOff: undefined },
    });
    const seen = see({ flights: [full as unknown as FlightInfo] });
    expect(Object.keys(seen.flights[0]).sort()).toEqual(FIELDS);
    expect(JSON.stringify(seen)).not.toContain(secret);
    expect(Object.keys(seen).sort()).toEqual(['assistant', 'flights', 'folders', 'front', 'type']);
  });

  it('says what waits, and of a permission only the tool and the summary', () => {
    const seen = see({
      flights: [flight({ status: 'needs-you' })],
      permissions: [
        card({ rule: 'mine', like: 'l', description: 'd', signals: [] }),
        card({ id: 'c2', tool: 'ExitPlanMode', summary: 'the plan', askedAt: 21 }),
        card({ id: 'c3', flightId: 'other' }),
      ],
      questions: [question()],
      speech: (id) =>
        id === 'c1'
          ? cardSpeech({ tool: 'Bash', input: { command: 'npm test' } })
          : cardSpeech({ tool: 'ExitPlanMode', input: {} }),
    });
    const ask = { warnings: [], cut: false, full: null, until: null, by: 'voice' };
    const plan =
      'A flight in site has a plan for you to read. Say open it, or say no and what to change.';
    const asks =
      'A flight in site asks: Which? One, A. Two, B. Or say tell it, and your own answer.';
    expect(seen.flights[0].waits).toEqual([
      {
        id: 'c1',
        kind: 'permission',
        since: 20,
        tool: 'Bash',
        summary: 'npm test',
        ask: { ...ask, say: ['A flight in site wants to run npm test.'] },
      },
      { id: 'c2', kind: 'plan', since: 21, ask: { ...ask, say: [plan], by: 'click' } },
      {
        ...{ id: 'q1', kind: 'question', since: 30, ask: { ...ask, say: [asks] } },
        questions: [
          {
            ...{ question: 'Which?', header: null, multiSelect: false },
            options: [
              { label: 'A', description: null },
              { label: 'B', description: 'b' },
            ],
          },
        ],
      },
    ]);
  });

  it('leaves the Assistant and the sign-in out of the flights', () => {
    const seen = see({
      flights: [
        flight({ id: 'me', role: 'assistant', status: 'working' }),
        flight({ id: 'in', signIn: true }),
        flight(),
      ],
      permissions: [card({ id: 'mine', flightId: 'me' })],
      asks: Array.from({ length: 60 }, (_, i) => `a${i}`),
    });
    expect(seen.flights.map((f: { id: string }) => f.id)).toEqual(['f1']);
    expect(seen.assistant.status).toBe('working');
    expect(seen.assistant.waits).toHaveLength(50);
    expect(see({ flights: [flight()] }).assistant).toBeNull();
  });

  it('names a project by its repo, and two of one name by the folder above', () => {
    const worktree = { path: at('wt', 'x'), branch: 'fix/x', repo: at('a', 'site') };
    const seen = see({
      flights: [flight({ cwd: at('wt', 'x'), worktree }), flight({ id: 'f2', cwd: at('docs') })],
      folders: [
        { path: at('b', 'Site'), noStart: null },
        { path: at('docs'), noStart: 'no' },
      ],
    });
    const id = (p: string) => projectId(Buffer.alloc(32, 7), p);
    expect(seen.flights[0]).toMatchObject({
      project: { id: id(at('a', 'site')), name: 'site', hint: 'a' },
      branch: 'fix/x',
    });
    expect(seen.flights[1].project).toEqual({ id: id(at('docs')), name: 'docs' });
    expect(seen.folders).toEqual([
      { id: id(at('b', 'Site')), name: 'Site', hint: 'b', noStart: null },
      { id: id(at('docs')), name: 'docs', noStart: 'no' },
    ]);
    expect(projectId(Buffer.alloc(32, 8), at('docs'))).not.toBe(id(at('docs')));
  });

  it('says why an act would be refused, by the checks of the act itself', () => {
    const no = (f: Partial<FlightInfo>, more: Partial<BoardFacts> = {}) => {
      const { noPrompt, noStop, handsOff, mission } = see({ flights: [flight(f)], ...more })
        .flights[0];
      return { noPrompt, noStop, handsOff, mission };
    };
    expect(no({})).toEqual({ noPrompt: null, noStop: null, handsOff: false, mission: false });
    expect(no({ status: 'needs-you' }).noPrompt).toMatch(/waiting on the user/);
    // Held until its turn ends (#716).
    expect(no({ status: 'working' }).noPrompt).toBeNull();
    // Kept from the Assistant, not from the user's own words.
    const kept = { noPrompt: null, noStop: null, handsOff: true };
    expect(no({ handsOff: true })).toMatchObject(kept);
    expect(no({}, { handsOff: [at()] })).toMatchObject(kept);
    const missions = [{ id: 'm1' }] as MissionInfo[];
    const member = no({ constellation: { id: 'm1', name: 'm' } }, { missions });
    expect(member).toMatchObject({ mission: true, noStop: expect.stringMatching(/mission/) });
    expect(no({ status: 'exited', exit: { exitCode: 0 } }).noStop).toMatch(/ended/);
  });

  it('fits in one message even with very long questions', () => {
    const long = 'x'.repeat(2000);
    const options = Array.from({ length: 8 }, () => ({
      label: 'y'.repeat(500),
      description: long,
    }));
    const flights = Array.from({ length: 60 }, (_, i) => flight({ id: `f${i}` }));
    const questions = flights.map((f) =>
      question({ id: `q-${f.id}`, flightId: f.id, questions: [{ question: long, options }] }),
    );
    expect(JSON.stringify(see({ flights, questions })).length).toBeLessThan(1024 * 1024);
  });
});

describe('a flood of questions', () => {
  const long = 'x'.repeat(2000);
  const options = Array.from({ length: 8 }, () => ({ label: 'y'.repeat(500), description: long }));
  const four = Array.from({ length: 4 }, () => ({ question: long, options }));
  const size = (board: object) => Buffer.byteLength(JSON.stringify(board));

  it('still makes a board that fits, from many flights or from one', () => {
    const flights = Array.from({ length: 100 }, (_, i) => flight({ id: `f${i}` }));
    const each = flights.map((f) => question({ id: `q${f.id}`, flightId: f.id, questions: four }));
    const many = see({ flights, questions: each });
    expect(size(many)).toBeLessThan(1024 * 1024);
    expect(many.flights[99].waits).toMatchObject([{ kind: 'question', id: 'qf99' }]);
    const flood = Array.from({ length: 500 }, (_, i) =>
      question({ id: `q${i}`, askedAt: 1000 - i, questions: four }),
    );
    const one = see({ flights: [flight(), flight({ id: 'f2' })], questions: flood });
    expect(size(one)).toBeLessThan(1024 * 1024);
    // The oldest ones.
    expect(one.flights[0].waits.map((w: { id: string }) => w.id)[0]).toBe('q499');
    expect(one.flights[0].waits).toHaveLength(10);
    const all = flights.flatMap((f) =>
      Array.from({ length: 10 }, (_, i) =>
        question({ id: `${f.id}-${i}`, flightId: f.id, questions: four }),
      ),
    );
    expect(size(see({ flights, questions: all }))).toBeLessThan(1024 * 1024);
  });

  it('never cuts a character in half', () => {
    expect(cutText(`${'a'.repeat(4)}😀`, 5)).toBe('aaaa');
    expect(cutText('a😀', 3)).toBe('a😀');
  });
});

it("never gives the Assistant's flight away by the id of its open menu", () => {
  const me = flight({ id: 'secret-id', role: 'assistant', status: 'needs-you', local: 'menu' });
  const seen = see({ flights: [me] });
  expect(seen.assistant.waits).toHaveLength(1);
  expect(JSON.stringify(seen)).not.toContain('secret-id');
});

describe('the number that rises with each change', () => {
  it('rises for a wait that takes the place of another, and for a prompt, but not for nothing', () => {
    const revs = new FlightRevs();
    let prompts = 0;
    const look = (f: Partial<FlightInfo>, waits: string[] = []) => {
      revs.observe(
        [flight(f)],
        waits.map((id) => ({ id, flightId: 'f1' })),
        () => ({ startedAt: 5, prompts }),
      );
      return revs.of('f1');
    };
    const busy = { status: 'needs-you' as const };
    expect(look(busy, ['a'])).toBe(1);
    expect(look({ ...busy, tool: 'Bash', name: 'new' }, ['a'])).toBe(1);
    expect(look(busy, ['b'])).toBe(2);
    expect(look({ turns: 1 })).toBe(3);
    prompts++;
    expect(look({ turns: 1 })).toBe(4);
  });
});
