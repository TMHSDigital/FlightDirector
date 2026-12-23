// Question cards (#637): Claude Code's question menu (`AskUserQuestion`) held open, as a
// permission card is, so the user can answer it in the app, from a paired phone, or through the
// Assistant passing on what they said (relay_answer). Claude Code's own menu stays open in the
// tile meanwhile, and answering there still works: then Claude Code gives up on the held request
// and the card goes. Any other end (the turn ends, the flight exits, the time runs out) answers
// with no decision, as for a permission. Held in memory only, for up to a day (QUESTION_HOLD_MS,
// #678), as a permission is since #681; its hook has its own entry and timeout.
import { randomUUID } from 'node:crypto';
import {
  CardQuestion,
  type FlightInfo,
  type HookPayload,
  MAX_CARD_QUESTIONS,
  QUESTION_HOLD_MS,
  type QuestionAnswer,
  type QuestionCard,
} from '@fd/shared';
import { z } from 'zod';
import { guarded } from './listeners.js';
import { trace } from './trace.js';

/** Who answered a question card, or how it ended without an answer. */
export type QuestionAnsweredBy = 'app' | 'phone' | 'assistant' | 'connected-app';
export type QuestionOutcome =
  | { kind: 'answered'; by: QuestionAnsweredBy; answers: Record<string, string> }
  | { kind: 'tile' | 'timeout' | 'ended' };

/** The hook's answer: none (Claude Code's own menu decides), or the user's picks. */
type HookAnswer = Record<string, unknown>;

interface Held {
  card: QuestionCard;
  input: Record<string, unknown>;
  resolve: (answer: HookAnswer) => void;
  timer: ReturnType<typeof setTimeout>;
}

const Questions = z.array(CardQuestion).min(1).max(MAX_CARD_QUESTIONS);

/** The questions of an AskUserQuestion call, or null when its input is not one. */
export function cardQuestions(payload: HookPayload): QuestionCard['questions'] | null {
  const input = payload.tool_input as { questions?: unknown } | undefined;
  const parsed = Questions.safeParse(input?.questions);
  return parsed.success ? parsed.data : null;
}

/**
 * The user's answer as Claude Code takes it: each question's text to the label picked (several
 * joined with ", "), or the user's own text. An error in words when a question is left out, a
 * label is not one of its options, or a single-choice question gets several.
 */
export function answerText(
  card: Pick<QuestionCard, 'questions'>,
  answer: QuestionAnswer,
): { answers: Record<string, string> } | { error: string } {
  const answers: Record<string, string> = {};
  for (const q of card.questions) {
    const given = answer.answers[q.question];
    if (!given) return { error: `No answer for "${q.question}".` };
    if ('other' in given) {
      answers[q.question] = given.other;
      continue;
    }
    const labels = [...new Set(given.labels)];
    const unknown = labels.find((l) => !q.options.some((o) => o.label === l));
    if (unknown !== undefined) {
      return { error: `"${unknown}" is not one of the options of "${q.question}".` };
    }
    if (!q.multiSelect && labels.length > 1) {
      return { error: `"${q.question}" takes one answer.` };
    }
    answers[q.question] = labels.join(', ');
  }
  return { answers };
}

export class QuestionDesk {
  readonly #held = new Map<string, Held>();
  readonly #listeners = new Set<() => void>();
  readonly #outcomes = new Set<(card: QuestionCard, outcome: QuestionOutcome) => void>();
  readonly #now: () => number;
  readonly #holdMs: number;

  constructor({ now = Date.now, holdMs = QUESTION_HOLD_MS } = {}) {
    this.#now = now;
    this.#holdMs = holdMs;
  }

  /**
   * Hold a flight's question: its card, and the answer to give the hook once it is decided.
   * Null when the call holds no question the card can show (then nothing is held).
   */
  ask(
    flight: FlightInfo,
    payload: HookPayload,
  ): { id: string; answer: Promise<HookAnswer> } | null {
    const questions = cardQuestions(payload);
    if (!questions) return null;
    const id = randomUUID();
    const card: QuestionCard = {
      id,
      flightId: flight.id,
      member: flight.name ?? flight.worktree?.branch ?? flight.cwd,
      questions,
      askedAt: this.#now(),
    };
    const input = (payload.tool_input ?? {}) as Record<string, unknown>;
    const answer = new Promise<HookAnswer>((resolve) => {
      const timer = setTimeout(() => this.#end(id, { kind: 'timeout' }), this.#holdMs);
      timer.unref?.();
      this.#held.set(id, { card, input, resolve, timer });
    });
    // By its card as well, so `pnpm logs --card` finds a question's whole life (#680).
    trace.info('questions', 'held', { flightId: flight.id, cardId: id }, () => ({
      id,
      questions: questions.length,
    }));
    this.#changed();
    return { id, answer };
  }

  /**
   * Answer a held question: the picks are checked against its options first. 'gone' when no such
   * card waits (already answered, or ended); an error in words when the answer does not fit.
   */
  answer(
    id: string,
    answer: QuestionAnswer,
    by: QuestionAnsweredBy,
  ): { ok: true; answers: Record<string, string> } | { ok: false; error: string; gone?: true } {
    const held = this.#held.get(id);
    if (!held)
      return { ok: false, gone: true, error: 'That question was already answered, or it ended.' };
    const text = answerText(held.card, answer);
    if ('error' in text) return { ok: false, error: text.error };
    this.#end(id, { kind: 'answered', by, answers: text.answers });
    return { ok: true, answers: text.answers };
  }

  /** Claude Code gave up on the held request: answered in the tile, or its turn moved on. */
  drop(id: string): void {
    this.#end(id, { kind: 'tile' });
  }

  /** The flight's turn ended, a new one began, or it exited: its questions go unanswered. */
  clear(flightId: string): void {
    for (const [id, held] of this.#held) {
      if (held.card.flightId === flightId) this.#end(id, { kind: 'ended' });
    }
  }

  cards(): QuestionCard[] {
    return [...this.#held.values()].map((h) => h.card).sort((a, b) => a.askedAt - b.askedAt);
  }

  card(id: string): QuestionCard | undefined {
    return this.#held.get(id)?.card;
  }

  onChange(listener: () => void): void {
    this.#listeners.add(listener);
  }

  /** Each card's end, for the logs: who answered it, or how it ended without an answer. */
  onOutcome(listener: (card: QuestionCard, outcome: QuestionOutcome) => void): void {
    this.#outcomes.add(listener);
  }

  /** Release every held question with no decision, so Quit never waits on one. */
  releaseAll(): void {
    for (const id of [...this.#held.keys()]) this.#end(id, { kind: 'ended' });
  }

  #end(id: string, outcome: QuestionOutcome): void {
    const held = this.#held.get(id);
    if (!held) return;
    this.#held.delete(id);
    clearTimeout(held.timer);
    held.resolve(
      outcome.kind === 'answered'
        ? {
            hookSpecificOutput: {
              hookEventName: 'PermissionRequest',
              decision: {
                behavior: 'allow',
                updatedInput: { ...held.input, answers: outcome.answers },
              },
            },
          }
        : {},
    );
    trace.info('questions', 'ended', { flightId: held.card.flightId, cardId: id }, () => ({
      id,
      outcome: outcome.kind,
      ...(outcome.kind === 'answered' ? { by: outcome.by } : {}),
    }));
    for (const listener of this.#outcomes) {
      guarded(() => listener(held.card, outcome), 'a question outcome');
    }
    this.#changed();
  }

  #changed(): void {
    for (const listener of this.#listeners) guarded(listener, 'a question card');
  }
}
