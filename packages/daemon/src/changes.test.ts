import type { FlightInfo, FlightStatus, MissionInfo, MissionPhase } from '@fd/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { ChangeJournal } from './changes.js';

let now: number;
let journal: ChangeJournal;

const flight = (id: string, status: FlightStatus, more: Partial<FlightInfo> = {}): FlightInfo => ({
  id,
  cwd: `C:\\repos\\${id}`,
  args: [],
  pid: 1,
  exit: null,
  status,
  statusSince: now,
  sessionId: null,
  hasConversation: false,
  muted: false,
  notice: null,
  name: id,
  color: '#abcdef',
  worktree: null,
  stopped: false,
  crashSeen: false,
  hooksMissing: false,
  promptPending: false,
  ...more,
});

const mission = (id: string, phase: MissionPhase) => ({ id, name: id, phase }) as MissionInfo;

/** The board as the journal sees it now. */
function see(
  flights: FlightInfo[],
  missions: MissionInfo[] = [],
  cards: string[] = [],
  asks: string[] = [],
) {
  journal.observe({ flights, missions, cards, asks });
  return { flights, missions };
}

beforeEach(() => {
  now = 1_000_000;
  journal = new ChangeJournal({ now: () => now });
});

describe('the change journal', () => {
  it('reads what finished since a cursor, once per flight however often it went back and forth', () => {
    see([flight('a', 'working'), flight('b', 'working')]);
    const from = journal.cursor();
    see([flight('a', 'done'), flight('b', 'working')]);
    see([flight('a', 'working'), flight('b', 'working')]);
    const board = see([flight('a', 'done'), flight('b', 'working')]);
    const read = journal.read(from, board);
    expect(read.finished).toEqual(['a']);
    expect(read.truncated).toBe(false);
    expect(read.cursor).toBe(journal.cursor());
    // From the new cursor nothing has changed.
    expect(journal.read(read.cursor, board).finished).toEqual([]);
  });

  it('sorts what changed into needs you, failed, exited, started, and mission phases', () => {
    see([flight('a', 'working'), flight('b', 'working')], [mission('m', 'working')]);
    const from = journal.cursor();
    const board = see(
      [
        flight('a', 'needs-you'),
        flight('b', 'done', { turnError: 'Usage limit reached' }),
        flight('c', 'starting'),
        flight('d', 'exited', { exit: { exitCode: 1 } }),
      ],
      [mission('m', 'integrating')],
      ['card-1'],
      ['ask-1'],
    );
    const read = journal.read(from, board);
    expect(read.needsYou).toEqual(['a']);
    expect(read.failed).toEqual(['b']);
    expect(read.finished).toEqual([]);
    expect(read.started).toEqual(['c', 'd']);
    expect(read.exited).toEqual(['d']);
    expect(read.missions).toEqual([{ id: 'm', name: 'm', from: 'working', to: 'integrating' }]);
    expect(read.cardsWaiting).toBe(1);
    expect(read.asksWaiting).toBe(1);
  });

  it("leaves out the Assistant's own flight and the sign-in", () => {
    see([
      flight('helper', 'working', { role: 'assistant' }),
      flight('s', 'working', { signIn: true }),
    ]);
    const from = journal.cursor();
    const board = see([
      flight('helper', 'done', { role: 'assistant' }),
      flight('s', 'done', { signIn: true }),
    ]);
    expect(journal.read(from, board).finished).toEqual([]);
    expect(journal.idle(board.flights, [])).toEqual([]);
    expect(journal.relevantSince(from, board)).toBe(false);
  });

  it('says a cursor is too old once its entries are gone, or from another run', () => {
    journal = new ChangeJournal({ now: () => now, max: 3 });
    see([flight('a', 'working')]);
    const from = journal.cursor();
    for (const status of ['done', 'working', 'done', 'working', 'done'] as const) {
      see([flight('a', status)]);
    }
    const board = { flights: [flight('a', 'done')], missions: [] };
    expect(journal.read(from, board).truncated).toBe(true);
    expect(journal.read(journal.cursor(), board).truncated).toBe(false);
    expect(journal.read(5, board).truncated).toBe(true);
  });

  it('puts each flight in one list: one that just finished or failed is not in idle too (#537)', () => {
    see([flight('a', 'working'), flight('b', 'working'), flight('c', 'idle')]);
    const from = journal.cursor();
    const board = see([
      flight('a', 'done'),
      flight('b', 'done', { turnError: 'API Error: 500' }),
      flight('c', 'idle'),
    ]);
    const read = journal.read(from, board);
    expect([read.finished, read.failed, read.idle]).toEqual([['a'], ['b'], ['c']]);
    // From the next cursor they are only idle and undecided.
    expect(journal.read(read.cursor, board).idle).toEqual(['a', 'b', 'c']);
  });

  it("reports a running mission's flights under the mission, not as the user's to direct (#530)", () => {
    const crew = { constellation: { id: 'm', name: 'm' } };
    see(
      [
        flight('member', 'working', crew),
        flight('asker', 'working', crew),
        flight('a', 'working'),
        flight('lead', 'working', { constellation: { id: 'old', name: 'old' } }),
      ],
      [mission('m', 'working'), mission('old', 'integrating')],
    );
    const from = journal.cursor();
    const board = see(
      [
        flight('member', 'done', crew),
        flight('asker', 'needs-you', crew),
        flight('a', 'done'),
        flight('lead', 'done', { constellation: { id: 'old', name: 'old' } }),
      ],
      [mission('m', 'working'), mission('old', 'landed')],
    );
    const read = journal.read(from, board);
    expect([read.finished, read.needsYou]).toEqual([['a', 'lead'], []]);
    expect(read.missions).toEqual([
      { id: 'old', name: 'old', from: 'integrating', to: 'landed' },
      {
        id: 'm',
        name: 'm',
        from: 'working',
        to: 'working',
        crew: { finished: ['member'], needsYou: ['asker'] },
      },
    ]);
  });

  it('caps each list at 200 and counts the rest', () => {
    const many = Array.from({ length: 250 }, (_, i) => flight(`f${i}`, 'working'));
    see(many);
    const from = journal.cursor();
    const board = see(many.map((f) => ({ ...f, status: 'done' as const })));
    const read = journal.read(from, board);
    expect(read.finished).toHaveLength(200);
    expect(read.more.finished).toBe(50);
    // All 250 are in finished, so none is in idle too; without a cursor, idle is capped.
    expect(read.idle).toEqual([]);
    const first = journal.read(undefined, board);
    expect(first.idle).toHaveLength(200);
    expect(first.more.idle).toBe(50);
  });
});

describe('looking at a flight', () => {
  it('is not news: done to idle (or back) wakes no check, lists nothing, and keeps leave it', () => {
    see([flight('a', 'working')]);
    let board = see([flight('a', 'done')]);
    journal.followUp(['a'], 'leave');
    const from = journal.cursor();
    // The user clicks its tile: done becomes idle.
    board = see([flight('a', 'idle')]);
    expect(journal.relevantSince(from, board)).toBe(false);
    expect(journal.read(from, board).finished).toEqual([]);
    expect(journal.idle(board.flights, [])).toEqual([]);
    // A real new turn still counts.
    see([flight('a', 'working')]);
    board = see([flight('a', 'done')]);
    expect(journal.relevantSince(from, board)).toBe(true);
    expect(journal.read(from, board).finished).toEqual(['a']);
  });
});

describe('idle flights and follow-ups', () => {
  it('lists every idle flight until the user decides, whenever it went idle', () => {
    const board = see([flight('a', 'idle'), flight('b', 'done'), flight('c', 'working')]);
    expect(journal.idle(board.flights, []).map((f) => f.id)).toEqual(['a', 'b']);
    expect(journal.read(journal.cursor(), board).idle).toEqual(['a', 'b']);
  });

  it('leaves a flight out once the user said leave it, until its status changes', () => {
    see([flight('a', 'idle')]);
    expect(journal.followUp(['a'], 'leave')).toEqual(['a']);
    expect(journal.idle([flight('a', 'idle')], [])).toEqual([]);
    see([flight('a', 'working')]);
    const board = see([flight('a', 'done')]);
    expect(journal.idle(board.flights, []).map((f) => f.id)).toEqual(['a']);
  });

  it('brings a flight back after ask me later', () => {
    const board = see([flight('a', 'idle')]);
    journal.followUp(['a'], 'later', 30);
    expect(journal.idle(board.flights, [])).toEqual([]);
    now += 30 * 60_000;
    expect(journal.idle(board.flights, []).map((f) => f.id)).toEqual(['a']);
  });

  it("leaves a running mission's flights to its Director, and asks once the mission is over", () => {
    const member = flight('m1', 'done', { constellation: { id: 'm', name: 'm' } });
    expect(journal.idle([member], [mission('m', 'working')])).toEqual([]);
    expect(journal.idle([member], [mission('m', 'landed')]).map((f) => f.id)).toEqual(['m1']);
    expect(journal.idle([member], []).map((f) => f.id)).toEqual(['m1']);
  });

  it('leaves out flights that go on by themselves, and wakes no check for them (#531)', () => {
    const board = see([
      flight('first', 'idle', { promptPending: true }),
      flight('queued', 'done', { queued: true }),
      flight('limit', 'done', { turnError: 'Usage limit', continueAt: now + 60_000 }),
      flight('a', 'working'),
    ]);
    expect(journal.idle(board.flights, [])).toEqual([]);
    expect(journal.relevantSince(journal.cursor(), board)).toBe(false);
  });

  it('does not count a flight with background work as finished or idle (#544)', () => {
    see([flight('a', 'working')]);
    const from = journal.cursor();
    const board = see([flight('a', 'background')]);
    expect(journal.read(from, board).finished).toEqual([]);
    expect(journal.idle(board.flights, [])).toEqual([]);
    expect(journal.relevantSince(from, board)).toBe(false);
  });

  it('does not count a flight its own schedule will wake as finished or idle (#546)', () => {
    see([flight('a', 'working')]);
    const from = journal.cursor();
    const board = see([flight('a', 'scheduled')]);
    expect(journal.read(from, board).finished).toEqual([]);
    expect(journal.idle(board.flights, [])).toEqual([]);
    expect(journal.relevantSince(from, board)).toBe(false);
  });

  it('never counts an exited flight as idle', () => {
    expect(journal.idle([flight('a', 'idle', { exit: { exitCode: 0 } })], [])).toEqual([]);
  });
});

describe('whether a check has anything to do', () => {
  it('is quiet when nothing relevant changed and every idle flight is decided', () => {
    see([flight('a', 'working')]);
    const from = journal.cursor();
    let board = see([flight('a', 'working', { name: 'renamed' })]);
    expect(journal.relevantSince(from, board)).toBe(false);
    board = see([flight('a', 'done')]);
    expect(journal.relevantSince(from, board)).toBe(true);
    journal.followUp(['a'], 'leave');
    expect(journal.relevantSince(journal.cursor(), board)).toBe(false);
  });

  it('wakes for a flight needing you, a failure, an exit, a mission phase, a card, or an ask', () => {
    const quiet = () => {
      see([flight('a', 'working')], [mission('m', 'working')]);
      return journal.cursor();
    };
    const cases: [string, () => ReturnType<typeof see>][] = [
      ['needs you', () => see([flight('a', 'needs-you')], [mission('m', 'working')])],
      ['error', () => see([flight('a', 'error')], [mission('m', 'working')])],
      [
        'exit',
        () => see([flight('a', 'exited', { exit: { exitCode: 1 } })], [mission('m', 'working')]),
      ],
      ['mission', () => see([flight('a', 'working')], [mission('m', 'approval')])],
      ['card', () => see([flight('a', 'working')], [mission('m', 'working')], ['c1'])],
      ['ask', () => see([flight('a', 'working')], [mission('m', 'working')], [], ['k1'])],
    ];
    for (const [name, change] of cases) {
      journal = new ChangeJournal({ now: () => now });
      const from = quiet();
      const board = change();
      expect([name, journal.relevantSince(from, board)]).toEqual([name, true]);
    }
  });

  it('wakes for a first check, or a cursor that is too old', () => {
    const board = see([flight('a', 'working')]);
    expect(journal.relevantSince(undefined, board)).toBe(true);
    expect(journal.relevantSince(5, board)).toBe(true);
  });
});
