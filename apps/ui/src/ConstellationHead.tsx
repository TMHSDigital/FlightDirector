import {
  type ConstellationRef,
  errorText,
  type FlightInfo,
  landingBranch,
  type MissionInfo,
  type Overlap,
  type PermissionAnswer,
} from '@fd/shared';
import { useContext, useRef, useState } from 'react';
import { MissionContext } from './boardContext';
import {
  collapsedMissionLine,
  missionFlightsToClose,
  missionOver,
  missionPhaseText,
  missionRowName,
  noteLine,
  overlapCount,
} from './constellation';
import { missionRowKey } from './flightList';
import { InlineConfirm } from './InlineConfirm';
import { Menu, useMenu } from './Menu';
import { MissionControls } from './MissionControls';
import { PermissionCards } from './PermissionCards';
import { onPhone } from './phone';
import { abandonConfirm, type MissionActionId, missionActionGroups } from './rowActions';
import { useBoard } from './store';

const NO_NOTES: never[] = [];

/**
 * A constellation's heading in the sidebar (docs/SPEC.md, Constellation): its name, base, and
 * member count, what needs a look (shared files, predicted conflicts, members merged), and the
 * notes its members posted on the board, opened on demand. A mission's heading also collapses its
 * group to one line (its name, phase, and how many flights need you), and closes an ended
 * mission's exited flights. Its menu (right-click, the Menu key, Shift+F10, or its "more" button)
 * has all of that and Abandon. A mission's name is the heading's row in the list's keys (#205):
 * the one tab stop of the heading, with the arrow, Close mission, and "more" left to Left and
 * Right and the menu.
 */
/** The crew a plan asks for, in words: "3 members". */
function planCrew(mission: MissionInfo): string {
  const n = mission.plan?.members.length ?? 0;
  return n === 1 ? '1 member' : `${n} members`;
}

export function ConstellationHead({
  constellation,
  base,
  members,
  overlaps,
  onAnswerPermission,
  onOpenMission,
  collapsed,
  onToggleCollapsed,
  onCloseMission,
  onError,
  tabStop,
}: {
  constellation: ConstellationRef;
  base: string | null;
  members: readonly FlightInfo[];
  overlaps: ReadonlyMap<string, readonly Overlap[]>;
  /** A mission's permission cards (step 4). */
  onAnswerPermission: (
    missionId: string,
    cardId: string,
    answer: PermissionAnswer,
  ) => Promise<void>;
  /** Open a mission's view in a tile (step 5). */
  onOpenMission: (missionId: string, name: string) => void;
  /** Whether a mission's group shows only this heading (remembered in layouts.json). */
  collapsed: boolean;
  /** Null while the flight list is filtered: the group is open then, to show what matches. */
  onToggleCollapsed: (() => void) | null;
  /** Remove an ended mission's exited flights from the list. */
  onCloseMission: (missionId: string) => void;
  /** Say what could not be done, at the foot of the flight list. */
  onError: (text: string) => void;
  /** Whether Tab stops on a mission's heading: one row of the flight list does (#205). */
  tabStop: boolean;
}) {
  const notes = useBoard((s) => s.boardNotes[constellation.id] ?? NO_NOTES);
  // A constellation led by a Flight Director is a mission.
  const mission = useBoard((s) => s.missions.find((m) => m.id === constellation.id));
  const [open, setOpen] = useState(false);
  const [abandoning, setAbandoning] = useState(false);
  const nameButton = useRef<HTMLButtonElement>(null);
  const missionActions = useContext(MissionContext);
  const menu = useMenu();
  const shared = overlapCount(members, overlaps);
  const conflicted = members.filter((f) => !f.merged && f.conflicts?.length).length;
  const merged = members.filter((f) => f.merged).length;
  const landing = landingBranch(constellation.name);
  const line = mission && collapsed ? collapsedMissionLine(mission, members) : null;
  const closable =
    mission && missionOver(mission) ? missionFlightsToClose(mission.id, members).length : 0;
  const runMenu = (id: MissionActionId) => {
    if (!mission) return;
    if (id === 'open') onOpenMission(mission.id, mission.name);
    else if (id === 'collapse') onToggleCollapsed?.();
    else if (id === 'close') onCloseMission(mission.id);
    // Abandon asks first, on the heading itself (#207).
    else setAbandoning(true);
  };
  const abandon = (yes: boolean) => {
    setAbandoning(false);
    if (!yes || !mission) return;
    missionActions
      ?.abandon(mission.id)
      .catch((err: unknown) => onError(`Could not abandon the mission: ${errorText(err)}`));
  };
  const asking = abandoning && mission && !missionOver(mission) ? mission : null;
  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: opens the menu its "more" button also opens, for right-click and the Menu key */}
      <div
        className={`constellation-head${line ? ' collapsed' : ''}${line?.needs ? ' needs-you' : ''}`}
        onContextMenu={mission ? menu.onContextMenu : undefined}
        onKeyDown={mission ? menu.onKeyDown : undefined}
        title={
          mission
            ? `Mission ${mission.name}: ${mission.goal}\nThe work lands on ${mission.base}`
            : // With no mission there is no Flight Director to merge the members' work anywhere.
              `Constellation ${constellation.name}${base ? `, from ${base}` : ''}`
        }
      >
        {mission && (
          <button
            type="button"
            className="mission-toggle"
            tabIndex={-1}
            aria-expanded={!collapsed}
            aria-label={`${mission.name}: ${collapsed ? 'show' : 'hide'} its flights`}
            title={
              !onToggleCollapsed
                ? 'Open while the list is filtered'
                : collapsed
                  ? "Show this mission's flights"
                  : 'Collapse this mission to one line'
            }
            disabled={!onToggleCollapsed}
            onClick={onToggleCollapsed ?? undefined}
          />
        )}
        {mission ? (
          <button
            type="button"
            className="constellation-name mission-open"
            ref={nameButton}
            data-row={missionRowKey(mission.id)}
            tabIndex={tabStop ? 0 : -1}
            aria-label={missionRowName(mission, members, collapsed)}
            title="Open the mission view: its plan, crew, permissions, and log"
            onClick={() => onOpenMission(mission.id, mission.name)}
          >
            {constellation.name}
          </button>
        ) : (
          <span className="constellation-name">{constellation.name}</span>
        )}
        {asking ? (
          <InlineConfirm
            {...abandonConfirm(asking)}
            onAnswer={abandon}
            returnFocus={() => nameButton.current?.focus()}
          />
        ) : line ? (
          <>
            <span className={`collapsed-phase phase-${mission?.phase}`}>{line.phase}</span>
            {line.needs && <span className="collapsed-needs">{line.needs}</span>}
          </>
        ) : (
          (mission?.base ?? base) && (
            <span className="constellation-base">on {mission?.base ?? base}</span>
          )
        )}
        {!asking && <span className="count">{members.length}</span>}
        {mission && !asking && (
          <button
            type="button"
            className="small row-more"
            tabIndex={-1}
            aria-haspopup="menu"
            aria-expanded={menu.anchor !== null}
            aria-label={`Actions for the mission ${mission.name}`}
            title="More actions. Right-click the heading for the same menu."
            onClick={(e) => menu.toggle(e.currentTarget)}
          >
            {'⋯'}
          </button>
        )}
      </div>
      {mission && menu.anchor && (
        <Menu
          anchor={menu.anchor}
          label={`Actions for the mission ${mission.name}`}
          groups={missionActionGroups(mission, { collapsed, closable }).map((group) =>
            group.filter((item) => item.id !== 'collapse' || onToggleCollapsed !== null),
          )}
          onPick={runMenu}
          onClose={menu.close}
        />
      )}
      {!line && (
        <>
          {mission && (
            <div className={`mission-phase phase-${mission.phase}`} aria-live="polite">
              {missionPhaseText(mission)}
            </div>
          )}
          {/* At the PC they are among what waits on the user, at the top of the list (#770). */}
          {onPhone && mission && (
            <PermissionCards
              mission
              name={mission.name}
              cards={mission.permissions}
              onAnswer={(cardId, answer) => onAnswerPermission(mission.id, cardId, answer)}
            />
          )}
          {mission && (mission.phase === 'stopped' || mission.landRefused) && (
            <MissionControls
              mission={mission}
              director={members.find((f) => f.id === mission.directorId)}
            />
          )}
          {/* The plan is reviewed in the mission view, which has room for it (#255). */}
          {mission?.phase === 'approval' && (
            <div className="plan-ready">
              <span>Plan ready: {planCrew(mission)}. Nothing starts until you approve it.</span>
              <button
                type="button"
                className="primary small"
                onClick={() => onOpenMission(mission.id, mission.name)}
              >
                Review plan
              </button>
            </div>
          )}
          <div className="constellation-status">
            {shared > 0 && (
              <span
                className="warn"
                title="Files more than one member edited. Merging them may conflict."
              >
                {shared} shared file{shared === 1 ? '' : 's'}
              </span>
            )}
            {conflicted > 0 && (
              <span
                className="warn"
                title="Members whose committed work would conflict if merged today"
              >
                {conflicted} would conflict
              </span>
            )}
            {merged > 0 && (
              <span title={`Members whose work is in ${landing}`}>{merged} merged</span>
            )}
            <button
              type="button"
              className="constellation-notes-toggle"
              aria-expanded={open}
              title="Notes the members posted on their shared board"
              onClick={() => setOpen((o) => !o)}
            >
              {open ? 'Hide notes' : `Notes${notes.length > 0 ? ` (${notes.length})` : ''}`}
            </button>
          </div>
          {open && (
            <ol className="constellation-notes" aria-label={`${constellation.name} board notes`}>
              {notes.length === 0 ? (
                <li className="empty">
                  No notes yet. Members post here to tell each other what they are changing.
                </li>
              ) : (
                notes.map((n) => {
                  const line = noteLine(n);
                  return (
                    <li key={n.id}>
                      <span className="who">{line.who}</span>
                      <span className="when">{line.when}</span>
                      <p>{line.text}</p>
                    </li>
                  );
                })
              )}
            </ol>
          )}
        </>
      )}
    </>
  );
}
