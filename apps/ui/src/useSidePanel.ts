// The side panel (Files and Git) beside the board: whether it shows, which view, and which flight
// it follows (#304).
import type { GitPanelState, LayoutsState } from '@fd/shared';
import { useState } from 'react';
import { SIDE_PANEL_DEFAULT } from './SidePanel';
import { useBoard } from './store';

export interface SidePanelState {
  /** Its saved state: open, width, and view. */
  state: GitPanelState;
  view: 'files' | 'git';
  /** Whether it shows: open, and a flight to show. */
  shown: boolean;
  /** The flight it shows: the pinned one, or the one focus last went to, if it still exists. */
  flightId: string | null;
  pinned: boolean;
  setState: (next: GitPanelState) => void;
  /** Focus went to a flight's tile, or a tile of its own (a diff, a file). */
  follow: (flightId: string) => void;
  /** Pin it to a flight (it stops following focus), or unpin it with null (#261). */
  pin: (flightId: string | null) => void;
  /** Show or hide it, on whichever view it was on. */
  toggle: () => void;
  /** Show it on `view`, or hide it if it is already showing that view. */
  showView: (view: 'files' | 'git') => void;
  /** Show a flight's Git view, without moving focus to its tile (#643). */
  showGit: (flightId: string) => void;
}

/** With no flight there is nothing to show, so the panel stays out of the way (#254). */
const panelShown = (current: GitPanelState) =>
  current.open && useBoard.getState().flights.length > 0;

export function useSidePanel(patchLayouts: (patch: Partial<LayoutsState>) => void): SidePanelState {
  const state = useBoard((s) => s.layouts.gitPanel ?? SIDE_PANEL_DEFAULT);
  const hasFlights = useBoard((s) => s.flights.length > 0);
  // The flight it follows: the focused flight tile, or the flight of a focused diff.
  const [followed, setFollowed] = useState<string | null>(null);
  const [pinnedFlight, setPinnedFlight] = useState<string | null>(null);
  // A pinned or followed flight that has since been closed is let go.
  const pinnedLive = useBoard(
    (s) => pinnedFlight !== null && s.flights.some((f) => f.id === pinnedFlight),
  );
  const followedLive = useBoard(
    (s) => followed !== null && s.flights.some((f) => f.id === followed),
  );
  const setState = (next: GitPanelState) => patchLayouts({ gitPanel: next });
  const current = () => useBoard.getState().layouts.gitPanel ?? SIDE_PANEL_DEFAULT;
  return {
    state,
    view: state.view ?? 'git',
    shown: state.open && hasFlights,
    // A closed flight is gone from the daemon: the panel waits for the next focus instead of
    // asking about a flight that no longer exists.
    flightId: pinnedLive ? pinnedFlight : followedLive ? followed : null,
    pinned: pinnedLive,
    setState,
    follow: setFollowed,
    pin: setPinnedFlight,
    toggle: () => {
      const now = current();
      setState({ ...now, open: !panelShown(now) });
    },
    showView: (view) => {
      const now = current();
      const showing = panelShown(now) && (now.view ?? 'git') === view;
      setState({ ...now, open: !showing, view });
    },
    showGit: (flightId) => {
      setFollowed(flightId);
      // One pinned to another flight is pinned to this one instead.
      if (pinnedLive) setPinnedFlight(flightId);
      setState({ ...current(), open: true, view: 'git' });
    },
  };
}
