import {
  ACTIVITY_PAGE,
  type ActivityFeed,
  type ActivityLine,
  type ActivityShow,
  errorText,
  type FlightInfo,
  MAX_ACTIVITY,
} from '@fd/shared';
import { useEffect, useState } from 'react';
import { missionPhaseText } from './constellation';
import { useDialogFocus } from './dialogFocus';
import { useBoard } from './store';

/** Where the time of the newest line the user has seen is kept, on this PC (or phone). */
const READ_KEY = 'fd:activity-read';
/** How often the open view reads again. */
const REFRESH_MS = 5000;

const FILTERS: Record<ActivityShow, string> = {
  all: 'Everything',
  'needs-you': 'Needs you',
  finished: 'Finished',
  errors: 'Errors',
  missions: 'Missions',
};

const WHAT: Record<Exclude<ActivityLine['kind'], 'mission'>, string> = {
  started: 'started',
  finished: 'finished',
  'needs-you': 'needed you',
  failed: 'stopped on an error',
  exited: 'exited',
  ask: 'asked for your OK',
};

/** What a line says happened, after the name. `base` is a mission's, while the board knows it. */
export function activityText(line: ActivityLine, base?: string): string {
  if (line.kind !== 'mission') return WHAT[line.kind];
  // The journal keeps the phase only; a crew at work has started.
  const text = missionPhaseText({
    phase: line.phase ?? 'planning',
    base: base ?? 'its base',
    started: [{ name: '', flightId: '' }],
  });
  return `mission: ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}

function readAt(): number {
  try {
    return Number(localStorage.getItem(READ_KEY)) || 0;
  } catch {
    return 0;
  }
}

/** Today's time alone; another day's with its date. */
function when(at: number, now: Date): string {
  const d = new Date(at);
  return d.toDateString() === now.toDateString() ? d.toLocaleTimeString() : d.toLocaleString();
}

/**
 * Activity (docs/SPEC.md, Activity; #506): what happened across the board since the app started,
 * newest first, from the daemon's change journal. Read-only. Lines newer than the last time it
 * was opened are marked, and a line goes to its flight or mission while that is still there.
 */
export function ActivityDialog({
  read,
  onFlight,
  onMission,
  onClose,
}: {
  read: (show: ActivityShow, limit: number) => Promise<ActivityFeed>;
  onFlight: (flight: FlightInfo) => void;
  onMission: (id: string, name: string) => void;
  onClose: () => void;
}) {
  const dialog = useDialogFocus<HTMLDivElement>();
  const flights = useBoard((s) => s.flights);
  const missions = useBoard((s) => s.missions);
  const [show, setShow] = useState<ActivityShow>('all');
  const [limit, setLimit] = useState(ACTIVITY_PAGE);
  const [feed, setFeed] = useState<ActivityFeed | null>(null);
  const [error, setError] = useState<string | null>(null);
  // As it was when the view opened, so new lines stay marked while it shows.
  const [seenAt] = useState(readAt);

  useEffect(() => {
    let current = true;
    const load = () =>
      read(show, limit).then(
        (next) => {
          if (!current) return;
          setFeed(next);
          setError(null);
          const top = next.lines[0]?.at;
          if (top === undefined || top <= readAt()) return;
          try {
            localStorage.setItem(READ_KEY, String(top));
          } catch {
            // Not kept: the next time marks the same lines new again.
          }
        },
        (err: unknown) => {
          if (current) setError(errorText(err));
        },
      );
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [read, show, limit]);

  const now = new Date();
  /** What a click on the line opens, or null when that is gone. */
  const target = (line: ActivityLine): (() => void) | null => {
    if (line.kind === 'mission') {
      const mission = missions.find((m) => m.id === line.id);
      return mission ? () => onMission(mission.id, mission.name) : null;
    }
    const flight = flights.find((f) => f.id === line.id);
    return flight ? () => onFlight(flight) : null;
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the dimmed backdrop closes the dialog; Close does the same
    // biome-ignore lint/a11y/useKeyWithClickEvents: Close is the keyboard path
    <div className="switcher-backdrop" onClick={onClose}>
      <div
        ref={dialog}
        tabIndex={-1}
        className="settings activity"
        role="dialog"
        aria-modal="true"
        aria-label="Activity"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
      >
        <div className="hotkeys-head">
          <span>Activity</span>
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>
        <fieldset className="seg activity-filters">
          <legend className="sr-only">Show</legend>
          {Object.entries(FILTERS).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={show === id ? 'on' : ''}
              aria-pressed={show === id}
              onClick={() => {
                setShow(id as ActivityShow);
                setLimit(ACTIVITY_PAGE);
              }}
            >
              {label}
            </button>
          ))}
        </fieldset>
        {error && <p className="error">{error}</p>}
        {!feed && !error && <p className="muted">Reading the activity...</p>}
        {feed && (
          <>
            {feed.lines.length > 0 && (
              <ol className="activity-lines" aria-label="Activity, newest first">
                {feed.lines.map((line) => {
                  const go = target(line);
                  const base = missions.find((m) => m.id === line.id)?.base;
                  const what = `${line.name} ${activityText(line, base)}`;
                  return (
                    <li key={line.cursor} className={`activity-${line.kind}`}>
                      <time dateTime={new Date(line.at).toISOString()}>{when(line.at, now)}</time>
                      {go ? (
                        <button type="button" title={`${what}. Go to ${line.name}`} onClick={go}>
                          {what}
                        </button>
                      ) : (
                        <span title={what}>{what}</span>
                      )}
                      {line.at > seenAt && <span className="activity-new">new</span>}
                    </li>
                  );
                })}
              </ol>
            )}
            {feed.more && limit < MAX_ACTIVITY && (
              <button
                type="button"
                className="activity-older"
                onClick={() => setLimit(Math.min(MAX_ACTIVITY, limit + ACTIVITY_PAGE))}
              >
                Older
              </button>
            )}
            <p className="muted">
              {feed.lines.length === 0 && 'Nothing to show yet. '}
              Since FlightDirector started, {when(feed.since, now)}. It is kept in memory only.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
