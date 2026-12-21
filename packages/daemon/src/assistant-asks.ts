// "The Assistant asks" (docs/SPEC.md, Assistant): what the Assistant may not do by itself is put
// to the user as a card, with what it wants to do and why, and held until they answer. Only the
// user answers, through the app's own routes: nothing here is reachable from an MCP tool.
import { randomUUID } from 'node:crypto';
import { type AssistantAsk, MAX_ASK_DETAIL, MAX_ASK_DETAILS, MAX_ASSISTANT_ASKS } from '@fd/shared';
import { guarded } from './listeners.js';

/**
 * How a card ended: the user allowed or denied it; nobody answered in time; or it was never
 * shown or went away unanswered (too many waiting already, the Assistant's flight ended, Quit).
 */
export type AskOutcome = 'allow' | 'deny' | 'timeout' | 'gone';

/**
 * How long a card waits for the user: under ten minutes, since the Assistant's tool call waits on
 * it, not a permission's day (#681).
 */
export const ASK_HOLD_MS = 590_000;

interface Pending {
  card: AssistantAsk;
  settle: (outcome: AskOutcome) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class AssistantAsks {
  readonly #pending = new Map<string, Pending>();
  readonly #listeners = new Set<() => void>();
  readonly #now: () => number;
  readonly #holdMs: number;

  constructor(now: () => number = Date.now, holdMs = ASK_HOLD_MS) {
    this.#now = now;
    this.#holdMs = holdMs;
  }

  /** Called whenever the waiting cards change. */
  onChange(listener: () => void): void {
    this.#listeners.add(listener);
  }

  /** The cards waiting on the user, oldest first. */
  cards(): AssistantAsk[] {
    return [...this.#pending.values()].map((p) => p.card);
  }

  /**
   * Put a card to the user and wait for how it ends. Text past the card's size is cut. When
   * gone aborts (the call that asked went away), the card is taken down unanswered (#554).
   */
  ask(
    what: string,
    why: string,
    details: readonly string[] = [],
    gone?: AbortSignal,
  ): Promise<AskOutcome> {
    if (this.#pending.size >= MAX_ASSISTANT_ASKS || gone?.aborted) return Promise.resolve('gone');
    const id = randomUUID();
    const card: AssistantAsk = {
      id,
      what: what.slice(0, 300),
      ...(details.length > 0
        ? {
            details: details.slice(0, MAX_ASK_DETAILS).map((line) => line.slice(0, MAX_ASK_DETAIL)),
          }
        : {}),
      why: why.slice(0, 1000),
      askedAt: this.#now(),
    };
    return new Promise((settle) => {
      const timer = setTimeout(() => this.#settle(id, 'timeout'), this.#holdMs);
      const withdraw = () => this.#settle(id, 'gone');
      gone?.addEventListener('abort', withdraw, { once: true });
      this.#pending.set(id, {
        card,
        settle: (outcome) => {
          gone?.removeEventListener('abort', withdraw);
          settle(outcome);
        },
        timer,
      });
      this.#changed();
    });
  }

  /** The user's answer; false when no such card waits (answered already, timed out, gone). */
  answer(id: string, allow: boolean): boolean {
    return this.#settle(id, allow ? 'allow' : 'deny');
  }

  /** The Assistant's flight ended, or Quit: nothing it asked can be acted on any more. */
  clear(): void {
    for (const id of [...this.#pending.keys()]) this.#settle(id, 'gone');
  }

  dispose(): void {
    this.clear();
  }

  #settle(id: string, outcome: AskOutcome): boolean {
    const pending = this.#pending.get(id);
    if (!pending) return false;
    this.#pending.delete(id);
    clearTimeout(pending.timer);
    pending.settle(outcome);
    this.#changed();
    return true;
  }

  #changed(): void {
    for (const listener of this.#listeners) guarded(listener, 'an Assistant asks');
  }
}
