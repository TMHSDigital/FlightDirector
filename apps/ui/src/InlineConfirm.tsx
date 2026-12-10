import { useEffect, useRef, useState } from 'react';

/** How long a question waits for its answer; after that it is taken as No. */
export const CONFIRM_MS = 6000;

/**
 * A question asked in place, where the action was (docs/SPEC.md, Layouts; #207): "Stop? Yes / No"
 * on a flight's row in place of a dialog that would block the whole app. Focus goes to Yes, so a
 * screen reader says the whole question (the group's name) and Enter answers it; Esc is No, and so
 * is no answer within a few seconds, unless the pointer rests on it. If it had focus as it was
 * answered, `returnFocus` then says where focus goes. A question that goes away unanswered (its row
 * went working, the line was replaced) is answered No, so it never comes back later on its own
 * with focus on Yes (#380).
 */
export function InlineConfirm({
  question,
  detail,
  onAnswer,
  returnFocus,
  ms = CONFIRM_MS,
}: {
  /** The few words that show: "Stop?". */
  question: string;
  /** The whole question, for the tooltip and for screen readers. */
  detail: string;
  onAnswer: (yes: boolean) => void;
  /** Hand focus back when the question had it as it ended. */
  returnFocus?: () => void;
  ms?: number;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const yes = useRef<HTMLButtonElement>(null);
  const [held, setHeld] = useState(false);
  const latest = useRef({ onAnswer, returnFocus });
  latest.current = { onAnswer, returnFocus };

  // Focus is handed back once the question is gone, when what it stood in for is there again.
  const hadFocus = useRef(false);
  const answered = useRef(false);
  const answer = (reply: boolean) => {
    answered.current = true;
    hadFocus.current = root.current?.contains(document.activeElement) ?? false;
    latest.current.onAnswer(reply);
  };
  const latestAnswer = useRef(answer);
  latestAnswer.current = answer;

  useEffect(() => {
    yes.current?.focus();
    return () => {
      if (!answered.current) latest.current.onAnswer(false);
      if (hadFocus.current) latest.current.returnFocus?.();
    };
  }, []);
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(() => latestAnswer.current(false), ms);
    return () => clearTimeout(timer);
  }, [held, ms]);

  return (
    // biome-ignore lint/a11y/useSemanticElements: a question and its two answers inside a row, not a form's fieldset
    <span
      ref={root}
      className="confirm-inline"
      role="group"
      aria-label={detail}
      title={detail}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        answer(false);
      }}
    >
      <span className="confirm-question" aria-hidden="true">
        {question}
      </span>
      <button
        ref={yes}
        type="button"
        className="row-action"
        // The second click of a double click on the action is not an answer.
        onClick={(e) => {
          if (e.detail <= 1) answer(true);
        }}
      >
        Yes
      </button>
      <button type="button" className="row-action" onClick={() => answer(false)}>
        No
      </button>
    </span>
  );
}
