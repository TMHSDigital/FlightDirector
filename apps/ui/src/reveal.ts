import type { FlightInfo } from '@fd/shared';
import type { DockviewApi } from 'dockview-react';
import { applyPreset, showFlight, vacateFlightTile } from './dock';
import { flightLabel, initialPreset } from './layout';
import { onPhone } from './phone';
import { useBoard } from './store';
import { requestTileFocus } from './tileFocus';
import { traceUi } from './uiTrace';

/** The flights the board may place in tiles: all but those in their own pop-out windows. */
export function onBoardOnly(list: readonly FlightInfo[]): FlightInfo[] {
  const popped = new Set(useBoard.getState().poppedOut);
  return list.filter((f) => !popped.has(f.id));
}

/**
 * Once a plan is approved, lay the board out for its Director and members, the Director in the
 * first tile. A Director in its own pop-out window gets no tile as well, and the board is left as
 * it is (#382); members fill empty tiles as they start. `confirm` asks before a layout with unsaved
 * changes is replaced. True when the board was laid out.
 */
export function layOutApprovedPlan(
  api: DockviewApi,
  director: FlightInfo,
  members: number,
  confirm: () => boolean,
): boolean {
  const shown = onBoardOnly([director]);
  if (shown.length === 0 || !confirm()) return false;
  applyPreset(api, initialPreset(1 + members), shown);
  return true;
}

/** Show a flight: focus its pop-out window if it has one, otherwise show it on the board. */
export function revealFlight(
  api: DockviewApi | null,
  flight: FlightInfo,
  target?: Parameters<typeof showFlight>[2],
): void {
  traceUi('board', 'show flight', { flightId: flight.id });
  if (useBoard.getState().poppedOut.includes(flight.id)) window.fd.focusPopout(flight.id);
  else if (api) {
    showFlight(api, flight, target);
    // A tile that was already active does not take focus by itself (#558).
    if (!onPhone) requestTileFocus(flight.id);
  }
  if (onPhone) showPhoneTerminal(api);
}

/** On a phone, what was just shown takes the whole screen: one terminal at a time. */
export function showPhoneTerminal(api: DockviewApi | null): void {
  useBoard.setState({ phoneView: 'main' });
  const panel = api?.activePanel;
  if (api && panel && !panel.api.isMaximized()) api.maximizeGroup(panel);
}

/** Move a flight into its own window; its tile stays, empty, for when that window closes. */
export function popOut(api: DockviewApi | null, flight: FlightInfo): void {
  if (api) vacateFlightTile(api, flight.id);
  void window.fd.popout(flight.id, flightLabel(flight));
}
