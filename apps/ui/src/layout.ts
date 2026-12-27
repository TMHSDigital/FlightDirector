import type { FlightId, FlightInfo } from '@fd/shared';

export const PRESETS = [1, 2, 4, 8] as const;
export type Preset = (typeof PRESETS)[number];

const SHAPES: Record<Preset, { cols: number; rows: number }> = {
  1: { cols: 1, rows: 1 },
  2: { cols: 2, rows: 1 },
  4: { cols: 2, rows: 2 },
  8: { cols: 4, rows: 2 },
};

export function presetShape(preset: Preset): { cols: number; rows: number } {
  return SHAPES[preset];
}

/** A node of dockview's serialized grid (`api.toJSON().grid.root`): a tile, or a split of nodes. */
export type GridNode =
  { type: 'leaf'; data?: { views?: string[] } } | { type: 'branch'; data: GridNode[] };

/** The grid without the tiles `side` says are not part of the layout (a mission or editor tile). */
function prune(node: GridNode, side: (views: string[]) => boolean): GridNode | null {
  if (node.type === 'leaf') return side(node.data?.views ?? []) ? null : node;
  const data = node.data.flatMap((n) => prune(n, side) ?? []);
  return data.length > 0 ? { type: 'branch', data } : null;
}

/**
 * A branch with one child is that child (dockview keeps a one-tile board as such a branch, and
 * pruning leaves some). Each level down turns the split the other way, so `horizontal` follows.
 */
function unwrap(node: GridNode, horizontal: boolean): { node: GridNode; horizontal: boolean } {
  return node.type === 'branch' && node.data.length === 1 && node.data[0]
    ? unwrap(node.data[0], !horizontal)
    : { node, horizontal };
}

/**
 * The preset the board's grid is laid out as, or null for any other shape: one tile, or a row of
 * `cols` columns that each hold `rows` tiles, as `presetPlacements` builds them. `orientation` is
 * the root's (`HORIZONTAL` puts its children side by side). Tiles `side` picks out by their panel
 * ids (a mission view's column, the editor tile) are left out, so they do not hide the preset.
 */
export function presetOfGrid(
  root: GridNode,
  orientation: string,
  side: (views: string[]) => boolean = () => false,
): Preset | null {
  const pruned = prune(root, side);
  if (!pruned) return null;
  const top = unwrap(pruned, orientation === 'HORIZONTAL');
  if (top.node.type === 'leaf') return 1;
  if (!top.horizontal) return null;
  const counts = top.node.data.map((child) => {
    const column = unwrap(child, false);
    if (column.node.type === 'leaf') return 1;
    if (column.horizontal) return -1;
    const rows = column.node.data.map((n) => unwrap(n, true).node);
    return rows.every((n) => n.type === 'leaf') ? rows.length : -1;
  });
  const first = counts[0];
  if (first === undefined || counts.some((c) => c !== first)) return null;
  const cols = counts.length;
  return PRESETS.find((p) => SHAPES[p].cols === cols && SHAPES[p].rows === first) ?? null;
}

/** The smallest preset that shows `liveCount` flights, or 8 if none is big enough. */
export function initialPreset(liveCount: number): Preset {
  return PRESETS.find((p) => p >= liveCount) ?? 8;
}

/** The narrowest the side panel may get. */
export const SIDE_PANEL_MIN = 220;

/** The width the board's centre keeps beside the sidebar and the side panel (#672). */
export const CENTRE_MIN = 500;

/**
 * The widest the side panel may get in a window `windowWidth` wide: 60% of it, and no more than
 * leaves the centre CENTRE_MIN beside a sidebar of its usual width (#672).
 */
export function sidePanelMax(windowWidth: number): number {
  const room = windowWidth - SIDEBAR_DEFAULT_WIDTH - CENTRE_MIN;
  return Math.max(SIDE_PANEL_MIN, Math.min(Math.round(windowWidth * 0.6), room));
}

/**
 * A side panel width that fits the window: a width saved in a wide window is brought down to what
 * a narrower one allows, and never under the minimum.
 */
export function sidePanelWidth(width: number, windowWidth: number): number {
  return Math.round(Math.max(SIDE_PANEL_MIN, Math.min(width, sidePanelMax(windowWidth))));
}

/** The narrowest the sidebar may get, and its width until the user resizes it. */
export const SIDEBAR_MIN = 180;
export const SIDEBAR_DEFAULT_WIDTH = 232;

/** The widest the sidebar may get in a window `windowWidth` wide: 40% of it. */
export function sidebarMax(windowWidth: number): number {
  return Math.max(SIDEBAR_MIN, Math.round(windowWidth * 0.4));
}

/** A sidebar width that fits the window, as sidePanelWidth does for the side panel. */
export function sidebarWidth(width: number, windowWidth: number): number {
  return Math.round(Math.max(SIDEBAR_MIN, Math.min(width, sidebarMax(windowWidth))));
}

/** The shortest a section the user resizes may get. */
export const SECTION_MIN = 48;

/** A section height that fits a window `windowHeight` tall: no shorter than `min`, no taller than 80% of it. */
export function sectionHeight(height: number, windowHeight: number, min = SECTION_MIN): number {
  const max = Math.max(min, Math.round(windowHeight * 0.8));
  return Math.round(Math.max(min, Math.min(height, max)));
}

/** The collapsed sidebar's dots: flights that need you first, the rest in the list's order. */
export function railOrder(flights: readonly FlightInfo[]): FlightInfo[] {
  const needsYou = (f: FlightInfo) => f.status === 'needs-you';
  return [...flights.filter(needsYou), ...flights.filter((f) => !needsYou(f))];
}

/**
 * Whether a scrolled list has more above and below what shows, for the shadows at its edges. A
 * pixel of slack, since a zoomed window scrolls to fractions.
 */
export function scrollEdges(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
): { above: boolean; below: boolean } {
  return { above: scrollTop > 1, below: scrollHeight - clientHeight - scrollTop > 1 };
}

/** A flight's display name: the last folder of its cwd. Not node:path, since this runs in the renderer. */
export function flightTitle(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter((part) => part !== '');
  return parts.length > 1 ? (parts.at(-1) as string) : cwd;
}

/**
 * The end of a folder's path, for a line too narrow for all of it (the switcher, #250): its last
 * `keep` folders after an ellipsis, with the separator the path uses. A short path stays whole.
 */
export function pathTail(cwd: string, keep = 2): string {
  const parts = cwd.split(/[\\/]/).filter((part) => part !== '');
  if (parts.length <= keep + 1) return cwd;
  const sep = cwd.includes('\\') ? '\\' : '/';
  return `...${sep}${parts.slice(-keep).join(sep)}`;
}

/** What to call a flight: its launch name, or its folder name. */
export function flightLabel(flight: { cwd: string; name?: string | null }): string {
  return flight.name ?? flightTitle(flight.cwd);
}

/**
 * The flights the board has not yet had the chance to place: those not in `placed`. Only these
 * fill empty tiles on their own, so a flight left hidden in the list stays hidden, and tiles a
 * launch left empty or a mission keeps for its crew are not taken by unrelated flights.
 */
export function unplaced(
  flights: readonly FlightInfo[],
  placed: ReadonlySet<FlightId>,
): FlightInfo[] {
  return flights.filter((f) => !placed.has(f.id));
}

/**
 * The flights an empty tile offers: those in no tile (`inTiles` holds every panel's id, and a
 * flight's panel has the flight's id) and not in a pop-out window.
 */
export function hiddenFlights(
  flights: readonly FlightInfo[],
  inTiles: ReadonlySet<string>,
  poppedOut: readonly FlightId[],
): FlightInfo[] {
  return flights.filter((f) => !inTiles.has(f.id) && !poppedOut.includes(f.id));
}

export type Placement =
  { slot: 0 } | { slot: number; reference: number; direction: 'right' | 'below' };

/**
 * The order to add a preset's tiles in, each placed next to an earlier one: the first row left to
 * right, then each later row under the row above. Slots are numbered row by row.
 */
export function presetPlacements(preset: Preset): Placement[] {
  const { cols, rows } = presetShape(preset);
  const placements: Placement[] = [{ slot: 0 }];
  for (let c = 1; c < cols; c++) placements.push({ slot: c, reference: c - 1, direction: 'right' });
  for (let r = 1; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      placements.push({ slot: r * cols + c, reference: (r - 1) * cols + c, direction: 'below' });
    }
  }
  return placements;
}

/**
 * Which flight each slot of a preset shows. Flights already visible keep their order; the
 * remaining slots take hidden live flights, oldest first. Exited flights and those asleep stay if
 * visible but never fill a slot. Unfilled slots are null.
 */
export function assignSlots(
  preset: Preset,
  visible: readonly FlightId[],
  flights: readonly FlightInfo[],
): (FlightId | null)[] {
  const known = new Set(flights.map((f) => f.id));
  const kept = visible.filter((id) => known.has(id)).slice(0, preset);
  const shown = new Set(kept);
  const fill = flights
    .filter((f) => f.exit === null && f.status !== 'asleep' && !shown.has(f.id))
    .map((f) => f.id);
  const slots: (FlightId | null)[] = [...kept, ...fill].slice(0, preset);
  while (slots.length < preset) slots.push(null);
  return slots;
}
