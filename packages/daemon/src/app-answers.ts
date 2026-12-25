// The user's spoken answer to a card, passed on by a connected app whose switch is on
// (docs/SPEC.md, Connected apps, Answering by voice; #712). Each answer names one card by its id,
// and reaches it through the same functions as a press on the card in the app. Nothing here
// remembers an answer for later calls, approves a plan, or touches the Assistant's own cards.
import {
  type ActsLogLine,
  type AppAnswer,
  type AppAnswerResult,
  type FlightInfo,
  MAX_OTHER_ANSWER,
  type PermissionAnswer,
  type QuestionAnswer,
  type QuestionCard,
  showHidden,
} from '@fd/shared';
import { sayWait, spoken } from './app-board.js';
import { speakable } from './card-speech.js';
import { scrubSecrets } from './diagnostics.js';
import type { Lapse } from './permissions.js';
import { answerFlightCard, answerMissionCard } from './routes/missions.js';
import type { Services } from './routes/types.js';

/** Answers kept to tell one sent again from a new one, and to say later that a call was not run. */
const KEPT = 200;

const WHY: Record<Exclude<AppAnswerResult, 'done' | 'off'>, string> = {
  gone: 'the card no longer waited',
  click: 'that one is answered in FlightDirector',
  unfit: 'the answer does not fit the card',
};

type Needs = Pick<Services, 'registry' | 'permissions' | 'questions' | 'asks' | 'missions'>;

export interface AnsweringApp {
  readonly app: string;
  readonly name: string;
  send(message: unknown): void;
}

export class AppAnswers {
  readonly #services: Needs;
  /** Whether the user lets this app answer, now. */
  readonly #on: (app: string) => boolean;
  readonly #log: (line: ActsLogLine) => void;
  readonly #kept = new Map<
    string,
    { from: AnsweringApp; key: string; result: Promise<AppAnswerResult> }
  >();

  constructor(services: Needs, on: (app: string) => boolean, log: (line: ActsLogLine) => void) {
    this.#services = services;
    this.#on = on;
    this.#log = log;
  }

  async answer(from: AnsweringApp, message: AppAnswer): Promise<void> {
    const { card } = message;
    from.send({ type: 'answered', card, result: await this.#take(from, message) });
  }

  /** An allowed call was not run after all: the app that passed the yes on is told. */
  lapsed(l: Lapse, send: (app: string, message: unknown) => void): void {
    const kept = l.allowed ? this.#kept.get(l.card) : undefined;
    if (!kept) return;
    const say = `What you allowed for ${this.#who(l.flightId)} did not run.`;
    send(kept.from.app, { type: 'not-run', card: l.card, say });
  }

  #take(from: AnsweringApp, message: AppAnswer): Promise<AppAnswerResult> {
    const { card, heard: _heard, voice: _voice, ...what } = message;
    const key = JSON.stringify([from.app, what]);
    const was = this.#kept.get(card);
    // Sent again after a broken connection: it was done once, and is said to be done.
    if (was) return was.key === key ? was.result : Promise.resolve('gone');
    if (!this.#on(from.app)) return Promise.resolve('off');
    // Read before it is answered: then the card is gone.
    const read = this.#read(card);
    const result = this.#do(message);
    this.#kept.set(card, { from, key, result });
    for (const old of this.#kept.keys()) {
      if (this.#kept.size <= KEPT) break;
      this.#kept.delete(old);
    }
    return result.then(
      (done) => {
        if (done !== 'done') this.#kept.delete(card);
        this.#log({
          at: Date.now(),
          app: from.name,
          text: `${TEXT[message.do]} ${read.who}`,
          ...(read.say ? { read: read.say } : {}),
          heard: scrubSecrets(showHidden(message.heard)),
          voice: message.voice,
          ...(done === 'done' || done === 'off' ? {} : { refused: WHY[done] }),
        });
        return done;
      },
      (err: unknown) => {
        this.#kept.delete(card);
        console.error('daemon: an answer by voice failed:', err);
        return 'gone';
      },
    );
  }

  /** Everything up to the answer itself happens in one go, so the switch and the card still hold. */
  async #do(message: AppAnswer): Promise<AppAnswerResult> {
    const { permissions, questions, asks } = this.#services;
    const { card: id } = message;
    const question = questions.card(id);
    const permission = permissions.allCards().find((c) => c.id === id);
    const waiting = question ?? permission;
    if (!waiting) return asks.cards().some((c) => c.id === id) ? 'click' : 'gone';
    const flight = this.#flight(waiting.flightId);
    if (!flight || flight.role === 'assistant' || flight.signIn) return 'click';
    if (question) {
      if (!speakable(question)) return 'click';
      const given = message.do === 'pick' ? answersFor(question, message.answers) : null;
      if (!given) return 'unfit';
      const done = questions.answer(id, given, 'connected-app');
      return done.ok ? 'done' : done.gone ? 'gone' : 'unfit';
    }
    if (message.do === 'pick') return 'unfit';
    if (message.do === 'allow' && permission?.tool === 'ExitPlanMode') return 'click';
    const reason = message.do === 'deny' ? message.note?.trim() : undefined;
    if (reason && (reason.length > MAX_OTHER_ANSWER || hides(reason))) return 'unfit';
    const answer: PermissionAnswer = {
      decision: message.do,
      ...(reason ? { reason } : {}),
    };
    const mission = permissions.missionOf(id);
    const taken = mission
      ? await answerMissionCard(this.#services, mission, id, answer, 'voice')
      : answerFlightCard(this.#services, id, answer, 'by voice');
    return taken ? 'done' : 'gone';
  }

  #flight(id: string): FlightInfo | undefined {
    return this.#services.registry.list().find((f) => f.id === id);
  }
  #who(flightId: string): string {
    const f = this.#flight(flightId);
    return f ? spoken(f, this.#services.registry.list()) : 'a flight that is gone';
  }

  /** What the app was given to read out for a card, and whose it is. */
  #read(id: string): { who: string; say: string } {
    const { permissions, questions, registry } = this.#services;
    const card = questions.card(id) ?? permissions.allCards().find((c) => c.id === id);
    if (!card) return { who: 'a card that is gone', say: '' };
    const flights = registry.list();
    const flight = this.#flight(card.flightId);
    const ask = flight && sayWait(card, flight, flights, permissions.speech(id));
    return { who: this.#who(card.flightId), say: ask?.say.join(' ') ?? '' };
  }
}

const TEXT = { allow: 'yes to', deny: 'no to', pick: 'an answer to' } as const;

/**
 * Text with what does not show: words that Claude reads and the user does not. Refused, not
 * dropped. The joiners and styles of emoji and of some scripts are neither.
 */
export const hides = (text: string) => {
  const plain = text.replace(/\u200c|\u200d|\ufe0e|\ufe0f/g, '');
  return showHidden(plain) !== plain;
};

/** The card's own words for what was picked, or null when the answers do not fit it exactly. */
export function answersFor(
  card: Pick<QuestionCard, 'questions'>,
  given: Extract<AppAnswer, { do: 'pick' }>['answers'],
): QuestionAnswer | null {
  if (given.length !== card.questions.length || !speakable(card)) return null;
  const answers: [string, QuestionAnswer['answers'][string]][] = [];
  for (const [i, q] of card.questions.entries()) {
    const one = given[i];
    if (!one) return null;
    if ('other' in one) {
      const other = one.other.trim();
      if (!other || other.length > MAX_OTHER_ANSWER || hides(other)) return null;
      answers.push([q.question, { other }]);
      continue;
    }
    const picks = new Set(one.picks);
    if (picks.size !== one.picks.length || (picks.size > 1 && !q.multiSelect)) return null;
    const picked = one.picks.map((p) => q.options[p]?.label);
    if (picked.some((label) => label === undefined)) return null;
    answers.push([q.question, { labels: picked as string[] }]);
  }
  return { answers: Object.fromEntries(answers) };
}
