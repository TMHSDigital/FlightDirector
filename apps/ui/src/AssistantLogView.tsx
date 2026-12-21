// The Assistant log in Settings, Assistant (docs/SPEC.md, Assistant): what it did, newest first,
// in groups by the turn it was in (#542), filtered to its decisions, refusals, or failures, paged
// back to older lines, and with the lines new since the user last read it marked (#442).
import { ASSISTANT_DECISION_TOOLS, type AssistantLogEntry, errorText } from '@fd/shared';
import { useState } from 'react';

/** What one read asks for (GET /assistant/log). */
export interface LogQuery {
  before?: number;
  tools?: readonly string[];
  outcome?: string;
}

/** How many lines one read gives: fewer means there are no older ones. */
export const LOG_PAGE = 200;

/** Where the time of the newest line the user has seen is kept, on this PC. */
const READ_KEY = 'fd:assistant-log-read';

const FILTERS = {
  all: { label: 'Everything', query: {} },
  decisions: { label: 'Decisions in Full', query: { tools: ASSISTANT_DECISION_TOOLS } },
  refused: { label: 'Refused', query: { outcome: 'refused' } },
  failed: { label: 'Failed', query: { outcome: 'failed' } },
} as const satisfies Record<string, { label: string; query: LogQuery }>;
type Filter = keyof typeof FILTERS;

/** A run of lines, newest first: one turn of the Assistant's, or lines logged with none. */
export interface LogGroup {
  turn: number | null;
  startedBy: AssistantLogEntry['startedBy'];
  lines: AssistantLogEntry[];
  refused: number;
  asked: number;
}

/** Lines newest first, grouped by turn: each run of lines with the same turn is one group (#542). */
export function groupByTurn(lines: readonly AssistantLogEntry[]): LogGroup[] {
  const groups: LogGroup[] = [];
  for (const line of lines) {
    const turn = line.turn ?? null;
    let last = groups.at(-1);
    if (!last || last.turn !== turn) {
      last = { turn, startedBy: undefined, lines: [], refused: 0, asked: 0 };
      groups.push(last);
    }
    last.lines.push(line);
    last.startedBy ??= line.startedBy;
    if (line.outcome?.startsWith('refused')) last.refused++;
    if (line.text.startsWith('Asked:')) last.asked++;
  }
  return groups;
}

const WHO = {
  user: 'you',
  repeat: 'the repeat',
  report: 'a report',
  outside: 'a message from outside the app (Remote Control)',
} as const;

function readAt(): number {
  try {
    return Number(localStorage.getItem(READ_KEY)) || 0;
  } catch {
    return 0;
  }
}

export function AssistantLogView({
  readLog,
}: {
  /** The newest lines that match, oldest first. */
  readLog: (query?: LogQuery) => Promise<AssistantLogEntry[]>;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const [log, setLog] = useState<AssistantLogEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Between Show the log and its lines, so the view is not blank meanwhile (#654).
  const [reading, setReading] = useState(false);
  // Lines newer than this were not there the last time the user read the log.
  const [seenAt, setSeenAt] = useState<number>(readAt);
  const load = (next: Filter, before?: number) => {
    setError(null);
    setReading(true);
    readLog({ ...FILTERS[next].query, ...(before !== undefined ? { before } : {}) }).then(
      (lines) => {
        setReading(false);
        const newest = [...lines].reverse();
        setLog((shown) => (before !== undefined && shown ? [...shown, ...newest] : newest));
        setMore(lines.length >= LOG_PAGE);
        if (before === undefined) {
          const top = newest[0]?.at;
          if (top !== undefined && top > readAt()) {
            try {
              localStorage.setItem(READ_KEY, String(top));
            } catch {
              // Not kept: the next read marks the same lines new again.
            }
          }
        }
      },
      (err: unknown) => {
        setReading(false);
        setError(errorText(err));
      },
    );
  };
  const show = (next: Filter) => {
    setFilter(next);
    // The mark stays as it was when this view opened, so new lines stay marked while it shows.
    if (log === null) setSeenAt(readAt());
    load(next);
  };
  // A line under a turn on the turn's own day shows its time alone: the turn says the day (#670).
  const line = (turn: number | null) => (l: AssistantLogEntry, i: number) => (
    <li key={`${l.at}:${i}`} className={l.at > seenAt ? 'assistant-log-new' : undefined}>
      <time dateTime={new Date(l.at).toISOString()}>
        {turn !== null && new Date(turn).toDateString() === new Date(l.at).toDateString()
          ? new Date(l.at).toLocaleTimeString()
          : new Date(l.at).toLocaleString()}
      </time>{' '}
      {l.at > seenAt && <span className="assistant-log-new-mark">new </span>}
      <code>{l.tool}</code> {l.text}
      {l.outcome && <span className="assistant-log-outcome"> ({l.outcome})</span>}
    </li>
  );
  return (
    <>
      <h4>The Assistant log</h4>
      <p className="muted">
        Everything the Assistant did in the app, with the prompts it typed, newest first and by the
        turn it was in. It is kept on this machine (assistant-log.jsonl in FlightDirector's data
        folder) and is not part of Copy diagnostics.
      </p>
      <div className="row">
        <button type="button" title="Read the newest lines of the log" onClick={() => show(filter)}>
          {log ? 'Read again' : 'Show the log'}
        </button>
        <label title="Show only some of what it did">
          <span>Show</span>
          <select value={filter} onChange={(e) => show(e.target.value as Filter)}>
            {Object.entries(FILTERS).map(([id, f]) => (
              <option key={id} value={id}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && <p className="error">{error}</p>}
      {reading && !log && <p className="muted">Reading the log...</p>}
      {log &&
        (log.length === 0 ? (
          <p className="muted">
            {filter === 'all' ? 'Nothing yet.' : `No line matches: ${FILTERS[filter].label}.`}
          </p>
        ) : (
          <section className="assistant-log" aria-label="The Assistant log, newest first">
            {groupByTurn(log).map((g, i) =>
              g.turn === null ? (
                <ol key={`none:${g.lines[0]?.at}:${g.lines.at(-1)?.at}`}>
                  {g.lines.map(line(null))}
                </ol>
              ) : (
                <details
                  key={`${g.turn}:${g.lines.at(-1)?.at}`}
                  className="assistant-turn"
                  open={i === 0}
                >
                  <summary>
                    <time dateTime={new Date(g.turn).toISOString()}>
                      {new Date(g.turn).toLocaleString()}
                    </time>
                    {`: ${g.startedBy ? `a turn ${WHO[g.startedBy]} started` : 'a turn'}, ${g.lines.length} line${g.lines.length === 1 ? '' : 's'}`}
                    {g.refused > 0 && `, ${g.refused} refused`}
                    {g.asked > 0 && `, ${g.asked} asked`}
                  </summary>
                  <ol>{g.lines.map(line(g.turn))}</ol>
                </details>
              ),
            )}
          </section>
        ))}
      {log && more && (
        <button
          type="button"
          title="Read the lines before these"
          onClick={() => load(filter, log.at(-1)?.at)}
        >
          Older
        </button>
      )}
    </>
  );
}
