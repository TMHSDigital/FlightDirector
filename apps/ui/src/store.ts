import type {
  ActsState,
  AssistantAsk,
  AssistantLevelState,
  BoardNote,
  FlightInfo,
  FlightRecord,
  HotkeyAction,
  LayoutsState,
  MissionInfo,
  MissionLogEntry,
  PermissionCard,
  PlanUsage,
  QuestionCard,
  QuickAction,
  RecordingState,
  RepeatState,
  Settings,
  SignInState,
  ToolName,
  UpdateStatus,
} from '@fd/shared';
import { SIGN_IN_UNKNOWN } from '@fd/shared';
import { create } from 'zustand';
import type { RepeatApi } from './daemon';
import type { DaemonError } from './daemonError';
import type { CloseState } from './pendingClose';
import type { FlightActionId } from './rowActions';

interface BoardState extends CloseState {
  /**
   * The flights the app shows, in creation order: every flight the daemon last pushed, but those
   * closed in the app whose close has not reached the daemon yet (pendingClose.ts).
   */
  flights: FlightInfo[];
  /** Saved layouts, loaded from the daemon on start and written back on every change. */
  layouts: LayoutsState;
  /** Saves part of layouts.json; the board sets it, as it holds the save. */
  patchLayouts: (patch: Partial<LayoutsState>) => void;
  /** Previous flights offered for resume, until resumed or dismissed. */
  resumable: FlightRecord[];
  /** The daemon could not read flights.json, so flights are not being saved for resume. */
  resumeUnsaved: boolean;
  /** The last layouts.json save failed: the board's layout changes are not kept past a restart. */
  layoutsUnsaved: boolean;
  /** Bumped per flight when the daemon says its repo changed; git views refetch on change. */
  gitTicks: Record<string, number>;
  /** The user's settings (hotkey overrides), loaded from the daemon. */
  settings: Settings;
  /** Global hotkeys Electron main could not register, because another app holds them. */
  unavailableHotkeys: HotkeyAction[];
  /** True while the hotkeys dialog records a key press, so hotkeys stand down. */
  recordingHotkey: boolean;
  /** Flights open in their own pop-out windows; the board does not show them. */
  poppedOut: string[];
  /** The installed app's version and any newer build, from Electron main. */
  update: UpdateStatus | null;
  /** Panel ids of file tabs with unsaved edits, for the tab's dot and close confirm. */
  unsavedFiles: string[];
  /** Each constellation's board notes, by constellation id, as last pushed by the daemon. */
  boardNotes: Record<string, BoardNote[]>;
  /** Flight Director missions, as last pushed by the daemon. */
  missions: MissionInfo[];
  /** Whether the daemon has sent its missions yet; until then a mission not in the list may still exist. */
  missionsKnown: boolean;
  /** Permissions that flights in no mission are waiting on, as last pushed by the daemon. */
  permissions: PermissionCard[];
  /** Every flight's question cards (#637), as last pushed by the daemon. */
  questions: QuestionCard[];
  /** Cards that timed out while their flight still waits, so the board says to answer in the tile (#249). */
  expiredPermissions: PermissionCard[];
  /** Question cards that timed out while their flight still waits on the question (#665). */
  expiredQuestions: QuestionCard[];
  /** A flight action the command palette asked for, run by that flight's sidebar row (#251). */
  rowRequest: { flightId: string; action: FlightActionId } | null;
  /** Find this text in that flight's tile, asked for from the switcher's search (#331). */
  findRequest: { flightId: string; query: string } | null;
  /** Mission logs read so far, by mission id; live lines are added as they are written. */
  missionLogs: Record<string, MissionLogEntry[]>;
  /** The socket to the daemon closed: the board is stale and input goes nowhere until a reconnect. */
  disconnected: boolean;
  /** Errors the daemon hit and carried on from, until the notice is dismissed. */
  daemonError: DaemonError | null;
  /** Programs the daemon did not find when it started (its preflight); the empty board says so. */
  missingTools: ToolName[];
  /** Claude Code's sign-in as the daemon last read it (docs/SPEC.md, Signing in). */
  signIn: SignInState;
  /** What a connected app may do (#691); null until the daemon says. */
  appActs: ActsState | null;
  /** What the Assistant is asking the user to allow (docs/SPEC.md, Assistant). */
  assistantAsks: AssistantAsk[];
  /**
   * The Assistant's level as the daemon holds it (never the one in the settings), and whether
   * Full from the last run waits on the user to be kept.
   */
  assistantLevel: AssistantLevelState;
  /** The Assistant is using this window with the mouse and keyboard (window control). */
  assistantDriving: boolean;
  /** The user's own input just made it stand down: said on the board for a moment (#693). */
  assistantStoodDown: boolean;
  /** The repeating quick action as the daemon holds it (docs/SPEC.md, Assistant, Autopilot). */
  assistantRepeat: RepeatState;
  /** Sets and stops the repeat; set once the app has connected. */
  repeatApi: RepeatApi | null;
  /** Daemon errors since it started that the user has not seen in Settings, Logs (#524). */
  daemonErrors: number;
  /** Record a bug (#521): the one running, and the last that ended. */
  recording: RecordingState;
  /** The end of the last recording whose diagnostics were copied, so the foot stops asking. */
  recordingCopied: number | null;
  /** On a phone: which of its three screens shows (docs/SPEC.md, Device access). */
  phoneView: PhoneView;
  /** Types one of the Assistant's quick actions to it; set by the board. */
  runQuickAction: (action: QuickAction) => void;
  /** Open the sign-in flight in a tile (a new one, or the one running); the board sets it. */
  openSignIn: () => void;
  /** Type "continue" into a flight at a time, or cancel that with null (#363); the board sets it. */
  continueFlight: (flightId: string, at: number | null) => void;
  /** Open Send feedback (#396); the board sets it. */
  openFeedback: () => void;
  /** Forget the prompt queued for a flight's turn end (#344); the board sets it. */
  cancelQueued: (flightId: string) => void;
  /**
   * A path a flight's tile shows, as one of the flight's own files (root-relative), or null when
   * it is not one; and opening it at a line. The board sets both (#345).
   */
  fileLink: (flightId: string, path: string) => Promise<string | null>;
  openFileAt: (flightId: string, path: string, line?: number) => void;
  /** A line to show in a file's editor tab, once it has the file (Find in files, #347). */
  fileGoTo: { flightId: string; path: string; line: number; seq: number } | null;
  /** The plan's usage windows, as flights last reported them (#640); null before any has. */
  usage: PlanUsage | null;
  /** Flight ids the user focused, most recent first (fuzzy.ts focusedNow, #606). */
  recentFlights: string[];
  /** The flight whose pull request the Git view should scroll to, once it has it (#643). */
  prShown: string | null;
}

/** The phone page's screens: the flight list, one terminal, and the Files and Git panel. */
export type PhoneView = 'list' | 'main' | 'panel';

export const useBoard = create<BoardState>()(() => ({
  flights: [],
  everyFlight: [],
  hidden: [],
  undo: null,
  layouts: { last: null, saved: [] },
  patchLayouts: () => {},
  resumable: [],
  resumeUnsaved: false,
  layoutsUnsaved: false,
  gitTicks: {},
  settings: {},
  unavailableHotkeys: [],
  recordingHotkey: false,
  poppedOut: [],
  update: null,
  unsavedFiles: [],
  boardNotes: {},
  missions: [],
  missionsKnown: false,
  permissions: [],
  questions: [],
  expiredPermissions: [],
  expiredQuestions: [],
  rowRequest: null,
  findRequest: null,
  missionLogs: {},
  disconnected: false,
  daemonError: null,
  missingTools: [],
  signIn: SIGN_IN_UNKNOWN,
  appActs: null,
  assistantAsks: [],
  assistantLevel: { level: 'limited', pending: false },
  assistantDriving: false,
  assistantStoodDown: false,
  phoneView: 'list',
  prShown: null,
  assistantRepeat: { repeat: null, pending: null, paused: null, nextAt: null, lastAt: null },
  repeatApi: null,
  daemonErrors: 0,
  recording: { active: null, last: null },
  recordingCopied: null,
  runQuickAction: () => {},
  openSignIn: () => {},
  cancelQueued: () => {},
  openFeedback: () => {},
  continueFlight: () => {},
  fileGoTo: null,
  fileLink: async () => null,
  openFileAt: () => {},
  recentFlights: [],
  usage: null,
}));

/**
 * Before something that would drop file tabs with unsaved edits (the board replaced by a preset,
 * a saved layout, or a launch; a reconnect; flights closing with their tabs): true if none of
 * them (or of `panelIds`, when given) has unsaved edits, or the user agrees to lose them. `verb`
 * says what happens: "Change the layout", "Reconnect", "Close".
 */
export function confirmUnsaved(verb: string, panelIds?: readonly string[]): boolean {
  const unsaved = useBoard.getState().unsavedFiles;
  const n = panelIds ? panelIds.filter((id) => unsaved.includes(id)).length : unsaved.length;
  if (n === 0) return true;
  const files = n === 1 ? 'A file has' : `${n} files have`;
  return window.confirm(`${files} unsaved changes. ${verb} and discard them?`);
}
