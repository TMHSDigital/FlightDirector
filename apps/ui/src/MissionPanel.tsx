import {
  errorText,
  type FlightInfo,
  type FlightTokens,
  type MissionLogEntry,
  type MissionPlan,
  type PermissionAnswer,
  tokenTotal,
} from '@fd/shared';
import { memo, useEffect, useState } from 'react';
import {
  crewRows,
  filterLog,
  logKinds,
  logLabel,
  missionOnBoard,
  missionOver,
  missionPhaseText,
  SETTING_UP_TITLE,
} from './constellation';
import { MissionControls } from './MissionControls';
import { canForgetMission, MissionForget } from './MissionForget';
import { PermissionCards } from './PermissionCards';
import { PlanCard } from './PlanCard';
import { StatusDot } from './StatusDot';
import { shownStatus } from './shownStatus';
import { useBoard } from './store';
import { tokensText, tokensTitle } from './time';

/** What the mission view does, from the board. */
export interface MissionActions {
  /** Fetch a mission's full log into the store (live lines are added as they come). */
  loadLog: (missionId: string) => Promise<void>;
  approvePlan: (missionId: string, plan: MissionPlan) => Promise<void>;
  changePlan: (missionId: string, text: string) => Promise<void>;
  answerPermission: (missionId: string, cardId: string, answer: PermissionAnswer) => Promise<void>;
  /** Show a flight on the board. */
  showFlight: (flightId: string) => void;
  /** Abandon a mission that has not landed. */
  abandon: (missionId: string) => Promise<void>;
  /** Resume an exited flight in place (a stopped mission's Director). */
  resumeFlight: (flight: FlightInfo) => void;
  /** Open Launch on Mission, filled in like this one (#362); nothing starts until Start. */
  again?: (missionId: string) => void;
  /**
   * Remove a mission that has ended from history and delete its log (#444). Absent on the phone,
   * where nothing is removed.
   */
  forget?: (missionId: string) => Promise<void>;
  /** Pause a mission that is not over, or resume it (#510). Absent on the phone. */
  pause?: (missionId: string, paused: boolean) => Promise<void>;
}

const NO_LOG: MissionLogEntry[] = [];

// Made once: a formatter per line made a 2,000-line log take a fifth of a second to draw (#290).
const CLOCK = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const FULL = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const DAY = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });

/** When a log line was written: the time, and the day too unless it is `today`. */
/** A mission's tokens: its Director's and every member's added up, or null before any (#611). */
export function missionTokens(
  missionId: string,
  flights: readonly FlightInfo[],
): FlightTokens | null {
  let sum: FlightTokens | null = null;
  for (const f of flights) {
    if (f.constellation?.id !== missionId || !f.tokens) continue;
    const t = f.tokens;
    sum = sum
      ? {
          input: sum.input + t.input,
          output: sum.output + t.output,
          cacheRead: sum.cacheRead + t.cacheRead,
          cacheWrite: sum.cacheWrite + t.cacheWrite,
        }
      : { ...t };
  }
  return sum;
}

function time(at: number, today: string): string {
  const when = new Date(at);
  const clock = CLOCK.format(when);
  if (when.toDateString() === today) return clock;
  return `${DAY.format(when)} ${clock}`;
}

/**
 * The log, newest first, drawn again only when it or the kind shown changes, not on every flight
 * push. Keyed by each line's own content: the log is cut from the front once it is full, so a
 * line's place in it is not stable.
 */
const MissionLog = memo(function MissionLog({
  log,
  kind,
}: {
  log: readonly MissionLogEntry[];
  kind: MissionLogEntry['kind'] | null;
}) {
  const today = new Date().toDateString();
  const seen = new Map<string, number>();
  return (
    <ol className="mission-log">
      {filterLog(log, kind).map(({ entry: e }) => {
        const base = `${e.at}|${e.kind}|${e.member ?? ''}|${e.text}`;
        const n = (seen.get(base) ?? 0) + 1;
        seen.set(base, n);
        return (
          <li key={`${base}|${n}`} className={`log-${e.kind}`}>
            <span className="log-when" title={FULL.format(e.at)}>
              {time(e.at, today)}
            </span>
            <span className="log-kind">{logLabel(e.kind)}</span>
            <span className="log-text">
              {e.member && <strong>{e.member} </strong>}
              {e.text}
            </span>
          </li>
        );
      })}
    </ol>
  );
});

/**
 * A mission at a glance (docs/SPEC.md, Flight Director, step 5), in a tile beside the flights:
 * the goal and phase, the plan, permissions waiting on you, the crew, and the log, newest first,
 * all of it or one kind of line. A mission with no flight left in the flight list (opened from
 * Mission history) is shown read-only: nothing here acts on it but Start a mission like this and,
 * once nothing of it runs, Remove from history (#444).
 */
export function MissionPanel({
  missionId,
  actions,
  onRemoved,
}: {
  missionId: string;
  actions: MissionActions;
  /** The mission was removed from history: close its view. */
  onRemoved?: () => void;
}) {
  const mission = useBoard((s) => s.missions.find((m) => m.id === missionId));
  const missionsKnown = useBoard((s) => s.missionsKnown);
  const flights = useBoard((s) => s.flights);
  const log = useBoard((s) => s.missionLogs[missionId] ?? NO_LOG);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<MissionLogEntry['kind'] | null>(null);

  useEffect(() => {
    actions
      .loadLog(missionId)
      .catch((err: unknown) => setError(`The log could not be read: ${errorText(err)}`));
  }, [actions, missionId]);

  // Until the daemon's list arrives, a restored tab cannot tell a gone mission from one not sent yet.
  if (!mission && !missionsKnown) return null;
  if (!mission) return <p className="empty">This mission is no longer known to FlightDirector.</p>;
  const director = flights.find((f) => f.id === mission.directorId);
  const crew = crewRows(mission, flights);
  const closed = !missionOnBoard(mission.id, flights);
  // The tokens of the Director and its crew, as far as this run has counted them (#611).
  const tokens = missionTokens(mission.id, flights);
  const kinds = logKinds(log);
  // A kind whose lines are no longer in the log shows all of it again.
  const shownKind = kinds.some((k) => k.kind === kind) ? kind : null;
  return (
    <div className="mission-panel">
      <header>
        <h2 title={mission.name}>{mission.name}</h2>
        <p className="mission-goal">{mission.goal}</p>
        <p className={`mission-phase phase-${mission.phase}`}>
          {missionPhaseText(mission)}
          {mission.phase !== 'landed' && mission.phase !== 'abandoned' && (
            <span className="muted"> · lands on {mission.base}</span>
          )}
          {tokens && (
            <span
              className="muted"
              title={tokensTitle(tokens, 'Tokens the Director and crew used together')}
            >
              {' '}
              · {tokensText(tokenTotal(tokens))} tokens
            </span>
          )}
        </p>
        {director && !director.exit && (
          <button
            type="button"
            className="link-button"
            title="Show the Flight Director: talk to it in its tile"
            onClick={() => actions.showFlight(director.id)}
          >
            Talk to the Director
          </button>
        )}
      </header>

      {/* What waits on the user comes first; the mission's own controls (Abandon) after (#277). */}
      <PermissionCards
        mission
        name={mission.name}
        cards={mission.permissions}
        onAnswer={(cardId, answer) => actions.answerPermission(mission.id, cardId, answer)}
      />
      {mission.phase === 'approval' && (
        <PlanCard
          mission={mission}
          onApprove={(plan) => actions.approvePlan(mission.id, plan)}
          onChange={(text) => actions.changePlan(mission.id, text)}
        />
      )}
      {closed ? (
        <p className="mission-note">
          A past mission, shown read-only: its flights are closed. Its log is kept.
        </p>
      ) : (
        <MissionControls mission={mission} director={director} />
      )}
      {(mission.requireCheck || mission.check) && (
        <p className="mission-note mission-check">
          {mission.requireCheck && 'A recorded check is required before landing. '}
          {mission.check ? (
            <>
              Last check:{' '}
              <code title={mission.check.commit}>{mission.check.commit.slice(0, 7)}</code>,{' '}
              <span title={FULL.format(mission.check.at)}>
                {time(mission.check.at, new Date().toDateString())}
              </span>
              : {mission.check.summary}
            </>
          ) : (
            'None recorded yet.'
          )}
        </p>
      )}
      {(closed || missionOver(mission)) && actions.again && (
        <p>
          <button
            type="button"
            title="Open Launch on Mission with this mission's goal, repo, and options filled in. Nothing starts until you press Start."
            onClick={() => actions.again?.(mission.id)}
          >
            Start a mission like this...
          </button>
        </p>
      )}
      {(closed || missionOver(mission)) && actions.forget && canForgetMission(mission, flights) && (
        <MissionForget mission={mission} onForget={actions.forget} onRemoved={onRemoved} />
      )}

      <section>
        <h3>Crew</h3>
        {crew.length === 0 ? (
          <p className="muted">The Director has not planned the crew yet.</p>
        ) : (
          <ul className="mission-crew">
            {crew.map((m) => (
              <li key={m.name}>
                <button
                  type="button"
                  disabled={!m.flight}
                  title={
                    m.flight
                      ? `Show ${m.name} on the board`
                      : closed || m.state === 'closed'
                        ? `${m.name} has no flight in the flight list any more`
                        : `${m.name} has not started yet`
                  }
                  onClick={() => m.flight && actions.showFlight(m.flight.id)}
                >
                  {m.flight && <StatusDot status={shownStatus(m.flight)} />}
                  <strong>{m.name}</strong>
                  {/* With its flights closed, whether a member ever started is no longer known. */}
                  {!closed && (
                    <span
                      className="crew-state"
                      title={m.state === 'setting up' ? SETTING_UP_TITLE : undefined}
                    >
                      {m.state}
                    </span>
                  )}
                </button>
                <p className="crew-task">{m.task}</p>
                {m.owns.length > 0 && (
                  <p className="crew-owns" title={`Owns: ${m.owns.join(', ')}`}>
                    owns {m.owns.join(', ')}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h3 className="log-head">
          Log
          {kinds.length > 1 && (
            <select
              className="flight-sort"
              aria-label="Show log lines of one kind"
              title="Show every line of the log, or only one kind (permissions, refused edits, the branch's commits, and so on)"
              value={shownKind ?? ''}
              onChange={(e) => setKind(kinds.find((k) => k.kind === e.target.value)?.kind ?? null)}
            >
              <option value="">All ({log.length})</option>
              {kinds.map((k) => (
                <option key={k.kind} value={k.kind}>
                  {logLabel(k.kind)} ({k.count})
                </option>
              ))}
            </select>
          )}
        </h3>
        {error && <p className="error">{error}</p>}
        {log.length === 0 ? (
          <p className="muted">Nothing yet.</p>
        ) : (
          <MissionLog log={log} kind={shownKind} />
        )}
      </section>
    </div>
  );
}
