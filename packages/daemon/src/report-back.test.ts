import type { FlightInfo } from '@fd/shared';
import { describe, expect, it, vi } from 'vitest';
import { flightOutcome, MAX_REPORTS, quoted, REPORT_WAIT_MS, ReportBack } from './report-back.js';

const flight = (id: string, more: Partial<FlightInfo> = {}): FlightInfo => ({
  id,
  cwd: 'D:\\repos\\api',
  args: [],
  pid: 1,
  exit: null,
  status: 'idle',
  statusSince: 0,
  sessionId: null,
  hasConversation: true,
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

function setup() {
  let now = 1_000;
  const board = {
    flights: [
      flight('me', { role: 'assistant', status: 'idle' }),
      flight('a', { turns: 2 }),
      flight('b', { turns: 0 }),
    ],
    draft: false,
    asks: 0,
    repeatBusy: false,
    takes: true,
    why: null as string | null,
  };
  const typed: [string, string][] = [];
  const appTyped = vi.fn();
  const log = vi.fn(async () => {});
  const reports = new ReportBack({
    flights: () => board.flights,
    hasDraft: () => board.draft,
    asksWaiting: () => board.asks,
    repeatBusy: () => board.repeatBusy,
    type: (id, text) => {
      if (!board.takes) return false;
      typed.push([id, text]);
      return true;
    },
    settled: async () => board.why,
    appTyped,
    log,
    now: () => now,
  });
  const set = (id: string, more: Partial<FlightInfo>) => {
    board.flights = board.flights.map((f) => (f.id === id ? { ...f, ...more } : f));
  };
  return { reports, board, typed, appTyped, log, set, wait: (ms: number) => (now += ms) };
}

describe('a prompt held for the end of a turn (#707)', () => {
  it('is reported on from when it is typed, not on the turn before it', () => {
    const { reports, typed, set, wait } = setup();
    set('a', { status: 'working' });
    reports.add(['a'], 'your prompt to a', ['a']);
    // Longer than a report waits, and the turn before it ends.
    wait(REPORT_WAIT_MS * 2);
    reports.check();
    set('a', { status: 'done', turns: 3 });
    reports.heldEnded('a', 'typed');
    reports.check();
    expect(typed).toEqual([]);
    set('a', { status: 'done', turns: 4, summary: 'Tests pass.' });
    reports.check();
    expect(typed[0]?.[1]).toContain('finished; its last message: "Tests pass."');
  });

  it('is reported when it was dropped, with which prompt it was and why (#783)', () => {
    for (const [end, why] of [
      ['cancelled', 'it was cancelled while it waited'],
      ['stopped', 'the turn it waited for was stopped'],
      ['failed', 'the turn it waited for ended on an error'],
    ] as const) {
      const { reports, typed, set } = setup();
      set('a', { status: 'working' });
      reports.add(['a'], `your prompt ${quoted('Fix the login test')} to a`, ['a']);
      reports.heldEnded('a', end);
      reports.check();
      expect(typed[0]?.[1]).toContain('About your prompt "Fix the login test" to a:');
      expect(typed[0]?.[1]).toContain(`never got this prompt: ${why}`);
    }
  });

  it('is quoted by its first words, on one line', () => {
    expect(quoted(' Fix\n the   tests ')).toBe('"Fix the tests"');
    expect(quoted('word '.repeat(40))).toMatch(/^"(word ){11}word\.\.\."$/);
  });

  it('is not reported once the Assistant has replaced it: only the new one is (#783)', () => {
    const { reports, typed, set } = setup();
    set('a', { status: 'working' });
    reports.add(['a'], 'your prompt "one" to a', ['a']);
    set('me', { status: 'working' });
    reports.heldEnded('a', 'cancelled');
    reports.check();
    reports.forget('a');
    reports.add(['a'], 'your prompt "two" to a', ['a']);
    set('me', { status: 'idle' });
    reports.check();
    expect(typed).toEqual([]);
    set('a', { exit: { exitCode: 0 }, status: 'done' });
    reports.check();
    expect(typed).toHaveLength(1);
    expect(typed[0]?.[1]).not.toContain('"one"');
    expect(typed[0]?.[1]?.match(/: ended/g)).toHaveLength(1);
  });
});

describe('what one flight came to (#534)', () => {
  it('is still on its turn until it took the prompt and came to rest', () => {
    expect(flightOutcome(flight('a', { turns: 1 }), 1)).toBeNull();
    expect(flightOutcome(flight('a', { turns: 2, status: 'working' }), 1)).toBeNull();
    expect(flightOutcome(flight('a', { turns: 2, status: 'background' }), 1)).toBeNull();
    expect(
      flightOutcome(flight('a', { turns: 2, status: 'done', summary: 'All 40 pass.' }), 1),
    ).toBe('finished; its last message: "All 40 pass."');
  });

  it('says at once that a prompt was not taken, but not one from before (#682)', () => {
    const lost = { notTaken: { at: 50, why: 'a menu is open' } };
    expect(flightOutcome(flight('a', lost), 0, 40)).toMatch(
      /^has not taken the prompt yet: a menu is open/,
    );
    expect(flightOutcome(flight('a', lost), 0, 60)).toBeNull();
  });

  it('says when it needs the user, ended, or was closed', () => {
    expect(flightOutcome(flight('a', { status: 'needs-you', notice: 'Allow\nBash?' }), 0)).toBe(
      'needs the user: Allow Bash?',
    );
    expect(flightOutcome(flight('a', { exit: { exitCode: 1 }, status: 'error' }), 0)).toBe(
      'ended on an error',
    );
    expect(flightOutcome(undefined, 0)).toBe('was closed');
  });
});

describe('the Assistant with work of its own in the background (#726)', () => {
  const background = (...types: string[]): Partial<FlightInfo> => ({
    status: 'background',
    background: types.map((type) => ({ type, description: 'wait' })) as FlightInfo['background'],
  });

  it('gets its note, once, while only a shell runs', () => {
    const t = setup();
    t.reports.add(['a'], 'x');
    t.set('me', background('shell'));
    t.reports.check();
    expect(t.typed).toEqual([]);
    t.set('a', { turns: 3, status: 'done', summary: 'Tests pass.' });
    t.reports.check();
    expect(t.typed).toHaveLength(1);
    t.set('me', { status: 'idle', background: undefined });
    t.reports.check();
    expect(t.typed).toHaveLength(1);
  });

  it('waits for a turn that runs, and for a subagent', () => {
    const t = setup();
    t.reports.add(['a'], 'x');
    t.set('a', { turns: 3, status: 'done' });
    for (const busy of [
      { status: 'working' as const },
      { status: 'needs-you' as const },
      background('shell', 'subagent'),
    ]) {
      t.set('me', busy);
      t.reports.check();
      expect(t.typed).toEqual([]);
    }
    t.set('me', background('shell'));
    t.reports.check();
    expect(t.typed).toHaveLength(1);
  });
});

describe('a prompt taken late (#728)', () => {
  const lost = { notTaken: { at: 2_000, why: 'its text is still in the prompt box' } };

  it('is told to the Assistant once, with no report asked for', () => {
    const t = setup();
    t.set('a', lost);
    t.reports.doubted('a');
    t.reports.check();
    expect(t.typed).toEqual([]);
    t.set('a', { notTaken: undefined, turns: 3, status: 'working' });
    t.reports.latePrompt('a', 'go', true);
    t.reports.check();
    t.reports.check();
    expect(t.typed).toHaveLength(1);
    expect(t.typed[0]?.[1]).toContain(
      '- a (a): took it after all, so do not send it again; now working',
    );
  });

  it('still gets its report when it finishes', () => {
    const t = setup();
    t.reports.add(['a'], 'your prompt to a');
    t.set('a', lost);
    t.reports.check();
    t.reports.check();
    expect(t.typed).toHaveLength(1);
    expect(t.typed[0]?.[1]).toContain('has not taken the prompt yet');
    t.set('a', { notTaken: undefined, turns: 3, status: 'working' });
    t.reports.latePrompt('a', 'go', true);
    t.reports.check();
    expect(t.typed[1]?.[1]).toContain('took it after all');
    t.set('a', { turns: 3, status: 'done', summary: 'Tests pass.' });
    t.reports.check();
    t.reports.check();
    expect(t.typed).toHaveLength(3);
    expect(t.typed[2]?.[1]).toContain('finished; its last message: "Tests pass."');
    expect(t.reports.waiting()).toBe(0);
  });

  it('does not repeat a doubt the tool told, and does not hold up the other flights', () => {
    const t = setup();
    t.reports.add(['a', 'b'], 'x');
    t.set('a', lost);
    t.reports.doubted('a');
    t.reports.check();
    expect(t.typed).toEqual([]);
    t.set('b', { turns: 1, status: 'done' });
    t.reports.check();
    expect(t.typed).toHaveLength(1);
    expect(t.typed[0]?.[1]).toContain('- b (b): finished');
    expect(t.typed[0]?.[1]).not.toContain('- a (a)');
  });

  it('says so when it never will be, and reports no other prompt in its place', () => {
    const t = setup();
    t.reports.add(['a'], 'x');
    t.set('a', lost);
    t.reports.doubted('a');
    t.set('a', { notTaken: undefined, turns: 3, status: 'done' });
    t.reports.latePrompt('a', 'go', false);
    t.reports.check();
    expect(t.typed).toHaveLength(1);
    expect(t.typed[0]?.[1]).toContain('did not take it: another prompt went in instead');
    expect(t.reports.waiting()).toBe(0);
  });
});

describe('a note the Assistant does not take (#726)', () => {
  const doubtful = async () => {
    const t = setup();
    t.board.why = 'its text is still in the prompt box';
    t.reports.add(['a'], 'x');
    t.set('a', { turns: 3, status: 'done', summary: 'Tests pass.' });
    t.reports.check();
    await Promise.resolve();
    await Promise.resolve();
    // It may still go in: nothing is typed a second time.
    t.reports.check();
    expect(t.typed).toHaveLength(1);
    t.board.why = null;
    return { ...t, note: t.typed[0]?.[1] as string };
  };

  it('is not sent again when it goes in late', async () => {
    const t = await doubtful();
    t.reports.latePrompt('me', t.note, true);
    t.reports.check();
    expect(t.typed).toHaveLength(1);
  });

  it('is sent again when another prompt went in instead, or its session ended', async () => {
    const gone = await doubtful();
    gone.reports.latePrompt('me', gone.note, false);
    gone.reports.check();
    expect(gone.typed).toHaveLength(2);
    expect(gone.typed[1]?.[1]).toBe(gone.note);

    const ended = await doubtful();
    ended.set('me', { exit: { exitCode: 0 } });
    ended.reports.check();
    expect(ended.typed).toHaveLength(1);
    ended.set('me', { exit: null });
    ended.reports.check();
    expect(ended.typed).toHaveLength(2);
  });
});

describe('reporting back to the Assistant (#534)', () => {
  it('types one note once every flight has finished, and its turn runs at Limited', () => {
    const t = setup();
    expect(t.reports.add(['a', 'b'], 'your prompt to 2 flights')).toBeNull();
    t.reports.check();
    expect(t.typed).toEqual([]);
    t.set('a', { turns: 3, status: 'done', summary: 'Tests pass.' });
    t.reports.check();
    expect(t.typed).toEqual([]);
    t.set('b', { status: 'needs-you', notice: 'Allow Bash: pnpm test?' });
    t.reports.check();
    expect(t.typed).toHaveLength(1);
    const [to, text] = t.typed[0] as [string, string];
    expect(to).toBe('me');
    expect(text).toMatch(/^FlightDirector: a report/);
    expect(text).toContain('About your prompt to 2 flights:');
    expect(text).toContain('- a (a): finished; its last message: "Tests pass."');
    expect(text).toContain('- b (b): needs the user: Allow Bash: pnpm test?');
    expect(text).toMatch(/runs at Limited/);
    expect(t.appTyped).toHaveBeenCalledOnce();
    expect(t.reports.waiting()).toBe(0);
  });

  it('waits while the Assistant is busy or the user writes to it, then types', () => {
    const t = setup();
    t.reports.add(['a'], 'x');
    t.set('a', { turns: 3, status: 'done' });
    for (const busy of [
      () => t.set('me', { status: 'working' }),
      () => (t.board.draft = true),
      () => (t.board.asks = 1),
      () => (t.board.repeatBusy = true),
      () => (t.board.takes = false),
    ]) {
      t.set('me', { status: 'idle' });
      t.board.draft = false;
      t.board.asks = 0;
      t.board.repeatBusy = false;
      t.board.takes = true;
      busy();
      t.reports.check();
      expect(t.typed).toEqual([]);
    }
    t.board.takes = true;
    t.reports.check();
    expect(t.typed).toHaveLength(1);
    expect(t.appTyped).toHaveBeenCalledOnce();
  });

  it('says what it has once the time is up', () => {
    const t = setup();
    t.reports.add(['a', 'b'], 'x');
    t.set('a', { turns: 3, status: 'working' });
    t.reports.check();
    expect(t.typed).toEqual([]);
    t.wait(REPORT_WAIT_MS);
    t.reports.check();
    expect(t.typed[0]?.[1]).toContain('- a (a): still working after 30 minutes.');
    expect(t.typed[0]?.[1]).toContain('- b (b): had not taken the prompt after 30 minutes.');
  });

  it('says in words that something still runs in the background (#783)', () => {
    const t = setup();
    t.reports.add(['a'], 'your prompt "go" to a');
    t.set('a', { status: 'background', turns: 3 });
    t.wait(REPORT_WAIT_MS);
    t.reports.check();
    expect(t.typed[0]?.[1]).toContain(
      'its turn is over, but something it started still runs in the background after 30 minutes. Another note',
    );
  });

  it('says how a flight stands when the note is typed, not when its time was up (#722)', () => {
    const t = setup();
    t.reports.add(['a', 'b'], 'x');
    t.set('a', { turns: 3, status: 'working' });
    t.set('b', { turns: 1, status: 'working' });
    t.set('me', { status: 'working' });
    t.wait(REPORT_WAIT_MS);
    t.reports.check();
    // One finishes while the Assistant is still in its turn, which then goes on a while.
    t.set('a', { turns: 3, status: 'done', summary: 'Tests pass.' });
    t.reports.check();
    t.wait(20 * 60_000);
    t.set('me', { status: 'done' });
    t.reports.check();
    expect(t.typed).toHaveLength(1);
    expect(t.typed[0]?.[1]).toContain('- a (a): finished; its last message: "Tests pass."');
    expect(t.typed[0]?.[1]).toContain('- b (b): still working after 50 minutes.');
  });

  it('keeps how a flight finished when the user prompts or closes it before the note', () => {
    const t = setup();
    t.reports.add(['a', 'b'], 'x');
    t.set('me', { status: 'working' });
    t.set('a', { turns: 3, status: 'done', summary: 'Tests pass.' });
    t.set('b', { turns: 1, status: 'done', summary: 'Docs written.' });
    t.reports.check();
    t.set('a', { turns: 4, status: 'working' });
    t.board.flights = t.board.flights.filter((f) => f.id !== 'b');
    t.set('me', { status: 'idle' });
    t.reports.check();
    const text = t.typed[0]?.[1];
    expect(text).toContain('its last message: "Tests pass.". It was given another prompt since');
    expect(text).toContain('its last message: "Docs written.". It was closed since');
    expect(t.reports.waiting()).toBe(0);
  });

  it('drops a flight the Assistant itself prompted again, stopped, or closed (#722)', () => {
    const t = setup();
    t.reports.add(['a'], 'the first prompt');
    t.reports.add(['a', 'b'], 'both');
    t.set('me', { status: 'working' });
    t.set('a', { turns: 3, status: 'done' });
    t.set('b', { turns: 1, status: 'done' });
    t.reports.check();
    t.reports.forget('a');
    t.set('me', { status: 'idle' });
    t.reports.check();
    expect(t.typed).toHaveLength(1);
    expect(t.typed[0]?.[1]).not.toMatch(/first prompt|\(a\)/);
    expect(t.typed[0]?.[1]).toContain('- b (b): finished');
  });

  it('types one more note as each flight finishes after the time was up (#723)', () => {
    const t = setup();
    t.reports.add(['a', 'b'], 'x');
    t.set('a', { turns: 3, status: 'working' });
    t.set('b', { turns: 1, status: 'working' });
    t.wait(REPORT_WAIT_MS);
    t.reports.check();
    expect(t.typed[0]?.[1]).toContain('Another note comes when it has finished');
    // Not again and again meanwhile.
    t.wait(REPORT_WAIT_MS * 3);
    t.reports.check();
    expect(t.typed).toHaveLength(1);
    t.set('a', { status: 'done', summary: 'Tests pass.' });
    t.reports.check();
    t.reports.check();
    expect(t.typed).toHaveLength(2);
    expect(t.typed[1]?.[1]).toContain('- a (a): finished; its last message: "Tests pass."');
    expect(t.typed[1]?.[1]).not.toContain('(b)');
    t.set('b', { status: 'needs-you', notice: 'Allow Bash?' });
    t.reports.check();
    expect(t.typed[2]?.[1]).toContain('- b (b): needs the user: Allow Bash?');
    expect(t.reports.waiting()).toBe(0);
    expect(t.appTyped).toHaveBeenCalledTimes(3);
  });

  it('ends a report whose flight is closed after the time was up', () => {
    const t = setup();
    t.reports.add(['a'], 'x');
    t.set('a', { turns: 3, status: 'working' });
    t.wait(REPORT_WAIT_MS);
    t.reports.check();
    t.board.flights = t.board.flights.filter((f) => f.id !== 'a');
    t.reports.check();
    expect(t.typed).toHaveLength(1);
    expect(t.reports.waiting()).toBe(0);
  });

  it('makes room for a new report by one the Assistant has heard about', () => {
    const t = setup();
    t.set('a', { turns: 3, status: 'working' });
    for (let i = 0; i < MAX_REPORTS; i++) t.reports.add(['b'], `r${i}`);
    t.set('b', { turns: 1, status: 'working' });
    t.wait(REPORT_WAIT_MS);
    t.reports.check();
    expect(t.reports.waiting()).toBe(MAX_REPORTS);
    expect(t.reports.add(['a'], 'new')).toBeNull();
    expect(t.reports.waiting()).toBe(MAX_REPORTS);
  });

  it('types a note once though typing it changes the board at once', () => {
    const t = setup();
    t.reports.add(['a'], 'x');
    t.set('a', { turns: 3, status: 'done' });
    t.appTyped.mockImplementation(() => t.reports.check());
    t.reports.check();
    expect(t.typed).toHaveLength(1);
  });

  it('holds at most a few reports at once', () => {
    const t = setup();
    for (let i = 0; i < MAX_REPORTS; i++) expect(t.reports.add(['a'], `r${i}`)).toBeNull();
    expect(t.reports.add(['a'], 'one more')).toMatch(/already wait/);
    expect(t.reports.add([], 'none')).toBe('no flight was prompted');
  });
});
