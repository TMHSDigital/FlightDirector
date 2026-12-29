// The dockview pieces of the board: flight and diff tiles, tabs, and placeholders.
import {
  DockviewDefaultTab,
  type DockviewDndOverlayEvent,
  type IDockviewHeaderActionsProps,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
} from 'dockview-react';
import { lazy, Suspense, useContext, useEffect, useRef, useState } from 'react';
import markUrl from '../../../docs/brand/mark.svg';
import { ASSISTANT_TITLE, AssistantMark } from './AssistantMark';
import { TalkLine } from './AssistantTalkSettings';
import { unseen } from './attention';
import {
  BoardHiddenContext,
  ClientContext,
  GitContext,
  MissionContext,
  OpenFileContext,
  StartContext,
  TilesCoveredContext,
} from './boardContext';
import type { DiffParams } from './DiffPanel';
import { DirectorMark } from './DirectorMark';
import {
  DIFF,
  EMPTY,
  FILE,
  FLIGHT,
  FLIGHT_MIME,
  type FlightParams,
  MISSION,
  REVIEW,
  showFlight,
} from './dock';
import type { FileParams } from './FilePanel';
import { DIRECTOR_TITLE } from './FlightRow';
import { rankFlights } from './fuzzy';
import { PROTECTED_MARK, useHandsOff } from './handsOff';
import { flightLabel, hiddenFlights } from './layout';
import { MissionPanel } from './MissionPanel';
import { NewFlightIcon } from './NewFlightIcon';
import { onPhone } from './phone';
import { PREFLIGHT_RESTART, preflightNotes } from './preflight';
import { QuickActions } from './QuickActions';
import { RemoteMark } from './RemoteMark';
import type { ReviewParams } from './ReviewPanel';
import { STATUS_LABEL, StatusDot } from './StatusDot';
import { shownStatus } from './shownStatus';
import { useBoard } from './store';
import { Tile } from './Tile';

// Monaco is large, so the diff view loads the first time a diff opens.
const LazyDiffPanel = lazy(() => import('./DiffPanel'));
const LazyFilePanel = lazy(() => import('./FilePanel'));
const LazyReviewPanel = lazy(() => import('./ReviewPanel'));

/** Whether a panel's tab is shown, kept current as tabs and groups change. */
function useVisible(api: IDockviewPanelProps['api']): boolean {
  const [visible, setVisible] = useState(api.isVisible);
  useEffect(() => {
    setVisible(api.isVisible);
    const sub = api.onDidVisibilityChange((e) => setVisible(e.isVisible));
    return () => sub.dispose();
  }, [api]);
  return visible;
}

function FileTile({ api, params }: IDockviewPanelProps<FileParams>) {
  const git = useContext(GitContext);
  const visible = useVisible(api);
  if (!git) return null;
  return (
    <Suspense fallback={<p className="git-note">Loading the file view...</p>}>
      <LazyFilePanel git={git} params={params} panelId={api.id} visible={visible} />
    </Suspense>
  );
}

function DiffTile({ api, params }: IDockviewPanelProps<DiffParams>) {
  const git = useContext(GitContext);
  const openFile = useContext(OpenFileContext);
  const visible = useVisible(api);
  if (!git) return null;
  // A file in the working tree can be opened in the editor; an old commit's version cannot.
  const { spec, flightId } = params;
  const onEdit =
    openFile && spec.kind !== 'commit'
      ? () => openFile(flightId, spec.path, spec.path.slice(spec.path.lastIndexOf('/') + 1))
      : undefined;
  return (
    <Suspense fallback={<p className="git-note">Loading the diff view...</p>}>
      <LazyDiffPanel git={git} params={params} visible={visible} onEdit={onEdit} />
    </Suspense>
  );
}

function ReviewTile({ api, params }: IDockviewPanelProps<ReviewParams>) {
  const git = useContext(GitContext);
  const visible = useVisible(api);
  if (!git) return null;
  return (
    <Suspense fallback={<p className="git-note">Loading the review...</p>}>
      <LazyReviewPanel git={git} params={params} visible={visible} />
    </Suspense>
  );
}

function MissionTile({ api, params }: IDockviewPanelProps<{ missionId: string }>) {
  const actions = useContext(MissionContext);
  if (!actions) return null;
  return (
    <MissionPanel missionId={params.missionId} actions={actions} onRemoved={() => api.close()} />
  );
}

function FlightPanel({ api, params }: IDockviewPanelProps<FlightParams>) {
  const client = useContext(ClientContext);
  const boardHidden = useContext(BoardHiddenContext);
  const covered = useContext(TilesCoveredContext);
  const visible = useVisible(api);
  const [active, setActive] = useState(api.isActive);

  const assistantTile = useBoard(
    (s) => s.flights.find((f) => f.id === params.flightId)?.role === 'assistant',
  );
  const signInTile = useBoard(
    (s) => s.flights.find((f) => f.id === params.flightId)?.signIn === true,
  );
  const hasNews = useBoard((s) => {
    const flight = s.flights.find((f) => f.id === params.flightId);
    return flight !== undefined && unseen(flight);
  });
  const handsOff = useHandsOff(params.flightId);

  useEffect(() => {
    // Read again here: the tile may have been activated between its first render and now.
    setActive(api.isActive);
    const sub = api.onDidActiveChange((e) => setActive(e.isActive));
    return () => sub.dispose();
  }, [api]);

  // Looking at a done or crashed flight marks it seen: when you focus it, or when it finishes
  // while focused and the window has focus. Coming back to the window re-checks.
  useEffect(() => {
    // Never from a board that is not showing (the tray, a phone on another screen).
    if (!client || !active || !visible || boardHidden || !hasNews) return;
    const markSeen = () => {
      if (document.hasFocus()) client.seen(params.flightId);
    };
    markSeen();
    window.addEventListener('focus', markSeen);
    return () => window.removeEventListener('focus', markSeen);
  }, [client, active, visible, boardHidden, hasNews, params.flightId]);

  // A tile that is not visible (a tab behind another, or the window hidden in the tray) detaches
  // and drops its terminal; the flight keeps running and the tile reattaches from the daemon's
  // snapshot when shown again. The list view only covers the tiles: they stay as they are, so
  // coming back from it repaints nothing, and the focused one takes the keyboard again.
  if (!client || !visible || boardHidden) return null;
  const tile = <Tile client={client} flightId={params.flightId} focused={active && !covered} />;
  // The sign-in flight's terminal is the user's alone (#482), as is a hands-off flight's (#538):
  // window control refuses it.
  if (signInTile || handsOff) {
    return (
      <div className="sign-in-tile" data-assistant-protected>
        {tile}
      </div>
    );
  }
  // The Assistant's tile has its quick actions above the terminal.
  if (!assistantTile) return tile;
  return (
    <div className="assistant-tile" data-assistant-protected>
      <QuickActions />
      {tile}
      <TalkLine flightId={params.flightId} />
    </div>
  );
}

/** What a flight tile's X does, as its label and tooltip. */
const HIDE_TILE = 'Hide from the board (the flight keeps running)';

/** dockview's own tab, with the flight's status dot in front. */
export function FlightTab(props: IDockviewPanelHeaderProps) {
  const flightId =
    props.api.component === FLIGHT ? (props.params as Partial<FlightParams>).flightId : undefined;
  const status = useBoard((s) => {
    const flight = s.flights.find((f) => f.id === flightId);
    return flight && shownStatus(flight);
  });
  const color = useBoard((s) => s.flights.find((f) => f.id === flightId)?.color);
  const role = useBoard((s) => s.flights.find((f) => f.id === flightId)?.role);
  const signIn = useBoard((s) => s.flights.find((f) => f.id === flightId)?.signIn === true);
  const remote = useBoard((s) => {
    const f = s.flights.find((x) => x.id === flightId);
    return f && !f.exit ? f.remote : undefined;
  });
  const handsOff = useHandsOff(flightId);
  const director = role === 'director';
  const assistant = role === 'assistant';
  // Its tab says Full as its panel above the flight list does: the level the daemon holds.
  const full = useBoard((s) => assistant && s.assistantLevel.level === 'full');
  const label = useBoard((s) => {
    const flight = s.flights.find((f) => f.id === flightId);
    return flight ? flightLabel(flight) : undefined;
  });
  // A renamed flight's tab follows its new name.
  useEffect(() => {
    if (label !== undefined && props.api.title !== label) props.api.setTitle(label);
  }, [label, props.api]);
  // A file tab with unsaved edits shows a dot and asks before it closes.
  const unsaved = useBoard((s) => s.unsavedFiles.includes(props.api.id));
  const close = () => {
    if (window.confirm(`Close ${props.api.title} without saving your changes?`)) props.api.close();
  };
  // A flight tile's X only takes it off the board; it keeps running in the list (#259). dockview's
  // own tab calls it "Close tab", the word for ending a flight's row, so it is named for what it does.
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const action = flightId ? root.current?.querySelector('.dv-default-tab-action') : null;
    if (!action) return;
    action.setAttribute('aria-label', HIDE_TILE);
    action.setAttribute('title', HIDE_TILE);
  });
  return (
    <div
      ref={root}
      className={`fd-tab ${color ? 'accented' : ''} ${director ? 'director' : ''} ${assistant ? 'assistant' : ''}`}
      data-level={assistant ? (full ? 'full' : 'limited') : undefined}
      // The Assistant's own tab, like its tile, is not its to use (window control), nor is the
      // sign-in flight's (#482), nor a hands-off flight's (#538).
      {...(role === 'assistant' || signIn || handsOff ? PROTECTED_MARK : {})}
      style={color ? ({ '--accent': color } as React.CSSProperties) : undefined}
    >
      {status && <StatusDot status={status} />}
      {director && <DirectorMark title={DIRECTOR_TITLE} />}
      {assistant && <AssistantMark title={ASSISTANT_TITLE} />}
      {full && (
        <span
          className="assistant-tab-full"
          title="Full: the Assistant acts as you, without asking. Turn it off in Settings, Assistant."
        >
          Full
        </span>
      )}
      <RemoteMark flight={{ ...(remote ? { remote } : {}), exit: null }} />
      {unsaved && <span className="unsaved-dot" title="Unsaved changes" />}
      <DockviewDefaultTab {...props} {...(unsaved ? { closeActionOverride: close } : {})} />
    </div>
  );
}

/** Statuses whose tiles recede on the board, so working and needs-you tiles stand out. */
const QUIET = new Set<string>(['done', 'idle', 'asleep', 'scheduled', 'paused', 'exited']);

/**
 * The right end of a tile's header: the shown flight's status in words. A quiet status dims the
 * tile (styles/tiles.css) until it is focused or hovered.
 */
export function TileStatus({ activePanel }: IDockviewHeaderActionsProps) {
  const flightId =
    activePanel?.api.component === FLIGHT
      ? (activePanel.params as Partial<FlightParams> | undefined)?.flightId
      : undefined;
  const status = useBoard((s) => {
    const flight = s.flights.find((f) => f.id === flightId);
    return flight && shownStatus(flight);
  });
  // The sign-in flight has no hooks, so it never gets past starting: say what it is doing.
  const signingIn = useBoard((s) =>
    s.flights.some((f) => f.id === flightId && f.signIn && !f.exit),
  );
  const choosing = useBoard((s) =>
    s.flights.some((f) => f.id === flightId && f.choosing && !f.exit),
  );
  const waking = useBoard((s) => s.flights.some((f) => f.id === flightId && f.waking));
  if (!status) return null;
  return (
    <span className={`tile-status tile-status-${status} ${QUIET.has(status) ? 'quiet' : ''}`}>
      {signingIn
        ? 'signing in'
        : choosing
          ? 'choose a conversation'
          : waking
            ? 'waking up'
            : STATUS_LABEL[status]}
    </span>
  );
}

export function Watermark() {
  // Programs the daemon did not find when it started; nothing is shown when none is missing.
  const notes = preflightNotes(useBoard((s) => s.missingTools));
  const start = useContext(StartContext);
  const resumable = useBoard((s) => s.resumable.length);
  // Known and not signed in (an ended sign-in shows in the sidebar foot, in red).
  const signedOut = useBoard((s) => s.signIn.known && !s.signIn.loggedIn);
  return (
    <div className="board-empty">
      <img src={markUrl} alt="" />
      <span className="wordmark">FLIGHT DIRECTOR</span>
      {/* With flights waiting to resume, the board above says so: this does not contradict it. */}
      <p>
        {onPhone
          ? 'Open a flight from Flights to see its terminal here.'
          : resumable > 0
            ? 'No flights running. Resume the ones above, or start one:'
            : 'No flights yet. Start one:'}
      </p>
      {start && !onPhone && (
        <ul className="board-start">
          <li>
            <button
              type="button"
              className="primary new-flight"
              aria-label="+ Flight"
              onClick={start.addFlight}
            >
              <NewFlightIcon />
              Flight
            </button>
            <span>Claude in one folder</span>
          </li>
          <li>
            <button type="button" onClick={start.continuePast}>
              Continue
            </button>
            <span>A past Claude Code conversation in a folder, from a terminal or VS Code too</span>
          </li>
          <li>
            <button type="button" onClick={start.launch}>
              Launch
            </button>
            <span>Several folders at once, or a saved launch</span>
          </li>
          <li>
            <button type="button" onClick={start.mission}>
              Mission
            </button>
            <span>A Flight Director plans a crew on one repo and lands the result</span>
          </li>
          <li>
            <button type="button" onClick={start.openMoved}>
              Open a moved project...
            </button>
            <span>Work that another PC packed with Move to another computer...</span>
          </li>
        </ul>
      )}
      {signedOut && (
        <div className="preflight sign-in-note">
          <p>
            Claude Code is not signed in, so flights cannot start turns.{' '}
            <button
              type="button"
              onClick={() => useBoard.getState().openSignIn()}
              data-assistant-protected
            >
              Sign in to Claude Code
            </button>
          </p>
        </div>
      )}
      {notes.length > 0 && (
        <div className="preflight">
          <ul>
            {notes.map((note) => (
              <li key={note.tool} className={note.tool === 'gh' ? 'optional' : undefined}>
                {note.text}
              </li>
            ))}
          </ul>
          <p>{PREFLIGHT_RESTART}</p>
        </div>
      )}
    </div>
  );
}

/** An empty tile. It lists the flights that are in no tile, most urgent first: a click shows one here. */
function EmptyPanel({ api, containerApi }: IDockviewPanelProps) {
  const flights = useBoard((s) => s.flights);
  const poppedOut = useBoard((s) => s.poppedOut);
  // Which flights have a tile changes with the layout.
  const [, setLayoutTick] = useState(0);
  useEffect(() => {
    const sub = containerApi.onDidLayoutChange(() => setLayoutTick((t) => t + 1));
    return () => sub.dispose();
  }, [containerApi]);
  const inTiles = new Set(containerApi.panels.map((p) => p.id));
  const hidden = rankFlights(hiddenFlights(flights, inTiles, poppedOut), '');
  return (
    <div className="empty-tile">
      <p className="empty">
        {hidden.length > 0
          ? 'Empty tile. Pick a flight here or from the list, or drag one in.'
          : 'Empty tile. Pick a flight from the list or drag one here.'}
      </p>
      {hidden.length > 0 && (
        <ul aria-label="Flights that are in no tile">
          {hidden.map((f) => (
            <li key={f.id}>
              <button
                type="button"
                className="list-name"
                title={`Show ${flightLabel(f)} in this tile`}
                onClick={() =>
                  showFlight(containerApi, f, { group: api.group, position: 'center' })
                }
              >
                <StatusDot status={shownStatus(f)} />
                <span className="accent" style={{ background: f.color }} aria-hidden="true" />
                <span className="name">{flightLabel(f)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export const components = {
  [FLIGHT]: FlightPanel,
  [EMPTY]: EmptyPanel,
  [DIFF]: DiffTile,
  [FILE]: FileTile,
  [MISSION]: MissionTile,
  [REVIEW]: ReviewTile,
};

/** Let a flight dragged from the list be dropped on the board. */
export function acceptsFlight(event: DockviewDndOverlayEvent): void {
  if (
    event.nativeEvent instanceof DragEvent &&
    event.nativeEvent.dataTransfer?.types.includes(FLIGHT_MIME)
  ) {
    event.accept();
  }
}
