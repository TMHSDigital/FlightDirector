import type { FlightInfo, MissionInfo } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import { boardDigest, DIGEST_GROUP_MAX } from './board-digest.js';
import type { ChangeDigest } from './changes.js';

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

const digest = (more: Partial<ChangeDigest> = {}): ChangeDigest => ({
  cursor: 7,
  truncated: false,
  finished: [],
  needsYou: [],
  failed: [],
  exited: [],
  started: [],
  idle: [],
  missions: [],
  cardsWaiting: 0,
  asksWaiting: 0,
  more: {},
  ...more,
});

describe('board_digest (#541)', () => {
  it("groups each flight once by what comes next, from changes_since's own lists", () => {
    const flights = [
      flight('issue', { status: 'done', issue: 12, summary: 'Fixed #12.\nAll tests pass.' }),
      flight('plain', { status: 'done', summary: 'Done.' }),
      flight('broke', { status: 'done', turnError: 'Usage limit reached' }),
      flight('limit', {
        status: 'paused',
        continueAt: Date.UTC(2026, 0, 1),
        limit: { resetAt: 1 },
      }),
      flight('wait', { status: 'idle' }),
      flight('ask', { status: 'needs-you', notice: 'Allow Bash?' }),
      flight('busy', { status: 'working' }),
      flight('bg', { status: 'background' }),
    ];
    const out = boardDigest(
      digest({
        finished: ['issue', 'plain', 'broke'],
        failed: ['broke'],
        idle: ['wait', 'plain'],
        needsYou: ['ask'],
      }),
      flights,
      [],
      { flightCards: 2, asks: 1 },
      [],
    );
    const ids = (list: { id: string }[]) => list.map((f) => f.id);
    expect(ids(out.next.failed)).toEqual(['broke']);
    expect(ids(out.next.usageLimit)).toEqual(['limit']);
    expect(ids(out.next.finishedIssue)).toEqual(['issue']);
    expect(ids(out.next.finished)).toEqual(['plain']);
    expect(ids(out.next.idle)).toEqual(['wait']);
    expect(out.next.finishedIssue[0]).toEqual({
      id: 'issue',
      name: 'issue',
      repo: 'api',
      issue: 12,
      line: 'Fixed #12. All tests pass.',
    });
    expect(out.next.usageLimit[0]?.continuesAt).toBe('2026-01-01T00:00:00.000Z');
    expect(out.waitsOnYou).toEqual({ flights: ['ask'], flightCards: 2, missions: [], asks: 1 });
    expect(out.counts).toEqual({ working: 1, background: 1 });
    expect([out.cursor, out.truncated]).toEqual([7, false]);
  });

  it('lists no hands-off flight, only counts it', () => {
    const out = boardDigest(
      digest({ finished: ['kept', 'bill', 'api'] }),
      [
        flight('kept', { status: 'done', handsOff: true }),
        flight('bill', { status: 'done', cwd: 'D:\\repos\\billing' }),
        flight('api', { status: 'done' }),
      ],
      [],
      { flightCards: 0, asks: 0 },
      ['D:\\repos\\billing'],
    );
    expect(out.next.finished.map((f) => f.id)).toEqual(['api']);
    expect(out.counts).toEqual({ handsOff: 2 });
  });

  it('keeps each group small and says how many it left out', () => {
    const many = Array.from({ length: DIGEST_GROUP_MAX + 5 }, (_, i) =>
      flight(`f${i}`, { status: 'done' }),
    );
    const out = boardDigest(
      digest({ finished: many.map((f) => f.id), more: { finished: 3 } }),
      many,
      [],
      { flightCards: 0, asks: 0 },
      [],
    );
    expect(out.next.finished).toHaveLength(DIGEST_GROUP_MAX);
    expect(out.more.finished).toBe(8);
  });

  it('counts the cards of each mission and its crew, never listing its flights', () => {
    const mission = {
      id: 'm1',
      name: 'Refunds',
      permissions: [{ id: 'c1' }, { id: 'c2' }],
    } as unknown as MissionInfo;
    const out = boardDigest(
      digest({
        missions: [
          {
            id: 'm1',
            name: 'Refunds',
            from: 'working',
            to: 'working',
            crew: { finished: ['a', 'b'] },
          },
        ],
      }),
      [],
      [mission],
      { flightCards: 0, asks: 0 },
      [],
    );
    expect(out.waitsOnYou.missions).toEqual([{ id: 'm1', name: 'Refunds', cards: 2 }]);
    expect(out.missions).toEqual([
      { id: 'm1', name: 'Refunds', from: 'working', to: 'working', crew: { finished: 2 } },
    ]);
  });
});
