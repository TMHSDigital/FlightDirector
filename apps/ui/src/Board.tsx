import {
  type CreateMissionRequest,
  type DiffSpec,
  errorText,
  type FlightInfo,
  type HotkeyAction,
  type LayoutsState,
  type MissionPlan,
  overlapsMemo,
  type PastConversation,
  quickActions,
  resolveHotkeys,
  type SectionKey,
  type Settings,
} from '@fd/shared';
import {
  type DockviewApi,
  type DockviewDidDropEvent,
  DockviewReact,
  type DockviewReadyEvent,
  themeDark,
} from 'dockview-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityDialog } from './ActivityDialog';
import { AskWindow } from './AskWindow';
import { useAskWindow, waitingItems } from './askQueue';
import { assistantOf, withoutAssistant } from './assistant';
import { BoardNotices } from './BoardNotices';
import {
  BoardHiddenContext,
  ClientContext,
  GitContext,
  MissionContext,
  OpenFileContext,
  PromptContext,
  RowHandlersContext,
  StartContext,
  TilesCoveredContext,
} from './boardContext';
import {
  useBoardHidden,
  useFlightJumps,
  useHoustonSync,
  useInAppHotkeys,
  usePopoutSync,
  useUnsavedSync,
  useUpdateStatusSync,
} from './boardHooks';
import type { DaemonClient } from './client';
import { type Command, paletteCommands } from './commands';
import {
  conflictNote,
  mergeLog,
  missionCollapsed,
  overlapNote,
  overlapsBesideConflicts,
  toggleMissionCollapsed,
} from './constellation';
import type { FlightActions, LaunchApi } from './daemon';
import {
  applyPreset,
  FLIGHT,
  FLIGHT_MIME,
  type FlightParams,
  fillEmptyTiles,
  openDiff,
  openFile,
  openMission,
  openReview,
  placeFlight,
  replaceFlightPanel,
  showFlight,
  showInEmptyTiles,
  sideTile,
} from './dock';
import { waitingInTile } from './expiredCards';
import { FeedbackDialog } from './FeedbackDialog';
import { FlightListAside } from './FlightListAside';
import { continueAtReset, MemoFlightRow, type RowHandlers, tilePlacement } from './FlightRow';
import { ENDED_ROW, flightRowKey, listRows, missionOfRow } from './flightList';
import { listOrder, movedOrder, replacedInOrder } from './flightOrder';
import { focusedNow, previousFlight } from './fuzzy';
import type { GitApi } from './GitPanel';
import { HandoffDialog } from './HandoffDialog';
import type { HelpTopic } from './HelpDialog';
import { ListView } from './ListView';
import {
  flightLabel,
  type GridNode,
  initialPreset,
  type Preset,
  presetOfGrid,
  railOrder,
  unplaced,
} from './layout';
import { useListKeys } from './listKeys';
import { useListReorder } from './listReorder';
import type { MissionActions } from './MissionPanel';
import { MovedCutOff } from './MovedCutOff';
import { confirmMoved } from './moved';
import { focusFirstCard } from './PermissionCards';
import { PhoneKeys, PhoneNav } from './PhoneNav';
import { acceptsFlight, components, FlightTab, TileStatus, Watermark } from './panels';
import { onPhone } from './phone';
import { RememberedDialog } from './RememberedDialog';
import { useAssistantStart } from './RestartAssistant';
import { ResumeBanner } from './ResumeBanner';
import { restoreBoard, saveLayout } from './restore';
import { layOutApprovedPlan, onBoardOnly, revealFlight, showPhoneTerminal } from './reveal';
import type { FlightActionId } from './rowActions';
import { SaveSectionSizeContext } from './SectionResize';
import type { SettingsPage } from './SettingsDialog';
import { FlightRail, SIDEBAR_DEFAULT } from './Sidebar';
import { SidePanel } from './SidePanel';
import { Switcher } from './Switcher';
import { type BulkId, rowFlights } from './selection';
import { confirmUnsaved, useBoard } from './store';
import { TilePicker } from './TilePicker';
import { type FileLinkList, fileLinkList, fileLinkTarget } from './terminalKeys';
import { traceUi } from './uiTrace';
import { useAssistantBoard } from './useAssistantBoard';
import { useFlightListing } from './useFlightListing';
import { useListClear } from './useListClear';
import { type SelectHow, useSelection } from './useSelection';
import { useSidebarSize } from './useSidebarSize';
import { useSidePanel } from './useSidePanel';
import { queueItems } from './waitingQueue';
import { removeWorktreeAsked } from './worktreeRemoval';

const SAVE_LAST_DELAY_MS = 500;

// Shown only behind a click, and never in a pop-out or on the phone: each loads when first opened,
// so the entry chunk stays inside its budget (#635).
const LaunchDialog = lazy(() =>
  import('./LaunchDialog').then((m) => ({ default: m.LaunchDialog })),
);
const SettingsDialog = lazy(() =>
  import('./SettingsDialog').then((m) => ({ default: m.SettingsDialog })),
);
const WaitingView = lazy(() => import('./WaitingView').then((m) => ({ default: m.WaitingView })));
const MoveDialog = lazy(() => import('./MoveDialog').then((m) => ({ default: m.MoveDialog })));
const MovedDialog = lazy(() => import('./MovedDialog').then((m) => ({ default: m.MovedDialog })));
const HelpDialog = lazy(() => import('./HelpDialog').then((m) => ({ default: m.HelpDialog })));

/** dockview's dark theme with gaps between tiles, matching --tile-gap in styles/base.css. */
const TILE_THEME = { ...themeDark, gap: 6 };

/** Resume calls, bound to the daemon connection by the app. */
export interface Resume {
  /** `moved`: it was moved to another computer, and the user said to go on here (#687). */
  one(id: string, moved?: boolean): Promise<FlightInfo>;
  dismiss(): Promise<void>;
  dismissOne(id: string): Promise<void>;
}

/**
 * Rebuild the board (a restore, a preset) and put the Assistant's tile back if it had one. The
 * Assistant is not one of the flights a rebuild places, so the tile the user was talking in
 * would otherwise go with the old board.
 */
function keepAssistantTile(api: DockviewApi, rebuild: () => void): void {
  const assistant = assistantOf(useBoard.getState().flights);
  const had = assistant !== null && api.getPanel(assistant.id) !== undefined;
  rebuild();
  if (assistant && had && !api.getPanel(assistant.id)) showFlight(api, assistant);
}

/** Each line asked for by Find in files or a tile link, numbered (FilePanel applies each once). */
let goToSeq = 0;

export function Board({
  client,
  saveLayouts,
  addFlight,
  launches,
  actions,
  resume,
  git,
  saveSettings,
  onReconnect,
}: {
  client: DaemonClient;
  saveLayouts: (state: LayoutsState) => void;
  addFlight: (conversation?: PastConversation) => Promise<FlightInfo | null>;
  launches: LaunchApi;
  actions: FlightActions;
  resume: Resume;
  git: GitApi;
  saveSettings: (settings: Settings) => Promise<void>;
  /** Connect to the daemon again and build the board from what it has now. */
  onReconnect: () => void;
}) {
  // Save the layouts with this part changed (#304).
  const patchLayouts = (patch: Partial<LayoutsState>) =>
    saveLayouts({ ...useBoard.getState().layouts, ...patch });
  // A diff tile saves its view (side by side or inline, and hiding unchanged lines) this way (#445).
  useEffect(() => {
    useBoard.setState({
      patchLayouts: (patch) => saveLayouts({ ...useBoard.getState().layouts, ...patch }),
    });
  }, [saveLayouts]);
  // A section's height, set by dragging the divider under it; null gives it its own again.
  const saveSectionSize = (key: SectionKey, size: number | null) => {
    const { [key]: _old, ...rest } = useBoard.getState().layouts.sectionSizes ?? {};
    patchLayouts({ sectionSizes: size === null ? rest : { ...rest, [key]: size } });
  };
  // The Assistant is not one of the user's flights: it has a pinned row of its own, and the list
  // and everything that acts on several flights leave it out (docs/SPEC.md, Assistant).
  const everyFlight = useBoard((s) => s.flights);
  const flights = useMemo(() => withoutAssistant(everyFlight), [everyFlight]);
  const hotkeys = resolveHotkeys(useBoard((s) => s.settings));
  const poppedOut = useBoard((s) => s.poppedOut);
  // The flight list's width, drag, and collapse (useSidebarSize.ts).
  const sidebarSize = useSidebarSize(patchLayouts);
  const { sidebar, toggle: toggleSidebar, toggleRef: sidebarToggleRef } = sidebarSize;
  const missions = useBoard((s) => s.missions);
  const permissions = useBoard((s) => s.permissions);
  const expiredPermissions = useBoard((s) => s.expiredPermissions);
  const inTile = waitingInTile(expiredPermissions, everyFlight);
  const missionsCollapsed = useBoard((s) => s.layouts.missionsCollapsed);
  const endedOpen = useBoard((s) => s.layouts.endedOpen ?? true);
  // The list's sort, filters, and order (useFlightListing.ts).
  const flightList = useFlightListing(flights, missions);
  const { listing, filtered: listFiltered } = flightList;
  const flightSort = flightList.choice.sort;
  // The order the rows were dragged into, used while the list is sorted by start (#208).
  const flightOrder = useBoard((s) => s.layouts.flightOrder);
  const reorder = useListReorder(listing, flightSort === 'start', (flightId, place) => {
    const state = useBoard.getState();
    patchLayouts({
      flightOrder: movedOrder(state.flights, state.layouts.flightOrder, flightId, place),
    });
  });
  // Whether a constellation is a mission, and if so whether its group shows. A filter shows the
  // flights it matches, in a collapsed mission too.
  const missionGroup = (constellationId: string) => {
    const mission = missions.find((m) => m.id === constellationId);
    if (!mission) return null;
    return !listFiltered && missionCollapsed(missionsCollapsed, mission) ? 'collapsed' : 'open';
  };
  // The list's keys (#205): arrows between rows, one tab stop, Left and Right on a heading.
  const rows = listRows(listing, { mission: missionGroup, endedOpen, filtered: listFiltered });
  const listKeys = useListKeys(rows, (key) => {
    const missionId = missionOfRow(key);
    if (missionId !== null) toggleMission(missionId);
    else if (key === ENDED_ROW) {
      patchLayouts({ endedOpen: !endedOpen });
    }
  });
  // The flights selected to act on together (#206): only ever rows that show.
  const selection = useSelection(rowFlights(rows));
  const chosen = selection.ids.flatMap((id) => flights.find((f) => f.id === id) ?? []);
  const clearSelection = () => {
    // Cleared from its bar, which then goes: focus moves to the list.
    const fromBar = document.activeElement?.closest('.bulk-bar') != null;
    selection.clear();
    if (fromBar) listKeys.focus();
  };

  const [api, setApi] = useState<DockviewApi | null>(null);
  // Settings, open on a page (the palette's Change hotkeys opens it on Hotkeys), or closed.
  // 'last' is the page it was last on (#769); `setting` is one on that page the palette found.
  const [settingsOpen, setSettings] = useState<{
    page: SettingsPage | 'last';
    setting?: string | undefined;
  } | null>(null);
  const openSettings = (page: SettingsPage | 'last', setting?: string) =>
    setSettings({ page, setting });
  // Send feedback (#396): opened from the palette, Settings, or the guide's Support topic.
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  useEffect(() => {
    useBoard.setState({ openFeedback: () => setFeedbackOpen(true) });
  }, []);
  // The guide, and the topic it opens at.
  const [help, setHelp] = useState<{ topic?: HelpTopic } | null>(null);
  const [launchOpen, setLaunchOpen] = useState(false);
  // Which tab Launch opens on: Mission from the Mission button or hotkey (#244).
  const [launchKind, setLaunchKind] = useState<'flights' | 'mission'>('flights');
  const openLaunch = (kind: 'flights' | 'mission') => {
    traceUi('dialog', 'launch', {}, { kind });
    setLaunchKind(kind);
    setLaunchOpen(true);
  };
  // A folder to fill in when Launch opens from a Recent row.
  const [launchFolder, setLaunchFolder] = useState<string | null>(null);
  // A past mission to fill Launch in with, from Start a mission like this (#362).
  const [launchMission, setLaunchMission] = useState<CreateMissionRequest | null>(null);
  // Flights to fill Launch in with, from Save as launch... (#443).
  const [launchFlights, setLaunchFlights] = useState<FlightInfo[] | null>(null);
  const saveFlightsAsLaunch = (flights: FlightInfo[]) => {
    traceUi('dialog', 'launch', {}, { kind: 'flights', fromFlights: flights.length });
    setLaunchFolder(null);
    setLaunchMission(null);
    setLaunchFlights(flights);
    setLaunchKind('flights');
    setLaunchOpen(true);
  };
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [listView, setList] = useState(false);
  // Waiting on you (#770): what waits, one at a time, over the tiles or the list view, which stay
  // as they are under it. `key` is the one to start on. Only the user opens it.
  const [waitingAt, setWaitingAt] = useState<{ key: string | null } | null>(null);
  const waitingShown = useRef(false);
  waitingShown.current = waitingAt !== null;
  // Going to the tiles or to the list leaves it.
  const setListView = useCallback((view: boolean | 'toggle') => {
    // Over the list, List goes back to the list, not on to the tiles.
    const over = waitingShown.current;
    setList((v) => (view === 'toggle' ? over || !v : view));
    setWaitingAt(null);
  }, []);
  // Show in tile...: the flight waiting for the user to pick its tile (#260).
  const [placing, setPlacing] = useState<FlightInfo | null>(null);
  const startPlacing = (flight: FlightInfo) => {
    setListView(false);
    setPlacing(flight);
  };
  const boardHidden = useBoardHidden();
  const [addError, setAddError] = useState<string | null>(null);
  const [activityOpen, setActivityOpen] = useState(false);
  /** The flight whose hand off dialog is open (#508). */
  const [handingOff, setHandingOff] = useState<FlightInfo | null>(null);
  // The flight whose work is being packed for another computer (#687).
  const [moving, setMoving] = useState<FlightInfo | null>(null);
  // Open a moved project... (#688).
  const [openingMoved, setOpeningMoved] = useState(false);
  // The flight whose Allow like this answers show (#609).
  const [rememberedOf, setRememberedOf] = useState<FlightInfo | null>(null);
  // What a row's action could not do (ListFoot, #207).
  const [listError, setListError] = useState<string | null>(null);
  // The side panel: Files or Git, and the flight it follows or is pinned to (#261).
  const side = useSidePanel(patchLayouts);
  const follow = side.follow;
  // Bumped on every dockview layout change, so the flight list re-reads which flights are shown.
  const [layoutTick, setLayoutTick] = useState(0);
  // On a phone, tiles exist only while the Terminal screen shows, and only once that screen has
  // been laid out: a tile made a frame early would measure a screen that is not there yet and
  // give the flight's terminal a few columns.
  const phoneScreen = useBoard((s) => s.phoneView);
  const [phoneTiles, setPhoneTiles] = useState(false);
  useEffect(() => {
    if (!onPhone) return;
    if (phoneScreen !== 'main') {
      setPhoneTiles(false);
      return;
    }
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setPhoneTiles(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [phoneScreen]);
  // The flight whose tile is in front, for the phone's line that types into it.
  const [activeFlight, setActiveFlight] = useState<string | null>(null);
  // The board is saved as "last" only after it was first built, so an empty board at startup
  // never overwrites the layout we are about to restore.
  const built = useRef(false);

  usePopoutSync();
  useUpdateStatusSync();
  const heard = useHoustonSync(everyFlight);
  useUnsavedSync();
  // Every jump to a tile leaves the list view first, or the tile opens hidden behind it (#497).
  const showTiles = useCallback(() => setListView(false), [setListView]);
  useFlightJumps(api, showTiles);

  const lastFlight = useRef<string | null>(null);
  const onReady = useCallback(
    (event: DockviewReadyEvent) => {
      event.api.onUnhandledDragOver(acceptsFlight);
      event.api.onDidLayoutChange(() => setLayoutTick((t) => t + 1));
      event.api.onDidActivePanelChange(() => {
        setLayoutTick((t) => t + 1);
        const panel = event.api.activePanel;
        const flightId = panel
          ? (panel.params as Partial<FlightParams> | undefined)?.flightId
          : null;
        if (flightId) {
          follow(flightId);
          useBoard.setState((s) => ({ recentFlights: focusedNow(s.recentFlights, flightId) }));
        }
        setActiveFlight(flightId ?? null);
        // The flight the user was last in, for a quick action's {flight} and {repo}.
        if (flightId && assistantOf(useBoard.getState().flights)?.id !== flightId) {
          lastFlight.current = flightId;
        }
      });
      setApi(event.api);
    },
    [follow],
  );

  // Save the board as the last layout shortly after it stops changing.
  useEffect(() => {
    if (!api) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sub = api.onDidLayoutChange(() => {
      if (!built.current) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        saveLayouts({ ...useBoard.getState().layouts, last: saveLayout(api) });
      }, SAVE_LAST_DELAY_MS);
    });
    return () => {
      clearTimeout(timer);
      sub.dispose();
    };
  }, [api, saveLayouts]);

  // First flights in: restore the last layout, or build a preset that fits them. Flights that
  // arrive later fill empty tiles, if any (a mission member the Director started, a flight
  // started elsewhere); so does a flight whose pop-out window closed. A flight the board has
  // already seen is left where the user has it, hidden or shown.
  const placed = useRef<ReadonlySet<string>>(new Set());
  // biome-ignore lint/correctness/useExhaustiveDependencies: poppedOut triggers a refill (onBoardOnly reads it from the store)
  useEffect(() => {
    // A phone shows one terminal at a time, the one the user opens: no flight takes a tile by
    // itself, so none holds its terminal's size or counts as looked at.
    if (!api || flights.length === 0 || onPhone) return;
    const onBoard = onBoardOnly(flights);
    if (!built.current) {
      keepAssistantTile(api, () =>
        restoreBoard(api, onBoard, useBoard.getState().layouts.last, false),
      );
      traceUi('board', 'built', {}, { flights: onBoard.length });
      built.current = true;
    } else {
      fillEmptyTiles(api, unplaced(onBoard, placed.current));
    }
    placed.current = new Set(onBoard.map((f) => f.id));
  }, [api, flights, poppedOut]);

  // A preset shows tiles, so it leaves the list view (#253).
  const preset = (p: Preset) => {
    if (!api || !confirmUnsaved('Change the layout')) return;
    traceUi('board', 'preset', {}, { tiles: p });
    keepAssistantTile(api, () =>
      applyPreset(api, p, onBoardOnly(withoutAssistant(useBoard.getState().flights))),
    );
    setListView(false);
  };
  // The preset the board is laid out as now, marked in the Layout control; none for a custom one.
  // A mission view's column and the editor tile are not part of it (#256, #258).
  // Worked out again only when the layout changes, not on every flight push (#294).
  // biome-ignore lint/correctness/useExhaustiveDependencies: layoutTick marks a layout change
  const currentPreset = useMemo(() => {
    const grid = api?.toJSON().grid;
    return grid
      ? presetOfGrid(grid.root as unknown as GridNode, String(grid.orientation), sideTile)
      : null;
  }, [api, layoutTick]);

  const { showView } = side;

  // The flight list hotkey: focus goes to the list's row, once the list shows if it was a rail.
  const focusListPending = useRef(false);
  const focusFlightList = () => {
    if (!(useBoard.getState().layouts.sidebar ?? SIDEBAR_DEFAULT).collapsed) {
      listKeys.focus();
      return;
    }
    focusListPending.current = true;
    toggleSidebar();
  };
  useEffect(() => {
    if (!focusListPending.current || sidebar.collapsed) return;
    focusListPending.current = false;
    listKeys.focus();
  });
  // The first card hotkey (#527): the same, for the first card waiting (a question's, #651).
  const focusCardPending = useRef(false);
  const focusFirstWaiting = () => {
    if (!(useBoard.getState().layouts.sidebar ?? SIDEBAR_DEFAULT).collapsed) {
      focusFirstCard();
      return;
    }
    focusCardPending.current = true;
    toggleSidebar();
  };
  useEffect(() => {
    if (!focusCardPending.current || sidebar.collapsed) return;
    focusCardPending.current = false;
    focusFirstCard();
  });

  // The ask window (docs/SPEC.md, The ask window): flights' questions and the Assistant's asks.
  const questions = useBoard((s) => s.questions);
  const assistantAsks = useBoard((s) => s.assistantAsks);
  const askWindowOn = useBoard((s) => s.settings.askWindow !== false);
  const waiting = useMemo(() => waitingItems(questions, assistantAsks), [questions, assistantAsks]);
  const dialogOpen =
    launchOpen ||
    settingsOpen !== null ||
    switcherOpen ||
    help !== null ||
    feedbackOpen ||
    activityOpen ||
    rememberedOf !== null ||
    handingOff !== null;
  // The view shows the same, so the window stays away while it is open.
  const askWindow = useAskWindow(waiting, askWindowOn, dialogOpen || waitingAt !== null);
  // Everything that waits, for the list's lines and the view (waitingQueue.ts).
  const expiredQuestions = useBoard((s) => s.expiredQuestions);
  const queue = useMemo(
    () =>
      queueItems({
        permissions,
        missions,
        questions,
        asks: assistantAsks,
        permissionsInTile: waitingInTile(expiredPermissions, everyFlight),
        questionsInTile: waitingInTile(expiredQuestions, everyFlight),
      }),
    [
      permissions,
      missions,
      questions,
      assistantAsks,
      expiredPermissions,
      expiredQuestions,
      everyFlight,
    ],
  );
  const openWaiting = (key: string | null) => {
    traceUi('cards', 'waiting view opened', {}, { waiting: queue.length });
    setWaitingAt({ key });
  };
  const closeWaiting = () => {
    traceUi('cards', 'waiting view closed', {}, { waiting: queue.length });
    // What was seen here does not come up again in the ask window.
    askWindow.collapse();
    setWaitingAt(null);
  };

  // Every in-app hotkey's action, for its key and for the command palette (#251).
  const appActions: Partial<Record<HotkeyAction, () => void>> = {
    switcher: () => setSwitcherOpen(true),
    previousFlight: () => {
      if (!api) return;
      const active = api.activePanel;
      const focused = active?.api.component === FLIGHT ? active.id : null;
      const { recentFlights, flights: all } = useBoard.getState();
      const back = previousFlight(recentFlights, all, focused);
      if (!back) return;
      showTiles();
      revealFlight(api, back);
    },
    listView: () => setListView('toggle'),
    launch: () => openLaunch('flights'),
    mission: () => openLaunch('mission'),
    help: () => setHelp({}),
    // The page for devices shows these by its bar at the foot, and has nothing to open them again.
    gitPanel: onPhone ? () => {} : side.toggle,
    filesPanel: () => showView('files'),
    sidebar: onPhone ? () => {} : () => toggleSidebar(),
    flightList: focusFlightList,
    // Waiting on you, and back again. On a phone, the ask window or the first card.
    firstCard: () => {
      if (!onPhone) waitingAt ? closeWaiting() : openWaiting(null);
      else if (!askWindow.reopen()) focusFirstWaiting();
    },
    // The closes waiting on Undo are sent only once the quit is confirmed (onFlushCloses).
    quit: () => window.fd.quit(),
    preset1: () => preset(1),
    preset2: () => preset(2),
    preset4: () => preset(4),
    preset8: () => preset(8),
  };
  useInAppHotkeys(appActions, dialogOpen || askWindow.open);

  const onOpenDiff = useCallback(
    (flightId: string, spec: DiffSpec, title: string) => {
      if (!api) return;
      showTiles();
      openDiff(api, `${flightId}:${JSON.stringify(spec)}`, title, { flightId, spec });
    },
    [api, showTiles],
  );

  const onOpenFile = useCallback(
    (flightId: string, path: string, name: string, line?: number) => {
      if (!api) return;
      showTiles();
      openFile(api, `${flightId}:${path}`, name, { flightId, path });
      // The tab is one per file, so the line goes to it apart from its params (#347).
      if (line !== undefined) {
        // Counted here, not from the store: an applied ask is cleared there.
        useBoard.setState({ fileGoTo: { flightId, path, line, seq: ++goToSeq } });
      }
    },
    [api, showTiles],
  );

  // The same function on every render, so the side panel is not drawn again for another flight's
  // push (#421). The flights are read when it is called.
  const flightsNow = useRef(flights);
  flightsNow.current = flights;
  const onReview = useCallback(
    (flightId: string, which: 'branch' | 'changes') => {
      const f = flightsNow.current.find((x) => x.id === flightId);
      if (api && f) {
        showTiles();
        openReview(
          api,
          flightId,
          which,
          `${flightLabel(f)}: ${which === 'branch' ? 'branch changes' : 'changes'}`,
        );
      }
    },
    [api, showTiles],
  );

  // File links in a tile (#345): a path is a link only when it is one of the flight's own files,
  // by the same list Go to file reads (cached a little while per flight). A relative path is read
  // from the flight's own folder, which can be a subfolder of its repo (#450).
  const fileLists = useRef(new Map<string, { at: number; list: Promise<FileLinkList | null> }>());
  useEffect(() => {
    useBoard.setState({
      fileLink: async (flightId, path) => {
        const cached = fileLists.current.get(flightId);
        const fresh = cached && Date.now() - cached.at < 30_000 ? cached : null;
        const list =
          fresh?.list ??
          git.fileNames(flightId).then(
            (names) =>
              fileLinkList(
                names.root,
                names.paths,
                useBoard.getState().flights.find((f) => f.id === flightId)?.cwd,
              ),
            () => null,
          );
        if (!fresh) fileLists.current.set(flightId, { at: Date.now(), list });
        const known = await list;
        return known ? fileLinkTarget(known, path) : null;
      },
      openFileAt: (flightId, path, line) =>
        onOpenFile(flightId, path, path.slice(path.lastIndexOf('/') + 1), line),
    });
  }, [git, onOpenFile]);

  // Its argument is never optional: a button given this as its onClick would send its click event as
  // the conversation, and now does not compile (#703).
  const onAddFlight = async (conversation: PastConversation | null) => {
    setAddError(null);
    try {
      const flight = await addFlight(conversation ?? undefined);
      if (flight) onFlightStarted(flight);
    } catch (err) {
      setAddError(errorText(err));
    }
  };

  const onFlightStarted = (flight: FlightInfo) => {
    // Before the board is first built, the flight list push builds it with this flight in it.
    if (api && built.current && !onPhone) showFlight(api, flight);
  };

  // A launch lays the board out with just its flights, in the smallest preset that fits them.
  // Other flights stay in the list.
  const onLaunched = (started: FlightInfo[]) => {
    setListView(false);
    // On a phone the new flights are in the list; a tap opens one.
    if (!api || started.length === 0 || onPhone) return;
    // Declining keeps the board as it is; the new flights still fill any empty tiles.
    if (!confirmUnsaved('Change the layout')) {
      fillEmptyTiles(api, onBoardOnly(started));
      return;
    }
    // applyPreset clears the board itself, keeping any mission view open.
    applyPreset(api, initialPreset(started.length), started);
    built.current = true;
  };

  // Approving a mission's plan makes room on the board for the Director and its crew; each member
  // takes an empty tile as it starts (the effect above).
  const approvePlan = async (missionId: string, plan: MissionPlan) => {
    await actions.approvePlan(missionId, plan);
    const state = useBoard.getState();
    const mission = state.missions.find((m) => m.id === missionId);
    const director = state.flights.find((f) => f.id === mission?.directorId);
    // A paired device shows one terminal at a time: the crew is in its list.
    if (!api || !mission?.plan || !director || onPhone) return;
    const members = mission.plan.members.length;
    if (layOutApprovedPlan(api, director, members, () => confirmUnsaved('Change the layout'))) {
      built.current = true;
    }
  };

  // The mission view's actions (step 5). One stable object, reading the latest handlers, so a
  // mission tile does not read its log again on every render.
  const latestMission = useRef({
    approvePlan,
    api,
    resume: (_: FlightInfo) => {},
    openLaunch: (_: 'flights' | 'mission') => {},
  });
  const missionActions = useMemo<MissionActions>(
    () => ({
      loadLog: async (id) => {
        // Lines written while the log is being read are kept from now on, then merged in.
        useBoard.setState((s) => ({
          missionLogs: { ...s.missionLogs, [id]: s.missionLogs[id] ?? [] },
        }));
        const entries = await launches.missionLog(id);
        useBoard.setState((s) => ({
          missionLogs: { ...s.missionLogs, [id]: mergeLog(entries, s.missionLogs[id]) },
        }));
      },
      approvePlan: (id, plan) => latestMission.current.approvePlan(id, plan),
      changePlan: (id, text) => actions.changePlan(id, text),
      answerPermission: (id, cardId, answer) => actions.answerPermission(id, cardId, answer),
      showFlight: (flightId) => {
        const flight = useBoard.getState().flights.find((f) => f.id === flightId);
        if (!flight) return;
        setListView(false);
        revealFlight(latestMission.current.api, flight);
      },
      abandon: (id) => actions.abandonMission(id),
      // Removing a mission from history stays at the PC (#444).
      // So do pausing and resuming one (#510).
      ...(onPhone
        ? {}
        : {
            forget: (id: string) => actions.forgetMission(id),
            pause: (id: string, paused: boolean) => actions.pauseMission(id, paused),
          }),
      resumeFlight: (flight) => latestMission.current.resume(flight),
      again: (id) => {
        launches.missionAgain(id).then(
          (request) => {
            setLaunchMission(request);
            latestMission.current.openLaunch('mission');
          },
          (err: unknown) => setAddError(`Could not read that mission: ${errorText(err)}`),
        );
      },
    }),
    [actions, launches, setListView],
  );
  const openMissionView = (id: string, name: string) => {
    setListView(false);
    if (api) openMission(api, id, name);
    if (onPhone) showPhoneTerminal(api);
  };
  // A plan that is ready is reviewed in the mission view, which opens by itself once per plan,
  // without taking the keyboard from what the user is in (#255).
  const shownPlans = useRef(new Set<string>());
  useEffect(() => {
    if (!api) return;
    for (const m of missions) {
      if (m.phase !== 'approval') shownPlans.current.delete(m.id);
      else if (!shownPlans.current.has(m.id)) {
        shownPlans.current.add(m.id);
        openMission(api, m.id, m.name, { inactive: true });
      }
    }
  }, [api, missions]);

  // What a row's action could not do is said at the foot of the flight list, until dismissed.
  const failed = (what: string) => (err: unknown) =>
    setListError(`Could not ${what}: ${errorText(err)}`);

  // The row has asked already (FlightRow, #207); only uncommitted changes ask again, in a dialog.
  const onRemoveWorktree = (flight: FlightInfo) => {
    const wt = flight.worktree;
    if (!wt) return;
    removeWorktreeAsked(wt, (force) => launches.removeWorktree(flight.id, force)).catch(
      failed('remove the worktree'),
    );
  };

  // Stop ends Claude mid-turn if it is working, so the row asks first. The flight stays resumable.
  const onStop = (flight: FlightInfo) => {
    actions.stop(flight.id).catch(failed('stop the flight'));
  };

  // Resume an exited flight in place: the new flight takes the old one's tile.
  // Flights with a Resume or Start again request on its way, so a second click starts nothing.
  const replacing = useRef(new Set<string>());
  const replaceExited = (
    flight: FlightInfo,
    start: (id: string, moved: boolean) => Promise<FlightInfo>,
    what: string,
  ) => {
    if (replacing.current.has(flight.id) || !confirmMoved(flight)) return;
    replacing.current.add(flight.id);
    start(flight.id, flight.moved !== undefined)
      .then((next) => {
        if (api) replaceFlightPanel(api, flight.id, next);
        // The new flight keeps the place the old one was dragged to in the list.
        const { layouts } = useBoard.getState();
        const flightOrder = replacedInOrder(layouts.flightOrder, flight.id, next.id);
        if (flightOrder) patchLayouts({ flightOrder });
      }, failed(what))
      .finally(() => replacing.current.delete(flight.id));
  };
  const onResumeExited = (flight: FlightInfo) =>
    replaceExited(flight, actions.resume, 'resume the flight');
  latestMission.current = { approvePlan, api, resume: onResumeExited, openLaunch };
  // Start an exited flight with no conversation again in place, as resume does.
  const onRestartExited = (flight: FlightInfo) =>
    replaceExited(flight, actions.restart, 'start the flight again');

  // Sign in to Claude Code (docs/SPEC.md, Signing in): its own sign-in runs in a tile, from the
  // sidebar foot, Settings, the empty board, or a row whose turn failed for want of one.
  useEffect(() => {
    useBoard.setState({
      openSignIn: () => {
        actions.signIn().then(
          (flight) => {
            setListView(false);
            revealFlight(latestMission.current.api, flight);
          },
          (err: unknown) => setListError(`Could not open the sign-in: ${errorText(err)}`),
        );
      },
      continueFlight: (flightId, at) => {
        actions
          .continueAt(flightId, at)
          .catch((err: unknown) =>
            setListError(`Could not schedule the continue: ${errorText(err)}`),
          );
      },
      sleepFlight: (flightId) => {
        actions.sleep(flightId).catch((err: unknown) => setListError(errorText(err)));
      },
      cancelQueued: (flightId) => {
        actions
          .cancelQueued(flightId)
          .catch((err: unknown) =>
            setListError(`Could not cancel the queued prompt: ${errorText(err)}`),
          );
      },
    });
  }, [actions, setListView]);

  // The Assistant (docs/SPEC.md, Assistant): its row, its panel, its dot on the rail, its hotkey,
  // and its quick actions, as one object (useAssistantBoard.ts, #424).
  const assistant = useAssistantBoard({
    api,
    client,
    actions,
    lastFlight,
    leaveList: showTiles,
    onError: setListError,
    failed,
  });

  // Close with Undo and Stop and close (useCloseWithUndo.ts, #207, #247), and Clear exited, Clear
  // finished, and Close mission on top of them (useListClear.ts).
  const clear = useListClear({
    api,
    actions,
    flights,
    list: listKeys.list,
    focusList: listKeys.focus,
    onError: setListError,
  });
  const { closeAll, stopAndClose, finishedFlights, exited, setAskingFinished, clearExited } = clear;
  const onCloseFlight = (flight: FlightInfo) => closeAll([flight]);
  const onStopClose = (flight: FlightInfo) => stopAndClose([flight]);

  // The row actions, given once to every row and the list view: one object that never changes,
  // calling the latest handlers, so a row has no new props on each render (#304).
  const latestRow = useRef<RowHandlers | null>(null);
  latestRow.current = {
    onRemoveWorktree,
    onStop,
    onStopClose,
    onPlace: startPlacing,
    onSaveAsLaunch: (flight) => saveFlightsAsLaunch([flight]),
    onHandOff: setHandingOff,
    onMove: setMoving,
    onShowPr: (flight) => {
      side.showGit(flight.id);
      useBoard.setState({
        prShown: flight.id,
        ...(onPhone ? { phoneView: 'panel' as const } : {}),
      });
    },
    onRemembered: setRememberedOf,
    onResume: onResumeExited,
    onRestart: onRestartExited,
    onClose: onCloseFlight,
  };
  const rowHandlers = useMemo<RowHandlers>(() => {
    const call =
      (name: keyof RowHandlers) =>
      (flight: FlightInfo): void =>
        latestRow.current?.[name](flight);
    return {
      onRemoveWorktree: call('onRemoveWorktree'),
      onStop: call('onStop'),
      onStopClose: call('onStopClose'),
      onPlace: call('onPlace'),
      onSaveAsLaunch: call('onSaveAsLaunch'),
      onHandOff: call('onHandOff'),
      onMove: call('onMove'),
      onShowPr: call('onShowPr'),
      onRemembered: call('onRemembered'),
      onResume: call('onResume'),
      onRestart: call('onRestart'),
      onClose: call('onClose'),
    };
  }, []);
  // Stopped on the usage limit with a known reset time, and nothing scheduled yet (#363).
  // Those a usage limit stopped that can be continued at their reset: now, once it has passed;
  // one further off than the daemon takes is left to its own Continue at... (#451).
  const limited = flights.filter(
    (f) =>
      !f.exit &&
      f.limit?.resetAt !== undefined &&
      f.continueAt === undefined &&
      continueAtReset(f.limit.resetAt, Date.now()) !== null,
  );

  const [overlapsOf] = useState(overlapsMemo);
  // Files two members of one constellation both edited (docs/SPEC.md, Constellation, step 2).
  const overlaps = overlapsOf(flights);
  const nameOf = (id: string) => {
    const f = flights.find((x) => x.id === id);
    return f ? flightLabel(f) : id;
  };
  // A row's select and drag, as functions that never change, so a memoized row is not drawn
  // again for them (#294); they call the latest selection and reorder.
  const latestList = useRef({ selection, reorder });
  latestList.current = { selection, reorder };
  const onSelectRow = useCallback(
    (flight: FlightInfo, how: SelectHow) => latestList.current.selection.select(flight.id, how),
    [],
  );
  const onDragRow = useCallback(
    (flightId: string | null) => latestList.current.reorder.onDrag(flightId),
    [],
  );
  const flightRow = (f: FlightInfo) => (
    <MemoFlightRow
      key={f.id}
      placement={tilePlacement(api, f.id)}
      flight={f}
      api={api}
      client={client}
      rowKey={flightRowKey(f.id)}
      selected={selection.has(f.id)}
      onSelect={onSelectRow}
      onDrag={onDragRow}
      dropLine={reorder.lineOn(f.id)}
      tabStop={listKeys.tabStop === flightRowKey(f.id)}
      overlap={overlapNote(overlapsBesideConflicts(overlaps.get(f.id), f), nameOf)}
      conflict={conflictNote(f, nameOf)}
    />
  );
  // The command palette (">" in the switcher, #251): the app's hotkey actions with their keys, a
  // few more, and each listed flight's own actions, which run on its row so they ask the same.
  const runOnRow = (flight: FlightInfo, action: FlightActionId) => {
    if (sidebar.collapsed) toggleSidebar();
    useBoard.setState({ rowRequest: { flightId: flight.id, action } });
  };
  // Built only while the switcher is open, not on every render (#294) (commands.ts).
  const buildPalette = (): Command[] => {
    const state = useBoard.getState();
    return paletteCommands({
      onPhone,
      appActions,
      hotkeys,
      assistant,
      quickActions: quickActions(state.settings),
      openSettings,
      openFeedback: () => setFeedbackOpen(true),
      openActivity: () => setActivityOpen(true),
      // Its folder comes from the PC's own picker, which a phone does not have.
      continuePast: onPhone ? undefined : () => void onAddFlight('pick'),
      finished: finishedFlights.length,
      askFinished: () => setAskingFinished(true),
      exited: exited.length,
      clearExited,
      limited: limited.length,
      continueLimited: () => {
        const now = Date.now();
        for (const f of limited) {
          const at = continueAtReset(f.limit?.resetAt as number, now);
          if (at !== null) useBoard.getState().continueFlight(f.id, at);
        }
      },
      listed: rowFlights(rows).flatMap((id) => flights.find((f) => f.id === id) ?? []),
      missions,
      poppedOut,
      runOnRow,
      assistantDriving: state.assistantDriving,
    });
  };
  // The selection bar's actions, each for the selected flights it is valid for.
  const runBulk = (id: Exclude<BulkId, 'prompt'>, targets: FlightInfo[]) => {
    if (id === 'stop') {
      for (const f of targets) actions.stop(f.id).catch(failed(`stop ${flightLabel(f)}`));
    } else if (id === 'stopClose') {
      stopAndClose(targets);
    } else if (id === 'close') {
      closeAll(targets);
      // Its button goes with the flights, and the bar may too: focus moves to the list.
      listKeys.focus();
    } else if (id === 'sleep') {
      for (const f of targets) actions.sleep(f.id).catch(failed(`put ${flightLabel(f)} to sleep`));
    } else if (id === 'mute' || id === 'unmute') {
      for (const f of targets) client.setMuted(f.id, id === 'mute');
    } else if (id === 'saveAsLaunch') {
      // Save as launch... (#443): Launch opens filled in with them, through its own checks.
      saveFlightsAsLaunch(targets);
    } else if (api && confirmUnsaved('Change the layout')) {
      // Show: the board is laid out with just these flights, as a launch lays out its own. A
      // preset places live flights only, so the ended ones take the tiles it left empty.
      setListView(false);
      applyPreset(api, initialPreset(targets.length), targets);
      showInEmptyTiles(api, targets);
      built.current = true;
    }
  };
  const toggleMission = (missionId: string) => {
    const state = useBoard.getState();
    const mission = state.missions.find((m) => m.id === missionId);
    if (!mission) return;
    patchLayouts({
      missionsCollapsed: toggleMissionCollapsed(
        state.layouts.missionsCollapsed,
        mission,
        state.missionsKnown ? state.missions.map((m) => m.id) : null,
      ),
    });
  };

  // Resume all previous flights, then lay the board out again with every one of them, so each
  // goes back to its own tile (layouts match flights by folder). Without this, flights arriving
  // one by one would fill tiles in arrival order.
  const resumeAll = async () => {
    // A flight whose folder is gone cannot start; its row says so and stays to be dismissed.
    // One whose work was moved to another computer is resumed on its own, after its question.
    const records = useBoard.getState().resumable.filter((r) => !r.folderGone && !r.moved);
    // One flight failing to start must not stop the others from being laid out.
    const results = await Promise.allSettled(records.map((r) => resume.one(r.id)));
    const created = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    const failure = results.find((r) => r.status === 'rejected');
    if (!api) {
      if (failure) throw failure.reason;
      return;
    }
    const known = new Set(useBoard.getState().flights.map((f) => f.id));
    const all = onBoardOnly([
      ...withoutAssistant(useBoard.getState().flights),
      ...created.filter((f) => !known.has(f.id)),
    ]);
    if (built.current && !confirmUnsaved('Change the layout'))
      fillEmptyTiles(api, onBoardOnly(created));
    else {
      keepAssistantTile(api, () =>
        restoreBoard(api, all, useBoard.getState().layouts.last, built.current),
      );
    }
    built.current = true;
    if (failure) throw failure.reason;
  };

  const resumeOne = async (id: string) => {
    const record = useBoard.getState().resumable.find((r) => r.id === id);
    if (record && !confirmMoved(record)) return;
    const flight = await resume.one(id, record?.moved !== undefined);
    // Before the board is first built, the flight list push builds it with this flight in it.
    if (api && built.current) revealFlight(api, flight);
  };

  const onDidDrop = useCallback(
    (event: DockviewDidDropEvent) => {
      const native = event.nativeEvent;
      const id =
        native instanceof DragEvent ? native.dataTransfer?.getData(FLIGHT_MIME) : undefined;
      const flight = useBoard.getState().flights.find((f) => f.id === id);
      if (flight) revealFlight(api, flight, { group: event.group, position: event.position });
    },
    [api],
  );

  const phoneView = useBoard((s) => s.phoneView);
  useAssistantStart();
  const resumeCard = (
    <ResumeBanner
      onResumeAll={resumeAll}
      onResume={resumeOne}
      onDismiss={resume.dismiss}
      onDismissOne={resume.dismissOne}
    />
  );

  return (
    <ClientContext.Provider value={client}>
      <SaveSectionSizeContext.Provider value={saveSectionSize}>
        <GitContext.Provider value={git}>
          {/* On a phone a tile exists only while the Terminal screen shows: off it, it neither
              holds the flight's terminal nor marks the flight as seen. */}
          <BoardHiddenContext.Provider value={boardHidden || (onPhone && !phoneTiles)}>
            <OpenFileContext.Provider value={onOpenFile}>
              <MissionContext.Provider value={missionActions}>
                <RowHandlersContext.Provider value={rowHandlers}>
                  {/* While a flight's row is dragged, every tile is marked as a place to drop it. */}
                  <div
                    className={`board ${reorder.dragged === null ? '' : 'dragging-flight'}${onPhone ? ` phone-${phoneView}` : ''}`}
                  >
                    {/* Always there, so a screen reader hears a flight that newly needs you (#441). */}
                    <div className="sr-only" role="status">
                      {heard}
                    </div>
                    {sidebar.collapsed && (
                      <aside className="flight-rail" aria-label="Flights">
                        <button
                          type="button"
                          className="sidebar-collapse"
                          ref={sidebarToggleRef}
                          aria-label="Show the flight list"
                          title={`Show the flight list (${hotkeys.sidebar})`}
                          onClick={() => toggleSidebar(true)}
                        >
                          &raquo;
                        </button>
                        <FlightRail
                          flights={listOrder(flights, flightOrder)}
                          onShow={(flight) => {
                            setListView(false);
                            revealFlight(api, flight);
                          }}
                          permissions={queue.length}
                          onShowWaiting={() => openWaiting(null)}
                          assistant={assistant.rail}
                        />
                      </aside>
                    )}
                    {/* Collapsed, the list is only hidden, so a rename or an open section is kept. */}
                    <FlightListAside
                      resumeCard={onPhone ? resumeCard : null}
                      api={api}
                      actions={actions}
                      launches={launches}
                      assistant={assistant}
                      hotkeys={hotkeys}
                      size={sidebarSize}
                      starts={{
                        openLaunch,
                        onAddFlight: () => void onAddFlight(null),
                        addError,
                        launchOpen,
                        onLaunched,
                        onFlightStarted,
                        setLaunchFolder,
                      }}
                      rows={{
                        listKeys,
                        reorder,
                        chosen,
                        clearSelection,
                        flightRow,
                        runBulk,
                        listError,
                        setListError,
                      }}
                      missionList={{
                        missions,
                        openMissionView,
                        missionGroup,
                        overlaps,
                        toggleMission,
                      }}
                      foot={{
                        listView: listView && !waitingAt,
                        setListView,
                        currentPreset,
                        preset,
                        side,
                        saveLayouts,
                        setSettingsOpen: openSettings,
                        setHelp,
                        openActivity: () => setActivityOpen(true),
                      }}
                      waiting={{
                        items: queue,
                        open: waitingAt !== null,
                        onOpen: openWaiting,
                        onClose: closeWaiting,
                      }}
                      inTile={inTile}
                      missionActions={missionActions}
                      patchLayouts={patchLayouts}
                      flights={flights}
                      list={flightList}
                      endedOpen={endedOpen}
                      clear={clear}
                      poppedOut={poppedOut}
                    />
                    <div className="main">
                      <MovedCutOff api={actions} />
                      <BoardNotices
                        onReconnect={onReconnect}
                        onAssistantNoted={() => patchLayouts({ assistantNoted: true })}
                        onSettings={() => openSettings('assistant')}
                        onAssistantLevel={assistant.setLevel}
                        onStopAssistant={assistant.onStop}
                      />
                      {!onPhone && !waitingAt && resumeCard}
                      {waitingAt && (
                        <Suspense fallback={null}>
                          <WaitingView
                            items={queue}
                            start={waitingAt.key}
                            back={listView ? 'the list' : 'the tiles'}
                            hotkey={hotkeys.firstCard}
                            answers={{
                              permission: (missionId, cardId, answer) =>
                                missionId === null
                                  ? actions.answerFlightPermission(cardId, answer)
                                  : actions.answerPermission(missionId, cardId, answer),
                              question: actions.answerQuestion,
                              ask: assistant.onAnswerAsk,
                            }}
                            readDid={actions.did}
                            onShow={missionActions.showFlight}
                            onClose={closeWaiting}
                          />
                        </Suspense>
                      )}
                      {listView && (
                        <div className={waitingAt ? 'dock-hidden' : 'list-under'}>
                          <ListView
                            api={api}
                            client={client}
                            onPrompt={actions.prompt}
                            assistant={assistant}
                            onOpen={(flight) => {
                              setListView(false);
                              revealFlight(api, flight);
                            }}
                          />
                        </div>
                      )}
                      <StartContext.Provider
                        value={{
                          addFlight: () => void onAddFlight(null),
                          continuePast: () => void onAddFlight('pick'),
                          launch: () => openLaunch('flights'),
                          mission: () => openLaunch('mission'),
                          openMoved: () => setOpeningMoved(true),
                        }}
                      >
                        <PromptContext.Provider value={actions.prompt}>
                          <TilesCoveredContext.Provider value={listView || waitingAt !== null}>
                            {/* Dockview does not put className on its outer element, so a wrapper sizes and hides it. */}
                            <div className={`dock ${listView || waitingAt ? 'dock-hidden' : ''}`}>
                              <DockviewReact
                                theme={TILE_THEME}
                                components={components}
                                defaultTabComponent={FlightTab}
                                rightHeaderActionsComponent={TileStatus}
                                watermarkComponent={Watermark}
                                onReady={onReady}
                                onDidDrop={onDidDrop}
                              />
                            </div>
                          </TilesCoveredContext.Provider>
                        </PromptContext.Provider>
                      </StartContext.Provider>
                      {onPhone && (
                        <PhoneKeys
                          client={client}
                          flightId={
                            everyFlight.find((f) => f.id === activeFlight && !f.exit)?.id ?? null
                          }
                        />
                      )}
                      {placing && api && !listView && (
                        <TilePicker
                          api={api}
                          flight={placing}
                          onPick={(group) => {
                            placeFlight(api, placing, group);
                            setPlacing(null);
                          }}
                          onCancel={() => setPlacing(null)}
                        />
                      )}
                    </div>
                    {side.shown && (
                      <SidePanel
                        state={side.state}
                        onChange={side.setState}
                        flightId={side.flightId}
                        pinned={side.pinned}
                        onPin={side.pin}
                        git={git}
                        onOpenDiff={onOpenDiff}
                        onReview={onReview}
                        onOpenFile={onOpenFile}
                      />
                    )}
                  </div>
                  {onPhone && (
                    <PhoneNav
                      needsYou={permissions.length + questions.length + assistant.asks.length}
                      onTerminal={() => {
                        // With no terminal open yet, the flight that needs you most.
                        if (api?.activePanel) return;
                        const first = railOrder(listOrder(flights, flightOrder)).find(
                          (f) => !f.exit,
                        );
                        if (first) revealFlight(api, first);
                      }}
                      onPanel={() => {
                        if (!side.state.open) side.setState({ ...side.state, open: true });
                      }}
                    />
                  )}
                  <Suspense fallback={null}>
                    {launchOpen && (
                      <LaunchDialog
                        onSaveSettings={saveSettings}
                        onHelp={(topic) => setHelp({ topic })}
                        onOpenMoved={() => setOpeningMoved(true)}
                        launches={launches}
                        initialFolder={launchFolder}
                        initialFlights={launchFlights}
                        initialKind={launchKind}
                        initialMission={launchMission}
                        onLaunched={onLaunched}
                        onClose={() => {
                          setLaunchOpen(false);
                          setLaunchFolder(null);
                          setLaunchMission(null);
                          setLaunchFlights(null);
                        }}
                      />
                    )}
                    {settingsOpen !== null && (
                      <SettingsDialog
                        launches={launches}
                        initialPage={settingsOpen.page}
                        initialSetting={settingsOpen.setting}
                        onPage={(settingsPage) => {
                          if (useBoard.getState().layouts.settingsPage !== settingsPage) {
                            patchLayouts({ settingsPage });
                          }
                        }}
                        onSaveSettings={saveSettings}
                        readAssistantLog={actions.assistantLog}
                        phone={actions.phone}
                        apps={actions.apps}
                        onAssistantLevel={assistant.setLevel}
                        onRestartAssistant={actions.restartAssistant}
                        onClose={() => setSettings(null)}
                        onHelp={() => {
                          setSettings(null);
                          setHelp({});
                        }}
                      />
                    )}
                    {help && <HelpDialog topic={help.topic} onClose={() => setHelp(null)} />}
                  </Suspense>
                  {rememberedOf && (
                    <RememberedDialog
                      flight={rememberedOf}
                      forget={actions.forgetRemembered}
                      onClose={() => setRememberedOf(null)}
                    />
                  )}
                  {handingOff && (
                    <HandoffDialog
                      flight={handingOff}
                      draft={actions.handoffDraft}
                      start={actions.handOff}
                      onStarted={(flight) => {
                        setHandingOff(null);
                        setListView(false);
                        // Stopped for it, the old one gives up its tile, as on a resume.
                        const old = useBoard.getState().flights.find((f) => f.id === handingOff.id);
                        if (api && old?.exit && api.getPanel(old.id)) {
                          replaceFlightPanel(api, old.id, flight);
                        } else revealFlight(api, flight);
                      }}
                      onClose={() => setHandingOff(null)}
                    />
                  )}
                  <Suspense fallback={null}>
                    {moving && (
                      <MoveDialog flight={moving} api={actions} onClose={() => setMoving(null)} />
                    )}
                    {openingMoved && (
                      <MovedDialog
                        api={actions}
                        recent={async () => (await launches.recent()).map((r) => r.path)}
                        onStarted={(flight) => {
                          setOpeningMoved(false);
                          setLaunchOpen(false);
                          setListView(false);
                          revealFlight(api, flight);
                        }}
                        onClose={() => setOpeningMoved(false)}
                      />
                    )}
                  </Suspense>
                  {activityOpen && (
                    <ActivityDialog
                      read={actions.activity}
                      onFlight={(flight) => {
                        setActivityOpen(false);
                        setListView(false);
                        revealFlight(api, flight);
                      }}
                      onMission={(id, name) => {
                        setActivityOpen(false);
                        openMissionView(id, name);
                      }}
                      onClose={() => setActivityOpen(false)}
                    />
                  )}
                  {feedbackOpen && (
                    <FeedbackDialog
                      view={waitingAt ? 'waiting on you' : listView ? 'list view' : 'board'}
                      onClose={() => setFeedbackOpen(false)}
                    />
                  )}
                  {switcherOpen && (
                    <Switcher
                      commands={buildPalette()}
                      onClose={() => setSwitcherOpen(false)}
                      onPick={(flight) => {
                        setListView(false);
                        revealFlight(api, flight);
                      }}
                      onSearch={actions.search}
                      onFind={(flight, query) => {
                        setListView(false);
                        revealFlight(api, flight);
                        useBoard.setState({ findRequest: { flightId: flight.id, query } });
                      }}
                    />
                  )}
                  {askWindow.open && (
                    <AskWindow
                      items={waiting}
                      onAnswerQuestion={actions.answerQuestion}
                      onAnswerAsk={assistant.onAnswerAsk}
                      onShow={missionActions.showFlight}
                      onCollapse={askWindow.collapse}
                    />
                  )}
                </RowHandlersContext.Provider>
              </MissionContext.Provider>
            </OpenFileContext.Provider>
          </BoardHiddenContext.Provider>
        </GitContext.Provider>
      </SaveSectionSizeContext.Provider>
    </ClientContext.Provider>
  );
}
