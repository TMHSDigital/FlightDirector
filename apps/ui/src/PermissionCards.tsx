import {
  errorText,
  type PermissionAnswer,
  type PermissionCard,
  type PermissionChange,
} from '@fd/shared';
import { useState } from 'react';

/**
 * The permissions flights are waiting on, one card each: who, what, and Allow, Allow like this
 * (a mission's flights only, for the rest of the mission), or Deny with an optional reason. A
 * mission's cards are under the mission (docs/SPEC.md, Flight Director, step 4), `name` being the
 * mission's; those of flights in no mission are together at the top of the flight list (Hook
 * wiring), where `onShow` goes to the flight that asks. The flight's own tile asks too; whichever
 * is answered first wins.
 */
export function PermissionCards({
  name,
  cards,
  onAnswer,
  onShow,
}: {
  /** Whose cards these are, for the list's label: a mission's name, or "Flights". */
  name: string;
  cards: readonly PermissionCard[];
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
          onAnswer={(a) => onAnswer(card.id, a)}
          onShow={onShow}
        />
      ))}
    </ul>
  );
}

function PermissionItem({
  card,
  onAnswer,
  onShow,
}: {
  card: PermissionCard;
  onAnswer: (answer: PermissionAnswer) => Promise<void>;
  onShow: ((flightId: string) => void) | undefined;
}) {
  const [denying, setDenying] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (answer: PermissionAnswer) => {
    setBusy(true);
    setError(null);
    try {
      await onAnswer(answer);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <li className="permission-card">
      <div className="permission-who">
        {onShow ? (
          <button
            type="button"
            className="permission-flight"
            title="Show this flight, where Claude Code asks too"
            onClick={() => onShow(card.flightId)}
          >
            {card.member}
          </button>
        ) : (
          <strong>{card.member}</strong>
        )}{' '}
        wants to use {card.tool}
      </div>
      {card.summary && (
        <code className="permission-what" title={card.summary}>
          {card.summary}
        </code>
      )}
      {card.change && <CardChange change={card.change} />}
      {card.description && <p className="permission-why">{card.description}</p>}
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
              if (e.key === 'Escape') setDenying(false);
            }}
          />
          <button type="submit" disabled={busy} title="Refuse this call">
            Deny
          </button>
          <button type="button" onClick={() => setDenying(false)}>
            Cancel
          </button>
        </form>
      ) : (
        <div className="row">
          <button
            type="button"
            className="primary"
            disabled={busy}
            title="Let it make this one call"
            onClick={() => void send({ decision: 'allow' })}
          >
            Allow
          </button>
          {card.like && (
            <button
              type="button"
              disabled={busy}
              title={`Allow this, and ${card.like} from this mission's flights, until the mission ends. Never saved to your Claude settings.`}
              onClick={() => void send({ decision: 'allow-mission' })}
            >
              Allow like this
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            title="Refuse it; you can say why"
            onClick={() => setDenying(true)}
          >
            Deny...
          </button>
        </div>
      )}
      {card.like && !denying && (
        <p className="permission-like">Allow like this covers {card.like}.</p>
      )}
      {error && <p className="error">{error}</p>}
    </li>
  );
}

/** Lines open at once; a longer change starts folded, its size in the line that opens it. */
const OPEN_LINES = 12;

/**
 * What an edit would change (#439), as a small diff: the text it replaces with a - before each
 * line, then the text it writes with a +. A new file's content has only + lines.
 */
export function CardChange({ change }: { change: PermissionChange }) {
  const out = change.before ? change.before.split('\n') : [];
  const into = change.after.split('\n');
  const lines = [...out.map((l) => `- ${l}`), ...into.map((l) => `+ ${l}`)];
  const size = out.length
    ? `${out.length} line${out.length === 1 ? '' : 's'} out, ${into.length} in`
    : `${into.length} line${into.length === 1 ? '' : 's'}`;
  return (
    <details className="permission-change" open={lines.length <= OPEN_LINES}>
      <summary>The change: {size}</summary>
      <pre>{lines.join('\n')}</pre>
      {change.cut && (
        <p className="permission-like">Cut short here; the flight's tile shows all of it.</p>
      )}
    </details>
  );
}
