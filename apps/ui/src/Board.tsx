import {
  assistantEnabled,
  type CreateMissionRequest,
  type DiffSpec,
  errorText,
  type FlightInfo,
  fillQuickAction,
  HOTKEY_LABELS,
  type HotkeyAction,
  type LayoutsState,
  type MissionPlan,
  overlapsMemo,
  type QuickAction,
  quickActions,
  resolveHotkeys,
  type SectionKey,
  type Settings,
  type SidebarState,
} from '@fd/shared';
import {
  type DockviewApi,
  type DockviewDidDropEvent,
  DockviewReact,
  type DockviewReadyEvent,
  themeDark,
} from 'dockview-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type AssistantInList, AssistantListPanel } from './AssistantListPanel';
import { AssistantRow } from './AssistantRow';
import { assistantOf, assistantRowState, withoutAssistant } from './assistant';
import { BoardNotices } from './BoardNotices';
import { BulkBar } from './BulkBar';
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
import { ConstellationHead } from './ConstellationHead';
import type { DaemonClient } from './client';
import type { Command } from './commands';
import {
  conflictNote,
  mergeLog,
  missionCollapsed,
  missionFlightsToClose,
  overlapNote,
  overlapsBesideConflicts,
  pastMissions,
  toggleMissionCollapsed,
} from './constellation';
import type { FlightActions, LaunchApi } from './daemon';
import {
  applyPreset,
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
import { FlightListHead, useHeldBuckets } from './FlightListHead';
import { ListClear, SidebarFoot, SidebarPermissions, SidebarTop } from './FlightListSidebar';
import { continueAtReset, MemoFlightRow, type RowHandlers, tilePlacement } from './FlightRow';
import {
  arrangeFlights,
  ENDED_ROW,
  type FlightBucket,
  flightRowKey,
  isFiltered,
  type ListChoice,
  listRows,
  missionOfRow,
  missionRowKey,
} from './flightList';
import { listOrder, movedOrder, replacedInOrder } from './flightOrder';
import type { GitApi } from './GitPanel';
import { HelpDialog, type HelpTopic } from './HelpDialog';
import { LaunchDialog } from './LaunchDialog';
import { ListFoot } from './ListFoot';
import { ListView } from './ListView';
import {
  flightLabel,
  type GridNode,
  initialPreset,
  type Preset,
  presetOfGrid,
  railOrder,
  sidebarWidth,
  unplaced,
} from './layout';
import { useListKeys } from './listKeys';
import { useListReorder } from './listReorder';
import { MissionHistory } from './MissionHistory';
import type { MissionActions } from './MissionPanel';
import { focusFirstCard } from './PermissionCards';
import { PhoneKeys, PhoneNav } from './PhoneNav';
import { acceptsFlight, components, FlightTab, TileStatus, Watermark } from './panels';
import { onPhone } from './phone';
import { RecentFolders } from './RecentFolders';
import { ResumeBanner } from './ResumeBanner';
import { restoreBoard, saveLayout } from './restore';
import { layOutApprovedPlan, onBoardOnly, popOut, revealFlight, showPhoneTerminal } from './reveal';
import { type FlightActionId, finished, flightActionGroups } from './rowActions';
import { SavedLaunches } from './SavedLaunches';
import { SaveSectionSizeContext, SectionResize, useSectionSize } from './SectionResize';
import { SettingsDialog, type SettingsPage } from './SettingsDialog';
import { FlightRail, SIDEBAR_DEFAULT, SidebarResize } from './Sidebar';
import { SidebarScroll } from './SidebarScroll';
import { SidePanel, useWindowWidth } from './SidePanel';
import { Switcher } from './Switcher';
import { type BulkId, rowFlights } from './selection';
import { confirmUnsaved, useBoard } from './store';
import { TilePicker } from './TilePicker';
import { type FileLinkList, fileLinkList, fileLinkTarget } from './terminalKeys';
import { traceUi } from './uiTrace';
import { useCloseWithUndo } from './useCloseWithUndo';
import { type SelectHow, useSelection } from './useSelection';
import { useSidePanel } from './useSidePanel';
import { removeWorktreeAsked } from './worktreeRemoval';

const SAVE_LAST_DELAY_MS = 500;

/** dockview's dark theme with gaps between tiles, matching --tile-gap in styles/base.css. */
const TILE_THEME = { ...themeDark, gap: 6 };

/** Resume calls, bound to the daemon connection by the app. */
export interface Resume {
  one(id: string): Promise<FlightInfo>;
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
  addFlight: () => Promise<FlightInfo | null>;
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
  const sections = useSectionSize<HTMLDivElement>('sidebarSections', saveSectionSize);
  // The Assistant is not one of the user's flights: it has a pinned row of its own, and the list
  // and everything that acts on several flights leave it out (docs/SPEC.md, Assistant).
  const everyFlight = useBoard((s) => s.flights);
  const assistant = assistantOf(everyFlight);
  const flights = useMemo(() => withoutAssistant(everyFlight), [everyFlight]);
  const assistantOn = useBoard((s) => assistantEnabled(s.settings));
  // The level the daemon holds, never the one in the settings.
  const assistantFull = useBoard((s) => s.assistantLevel.level === 'full');
  const signedOut = useBoard((s) => s.signIn.known && !s.signIn.loggedIn);
  const hotkeys = resolveHotkeys(useBoard((s) => s.settings));
  const poppedOut = useBoard((s) => s.poppedOut);
  const _update = useBoard((s) => s.update);
  const recentOpen = useBoard((s) => s.layouts.recentOpen ?? true);
  const savedLaunchesOpen = useBoard((s) => s.layouts.savedLaunchesOpen ?? true);
  const missionHistoryOpen = useBoard((s) => s.layouts.missionHistoryOpen ?? false);
  const sidebar = useBoard((s) => s.layouts.sidebar ?? SIDEBAR_DEFAULT);
  const missions = useBoard((s) => s.missions);
  const permissions = useBoard((s) => s.permissions);
  const expiredPermissions = useBoard((s) => s.expiredPermissions);
  const inTile = waitingInTile(expiredPermissions, everyFlight);
  const missionsCollapsed = useBoard((s) => s.layouts.missionsCollapsed);
  // The flight list's sort is remembered; its filters last until they are cleared (#203).
  const flightSort = useBoard((s) => s.layouts.flightSort ?? 'start');
  const endedOpen = useBoard((s) => s.layouts.endedOpen ?? true);
  const [statusFilter, setStatusFilter] = useState<FlightBucket | null>(null);
  const [flightQuery, setFlightQuery] = useState('');
  const [pointerInList, setPointerInList] = useState(false);
  const listChoice: ListChoice = { sort: flightSort, query: flightQuery, status: statusFilter };
  const listFiltered = isFiltered(listChoice);
  // The order the rows were dragged into, used while the list is sorted by start (#208).
  const flightOrder = useBoard((s) => s.layouts.flightOrder);
  const listing = arrangeFlights(
    flights,
    listChoice,
    useHeldBuckets(flights, pointerInList, `${flightSort}\n${statusFilter}\n${flightQuery}`),
    flightOrder,
    new Set(missions.filter((m) => m.phase === 'approval').map((m) => m.id)),
  );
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
  // The saved width may come from a wider window; what shows is the width that fits this one.
  const sidebarFitted = sidebarWidth(sidebar.width, useWindowWidth());
  // The width a drag of the sidebar's edge is at, until it ends and is saved.
  const [sidebarDrag, setSidebarDrag] = useState<number | null>(null);

  const [api, setApi] = useState<DockviewApi | null>(null);
  // Settings, open on a page (the palette's Change hotkeys opens it on Hotkeys), or closed.
  const [settingsOpen, setSettingsOpen] = useState<SettingsPage | null>(null);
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
  const [listView, setListView] = useState(false);
  // Show in tile...: the flight waiting for the user to pick its tile (#260).
  const [placing, setPlacing] = useState<FlightInfo | null>(null);
  const startPlacing = (flight: FlightInfo) => {
    setListView(false);
    setPlacing(flight);
  };
  const boardHidden = useBoardHidden();
  const [addError, setAddError] = useState<string | null>(null);
  // The Undo line after a Close, and what a row's action could not do (ListFoot, #207).
  const undo = useBoard((s) => s.undo);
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
  const showTiles = useCallback(() => setListView(false), []);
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
        if (flightId) follow(flightId);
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

  const setSidebar = (next: SidebarState) => patchLayouts({ sidebar: next });
  // A click on the collapse or show button moves focus to the button that takes its place; the
  // hotkey leaves focus where it is (a terminal, usually).
  const refocusSidebarToggle = useRef(false);
  const toggleSidebar = (refocus = false) => {
    const current = useBoard.getState().layouts.sidebar ?? SIDEBAR_DEFAULT;
    refocusSidebarToggle.current = refocus;
    setSidebar({ ...current, collapsed: !current.collapsed });
  };
  const sidebarToggleRef = (el: HTMLButtonElement | null) => {
    if (!el || el.closest('[hidden]') || !refocusSidebarToggle.current) return;
    refocusSidebarToggle.current = false;
    el.focus();
  };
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
  // The first card hotkey (#527): the same, for the first permission card waiting.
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

  // Every in-app hotkey's action, for its key and for the command palette (#251).
  const appActions: Partial<Record<HotkeyAction, () => void>> = {
    switcher: () => setSwitcherOpen(true),
    listView: () => setListView((v) => !v),
    launch: () => openLaunch('flights'),
    mission: () => openLaunch('mission'),
    help: () => setHelp({}),
    gitPanel: side.toggle,
    filesPanel: () => showView('files'),
    sidebar: () => toggleSidebar(),
    flightList: focusFlightList,
    firstCard: focusFirstWaiting,
    // The closes waiting on Undo are sent only once the quit is confirmed (onFlushCloses).
    quit: () => window.fd.quit(),
    preset1: () => preset(1),
    preset2: () => preset(2),
    preset4: () => preset(4),
    preset8: () => preset(8),
  };
  useInAppHotkeys(
    appActions,
    launchOpen || settingsOpen !== null || switcherOpen || help !== null || feedbackOpen,
  );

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

  const onAddFlight = async () => {
    setAddError(null);
    try {
      const flight = await addFlight();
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
    if (!api || !mission?.plan || !director) return;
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
    [actions, launches],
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
    start: (id: string) => Promise<FlightInfo>,
    what: string,
  ) => {
    if (replacing.current.has(flight.id)) return;
    replacing.current.add(flight.id);
    start(flight.id)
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
      cancelQueued: (flightId) => {
        actions
          .cancelQueued(flightId)
          .catch((err: unknown) =>
            setListError(`Could not cancel the queued prompt: ${errorText(err)}`),
          );
      },
    });
  }, [actions]);

  // The Assistant (docs/SPEC.md, Assistant): its row, its hotkey, and the palette all go to its
  // tile, starting it first when it has exited or not started yet.
  const startAssistant = () => {
    actions.startAssistant().then(
      (flight) => {
        setListView(false);
        revealFlight(latestMission.current.api, flight);
      },
      (err: unknown) => setListError(`Could not start the Assistant: ${errorText(err)}`),
    );
  };
  const goToAssistant = () => {
    const state = useBoard.getState();
    if (!assistantEnabled(state.settings)) return;
    const flight = assistantOf(state.flights);
    if (flight && !flight.exit) {
      setListView(false);
      revealFlight(api, flight);
    } else if (!flight && state.signIn.known && !state.signIn.loggedIn) state.openSignIn();
    else startAssistant();
  };
  const setAssistantLevel = (level: 'limited' | 'full') => {
    actions
      .setAssistantLevel(level)
      .catch((err: unknown) =>
        setListError(`Could not change the Assistant's level: ${errorText(err)}`),
      );
  };
  const latestAssistant = useRef(goToAssistant);
  latestAssistant.current = goToAssistant;
  // Its hotkey is global: Electron main shows the window and tells the page.
  useEffect(() => window.fd.onAssistant(() => latestAssistant.current()), []);
  // A quick action (docs/SPEC.md, Assistant): its prompt is typed to the Assistant, and sent
  // unless it ends with "..." for the user to finish.
  /** A quick action's prompt, with the flight the user was last in for {flight} and {repo}. */
  const fillQuick = (action: QuickAction) => {
    const last = useBoard.getState().flights.find((f) => f.id === lastFlight.current && !f.exit);
    return fillQuickAction(action.prompt, {
      flight: last ? flightLabel(last) : undefined,
      repo: last ? (last.worktree?.repo ?? last.cwd) : undefined,
    });
  };
  const runQuickAction = (action: QuickAction) => {
    const state = useBoard.getState();
    const helper = assistantOf(state.flights);
    if (!helper || helper.exit) {
      setListError('Start the Assistant first: its row is at the top of the flight list.');
      return;
    }
    const filled = fillQuick(action);
    if (!filled) {
      setListError(`"${action.name}" works from a flight: click one of your flights first.`);
      return;
    }
    setListView(false);
    revealFlight(api, helper);
    if (!filled.send) {
      // Typed, not sent: one line, with nothing in it that could act as a key.
      // biome-ignore lint/suspicious/noControlCharactersInRegex: removing control characters is the point
      client.input(helper.id, filled.text.replace(/[\u0000-\u001f\u007f]+/g, ' '));
      return;
    }
    actions.prompt([helper.id], filled.text).then(
      (result) => {
        if (result.sent.length === 0) {
          setListError('The Assistant is busy. Try again once it is idle.');
        }
      },
      (err: unknown) => setListError(`Could not reach the Assistant: ${errorText(err)}`),
    );
  };
  const assistantState = assistantRowState({ enabled: assistantOn, flight: assistant, signedOut });
  const stopAssistant = () => {
    if (!assistant) return;
    actions
      .stop(assistant.id)
      .catch((err: unknown) => setListError(`Could not stop the Assistant: ${errorText(err)}`));
  };
  // Its tile in a window of its own, like any flight's; not offered while it is in one.
  const popOutAssistant =
    assistant && !assistant.exit && !poppedOut.includes(assistant.id)
      ? () => popOut(api, assistant)
      : undefined;
  const latestQuick = useRef(runQuickAction);
  latestQuick.current = runQuickAction;
  useEffect(() => {
    useBoard.setState({ runQuickAction: (action) => latestQuick.current(action) });
  }, []);
  const assistantAsks = useBoard((s) => s.assistantAsks);
  const assistantCards = assistant ? permissions.filter((c) => c.flightId === assistant.id) : [];
  const flightCards = assistant
    ? permissions.filter((c) => c.flightId !== assistant.id)
    : permissions;

  // Close with Undo and Stop and close (useCloseWithUndo.ts, #207, #247).
  const { closeAll, undoClose, flushClose, stopAndClose } = useCloseWithUndo({
    api,
    actions,
    flights,
    list: listKeys.list,
    focusList: listKeys.focus,
    onError: setListError,
  });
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
      onResume: call('onResume'),
      onRestart: call('onRestart'),
      onClose: call('onClose'),
    };
  }, []);
  // Clear finished: every done or idle flight in no mission, stopped and closed after one question.
  const finishedFlights = flights.filter((f) => finished(f) && !f.constellation);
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
  const [askingFinished, setAskingFinished] = useState(false);

  const [overlapsOf] = useState(overlapsMemo);
  const exited = flights.filter((f) => f.exit !== null);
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
  // Close several exited flights at once, with one Undo for all of them.
  const clearExited = () => closeAll(exited);

  // The command palette (">" in the switcher, #251): the app's hotkey actions with their keys, a
  // few more, and each listed flight's own actions, which run on its row so they ask the same.
  const runOnRow = (flight: FlightInfo, action: FlightActionId) => {
    if (sidebar.collapsed) toggleSidebar();
    useBoard.setState({ rowRequest: { flightId: flight.id, action } });
  };
  const PALETTE: readonly HotkeyAction[] = [
    'launch',
    'mission',
    'preset1',
    'preset2',
    'preset4',
    'preset8',
    'listView',
    'gitPanel',
    'filesPanel',
    'sidebar',
    'flightList',
    'firstCard',
    'help',
    'quit',
  ];
  // Built only while the switcher is open, not on every render (#294).
  // While the Assistant uses the window, Quit and its own commands are not offered here: they
  // are the user's alone (#496).
  const paletteCommands = (): Command[] =>
    allPaletteCommands()
      .map((c) => (c.id === 'app:quit' ? { ...c, protected: true } : c))
      .filter((c) => !(useBoard.getState().assistantDriving && c.protected));
  const allPaletteCommands = (): Command[] => [
    ...PALETTE.flatMap((id) => {
      const run = appActions[id];
      return run ? [{ id: `app:${id}`, label: HOTKEY_LABELS[id], hotkey: hotkeys[id], run }] : [];
    }),
    ...(assistantOn
      ? [
          {
            id: 'app:assistant',
            label: 'Go to the Assistant',
            hotkey: hotkeys.assistant,
            protected: true,
            run: goToAssistant,
          },
          ...(popOutAssistant
            ? [
                {
                  id: 'app:assistantPopOut',
                  label: 'Pop out the Assistant',
                  protected: true,
                  run: popOutAssistant,
                },
              ]
            : []),
          ...quickActions(useBoard.getState().settings).map((action) => ({
            id: `assistant:${action.id ?? `own:${action.name}`}`,
            label: `Assistant: ${action.name}`,
            protected: true,
            run: () => runQuickAction(action),
          })),
        ]
      : []),
    { id: 'app:settings', label: 'Settings', run: () => setSettingsOpen('notifications') },
    { id: 'app:hotkeys', label: 'Change hotkeys', run: () => setSettingsOpen('hotkeys') },
    { id: 'app:feedback', label: 'Send feedback', run: () => setFeedbackOpen(true) },
    ...(finishedFlights.length > 0
      ? [
          {
            id: 'app:clearFinished',
            label: `Clear finished (${finishedFlights.length})`,
            run: () => setAskingFinished(true),
          },
        ]
      : []),
    ...(exited.length > 0
      ? [{ id: 'app:clearExited', label: `Clear exited (${exited.length})`, run: clearExited }]
      : []),
    // Every flight a usage limit stopped, with a reset time Claude Code gave: continue each then.
    ...(limited.length > 0
      ? [
          {
            id: 'app:continueLimited',
            label: `Continue every flight the usage limit stopped, when it resets (${limited.length})`,
            run: () => {
              const now = Date.now();
              for (const f of limited) {
                const at = continueAtReset(f.limit?.resetAt as number, now);
                if (at !== null) useBoard.getState().continueFlight(f.id, at);
              }
            },
          },
        ]
      : []),
    ...rowFlights(rows).flatMap((id) => {
      const flight = flights.find((f) => f.id === id);
      if (!flight) return [];
      const inMission = missions.some((m) => m.id === flight.constellation?.id);
      const popped = poppedOut.includes(flight.id);
      return flightActionGroups(flight, { popped, inMission })
        .flat()
        .map((a) => ({
          id: `flight:${flight.id}:${a.id}`,
          label: `${a.label.replace(/\.\.\.$/, '')}: ${flightLabel(flight)}`,
          ...(a.protect ? { protected: true } : {}),
          run: () => runOnRow(flight, a.id),
        }));
    }),
  ];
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
  // Close mission: an ended mission's exited flights leave the list; its log stays.
  const closeMission = (missionId: string) =>
    closeAll(missionFlightsToClose(missionId, useBoard.getState().flights));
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
    const records = useBoard.getState().resumable.filter((r) => !r.folderGone);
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
    const flight = await resume.one(id);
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

  // The Assistant above the list view's table, and at the top of a phone's first screen.
  const assistantInList: AssistantInList = {
    state: assistantState,
    flight: assistant,
    asks: assistantAsks,
    cards: assistantCards,
    full: assistantFull,
    onShow: goToAssistant,
    onStart: startAssistant,
    onStop: stopAssistant,
    onPopOut: onPhone ? undefined : popOutAssistant,
    onSignIn: () => useBoard.getState().openSignIn(),
    onAsk: async (text) => {
      const helper = assistantOf(useBoard.getState().flights);
      if (!helper || helper.exit) return false;
      return (await actions.prompt([helper.id], text)).sent.length > 0;
    },
    fill: fillQuick,
    onAnswerAsk: actions.answerAssistantAsk,
    onAnswerCard: actions.answerFlightPermission,
  };
  const phoneView = useBoard((s) => s.phoneView);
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
                          // What the Assistant asks waits on the user too.
                          permissions={permissions.length + assistantAsks.length}
                          onShowList={() => toggleSidebar(true)}
                          assistant={
                            assistantOn && assistant && !assistant.exit
                              ? {
                                  status: assistant.status,
                                  asking: assistantAsks.length > 0,
                                  onShow: goToAssistant,
                                }
                              : undefined
                          }
                        />
                      </aside>
                    )}
                    {/* Collapsed, the list is only hidden, so a rename or an open section is kept. */}
                    <aside
                      className="flight-list"
                      aria-label="Flight list"
                      hidden={sidebar.collapsed}
                      // On a phone it is the first screen, as wide as the phone.
                      style={onPhone ? undefined : { width: sidebarDrag ?? sidebarFitted }}
                    >
                      <SidebarResize
                        width={sidebarDrag ?? sidebarFitted}
                        dragging={sidebarDrag !== null}
                        onDrag={setSidebarDrag}
                        onChange={(width) => setSidebar({ ...sidebar, width })}
                      />
                      <SidebarTop
                        onLaunch={openLaunch}
                        onAddFlight={onAddFlight}
                        collapseRef={sidebarToggleRef}
                        onCollapse={() => toggleSidebar(true)}
                        addError={addError}
                      />
                      {onPhone ? (
                        // On a phone the Assistant is talked to from the first screen: its reply,
                        // a box to ask it something, and its quick actions.
                        <AssistantListPanel assistant={assistantInList} />
                      ) : (
                        <AssistantRow
                          state={assistantState}
                          flight={assistant}
                          cards={assistantCards}
                          asks={assistantAsks}
                          full={assistantFull}
                          onAnswerAsk={actions.answerAssistantAsk}
                          shown={assistant !== null && api?.activePanel?.id === assistant.id}
                          hotkey={hotkeys.assistant}
                          onShow={goToAssistant}
                          onStart={startAssistant}
                          onStop={stopAssistant}
                          onPopOut={popOutAssistant}
                          onSignIn={() => useBoard.getState().openSignIn()}
                          onAnswer={actions.answerFlightPermission}
                          cardsInList={listView}
                        />
                      )}
                      <SidebarPermissions
                        cards={flightCards}
                        inTile={inTile}
                        onAnswer={actions.answerFlightPermission}
                        onShow={missionActions.showFlight}
                      />
                      {/* Saved launches, Recent, and Mission history share what the flights leave. */}
                      <SidebarScroll
                        className={`sidebar-sections${sections.size !== null ? ' sized' : ''}`}
                        outerRef={sections.target}
                        style={sections.size !== null ? { height: sections.size } : undefined}
                      >
                        <SavedLaunches
                          launches={launches}
                          reload={launchOpen}
                          open={savedLaunchesOpen}
                          onToggle={() => patchLayouts({ savedLaunchesOpen: !savedLaunchesOpen })}
                          onLaunched={onLaunched}
                        />
                        <RecentFolders
                          launches={launches}
                          reload={`${launchOpen} ${flights.map((f) => f.id).join(' ')}`}
                          open={recentOpen}
                          onToggle={() => patchLayouts({ recentOpen: !recentOpen })}
                          onStarted={onFlightStarted}
                          onLaunchIn={(folder) => {
                            setLaunchFolder(folder);
                            openLaunch('flights');
                          }}
                        />
                        <MissionHistory
                          missions={pastMissions(missions, flights)}
                          open={missionHistoryOpen}
                          onToggle={() => patchLayouts({ missionHistoryOpen: !missionHistoryOpen })}
                          onOpen={openMissionView}
                        />
                      </SidebarScroll>
                      <SectionResize
                        label="Height of the sections above the flights"
                        {...sections.divider}
                      />
                      {/* The flights scroll by themselves, so they always have room. */}
                      <SidebarScroll className="sidebar-flights">
                        <FlightListHead
                          flights={flights}
                          choice={listChoice}
                          onSort={(flightSort) => patchLayouts({ flightSort })}
                          onStatus={setStatusFilter}
                          onQuery={setFlightQuery}
                        />
                        {/* While the pointer is over the list, no change of status moves a row. */}
                        <ul
                          className="flights"
                          ref={listKeys.list}
                          onPointerEnter={() => setPointerInList(true)}
                          onPointerLeave={() => setPointerInList(false)}
                          onKeyDown={(e) => {
                            // Ctrl+Z in the list takes back a Close while its Undo line shows.
                            const typing = e.target instanceof HTMLInputElement;
                            if (undo && !typing && e.ctrlKey && !e.shiftKey && e.key === 'z') {
                              e.preventDefault();
                              undoClose();
                              return;
                            }
                            // Esc clears the selection, once nothing on the row has taken it.
                            if (e.key === 'Escape' && !typing && chosen.length > 0) {
                              e.preventDefault();
                              clearSelection();
                              return;
                            }
                            // Alt+Up and Alt+Down move the row; the plain arrows move focus.
                            if (!reorder.onKeyDown(e)) listKeys.onKeyDown(e);
                          }}
                          onDragOver={reorder.onDragOver}
                          onDragLeave={reorder.onDragLeave}
                          onDrop={reorder.onDrop}
                          onFocus={listKeys.onFocus}
                          onBlur={listKeys.onBlur}
                        >
                          {listing.entries.map((entry) => {
                            if (!entry.group) return flightRow(entry.flight);
                            const { constellation, base, flights: members } = entry.group;
                            const collapsed = missionGroup(constellation.id) === 'collapsed';
                            return (
                              <li key={constellation.id} className="constellation">
                                <ConstellationHead
                                  onAnswerPermission={actions.answerPermission}
                                  onOpenMission={openMissionView}
                                  constellation={constellation}
                                  base={base}
                                  members={members}
                                  overlaps={overlaps}
                                  collapsed={collapsed}
                                  onToggleCollapsed={
                                    listFiltered ? null : () => toggleMission(constellation.id)
                                  }
                                  onCloseMission={closeMission}
                                  onError={setListError}
                                  tabStop={listKeys.tabStop === missionRowKey(constellation.id)}
                                />
                                {!collapsed && <ul>{entry.shown.map(flightRow)}</ul>}
                              </li>
                            );
                          })}
                          {listing.ended.length > 0 && (
                            <li className="ended-group">
                              <button
                                type="button"
                                className="control-label section-toggle"
                                data-row={listFiltered ? undefined : ENDED_ROW}
                                tabIndex={listKeys.tabStop === ENDED_ROW ? 0 : -1}
                                aria-expanded={endedOpen || listFiltered}
                                disabled={listFiltered}
                                title={
                                  listFiltered
                                    ? 'Open while the list is filtered'
                                    : endedOpen
                                      ? 'Hide the flights that have ended'
                                      : 'Show the flights that have ended'
                                }
                                onClick={() => patchLayouts({ endedOpen: !endedOpen })}
                              >
                                Ended <span className="count">{listing.ended.length}</span>
                              </button>
                              {(endedOpen || listFiltered) && (
                                <ul>{listing.ended.map(flightRow)}</ul>
                              )}
                            </li>
                          )}
                        </ul>
                        {listFiltered && listing.entries.length + listing.ended.length === 0 && (
                          <p className="flights-none">
                            No flight matches.
                            <button
                              type="button"
                              className="sidebar-link"
                              onClick={() => {
                                setStatusFilter(null);
                                setFlightQuery('');
                              }}
                            >
                              Show all
                            </button>
                          </p>
                        )}
                      </SidebarScroll>
                      <ListClear
                        exited={exited}
                        finished={finishedFlights}
                        missions={missions}
                        asking={askingFinished}
                        onAsk={setAskingFinished}
                        onClearExited={clearExited}
                        onClearFinished={stopAndClose}
                      />
                      <BulkBar
                        selected={chosen}
                        isPopped={(id) => poppedOut.includes(id)}
                        onRun={runBulk}
                        onPrompt={actions.prompt}
                        onClear={clearSelection}
                      />
                      <ListFoot
                        undo={undo}
                        onUndo={undoClose}
                        onExpire={flushClose}
                        error={listError}
                        onDismissError={() => setListError(null)}
                      />
                      <SidebarFoot
                        api={api}
                        listView={listView}
                        onListView={() => setListView((v) => !v)}
                        currentPreset={currentPreset}
                        onPreset={preset}
                        side={side}
                        saveLayouts={saveLayouts}
                        onSettings={setSettingsOpen}
                        onHelp={() => setHelp({})}
                      />
                    </aside>
                    <div className="main">
                      <BoardNotices
                        onReconnect={onReconnect}
                        onAssistantNoted={() => patchLayouts({ assistantNoted: true })}
                        onSettings={() => setSettingsOpen('assistant')}
                        onAssistantLevel={setAssistantLevel}
                      />
                      <ResumeBanner
                        onResumeAll={resumeAll}
                        onResume={resumeOne}
                        onDismiss={resume.dismiss}
                        onDismissOne={resume.dismissOne}
                      />
                      {listView && (
                        <ListView
                          api={api}
                          client={client}
                          onPrompt={actions.prompt}
                          assistant={assistantInList}
                          onOpen={(flight) => {
                            setListView(false);
                            revealFlight(api, flight);
                          }}
                        />
                      )}
                      <StartContext.Provider
                        value={{
                          addFlight: () => void onAddFlight(),
                          launch: () => openLaunch('flights'),
                          mission: () => openLaunch('mission'),
                        }}
                      >
                        <PromptContext.Provider value={actions.prompt}>
                          <TilesCoveredContext.Provider value={listView}>
                            {/* Dockview does not put className on its outer element, so a wrapper sizes and hides it. */}
                            <div className={`dock ${listView ? 'dock-hidden' : ''}`}>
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
                      needsYou={permissions.length + assistantAsks.length}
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
                  {launchOpen && (
                    <LaunchDialog
                      onSaveSettings={saveSettings}
                      onHelp={(topic) => setHelp({ topic })}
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
                      initialPage={settingsOpen}
                      onSaveSettings={saveSettings}
                      readAssistantLog={actions.assistantLog}
                      phone={actions.phone}
                      onAssistantLevel={setAssistantLevel}
                      onClose={() => setSettingsOpen(null)}
                      onHelp={() => {
                        setSettingsOpen(null);
                        setHelp({});
                      }}
                    />
                  )}
                  {help && <HelpDialog topic={help.topic} onClose={() => setHelp(null)} />}
                  {feedbackOpen && (
                    <FeedbackDialog
                      view={listView ? 'list view' : 'board'}
                      onClose={() => setFeedbackOpen(false)}
                    />
                  )}
                  {switcherOpen && (
                    <Switcher
                      commands={paletteCommands()}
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
                </RowHandlersContext.Provider>
              </MissionContext.Provider>
            </OpenFileContext.Provider>
          </BoardHiddenContext.Provider>
        </GitContext.Provider>
      </SaveSectionSizeContext.Provider>
    </ClientContext.Provider>
  );
}
