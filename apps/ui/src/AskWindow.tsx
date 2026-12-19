import type { QuestionAnswer } from '@fd/shared';
import { useState } from 'react';
import { AskItem } from './AssistantAsks';
import type { WaitingItem } from './askQueue';
import { useDialogFocus } from './dialogFocus';
import { QuestionItem } from './QuestionCards';

/**
 * The ask window (docs/SPEC.md, The ask window): one thing waiting on the user at a time, flights'
 * questions and what the Assistant asks, over the blurred board. The same cards as the sidebar,
 * so an answer here is the same answer. Focus goes to the window itself, never a button, so a
 * stray Enter answers nothing; the whole window is the user's alone (window control refuses it).
 */
export function AskWindow({
  items,
  onAnswerQuestion,
  onAnswerAsk,
  onShow,
  onCollapse,
}: {
  items: readonly WaitingItem[];
  onAnswerQuestion: (cardId: string, answer: QuestionAnswer) => Promise<void>;
  onAnswerAsk: (askId: string, allow: boolean) => Promise<void>;
  onShow: (flightId: string) => void;
  onCollapse: () => void;
}) {
  const dialog = useDialogFocus<HTMLDivElement>();
  const [index, setIndex] = useState(0);
  const at = Math.min(index, items.length - 1);
  const item = items[at];
  if (!item) return null;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the dimmed backdrop puts the window away; Answer later does the same
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc and the Answer later button are the keyboard path
    <div
      className="switcher-backdrop ask-window-backdrop"
      onClick={onCollapse}
      data-assistant-protected=""
    >
      <div
        ref={dialog}
        tabIndex={-1}
        className="ask-window"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ask-window-title"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onCollapse();
        }}
      >
        <header className="ask-window-head">
          <h2 id="ask-window-title">
            {item.kind === 'ask' ? 'The Assistant asks you' : 'The Assistant: a flight asks you'}
          </h2>
          {items.length > 1 && (
            <span className="muted">
              {at + 1} of {items.length}
            </span>
          )}
        </header>
        <ul className="permission-cards ask-window-card">
          {item.kind === 'question' ? (
            <QuestionItem
              key={item.key}
              card={item.card}
              onAnswer={(answer) => onAnswerQuestion(item.card.id, answer)}
              onShow={(flightId) => {
                onCollapse();
                onShow(flightId);
              }}
            />
          ) : (
            <AskItem
              key={item.key}
              ask={item.ask}
              heading={false}
              onAnswer={(allow) => onAnswerAsk(item.ask.id, allow)}
            />
          )}
        </ul>
        <footer className="row ask-window-foot">
          {items.length > 1 && (
            <>
              <button type="button" disabled={at === 0} onClick={() => setIndex(at - 1)}>
                Previous
              </button>
              <button
                type="button"
                disabled={at === items.length - 1}
                onClick={() => setIndex(at + 1)}
              >
                Next
              </button>
            </>
          )}
          <button
            type="button"
            className="ask-window-later"
            title="Put this away until something new asks. It stays in the sidebar, and the next card hotkey opens it again."
            onClick={onCollapse}
          >
            Answer later
          </button>
        </footer>
      </div>
    </div>
  );
}
