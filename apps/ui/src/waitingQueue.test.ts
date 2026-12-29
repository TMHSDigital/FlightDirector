import type { MissionInfo, PermissionCard, QuestionCard } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import {
  CHANGE_MS,
  ChangeGuard,
  followQueue,
  type QueueItem,
  queueItems,
  SURPRISE_MS,
} from './waitingQueue';

const permission = (id: string, askedAt: number, over: Partial<PermissionCard> = {}) =>
  ({
    id,
    flightId: `f-${id}`,
    member: `flight ${id}`,
    tool: 'Bash',
    summary: `run\n  ${id}`,
    askedAt,
    ...over,
  }) as PermissionCard;
const question = (id: string, askedAt: number): QuestionCard => ({
  id,
  flightId: `f-${id}`,
  member: `flight ${id}`,
  askedAt,
  questions: [{ question: `Which, ${id}?`, options: [{ label: 'A' }, { label: 'B' }] }],
});
const none = {
  permissions: [],
  missions: [],
  questions: [],
  asks: [],
  permissionsInTile: [],
  questionsInTile: [],
};

describe('queueItems (#770)', () => {
  it('has everything that waits, oldest first, whoever asks', () => {
    const items = queueItems({
      permissions: [permission('late', 60), permission('early', 10)],
      missions: [
        { id: 'm1', name: 'Tax', permissions: [permission('member', 30)] },
      ] as unknown as MissionInfo[],
      questions: [question('q', 20)],
      asks: [{ id: 'a', what: 'Start 1 flight', why: 'x', askedAt: 40 }],
      permissionsInTile: [permission('old', 5)],
      questionsInTile: [question('oldq', 50)],
    });
    expect(items.map((i) => i.key)).toEqual([
      't:old',
      'p:early',
      'q:q',
      'p:member',
      'a:a',
      't:oldq',
      'p:late',
    ]);
    expect(items.map((i) => i.kind)).toEqual([
      'tile',
      'permission',
      'question',
      'permission',
      'ask',
      'tile',
      'permission',
    ]);
    // On one line, and a mission's knows its mission, whose route answers it.
    expect(items[1]).toMatchObject({ line: 'run early', mission: null });
    expect(items[3]).toMatchObject({ mission: { id: 'm1', name: 'Tax' } });
  });
});

describe('followQueue (#770)', () => {
  const items = (...ids: string[]): QueueItem[] =>
    queueItems({ ...none, permissions: ids.map((id, i) => permission(id, i)) });
  const start = followQueue({ order: [], current: null }, items('a', 'b', 'c'));

  it('starts with the oldest', () => {
    expect(start).toEqual({ order: ['p:a', 'p:b', 'p:c'], current: 'p:a' });
  });

  it('puts one that arrives at the end, even an older one, and never on screen', () => {
    const next = followQueue({ ...start, current: 'p:b' }, items('z', 'a', 'b', 'c'));
    expect(next).toEqual({ order: ['p:a', 'p:b', 'p:c', 'p:z'], current: 'p:b' });
  });

  it('goes on to the one after an answered one, or the one before the last', () => {
    expect(followQueue({ ...start, current: 'p:b' }, items('a', 'c')).current).toBe('p:c');
    expect(followQueue({ ...start, current: 'p:c' }, items('a', 'b')).current).toBe('p:b');
  });

  it('goes on to one that arrived as the last was answered', () => {
    const last = { order: ['p:a'], current: 'p:a' };
    expect(followQueue(last, items('n'))).toEqual({ order: ['p:n'], current: 'p:n' });
    // Rather than back to one the user skipped.
    const skipped = { order: ['p:a', 'p:b'], current: 'p:b' };
    expect(followQueue(skipped, items('a', 'n')).current).toBe('p:n');
  });

  it('ends with none, and starts again with the next', () => {
    const end = followQueue(start, []);
    expect(end).toEqual({ order: [], current: null });
    expect(followQueue(end, items('x')).current).toBe('p:x');
  });

  it('is the same object while nothing changed', () => {
    expect(followQueue(start, items('a', 'b', 'c'))).toBe(start);
  });
});

describe('ChangeGuard (#770)', () => {
  it("ignores a click or key for a moment after the user's own answer", () => {
    const guard = new ChangeGuard();
    expect(guard.holds(0)).toBe(false);
    guard.changed(true, 1000);
    expect(guard.holds(1000)).toBe(true);
    expect(guard.holds(1000 + CHANGE_MS - 1)).toBe(true);
    expect(guard.holds(1000 + CHANGE_MS)).toBe(false);
  });

  it('waits for a pause when a card came up by itself, as the user may be typing', () => {
    const guard = new ChangeGuard();
    guard.changed(false, 0);
    let at = 0;
    for (let i = 0; i < 10; i++) {
      at += SURPRISE_MS - 100;
      expect(guard.holds(at)).toBe(true);
    }
    expect(guard.holds(at + SURPRISE_MS)).toBe(false);
  });
});
