// The flight list beside the board (#424): launching, the Assistant's row, the permission cards,
// Saved launches, Recent, Mission history, the flights themselves, and the controls under them.
// Board owns its state; this draws it.
import type {
  FlightInfo,
  HotkeyAction,
  LayoutsState,
  MissionInfo,
  Overlap,
  PermissionCard,
} from '@fd/shared';
import type { DockviewApi } from 'dockview-react';
import { type ReactNode, useContext, useEffect, useState } from 'react';
import { AssistantListPanel } from './AssistantListPanel';
import { AssistantRow } from './AssistantRow';
import { BulkBar } from './BulkBar';
import { ClientContext } from './boardContext';
import { ConstellationHead } from './ConstellationHead';
import { pastMissions } from './constellation';
import type { FlightActions, LaunchApi } from './daemon';
import { FlightListHead } from './FlightListHead';
import { ListClear, SidebarFoot, SidebarPermissions, SidebarTop } from './FlightListSidebar';
import { ENDED_ROW, missionRowKey } from './flightList';
import type { HelpTopic } from './HelpDialog';
import { ListFoot } from './ListFoot';
import type { Preset } from './layout';
import type { useListKeys } from './listKeys';
import type { useListReorder } from './listReorder';
import { MissionHistory } from './MissionHistory';
import type { MissionActions } from './MissionPanel';
import { onPhone } from './phone';
import { RecentFolders } from './RecentFolders';
import { SavedLaunches } from './SavedLaunches';
import type { SettingsPage } from './SettingsDialog';
import { SidebarResize } from './Sidebar';
import { SidebarScroll } from './SidebarScroll';
import type { BulkId } from './selection';
import { useBoard } from './store';
import { shortcutKey } from './terminalKeys';
import type { AssistantBoard } from './useAssistantBoard';
import type { FlightListView } from './useFlightListing';
import type { ListClearing } from './useListClear';
import type { SidebarSize } from './useSidebarSize';
import type { SidePanelState } from './useSidePanel';
import { WaitingLines } from './WaitingLines';
import type { QueueItem } from './waitingQueue';

/** Starting things from the list's top and its sections: Launch, + Flight, and what they start. */
export interface AsideStarts {
  openLaunch: (kind: 'flights' | 'mission') => void;
  onAddFlight: () => void;
  /** Why the last + Flight failed, if it did. */
  addError: string | null;
  launchOpen: boolean;
  onLaunched: (started: FlightInfo[]) => void;
  onFlightStarted: (flight: FlightInfo) => void;
  setLaunchFolder: (folder: string | null) => void;
}

/** The list's rows: their keys and drag, the selection and its bar, and the list's own error. */
export interface AsideRows {
  listKeys: ReturnType<typeof useListKeys>;
  reorder: ReturnType<typeof useListReorder>;
  chosen: FlightInfo[];
  clearSelection: () => void;
  flightRow: (flight: FlightInfo) => ReactNode;
  runBulk: (id: Exclude<BulkId, 'prompt'>, targets: FlightInfo[]) => void;
  listError: string | null;
  setListError: (error: string | null) => void;
}

/** Missions in the list: their groups, their overlaps, and opening their view. */
export interface AsideMissions {
  missions: MissionInfo[];
  openMissionView: (id: string, name: string) => void;
  /** Whether a constellation is a mission, and if so whether its group shows. */
  missionGroup: (constellationId: string) => 'collapsed' | 'open' | null;
  overlaps: ReadonlyMap<string, readonly Overlap[]>;
  toggleMission: (missionId: string) => void;
}

/** The list's foot: the layout presets and list view, the side panel, saved layouts, Settings, help. */
export interface AsideFoot {
  listView: boolean;
  setListView: (view: boolean | 'toggle') => void;
  currentPreset: Preset | null;
  preset: (p: Preset) => void;
  side: SidePanelState;
  saveLayouts: (state: LayoutsState) => void;
  setSettingsOpen: (page: SettingsPage | 'last') => void;
  setHelp: (help: { topic?: HelpTopic }) => void;
  openActivity: () => void;
}

/** What waits on the user, and the view that shows it one at a time (WaitingView, #770). */
export interface AsideWaiting {
  items: readonly QueueItem[];
  open: boolean;
  onOpen: (key: string | null) => void;
  onClose: () => void;
}

/** The styles for a low window start here too (max-height in sidebar.css). */
const LOW_WINDOW = '(max-height: 800px)';

/**
 * Whether the window is too low for everything in the list. The flights then come before Saved
 * launches, Recent, and Mission history, so waiting cards never leave only those in sight (#730).
 */
function useLowWindow(): boolean {
  const [low, setLow] = useState(
    () => !onPhone && (window.matchMedia?.(LOW_WINDOW).matches ?? false),
  );
  useEffect(() => {
    if (onPhone || !window.matchMedia) return;
    const query = window.matchMedia(LOW_WINDOW);
    const read = () => setLow(query.matches);
    read();
    query.addEventListener('change', read);
    return () => query.removeEventListener('change', read);
  }, []);
  return low;
}

export function FlightListAside({
  api,
  actions,
  launches,
  assistant,
  hotkeys,
  size,
  starts,
  inTile,
  missionActions,
  patchLayouts,
  flights,
  list,
  rows,
  missionList,
  endedOpen,
  clear,
  poppedOut,
  foot,
  waiting,
  resumeCard,
}: {
  /** The flights to resume, on a phone: here on its first screen (#747). */
  resumeCard: ReactNode;
  api: DockviewApi | null;
  actions: FlightActions;
  launches: LaunchApi;
  assistant: AssistantBoard;
  hotkeys: Record<HotkeyAction, string>;
  /** The flight list's width, drag, and collapse (useSidebarSize.ts). */
  size: SidebarSize;
  starts: AsideStarts;
  inTile: PermissionCard[];
  missionActions: MissionActions;
  patchLayouts: (patch: Partial<LayoutsState>) => void;
  flights: FlightInfo[];
  /** The list's sort, filters, and order (useFlightListing.ts). */
  list: FlightListView;
  rows: AsideRows;
  missionList: AsideMissions;
  endedOpen: boolean;
  /** Close with Undo, Stop and close, Clear exited, Clear finished, and Close mission. */
  clear: ListClearing;
  poppedOut: readonly string[];
  foot: AsideFoot;
  waiting: AsideWaiting;
}) {
  const client = useContext(ClientContext);
  const {
    openLaunch,
    onAddFlight,
    addError,
    launchOpen,
    onLaunched,
    onFlightStarted,
    setLaunchFolder,
  } = starts;
  const { listKeys, reorder, chosen, clearSelection, flightRow, runBulk, listError, setListError } =
    rows;
  const { missions, openMissionView, missionGroup, overlaps, toggleMission } = missionList;
  const {
    listView,
    setListView,
    currentPreset,
    preset,
    side,
    saveLayouts,
    setSettingsOpen,
    setHelp,
    openActivity,
  } = foot;
  const {
    closeMission,
    exited,
    finishedFlights,
    askingFinished,
    setAskingFinished,
    clearExited,
    stopAndClose,
    undoClose,
    flushClose,
  } = clear;
  const {
    sidebar,
    setSidebar,
    fitted: sidebarFitted,
    drag: sidebarDrag,
    setDrag: setSidebarDrag,
    toggleRef: sidebarToggleRef,
    toggle: toggleSidebar,
  } = size;
  const {
    listing,
    choice: listChoice,
    filtered: listFiltered,
    setStatus: setStatusFilter,
    setQuery: setFlightQuery,
    setPointerIn: setPointerInList,
  } = list;
  // Folded while flights run, so the flights have the room, unless the user chose (#666).
  const running = flights.some((f) => f.exit === null && f.status !== 'asleep');
  const recentOpen = useBoard((s) => s.layouts.recentOpen ?? !running);
  const savedLaunchesOpen = useBoard((s) => s.layouts.savedLaunchesOpen ?? !running);
  const missionHistoryOpen = useBoard((s) => s.layouts.missionHistoryOpen ?? false);
  // The Undo line after a Close (ListFoot, #207).
  const undo = useBoard((s) => s.undo);
  const low = useLowWindow();
  const past = (
    <>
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
    </>
  );
  return (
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
        <AssistantListPanel assistant={assistant} />
      ) : (
        // Its onPopOut is left out only on a phone, where this row is not shown.
        <AssistantRow
          {...assistant}
          shown={assistant.flight !== null && api?.activePanel?.id === assistant.flight.id}
          hotkey={hotkeys.assistant}
        />
      )}
      {onPhone ? (
        <SidebarPermissions
          cards={assistant.flightCards}
          inTile={inTile}
          onAnswer={actions.answerFlightPermission}
          onAnswerQuestion={actions.answerQuestion}
          onShow={missionActions.showFlight}
          onDismiss={(flightId) => client?.dismissLapsed(flightId)}
        />
      ) : (
        <WaitingLines
          {...waiting}
          max={low ? 2 : 5}
          hotkey={hotkeys.firstCard}
          onShow={missionActions.showFlight}
          onDismiss={(flightId) => client?.dismissLapsed(flightId)}
        />
      )}
      {resumeCard}
      {/* Saved launches, Recent, Mission history, and the flights: one scroll area, never a list
          scrolled inside another (#666). */}
      <SidebarScroll className="sidebar-flights">
        {!low && past}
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
            if (undo && !typing && e.ctrlKey && !e.shiftKey && shortcutKey(e) === 'z') {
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
                  onToggleCollapsed={listFiltered ? null : () => toggleMission(constellation.id)}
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
              {(endedOpen || listFiltered) && <ul>{listing.ended.map(flightRow)}</ul>}
            </li>
          )}
        </ul>
        {flights.length === 0 && <p className="flights-none">No flights yet</p>}
        {listFiltered && listing.entries.length + listing.ended.length === 0 && (
          <p className="flights-none">
            No flight matches.
            <button
              type="button"
              className="quiet small"
              onClick={() => {
                setStatusFilter(null);
                setFlightQuery('');
              }}
            >
              Show all
            </button>
          </p>
        )}
        {low && past}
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
        onListView={() => setListView('toggle')}
        currentPreset={currentPreset}
        onPreset={preset}
        side={side}
        saveLayouts={saveLayouts}
        onSettings={setSettingsOpen}
        onActivity={openActivity}
        onHelp={() => setHelp({})}
      />
    </aside>
  );
}
