import { errorText, type FlightInfo, type RememberedAnswer } from '@fd/shared';
import { useState } from 'react';
import { useDialogFocus } from './dialogFocus';
import { flightLabel } from './layout';
import { useBoard } from './store';

export const REMEMBERED_TITLE =
  'Calls this flight makes without asking, from your Allow like this answers. Click to see them and take them back.';

export const rememberedText = (answers: readonly RememberedAnswer[]): string =>
  `${answers.length} remembered`;

/**
 * A flight's "Allow like this" answers (docs/SPEC.md, Hook wiring; #609): what each lets it do
 * without asking, with Remove for one and for all. A removed one asks again from the next call.
 */
export function RememberedDialog({
  flight,
  forget,
  onClose,
}: {
  flight: FlightInfo;
  /** Forget one answer by its id, or with null all of them. */
  forget: (flightId: string, id: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const dialog = useDialogFocus<HTMLDivElement>();
  const answers = useBoard((s) => s.flights.find((f) => f.id === flight.id)?.remembered) ?? [];
  const [error, setError] = useState<string | null>(null);
  const remove = (id: string | null) => {
    setError(null);
    forget(flight.id, id).catch((err: unknown) => setError(errorText(err)));
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the dimmed backdrop closes the dialog; Close does the same
    // biome-ignore lint/a11y/useKeyWithClickEvents: Close is the keyboard path
    <div className="switcher-backdrop" onClick={onClose}>
      <div
        ref={dialog}
        tabIndex={-1}
        className="settings feedback"
        role="dialog"
        aria-modal="true"
        aria-label="Remembered answers"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
      >
        <div className="hotkeys-head">
          <span>What {flightLabel(flight)} may do without asking</span>
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="feedback-form">
          <p className="muted">
            {answers.length > 0
              ? 'From your Allow like this answers. They last until this flight ends and are never saved. A removed one asks again from the next call.'
              : 'Nothing: every call that needs a permission asks you.'}
          </p>
          {answers.length > 0 && (
            <ul className="remembered-list">
              {answers.map((a) => (
                <li key={a.id}>
                  <span>{a.covers.charAt(0).toUpperCase() + a.covers.slice(1)}</span>
                  <button
                    type="button"
                    aria-label={`Remove: ${a.covers}`}
                    title="Ask again from the next call like this"
                    onClick={() => remove(a.id)}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
          {error && <p className="error">{error}</p>}
          {answers.length > 1 && (
            <div className="row">
              <button type="button" onClick={() => remove(null)}>
                Remove all
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
