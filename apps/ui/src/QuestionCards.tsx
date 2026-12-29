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
function useTraceShown(cards: readonly QuestionCard[]): void {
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
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = questionAnswer(card.questions, picks);
  const set = (question: string, pick: Pick) => setPicks((p) => ({ ...p, [question]: pick }));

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
        {card.questions.map((q, qi) => {
          const pick = picks[q.question] ?? { labels: [], other: null };
          const name = `${card.id}-${qi}`;
          return (
            <fieldset key={q.question} className="question">
              <legend>
                {q.header && <span className="question-header">{q.header}</span>}
                {q.question}
              </legend>
              {q.options.map((o) => (
                <label key={o.label} className="row" title={o.description}>
                  <input
                    type={q.multiSelect ? 'checkbox' : 'radio'}
                    name={name}
                    checked={pick.other === null && pick.labels.includes(o.label)}
                    onChange={(e) =>
                      set(q.question, {
                        other: null,
                        labels: q.multiSelect
                          ? e.target.checked
                            ? [...(pick.other === null ? pick.labels : []), o.label]
                            : pick.labels.filter((l) => l !== o.label)
                          : [o.label],
                      })
                    }
                  />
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
                  type={q.multiSelect ? 'checkbox' : 'radio'}
                  name={name}
                  checked={pick.other !== null}
                  onChange={(e) =>
                    set(q.question, { labels: [], other: e.target.checked ? '' : null })
                  }
                />
                <span>Other</span>
              </label>
              {pick.other !== null && (
                <input
                  className="question-other"
                  value={pick.other}
                  maxLength={MAX_OTHER_ANSWER}
                  aria-label={`Your answer to: ${q.question}`}
                  placeholder="Your answer"
                  onChange={(e) => set(q.question, { labels: [], other: e.target.value })}
                />
              )}
            </fieldset>
          );
        })}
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
