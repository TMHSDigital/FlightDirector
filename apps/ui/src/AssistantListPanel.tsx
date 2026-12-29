import {
  ASSISTANT_NAME,
  type AssistantAsk,
  errorText,
  type FlightInfo,
  type PermissionAnswer,
  type PermissionCard,
  type QuickAction,
} from '@fd/shared';
import { useEffect, useState } from 'react';
import { AssistantAsks } from './AssistantAsks';
import { ASSISTANT_TITLE, AssistantMark } from './AssistantMark';
import { type AssistantRowState, inTurn, STOP_TITLE } from './assistant';
import { PermissionCards } from './PermissionCards';
import { onPhone } from './phone';
import { QuickActionStrip, RepeatLine } from './QuickActionStrip';
import { workLine } from './rowText';
import { SectionResize, useSectionSize } from './SectionResize';
import { STATUS_LABEL, StatusDot } from './StatusDot';
import { shownStatus } from './shownStatus';
import { relativeTime, useNow } from './time';

/** What the list view needs of the Assistant; the board gives it. */
export interface AssistantInList {
  state: AssistantRowState;
  flight: FlightInfo | null;
  asks: readonly AssistantAsk[];
  /** The permission cards its own flight waits on. */
  cards: readonly PermissionCard[];
  /** Its level is Full. */
  full: boolean;
  /** Show its tile (leaves the list view). */
  onShow: () => void;
  onStart: () => void;
  /** Stop what it is doing now; its session goes on (#694). */
  onStop: () => void;
  /** End its session; Start Assistant brings it back with its conversation. */
  onEnd: () => void;
  /** Open its tile in its own window; absent when it is in one already. */
  onPopOut?: (() => void) | undefined;
  onSignIn: () => void;
  /** Type a prompt to it and send it, also while it works (#694); why not when it was not taken. */
  onAsk: (text: string) => Promise<string | null>;
  /** A quick action's prompt with its placeholders filled, or null when it needs a flight. */
  fill: (action: QuickAction) => { text: string; send: boolean } | null;
  onAnswerAsk: (askId: string, allow: boolean) => Promise<void>;
  onAnswerCard: (cardId: string, answer: PermissionAnswer) => Promise<void>;
}

/** The shortest its block is dragged to: its heading, a line of its reply, the box, and the actions. */
const ASSISTANT_LIST_MIN = 190;
/** How long End session waits once it shows. */
const END_AFTER_MS = 1500;

/**
 * Shows where Stop was as the work ends, so it waits a moment: a click on its way to Stop must not
 * end the session (#694).
 */
function EndSession({ onEnd }: { onEnd: () => void }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), END_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <button
      type="button"
      title="End the Assistant's session. Start Assistant brings it back with its conversation."
      disabled={!ready}
      onClick={onEnd}
    >
      End session
    </button>
  );
}

/**
 * The Assistant at the top of the list view (docs/SPEC.md, Assistant): what it is doing, the
 * start of its last reply, a box to ask it something without leaving the list, its quick actions,
 * and what it asks of the user. It is above the table, not a row of it: the table's ticks and
 * prompt are for the user's flights. All of it is the user's alone (window control refuses it),
 * since typing here is talking to the Assistant.
 */
export function AssistantListPanel({ assistant }: { assistant: AssistantInList }) {
  const { state, flight, asks, cards } = assistant;
  const now = useNow(flight?.status === 'working' ? 1000 : 30_000);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** A message was sent into the turn that runs: said until it ends. */
  const [joined, setJoined] = useState(false);
  // While it runs the block is half the window tall, or as tall as the user dragged it.
  const block = useSectionSize<HTMLElement>('listAssistant');
  if (state === 'off') return null;
  const running = state === 'running' && flight !== null;
  const asking = asks.length > 0;
  const works = running && inTurn(flight);
  if (joined && !works) setJoined(false);

  const ask = async (prompt: string) => {
    const wanted = prompt.trim();
    if (!wanted || busy) return;
    setBusy(true);
    setError(null);
    try {
      const midTurn = works;
      const why = await assistant.onAsk(wanted);
      if (why) setError(why);
      else {
        setText('');
        setJoined(midTurn);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const quick = (action: QuickAction) => {
    const filled = assistant.fill(action);
    if (!filled) {
      setError(`"${action.name}" works from a flight: open one of your flights first.`);
      return;
    }
    setError(null);
    // One that ends with "..." is yours to finish here; the others are asked at once.
    if (filled.send) void ask(filled.text);
    else setText(filled.text);
  };

  return (
    <>
      <section
        className="assistant-list"
        aria-label={ASSISTANT_NAME}
        data-level={assistant.full ? 'full' : 'limited'}
        data-running={running ? '' : undefined}
        data-sized={running && block.size !== null ? '' : undefined}
        data-assistant-protected
        ref={block.target}
        style={running && block.size !== null ? { height: block.size } : undefined}
      >
        <div className="assistant-list-head">
          {running ? (
            <button
              type="button"
              className="list-name"
              title="Show the Assistant's tile, with its whole conversation"
              onClick={assistant.onShow}
            >
              <StatusDot status={asking ? 'needs-you' : shownStatus(flight)} />
              <AssistantMark title={ASSISTANT_TITLE} />
              {ASSISTANT_NAME}
            </button>
          ) : (
            <span className="list-name">
              <AssistantMark title={ASSISTANT_TITLE} />
              {ASSISTANT_NAME}
            </span>
          )}
          {assistant.full && (
            <span
              className="assistant-full-mark"
              title="Full: the Assistant acts as you, without asking. Turn it off in Settings, Assistant."
            >
              Full
            </span>
          )}
          <span className="assistant-list-status">
            {running
              ? `${asking ? 'asks you' : STATUS_LABEL[shownStatus(flight)]}, ${relativeTime(flight.statusSince, now)}`
              : state === 'signedOut'
                ? 'Sign in to Claude Code to start it'
                : state === 'stopped'
                  ? 'Stopped'
                  : 'Not started'}
          </span>
          <span className="assistant-list-actions">
            {running ? (
              <>
                {/* First, so Open and Pop out stay in place as one becomes the other. */}
                {works && (
                  <button type="button" title={STOP_TITLE} onClick={assistant.onStop}>
                    Stop
                  </button>
                )}
                {!works && <EndSession onEnd={assistant.onEnd} />}
                <button
                  type="button"
                  title="Show its tile, with its whole conversation"
                  onClick={assistant.onShow}
                >
                  Open
                </button>
                {assistant.onPopOut && (
                  <button
                    type="button"
                    title="Open the Assistant in its own window"
                    onClick={assistant.onPopOut}
                  >
                    Pop out
                  </button>
                )}
              </>
            ) : state === 'signedOut' ? (
              <button
                type="button"
                title="Sign in to Claude Code in a tile running its own sign-in (claude auth login)"
                onClick={assistant.onSignIn}
              >
                Sign in
              </button>
            ) : (
              <button
                type="button"
                className="primary"
                title="Start the Assistant again, with its last conversation when it has one"
                onClick={assistant.onStart}
              >
                Start Assistant
              </button>
            )}
          </span>
        </div>
        {running && flight.status === 'needs-you' && flight.notice && (
          <p className="notice">{flight.notice}</p>
        )}
        {running &&
          (flight.status === 'done' ||
            flight.status === 'idle' ||
            flight.status === 'background' ||
            flight.status === 'scheduled' ||
            flight.status === 'paused') && (
            <>
              {/* Why its last turn ended early (#693). */}
              {!flight.turnError && flight.work?.note && (
                <p className="assistant-note">{flight.work.note}</p>
              )}
              {/* Its whole reply, as it wrote it: the answer is read here, without its tile. */}
              {(flight.turnError || flight.reply || !flight.work?.note) && (
                <p className={`assistant-reply${flight.turnError ? ' turn-error' : ''}`}>
                  {flight.turnError ??
                    flight.reply ??
                    flight.summary ??
                    'Ask it what needs you, or what your flights did.'}
                </p>
              )}
            </>
          )}
        {running && flight.status === 'working' && (
          <p className="assistant-reply working">{workLine(flight, now) ?? 'Working on it...'}</p>
        )}
        {running && (
          <>
            <form
              className="assistant-ask"
              onSubmit={(e) => {
                e.preventDefault();
                void ask(text);
              }}
            >
              <input
                value={text}
                maxLength={20_000}
                aria-label="Ask the Assistant"
                placeholder={
                  works
                    ? 'Add something or correct it: it reads this as it works'
                    : 'Ask the Assistant: what needs me? start a flight on issue 12 in...'
                }
                onChange={(e) => setText(e.target.value)}
              />
              <button
                type="submit"
                className="primary"
                disabled={busy || text.trim() === ''}
                title={
                  works
                    ? 'Send this into what it is doing now'
                    : 'Type this to the Assistant. Its answer starts here; Open shows all of it.'
                }
              >
                {works ? 'Send' : 'Ask'}
              </button>
            </form>
            {flight.voice && !onPhone && (
              <p className="muted assistant-talk">To talk to it, press Open and tap Space there.</p>
            )}
            <QuickActionStrip onRun={quick} disabled={busy} />
          </>
        )}
        {joined && (
          <p className="assistant-note" role="status">
            Sent. It reads this after the step it is on.
          </p>
        )}
        <RepeatLine />
        {error && <p className="error">{error}</p>}
        <AssistantAsks asks={asks} onAnswer={assistant.onAnswerAsk} />
        <PermissionCards
          name={ASSISTANT_NAME}
          cards={cards}
          onAnswer={assistant.onAnswerCard}
          onShow={assistant.onShow}
        />
      </section>
      {running && (
        <SectionResize
          label="Height of the Assistant"
          min={ASSISTANT_LIST_MIN}
          {...block.divider}
        />
      )}
    </>
  );
}
