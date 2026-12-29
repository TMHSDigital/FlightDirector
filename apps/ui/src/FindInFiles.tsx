import { errorText, FIND_QUERY, type FileHits } from '@fd/shared';
import { useEffect, useRef, useState } from 'react';
import type { OpenFile } from './FilesPanel';
import type { GitApi } from './GitPanel';

/** Hits grouped by file, files in the order git listed them. Pure. */
export function hitsByFile(hits: FileHits['hits']): [string, FileHits['hits']][] {
  const files = new Map<string, FileHits['hits']>();
  for (const hit of hits) {
    const list = files.get(hit.path);
    if (list) list.push(hit);
    else files.set(hit.path, [hit]);
  }
  return [...files];
}

/**
 * Find in files (docs/SPEC.md, Files view; #347): text in the flight's files, searched when
 * Enter is pressed, with hits grouped by file. A click opens the file at that line.
 */
export function FindInFiles({
  flightId,
  git,
  onOpenFile,
}: {
  flightId: string;
  git: GitApi;
  onOpenFile: OpenFile;
}) {
  const [query, setQuery] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [found, setFound] = useState<FileHits | { error: string } | 'searching' | null>(null);
  // The latest search only: an answer to an earlier one, or for another flight, is dropped.
  const asked = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a different flight starts empty
  useEffect(() => {
    asked.current++;
    setQuery('');
    setFound(null);
  }, [flightId]);

  const clear = () => {
    asked.current++;
    setFound(null);
  };
  const search = () => {
    const q = query.trim();
    if (q.length < FIND_QUERY.min) return;
    const mine = ++asked.current;
    setFound('searching');
    git.findInFiles(flightId, q, matchCase).then(
      (hits) => mine === asked.current && setFound(hits),
      (err: unknown) => mine === asked.current && setFound({ error: errorText(err) }),
    );
  };

  return (
    <div className="find-in-files">
      <div className="find-row">
        <input
          className="small"
          type="search"
          aria-label="Find in files"
          title="Type text to find in this flight's files, then Enter. Ignored and binary files are left out."
          placeholder="Find in files"
          maxLength={FIND_QUERY.max}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            // An empty box shows no results, and a search still on its way is dropped (#765).
            if (e.target.value === '') clear();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              search();
            } else if (e.key === 'Escape') {
              setQuery('');
              clear();
            }
          }}
        />
        <label title="Match upper and lower case exactly">
          <input
            type="checkbox"
            checked={matchCase}
            onChange={(e) => setMatchCase(e.target.checked)}
          />
          Aa
        </label>
      </div>
      {found === 'searching' && <p className="tree-note">Searching...</p>}
      {found && found !== 'searching' && 'error' in found && (
        <p className="tree-note error">{found.error}</p>
      )}
      {found && found !== 'searching' && 'hits' in found && (
        <ul className="tree find-hits">
          {!found.repo && <li className="tree-note">Find in files works in a git repo.</li>}
          {found.repo && found.hits.length === 0 && <li className="tree-note">No matches</li>}
          {hitsByFile(found.hits).map(([path, hits]) => (
            <li key={path}>
              <div className="find-file" title={path}>
                {path}
              </div>
              <ul>
                {hits.map((hit) => (
                  <li key={hit.line}>
                    <button
                      type="button"
                      className="tree-row"
                      title={`Open ${path} at line ${hit.line}`}
                      onClick={() =>
                        onOpenFile(flightId, path, path.slice(path.lastIndexOf('/') + 1), hit.line)
                      }
                    >
                      <span className="find-line">{hit.line}</span>
                      <span className="find-text">{hit.text}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </li>
          ))}
          {found.truncated && (
            <li className="tree-note">Only the first {found.hits.length} matches are shown.</li>
          )}
        </ul>
      )}
    </div>
  );
}
