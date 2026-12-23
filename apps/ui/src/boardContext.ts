import type { PromptFlightsResponse } from '@fd/shared';
import { createContext } from 'react';
import type { DaemonClient } from './client';
import type { RowHandlers } from './FlightRow';
import type { GitApi } from './GitPanel';
import type { MissionActions } from './MissionPanel';

/**
 * What the board does for a flight's row actions, for the sidebar rows and the list view, so the
 * handlers are given once and each row needs no new props for them (#304).
 */
export const RowHandlersContext = createContext<RowHandlers | null>(null);
/** The window's daemon client, for tiles rendered inside dockview. */
export const ClientContext = createContext<DaemonClient | null>(null);
/** Git queries, for diff tiles rendered inside dockview. */
export const GitContext = createContext<GitApi | null>(null);
/**
 * True while the list view covers the tiles. Their terminals stay attached and keep their
 * screens, so the tiles come back as they were, with nothing to repaint.
 */
export const TilesCoveredContext = createContext(false);
/**
 * True while the window is hidden in the tray: the side panel and diff and file tabs run no git
 * until it shows again.
 */
export const BoardHiddenContext = createContext(false);
/** What a mission view does (docs/SPEC.md, Flight Director, step 5). */
export const MissionContext = createContext<MissionActions | null>(null);
/** Ways to start: + Flight, a past conversation, Launch, and a new mission, for the empty board's buttons (#244). */
export const StartContext = createContext<{
  addFlight: () => void;
  continuePast: () => void;
  launch: () => void;
  mission: () => void;
  /** Open a moved project... (#688). */
  openMoved: () => void;
} | null>(null);
/** Type one follow-up prompt into flights that are idle or done, for Review's comments (#301). */
export const PromptContext = createContext<
  ((flightIds: string[], prompt: string) => Promise<PromptFlightsResponse>) | null
>(null);
/** Open a flight's file in the editor (flight id, repo path, tab title), for diff tabs. */
export const OpenFileContext = createContext<
  ((flightId: string, path: string, name: string) => void) | null
>(null);
