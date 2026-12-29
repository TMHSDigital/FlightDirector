import {
  type BashSignal,
  errorText,
  type PermissionAnswer,
  type PermissionCard,
  type PermissionChange,
} from '@fd/shared';
import { type KeyboardEvent, type ReactNode, useRef, useState } from 'react';
import { PROTECTED_MARK, useHandsOff } from './handsOff';
import { onPhone } from './phone';
import { shortcutKey } from './terminalKeys';
import { stepTime, useNow } from './time';

/**
 * Marks a card the keyboard can reach (#527): permission cards and question cards (#651). "The
 * Assistant asks" cards look alike but are not.
 */
export const CARD_KEYS = 'data-card-keys';

/** Every card the keyboard can answer, in the order they show. */
const keyCards = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(`[${CARD_KEYS}]`)];

/**
 * Move focus to the first card waiting on the user, a question's or a permission's (#527, #651,
 * its hotkey). False when none shows.
 */
export function focusFirstCard(): boolean {
  const first = keyCards()[0];
  first?.focus();
  return first !== undefined;
}

/** The card `by` places after (or before) this one, across every list of cards. */
export function neighbour(card: HTMLElement, by: 1 | -1): HTMLElement | undefined {
  const all = keyCards();
  return all[all.indexOf(card) + by];
}

/**
 * The permissions flights are waiting on, one card each: who, what, and Allow, Allow like this
 * (for the rest of the mission, or for a flight in none until it ends, #609), or Deny with an
 * optional reason. A
 * mission's cards are under the mission (docs/SPEC.md, Flight Director, step 4), `name` being the
 * mission's; those of flights in no mission are together at the top of the flight list (Hook
 * wiring), where `onShow` goes to the flight that asks. The flight's own tile asks too; whichever
 * is answered first wins.
 */
/**
 * A command split into words for a card (#670): each word is a block of its own, so a line breaks
 * only at a space (never after a flag's hyphen), and a word wider than the card still breaks
 * inside. The text, and what is copied, is the command as it is.
 */
export function commandWords(text: string): ReactNode[] {
  return text.split(/(\s+)/).map((part, i) =>
    i % 2 === 1 || part === '' ? (
      part
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: the words of one fixed text, in order
      <span key={i} className="word">
        {part}
      </span>
    ),
  );
}

/** One of a flight's agents, by its kind when Claude Code gave one (#681). */
export const agentText = (agent: string): string =>
  agent ? `its ${agent} agent` : 'one of its agents';

export function PermissionCards({
  name,
  cards,
  mission = false,
  onAnswer,
  onShow,
}: {
  /** Whose cards these are, for the list's label: a mission's name, or "Flights". */
  name: string;
  cards: readonly PermissionCard[];
  /** They are a mission's: Allow like this holds for the mission. */
  mission?: boolean;
  onAnswer: (cardId: string, answer: PermissionAnswer) => Promise<void>;
  onShow?: (flightId: string) => void;
}) {
  if (cards.length === 0) return null;
  return (
    <ul className="permission-cards" aria-label={`${name}: permissions waiting on you`}>
      {cards.map((card) => (
        <PermissionItem
          key={card.id}
          card={card}
          mission={mission}
          onAnswer={(a) => onAnswer(card.id, a)}
          onShow={onShow}
        />
      ))}
    </ul>
  );
}

/** How long a call that is blocked without an answer still waits (#705, #718). */
function WaitsUntil({ at }: { at: number }) {
  const left = at - useNow(1000);
  const time = new Date(at).toLocaleTimeString([], { timeStyle: 'short' });
  return (
    <p className="permission-why" title={`At ${time}`}>
      Blocked {left > 0 ? `in ${stepTime(left)}` : 'now'} without an answer. An arrow key in its
      tile keeps it waiting.
    </p>
  );
}

/** What a permission card says: who asked, what it may do, and the whole call. */
export function PermissionBody({
  card,
  full = false,
}: {
  card: PermissionCard;
  /** There is room for all of it: a change starts open, however long. */
  full?: boolean;
}) {
  return (
    <>
      {card.rule !== undefined && <p className="permission-agent">{card.rule}</p>}
      {card.agent !== undefined && (
        <p className="permission-agent">
          Asked by {agentText(card.agent)}, which waits in the tile until you answer.
        </p>
      )}
      {/* Before the command: the buttons are always in sight, so what it warns of has to be too. */}
      {card.signals && <CardSignals signals={card.signals} />}
      {card.summary && (
        <code className="permission-what" title={card.summary}>
          {commandWords(card.summary)}
        </code>
      )}
      {card.change && <CardChange change={card.change} open={full} />}
      {card.description && <p className="permission-why">{card.description}</p>}
      {card.waitsUntil !== undefined && <WaitsUntil at={card.waitsUntil} />}
    </>
  );
}

function PermissionItem({
  card,
  mission,
  onAnswer,
  onShow,
}: {
  card: PermissionCard;
  mission: boolean;
  onAnswer: (answer: PermissionAnswer) => Promise<void>;
  onShow: ((flightId: string) => void) | undefined;
}) {
  // A hands-off flight's card is the user's alone (#538): window control refuses it, as
  // answer_card does.
  const handsOff = useHandsOff(card.flightId);
  // What Allow like this would cover. For a flight in no mission it is for the PC only (#609).
  const like = mission || !onPhone ? card.like : undefined;
  const [denying, setDenying] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const self = useRef<HTMLLIElement>(null);
  /** Whether the answer was taken. */
  const send = async (answer: PermissionAnswer): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await onAnswer(answer);
      return true;
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
      return false;
    }
  };
  // Keys on the card itself, never from a button or field in it (#527): A allows, D opens Deny,
  // Up and Down move between cards. An answered card goes, so focus moves on to the next.
  const onKey = (e: KeyboardEvent<HTMLLIElement>) => {
    if (e.target !== e.currentTarget || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    const card = e.currentTarget;
    const key = shortcutKey(e);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      neighbour(card, e.key === 'ArrowDown' ? 1 : -1)?.focus();
    } else if (key === 'a' && !busy) {
      e.preventDefault();
      const next = neighbour(card, 1) ?? neighbour(card, -1);
      void send({ decision: 'allow' }).then((ok) => ok && next?.focus());
    } else if (key === 'd' && !busy) {
      e.preventDefault();
      setDenying(true);
    }
  };
  return (
    <li
      ref={self}
      // So is one the user's own rule sent to them (#519).
      {...(handsOff || card.rule !== undefined ? PROTECTED_MARK : {})}
      className="permission-card"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the card takes keys of its own (#527)
      tabIndex={0}
      {...{ [CARD_KEYS]: '' }}
      aria-keyshortcuts="A D"
      aria-label={`${card.member} wants to use ${card.tool}${card.agent !== undefined ? `, for ${agentText(card.agent)}` : ''}. A to allow, D to deny.`}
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
        wants to use {card.tool}
      </div>
      <div className="card-body">
        <PermissionBody card={card} />
        {denying ? (
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              void send({ decision: 'deny', ...(reason.trim() ? { reason: reason.trim() } : {}) });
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
                setDenying(false);
                self.current?.focus();
              }}
            />
            <button type="submit" disabled={busy} title="Refuse this call">
              Deny
            </button>
            <button
              type="button"
              onClick={() => {
                setDenying(false);
                self.current?.focus();
              }}
            >
              Cancel
            </button>
          </form>
        ) : (
          <div className="row">
            <button
              type="button"
              className="primary"
              disabled={busy}
              title="Let it make this one call (A, with the card focused)"
              onClick={() => void send({ decision: 'allow' })}
            >
              Allow
            </button>
            {like && mission && (
              <button
                type="button"
                disabled={busy}
                title={`Allow this, and ${like} from this mission's flights, until the mission ends. Never saved to your Claude settings.`}
                onClick={() => void send({ decision: 'allow-mission' })}
              >
                Allow like this
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              title="Refuse it; you can say why (D, with the card focused)"
              onClick={() => setDenying(true)}
            >
              Deny...
            </button>
            {like && !mission && (
              <button
                type="button"
                className="permission-remember"
                disabled={busy}
                // Only the user has an answer remembered for a flight, never window control (#609).
                {...PROTECTED_MARK}
                title={`Allow this, and without asking ${like}, for this flight only, until it ends. Take it back from the flight's row. Never saved to your Claude settings.`}
                onClick={() => void send({ decision: 'allow-flight' })}
              >
                Allow like this
                {/* On the button itself, so it is read before the choice, however small the window. */}
                <span>{like.replace(/ \(.*$/, '')}</span>
              </button>
            )}
          </div>
        )}
        {like && !denying && (
          <p className="permission-like">
            Allow like this covers {like}
            {mission ? '.' : '. It lasts until this flight ends.'}
          </p>
        )}
        {error && <p className="error">{error}</p>}
      </div>
    </li>
  );
}

/** What each tag says, and its tooltip (#505). */
const SIGNAL_TEXT: Record<BashSignal, [string, string]> = {
  deletes: ['deletes or overwrites', 'It removes, empties, or overwrites something.'],
  publishes: [
    'publishes',
    'It sends something to others: a push, a package, a release, a comment.',
  ],
  outside: ['outside its folder', "It names a path outside this flight's own folder or worktree."],
  unclear: [
    'cannot be checked',
    'Part of it is code for another program, or something only the shell knows, so these tags may miss something.',
  ],
  'git-writes': ['git writes', 'It changes git history, branches, or the working tree.'],
  network: ['network', 'It reaches the network.'],
};

/**
 * What a call may do beyond reading in its own folder (#505, #712), as tags read from its text:
 * a hint for a quick look, not a check. A command with none can still do any of these.
 */
export function CardSignals({ signals }: { signals: readonly BashSignal[] }) {
  return (
    <ul className="permission-signals" aria-label="What this may do">
      {signals.map((s) => (
        <li key={s} title={SIGNAL_TEXT[s][1]}>
          {SIGNAL_TEXT[s][0]}
        </li>
      ))}
    </ul>
  );
}

/** Lines open at once; a longer change starts folded, its size in the line that opens it. */
const OPEN_LINES = 12;

/**
 * What an edit would change (#439), as a small diff: the text it replaces with a - before each
 * line, then the text it writes with a +. A new file's content has only + lines.
 */
export function CardChange({
  change,
  open = false,
}: {
  change: PermissionChange;
  /** Open at once, however long. */
  open?: boolean;
}) {
  const out = change.before ? change.before.split('\n') : [];
  const into = change.after.split('\n');
  const lines = [...out.map((l) => `- ${l}`), ...into.map((l) => `+ ${l}`)];
  const size = out.length
    ? `${out.length} line${out.length === 1 ? '' : 's'} out, ${into.length} in`
    : `${into.length} line${into.length === 1 ? '' : 's'}`;
  return (
    <details className="permission-change" open={open || lines.length <= OPEN_LINES}>
      <summary>The change: {size}</summary>
      <pre>{lines.join('\n')}</pre>
      {change.cut && (
        <p className="permission-like">Cut short here; the flight's tile shows all of it.</p>
      )}
    </details>
  );
}
