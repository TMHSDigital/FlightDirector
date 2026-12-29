import type { FlightInfo, FlightPr, PrInfo } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import type { PrAnswer } from './pr.js';
import {
  flightPr,
  PR_AT_ONCE,
  PR_HEAD_MS,
  PR_LIMITED_MS,
  PR_NO_GH_MS,
  PR_OVER_MS,
  PR_SOON_MS,
  PR_STILL_MS,
  type PrBranch,
  PrWatch,
} from './pr-watch.js';

const pr = (checks: PrInfo['checks'][number]['state'][], more: Partial<PrInfo> = {}): PrInfo => ({
  number: 12,
  title: 'T',
  url: 'https://github.com/acme/app/pull/12',
  state: 'OPEN',
  isDraft: false,
  reviewDecision: null,
  checks: checks.map((state, i) => ({ name: `c${i}`, state })),
  ...more,
});

describe('flightPr (#643)', () => {
  it('reduces the checks to one word, the worst first', () => {
    const checks = (list: PrInfo['checks'][number]['state'][], more = {}) =>
      flightPr(pr(list, more), undefined, 5).checks;
    expect(checks(['pass', 'pending', 'fail'])).toBe('failing');
    expect(checks(['pass', 'pending'])).toBe('pending');
    expect(checks(['pass', 'skipped'])).toBe('passing');
    expect(checks([])).toBeNull();
    expect(checks(['fail'], { state: 'MERGED' })).toBeNull();
  });

  it('names its state, a draft apart', () => {
    const state = (more: Partial<PrInfo>) => flightPr(pr([], more), undefined, 5).state;
    expect(state({})).toBe('open');
    expect(state({ isDraft: true })).toBe('draft');
    expect(state({ state: 'MERGED', isDraft: true })).toBe('merged');
    expect(state({ state: 'CLOSED' })).toBe('closed');
  });

  it('marks when checks went from pending to failing, and only then', () => {
    const was = (checks: FlightPr['checks'], more = {}): FlightPr => ({
      number: 12,
      state: 'open',
      checks,
      ...more,
    });
    const at = (before: FlightPr | null | undefined) => flightPr(pr(['fail']), before, 5).failedAt;
    expect(at(was('pending'))).toBe(5);
    // Kept while it fails, so it is told once; not made up for one first seen failing.
    expect(at(was('failing', { failedAt: 3 }))).toBe(3);
    expect(at(undefined)).toBeUndefined();
    expect(at(was('passing'))).toBeUndefined();
    expect(at(was('pending', { number: 11 }))).toBeUndefined();
    expect(flightPr(pr(['pending']), was('failing', { failedAt: 3 }), 5).failedAt).toBeUndefined();
  });
});

describe('PrWatch (#643)', () => {
  /** A watch over fake flights, git, and gh, with a clock the test moves. */
  function world(ids: string[], more: Partial<FlightInfo> = {}) {
    const w = {
      now: 1_000_000,
      flights: ids.map(
        (id) =>
          ({
            id,
            cwd: `C:\\${id}`,
            status: 'working',
            worktree: null,
            ...more,
          }) as unknown as FlightInfo,
      ),
      head: { branch: 'feat/x', commit: 'a', isDefault: false } as Omit<PrBranch, 'root'> | null,
      answer: { pr: pr(['pass']) } as { pr: PrInfo | null } | { failed: 'gh' | 'limit' | 'other' },
      asked: [] as string[],
      /** How often git was asked for a branch. */
      heads: 0,
      /** git runs into its time limit. */
      late: false,
      published: 0,
      pr: (id: string) => w.flights.find((f) => f.id === id)?.pr,
      pass: async (ms: number) => {
        w.now += ms;
        await watch.tick();
      },
    };
    const watch = new PrWatch({
      flights: () => w.flights,
      head: async (root) => {
        w.heads++;
        if (w.late) throw new Error('git did not answer');
        return w.head && { root, ...w.head };
      },
      ask: async (root) => {
        w.asked.push(root);
        return { ...w.answer, at: w.now } as PrAnswer;
      },
      publish: (id, value) => {
        w.published++;
        w.flights = w.flights.map((f) => (f.id === id ? { ...f, pr: value } : f));
      },
      now: () => w.now,
    });
    return { w, watch };
  }

  it("keeps each flight's pull request, and null for a branch with none yet", async () => {
    const { w, watch } = world(['a']);
    await watch.tick();
    expect(w.pr('a')).toEqual({ number: 12, state: 'open', checks: 'passing' });
    w.answer = { pr: null };
    await w.pass(PR_STILL_MS);
    expect(w.pr('a')).toBeNull();
  });

  it('looks every 30 seconds while checks run, and less once nothing is moving', async () => {
    const { w, watch } = world(['a']);
    w.answer = { pr: pr(['pending']) };
    await watch.tick();
    await w.pass(PR_SOON_MS - 1);
    expect(w.asked).toHaveLength(1);
    w.answer = { pr: pr(['fail']) };
    await w.pass(1);
    expect(w.pr('a')).toEqual({ number: 12, state: 'open', checks: 'failing', failedAt: w.now });
    // Still failing on the same commit: the slow pace.
    await w.pass(PR_SOON_MS);
    expect(w.asked).toHaveLength(2);
    // The branch moves: seen at the next look, then watched closely.
    w.head = { branch: 'feat/x', commit: 'b', isDefault: false };
    watch.repoChanged('a');
    await w.pass(PR_STILL_MS);
    await w.pass(PR_SOON_MS);
    expect(w.asked).toHaveLength(4);
    w.answer = { pr: pr([], { state: 'MERGED' }) };
    await w.pass(PR_SOON_MS);
    expect(w.asked).toHaveLength(5);
    await w.pass(PR_OVER_MS - 1);
    expect(w.asked).toHaveLength(5);
  });

  it('looks soon after a turn ends, when a flight may have pushed', async () => {
    const { w, watch } = world(['a']);
    await watch.tick();
    watch.turnEnded('a');
    await w.pass(1);
    expect(w.asked).toHaveLength(2);
    await w.pass(PR_SOON_MS);
    expect(w.asked).toHaveLength(3);
    watch.turnEnded('no such flight');
  });

  it('asks for a few at a time, and reaches every flight', async () => {
    const ids = Array.from({ length: 7 }, (_, i) => `f${i}`);
    const { w, watch } = world(ids);
    // Two ticks at once share the room.
    await Promise.all([watch.tick(), watch.tick()]);
    expect(w.asked).toHaveLength(PR_AT_ONCE);
    for (let i = 0; i < 3; i++) await w.pass(5_000);
    expect(new Set(w.asked).size).toBe(7);
  });

  it('asks nothing for a flight that is starting, on the default branch, or in no repo', async () => {
    const { w, watch } = world(['a'], { status: 'starting' });
    await watch.tick();
    w.flights = w.flights.map((f) => ({ ...f, status: 'working' }));
    w.head = { branch: 'main', commit: 'a', isDefault: true };
    await watch.tick();
    w.head = null;
    watch.repoChanged('a');
    await w.pass(PR_STILL_MS);
    expect(w.asked).toEqual([]);
    expect(w.pr('a')).toBeUndefined();
  });

  it("drops the last branch's pull request once another is checked out", async () => {
    const { w, watch } = world(['a']);
    await watch.tick();
    w.head = { branch: 'feat/y', commit: 'c', isDefault: false };
    watch.repoChanged('a');
    w.answer = { failed: 'other' };
    await w.pass(PR_STILL_MS);
    expect(w.pr('a')).toBeUndefined();
  });

  it('asks git for the branch only after a change, a turn, or an hour (#780)', async () => {
    const { w, watch } = world(['a']);
    for (let i = 0; i < 10; i++) await w.pass(PR_STILL_MS);
    expect(w.asked).toHaveLength(10);
    expect(w.heads).toBe(1);
    watch.repoChanged('a');
    await w.pass(PR_STILL_MS);
    expect(w.heads).toBe(2);
    watch.turnEnded('a');
    await w.pass(1);
    expect(w.heads).toBe(3);
    // A folder nobody watches: its slow check.
    await w.pass(PR_HEAD_MS);
    expect(w.heads).toBe(4);
  });

  it('keeps no answer without a branch, which may be a git that failed', async () => {
    const { w } = world(['a']);
    w.head = null;
    await w.pass(1);
    const once = w.heads;
    for (let i = 0; i < 3; i++) await w.pass(PR_STILL_MS * 5);
    expect(w.heads).toBe(once + 3);
  });

  it('keeps the row when git does not answer in time, and still tells of failed checks (#782)', async () => {
    const { w, watch } = world(['a']);
    w.answer = { pr: pr(['pending']) };
    await watch.tick();
    const { head } = w;
    w.late = true;
    watch.repoChanged('a');
    await w.pass(PR_SOON_MS);
    expect(w.heads).toBe(2);
    expect(w.pr('a')?.checks).toBe('pending');
    w.late = false;
    w.answer = { pr: pr(['fail']) };
    await w.pass(PR_SOON_MS * 2);
    expect(w.pr('a')).toMatchObject({ checks: 'failing', failedAt: w.now });
    // A folder that left its branch clears it.
    w.head = head && { ...head, isDefault: true };
    watch.repoChanged('a');
    await w.pass(PR_STILL_MS);
    expect(w.pr('a')).toBeUndefined();
  });

  it('asks again when the repo changed while git was answering', async () => {
    const { w, watch } = world(['a']);
    const looking = watch.tick();
    watch.repoChanged('a');
    await looking;
    await w.pass(PR_STILL_MS);
    expect(w.heads).toBe(2);
  });

  it('stops asking for a while without gh, or at a rate limit', async () => {
    const { w, watch } = world(['a', 'b']);
    await watch.tick();
    // What was known stands through a rate limit.
    w.answer = { failed: 'limit' };
    await w.pass(PR_STILL_MS);
    const asked = w.asked.length;
    await w.pass(PR_LIMITED_MS - 1);
    expect(w.asked).toHaveLength(asked);
    expect(w.pr('a')).toMatchObject({ number: 12 });
    // With no gh, or signed out, nothing shows on any flight.
    w.answer = { failed: 'gh' };
    await w.pass(1);
    expect([w.pr('a'), w.pr('b')]).toEqual([undefined, undefined]);
    const then = w.asked.length;
    await w.pass(PR_NO_GH_MS - 1);
    expect(w.asked).toHaveLength(then);
    w.answer = { pr: pr(['pass']) };
    await w.pass(1);
    expect(w.pr('a')).toMatchObject({ number: 12 });
  });

  it('waits longer after each other failure, whatever turns end meanwhile', async () => {
    const { w, watch } = world(['a']);
    w.answer = { failed: 'other' };
    await watch.tick();
    watch.turnEnded('a');
    await w.pass(59_999);
    expect(w.asked).toHaveLength(1);
    await w.pass(1);
    expect(w.asked).toHaveLength(2);
    await w.pass(119_999);
    expect(w.asked).toHaveLength(2);
    await w.pass(1);
    expect(w.asked).toHaveLength(3);
  });

  it('forgets an open pull request once its worktree is gone, and keeps a merged one', async () => {
    const { w, watch } = world(['a', 'b'], { worktreeRemoved: true });
    const over: FlightPr = { number: 3, state: 'merged', checks: null };
    w.flights = w.flights.map((f) => ({
      ...f,
      pr: f.id === 'a' ? { number: 2, state: 'open', checks: 'pending' } : over,
    }));
    await watch.tick();
    expect([w.pr('a'), w.pr('b')]).toEqual([undefined, over]);
    expect(w.asked).toEqual([]);
  });
});
