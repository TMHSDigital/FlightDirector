import type { FlightInfo, HookPayload } from '@fd/shared';
import { describe, expect, it, vi } from 'vitest';
import { answerText, cardQuestions, QuestionDesk, type QuestionOutcome } from './questions.js';

const flight = { id: 'f1', name: 'api', cwd: 'C:\\repos\\api', worktree: null } as FlightInfo;
const payload = (questions: unknown): HookPayload =>
  ({
    hook_event_name: 'PermissionRequest',
    tool_name: 'AskUserQuestion',
    tool_input: { questions, extra: 1 },
  }) as HookPayload;
const ONE = [{ question: 'Go?', options: [{ label: 'Yes' }, { label: 'No' }] }];

describe('question cards (#637)', () => {
  it('holds only a question it can show', () => {
    expect(cardQuestions(payload(ONE))).toEqual(ONE);
    expect(cardQuestions(payload([]))).toBeNull();
    expect(cardQuestions(payload([{ question: 'No options' }]))).toBeNull();
    expect(new QuestionDesk().ask(flight, payload('nope'))).toBeNull();
  });

  it('turns picks into the text Claude Code takes, and refuses what does not fit', () => {
    const card = {
      questions: [
        { question: 'One?', options: [{ label: 'a' }, { label: 'b' }] },
        { question: 'Many?', options: [{ label: 'x' }, { label: 'y' }], multiSelect: true },
      ],
    };
    expect(
      answerText(card, {
        answers: { 'One?': { other: 'neither' }, 'Many?': { labels: ['y', 'x', 'y'] } },
      }),
    ).toEqual({ answers: { 'One?': 'neither', 'Many?': 'y, x' } });
    expect(
      answerText(card, { answers: { 'One?': { labels: ['a', 'b'] }, 'Many?': { labels: ['x'] } } }),
    ).toEqual({
      error: '"One?" takes one answer.',
    });
    expect(answerText(card, { answers: { 'One?': { labels: ['a'] } } })).toEqual({
      error: 'No answer for "Many?".',
    });
  });

  it('answers once, with the input kept and the picks added, and tells the outcome', async () => {
    const desk = new QuestionDesk({ now: () => 5 });
    const outcomes: QuestionOutcome[] = [];
    desk.onOutcome((_card, o) => outcomes.push(o));
    const asked = desk.ask(flight, payload(ONE));
    expect(desk.cards()).toEqual([
      { id: asked?.id, flightId: 'f1', member: 'api', questions: ONE, askedAt: 5 },
    ]);
    const id = asked?.id as string;
    expect(desk.answer(id, { answers: { 'Go?': { labels: ['Maybe'] } } }, 'app')).toMatchObject({
      ok: false,
    });
    expect(desk.answer(id, { answers: { 'Go?': { labels: ['Yes'] } } }, 'assistant')).toEqual({
      ok: true,
      answers: { 'Go?': 'Yes' },
    });
    expect(await asked?.answer).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: {
          behavior: 'allow',
          updatedInput: { questions: ONE, extra: 1, answers: { 'Go?': 'Yes' } },
        },
      },
    });
    expect(desk.answer(id, { answers: { 'Go?': { labels: ['No'] } } }, 'app')).toMatchObject({
      gone: true,
    });
    expect(outcomes).toEqual([{ kind: 'answered', by: 'assistant', answers: { 'Go?': 'Yes' } }]);
  });

  it('ends with no decision when the tile answers, the turn ends, or the time runs out', async () => {
    vi.useFakeTimers();
    try {
      const desk = new QuestionDesk({ holdMs: 1000 });
      const outcomes: string[] = [];
      desk.onOutcome((_c, o) => outcomes.push(o.kind));
      const a = desk.ask(flight, payload(ONE));
      const b = desk.ask(flight, payload(ONE));
      const c = desk.ask({ ...flight, id: 'f2' }, payload(ONE));
      desk.drop(a?.id as string);
      desk.clear('f1');
      vi.advanceTimersByTime(1000);
      expect(await Promise.all([a?.answer, b?.answer, c?.answer])).toEqual([{}, {}, {}]);
      expect(outcomes).toEqual(['tile', 'ended', 'timeout']);
      expect(desk.cards()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
