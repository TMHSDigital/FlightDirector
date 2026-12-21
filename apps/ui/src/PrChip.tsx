import type { FlightInfo, FlightPr } from '@fd/shared';

/** "#123 checks failing", "#123 draft, checks pending", "#123 merged". */
export function prText({ number, state, checks }: FlightPr): string {
  const said = [
    ...(state === 'open' && checks ? [] : [state]),
    ...(checks ? [`checks ${checks}`] : []),
  ];
  return `#${number} ${said.join(', ')}`;
}

/** Amber when its checks fail, dimmed once it is merged or closed. */
export const prChipClass = ({ state, checks }: FlightPr): string =>
  `pr-chip${checks === 'failing' ? ' pr-chip-failing' : ''}${state === 'merged' || state === 'closed' ? ' pr-chip-over' : ''}`;

export const PR_CHIP_TITLE =
  "This branch's pull request, from GitHub. Click for its checks in the Git view.";

/** What the list view filters by (#643): each flight's pull request, as the daemon last read it. */
export const PR_FILTERS = {
  failing: {
    label: 'PR checks failing',
    has: (f: FlightInfo) => f.pr?.checks === 'failing',
  },
  none: {
    label: 'No PR yet',
    has: (f: FlightInfo) => f.pr === null,
  },
} as const;
export type PrFilter = keyof typeof PR_FILTERS;

/** The list view's filter chips: only those that would show a flight, and the one that is on. */
export function PrFilterChips({
  flights,
  on,
  onChange,
}: {
  flights: readonly FlightInfo[];
  on: PrFilter | null;
  onChange: (filter: PrFilter | null) => void;
}) {
  const chips = (Object.keys(PR_FILTERS) as PrFilter[])
    .map((id) => ({ id, count: flights.filter(PR_FILTERS[id].has).length }))
    .filter(({ id, count }) => count > 0 || id === on);
  if (chips.length === 0) return null;
  return (
    <fieldset className="status-chips pr-filters">
      <legend className="sr-only">Filter flights by pull request</legend>
      {chips.map(({ id, count }) => (
        <button
          key={id}
          type="button"
          className={`status-chip${id === on ? ' on' : ''}`}
          aria-pressed={id === on}
          title={
            id === on
              ? 'Show every flight again'
              : `Show only these flights: ${PR_FILTERS[id].label}`
          }
          onClick={() => onChange(id === on ? null : id)}
        >
          {PR_FILTERS[id].label} {count}
        </button>
      ))}
    </fieldset>
  );
}
