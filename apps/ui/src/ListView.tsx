import {
  errorText,
  type FlightInfo,
  type Overlap,
  overlapsMemo,
  type PromptFlightsResponse,
  promptable,
  tokenTotal,
} from '@fd/shared';
import type { DockviewApi } from 'dockview-react';
import { useContext, useEffect, useMemo, useState } from 'react';
import { type AssistantInList, AssistantListPanel } from './AssistantListPanel';
import { withoutAssistant } from './assistant';
import { RowHandlersContext } from './boardContext';
import type { DaemonClient } from './client';
import { conflictNote, overlapNote, overlapsBesideConflicts } from './constellation';
import { FlightRowActions, MERGED_NOTE } from './FlightRow';
import { filledWith } from './flightPrompts';
import { rankFlights } from './fuzzy';
import { flightLabel, pathTail } from './layout';
import {
  PR_CHIP_TITLE,
  PR_FILTERS,
  type PrFilter,
  PrFilterChips,
  prChipClass,
  prText,
} from './PrChip';
import { PromptChips } from './PromptChips';
import { onPhone } from './phone';
import { REMEMBERED_TITLE, rememberedText } from './RememberedDialog';
import { SetupNotes } from './SetupNotes';
import {
  HOOKS_MISSING_HELP,
  HOOKS_MISSING_NOTE,
  SESSION_START_MISSING_HELP,
  SESSION_START_MISSING_NOTE,
  STATUS_LABEL,
  StatusDot,
  showsSessionStartMissing,
  WAKE_FAILED_HELP,
} from './StatusDot';
import { shownStatus } from './shownStatus';
import { useBoard } from './store';
import { flightActivity, relativeTime, tokensText, tokensTitle, useNow } from './time';

/** What the prompt box says after a send: who got it, and who was skipped and why. */
export function promptReport(
  result: PromptFlightsResponse,
  flights: readonly FlightInfo[],
): string {
  const name = (id: string) => {
    const f = flights.find((x) => x.id === id);
    return f ? flightLabel(f) : 'a closed flight';
  };
  const n = result.sent.length;
  const q = result.queued?.length ?? 0;
  const w = result.woken?.length ?? 0;
  const woke = w
    ? ` ${w === 1 ? '1 was asleep and gets' : `${w} were asleep and get`} it once awake.`
    : '';
  const sent = `Sent to ${n} flight${n === 1 ? '' : 's'}.${q ? ` Queued for ${q} when ${q === 1 ? 'its turn ends' : 'their turns end'}.` : ''}`;
  if (result.skipped.length === 0) return sent + woke;
  const skipped = result.skipped
    .map((s) => `${name(s.id)} (${s.why ?? (s.status ? STATUS_LABEL[s.status] : 'closed')})`)
    .join(', ');
  return `${sent} Skipped, not idle or done: ${skipped}.`;
}

/**
 * The box that types one follow-up prompt into several flights: the list view's ticked ones, and
 * the flight list's selected ones (#206). The daemon skips a flight that is not idle or done by
 * then, and the line under the box says who got the prompt and who was skipped.
 */
export function PromptBox({
  flightIds,
  which,
  onPrompt,
  offerHold = true,
}: {
  flightIds: string[];
  /** Offer Send when it finishes: only where the flights may be working (the list view's ticks). */
  offerHold?: boolean;
  /** What the flights are called here: "ticked" in the list view, "selected" in the flight list. */
  which: 'ticked' | 'selected';
  onPrompt: (flightIds: string[], prompt: string, hold?: boolean) => Promise<PromptFlightsResponse>;
}) {
  const [prompt, setPrompt] = useState('');
  // Send when it finishes: a flight that is working gets it when its turn ends (#344).
  const [hold, setHold] = useState(false);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<string | null>(null);
  const send = async () => {
    setBusy(true);
    setReport(null);
    try {
      const result = await (hold ? onPrompt(flightIds, prompt, true) : onPrompt(flightIds, prompt));
      setReport(promptReport(result, useBoard.getState().flights));
      if (result.sent.length > 0 || (result.queued?.length ?? 0) > 0) setPrompt('');
    } catch (err) {
      setReport(`Could not send the prompt: ${errorText(err)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="prompt-box"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <PromptChips onPick={(text) => setPrompt((p) => filledWith(p, text))} />
      <textarea
        aria-label={`Prompt for the ${which} flights`}
        title={`Typed into each ${which} flight that is idle or done. Flights that are working or need you are skipped, so this never answers a permission prompt.`}
        placeholder={`One prompt for every ${which} flight that is idle or done`}
        rows={2}
        maxLength={20_000}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.ctrlKey) {
            e.preventDefault();
            if (prompt.trim() && flightIds.length > 0 && !busy) void send();
          }
        }}
      />
      <button
        type="submit"
        className="primary"
        title={`Type this prompt into each ${which} flight that is idle or done (Ctrl+Enter)`}
        disabled={busy || prompt.trim() === '' || flightIds.length === 0}
      >
        Send to {flightIds.length}
      </button>
      {offerHold && (
        <label
          className="prompt-hold"
          title="A flight that is working, or needs you, gets this prompt when its turn ends, instead of being skipped. A turn that ends on an API error drops it."
        >
          <input type="checkbox" checked={hold} onChange={(e) => setHold(e.target.checked)} />
          Send when it finishes
        </label>
      )}
      {report && <p className="prompt-report">{report}</p>}
    </form>
  );
}

/** A constellation member's shared files, predicted conflicts, and merged state, as in the sidebar. */
function MemberNotes({
  flight,
  overlaps,
  nameOf,
}: {
  flight: FlightInfo;
  overlaps: readonly Overlap[] | undefined;
  nameOf: (id: string) => string;
}) {
  const overlap = overlapNote(overlapsBesideConflicts(overlaps, flight), nameOf);
  const conflict = conflictNote(flight, nameOf);
  return (
    <>
      {overlap && (
        <div className="overlap" title={overlap.title}>
          {overlap.text}
        </div>
      )}
      {conflict && (
        <div className="overlap" title={conflict.title}>
          {conflict.text}
        </div>
      )}
      {flight.merged && <div className="merged">{MERGED_NOTE}</div>}
    </>
  );
}

/** What a flight is doing: the tool its running turn is on, which turn, and for how long. */
function ActivityCell({ flight, now }: { flight: FlightInfo; now: number }) {
  const { tool, turn } = flightActivity(flight, now);
  return (
    <td className="activity">
      {tool && (
        <div className="tool" title={`The tool Claude last started in this turn: ${tool}`}>
          {tool}
        </div>
      )}
      {turn && <div className="turn">{turn}</div>}
      {flight.tokens && (
        <div className="turn" title={tokensTitle(flight.tokens)}>
          {tokensText(tokenTotal(flight.tokens))} tokens
        </div>
      )}
    </td>
  );
}

/**
 * The board as a compact table, no live terminals: for scanning many flights at once. Each row
 * has Open and the same actions as the flight's sidebar row, and a box above the table types one
 * follow-up prompt into the ticked flights.
 */
/** Whether VS Code is installed (asked of Electron main once per page), for its row action. */
let editorKnown: Promise<boolean> | null = null;
function useHasEditor(): boolean {
  const [has, setHas] = useState(false);
  useEffect(() => {
    editorKnown ??= window.fd.hasEditor().catch(() => false);
    let live = true;
    void editorKnown.then((h) => live && setHas(h));
    return () => {
      live = false;
    };
  }, []);
  return has;
}

export function ListView({
  api,
  client,
  onOpen,
  onPrompt,
  assistant,
}: {
  api: DockviewApi | null;
  client: DaemonClient;
  onOpen: (flight: FlightInfo) => void;
  onPrompt: (flightIds: string[], prompt: string, hold?: boolean) => Promise<PromptFlightsResponse>;
  /** The Assistant, shown above the table with a box to ask it something. */
  assistant: AssistantInList;
}) {
  // The Assistant is above the table (AssistantListPanel); the table, its ticks, and its prompt
  // are for the user's flights.
  const everyFlight = useBoard((s) => s.flights);
  const flights = useMemo(() => withoutAssistant(everyFlight), [everyFlight]);
  const hasEditor = useHasEditor();
  const rowHandlers = useContext(RowHandlersContext);
  const onShowPr = rowHandlers?.onShowPr;
  const every = rankFlights(flights, '');
  const [prFilter, setPrFilter] = useState<PrFilter | null>(null);
  // The table, and so the ticks and the prompt, hold only what the filter shows.
  const rows = prFilter ? every.filter(PR_FILTERS[prFilter].has) : every;
  // The same constellation warnings as the sidebar rows, so a merge here is never blind.
  const [overlapsOf] = useState(overlapsMemo);
  const overlaps = overlapsOf(flights);
  const nameOf = (id: string) => {
    const f = flights.find((x) => x.id === id);
    return f ? flightLabel(f) : id;
  };
  // "Since" must advance while no flight changes.
  const now = useNow(30_000);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());

  if (every.length === 0) {
    return (
      <div className="list-view">
        <AssistantListPanel assistant={assistant} />
        <p className="empty">
          No flights yet. Click + Flight to start one in a folder, Launch for several, or Mission to
          have a Flight Director plan and run a crew.
        </p>
      </div>
    );
  }
  // Ticks on flights that have since exited or closed are dropped.
  const selected = rows.filter((f) => !f.exit && ticked.has(f.id)).map((f) => f.id);
  // Not those asleep: one tick of the header would wake them all (#641). Each has its own box.
  const ready = rows.filter((f) => promptable(f) && f.status !== 'asleep');
  const allReady = ready.length > 0 && ready.every((f) => ticked.has(f.id));
  const toggle = (id: string) =>
    setTicked((t) => {
      const next = new Set(t);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <div className="list-view">
      <AssistantListPanel assistant={assistant} />
      <PromptBox flightIds={selected} which="ticked" onPrompt={onPrompt} />
      <PrFilterChips flights={every} on={prFilter} onChange={setPrFilter} />
      <table>
        <thead>
          <tr>
            <th className="tick">
              <input
                type="checkbox"
                aria-label="Tick every idle or done flight"
                title="Tick every idle or done flight"
                checked={allReady}
                disabled={ready.length === 0}
                onChange={() => setTicked(allReady ? new Set() : new Set(ready.map((f) => f.id)))}
              />
            </th>
            <th>Flight</th>
            <th>Status</th>
            <th className="since">Since</th>
            <th className="activity">Activity</th>
            <th className="folder">Folder</th>
            <th>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((f) => (
            <tr key={f.id} className={`row-${f.status}`}>
              <td className="tick">
                <input
                  type="checkbox"
                  aria-label={`Send the prompt to ${flightLabel(f)}`}
                  checked={!f.exit && ticked.has(f.id)}
                  disabled={f.exit !== null}
                  onChange={() => toggle(f.id)}
                />
              </td>
              <td className="flight">
                <button
                  type="button"
                  className="list-name"
                  title={`Show ${flightLabel(f)}`}
                  onClick={() => onOpen(f)}
                >
                  <StatusDot status={shownStatus(f)} />
                  <span className="accent" style={{ background: f.color }} aria-hidden="true" />
                  <span className="name">{flightLabel(f)}</span>
                </button>
                {f.constellation && (
                  <div className="list-constellation" title="The mission this flight is part of">
                    {f.constellation.name}
                  </div>
                )}
                {f.pr && (
                  <button
                    type="button"
                    className={prChipClass(f.pr)}
                    title={PR_CHIP_TITLE}
                    onClick={() => onShowPr?.(f)}
                  >
                    {prText(f.pr)}
                  </button>
                )}
                {f.remembered && (
                  <button
                    type="button"
                    className="remembered-chip"
                    title={REMEMBERED_TITLE}
                    disabled={onPhone}
                    onClick={() => rowHandlers?.onRemembered(f)}
                  >
                    {rememberedText(f.remembered)}
                  </button>
                )}
                <SetupNotes flight={f} />
                <MemberNotes flight={f} overlaps={overlaps.get(f.id)} nameOf={nameOf} />
              </td>
              <td>
                {STATUS_LABEL[shownStatus(f)]}
                {f.muted && <span className="muted-tag">muted</span>}
                {f.waking && <div className="summary">waking up</div>}
                {f.wakeFailed && (
                  <div className="hooks-missing" title={WAKE_FAILED_HELP}>
                    Could not wake: {f.wakeFailed}
                  </div>
                )}
                {f.status === 'needs-you' && f.notice && <div className="notice">{f.notice}</div>}
                {f.hooksMissing && !f.exit && (
                  <div className="hooks-missing" title={HOOKS_MISSING_HELP}>
                    {HOOKS_MISSING_NOTE}
                  </div>
                )}
                {showsSessionStartMissing(f) && (
                  <div className="hooks-missing" title={SESSION_START_MISSING_HELP}>
                    {SESSION_START_MISSING_NOTE}
                  </div>
                )}
                {['done', 'idle', 'asleep'].includes(f.status) && f.turnError && (
                  <div className="summary turn-error">{f.turnError}</div>
                )}
                {f.lastMessage && f.lastMessage !== f.summary ? (
                  // Asleep: all of it can be read here, without waking the flight.
                  <details className="summary last-message">
                    <summary>{f.summary ?? 'Last message'}</summary>
                    <p>{f.lastMessage}</p>
                  </details>
                ) : (
                  ['done', 'idle', 'asleep'].includes(f.status) &&
                  !f.turnError &&
                  f.summary && <div className="summary">{f.summary}</div>
                )}
              </td>
              <td className="since">{relativeTime(f.statusSince, now)}</td>
              <ActivityCell flight={f} now={now} />
              <td className="folder" title={f.cwd}>
                {pathTail(f.cwd)}
              </td>
              {/* The name opens the flight; Stop or Resume shows, and the rest is in its menu (#248). */}
              <td className="actions">
                <FlightRowActions
                  flight={f}
                  api={api}
                  client={client}
                  extra={{
                    items: [
                      { id: 'folder', label: 'Folder', title: `Open ${f.cwd} in Explorer` },
                      ...(hasEditor
                        ? [{ id: 'editor', label: 'VS Code', title: `Open ${f.cwd} in VS Code` }]
                        : []),
                      { id: 'copyPath', label: 'Copy path', title: `Copy ${f.cwd}` },
                    ],
                    run: (id) => {
                      if (id === 'folder') window.fd.openFlightFolder(f.id);
                      else if (id === 'editor') window.fd.openInEditor(f.id);
                      else void navigator.clipboard.writeText(f.cwd).catch(() => {});
                    },
                  }}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
