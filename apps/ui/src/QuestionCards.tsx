// Question cards (#637): a flight's question menu (Claude Code's AskUserQuestion), held by the
// daemon so it can be answered here, from a paired phone, or by the Assistant passing on what the
// user said. The tile's own menu still works; whichever answer comes first wins.
import {
  type CardQuestion,
  errorText,
  MAX_OTHER_ANSWER,
  type QuestionAnswer,
  type QuestionCard,
} from '@fd/shared';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { PROTECTED_MARK, useHandsOff } from './handsOff';
import { CARD_KEYS, neighbour } from './PermissionCards';
import { useBoard } from './store';
import { traceUi } from './uiTrace';

/** What is picked for one question: option labels, or the user's own text for "Other". */
interface Pick {
  labels: string[];
  other: string | null;
}

/** Each question card that comes under Waiting on you, and each that goes, in the trace (#680). */
export function useTraceShown(cards: readonly QuestionCard[]): void {
  const shown = useRef<ReadonlySet<string>>(new Set());
  const ids = cards.map((c) => c.id).join(' ');
  // biome-ignore lint/correctness/useExhaustiveDependencies: the ids say when the cards changed
  useEffect(() => {
    const now = new Set(cards.map((c) => c.id));
    for (const card of cards) {
      if (!shown.current.has(card.id)) {
        traceUi('cards', 'question card shown', { cardId: card.id, flightId: card.flightId });
      }
    }
    for (const id of shown.current) {
      if (!now.has(id)) traceUi('cards', 'question card removed', { cardId: id });
    }
    shown.current = now;
  }, [ids]);
  // The last card can take Waiting on you away with it: those still shown go too.
  useEffect(
    () => () => {
      for (const id of shown.current) traceUi('cards', 'question card removed', { cardId: id });
      shown.current = new Set();
    },
    [],
  );
}

export function QuestionCards({
  cards,
  onAnswer,
  onShow,
}: {
  cards: readonly QuestionCard[];
  onAnswer: (cardId: string, answer: QuestionAnswer) => Promise<void>;
  onShow?: (flightId: string) => void;
}) {
  useTraceShown(cards);
  if (cards.length === 0) return null;
  return (
    <ul className="question-cards" aria-label="Questions waiting on you">
      {cards.map((card) => (
        <QuestionItem
          key={card.id}
          card={card}
          onAnswer={(a) => onAnswer(card.id, a)}
          onShow={onShow}
        />
      ))}
    </ul>
  );
}

/** The answer to send, or null while a question has nothing picked. */
export function questionAnswer(
  questions: readonly CardQuestion[],
  picks: Record<string, Pick>,
): QuestionAnswer | null {
  const answers: QuestionAnswer['answers'] = {};
  for (const q of questions) {
    const pick = picks[q.question];
    if (pick?.other !== null && pick?.other !== undefined) {
      if (pick.other.trim() === '') return null;
      answers[q.question] = { other: pick.other.trim() };
    } else if (pick && pick.labels.length > 0) {
      answers[q.question] = { labels: pick.labels };
    } else {
      return null;
    }
  }
  return { answers };
}

/** What the user has picked on a card so far, and the answer it makes. */
export function useQuestionPicks(card: QuestionCard) {
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const of = (q: CardQuestion): Pick => picks[q.question] ?? { labels: [], other: null };
  const set = (q: CardQuestion, pick: Pick) => setPicks((p) => ({ ...p, [q.question]: pick }));
  /** An option picked, or for a question that takes several, ticked or not. */
  const choose = (q: CardQuestion, label: string, on: boolean) => {
    const pick = of(q);
    const others = pick.other === null ? pick.labels.filter((l) => l !== label) : [];
    set(q, { other: null, labels: q.multiSelect ? [...others, ...(on ? [label] : [])] : [label] });
  };
  return {
    of,
    choose,
    other: (q: CardQuestion, text: string | null) => set(q, { labels: [], other: text }),
    /** Pick by its number as the card shows it, "Other" last. False when there is no such choice. */
    pickNumber: (q: CardQuestion, n: number): boolean => {
      const option = q.options[n - 1];
      if (option) choose(q, option.label, !of(q).labels.includes(option.label));
      else if (n === q.options.length + 1) set(q, { labels: [], other: of(q).other ?? '' });
      else return false;
      return true;
    },
    answer: questionAnswer(card.questions, picks),
  };
}

/** A card's questions with their choices. */
export function QuestionFields({
  card,
  picks,
  numbered = false,
}: {
  card: QuestionCard;
  picks: ReturnType<typeof useQuestionPicks>;
  /** Each choice has its number before it, the key that picks it. */
  numbered?: boolean;
}) {
  return card.questions.map((q, qi) => {
    const pick = picks.of(q);
    const name = `${card.id}-${qi}`;
    const type = q.multiSelect ? 'checkbox' : 'radio';
    return (
      <fieldset key={q.question} className="question">
        <legend>
          {q.header && <span className="question-header">{q.header}</span>}
          {q.question}
        </legend>
        {q.options.map((o, n) => (
          <label key={o.label} className="row" title={o.description}>
            <input
              type={type}
              name={name}
              checked={pick.other === null && pick.labels.includes(o.label)}
              onChange={(e) => picks.choose(q, o.label, e.target.checked)}
            />
            {numbered && n < 9 && <kbd>{n + 1}</kbd>}
            <span>
              {o.label}
              {o.description && (
                <span className="muted question-option-about">{o.description}</span>
              )}
            </span>
          </label>
        ))}
        <label className="row">
          <input
            type={type}
            name={name}
            checked={pick.other !== null}
            onChange={(e) => picks.other(q, e.target.checked ? '' : null)}
          />
          {numbered && q.options.length < 9 && <kbd>{q.options.length + 1}</kbd>}
          <span>Other</span>
        </label>
        {pick.other !== null && (
          <input
            className="question-other"
            value={pick.other}
            maxLength={MAX_OTHER_ANSWER}
            aria-label={`Your answer to: ${q.question}`}
            placeholder="Your answer"
            onChange={(e) => picks.other(q, e.target.value)}
          />
        )}
      </fieldset>
    );
  });
}

/** One question card, also shown in the ask window. */
export function QuestionItem({
  card,
  onAnswer,
  onShow,
}: {
  card: QuestionCard;
  onAnswer: (answer: QuestionAnswer) => Promise<void>;
  onShow: ((flightId: string) => void) | undefined;
}) {
  // The user's alone where the Assistant must not answer: a hands-off flight's, and its own.
  const handsOff = useHandsOff(card.flightId);
  const own = useBoard((s) =>
    s.flights.some((f) => f.id === card.flightId && f.role === 'assistant'),
  );
  const picks = useQuestionPicks(card);
  const { answer } = picks;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async () => {
    if (!answer) return;
    setBusy(true);
    setError(null);
    try {
      await onAnswer(answer);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  // Up and Down on the card itself move between cards, as on permission cards (#651); the next
  // card hotkey reaches it too.
  const onKey = (e: KeyboardEvent<HTMLLIElement>) => {
    if (e.target !== e.currentTarget || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    neighbour(e.currentTarget, e.key === 'ArrowDown' ? 1 : -1)?.focus();
  };
  const first = card.questions[0]?.question ?? '';
  return (
    <li
      className="question-card"
      {...(handsOff || own ? PROTECTED_MARK : {})}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the card takes keys of its own (#651)
      tabIndex={0}
      {...{ [CARD_KEYS]: '' }}
      aria-label={`${card.member} asks you: ${first}${card.questions.length > 1 ? ` (and ${card.questions.length - 1} more)` : ''}`}
      onKeyDown={onKey}
    >
      <div className="permission-who">
        {onShow ? (
          <button
            type="button"
            className="permission-flight"
            title={`Show ${card.member}, where Claude Code asks too`}
            onClick={() => onShow(card.flightId)}
          >
            {card.member}
          </button>
        ) : (
          <strong>{card.member}</strong>
        )}{' '}
        asks you
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <QuestionFields card={card} picks={picks} />
        <div className="row">
          <button
            type="submit"
            className="primary"
            disabled={busy || !answer}
            title="Send these answers to the flight. Its tile's own menu closes."
          >
            Answer
          </button>
        </div>
      </form>
      {error && <p className="error">{error}</p>}
    </li>
  );
}
