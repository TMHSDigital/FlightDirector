// The Waiting on you view (docs/SPEC.md, Waiting on you; #770): one thing at a time in the middle
// of the board, with the queue beside it. Its buttons stay in one place, so going through them is
// A or D and the next. Only the user opens it, and only the user answers, as on every other card.
import { errorText, type FlightDid, type PermissionAnswer, type QuestionAnswer } from '@fd/shared';
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AskBody } from './AssistantAsks';
import { focusDialog } from './dialogFocus';
import { PROTECTED_MARK } from './handsOff';
import { PermissionBody } from './PermissionCards';
import { QuestionFields, useQuestionPicks } from './QuestionCards';
import { useBoard } from './store';
import { shortcutKey } from './terminalKeys';
import { shortElapsed, useNow } from './time';
import { useUsersAlone } from './usersAlone';
import { ChangeGuard, followQueue, type QueueItem, type QueueState } from './waitingQueue';

export interface WaitingAnswers {
  /** `missionId` is null for a flight in no mission. */
  permission: (missionId: string | null, cardId: string, answer: PermissionAnswer) => Promise<void>;
  question: (cardId: string, answer: QuestionAnswer) => Promise<void>;
  ask: (askId: string, allow: boolean) => Promise<void>;
}

export function WaitingView({
  items,
  start,
  back,
  hotkey,
  answers,
  readDid,
  onShow,
  onClose,
}: {
  items: readonly QueueItem[];
  /** The one to show first, by its key; null for the oldest. */
  start: string | null;
  /** What the board goes back to: "the tiles", or "the list". */
  back: string;
  hotkey: string;
  answers: WaitingAnswers;
  /** What a flight did last, from its activity record. */
  readDid: (flightId: string) => Promise<FlightDid>;
  onShow: (flightId: string) => void;
  onClose: () => void;
}) {
  const [queue, setQueue] = useState<QueueState>(() => {
    const all = followQueue({ order: [], current: null }, items);
    return start !== null && all.order.includes(start) ? { ...all, current: start } : all;
  });
  const next = followQueue(queue, items);
  if (next !== queue) setQueue(next);
  const { order, current } = next;
  const byKey = new Map(items.map((i) => [i.key, i]));
  const item = current === null ? undefined : byKey.get(current);
  const at = current === null ? -1 : order.indexOf(current);
  const now = useNow(10_000);
  const alone = useUsersAlone();
  const flights = useBoard((s) => s.flights);
  const working = flights.filter((f) => !f.exit && f.status === 'working').length;
  const [said, setSaid] = useState('');

  const view = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const guard = useRef(new ChangeGuard());
  // The one the user is answering now, and the last one shown, to tell an answer of theirs from a
  // card that went by itself.
  const answering = useRef<string | null>(null);
  const shown = useRef<{ key: string | null; name: string } | null>(null);
  const picked = useRef(false);

  // Focus comes to the card on open, and goes back to what had it on close, unless the user has
  // gone somewhere else meanwhile. The tile in front takes it by itself once it shows again.
  useEffect(() => {
    const restore = focusDialog(
      card.current ?? view.current,
      document.activeElement instanceof HTMLElement ? document.activeElement : null,
    );
    return () => {
      const active = document.activeElement;
      if (active === null || active === document.body) restore();
    };
  }, []);
  const name = item?.name ?? '';
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once for each card that comes up
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = { key: current, name };
    if (picked.current) {
      picked.current = false;
    } else {
      const mine = before === null || (before.key !== null && before.key === answering.current);
      guard.current.changed(mine, performance.now());
      if (!mine && before.key !== null) setSaid(`${before.name} no longer waits on you.`);
    }
    answering.current = null;
    // Not taken from somewhere else on the board the user has gone to since.
    const active = document.activeElement;
    if (before && (active === null || active === document.body || view.current?.contains(active))) {
      (card.current ?? view.current)?.focus({ preventScroll: true });
    }
  }, [current]);

  const go = (key: string | undefined) => {
    if (key === undefined || key === current) return;
    picked.current = true;
    setQueue({ order, current: key });
  };
  /** Sends an answer; what it did is said once the daemon has taken it. */
  const send = async (what: string, call: () => Promise<void>) => {
    answering.current = current;
    try {
      await call();
      setSaid(what);
    } catch (err) {
      answering.current = null;
      throw err;
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc leaves from anywhere in it; the button at its top does the same
    <div
      ref={view}
      className="waiting-view"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => {
        // A click on nothing leaves the keys with the card.
        if (!(e.target as Element).closest('button, input, label, summary, a, .waiting-card')) {
          e.preventDefault();
        }
      }}
    >
      <header className="waiting-view-head">
        <h2>Waiting on you</h2>
        <span className="waiting-said" role="status">
          {said}
        </span>
        <button
          type="button"
          title={`Back to ${back} as they were (Esc or ${hotkey})`}
          onClick={onClose}
        >
          Back to {back} <kbd>Esc</kbd>
        </button>
      </header>
      {item ? (
        <div className="waiting-split">
          <ul className="waiting-queue" aria-label="What waits on you">
            {order.flatMap((key) => {
              const i = byKey.get(key);
              if (!i) return [];
              return (
                <li key={key}>
                  <QueueLine
                    item={i}
                    now={now}
                    current={key === current}
                    alone={alone(i)}
                    onPick={() => go(key)}
                  />
                </li>
              );
            })}
          </ul>
          <WaitingCard
            key={item.key}
            box={card}
            item={item}
            now={now}
            alone={alone(item)}
            guard={guard.current}
            answers={answers}
            send={send}
            readDid={readDid}
            onShow={onShow}
            onStep={(by) => go(order[at + by])}
            steps={
              <span className="waiting-steps">
                <span className="muted">
                  {at + 1} of {order.length}
                </span>
                <button type="button" disabled={at <= 0} onClick={() => go(order[at - 1])}>
                  Previous
                </button>
                <button
                  type="button"
                  disabled={at >= order.length - 1}
                  onClick={() => go(order[at + 1])}
                >
                  Next
                </button>
              </span>
            }
          />
        </div>
      ) : (
        <div className="waiting-none">
          <h3>Nothing is waiting on you</h3>
          <p className="muted">
            {working === 0
              ? 'No flight is working.'
              : working === 1
                ? '1 flight is working.'
                : `${working} flights are working.`}
          </p>
          <button type="button" className="primary" onClick={onClose}>
            Back to {back}
          </button>
        </div>
      )}
    </div>
  );
}

function QueueLine({
  item,
  now,
  current,
  alone,
  onPick,
}: {
  item: QueueItem;
  now: number;
  current: boolean;
  alone: boolean;
  onPick: () => void;
}) {
  const self = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (current) self.current?.scrollIntoView?.({ block: 'nearest' });
  }, [current]);
  return (
    <button
      ref={self}
      type="button"
      className="waiting-queue-line"
      aria-current={current ? 'true' : undefined}
      {...(alone ? PROTECTED_MARK : {})}
      onClick={onPick}
    >
      <span className="waiting-queue-top">
        <strong>{item.name}</strong>
        <span>{shortElapsed(now - item.askedAt)}</span>
      </span>
      <span className="waiting-queue-about">
        {item.kind === 'permission' ? `${item.what}: ` : ''}
        {item.line}
      </span>
    </button>
  );
}

/** What a kind of card puts in the view: its text, its buttons, and what its keys do. */
interface Parts {
  body: ReactNode;
  buttons: ReactNode;
  /** A key pressed on the card itself; true when it did something. */
  onKey?: (key: string) => boolean;
}

interface CardProps {
  item: QueueItem;
  send: (what: string, call: () => Promise<void>) => Promise<void>;
  answers: WaitingAnswers;
  onShow: (flightId: string) => void;
  frame: (parts: Parts) => ReactNode;
}

function WaitingCard({
  box,
  item,
  now,
  alone,
  guard,
  answers,
  send,
  readDid,
  onShow,
  onStep,
  steps,
}: {
  box: RefObject<HTMLDivElement | null>;
  item: QueueItem;
  now: number;
  alone: boolean;
  guard: ChangeGuard;
  answers: WaitingAnswers;
  send: CardProps['send'];
  readDid: (flightId: string) => Promise<FlightDid>;
  onShow: (flightId: string) => void;
  onStep: (by: 1 | -1) => void;
  steps: ReactNode;
}) {
  const color = useBoard((s) => s.flights.find((f) => f.id === item.flightId)?.color);
  const text = useRef<HTMLDivElement>(null);
  // A press that began while the card takes none is no answer either, however late it lets go.
  const pressHeld = useRef(false);
  const stop = (e: MouseEvent | KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };
  const frame = ({ body, buttons, onKey }: Parts) => (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for a form's controls; this is one card
    <div
      ref={box}
      role="group"
      className="waiting-card"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the card takes keys of its own
      tabIndex={0}
      aria-keyshortcuts={item.kind === 'permission' ? 'A D' : undefined}
      aria-label={`${item.name}: ${item.line}`}
      {...(alone ? PROTECTED_MARK : {})}
      onPointerDownCapture={() => {
        pressHeld.current = guard.holds(performance.now());
      }}
      onClickCapture={(e) => {
        if (guard.holds(performance.now()) || pressHeld.current) stop(e);
        pressHeld.current = false;
      }}
      onKeyDownCapture={(e) => {
        // Esc still leaves. A key held down since the card before is not one for this card.
        if (e.key === 'Escape') return;
        if (guard.holds(performance.now())) stop(e);
      }}
      onKeyDown={(e) => {
        if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
        // Keys are the card's, or a choice's in it: never a button's or a text box's (#527).
        const own = e.target === e.currentTarget;
        const choice = (e.target as Element).matches('input[type="radio"], input[type="checkbox"]');
        if (own && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
          e.preventDefault();
          onStep(e.key === 'ArrowDown' ? 1 : -1);
        } else if (own && (e.key === 'PageDown' || e.key === 'PageUp')) {
          e.preventDefault();
          const page = (text.current?.clientHeight ?? 0) * 0.9;
          text.current?.scrollBy({ top: e.key === 'PageDown' ? page : -page });
        } else if (!e.repeat && (own || (choice && /^\d$/.test(e.key)))) {
          if (onKey?.(e.key === 'Enter' ? 'enter' : (shortcutKey(e) ?? e.key))) e.preventDefault();
        }
      }}
    >
      <div className="waiting-card-text" ref={text}>
        <div className="waiting-who">
          <i style={color ? { background: color } : undefined} />
          <strong>{item.name}</strong>
          <span>{whatItDoes(item)}</span>
          <span className="waiting-ago">waiting {shortElapsed(now - item.askedAt)}</span>
        </div>
        {item.kind === 'permission' && item.mission && (
          <p className="muted">In the mission {item.mission.name}</p>
        )}
        {body}
        {item.flightId !== null && (
          <DidBefore flightId={item.flightId} read={readDid} onShow={onShow} />
        )}
      </div>
      <div className="waiting-bar">
        {buttons}
        {steps}
      </div>
    </div>
  );
  const props = { item, send, answers, onShow, frame };
  if (item.kind === 'permission') return <PermissionPart {...props} item={item} />;
  if (item.kind === 'question') return <QuestionPart {...props} item={item} />;
  if (item.kind === 'ask') return <AskPart {...props} item={item} />;
  return frame({
    body: (
      <p>
        Its card timed out, and{' '}
        {item.tool ? `it still asks to use ${item.tool}` : 'its question is still open'} in its
        tile. Answer there.
      </p>
    ),
    buttons: (
      <button
        type="button"
        className="primary"
        onClick={() => item.flightId !== null && onShow(item.flightId)}
      >
        Go to tile
      </button>
    ),
  });
}

function whatItDoes(item: QueueItem): string {
  if (item.kind === 'permission') return `wants to use ${item.card.tool}`;
  if (item.kind === 'ask') return 'asks for your OK';
  return item.kind === 'question' || item.tool === null ? 'asks you' : `wants to use ${item.tool}`;
}

/** Whether an answer is on its way, and why the last one was not taken. */
function useSending(send: CardProps['send']) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return {
    busy,
    error: error !== null && <p className="error">{error}</p>,
    run: (what: string, call: () => Promise<void>) => {
      setBusy(true);
      setError(null);
      send(what, call).catch((err: unknown) => {
        setError(errorText(err));
        setBusy(false);
      });
    },
  };
}

function PermissionPart({
  item,
  send,
  answers,
  frame,
}: CardProps & { item: Extract<QueueItem, { kind: 'permission' }> }) {
  const { card, mission } = item;
  const { busy, error, run } = useSending(send);
  const [denying, setDenying] = useState(false);
  const [reason, setReason] = useState('');
  const bar = useRef<HTMLFormElement>(null);
  const answer = (what: string, a: PermissionAnswer) =>
    run(`${what} ${item.name}: ${item.line}`, () =>
      answers.permission(mission?.id ?? null, card.id, a),
    );
  const cancel = () => {
    bar.current?.closest<HTMLElement>('.waiting-card')?.focus();
    setDenying(false);
  };
  return frame({
    onKey: (key) => {
      if (busy || denying) return false;
      if (key === 'a') answer('Allowed', { decision: 'allow' });
      else if (key === 'd') setDenying(true);
      else return false;
      return true;
    },
    body: (
      <>
        <PermissionBody card={card} full />
        {card.like && (
          <p className="permission-like">
            Allow like this covers {card.like}
            {mission ? '. It lasts until the mission ends.' : '. It lasts until this flight ends.'}
          </p>
        )}
        {error}
      </>
    ),
    buttons: denying ? (
      <form
        ref={bar}
        className="waiting-deny"
        onSubmit={(e) => {
          e.preventDefault();
          const why = reason.trim();
          answer('Denied', { decision: 'deny', ...(why ? { reason: why } : {}) });
        }}
      >
        <input
          value={reason}
          aria-label="Why not (optional)"
          title="Told to the flight, so it knows what to do instead"
          placeholder="Why not (optional)"
          // biome-ignore lint/a11y/noAutofocus: opened on request, ready to type
          autoFocus
          onChange={(e) => setReason(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            // Back to the card, not out of the view.
            e.preventDefault();
            cancel();
          }}
        />
        <button type="submit" className="primary" disabled={busy} title="Refuse this call">
          Deny
        </button>
        <button type="button" onClick={cancel}>
          Cancel
        </button>
      </form>
    ) : (
      <>
        <button
          type="button"
          className="primary"
          disabled={busy}
          title="Let it make this one call (A)"
          onClick={() => answer('Allowed', { decision: 'allow' })}
        >
          Allow <kbd>A</kbd>
        </button>
        <button
          type="button"
          disabled={busy}
          title="Refuse it; you can say why (D)"
          onClick={() => setDenying(true)}
        >
          Deny... <kbd>D</kbd>
        </button>
        {/* Last, as it is not on every card: Allow and Deny are never moved by it. */}
        {card.like && (
          <button
            type="button"
            disabled={busy}
            // Only the user has an answer remembered for a flight, never window control (#609).
            {...(mission ? {} : PROTECTED_MARK)}
            title={
              mission
                ? `Allow this, and ${card.like} from this mission's flights, until the mission ends. Never saved to your Claude settings.`
                : `Allow this, and without asking ${card.like}, for this flight only, until it ends. Take it back from the flight's row. Never saved to your Claude settings.`
            }
            onClick={() =>
              answer('Allowed, and those like it,', {
                decision: mission ? 'allow-mission' : 'allow-flight',
              })
            }
          >
            Allow like this
          </button>
        )}
      </>
    ),
  });
}

function QuestionPart({
  item,
  send,
  answers,
  frame,
}: CardProps & { item: Extract<QueueItem, { kind: 'question' }> }) {
  const { card } = item;
  const { busy, error, run } = useSending(send);
  const picks = useQuestionPicks(card);
  const form = useId();
  const submit = () => {
    const { answer } = picks;
    if (busy || !answer) return;
    run(`Answered ${item.name}: ${item.line}`, () => answers.question(card.id, answer));
  };
  // 1 to 9 pick a choice, while it is clear which question they are for.
  const only = card.questions.length === 1 ? card.questions[0] : undefined;
  return frame({
    onKey: (key) => {
      if (busy) return false;
      if (key === 'enter') {
        submit();
        return true;
      }
      return only !== undefined && picks.pickNumber(only, Number(key));
    },
    body: (
      <form
        id={form}
        className="question-card"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <QuestionFields card={card} picks={picks} numbered={only !== undefined} />
        {error}
      </form>
    ),
    buttons: (
      <button
        type="submit"
        form={form}
        className="primary"
        disabled={busy || !picks.answer}
        title="Send these answers to the flight (Enter). Its tile's own menu closes."
      >
        Answer <kbd>Enter</kbd>
      </button>
    ),
  });
}

/** What the Assistant asks the user's OK for: with the buttons only, no keys, as elsewhere. */
function AskPart({
  item,
  send,
  answers,
  frame,
}: CardProps & { item: Extract<QueueItem, { kind: 'ask' }> }) {
  const { busy, error, run } = useSending(send);
  const answer = (allow: boolean) =>
    run(`${allow ? 'Allowed' : 'Denied'} the Assistant: ${item.line}`, () =>
      answers.ask(item.ask.id, allow),
    );
  return frame({
    body: (
      <>
        <AskBody ask={item.ask} />
        {error}
      </>
    ),
    buttons: (
      <>
        <button
          type="button"
          className="primary"
          disabled={busy}
          title="Let the Assistant do this one thing"
          onClick={() => answer(true)}
        >
          Allow
        </button>
        <button
          type="button"
          disabled={busy}
          title="Refuse. The Assistant is told you said no."
          onClick={() => answer(false)}
        >
          Deny
        </button>
      </>
    ),
  });
}

/** The last commands and edits of the flight that asks, and the way to its tile. */
function DidBefore({
  flightId,
  read,
  onShow,
}: {
  flightId: string;
  read: (flightId: string) => Promise<FlightDid>;
  onShow: (flightId: string) => void;
}) {
  const [did, setDid] = useState<FlightDid | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once for each card
  useEffect(() => {
    let live = true;
    read(flightId).then(
      (d) => live && setDid(d),
      () => live && setDid({ kept: false, lines: [] }),
    );
    return () => {
      live = false;
    };
  }, [flightId]);
  return (
    <section className="waiting-did">
      <div className="waiting-did-head">
        <h3>What it did before</h3>
        <button type="button" className="quiet small" onClick={() => onShow(flightId)}>
          Show its tile
        </button>
      </div>
      {did?.kept && did.lines.length === 0 && (
        <p className="muted">No command or edit yet. Its tile has the whole conversation.</p>
      )}
      {did && did.lines.length > 0 && (
        <ol>
          {did.lines.map((line) => (
            <li key={`${line.at} ${line.text}`}>
              <strong>{line.tool}</strong> {line.text}
              {line.failed && <span className="waiting-failed"> failed</span>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
