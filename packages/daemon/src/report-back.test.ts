import type { FlightInfo } from '@fd/shared';
import { describe, expect, it, vi } from 'vitest';
import { flightOutcome, MAX_REPORTS, REPORT_WAIT_MS, ReportBack } from './report-back.js';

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

  it('is reported when it was dropped', () => {
    const { reports, typed, set } = setup();
    set('a', { status: 'working' });
    reports.add(['a'], 'your prompt to a', ['a']);
    reports.heldEnded('a', 'dropped');
    reports.check();
    expect(typed[0]?.[1]).toContain('never got the prompt');
  });
});

describe('what one flight came to (#534)', () => {
  it('is still on its turn until it took the prompt and came to rest', () => {
    expect(flightOutcome(flight('a', { turns: 1 }), 1, false)).toBeNull();
    expect(flightOutcome(flight('a', { turns: 2, status: 'working' }), 1, false)).toBeNull();
    expect(flightOutcome(flight('a', { turns: 2, status: 'background' }), 1, false)).toBeNull();
    expect(
      flightOutcome(flight('a', { turns: 2, status: 'done', summary: 'All 40 pass.' }), 1, false),
    ).toBe('finished; its last message: "All 40 pass."');
  });

  it('says at once that a prompt was not taken, but not one from before (#682)', () => {
    const lost = { notTaken: { at: 50, why: 'a menu is open' } };
    expect(flightOutcome(flight('a', lost), 0, false, 40)).toBe(
      'did not take the prompt: a menu is open',
    );
    expect(flightOutcome(flight('a', lost), 0, false, 60)).toBeNull();
  });

  it('says when it needs the user, ended, was closed, or the time ran out', () => {
    expect(
      flightOutcome(flight('a', { status: 'needs-you', notice: 'Allow\nBash?' }), 0, false),
    ).toBe('needs the user: Allow Bash?');
    expect(flightOutcome(flight('a', { exit: { exitCode: 1 }, status: 'error' }), 0, false)).toBe(
      'ended on an error',
    );
    expect(flightOutcome(undefined, 0, false)).toBe('was closed');
    expect(flightOutcome(flight('a', { turns: 1, status: 'working' }), 0, true)).toBe(
      'still working after 30 minutes',
    );
    expect(flightOutcome(flight('a', { turns: 0 }), 0, true)).toBe(
      'had not taken the prompt after 30 minutes',
    );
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
    t.reports.add(['a'], 'x');
    t.set('a', { turns: 3, status: 'working' });
    t.reports.check();
    expect(t.typed).toEqual([]);
    t.wait(REPORT_WAIT_MS);
    t.reports.check();
    expect(t.typed[0]?.[1]).toContain('still working after 30 minutes');
  });

  it('holds at most a few reports at once', () => {
    const t = setup();
    for (let i = 0; i < MAX_REPORTS; i++) expect(t.reports.add(['a'], `r${i}`)).toBeNull();
    expect(t.reports.add(['a'], 'one more')).toMatch(/already wait/);
    expect(t.reports.add([], 'none')).toBe('no flight was prompted');
  });
});
