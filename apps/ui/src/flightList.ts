// The sidebar's flight list (docs/SPEC.md, Layouts): its sort, its filters, and its Ended group,
// kept pure so it can be tested.

import type { FlightInfo, FlightSort } from '@fd/shared';
import { type FlightGroup, groupByConstellation } from './constellation';
import { orderFlights } from './flightOrder';
import { urgency } from './fuzzy';
import { flightLabel } from './layout';
import { shownStatus } from './shownStatus';

/** What the list counts and filters a flight as: its status while it runs, or ended. */
export type FlightBucket =
  | 'needs-you'
  | 'stopped'
  | 'done'
  | 'working'
  | 'background'
  | 'paused'
  | 'idle'
  | 'scheduled'
  | 'starting'
  | 'asleep'
  | 'ended';

/** The buckets in the order their chips show, which is also the order of the status sort. */
export const BUCKETS: readonly FlightBucket[] = [
  'needs-you',
  'stopped',
  'done',
  'working',
  'background',
  'paused',
  'idle',
  'scheduled',
  'starting',
  'asleep',
  'ended',
];

export function flightBucket(f: Pick<FlightInfo, 'status' | 'exit' | 'turnError'>): FlightBucket {
  const status = shownStatus(f);
  if (f.exit || status === 'exited' || status === 'error') return 'ended';
  return status;
}

/** Where a bucket comes in the status sort: the list view's order (fuzzy.ts), with ended last. */
const bucketRank = (b: FlightBucket): number => urgency(b === 'ended' ? 'exited' : b);

export interface StatusChip {
  bucket: FlightBucket;
  count: number;
  /** "2 need you", "3 working". */
  label: string;
}

/**
 * The chips in the list's heading: one per bucket that has flights, and the bucket the list is
 * filtered to even once it has none, so the filter can always be seen and cleared.
 */
export function statusChips(
  flights: readonly FlightInfo[],
  active: FlightBucket | null,
): StatusChip[] {
  const counts = new Map<FlightBucket, number>();
  for (const f of flights) counts.set(flightBucket(f), (counts.get(flightBucket(f)) ?? 0) + 1);
  return BUCKETS.filter((b) => counts.has(b) || b === active).map((bucket) => {
    const count = counts.get(bucket) ?? 0;
    const what = bucket === 'needs-you' ? (count === 1 ? 'needs you' : 'need you') : bucket;
    return { bucket, count, label: `${count} ${what}` };
  });
}

/**
 * Whether a flight matches what is typed in the filter box: every word is somewhere in its name,
 * its folder, or its worktree's branch, ignoring case. An empty filter matches every flight.
 */
export function matchesFilter(flight: FlightInfo, query: string): boolean {
  return matchesWords([flightLabel(flight), flight.cwd, flight.worktree?.branch ?? ''], query);
}

/**
 * Whether every word typed is somewhere in these texts, ignoring case: the flight list's filter,
 * and Mission history's (#444). An empty query matches.
 */
export function matchesWords(texts: readonly string[], query: string): boolean {
  const text = texts.join('\n').toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

/** How the list is shown: its sort and its two filters. */
export interface ListChoice {
  sort: FlightSort;
  /** The filter box's text. */
  query: string;
  /** The bucket a status chip filters to, or null. */
  status: FlightBucket | null;
}

export const isFiltered = (choice: Pick<ListChoice, 'query' | 'status'>): boolean =>
  choice.status !== null || choice.query.trim() !== '';

/** One entry of the list: a flight in no constellation, or a constellation with its members. */
export type ListEntry =
  | { flight: FlightInfo; group?: undefined }
  | {
      /** The whole constellation, for its heading. */
      group: FlightGroup & { constellation: NonNullable<FlightGroup['constellation']> };
      /** Its members that show: those that match the filters, in the list's order. */
      shown: FlightInfo[];
    };

export interface FlightListing {
  entries: ListEntry[];
  /** The Ended group: ended flights that are in no constellation. */
  ended: FlightInfo[];
}

/**
 * The list as it shows. A constellation's members stay together under its heading, ended ones
 * too; the other ended flights gather in the Ended group. Sorted by start, constellations come
 * first as they always have. Sorted by status, a constellation moves as one block, placed by its
 * most urgent member, and its members are sorted the same way; ties keep the start order. A filter
 * keeps the flights that match, and a constellation only while one of its members does.
 *
 * `held` gives the bucket to place a flight by in place of its own (see holdBuckets). `order` is
 * the order the user dragged the flights in no constellation into (flightOrder.ts), used while the
 * list is sorted by start. `waiting` holds the constellations whose mission waits on the user
 * itself (a plan to approve): sorted by status, each ranks as needing you, whatever its flights do.
 */
export function arrangeFlights(
  flights: readonly FlightInfo[],
  choice: ListChoice,
  held?: ReadonlyMap<string, FlightBucket>,
  order?: readonly string[],
  waiting?: ReadonlySet<string>,
): FlightListing {
  const bucketOf = (f: FlightInfo) => held?.get(f.id) ?? flightBucket(f);
  // A crashed one is ended, but in a mission it comes where every list has crashes (#739).
  const rank = (f: FlightInfo) =>
    f.status === 'error' ? urgency('error') : bucketRank(bucketOf(f));
  const byStatus = choice.sort === 'status';
  const matches = (f: FlightInfo) =>
    (choice.status === null || bucketOf(f) === choice.status) && matchesFilter(f, choice.query);

  const placed: { entry: ListEntry; rank: number }[] = [];
  const ended: FlightInfo[] = [];
  for (const group of groupByConstellation(flights)) {
    const shown = group.flights.filter(matches);
    if (group.constellation) {
      if (shown.length === 0) continue;
      if (byStatus) shown.sort((a, b) => rank(a) - rank(b));
      placed.push({
        entry: { group: { ...group, constellation: group.constellation }, shown },
        rank: waiting?.has(group.constellation.id)
          ? bucketRank('needs-you')
          : Math.min(...shown.map(rank)),
      });
      continue;
    }
    for (const flight of byStatus ? shown : orderFlights(shown, order)) {
      if (bucketOf(flight) === 'ended') ended.push(flight);
      else placed.push({ entry: { flight }, rank: rank(flight) });
    }
  }
  if (byStatus) placed.sort((a, b) => a.rank - b.rank);
  return { entries: placed.map((p) => p.entry), ended };
}

/**
 * A row of the list that takes the keyboard (#205): a flight, a mission's heading, or the Ended
 * heading. The arrow keys move between them and only one is a tab stop.
 */
export interface ListRow {
  key: string;
  /** The heading it sits under, when that heading is a row. */
  parent?: string;
  /** For a heading: whether its group is open. */
  open?: boolean;
}

export const flightRowKey = (flightId: string): string => `flight:${flightId}`;
/** The flight whose row this is, or null for a heading. */
export const flightOfRow = (key: string): string | null =>
  key.startsWith('flight:') ? key.slice('flight:'.length) : null;
export const missionRowKey = (missionId: string): string => `mission:${missionId}`;
/** The mission whose heading a row is, or null for any other row. */
export const missionOfRow = (key: string): string | null =>
  key.startsWith('mission:') ? key.slice('mission:'.length) : null;
export const ENDED_ROW = 'ended';

/**
 * The list's rows from top to bottom, as they show. A constellation with no mission has no
 * heading row (its heading does nothing), and neither has the Ended group while a filter holds it
 * open. A collapsed group's flights are not rows.
 */
export function listRows(
  listing: FlightListing,
  at: {
    /** Whether a constellation is a mission, and if so whether its group is open. */
    mission: (constellationId: string) => 'open' | 'collapsed' | null;
    endedOpen: boolean;
    filtered: boolean;
  },
): ListRow[] {
  const rows: ListRow[] = [];
  for (const entry of listing.entries) {
    if (!entry.group) {
      rows.push({ key: flightRowKey(entry.flight.id) });
      continue;
    }
    const state = at.mission(entry.group.constellation.id);
    const parent = state === null ? undefined : missionRowKey(entry.group.constellation.id);
    if (parent) rows.push({ key: parent, open: state === 'open' });
    if (state === 'collapsed') continue;
    for (const f of entry.shown) rows.push({ key: flightRowKey(f.id), parent });
  }
  if (listing.ended.length > 0) {
    const parent = at.filtered ? undefined : ENDED_ROW;
    if (parent) rows.push({ key: parent, open: at.endedOpen });
    if (at.endedOpen || at.filtered) {
      for (const f of listing.ended) rows.push({ key: flightRowKey(f.id), parent });
    }
  }
  return rows;
}

/**
 * What a key does on a row: move focus to another row, or open or close a heading's group. Up and
 * Down move by one and stop at the ends; Home and End go to the ends. Left closes an open group,
 * and on a flight in a group goes to its heading; Right opens a closed group, and on an open one
 * goes to its first flight. Null when the key does nothing there.
 */
export function rowKeyAction(
  rows: readonly ListRow[],
  current: string,
  key: string,
): { focus: string } | { toggle: string } | null {
  const i = rows.findIndex((r) => r.key === current);
  const row = rows[i];
  if (!row) return null;
  const to = (j: number) => {
    const next = rows[Math.max(0, Math.min(rows.length - 1, j))];
    return next && next.key !== current ? { focus: next.key } : null;
  };
  switch (key) {
    case 'ArrowDown':
      return to(i + 1);
    case 'ArrowUp':
      return to(i - 1);
    case 'Home':
      return to(0);
    case 'End':
      return to(rows.length - 1);
    case 'ArrowLeft':
      if (row.open) return { toggle: row.key };
      return row.parent ? { focus: row.parent } : null;
    case 'ArrowRight':
      if (row.open === false) return { toggle: row.key };
      return row.open && rows[i + 1]?.parent === row.key ? to(i + 1) : null;
    default:
      return null;
  }
}

/**
 * The row that takes focus when the focused one leaves the list (its flight was closed): the next
 * one that is still there, else the one before it. Null when no row is left.
 */
export function rowAfter(
  before: readonly string[],
  now: readonly string[],
  gone: string,
): string | null {
  const still = new Set(now);
  const i = before.indexOf(gone);
  if (i < 0) return now[0] ?? null;
  return (
    before.slice(i + 1).find((k) => still.has(k)) ??
    before.slice(0, i).findLast((k) => still.has(k)) ??
    null
  );
}

/**
 * The buckets the list places its flights by. While `hold` (the pointer is over the list), a
 * flight keeps the bucket it had, so a change of status moves no row under the pointer: the row
 * shows its new status where it is, and moves once the pointer has left. New flights get their
 * own bucket, and flights that are gone are dropped.
 */
export function holdBuckets(
  prev: ReadonlyMap<string, FlightBucket> | null,
  flights: readonly FlightInfo[],
  hold: boolean,
): Map<string, FlightBucket> {
  return new Map(
    flights.map((f) => [f.id, (hold ? prev?.get(f.id) : undefined) ?? flightBucket(f)]),
  );
}
