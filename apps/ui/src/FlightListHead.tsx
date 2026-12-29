import { type FlightInfo, FlightSort } from '@fd/shared';
import { useEffect, useRef, useState } from 'react';
import { type FlightBucket, holdBuckets, type ListChoice, statusChips } from './flightList';
import { StatusDot } from './StatusDot';

/**
 * The buckets the list places its flights by (holdBuckets). While `pointerIn`, the list's order
 * follows no change of status, so no row moves from under the pointer mid-click; a change of the
 * sort or a filter (`choiceKey`) is the user's own and shows at once.
 */
export function useHeldBuckets(
  flights: readonly FlightInfo[],
  pointerIn: boolean,
  choiceKey: string,
): ReadonlyMap<string, FlightBucket> {
  const held = useRef<{ key: string; buckets: Map<string, FlightBucket> } | null>(null);
  const prev = held.current;
  held.current = {
    key: choiceKey,
    buckets: holdBuckets(prev?.buckets ?? null, flights, pointerIn && prev?.key === choiceKey),
  };
  return held.current.buckets;
}

/** Whether a key press is being typed somewhere (a terminal, an editor, a field), not at the board. */
function typing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.closest('input, textarea, select') !== null)
  );
}

/**
 * The flight list's heading: its sort, a chip per status that filters the list to it, and a filter
 * box opened with the magnifier or `/` (#203).
 */
export function FlightListHead({
  flights,
  choice,
  onSort,
  onStatus,
  onQuery,
}: {
  flights: readonly FlightInfo[];
  choice: ListChoice;
  onSort: (sort: FlightSort) => void;
  onStatus: (status: FlightBucket | null) => void;
  onQuery: (query: string) => void;
}) {
  const [boxOpen, setBoxOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const chips = statusChips(flights, choice.status);

  const closeBox = () => {
    setBoxOpen(false);
    onQuery('');
    opener.current?.focus();
  };

  // `/` opens the box from anywhere on the board that is not being typed in.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.altKey || e.metaKey || typing(e.target)) return;
      // Not under a dialog, and not while the list is collapsed to its rail.
      if (document.querySelector('[role="dialog"]') || root.current?.closest('[hidden]')) return;
      e.preventDefault();
      setBoxOpen(true);
      input.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (boxOpen) input.current?.focus();
  }, [boxOpen]);

  return (
    <div className="flights-head" ref={root}>
      <div className="section-label">
        <span className="flights-title">Flights</span>
        {flights.length > 0 && (
          <>
            <select
              className="flight-sort"
              aria-label="Sort flights"
              title="The order of the flight list. By status puts flights that need you first, then done, working, and idle."
              value={choice.sort}
              onChange={(e) => onSort(FlightSort.parse(e.target.value))}
            >
              <option value="start">By start</option>
              <option value="status">By status</option>
            </select>
            <button
              ref={opener}
              type="button"
              className="small flight-filter-open"
              aria-label="Filter flights"
              aria-expanded={boxOpen}
              title="Filter flights by name, folder, or branch (/)"
              onClick={() => (boxOpen ? closeBox() : setBoxOpen(true))}
            >
              <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                <circle
                  cx="6.5"
                  cy="6.5"
                  r="4.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                />
                <path
                  d="M10 10l4 4"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </>
        )}
      </div>
      {chips.length > 0 && (
        <fieldset className="status-chips">
          <legend className="sr-only">Filter flights by status</legend>
          {chips.map((c) => {
            const on = c.bucket === choice.status;
            return (
              <button
                key={c.bucket}
                type="button"
                className={`status-chip chip-${c.bucket}${on ? ' on' : ''}`}
                aria-pressed={on}
                aria-label={c.label}
                title={on ? `${c.label}. Show every flight again` : `${c.label}. Show only these`}
                onClick={() => onStatus(on ? null : c.bucket)}
              >
                <StatusDot status={c.bucket === 'ended' ? 'exited' : c.bucket} />
                {c.count}
                <span className="chip-word">{c.label.slice(String(c.count).length)}</span>
              </button>
            );
          })}
        </fieldset>
      )}
      {boxOpen && (
        <div className="flight-filter">
          <input
            ref={input}
            type="text"
            aria-label="Filter flights by name, folder, or branch"
            placeholder="Name, folder, or branch"
            maxLength={200}
            value={choice.query}
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.stopPropagation();
              closeBox();
            }}
          />
        </div>
      )}
    </div>
  );
}
