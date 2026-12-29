import {
  ASSISTANT_NAME,
  type AssistantAsk,
  type FlightInfo,
  type PermissionAnswer,
  type PermissionCard,
} from '@fd/shared';
import { AssistantAsks } from './AssistantAsks';
import { ASSISTANT_TITLE, AssistantMark } from './AssistantMark';
import { type AssistantRowState, inTurn, STOP_TITLE } from './assistant';
import { PermissionCards } from './PermissionCards';
import { RepeatLine } from './QuickActionStrip';
import { RemoteMark } from './RemoteMark';
import { rowDetail, rowStatus, workStep } from './rowText';
import { StatusDot } from './StatusDot';
import { shownStatus } from './shownStatus';
import { useNow } from './time';

/**
 * Across the top of its panel while its level is Full, in the board's amber: a caution, not
 * "needs you". The panel's rim turns amber with it.
 */
function FullStrip() {
  return (
    <div
      className="assistant-full-strip"
      title="Full: the Assistant acts as you, without asking. Turn it off in Settings, Assistant."
    >
      Full · acts as you
    </div>
  );
}

function PopOutIcon() {
  return (
    <svg viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden="true">
      <path
        d="M5 2.5H2.5v7h7V7"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M7 2h3v3M10 2 6 6"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
      <rect x="2.5" y="2.5" width="7" height="7" rx="1.2" fill="currentColor" />
    </svg>
  );
}

/**
 * The Assistant's panel, pinned above the flight list (docs/SPEC.md, Assistant): a raised piece
 * of the app's frame, not a flight's row. While it runs, it shows its tile on a click, and while
 * it works it offers Stop, which ends only that work (#694); once it has exited, or before it has
 * started, it offers Start Assistant; and when it has not started because Claude Code is signed
 * out, the sign-in. Its own permission cards sit under it, unless the list view shows them.
 * Nothing while the Assistant is off.
 */
export function AssistantRow({
  state,
  flight,
  cards,
  asks,
  onAnswerAsk,
  full,
  shown,
  hotkey,
  onShow,
  onStart,
  onStop,
  onPopOut,
  onSignIn,
  onAnswer,
  cardsInList = false,
}: {
  state: AssistantRowState;
  flight: FlightInfo | null;
  /** The permission cards its own flight waits on. */
  cards: readonly PermissionCard[];
  /** What it is asking the user to allow; while any waits, it shows as needing you. */
  asks: readonly AssistantAsk[];
  onAnswerAsk: (askId: string, allow: boolean) => Promise<void>;
  /** Its level is Full: it acts as the user, and its row always says so. */
  full: boolean;
  /** Its tile is the one in front. */
  shown: boolean;
  /** The key that goes to it, for the tooltip. */
  hotkey: string;
  onShow: () => void;
  onStart: () => void;
  onStop: () => void;
  /** Open its tile in its own window; absent when it is in one already. */
  onPopOut?: (() => void) | undefined;
  onSignIn: () => void;
  /** The list view is open and its Assistant panel shows the asks and cards, so this row does not. */
  cardsInList?: boolean;
  onAnswer: (cardId: string, answer: PermissionAnswer) => Promise<void>;
}) {
  // To the second while it works, so slow and stuck can be told apart (#693).
  const now = useNow(flight?.status === 'working' ? 1000 : 30_000);
  if (state === 'off') return null;
  const running = state === 'running' && flight !== null;
  const detail = running ? rowDetail(flight) : null;
  const step = running && asks.length === 0 ? workStep(flight, now) : null;
  return (
    <section
      className="assistant-row"
      aria-label={ASSISTANT_NAME}
      data-level={full ? 'full' : 'limited'}
      data-shown={running && shown ? '' : undefined}
      data-assistant-protected
    >
      {full && <FullStrip />}
      <div className="assistant-line">
        {running ? (
          <button
            type="button"
            className={`assistant-open${shown ? ' shown' : ''}`}
            title={`Show the Assistant's tile and talk to it (${hotkey})`}
            aria-current={shown ? 'true' : undefined}
            onClick={onShow}
          >
            <span className="row-top">
              <AssistantMark title={ASSISTANT_TITLE} />
              <span className="name">{ASSISTANT_NAME}</span>
              <RemoteMark flight={flight} />
            </span>
            {/* Under its name, with its dot: the top line is the name's and the buttons'. */}
            <span className="detail" title={step?.doing ?? detail ?? undefined}>
              <StatusDot status={asks.length > 0 ? 'needs-you' : shownStatus(flight)} />
              <span className="detail-text">
                <span className="status-text">
                  {asks.length > 0 ? 'asks you' : (step?.doing ?? rowStatus(flight, now))}
                </span>
                {detail && ` · ${detail}`}
              </span>
              {/* On its own, so a long step is cut and its time never is. */}
              {step?.time && <span className="step-time">{step.time}</span>}
            </span>
          </button>
        ) : (
          <span className="assistant-idle">
            <span className="row-top">
              <AssistantMark title={ASSISTANT_TITLE} />
              <span className="name">{ASSISTANT_NAME}</span>
            </span>
            {/* Under its name: the panel is too narrow for both beside the button. */}
            <span className="detail">
              <span className="detail-text">
                {state === 'signedOut'
                  ? 'Sign in to Claude Code to start it'
                  : state === 'stopped'
                    ? 'Stopped'
                    : 'Not started'}
              </span>
            </span>
          </span>
        )}
        {running ? (
          inTurn(flight) && (
            <button
              type="button"
              className="assistant-action icon"
              title={STOP_TITLE}
              onClick={onStop}
            >
              <StopIcon />
              <span className="sr-only">Stop</span>
            </button>
          )
        ) : state === 'signedOut' ? (
          <button
            type="button"
            className="assistant-action"
            title="Sign in to Claude Code in a tile running its own sign-in (claude auth login)"
            onClick={onSignIn}
          >
            Sign in
          </button>
        ) : (
          <button
            type="button"
            className="assistant-action"
            title="Start the Assistant again, with its last conversation when it has one"
            onClick={onStart}
          >
            Start Assistant
          </button>
        )}
        {/* Last, so it stays in place as Stop comes and goes: a click meant for one never lands on
            the other. */}
        {running && onPopOut && (
          <button
            type="button"
            className="assistant-action icon"
            aria-label="Pop out the Assistant"
            title="Open the Assistant in its own window"
            onClick={onPopOut}
          >
            <PopOutIcon />
            <span className="sr-only">Pop out</span>
          </button>
        )}
      </div>
      <RepeatLine />
      {!cardsInList && (
        <>
          <AssistantAsks asks={asks} onAnswer={onAnswerAsk} />
          <PermissionCards
            name={ASSISTANT_NAME}
            cards={cards}
            onAnswer={onAnswer}
            onShow={onShow}
          />
        </>
      )}
    </section>
  );
}
