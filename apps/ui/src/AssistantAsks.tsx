import { type AssistantAsk, errorText } from '@fd/shared';
import { useState } from 'react';

/**
 * "The Assistant asks" cards (docs/SPEC.md, Assistant), under its pinned row: something the
 * Assistant may not do by itself, with what and why. Only the user answers, here.
 */
export function AssistantAsks({
  asks,
  onAnswer,
}: {
  asks: readonly AssistantAsk[];
  onAnswer: (askId: string, allow: boolean) => Promise<void>;
}) {
  if (asks.length === 0) return null;
  return (
    <ul className="permission-cards assistant-asks" aria-label="The Assistant asks">
      {asks.map((ask) => (
        <AskItem key={ask.id} ask={ask} onAnswer={(allow) => onAnswer(ask.id, allow)} />
      ))}
    </ul>
  );
}

/** What the Assistant asks for, the facts of it, and why. */
export function AskBody({ ask }: { ask: AssistantAsk }) {
  return (
    <>
      <p className="assistant-ask-what">{ask.what}</p>
      {/* The facts of the request, written by FlightDirector, before the Assistant's own words. */}
      {ask.details && ask.details.length > 0 && (
        <ul className="assistant-ask-details">
          {ask.details.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      <p className="permission-why">
        <span className="assistant-ask-says">The Assistant says:</span> {ask.why}
      </p>
    </>
  );
}

/** One card of what the Assistant asks, also shown in the ask window. */
export function AskItem({
  ask,
  onAnswer,
  heading = true,
}: {
  ask: AssistantAsk;
  onAnswer: (allow: boolean) => Promise<void>;
  /** False in the ask window, whose own title already says the Assistant asks. */
  heading?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (allow: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await onAnswer(allow);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <li className="permission-card">
      {heading && (
        <div className="permission-who">
          <strong>The Assistant asks</strong>
        </div>
      )}
      <AskBody ask={ask} />
      <div className="row">
        <button
          type="button"
          className="primary"
          disabled={busy}
          title="Let the Assistant do this one thing"
          onClick={() => void send(true)}
        >
          Allow
        </button>
        <button
          type="button"
          disabled={busy}
          title="Refuse. The Assistant is told you said no."
          onClick={() => void send(false)}
        >
          Deny
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </li>
  );
}
