import { type FlightInfo, SEARCH_QUERY, type SearchHit } from '@fd/shared';
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { driving } from './assistantDrive';
import { type Command, commandQuery, rankCommands, searchQuery } from './commands';
import { useDialogFocus } from './dialogFocus';
import { RECENT_IN_SWITCHER, rankFlights } from './fuzzy';
import { flightLabel, pathTail } from './layout';
import { STATUS_LABEL, StatusDot } from './StatusDot';
import { shownStatus } from './shownStatus';
import { useBoard } from './store';

/** How long the search waits for typing to pause before asking the daemon. */
const SEARCH_WAIT_MS = 200;

/**
 * Find a flight by typing part of its folder name or path; Enter jumps to it. Typed after ">",
 * it runs a command instead (#251): an app action, with its hotkey, or a flight's own action.
 * Typed after "?", it searches every flight's terminal text (#331): Enter shows that flight and
 * finds the text in its tile.
 */
export function Switcher({
  onPick,
  onClose,
  commands,
  onSearch,
  onFind,
}: {
  onPick: (flight: FlightInfo) => void;
  onClose: () => void;
  commands: readonly Command[];
  onSearch: (query: string) => Promise<SearchHit[]>;
  onFind: (flight: FlightInfo, query: string) => void;
}) {
  const flights = useBoard((s) => s.flights);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const inCommands = commandQuery(query);
  const inSearch = searchQuery(query);
  const recentFlights = useBoard((s) => s.recentFlights);
  // The flights focused before this one come first, after those that need you (#606).
  const results = useMemo(
    () => rankFlights(flights, query, recentFlights.slice(1, 1 + RECENT_IN_SWITCHER)),
    [flights, query, recentFlights],
  );
  const found = useMemo(
    () => (inCommands === null ? [] : rankCommands(commands, inCommands)),
    [commands, inCommands],
  );
  // The hits for the search text, once the daemon has answered; only those of flights shown.
  const [hits, setHits] = useState<{ query: string; hits: SearchHit[] } | null>(null);
  useEffect(() => {
    if (inSearch === null || inSearch.length < SEARCH_QUERY.min) return;
    let live = true;
    const timer = setTimeout(() => {
      onSearch(inSearch.slice(0, SEARCH_QUERY.max)).then(
        (h) => live && setHits({ query: inSearch, hits: h }),
        () => live && setHits({ query: inSearch, hits: [] }),
      );
    }, SEARCH_WAIT_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [inSearch, onSearch]);
  const searched = useMemo(
    () =>
      inSearch !== null && hits?.query === inSearch
        ? hits.hits.flatMap((h) => {
            const flight = flights.find((f) => f.id === h.flightId);
            return flight ? [{ hit: h, flight }] : [];
          })
        : [],
    [flights, hits, inSearch],
  );
  const count =
    inSearch !== null ? searched.length : inCommands === null ? results.length : found.length;

  // Focus comes back to where it was (usually a flight's terminal) when the switcher closes
  // without moving to another flight. Then the input takes it, ready to type.
  const dialog = useDialogFocus<HTMLDivElement>();
  useEffect(() => input.current?.focus(), []);

  // Arrowing through a long list keeps the picked flight in view.
  const selected = useRef<HTMLButtonElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: index only says when to look
  useEffect(() => {
    selected.current?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const pick = (flight: FlightInfo | undefined) => {
    if (!flight) return;
    onClose();
    onPick(flight);
  };

  const findIn = (found: { hit: SearchHit; flight: FlightInfo } | undefined) => {
    if (!found || inSearch === null) return;
    onClose();
    requestAnimationFrame(() => onFind(found.flight, inSearch));
  };

  // After the switcher has closed and handed focus back, so a command that moves focus (a row's
  // question, a dialog) keeps it.
  const runCommand = (command: Command | undefined) => {
    // The banner's flag comes over IPC and can lag the key that main sends; driving() is set
    // before main's input arrives, so either one refuses.
    if (!command || (command.protected && (useBoard.getState().assistantDriving || driving()))) {
      return;
    }
    onClose();
    requestAnimationFrame(() => command.run());
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setIndex((i) => Math.min(i + 1, Math.max(count - 1, 0)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (inSearch !== null) findIn(searched[index]);
      else if (inCommands === null) pick(results[index]);
      else runCommand(found[index]);
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the dimmed backdrop closes the dialog; Esc does the same from the keyboard
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc anywhere in the dialog closes it
    <div className="switcher-backdrop" onClick={onClose}>
      <div
        ref={dialog}
        tabIndex={-1}
        className="switcher"
        role="dialog"
        aria-modal="true"
        aria-label="Go to flight"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          // On the dialog, not the input: a click on a row or the box moves focus off the input.
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
      >
        <input
          ref={input}
          value={query}
          placeholder="Go to flight, > for a command, ? to search every flight's text"
          aria-label={
            inSearch !== null
              ? 'Text to find in every flight'
              : inCommands === null
                ? 'Flight name or folder'
                : 'Command'
          }
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={onKeyDown}
        />
        {inCommands !== null && (
          <ul>
            {found.map((c, i) => (
              <li key={c.id}>
                <button
                  ref={i === index ? selected : undefined}
                  type="button"
                  className={`command ${i === index ? 'selected' : ''}`}
                  {...(c.protected ? { 'data-assistant-protected': '' } : {})}
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => runCommand(c)}
                >
                  <span className="name">{c.label}</span>
                  {c.hotkey && <kbd className="status">{c.hotkey}</kbd>}
                </button>
              </li>
            ))}
            {found.length === 0 && <li className="none">No command matches.</li>}
          </ul>
        )}
        {inSearch !== null && (
          <ul>
            {searched.map(({ hit, flight }, i) => (
              <li key={`${hit.flightId}:${hit.line}`}>
                <button
                  ref={i === index ? selected : undefined}
                  type="button"
                  className={`search-hit ${i === index ? 'selected' : ''}`}
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => findIn({ hit, flight })}
                >
                  <StatusDot status={shownStatus(flight)} />
                  <span className="name">{flightLabel(flight)}</span>
                  <span className="path">{hit.text}</span>
                </button>
              </li>
            ))}
            {inSearch.length < SEARCH_QUERY.min ? (
              <li className="none">Type what to find in every flight's terminal.</li>
            ) : (
              hits?.query === inSearch &&
              searched.length === 0 && <li className="none">No flight shows that text.</li>
            )}
          </ul>
        )}
        {inSearch === null && inCommands === null && (
          <ul>
            {results.map((f, i) => (
              <li key={f.id}>
                <button
                  ref={i === index ? selected : undefined}
                  type="button"
                  className={i === index ? 'selected' : ''}
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => pick(f)}
                >
                  <StatusDot status={shownStatus(f)} />
                  <span className="name">{flightLabel(f)}</span>
                  {/* The end of the path, so the repo and worktree folders always show (#250). */}
                  <span className="path" title={f.cwd}>
                    {f.worktree ? `${f.worktree.branch} · ${pathTail(f.cwd)}` : pathTail(f.cwd)}
                  </span>
                  <span className="status">{STATUS_LABEL[shownStatus(f)]}</span>
                </button>
              </li>
            ))}
            {results.length === 0 && <li className="none">No flight matches.</li>}
          </ul>
        )}
      </div>
    </div>
  );
}
