import type { FlightId, FlightInfo } from '@fd/shared';
import type {
  Direction,
  DockviewApi,
  DockviewGroupPanel,
  IDockviewPanel,
  Position,
} from 'dockview-react';
import { assignSlots, flightLabel, type Preset, presetPlacements, presetShape } from './layout';

// Dockview glue. Flight panels use the flight id as the panel id, which keeps a flight in at most
// one tile: placing a flight that already has a panel moves that panel.

export const FLIGHT = 'flight';
export const EMPTY = 'empty';
export const DIFF = 'diff';
/** A file editor tile opened from the Files view. */
export const FILE = 'file';
/** A mission view tile (docs/SPEC.md, Flight Director, step 5). */
export const MISSION = 'mission';
/** Every diff of a flight's working tree or branch in one tab (#262). */
export const REVIEW = 'review';
/** The tabs that belong to a flight by its id in their params: they follow it and close with it. */
export const FLIGHT_TABS: ReadonlySet<string> = new Set([DIFF, FILE, REVIEW]);
export const FLIGHT_MIME = 'application/x-fd-flight';

export interface FlightParams {
  flightId: FlightId;
  /** Lets a saved layout find the same folder's flight after the daemon restarts. */
  cwd: string;
}

/** Random, so ids never collide with empty tiles in a restored layout. */
export function emptyPanelId(): string {
  return `${EMPTY}:${crypto.randomUUID()}`;
}

function isFlightPanel(panel: IDockviewPanel): boolean {
  return panel.api.component === FLIGHT;
}

/** Flights shown as the active tab of a group, in group order. */
export function visibleFlights(api: DockviewApi): FlightId[] {
  return api.groups
    .map((g) => g.activePanel)
    .filter((p): p is IDockviewPanel => p !== undefined && isFlightPanel(p))
    .map((p) => p.id);
}

function flightPanelOptions(flight: FlightInfo) {
  return {
    id: flight.id,
    component: FLIGHT,
    title: flightLabel(flight),
    params: { flightId: flight.id, cwd: flight.cwd } satisfies FlightParams,
  };
}

function emptyPanelOptions() {
  return { id: emptyPanelId(), component: EMPTY, title: 'Empty' };
}

/**
 * Show `flight` where `oldId`'s panel was (a resumed flight takes its old tile). The old flight's
 * diff and file tabs follow it to the new id in place, so a file tab keeps its unsaved edits.
 */
export function replaceFlightPanel(api: DockviewApi, oldId: string, flight: FlightInfo): void {
  for (const panel of api.panels) {
    const params = panel.params as { flightId?: unknown } | undefined;
    const component = panel.api.component;
    if (FLIGHT_TABS.has(component) && params?.flightId === oldId) {
      panel.api.updateParameters({ ...params, flightId: flight.id });
    }
  }
  const old = api.getPanel(oldId);
  if (!old) return;
  // The flight list push can get here first and put the new flight in an empty tile. Adding a
  // second panel with its id would throw, so move that one to the old tile and give the tile it
  // took its placeholder back.
  const early = api.getPanel(flight.id);
  if (!early) {
    api.addPanel({
      ...flightPanelOptions(flight),
      position: { referenceGroup: old.group, direction: 'within' },
    });
  } else if (early.group !== old.group) {
    if (early.group.panels.length === 1) {
      api.addPanel({
        ...emptyPanelOptions(),
        position: { referenceGroup: early.group, direction: 'within' },
      });
    }
    early.api.moveTo({ group: old.group, position: 'center' });
  }
  api.removePanel(old);
}

/** A flight's panel and its diff and file tabs, which leave the board when it closes. */
export function flightPanels(api: DockviewApi, flightId: string): IDockviewPanel[] {
  return api.panels.filter((panel) => {
    const params = panel.params as { flightId?: unknown } | undefined;
    return panel.id === flightId || params?.flightId === flightId;
  });
}

/**
 * A closed flight leaves the board: its panel and its diff and file tabs go, and a tile left
 * with nothing in it gets an empty panel, so the layout keeps its shape.
 */
export function removeFlightPanels(api: DockviewApi, flightId: string): void {
  for (const panel of flightPanels(api, flightId)) {
    const group = panel.group;
    if (group.panels.length === 1) {
      api.addPanel({
        ...emptyPanelOptions(),
        position: { referenceGroup: group, direction: 'within' },
      });
    }
    api.removePanel(panel);
  }
}

/** The tile each popped-out flight left, for it to come back to (see fillEmptyTiles). */
const leftTiles = new Map<FlightId, DockviewGroupPanel>();

/**
 * A flight leaves its tile for a window of its own. A tile left with nothing in it gets an empty
 * panel, so the layout keeps its shape and the flight has a tile to come back to when that window
 * closes, whatever else that tile holds. Its diff and file tabs stay where they are.
 */
export function vacateFlightTile(api: DockviewApi, flightId: string): void {
  const panel = api.getPanel(flightId);
  if (!panel) return;
  leftTiles.set(flightId, panel.group);
  if (panel.group.panels.length === 1) {
    api.addPanel({
      ...emptyPanelOptions(),
      position: { referenceGroup: panel.group, direction: 'within' },
    });
  }
  api.removePanel(panel);
}

/**
 * Rebuild the board as a preset grid, keeping visible flights and filling with hidden ones. Mission
 * views belong to no flight, so they are kept too, in their own column at the right (#256), never
 * over a flight's terminal; the one that was the tab in use stays in use.
 */
export function applyPreset(
  api: DockviewApi,
  preset: Preset,
  flights: readonly FlightInfo[],
): void {
  const slots = assignSlots(preset, visibleFlights(api), flights);
  const byId = new Map(flights.map((f) => [f.id, f]));
  const inUse = api.activePanel;
  const missions = api.panels
    .filter((p) => p.api.component === MISSION)
    .map((p) => ({ id: p.id, title: p.title, params: p.params, front: p === inUse }));
  api.clear();

  const panels: IDockviewPanel[] = [];
  for (const placement of presetPlacements(preset)) {
    const flight = byId.get(slots[placement.slot] ?? '');
    const options = flight ? flightPanelOptions(flight) : emptyPanelOptions();
    const reference = 'reference' in placement ? panels[placement.reference] : undefined;
    panels[placement.slot] = api.addPanel(
      reference && 'direction' in placement
        ? { ...options, position: { referencePanel: reference, direction: placement.direction } }
        : options,
    );
  }

  const { cols, rows } = presetShape(preset);
  for (const panel of panels) {
    panel.group.api.setSize({ width: api.width / cols, height: api.height / rows });
  }
  const first = panels[0];
  if (!first) return;
  let front: IDockviewPanel = first;
  let column: DockviewGroupPanel | undefined;
  for (const mission of missions) {
    const panel = api.addPanel({
      id: mission.id,
      component: MISSION,
      ...(mission.title === undefined ? {} : { title: mission.title }),
      ...(mission.params === undefined ? {} : { params: mission.params }),
      position: column ? { referenceGroup: column, direction: 'within' } : { direction: 'right' },
    });
    if (!column) panel.group.api.setSize({ width: missionColumnWidth(api) });
    column = panel.group;
    if (mission.front) front = panel;
  }
  // dockview activates every panel it adds, so the tab to end on is set last.
  front.api.setActive();
}

/**
 * The width a mission view's own column takes when it opens: 40% of the board, at least 280 px,
 * and never more than half, so the tiles beside it keep room in a small window.
 */
function missionColumnWidth(api: DockviewApi): number {
  return Math.round(Math.min(api.width / 2, Math.max(280, api.width * 0.4)));
}

const DIRECTION: Record<Position, Direction> = {
  top: 'above',
  bottom: 'below',
  left: 'left',
  right: 'right',
  center: 'within',
};

/**
 * Show a flight. With no target it goes into the active group, or is just activated if already on
 * the board. A target is a drop: a group and a side of it, or a side of the whole board when
 * `group` is undefined. Dropping into the center of a group replaces its empty placeholder.
 */
export function showFlight(
  api: DockviewApi,
  flight: FlightInfo,
  target?: { group: DockviewGroupPanel | undefined; position: Position },
): void {
  const existing = api.getPanel(flight.id);
  if (!target) {
    if (existing) {
      existing.api.setActive();
      return;
    }
    target = { group: api.activeGroup, position: 'center' };
  }
  const { group, position } = target;

  if (existing && group) {
    if (existing.group === group && position === 'center') existing.api.setActive();
    else existing.api.moveTo({ group, position });
  } else {
    if (existing) api.removePanel(existing);
    const direction = DIRECTION[position];
    api.addPanel({
      ...flightPanelOptions(flight),
      position: group
        ? { referenceGroup: group, direction }
        : direction === 'within'
          ? undefined
          : { direction },
    });
  }

  if (group && position === 'center') {
    for (const panel of [...group.panels]) {
      if (panel.api.component === EMPTY) api.removePanel(panel);
    }
  }
}

/**
 * Put a flight in the tile the user picked, without dragging (Show in tile..., #260): in place of
 * the flights that tile showed, which go back to the flight list. A tile the flight leaves keeps
 * its shape with an empty panel, and the picked tile keeps its other tabs.
 */
export function placeFlight(api: DockviewApi, flight: FlightInfo, group: DockviewGroupPanel): void {
  const existing = api.getPanel(flight.id);
  if (existing?.group === group) {
    existing.api.setActive();
    return;
  }
  const displaced = group.panels.filter((p) => p.api.component === FLIGHT);
  if (existing && existing.group.panels.length === 1) {
    api.addPanel({
      ...emptyPanelOptions(),
      position: { referenceGroup: existing.group, direction: 'within' },
    });
  }
  showFlight(api, flight, { group, position: 'center' });
  for (const panel of displaced) api.removePanel(panel);
  api.getPanel(flight.id)?.api.setActive();
}

/** File and diff tabs share a tile of their own, never a flight's (#258). */
const EDITOR_TABS = FLIGHT_TABS;

/**
 * Open a read-only diff as a tab in the editor tile (see openTile), or focus it if it is already
 * open. `key` identifies the file and versions, so the same diff never opens twice.
 */
export function openDiff(api: DockviewApi, key: string, title: string, params: object): void {
  openTile(api, DIFF, key, title, params, EDITOR_TABS);
}

/**
 * Open a mission's view in its own column at the right of the board (#256), or focus it if it is
 * already open. `inactive` shows it in its column but hands focus back to the tile that had it,
 * and leaves one already open where it is.
 */
export function openMission(
  api: DockviewApi,
  missionId: string,
  name: string,
  { inactive = false }: { inactive?: boolean } = {},
): void {
  const id = `${MISSION}:${missionId}`;
  const existing =
    api.getPanel(id) ??
    api.panels.find(
      (p) =>
        p.api.component === MISSION &&
        (p.params as { missionId?: string } | undefined)?.missionId === missionId,
    );
  if (existing) {
    if (!inactive) existing.api.setActive();
    return;
  }
  const column = api.groups.find(
    (g) => g.panels.length > 0 && g.panels.every((p) => p.api.component === MISSION),
  );
  const before = api.activePanel;
  const panel = api.addPanel({
    id,
    component: MISSION,
    title: `Mission: ${name}`,
    params: { missionId },
    position: column ? { referenceGroup: column, direction: 'within' } : { direction: 'right' },
  });
  if (!column) panel.group.api.setSize({ width: missionColumnWidth(api) });
  // The new view is its column's tab in front; the tile the user was in keeps the keyboard.
  if (inactive && before && before.group !== panel.group) before.api.setActive();
}

/**
 * Open the Review tab of a flight's working tree changes or branch changes (#262) in the editor
 * tile, or focus it if it is open.
 */
export function openReview(
  api: DockviewApi,
  flightId: string,
  which: 'changes' | 'branch',
  title: string,
): void {
  openTile(api, REVIEW, `${flightId}:${which}`, title, { flightId, which }, EDITOR_TABS);
}

/** Open a file editor as a tab in the editor tile (see openTile), or focus it if it is open. */
export function openFile(api: DockviewApi, key: string, title: string, params: object): void {
  openTile(api, FILE, key, title, params, EDITOR_TABS);
}

/**
 * Open a tab, or focus it if it is already open. With `kinds`, the tab goes into the tile that
 * holds only tabs of those kinds, or with none a new tile to the right of the active one, so it
 * never stacks on a flight's terminal; without, into the active tile.
 */
function openTile(
  api: DockviewApi,
  component: string,
  key: string,
  title: string,
  params: object,
  kinds?: ReadonlySet<string>,
): void {
  const id = `${component}:${key}`;
  // A tab that followed a resumed flight keeps its first id, so also match it by its params.
  const same = JSON.stringify(params);
  const existing =
    api.getPanel(id) ??
    api.panels.find((p) => p.api.component === component && JSON.stringify(p.params) === same);
  if (existing) {
    existing.api.setActive();
    return;
  }
  const own = kinds
    ? api.groups.find(
        (g) => g.panels.length > 0 && g.panels.every((p) => kinds.has(p.api.component)),
      )
    : undefined;
  const group = own ?? api.activeGroup;
  const direction = own || !kinds ? 'within' : 'right';
  api.addPanel({
    id,
    component,
    title,
    params,
    position: group ? { referenceGroup: group, direction } : undefined,
  });
}

/**
 * Put the flights that are in no tile into empty placeholder tiles, exited ones too: for flights
 * the user asked to see (the selection's Show, #206), which a preset alone fills with live
 * flights only.
 */
export function showInEmptyTiles(api: DockviewApi, flights: readonly FlightInfo[]): void {
  const missing = flights.filter((f) => !api.getPanel(f.id));
  const empties = api.panels.filter((p) => p.api.component === EMPTY);
  for (const [i, flight] of missing.entries()) {
    const empty = empties[i];
    if (!empty) break;
    showFlight(api, flight, { group: empty.group, position: 'center' });
  }
}

/**
 * Put hidden live flights into empty placeholder tiles, oldest flight into the first tile. The
 * active tile stays the active one: dockview activates every panel it adds, and an active flight
 * tile takes the keyboard, so a flight that starts in the background (a mission member, a closed
 * pop-out) must not pull typing away from the flight the user is in.
 */
export function fillEmptyTiles(api: DockviewApi, flights: readonly FlightInfo[]): void {
  let active = api.activePanel;
  // A flight back from its pop-out goes to the tile it left, if that tile is still there.
  for (const flight of flights) {
    const group = leftTiles.get(flight.id);
    if (!group) continue;
    leftTiles.delete(flight.id);
    if (flight.exit !== null || api.getPanel(flight.id) || !api.groups.includes(group)) continue;
    const empty = group.panels.find((p) => p.api.component === EMPTY);
    const panel = api.addPanel({
      ...flightPanelOptions(flight),
      position: { referenceGroup: group, direction: 'within' },
    });
    if (empty) {
      if (active === empty) active = panel;
      api.removePanel(empty);
    }
  }
  // One asleep is not put on screen by itself: that would wake it (#641).
  const hidden = flights.filter(
    (f) => f.exit === null && f.status !== 'asleep' && !api.getPanel(f.id),
  );
  const empties = api.panels.filter((p) => p.api.component === EMPTY);
  for (const [i, empty] of empties.entries()) {
    const flight = hidden[i];
    if (!flight) break;
    const panel = api.addPanel({
      ...flightPanelOptions(flight),
      position: { referencePanel: empty, direction: 'within' },
    });
    // The active tile was this empty one: the flight that takes its place stays active.
    if (active === empty) active = panel;
    api.removePanel(empty);
  }
  if (active && api.activePanel !== active) active.api.setActive();
}

/**
 * Whether a tile, by the ids of its panels, holds only a mission view or file and diff tabs: a
 * side tile, not part of the board's preset (#256, #258).
 */
export const sideTile = (views: readonly string[]): boolean =>
  views.length > 0 &&
  views.every((v) => [MISSION, ...FLIGHT_TABS].some((kind) => v.startsWith(`${kind}:`)));
