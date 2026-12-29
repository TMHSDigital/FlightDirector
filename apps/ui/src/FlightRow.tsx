import { asksInBackground, CONTINUE_WITHIN_MS, type FlightInfo, usesChrome } from '@fd/shared';
import type { DockviewApi } from 'dockview-react';
import { type CSSProperties, memo, useContext, useEffect, useRef, useState } from 'react';
import { driving } from './assistantDrive';
import { RowHandlersContext } from './boardContext';
import type { DaemonClient } from './client';
import { DirectorMark } from './DirectorMark';
import { FLIGHT_MIME } from './dock';
import { setFlightDragImage } from './dragImage';
import { PROTECTED_MARK, useHandsOff } from './handsOff';
import { InlineConfirm } from './InlineConfirm';
import { flightLabel, flightTitle } from './layout';
import { Menu, useMenu } from './Menu';
import type { MenuItem } from './menuMath';
import { movedText } from './moved';
import { PR_CHIP_TITLE, prChipClass, prText } from './PrChip';
import { onPhone } from './phone';
import { REMEMBERED_TITLE, rememberedText } from './RememberedDialog';
import { RemoteMark } from './RemoteMark';
import { popOut, revealFlight } from './reveal';
import {
  type AskedActionId,
  asksFirst,
  directFlightActions,
  type FlightActionId,
  flightActionGroups,
  flightConfirm,
  shortcutAction,
} from './rowActions';
import { PLACEMENT_TEXT, type Placement, rowDetail, rowName, rowStatus } from './rowText';
import { SetupNotes } from './SetupNotes';
import {
  HOOKS_MISSING_HELP,
  HOOKS_MISSING_NOTE,
  SESSION_START_MISSING_HELP,
  SESSION_START_MISSING_NOTE,
  StatusDot,
  showsSessionStartMissing,
  WAKE_FAILED_HELP,
} from './StatusDot';
import { shownStatus } from './shownStatus';
import { useBoard } from './store';
import { useNow } from './time';
import type { SelectHow } from './useSelection';

/** How long the pointer rests on a row before its buttons show (#147). */
const HOVER_DELAY_MS = 100;
const CPU_TITLE =
  "How much of this PC's CPU the flight and everything it started use now: tests, builds, helpers";

/** What a member's row says once its work is in the Director's (landing) branch. */
export const MERGED_NOTE = "Merged into the Director's branch";

/** What the Director's mark says. */
export const DIRECTOR_TITLE =
  'Director: leads this mission, plans the crew, starts members once you approve, merges their work, and lands it. Talk to it in its tile.';

/** What the board does for a flight's row actions. */
export interface RowHandlers {
  onRemoveWorktree: (flight: FlightInfo) => void;
  onStop: (flight: FlightInfo) => void;
  /** Stop a finished flight and close it, with Undo, once it has exited (#247). */
  onStopClose: (flight: FlightInfo) => void;
  /** Let the user pick the tile to show the flight in (#260). */
  onPlace: (flight: FlightInfo) => void;
  /** Open Launch filled in with this flight, to save it as a launch (#443). */
  onSaveAsLaunch: (flight: FlightInfo) => void;
  /** Open the dialog that hands its work to a fresh flight (#508). */
  onHandOff: (flight: FlightInfo) => void;
  /** Open the dialog that packs its work for another computer (#687). */
  onMove: (flight: FlightInfo) => void;
  /** Open the Git view at its pull request (#643). */
  onShowPr: (flight: FlightInfo) => void;
  /** Show its Allow like this answers, to take them back (#609). */
  onRemembered: (flight: FlightInfo) => void;
  onResume: (flight: FlightInfo) => void;
  onRestart: (flight: FlightInfo) => void;
  onClose: (flight: FlightInfo) => void;
}

/**
 * One flight in the sidebar list: click or drag to show it; a grip shows on hover, and the drag
 * carries a chip with its status dot and name (#208). Its actions are in a menu (right-click,
 * the Menu key, Shift+F10, or the "more" button at its right edge), with the one used most as a
 * button beside that (#199). On the focused row F2 renames and Delete closes an ended flight; the
 * list moves focus between rows (listKeys.ts, #205). Ctrl+click, Shift+click, and Space select it
 * to act on with others (#206).
 */
export function FlightRow({
  flight,
  api,
  client,
  overlap,
  conflict,
  rowKey,
  tabStop,
  selected = false,
  onSelect,
  onDrag,
  dropLine = null,
  placement,
}: {
  flight: FlightInfo;
  api: DockviewApi | null;
  client: DaemonClient;
  /** Its key among the list's rows, for the arrow keys (listKeys.ts). */
  rowKey: string;
  /** Whether Tab stops on this row: one row of the list does (#205). */
  tabStop: boolean;
  /** Whether it is one of the flights selected to act on together (#206). */
  selected?: boolean;
  /**
   * Ctrl+click or Space toggles it in the selection, and Shift+click or Shift+Space selects from
   * the anchor to it; a plain click shows the flight as ever and makes it the anchor.
   */
  onSelect?: (flight: FlightInfo, how: SelectHow) => void;
  /** Its drag began (its flight's id) or ended (null), for the list and the tiles to show it. */
  onDrag?: (flightId: string | null) => void;
  /** A line above or below it: where the row being dragged would land (#208). */
  dropLine?: 'before' | 'after' | null;
  /** For a constellation member: files another member also edited (docs/SPEC.md). */
  overlap?: { text: string; title: string } | null;
  /** For a constellation member: branches its committed work would conflict with. */
  conflict?: { text: string; title: string } | null;
  /**
   * Where its tile is, from the board, which works it out as the layout changes; read from `api`
   * when not given.
   */
  placement?: TilePlacement;
}) {
  const panel = placement === undefined ? api?.getPanel(flight.id) : undefined;
  const popped = useBoard((s) => s.poppedOut.includes(flight.id));
  const handsOff = useHandsOff(flight.id);
  const rowButton = useRef<HTMLButtonElement>(null);
  const actions = useFlightActions(flight, api, client);
  // An action picked in the command palette (#251) runs here, on the row, so it asks the same
  // question in place as from the row's menu.
  const request = useBoard((s) => s.rowRequest);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per request
  useEffect(() => {
    if (request?.flightId !== flight.id) return;
    useBoard.setState({ rowRequest: null });
    rowButton.current?.focus();
    actions.run(request.action);
  }, [request]);
  const menu = useMenu();
  // The buttons show, and take clicks, only once the pointer has rested on the row: a quick click
  // to show the flight never lands on a button it could not see yet.
  const [hovering, setHovering] = useState(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(hoverTimer.current), []);
  const state: Placement = popped ? 'popped' : (placement ?? tilePlacement(api, flight.id, panel));
  // The time in its status counts up while nothing else changes.
  const now = useNow(30_000);
  const detail = rowDetail(flight);
  const hooksMissing = flight.hooksMissing && !flight.exit;
  const notes = [
    hooksMissing && HOOKS_MISSING_NOTE,
    showsSessionStartMissing(flight) && SESSION_START_MISSING_NOTE,
    overlap?.text,
    conflict?.text,
    flight.merged && MERGED_NOTE,
    flight.moved && movedText(flight.moved),
    flight.unseen && 'finished, not looked at yet',
    flight.wakeFailed && `could not wake: ${flight.wakeFailed}`,
    flight.pr && `pull request ${prText(flight.pr)}`,
  ].filter((note): note is string => Boolean(note));
  return (
    <li
      // The sign-in flight's row is the user's alone (#482), as is a hands-off flight's (#538):
      // window control refuses it.
      {...(flight.signIn || handsOff ? PROTECTED_MARK : {})}
      className={`flight-item ${flight.muted ? 'muted' : ''} ${hovering ? 'hovering' : ''} ${selected ? 'selected' : ''} ${dropLine ? `drop-${dropLine}` : ''}`}
      onPointerEnter={(e) => {
        if (e.pointerType === 'touch') return;
        clearTimeout(hoverTimer.current);
        hoverTimer.current = setTimeout(() => setHovering(true), HOVER_DELAY_MS);
      }}
      onPointerLeave={() => {
        clearTimeout(hoverTimer.current);
        setHovering(false);
      }}
      onContextMenu={menu.onContextMenu}
      onKeyDown={(e) => {
        menu.onKeyDown(e);
        // Space on the row selects it (with Shift, from the anchor to it) and never clicks it.
        if (e.target === rowButton.current && e.key === ' ' && onSelect) {
          e.preventDefault();
          if (!(e.ctrlKey || e.altKey || e.metaKey))
            onSelect(flight, e.shiftKey ? 'range' : 'toggle');
          return;
        }
        // On the row itself: F2 renames, and Delete closes a flight that has ended.
        if (e.target === rowButton.current && !(e.ctrlKey || e.altKey || e.metaKey || e.shiftKey)) {
          const shortcut = shortcutAction(actions.groups, e.key);
          if (shortcut) {
            e.preventDefault();
            actions.run(shortcut);
            return;
          }
        }
        // Esc leaves the buttons: focus goes back to the row, which hides them.
        if (e.key !== 'Escape' || !(e.target instanceof HTMLElement)) return;
        if (!e.target.closest('.row-quick')) return;
        e.stopPropagation();
        rowButton.current?.focus();
      }}
    >
      <button
        ref={rowButton}
        type="button"
        className={`flight-row ${state === 'shown' ? 'shown' : ''} row-${shownStatus(flight)}`}
        data-row={rowKey}
        tabIndex={tabStop ? 0 : -1}
        aria-label={`${rowName(flight, { now, placement: state, notes })}${selected ? ', selected' : ''}`}
        // A phone scrolls the list with the finger that would drag a row.
        draggable={!onPhone}
        // Beside the sidebar, so it never covers the row's actions or the next flight.
        data-tip-side="right"
        title={[
          flight.worktree ? `${flight.cwd} (worktree on ${flight.worktree.branch})` : flight.cwd,
          flight.task ? `Task: ${flight.task}` : undefined,
          flight.lastMessage ?? flight.summary,
        ]
          .filter(Boolean)
          .join('\n')}
        onDragStart={(e) => {
          e.dataTransfer.setData(FLIGHT_MIME, flight.id);
          e.dataTransfer.effectAllowed = 'move';
          setFlightDragImage(e.dataTransfer, e.currentTarget.querySelector('.name'));
          onDrag?.(flight.id);
        }}
        onDragEnd={() => onDrag?.(null)}
        // A button's own Space is its click, on the way up; Space selects here instead.
        onKeyUp={(e) => {
          if (e.key === ' ' && onSelect) e.preventDefault();
        }}
        onClick={(e) => {
          if (onSelect && (e.ctrlKey || e.metaKey)) return onSelect(flight, 'toggle');
          if (onSelect && e.shiftKey) return onSelect(flight, 'range');
          // Its pull request's chip is not a button of its own: the row is one (#643).
          if (e.target instanceof Element && e.target.closest('.pr-chip')) {
            return actions.run('showPr');
          }
          if (!onPhone && e.target instanceof Element && e.target.closest('.remembered-chip')) {
            return actions.run('remembered');
          }
          onSelect?.(flight, 'anchor');
          revealFlight(api, flight);
          // One put to sleep in its tile is on screen already, so showing it wakes nothing (#641).
          if (flight.status === 'asleep' && !flight.waking && !flight.wakeFailed) {
            client.wake(flight.id);
          }
        }}
      >
        <span className="row-grip">
          <svg viewBox="0 0 6 12" width="6" height="12" fill="currentColor" aria-hidden="true">
            <circle cx="1.5" cy="2" r="1" />
            <circle cx="4.5" cy="2" r="1" />
            <circle cx="1.5" cy="6" r="1" />
            <circle cx="4.5" cy="6" r="1" />
            <circle cx="1.5" cy="10" r="1" />
            <circle cx="4.5" cy="10" r="1" />
          </svg>
        </span>
        <span className="row-top">
          <span className="name">
            <StatusDot status={shownStatus(flight)} />
            <span className="accent" style={{ background: flight.color }} aria-hidden="true" />
            {flightLabel(flight)}
          </span>
          {flight.role === 'director' && <DirectorMark title={DIRECTOR_TITLE} />}
          {flight.worktree && (
            <span className="branch" title={`Worktree on ${flight.worktree.branch}`}>
              {flight.worktree.branch}
            </span>
          )}
          <PlacementIcon placement={state} />
        </span>
        <span className="meta">
          <span className="status-text">
            {rowStatus(flight, now)}
            {flight.muted && !flight.exit ? ' · muted' : ''}
            {flight.handsOff ? ' · hands off' : ''}
          </span>
          {flight.cpu !== undefined && !flight.exit && (
            <span className="started-by" title={CPU_TITLE}>
              CPU {flight.cpu}%
            </span>
          )}
          {flight.pr && (
            <span className={prChipClass(flight.pr)} title={PR_CHIP_TITLE}>
              {prText(flight.pr)}
            </span>
          )}
          {flight.remembered && (
            <span className="remembered-chip" title={REMEMBERED_TITLE}>
              {rememberedText(flight.remembered)}
            </span>
          )}
          {flight.startedBy === 'assistant' && (
            <span className="started-by" title="The Assistant started this flight for you">
              by Assistant
            </span>
          )}
          <RemoteMark flight={flight} />
          {usesChrome(flight.args) && !flight.exit && (
            <span
              className="started-by"
              title="This flight may use your Chrome, through Claude in Chrome"
            >
              Chrome
            </span>
          )}
          {detail && (
            <span className={`detail${flight.turnError && !flight.exit ? ' turn-error' : ''}`}>
              {detail}
            </span>
          )}
        </span>
        {hooksMissing && (
          <span className="hooks-missing" title={HOOKS_MISSING_HELP}>
            {HOOKS_MISSING_NOTE}
          </span>
        )}
        {showsSessionStartMissing(flight) && (
          <span className="hooks-missing" title={SESSION_START_MISSING_HELP}>
            {SESSION_START_MISSING_NOTE}
          </span>
        )}
        <SetupNotes flight={flight} />
        {overlap && (
          <span className="overlap" title={overlap.title}>
            {overlap.text}
          </span>
        )}
        {conflict && (
          <span className="overlap" title={conflict.title}>
            {conflict.text}
          </span>
        )}
        {flight.merged && <span className="merged">{MERGED_NOTE}</span>}
        {flight.moved && (
          <span className="merged" title={`Packed into ${flight.moved.file}`}>
            {movedText(flight.moved)}
          </span>
        )}
        {flight.continueAt !== undefined && !flight.exit && (
          <span
            className="queued"
            title={`"continue" is typed then, if it is still idle or done. Cancel it from the row's menu.`}
          >
            Continues at {clockTime(flight.continueAt)}
          </span>
        )}
        {asksInBackground(flight) && (
          <span
            className="queued"
            title="Its turn ended on a question for you while its background work runs. Answer in its tile, or it goes on by itself when that work ends."
          >
            Asked you something
          </span>
        )}
        {flight.notTaken && !flight.exit && (
          <span
            className="hooks-missing"
            title="FlightDirector typed a prompt and Claude has not taken it so far. This goes away if it still does. Look at its tile: if the text is in the prompt box, Enter sends it."
          >
            Prompt not taken yet: {flight.notTaken.why}
          </span>
        )}
        {flight.unseen && !flight.exit && (
          <span
            className="queued"
            title="It fell asleep before you looked at its last run. Opening it wakes it."
          >
            Finished, not looked at yet
          </span>
        )}
        {flight.wakeFailed && !flight.exit && (
          <span className="hooks-missing" title={WAKE_FAILED_HELP}>
            Could not wake: {flight.wakeFailed}
          </span>
        )}
        {flight.queued && !flight.exit && (
          <span
            className="queued"
            title={
              flight.status === 'asleep'
                ? "A prompt is kept for it and typed once it is awake. Cancel it from the row's menu."
                : "A prompt waits to be typed when its turn ends. Cancel it from the row's menu."
            }
          >
            {flight.status === 'asleep'
              ? flight.wakeFailed
                ? 'Prompt kept'
                : 'Prompt goes in once it is awake'
              : 'Prompt queued for when it finishes'}
          </span>
        )}
      </button>
      {actions.continuing ? (
        <div className="row-rename" style={{ '--flight-color': flight.color } as CSSProperties}>
          <ContinueForm
            flight={flight}
            onDone={() => {
              actions.endContinue();
              rowButton.current?.focus();
            }}
          />
        </div>
      ) : actions.renaming ? (
        <div className="row-rename" style={{ '--flight-color': flight.color } as CSSProperties}>
          <RenameForm
            flight={flight}
            client={client}
            onDone={() => {
              actions.endRename();
              rowButton.current?.focus();
            }}
          />
        </div>
      ) : actions.asking ? (
        <div className="row-quick asking">
          <FlightConfirm
            flight={flight}
            asking={actions.asking}
            onAnswer={actions.answer}
            returnFocus={() => rowButton.current?.focus()}
          />
        </div>
      ) : (
        // At the row's right edge, over the end of its text only. No tab stops: the list is one,
        // and the row's menu (the Menu key or Shift+F10) has every action.
        <div className="row-quick">
          {directFlightActions(actions.groups).map((a) => (
            <ActionButton key={a.id} action={a} onRun={actions.run} tabIndex={-1} />
          ))}
          <button
            type="button"
            className="small row-more"
            tabIndex={-1}
            aria-haspopup="menu"
            aria-expanded={menu.anchor !== null}
            aria-label={`Actions for ${flightLabel(flight)}`}
            title="More actions. Right-click the row for the same menu."
            onClick={(e) => menu.toggle(e.currentTarget)}
          >
            {'⋯'}
          </button>
        </div>
      )}
      {menu.anchor && (
        <Menu
          anchor={menu.anchor}
          label={`Actions for ${flightLabel(flight)}`}
          groups={actions.groups}
          onPick={actions.run}
          onClose={menu.close}
        />
      )}
    </li>
  );
}

/** Where a flight's tile is on the board: shown, a tab behind another, or in no tile. */
export type TilePlacement = Exclude<Placement, 'popped'>;

export function tilePlacement(
  api: DockviewApi | null,
  flightId: string,
  panel = api?.getPanel(flightId),
): TilePlacement {
  return panel ? (panel.api.isVisible ? 'shown' : 'tab') : 'hidden';
}

type Note = { text: string; title: string } | null | undefined;
const sameNote = (a: Note, b: Note) => a?.text === b?.text && a?.title === b?.title;

/**
 * FlightRow, drawn again only when what it shows changed (#294): a push that changes one flight
 * leaves the other rows as they are. Its notes are new objects on every render, so they are
 * compared by what they say; every other prop must keep its identity while unchanged.
 */
export function sameRowProps<P extends object>(prev: P, next: P): boolean {
  for (const key of new Set([...Object.keys(prev), ...Object.keys(next)])) {
    const a = (prev as Record<string, unknown>)[key];
    const b = (next as Record<string, unknown>)[key];
    if (key === 'overlap' || key === 'conflict') {
      if (!sameNote(a as Note, b as Note)) return false;
    } else if (!Object.is(a, b)) return false;
  }
  return true;
}
export const MemoFlightRow = memo(FlightRow, sameRowProps);

/** Where a flight is on screen, as a small icon; its tooltip says it in words (#204). */
function PlacementIcon({ placement }: { placement: Placement }) {
  const { label, title } = PLACEMENT_TEXT[placement];
  return (
    <span className="placement" title={title}>
      <svg
        viewBox="0 0 12 12"
        width="12"
        height="12"
        fill="none"
        stroke="currentColor"
        aria-hidden="true"
      >
        {placement === 'shown' && (
          <rect x="1.5" y="2.5" width="9" height="7" rx="1" fill="currentColor" />
        )}
        {placement === 'tab' && (
          <>
            <rect x="1.5" y="2.5" width="9" height="7" rx="1" />
            <path d="M1.5 5h9M5.5 2.5V5" />
          </>
        )}
        {placement === 'hidden' && (
          <rect x="1.5" y="2.5" width="9" height="7" rx="1" strokeDasharray="2 1.5" />
        )}
        {placement === 'popped' && <path d="M5 3.5H1.5v7h7V7M7 1.5h3.5V5M10.5 1.5 5.5 6.5" />}
      </svg>
      <span className="sr-only">{label}</span>
    </span>
  );
}

/**
 * A flight's actions for its state (rowActions.ts) and what each does, shared by the sidebar row,
 * its menu, and the list view so they cannot drift.
 */
function useFlightActions(flight: FlightInfo, api: DockviewApi | null, client: DaemonClient) {
  const handlers = useContext(RowHandlersContext);
  if (!handlers) throw new Error('a flight row needs RowHandlersContext from the board');
  const {
    onRemoveWorktree,
    onStop,
    onStopClose,
    onPlace,
    onSaveAsLaunch,
    onHandOff,
    onMove,
    onShowPr,
    onRemembered,
    onResume,
    onRestart,
    onClose,
  } = handlers;
  const popped = useBoard((s) => s.poppedOut.includes(flight.id));
  const [renaming, setRenaming] = useState(false);
  // Picking when to type "continue" after a usage limit (#363).
  const [continuing, setContinuing] = useState(false);
  // A mission knows its Director and members by name, so they keep theirs.
  const inMission = useBoard(
    (s) =>
      flight.constellation !== undefined &&
      s.missions.some((m) => m.id === flight.constellation?.id),
  );
  const groups = flightActionGroups(flight, { popped, inMission });
  // Stop and Remove worktree ask first, on the row (#207), whether they came from a button, the
  // menu, or a key. The question goes when the flight no longer offers the action.
  const [asked, setAsked] = useState<AskedActionId | null>(null);
  const asking = asked !== null && groups.flat().some((a) => a.id === asked) ? asked : null;
  const run = (id: FlightActionId) => {
    if (asksFirst(id)) return setAsked(id);
    switch (id) {
      case 'signIn':
        return useBoard.getState().openSignIn();
      case 'resume':
        return onResume(flight);
      case 'restart':
        return onRestart(flight);
      case 'wake':
        return client.wake(flight.id);
      case 'sleep':
        return useBoard.getState().sleepFlight(flight.id);
      case 'sendPrompt':
        return client.sendPrompt(flight.id);
      case 'popOut':
        return popOut(api, flight);
      case 'place':
        return onPlace(flight);
      case 'rename':
        return setRenaming(true);
      case 'saveAsLaunch':
        return onSaveAsLaunch(flight);
      case 'handOff':
        return onHandOff(flight);
      case 'move':
        // Only the user: never from input window control sent (the palette included).
        if (driving()) return;
        return onMove(flight);
      case 'showPr':
        return onShowPr(flight);
      case 'remembered':
        return onRemembered(flight);
      case 'mute':
        return client.setMuted(flight.id, !flight.muted);
      case 'handsOff':
        // Only the user changes it: never from input window control sent (the palette included).
        if (driving()) return;
        return client.setHandsOff(flight.id, flight.handsOff !== true);
      case 'cancelQueued':
        return useBoard.getState().cancelQueued(flight.id);
      case 'continueAt':
        return setContinuing(true);
      case 'cancelContinue':
        return useBoard.getState().continueFlight(flight.id, null);
      case 'close':
        return onClose(flight);
    }
  };
  return {
    groups,
    run,
    renaming,
    endRename: () => setRenaming(false),
    continuing,
    endContinue: () => setContinuing(false),
    asking,
    answer: (yes: boolean) => {
      setAsked(null);
      if (!yes || asking === null) return;
      if (asking === 'stop') onStop(flight);
      else if (asking === 'stopClose') onStopClose(flight);
      else onRemoveWorktree(flight);
    },
  };
}

/** The question a flight's row asks before Stop or Remove worktree. */
function FlightConfirm({
  flight,
  asking,
  onAnswer,
  returnFocus,
}: {
  flight: FlightInfo;
  asking: AskedActionId;
  onAnswer: (yes: boolean) => void;
  returnFocus?: () => void;
}) {
  return (
    <InlineConfirm
      {...flightConfirm(flight, asking)}
      onAnswer={onAnswer}
      returnFocus={returnFocus}
    />
  );
}

function ActionButton({
  action,
  onRun,
  tabIndex,
}: {
  action: MenuItem<FlightActionId>;
  onRun: (id: FlightActionId) => void;
  tabIndex?: number;
}) {
  return (
    <button
      type="button"
      className="small"
      tabIndex={tabIndex}
      aria-pressed={action.pressed}
      title={action.title}
      onClick={() => onRun(action.id)}
    >
      {action.label}
    </button>
  );
}

/**
 * A flight's actions for the list view, compact as on a sidebar row (#248): the one used most
 * (Stop, or Resume or Start again) as a button, and every action in the menu of the "more" button
 * beside it, with the list view's own `extra` items (Folder, Copy path) before the ones that end
 * or remove something.
 */
export function FlightRowActions<Extra extends string>({
  flight,
  api,
  client,
  extra,
}: {
  flight: FlightInfo;
  api: DockviewApi | null;
  client: DaemonClient;
  extra?: { items: MenuItem<Extra>[]; run: (id: Extra) => void };
}) {
  const actions = useFlightActions(flight, api, client);
  const menu = useMenu();
  if (actions.continuing) {
    return <ContinueForm flight={flight} onDone={actions.endContinue} />;
  }
  if (actions.renaming) {
    return <RenameForm flight={flight} client={client} onDone={actions.endRename} />;
  }
  if (actions.asking) {
    return (
      <span className="row-actions-end">
        <FlightConfirm flight={flight} asking={actions.asking} onAnswer={actions.answer} />
      </span>
    );
  }
  const own = new Set<string>(actions.groups.flat().map((a) => a.id));
  const groups: MenuItem<FlightActionId | Extra>[][] = extra
    ? [...actions.groups.slice(0, -1), extra.items, ...actions.groups.slice(-1)]
    : actions.groups;
  return (
    <span className="row-actions-end">
      {directFlightActions(actions.groups).map((a) => (
        <ActionButton key={a.id} action={a} onRun={actions.run} />
      ))}
      <button
        type="button"
        className="small row-more"
        aria-haspopup="menu"
        aria-expanded={menu.anchor !== null}
        aria-label={`Actions for ${flightLabel(flight)}`}
        title="More actions"
        onClick={(e) => menu.toggle(e.currentTarget)}
      >
        {'⋯'}
      </button>
      {menu.anchor && (
        <Menu
          anchor={menu.anchor}
          label={`Actions for ${flightLabel(flight)}`}
          groups={groups}
          onPick={(id) =>
            own.has(id) ? actions.run(id as FlightActionId) : extra?.run(id as Extra)
          }
          onClose={menu.close}
        />
      )}
    </span>
  );
}

/** A time of day as the PC shows it, such as 3:00 PM, with the day when it is not today. */
export function clockTime(at: number, now = Date.now()): string {
  const when = new Date(at);
  const time = when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return when.toDateString() === new Date(now).toDateString()
    ? time
    : `${when.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`;
}

/**
 * The next time this clock time (HH:MM) comes round, in ms; null for a time that cannot be read.
 * Pure.
 */
export function nextClockTime(value: string, now: number): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  const at = new Date(now);
  at.setHours(Number(m[1]), Number(m[2]), 0, 0);
  if (at.getTime() <= now) at.setDate(at.getDate() + 1);
  return at.getTime();
}

/** HH:MM for a time input, from ms. */
const hhmm = (at: number) => {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/**
 * When to type continue for the time in the field: the reset time itself, rounded up to the
 * minute, while the field still shows it (it can be days away, which a clock time cannot say);
 * otherwise the next time the field's clock time comes round (#429). Pure.
 */
export function continueTime(
  value: string,
  resetAt: number | undefined,
  now: number,
): number | null {
  if (resetAt !== undefined && resetAt > now && value === hhmm(resetAt)) {
    return Math.ceil(resetAt / 60_000) * 60_000;
  }
  return nextClockTime(value, now);
}

/**
 * When to type continue at a flight's usage-limit reset, for "Continue every flight...": the reset
 * rounded up to the minute; now, once the reset has passed (#451); or null for a reset further off
 * than the daemon takes (CONTINUE_WITHIN_MS), which only the row's own Continue at... can pick.
 * Pure.
 */
export function continueAtReset(resetAt: number, now: number): number | null {
  if (resetAt <= now) return now;
  const at = Math.ceil(resetAt / 60_000) * 60_000;
  return at - now > CONTINUE_WITHIN_MS ? null : at;
}

/**
 * The time Continue at... opens with: the reset time Claude Code gave while it is still ahead,
 * a minute from now once it has passed (#451), otherwise an hour from now. Pure.
 */
export function continueFieldStart(resetAt: number | undefined, now: number): string {
  if (resetAt === undefined) return hhmm(now + 3_600_000);
  return hhmm(resetAt > now ? resetAt : now + 60_000);
}

/**
 * When to type "continue" into a flight a usage limit stopped (#363): the reset time Claude Code
 * gave when it gave one, otherwise an hour from now, as the next time that clock time comes round.
 */
function ContinueForm({ flight, onDone }: { flight: FlightInfo; onDone: () => void }) {
  const [value, setValue] = useState(() => continueFieldStart(flight.limit?.resetAt, Date.now()));
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const at = continueTime(value, flight.limit?.resetAt, Date.now());
  return (
    <form
      className="rename"
      onSubmit={(e) => {
        e.preventDefault();
        if (at === null) return;
        useBoard.getState().continueFlight(flight.id, at);
        onDone();
      }}
    >
      <input
        ref={input}
        type="time"
        aria-label="Continue at"
        title={
          flight.limit?.resetAt
            ? 'When its usage limit resets, as Claude Code said'
            : 'Claude Code did not say when the limit resets: pick a time'
        }
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onDone();
          }
        }}
      />
      <button type="submit" className="small" disabled={at === null}>
        Continue then
      </button>
      <button type="button" className="small" onClick={onDone}>
        Cancel
      </button>
    </form>
  );
}

/** Rename a flight in place. Saving an empty name goes back to the folder name. */
function RenameForm({
  flight,
  client,
  onDone,
}: {
  flight: FlightInfo;
  client: DaemonClient;
  onDone: () => void;
}) {
  const [value, setValue] = useState(flight.name ?? '');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  return (
    <form
      className="rename"
      onSubmit={(e) => {
        e.preventDefault();
        const name = value.trim();
        client.setName(flight.id, name === '' ? null : name);
        onDone();
      }}
    >
      <input
        ref={input}
        aria-label="Flight name"
        placeholder={flightTitle(flight.cwd)}
        maxLength={80}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onDone();
          }
        }}
      />
      <button type="submit" className="small">
        Save
      </button>
      <button type="button" className="small" onClick={onDone}>
        Cancel
      </button>
    </form>
  );
}
