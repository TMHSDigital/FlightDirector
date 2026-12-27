import type { DockLayout, FlightId, FlightInfo } from '@fd/shared';
import type { DockviewApi, GroupviewPanelState, SerializedDockview } from 'dockview-react';
import {
  applyPreset,
  EMPTY,
  emptyPanelId,
  FLIGHT,
  FLIGHT_TABS,
  type FlightParams,
  fillEmptyTiles,
  MISSION,
} from './dock';
import { flightLabel, initialPreset } from './layout';
import { reportPageError } from './pageErrors';

interface GridNode {
  type: 'leaf' | 'branch';
  data: unknown;
}

interface GroupState {
  views: string[];
  activeView?: string;
}

/**
 * Fit a saved layout to the flights the daemon has now. Flight ids change when the daemon
 * restarts, so a panel keeps its flight if it still exists, otherwise takes a live flight in the
 * same folder, otherwise becomes an empty tile. Empty tiles get fresh ids. Diff and file tabs
 * follow their flight to its new id, and are dropped when it is gone; a tile left with no tabs
 * becomes an empty tile. Mission views stay as they are. Returns a new layout.
 */
export function remapLayout(
  layout: SerializedDockview,
  flights: readonly FlightInfo[],
): SerializedDockview {
  const out = structuredClone(layout);
  const byId = new Map(flights.map((f) => [f.id, f]));
  const states = Object.values(out.panels);

  // Exact matches first, so they are never taken by another panel's folder match.
  const used = new Set<FlightId>();
  for (const state of states) {
    const id = flightParams(state)?.flightId;
    if (id && byId.has(id)) used.add(id);
  }

  // Old panel id to new panel id, or null for a dropped tab.
  const ids = new Map<string, string | null>();
  const panels: Record<string, GroupviewPanelState> = {};
  // Old flight id to the flight its panel now shows, for the diff and file tabs that follow it.
  const moved = new Map<FlightId, FlightId>();
  for (const state of states) {
    if (isFlightTab(state)) continue;
    // A mission view belongs to no flight, and mission ids outlive a daemon restart: it stays.
    if (state.contentComponent === MISSION) {
      panels[state.id] = state;
      continue;
    }
    const params = flightParams(state);
    let flight = params ? byId.get(params.flightId) : undefined;
    if (params && !flight) {
      flight = flights.find(
        (f) => f.exit === null && f.status !== 'asleep' && f.cwd === params.cwd && !used.has(f.id),
      );
      if (flight) used.add(flight.id);
    }
    const next: GroupviewPanelState = flight
      ? {
          ...state,
          id: flight.id,
          contentComponent: FLIGHT,
          title: flightLabel(flight),
          params: { flightId: flight.id, cwd: flight.cwd } satisfies FlightParams,
        }
      : { id: emptyPanelId(), contentComponent: EMPTY, title: 'Empty' };
    if (params && flight) moved.set(params.flightId, flight.id);
    ids.set(state.id, next.id);
    panels[next.id] = next;
  }
  for (const state of states) {
    if (!isFlightTab(state)) continue;
    const old = state.params?.flightId as string;
    const now = byId.has(old) ? old : moved.get(old);
    if (!now) {
      ids.set(state.id, null);
      continue;
    }
    // Tab ids embed the flight id (see openDiff and openFile), so reopening the same diff or
    // file later finds this tab instead of opening a second one.
    const next: GroupviewPanelState = {
      ...state,
      id: state.id.split(old).join(now),
      params: { ...state.params, flightId: now },
    };
    ids.set(state.id, next.id);
    panels[next.id] = next;
  }
  out.panels = panels;

  const visit = (node: GridNode) => {
    if (node.type === 'branch') {
      for (const child of node.data as GridNode[]) visit(child);
      return;
    }
    const group = node.data as GroupState;
    const mapped = (v: string) => (ids.has(v) ? ids.get(v) : v);
    const views = group.views.map(mapped).filter((v): v is string => typeof v === 'string');
    if (views.length === 0) {
      const empty: GroupviewPanelState = {
        id: emptyPanelId(),
        contentComponent: EMPTY,
        title: 'Empty',
      };
      panels[empty.id] = empty;
      views.push(empty.id);
    }
    const active = group.activeView ? mapped(group.activeView) : undefined;
    group.views = views;
    group.activeView = active && views.includes(active) ? active : views[0];
  };
  visit(out.grid.root as GridNode);
  return out;
}

/**
 * Load a saved layout onto the board, fitted to the current flights, then fill its empty tiles
 * with hidden flights. Returns false, leaving the board empty, if dockview rejects the layout
 * (for example one saved by an older dockview) or it has no tiles, which happens when every tab
 * was closed before it was saved. The caller then builds a preset instead.
 */
export function loadLayout(
  api: DockviewApi,
  layout: DockLayout,
  flights: readonly FlightInfo[],
): boolean {
  if (Object.keys((layout as { panels?: object }).panels ?? {}).length === 0) return false;
  try {
    api.fromJSON(remapLayout(layout as unknown as SerializedDockview, flights));
  } catch (err) {
    console.error('could not load layout:', err);
    // A preset takes its place and is saved over it: daemon.log says why (#592).
    reportPageError('layout', err);
    api.clear();
    return false;
  }
  fillEmptyTiles(api, flights);
  return true;
}

/**
 * Put the last layout back on the board, fitted to these flights. When there is none or it does
 * not load, a board not yet built gets the smallest preset that fits the live flights (exited
 * flights do not earn a tile), and a built board keeps its tiles and fills its empty ones.
 */
export function restoreBoard(
  api: DockviewApi,
  flights: readonly FlightInfo[],
  last: DockLayout | null,
  built: boolean,
): void {
  if (last && loadLayout(api, last, flights)) return;
  if (built) fillEmptyTiles(api, flights);
  else
    applyPreset(
      api,
      initialPreset(flights.filter((f) => f.exit === null && f.status !== 'asleep').length),
      flights,
    );
}

/** The board as JSON for the daemon to store. */
export function saveLayout(api: DockviewApi): DockLayout {
  return api.toJSON() as unknown as DockLayout;
}

/** A diff or file tab, which belongs to the flight named in its params. */
function isFlightTab(state: GroupviewPanelState): boolean {
  return (
    FLIGHT_TABS.has(state.contentComponent ?? '') && typeof state.params?.flightId === 'string'
  );
}

function flightParams(state: GroupviewPanelState): FlightParams | undefined {
  const p = state.params;
  if (state.contentComponent !== FLIGHT || typeof p?.flightId !== 'string') return undefined;
  return { flightId: p.flightId, cwd: typeof p.cwd === 'string' ? p.cwd : '' };
}
