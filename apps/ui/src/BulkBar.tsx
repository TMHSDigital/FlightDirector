import type { FlightInfo, PromptFlightsResponse } from '@fd/shared';
import { useEffect, useRef, useState } from 'react';
import { InlineConfirm } from './InlineConfirm';
import { PromptBox } from './ListView';
import { type BulkId, bulkActions, bulkStopConfirm, clearFinishedConfirm } from './selection';

/**
 * The bar at the foot of the flight list while flights are selected (docs/SPEC.md, Layouts;
 * #206): how many, and what can be done to them together. Each button says how many of the
 * selected flights its action is valid for and reaches only those. Stop asks once, in place
 * (#207), and so does Stop and close (#247); Close offers one Undo. Prompt opens the list view's box for one follow-up prompt.
 * Esc clears the selection.
 */
export function BulkBar({
  selected,
  isPopped,
  onRun,
  onPrompt,
  onClear,
}: {
  /** The selected flights, in the list's order. */
  selected: readonly FlightInfo[];
  isPopped: (flightId: string) => boolean;
  onRun: (id: Exclude<BulkId, 'prompt'>, flights: FlightInfo[]) => void;
  onPrompt: (flightIds: string[], prompt: string, hold?: boolean) => Promise<PromptFlightsResponse>;
  onClear: () => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  // Stop, and Stop and close, ask once first, in place of the buttons.
  const [asking, setAsking] = useState<'stop' | 'stopClose' | null>(null);
  const [prompting, setPrompting] = useState(false);
  // The prompt box opens ready to type in.
  useEffect(() => {
    if (prompting) bar.current?.querySelector('textarea')?.focus();
  }, [prompting]);
  const n = selected.length;
  const actions = bulkActions(selected, isPopped);
  const asked = asking ? actions.find((a) => a.id === asking) : undefined;
  const prompt = actions.find((a) => a.id === 'prompt');
  return (
    <>
      {/* Always there, so a change in the count is announced. */}
      <div className="sr-only" role="status">
        {n === 0 ? '' : n === 1 ? '1 flight selected' : `${n} flights selected`}
      </div>
      {n > 0 && (
        // biome-ignore lint/a11y/useSemanticElements: a bar of buttons about the selection, not a form's fieldset
        <div
          ref={bar}
          className="bulk-bar"
          role="group"
          aria-label="Selected flights"
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            // In the prompt box Esc closes the box and keeps the selection.
            if (e.target instanceof HTMLTextAreaElement) {
              setPrompting(false);
              bar.current?.querySelector<HTMLElement>('[aria-expanded]')?.focus();
            } else onClear();
          }}
        >
          <div className="bulk-head">
            <span aria-hidden="true">{n} selected</span>
            <button
              type="button"
              className="sidebar-link"
              title="Clear the selection (Esc in the flight list)"
              onClick={onClear}
            >
              Clear
            </button>
          </div>
          <div className="bulk-actions">
            {asking && asked ? (
              <InlineConfirm
                {...(asking === 'stop'
                  ? bulkStopConfirm(asked.flights)
                  : clearFinishedConfirm(asked.flights))}
                onAnswer={(yes) => {
                  setAsking(null);
                  if (yes) onRun(asking, asked.flights);
                }}
                // To Clear, which stays: the Stop button goes once the flights have stopped.
                returnFocus={() =>
                  bar.current?.querySelector<HTMLElement>('.sidebar-link')?.focus()
                }
              />
            ) : (
              actions.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className="row-action"
                  title={a.title}
                  aria-expanded={a.id === 'prompt' ? prompting : undefined}
                  onClick={() => {
                    if (a.id === 'stop' || a.id === 'stopClose') setAsking(a.id);
                    else if (a.id === 'prompt') setPrompting((open) => !open);
                    else onRun(a.id, a.flights);
                  }}
                >
                  {a.label}
                </button>
              ))
            )}
            {/* Once the prompt is sent no flight is idle; the button stays, to close the box. */}
            {prompting && !prompt && !asking && (
              <button
                type="button"
                className="row-action"
                title="Hide the prompt box. None of the selected flights is idle or done now."
                aria-expanded="true"
                onClick={() => setPrompting(false)}
              >
                Prompt 0
              </button>
            )}
          </div>
          {prompting && (
            <PromptBox
              flightIds={(prompt?.flights ?? []).map((f) => f.id)}
              which="selected"
              onPrompt={onPrompt}
              offerHold={false}
            />
          )}
        </div>
      )}
    </>
  );
}
