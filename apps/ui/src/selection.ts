// Selecting several flights in the flight list and acting on them together (docs/SPEC.md,
// Layouts; #206), kept pure so it can be tested. The selection is the UI's own: the daemon never
// hears of it. It only ever holds rows that show, so nothing hidden is acted on.
import { type FlightInfo, promptable } from '@fd/shared';
import { flightOfRow, type ListRow } from './flightList';
import { flightLabel } from './layout';
import { canSleep, finished, flightActionGroups } from './rowActions';

/** The flights of the list's rows, top to bottom as they show. */
export function rowFlights(rows: readonly ListRow[]): string[] {
  return rows.flatMap((r) => flightOfRow(r.key) ?? []);
}

/** Ctrl+click or Space: the flight joins the selection, or leaves it. */
export function toggleSelected(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (!next.delete(id)) next.add(id);
  return next;
}

/**
 * Shift+click: the flights from the anchor (the row clicked or toggled last) to this one, in the
 * order the rows show, both included. With no anchor in the list, only this one.
 */
export function selectRange(order: readonly string[], anchor: string | null, to: string): string[] {
  const a = anchor === null ? -1 : order.indexOf(anchor);
  const b = order.indexOf(to);
  if (b < 0) return [];
  if (a < 0) return [to];
  return order.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/**
 * The selection without the flights whose rows no longer show: closed, filtered out, or in a
 * group that was collapsed. They are deselected, not kept out of sight, so a bulk action never
 * reaches a flight the list does not show as selected. The same set when nothing left.
 */
export function keepShown(
  selected: ReadonlySet<string>,
  order: readonly string[],
): ReadonlySet<string> {
  const shown = new Set(order);
  const kept = [...selected].filter((id) => shown.has(id));
  return kept.length === selected.size ? selected : new Set(kept);
}

export type BulkId =
  'stop' | 'sleep' | 'stopClose' | 'close' | 'mute' | 'unmute' | 'show' | 'saveAsLaunch' | 'prompt';

export interface BulkAction {
  id: BulkId;
  /** With how many of the selected flights it applies to: "Stop 3". */
  label: string;
  title: string;
  /** The selected flights it applies to; the others are left alone. */
  flights: FlightInfo[];
}

const some = (n: number) => (n === 1 ? 'the 1 selected flight' : `the ${n} selected flights`);

/**
 * What the selection bar offers, each with the selected flights it is valid for (as a row's own
 * actions decide, rowActions.ts); an action valid for none is left out. Mute turns Houston off for
 * those that are not muted, and becomes Unmute once every running one is.
 */
export function bulkActions(
  selected: readonly FlightInfo[],
  isPopped: (flightId: string) => boolean,
): BulkAction[] {
  const offers = (f: FlightInfo, id: string) =>
    flightActionGroups(f, { popped: false, inMission: false })
      .flat()
      .some((a) => a.id === id);
  const stop = selected.filter((f) => offers(f, 'stop'));
  // In no mission, as on a row: a mission ends its own flights (#202, #247).
  const stopClose = selected.filter((f) => finished(f) && !f.constellation);
  const sleep = selected.filter((f) => canSleep(f) && !f.constellation);
  const close = selected.filter((f) => offers(f, 'close'));
  const mutable = selected.filter((f) => offers(f, 'mute'));
  const loud = mutable.filter((f) => !f.muted);
  const show = selected.filter((f) => !isPopped(f.id));
  // As on a row (#443): only flights a launch may start; the Assistant, a mission's crew, and
  // the sign-in flight are left out.
  const saveAsLaunch = selected.filter((f) => offers(f, 'saveAsLaunch'));
  const prompt = selected.filter(promptable);
  const all: BulkAction[] = [
    {
      id: 'stop',
      label: `Stop ${stop.length}`,
      title: `End ${some(stop.length)} that ${stop.length === 1 ? 'is' : 'are'} running. Asks once first.`,
      flights: stop,
    },
    {
      id: 'stopClose',
      label: `Stop and close ${stopClose.length}`,
      title: `End ${some(stopClose.length)} whose run is done or idle, and remove ${stopClose.length === 1 ? 'it' : 'them'} from the list with one Undo. Asks once first.`,
      flights: stopClose,
    },
    {
      id: 'sleep',
      label: `Sleep ${sleep.length}`,
      title: `Free the memory of ${some(sleep.length)} that ${sleep.length === 1 ? 'is' : 'are'} done or idle; each wakes with its conversation when you open or prompt it`,
      flights: sleep,
    },
    {
      id: 'close',
      label: `Close ${close.length}`,
      title: `Remove ${some(close.length)} that ${close.length === 1 ? 'has' : 'have'} ended from the list, with one Undo`,
      flights: close,
    },
    loud.length > 0 || mutable.length === 0
      ? {
          id: 'mute',
          label: `Mute ${loud.length}`,
          title: `No toast or tray alert for ${some(loud.length)} that ${loud.length === 1 ? 'is' : 'are'} running and not muted`,
          flights: loud,
        }
      : {
          id: 'unmute',
          label: `Unmute ${mutable.length}`,
          title: `Turn Houston alerts back on for ${some(mutable.length)} that ${mutable.length === 1 ? 'is' : 'are'} muted`,
          flights: mutable,
        },
    {
      id: 'show',
      label: `Show ${show.length}`,
      title: `Lay the board out with ${some(show.length)}, each in a tile (8 at most)`,
      flights: show,
    },
    {
      id: 'saveAsLaunch',
      label: `Save as launch ${saveAsLaunch.length}`,
      title: `Open Launch with ${some(saveAsLaunch.length)} filled in, ready to save as a launch`,
      flights: saveAsLaunch,
    },
    {
      id: 'prompt',
      label: `Prompt ${prompt.length}`,
      title: `Type one prompt into ${some(prompt.length)} that ${prompt.length === 1 ? 'waits' : 'wait'} for a prompt; those asleep wake for it`,
      flights: prompt,
    },
  ];
  return all.filter((a) => a.flights.length > 0);
}

/** What Clear finished and the bar's Stop and close ask, once, before they end finished flights. */
export function clearFinishedConfirm(closing: readonly FlightInfo[]): {
  question: string;
  detail: string;
} {
  const n = closing.length;
  const names = closing.map(flightLabel).join(', ');
  return {
    question: `Stop and close ${n}?`,
    detail: `Stop ${n === 1 ? '1 flight' : `${n} flights`} whose run is over (${names}) and remove ${n === 1 ? 'it' : 'them'} from the list? One Undo brings ${n === 1 ? 'it' : 'them'} back, stopped. Worktrees stay.`,
  };
}

/** What the bar asks, once, before it stops several flights. */
export function bulkStopConfirm(stopping: readonly FlightInfo[]): {
  question: string;
  detail: string;
} {
  const n = stopping.length;
  const names = stopping.map(flightLabel).join(', ');
  const busy = stopping.filter((f) => f.status === 'working').length;
  const midTurn =
    busy === 0
      ? ''
      : busy === 1
        ? ' 1 is working now and stops mid-turn.'
        : ` ${busy} are working now and stop mid-turn.`;
  return {
    question: `Stop ${n}?`,
    detail: `Stop ${n === 1 ? '1 flight' : `${n} flights`} (${names})?${midTurn} You can resume ${n === 1 ? 'it' : 'them'} from the flight list.`,
  };
}
