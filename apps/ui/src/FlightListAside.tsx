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
  SidebarState,
} from '@fd/shared';
import type { DockviewApi } from 'dockview-react';
import type { ReactNode, Ref } from 'react';
import { AssistantListPanel } from './AssistantListPanel';
import { AssistantRow } from './AssistantRow';
import { BulkBar } from './BulkBar';
import { ConstellationHead } from './ConstellationHead';
import { pastMissions } from './constellation';
import type { FlightActions, LaunchApi } from './daemon';
import { FlightListHead } from './FlightListHead';
import { ListClear, SidebarFoot, SidebarPermissions, SidebarTop } from './FlightListSidebar';
import {
  ENDED_ROW,
  type FlightBucket,
  type FlightListing,
  type ListChoice,
  missionRowKey,
} from './flightList';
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
import { SectionResize, type useSectionSize } from './SectionResize';
import type { SettingsPage } from './SettingsDialog';
import { SidebarResize } from './Sidebar';
import { SidebarScroll } from './SidebarScroll';
import type { BulkId } from './selection';
import { useBoard } from './store';
import { shortcutKey } from './terminalKeys';
import type { AssistantBoard } from './useAssistantBoard';
import type { SidePanelState } from './useSidePanel';

export function FlightListAside({
  api,
  actions,
  launches,
  assistant,
  hotkeys,
  sidebar,
  setSidebar,
  sidebarFitted,
  sidebarDrag,
  setSidebarDrag,
  sidebarToggleRef,
  toggleSidebar,
  openLaunch,
  onAddFlight,
  addError,
  listView,
  setListView,
  inTile,
  missionActions,
  sections,
  launchOpen,
  patchLayouts,
  onLaunched,
  onFlightStarted,
  setLaunchFolder,
  flights,
  missions,
  openMissionView,
  listing,
  listChoice,
  listFiltered,
  setStatusFilter,
  setFlightQuery,
  setPointerInList,
  listKeys,
  reorder,
  chosen,
  clearSelection,
  flightRow,
  missionGroup,
  overlaps,
  toggleMission,
  closeMission,
  endedOpen,
  exited,
  finishedFlights,
  askingFinished,
  setAskingFinished,
  clearExited,
  stopAndClose,
  undoClose,
  flushClose,
  poppedOut,
  runBulk,
  listError,
  setListError,
  currentPreset,
  preset,
  side,
  saveLayouts,
  setSettingsOpen,
  setHelp,
}: {
  api: DockviewApi | null;
  actions: FlightActions;
  launches: LaunchApi;
  assistant: AssistantBoard;
  hotkeys: Record<HotkeyAction, string>;
  sidebar: SidebarState;
  setSidebar: (next: SidebarState) => void;
  /** The saved width, fitted to this window. */
  sidebarFitted: number;
  /** The width a drag of its edge is at, until it ends and is saved. */
  sidebarDrag: number | null;
  setSidebarDrag: (width: number | null) => void;
  sidebarToggleRef: Ref<HTMLButtonElement>;
  toggleSidebar: (refocus?: boolean) => void;
  openLaunch: (kind: 'flights' | 'mission') => void;
  onAddFlight: () => void;
  addError: string | null;
  listView: boolean;
  setListView: (update: (v: boolean) => boolean) => void;
  inTile: PermissionCard[];
  missionActions: MissionActions;
  sections: ReturnType<typeof useSectionSize<HTMLDivElement>>;
  launchOpen: boolean;
  patchLayouts: (patch: Partial<LayoutsState>) => void;
  onLaunched: (started: FlightInfo[]) => void;
  onFlightStarted: (flight: FlightInfo) => void;
  setLaunchFolder: (folder: string | null) => void;
  flights: FlightInfo[];
  missions: MissionInfo[];
  openMissionView: (id: string, name: string) => void;
  listing: FlightListing;
  listChoice: ListChoice;
  listFiltered: boolean;
  setStatusFilter: (status: FlightBucket | null) => void;
  setFlightQuery: (query: string) => void;
  setPointerInList: (inList: boolean) => void;
  listKeys: ReturnType<typeof useListKeys>;
  reorder: ReturnType<typeof useListReorder>;
  chosen: FlightInfo[];
  clearSelection: () => void;
  flightRow: (flight: FlightInfo) => ReactNode;
  /** Whether a constellation is a mission, and if so whether its group shows. */
  missionGroup: (constellationId: string) => 'collapsed' | 'open' | null;
  overlaps: ReadonlyMap<string, readonly Overlap[]>;
  toggleMission: (missionId: string) => void;
  closeMission: (missionId: string) => void;
  endedOpen: boolean;
  exited: FlightInfo[];
  finishedFlights: FlightInfo[];
  askingFinished: boolean;
  setAskingFinished: (asking: boolean) => void;
  clearExited: () => void;
  stopAndClose: (flights: FlightInfo[]) => void;
  undoClose: () => void;
  flushClose: () => void;
  poppedOut: readonly string[];
  runBulk: (id: Exclude<BulkId, 'prompt'>, targets: FlightInfo[]) => void;
  listError: string | null;
  setListError: (error: string | null) => void;
  currentPreset: Preset | null;
  preset: (p: Preset) => void;
  side: SidePanelState;
  saveLayouts: (state: LayoutsState) => void;
  setSettingsOpen: (page: SettingsPage) => void;
  setHelp: (help: { topic?: HelpTopic }) => void;
}) {
  const recentOpen = useBoard((s) => s.layouts.recentOpen ?? true);
  const savedLaunchesOpen = useBoard((s) => s.layouts.savedLaunchesOpen ?? true);
  const missionHistoryOpen = useBoard((s) => s.layouts.missionHistoryOpen ?? false);
  // The Undo line after a Close (ListFoot, #207).
  const undo = useBoard((s) => s.undo);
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
          onAnswer={assistant.onAnswerCard}
          shown={assistant.flight !== null && api?.activePanel?.id === assistant.flight.id}
          hotkey={hotkeys.assistant}
          cardsInList={listView}
        />
      )}
      <SidebarPermissions
        cards={assistant.flightCards}
        inTile={inTile}
        onAnswer={actions.answerFlightPermission}
        onAnswerQuestion={actions.answerQuestion}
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
      <SectionResize label="Height of the sections above the flights" {...sections.divider} />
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
  );
}
