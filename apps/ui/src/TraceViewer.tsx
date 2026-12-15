// Read the detailed trace and daemon.log in Settings, Logs (docs/SPEC.md, Detailed logging, #520):
// the timeline `pnpm logs` prints, with its filters, and the end of daemon.log. The user's alone:
// window control refuses these controls, so the Assistant cannot open them.
import {
  checkFilters,
  type DaemonLogTail,
  errorText,
  formatLine,
  type TraceQuery,
  type TraceView,
} from '@fd/shared';
import { useState } from 'react';

type Filters = { id: string; c: string; level: string; since: string; run: string };
const NONE: Filters = { id: '', c: '', level: '', since: '', run: '' };

/** The filters as the daemon takes them, or what is wrong with one. */
export function traceQuery(f: Filters): { query: TraceQuery } | { error: string } {
  const set = Object.fromEntries(
    Object.entries({ id: f.id, c: f.c, level: f.level, since: f.since, run: f.run })
      .map(([k, v]) => [k, v.trim()])
      .filter(([, v]) => v !== ''),
  ) as Record<string, string>;
  const checked = checkFilters(set);
  if (checked.error !== undefined) return { error: checked.error.replace(/--/g, '') };
  return { query: checked.filters as TraceQuery };
}

export function TraceViewer({
  readTrace,
  readDaemonLog,
}: {
  readTrace: (query: TraceQuery) => Promise<TraceView>;
  readDaemonLog: () => Promise<DaemonLogTail>;
}) {
  const [shown, setShown] = useState<'trace' | 'daemon' | null>(null);
  const [filters, setFilters] = useState<Filters>(NONE);
  const [view, setView] = useState<TraceView | null>(null);
  const [log, setLog] = useState<DaemonLogTail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const read = (before?: number) => {
    const asked = traceQuery(filters);
    if ('error' in asked) return setError(asked.error);
    setError(null);
    readTrace({ ...asked.query, ...(before !== undefined ? { before } : {}) }).then(
      (next) =>
        setView((shownView) =>
          before !== undefined && shownView
            ? { ...next, lines: [...shownView.lines, ...next.lines] }
            : next,
        ),
      (err: unknown) => setError(errorText(err)),
    );
  };
  const showTrace = () => {
    setShown('trace');
    read();
  };
  const showDaemonLog = () => {
    setShown('daemon');
    setError(null);
    readDaemonLog().then(setLog, (err: unknown) => setError(errorText(err)));
  };
  const field = (key: keyof Filters) => ({
    value: filters[key],
    onChange: (e: { target: { value: string } }) =>
      setFilters((f) => ({ ...f, [key]: e.target.value })),
  });
  return (
    <div
      className="trace-viewer"
      data-assistant-protected
      // The logs are out of the Assistant's reach (#406), by looking too.
      data-assistant-private="Settings, Logs"
    >
      <h4>Read the logs</h4>
      <p className="muted">
        The detailed trace as a timeline in this PC's time, newest first, with the filters of pnpm
        logs, and the end of daemon.log. They stay on this PC.
      </p>
      <div className="row">
        <button type="button" title="Read the detailed trace of a run" onClick={showTrace}>
          Show the trace
        </button>
        <button type="button" title="Read the end of daemon.log" onClick={showDaemonLog}>
          Show daemon.log
        </button>
      </div>
      {shown === 'trace' && (
        <>
          <div className="row trace-filters">
            {view && view.runs.length > 1 && (
              <label>
                <span>Run</span>
                <select {...field('run')}>
                  <option value="">Newest</option>
                  {[...view.runs].reverse().map((run) => (
                    <option key={run} value={run}>
                      {run}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label title="A flight, mission, card, or other id">
              <span>Id</span>
              <input {...field('id')} maxLength={100} />
            </label>
            <label title="The part of the app: flights, hooks, http, ws, cards, tools, missions...">
              <span>Part</span>
              <input {...field('c')} maxLength={40} />
            </label>
            <label>
              <span>Level</span>
              <select {...field('level')}>
                <option value="">Any</option>
                <option value="info">Info</option>
                <option value="debug">Debug and Info</option>
                <option value="trace">Every level</option>
              </select>
            </label>
            <label title="10m, 2h, or a time such as 2026-12-10T09:00, in this PC's time">
              <span>Since</span>
              <input {...field('since')} maxLength={40} placeholder="10m" />
            </label>
            <button type="button" onClick={() => read()}>
              Apply
            </button>
          </div>
          {view &&
            (view.run === null ? (
              <p className="muted">No trace yet. Set a level above, or Record a bug.</p>
            ) : view.lines.length === 0 ? (
              <p className="muted">No event of {view.run} matches.</p>
            ) : (
              <pre className="trace-lines">{view.lines.map(formatLine).join('\n')}</pre>
            ))}
          {view?.more && (
            <button
              type="button"
              title="Read the events before these"
              onClick={() => read(view.lines.at(-1)?.seq)}
            >
              Older
            </button>
          )}
        </>
      )}
      {shown === 'daemon' &&
        log &&
        (log.text === '' ? (
          <p className="muted">daemon.log is empty.</p>
        ) : (
          <>
            {log.cut && <p className="muted">Its last 64 KB; Open logs folder has it all.</p>}
            <pre className="trace-lines">{log.text}</pre>
          </>
        ))}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
