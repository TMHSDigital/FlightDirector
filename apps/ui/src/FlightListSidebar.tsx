// Parts of the flight list's sidebar, out of Board.tsx (#304): the permissions waiting on the
// user, the Clear exited and Clear finished line, and the controls and footer at its foot; and the
// mark and the buttons that start things, at its top.
import {
  type FlightInfo,
  type LayoutsState,
  type MissionInfo,
  type PermissionAnswer,
  type PermissionCard,
  type QuestionAnswer,
  resolveHotkeys,
} from '@fd/shared';
import type { DockviewApi } from 'dockview-react';
import { type Ref, type RefObject, useEffect, useRef, useState } from 'react';
import markUrl from '../../../docs/brand/mark.svg';
import { missionOver } from './constellation';
import { waitingInTile } from './expiredCards';
import { InlineConfirm } from './InlineConfirm';
import { LayoutPicker } from './LayoutPicker';
import { flightLabel, PRESETS, type Preset } from './layout';
import { NewFlightIcon } from './NewFlightIcon';
import { commandWords, PermissionCards } from './PermissionCards';
import { clearExitedTitle } from './pendingClose';
import { QuestionCards } from './QuestionCards';
import { RecordingLeft } from './RecordingLeft';
import type { SettingsPage } from './SettingsDialog';
import { SignInStatus } from './SignInStatus';
import { clearFinishedConfirm } from './selection';
import { useBoard } from './store';
import { UsageMeter } from './UsageMeter';
import type { SidePanelState } from './useSidePanel';

/**
 * On a phone (at the PC the list has a line for each, WaitingLines): every flight's permission cards, above the part of the sidebar that scrolls, so each prompt is
 * answered in one place; and the cards that timed out, whose flight still asks in its tile (#249).
 */
export function SidebarPermissions({
  cards,
  inTile,
  onAnswer,
  onAnswerQuestion,
  onShow,
  onDismiss,
}: {
  cards: PermissionCard[];
  inTile: PermissionCard[];
  onAnswer: (cardId: string, answer: PermissionAnswer) => Promise<void>;
  /** Answer a question card (#637). */
  onAnswerQuestion: (cardId: string, answer: QuestionAnswer) => Promise<void>;
  onShow: (flightId: string) => void;
  /** The user has read that a call was not run (#705). */
  onDismiss: (flightId: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const flights = useBoard((s) => s.flights);
  const questions = useBoard((s) => s.questions);
  // A question card that timed out while its menu is still open in the tile (#665).
  const askedInTile = waitingInTile(
    useBoard((s) => s.expiredQuestions),
    flights,
  );
  const waiting = cards.length + inTile.length + questions.length + askedInTile.length;
  const lapsed = flights.filter((f) => f.lapsed);
  if (waiting === 0 && lapsed.length === 0) return null;
  if (waiting === 0) {
    return (
      <section className="flight-permissions">
        <div className="flight-permissions-cards">
          <Lapsed flights={lapsed} onShow={onShow} onDismiss={onDismiss} />
        </div>
      </section>
    );
  }
  return (
    <section className="flight-permissions">
      <div className="section-label">
        Waiting on you <span className="count">{waiting}</span>
        <CardsBelow box={box} cards={waiting + lapsed.length} />
      </div>
      <div className="flight-permissions-cards" ref={box}>
        <QuestionCards cards={questions} onAnswer={onAnswerQuestion} onShow={onShow} />
        <PermissionCards name="Flights" cards={cards} onAnswer={onAnswer} onShow={onShow} />
        {askedInTile.length > 0 && (
          <ul className="permission-expired">
            {askedInTile.map((card) => {
              const flight = flights.find((f) => f.id === card.flightId);
              return (
                <li key={card.id}>
                  <span>
                    <strong>{flight ? flightLabel(flight) : 'A flight'}</strong> still asks you a
                    question
                    {card.questions[0] ? `: “${card.questions[0].question}”` : ''}. Its card timed
                    out, so answer in its tile.
                  </span>
                  <button type="button" onClick={() => onShow(card.flightId)}>
                    Go to tile
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {inTile.length > 0 && (
          <ul className="permission-expired">
            {inTile.map((card) => {
              const flight = flights.find((f) => f.id === card.flightId);
              return (
                <li key={card.id}>
                  <span>
                    <strong>{flight ? flightLabel(flight) : 'A flight'}</strong> still asks to use{' '}
                    {card.tool}. Its card timed out, so answer in its tile.
                  </span>
                  <button type="button" onClick={() => onShow(card.flightId)}>
                    Go to tile
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <Lapsed flights={lapsed} onShow={onShow} onDismiss={onDismiss} />
      </div>
    </section>
  );
}

/** How many waiting cards are below what shows, on a button that goes to the next one (#733). */
function CardsBelow({ box, cards }: { box: RefObject<HTMLDivElement | null>; cards: number }) {
  const [below, setBelow] = useState<HTMLElement[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a card that comes or goes is counted anew
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const count = () => {
      const end = el.getBoundingClientRect().bottom;
      const next = [...el.querySelectorAll<HTMLElement>(':scope > ul > li, .permission-lapsed li')]
        // One of which only its top edge shows is still to be found.
        .filter((card) => card.getBoundingClientRect().top > end - 24);
      setBelow((old) =>
        old.length === next.length && old.every((c, i) => c === next[i]) ? old : next,
      );
    };
    count();
    el.addEventListener('scroll', count, { passive: true });
    const sizes = new ResizeObserver(count);
    sizes.observe(el);
    for (const list of el.children) sizes.observe(list);
    return () => {
      el.removeEventListener('scroll', count);
      sizes.disconnect();
    };
  }, [box, cards]);
  if (below.length === 0) return null;
  return (
    <button
      type="button"
      className="quiet small cards-more"
      title="Go to the next card"
      onClick={() => below[0]?.scrollIntoView({ block: 'start' })}
    >
      {below.length} more below
    </button>
  );
}

/**
 * Calls that asked the user and were not run (#705): which flight, what it was, and why, until
 * read. Not red, since nothing waits on the user any more.
 */
export function Lapsed({
  flights,
  onShow,
  onDismiss,
}: {
  flights: readonly FlightInfo[];
  onShow: (flightId: string) => void;
  onDismiss: (flightId: string) => void;
}) {
  if (flights.length === 0) return null;
  return (
    <div className="permission-lapsed" role="status">
      <div className="section-label">
        Not run <span className="count">{flights.length}</span>
      </div>
      <ul className="permission-expired">
        {flights.map(({ lapsed, ...flight }) =>
          lapsed ? (
            <li key={flight.id}>
              <span>
                {lapsed.allowed ? (
                  <>
                    Claude Code did not take your Allow for <strong>{flightLabel(flight)}</strong>,
                    so this was not run:
                  </>
                ) : (
                  <>
                    Nobody answered <strong>{flightLabel(flight)}</strong> in time, so it went on
                    without running this:
                  </>
                )}
              </span>
              <code className="permission-what" title={lapsed.summary}>
                {lapsed.summary ? commandWords(lapsed.summary) : lapsed.tool}
              </code>
              <div className="row">
                <button
                  type="button"
                  title="Show this flight. Tell it there if you still want this."
                  onClick={() => {
                    onShow(flight.id);
                    onDismiss(flight.id);
                  }}
                >
                  Go to tile
                </button>
                <button type="button" onClick={() => onDismiss(flight.id)}>
                  Dismiss
                </button>
              </div>
            </li>
          ) : null,
        )}
      </ul>
    </div>
  );
}

/**
 * Clear exited and Clear finished, under the list, not in it: never scrolled away, never covered
 * by the Undo line, which shows in their place while it is up (#283).
 */
export function ListClear({
  exited,
  finished,
  missions,
  asking,
  onAsk,
  onClearExited,
  onClearFinished,
}: {
  exited: FlightInfo[];
  /** Done or idle flights in no mission, which Clear finished stops and closes (#247). */
  finished: FlightInfo[];
  missions: MissionInfo[];
  /** Whether Clear finished is asking first. */
  asking: boolean;
  onAsk: (asking: boolean) => void;
  onClearExited: () => void;
  onClearFinished: (flights: FlightInfo[]) => void;
}) {
  const undo = useBoard((s) => s.undo);
  if (undo || (exited.length === 0 && finished.length === 0)) return null;
  return (
    <div className="list-clear">
      {exited.length > 0 && (
        <button
          type="button"
          className="small"
          title={clearExitedTitle(
            exited,
            missions.filter(missionOver).map((m) => m.id),
          )}
          onClick={onClearExited}
        >
          Clear exited ({exited.length})
        </button>
      )}
      {finished.length > 0 &&
        (asking ? (
          <span className="clear-exited">
            <InlineConfirm
              {...clearFinishedConfirm(finished)}
              onAnswer={(yes) => {
                onAsk(false);
                if (yes) onClearFinished(finished);
              }}
            />
          </span>
        ) : (
          <button
            type="button"
            className="small"
            title="Stop every flight whose run is done or idle (in no mission) and remove it from the list, with one Undo. Asks once first."
            onClick={() => onAsk(true)}
          >
            Clear finished ({finished.length})
          </button>
        ))}
    </div>
  );
}

/**
 * The foot of the sidebar: the layout presets and the list view, the side panel's views, saved
 * layouts, Claude Code's sign-in, and Settings, the version, and the guide.
 */
export function SidebarFoot({
  api,
  listView,
  onListView,
  currentPreset,
  onPreset,
  side,
  saveLayouts,
  onSettings,
  onActivity,
  onHelp,
}: {
  api: DockviewApi | null;
  listView: boolean;
  onListView: () => void;
  /** The preset the board is laid out as now, if any. */
  currentPreset: Preset | null;
  onPreset: (preset: Preset) => void;
  side: SidePanelState;
  saveLayouts: (state: LayoutsState) => void;
  onSettings: (page: SettingsPage | 'last') => void;
  onActivity: () => void;
  onHelp: () => void;
}) {
  const hotkeys = resolveHotkeys(useBoard((s) => s.settings));
  const update = useBoard((s) => s.update);
  // Detailed logging writes to disk at any level but Off: the foot says so while it is on (#453).
  const logging = useBoard((s) => (s.settings.logging?.level ?? 'off') !== 'off');
  // Errors the daemon hit and carried on from, until read in Settings, Logs (#524). Amber: red is
  // for a flight that needs you.
  const errors = useBoard((s) => s.daemonErrors);
  // Record a bug (#521): its countdown in place of Logging, then a reminder to copy it.
  const recording = useBoard((s) => s.recording);
  const recordedUncopied = useBoard(
    (s) =>
      s.recording.active === null &&
      s.recording.last !== null &&
      s.recordingCopied !== s.recording.last.until,
  );
  return (
    <>
      <div className="sidebar-controls">
        <div className="control-row">
          <span className="control-label" aria-hidden="true">
            Layout
          </span>
          <fieldset className="seg">
            <legend className="sr-only">Layout</legend>
            {PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                title={`${p} tile${p === 1 ? '' : 's'} (${hotkeys[`preset${p}`]})`}
                className={!listView && currentPreset === p ? 'on' : ''}
                aria-pressed={!listView && currentPreset === p}
                onClick={() => onPreset(p)}
              >
                {p}
              </button>
            ))}
            <button
              type="button"
              className={listView ? 'on' : ''}
              title={`List view (${hotkeys.listView})`}
              aria-pressed={listView}
              onClick={onListView}
            >
              List
            </button>
          </fieldset>
        </div>
        <div className="control-row">
          <span className="control-label" aria-hidden="true">
            Panel
          </span>
          <fieldset className="seg">
            <legend className="sr-only">Side panel</legend>
            <button
              type="button"
              className={side.shown && side.view === 'files' ? 'on' : ''}
              title={`Files (${hotkeys.filesPanel})`}
              aria-pressed={side.shown && side.view === 'files'}
              onClick={() => side.showView('files')}
            >
              Files
            </button>
            <button
              type="button"
              className={side.shown && side.view === 'git' ? 'on' : ''}
              title={`Git (${hotkeys.gitPanel} shows or hides the panel)`}
              aria-pressed={side.shown && side.view === 'git'}
              onClick={() => side.showView('git')}
            >
              Git
            </button>
          </fieldset>
        </div>
        <LayoutPicker api={api} saveLayouts={saveLayouts} />
      </div>
      <SignInStatus />
      <UsageMeter />
      <div className="sidebar-footer">
        <button
          type="button"
          className="quiet small"
          title="What happened across all flights and missions since FlightDirector started"
          onClick={onActivity}
        >
          Activity
        </button>
        <button
          type="button"
          className="quiet small"
          title="Notifications, font size, hotkeys, worktrees, missions, the Assistant, device access, Claude Code, updates, logs, and about"
          onClick={() => onSettings('last')}
        >
          Settings
        </button>
        {update && <span className="version">v{update.current}</span>}
        {recording.active ? (
          <button
            type="button"
            className="quiet small logging-on"
            title="Record a bug is logging at Debug. Settings, Logs stops it and copies the diagnostics."
            onClick={() => onSettings('logs')}
          >
            Recording <RecordingLeft until={recording.active.until} />
          </button>
        ) : (
          logging && (
            <button
              type="button"
              className="quiet small logging-on"
              title="Detailed logging is on: what the app does is written to the logs folder, up to 100 MB a run. Settings, Logs turns it off."
              onClick={() => onSettings('logs')}
            >
              Logging
            </button>
          )
        )}
        {recordedUncopied && (
          <button
            type="button"
            className="quiet small logging-on"
            title="The recording has ended. Settings, Logs copies its diagnostics for your bug report."
            onClick={() => onSettings('logs')}
          >
            Recorded
          </button>
        )}
        {errors > 0 && (
          <button
            type="button"
            className="quiet small logging-on"
            title="The daemon hit errors and carried on. Settings, Logs lists them, with Copy diagnostics for a bug report."
            onClick={() => onSettings('logs')}
          >
            {errors === 1 ? '1 error' : `${errors} errors`}
          </button>
        )}
        {update?.available && (
          <button
            type="button"
            className="quiet small update-link"
            title={`Version ${update.available.version} is built. Open Settings to restart into it.`}
            onClick={() => onSettings('updates')}
          >
            Update ready
          </button>
        )}
        <button
          type="button"
          className="sidebar-help"
          aria-label="How FlightDirector works"
          title={`How FlightDirector works: a guide to everything on the board (${hotkeys.help})`}
          onClick={onHelp}
        >
          ?
        </button>
      </div>
    </>
  );
}

/** The top of the sidebar: the mark, then Launch, + Flight, Mission, and collapse, on one line. */
export function SidebarTop({
  onLaunch,
  onAddFlight,
  collapseRef,
  onCollapse,
  addError,
}: {
  onLaunch: (kind: 'flights' | 'mission') => void;
  onAddFlight: () => void;
  /** The collapse button, which takes focus back when the list was collapsed by a click. */
  collapseRef: Ref<HTMLButtonElement>;
  onCollapse: () => void;
  /** Why the last + Flight failed, if it did. */
  addError: string | null;
}) {
  const hotkeys = resolveHotkeys(useBoard((s) => s.settings));
  return (
    <>
      <div className="brand-bar">
        <img src={markUrl} alt="" />
        <span className="wordmark">FLIGHT DIRECTOR</span>
        {/* At the bar's end, level with the wordmark: the row below is only the ways to start. */}
        <button
          type="button"
          className="sidebar-collapse"
          ref={collapseRef}
          aria-label="Collapse the flight list"
          title={`Collapse the flight list to a rail of status dots (${hotkeys.sidebar})`}
          onClick={onCollapse}
        >
          &laquo;
        </button>
      </div>
      <div className="add-flight">
        {/* One line that never wraps: Launch and Mission share it evenly around + Flight. */}
        <div className="add-flight-row">
          <button
            type="button"
            onClick={() => onLaunch('flights')}
            title={`Launch flights in several folders, or a saved launch (${hotkeys.launch})`}
          >
            Launch
          </button>
          <button
            type="button"
            className="primary new-flight icon-only"
            onClick={() => onAddFlight()}
            aria-label="+ Flight"
            title="+ Flight: start a flight in a folder"
          >
            <NewFlightIcon />
          </button>
          <button
            type="button"
            onClick={() => onLaunch('mission')}
            title={`New mission: a Flight Director plans a crew on one repo, runs it, and lands the result (${hotkeys.mission})`}
          >
            Mission
          </button>
        </div>
        {addError && <p className="error">{addError}</p>}
      </div>
    </>
  );
}
