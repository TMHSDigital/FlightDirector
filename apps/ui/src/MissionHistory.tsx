import type { MissionInfo } from '@fd/shared';
import { useEffect, useRef, useState } from 'react';
import { missionPhaseText, missionWhen } from './constellation';
import { matchesWords } from './flightList';

/** How many past missions show before More. */
const HISTORY_SHOWN = 5;

const day = (at: number) =>
  new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });

/** The repo's folder name: the last part of its path, with either slash. */
export function repoFolder(repo: string): string {
  const parts = repo.split(/[\\/]+/).filter(Boolean);
  return parts.at(-1) ?? repo;
}

/** How a past mission ended, in a word or two (#444). */
export function historyOutcome(m: Pick<MissionInfo, 'phase' | 'base' | 'started'>): string {
  switch (m.phase) {
    case 'landed':
      return 'Landed';
    case 'abandoned':
      return 'Abandoned';
    case 'stopped':
      return 'Stopped';
    default:
      return missionPhaseText(m);
  }
}

/**
 * Whether a past mission matches the history's filter box: every word is in its name, its repo,
 * or how it ended, ignoring case, as in the flight list's filter (#444).
 */
export function historyMatches(m: MissionInfo, query: string): boolean {
  return matchesWords([m.name, m.repo, historyOutcome(m), missionPhaseText(m)], query);
}

/**
 * Past missions, newest first (docs/SPEC.md, Flight Director, step 5): those that are over, and
 * those whose flights have all been closed. Each row gives the name, then the repo's folder, how
 * it ended, and the day. A filter box narrows them (#444). A click opens the mission view,
 * read-only. Hidden while there are none.
 */
export function MissionHistory({
  missions,
  open,
  onToggle,
  onOpen,
}: {
  /** The past missions, newest first (pastMissions). */
  missions: readonly MissionInfo[];
  /** Whether the section is expanded; collapsed, only its heading shows. */
  open: boolean;
  onToggle: () => void;
  onOpen: (id: string, name: string) => void;
}) {
  const [all, setAll] = useState(false);
  const [boxOpen, setBoxOpen] = useState(false);
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (boxOpen) input.current?.focus();
  }, [boxOpen]);

  if (missions.length === 0) return null;
  const closeBox = () => {
    setBoxOpen(false);
    setQuery('');
    opener.current?.focus();
  };
  const filtering = boxOpen && query.trim() !== '';
  const matching = filtering ? missions.filter((m) => historyMatches(m, query)) : missions;
  // While filtering, every match shows.
  const shown = !open ? [] : all || filtering ? matching : matching.slice(0, HISTORY_SHOWN);
  return (
    <div className="recent-folders mission-history">
      <div className="history-head">
        <button
          type="button"
          className="control-label section-toggle"
          aria-expanded={open}
          title={open ? 'Hide past missions' : 'Show past missions'}
          onClick={onToggle}
        >
          Mission history <span className="count">{missions.length}</span>
        </button>
        {open && (
          <button
            ref={opener}
            type="button"
            className="row-action flight-filter-open"
            aria-label="Filter past missions"
            aria-expanded={boxOpen}
            title="Filter past missions by name, repo, or how they ended"
            onClick={() => (boxOpen ? closeBox() : setBoxOpen(true))}
          >
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
              <circle
                cx="6.5"
                cy="6.5"
                r="4.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
              />
              <path d="M10 10l4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        )}
      </div>
      {open && boxOpen && (
        <div className="history-filter">
          <input
            ref={input}
            type="text"
            aria-label="Filter past missions by name, repo, or how they ended"
            placeholder="Name, repo, or landed"
            maxLength={200}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.stopPropagation();
              closeBox();
            }}
          />
        </div>
      )}
      <ul>
        {shown.map((m) => {
          const how = `${repoFolder(m.repo)} · ${historyOutcome(m)} · ${day(missionWhen(m))}`;
          return (
            <li key={m.id}>
              <button
                type="button"
                className="recent-start"
                title={`Open the mission ${m.name}, read-only: its goal, crew, and log. ${missionPhaseText(m)} in ${m.repo}, ${day(missionWhen(m))}.`}
                onClick={() => onOpen(m.id, m.name)}
              >
                {m.name}
              </button>
              <span className={`history-how phase-${m.phase}`}>{how}</span>
            </li>
          );
        })}
      </ul>
      {open && filtering && matching.length === 0 && (
        <p className="muted history-none">No past mission matches.</p>
      )}
      {open && !filtering && missions.length > HISTORY_SHOWN && (
        <button type="button" className="sidebar-link" onClick={() => setAll((a) => !a)}>
          {all ? 'Fewer' : `More (${missions.length - HISTORY_SHOWN})`}
        </button>
      )}
    </div>
  );
}
