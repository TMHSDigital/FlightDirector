import {
  type ChangeKind,
  type DirEntry,
  type DirListing,
  errorText,
  type FileNames,
} from '@fd/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FindInFiles } from './FindInFiles';
import { rankPaths } from './fuzzy';
import type { GitApi } from './GitPanel';
import { latestOnly } from './inOrder';
import { useLiveTick } from './liveTick';

const LETTER: Record<ChangeKind, string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  typechange: 'T',
  untracked: 'U',
  conflicted: '!',
};

export type OpenFile = (flightId: string, path: string, name: string, line?: number) => void;

type Loaded = DirListing | { error: string };

/**
 * The Files view: the flight's folder as a tree whose files open in the editor (docs/SPEC.md, Files
 * view). Folders load when expanded; open folders reload whenever the daemon says the repo changed.
 */
export function FilesPanel({
  flightId,
  git,
  onOpenFile,
}: {
  flightId: string | null;
  git: GitApi;
  onOpenFile: OpenFile;
}) {
  const tick = useLiveTick(flightId);
  const [dirs, setDirs] = useState<Map<string, Loaded>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // "Go to file": the query, every file's name (read once a query is typed), and the picked match.
  const [query, setQuery] = useState('');
  const [names, setNames] = useState<FileNames | { error: string } | null>(null);
  const [active, setActive] = useState(0);
  const searching = query.trim() !== '';
  // The flight shown now; a listing that arrives for an earlier one is dropped.
  const shown = useRef(flightId);
  shown.current = flightId;

  // A folder can be listed again before its first listing is back (expanded, then the repo
  // changes); only the answer to the latest request for it is shown.
  const [begin] = useState(() => latestOnly<string>());

  const load = useCallback(
    async (id: string, path: string) => {
      const isLatest = begin(path);
      let loaded: Loaded;
      try {
        loaded = await git.listDir(id, path);
      } catch (err) {
        loaded = { error: errorText(err) };
      }
      if (shown.current !== id || !isLatest()) return;
      setDirs((m) => new Map(m).set(path, loaded));
    },
    [git, begin],
  );

  // A different flight starts from its root, collapsed, with no query.
  useEffect(() => {
    setDirs(new Map());
    setExpanded(new Set());
    setQuery('');
    if (flightId) void load(flightId, '');
  }, [flightId, load]);

  // File names are read when a query is typed, and again after the repo changes. A result for an
  // earlier flight, or one read before the latest change, is dropped.
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick only marks the names stale
  useEffect(() => {
    setNames(null);
    if (!flightId || !searching) return;
    let current = true;
    git.fileNames(flightId).then(
      (loaded) => current && setNames(loaded),
      (err: unknown) => current && setNames({ error: errorText(err) }),
    );
    return () => {
      current = false;
    };
  }, [flightId, tick, searching, git]);

  // Arrowing through the matches keeps the picked one in view.
  const activeRow = useRef<HTMLButtonElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: active only says when to look
  useEffect(() => {
    activeRow.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  // The repo changed: reload the root and every open folder.
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick only triggers a reload; expanded is read at that moment
  useEffect(() => {
    if (!flightId || tick === 0) return;
    for (const path of ['', ...expanded]) void load(flightId, path);
  }, [tick]);

  if (!flightId) return <p className="git-note">Focus a flight to see its files.</p>;
  const root = dirs.get('');
  if (!root) return <p className="git-note">Reading the folder...</p>;
  if ('error' in root) return <p className="git-note error">{root.error}</p>;

  const toggle = (entry: DirEntry) => {
    if (expanded.has(entry.path)) {
      // Collapsing also closes every folder inside it, so none of them reloads on repo changes
      // while out of sight, and drops their listings. Expanding again shows the folder's own last
      // listing and reads it fresh.
      const inner = `${entry.path}/`;
      setExpanded(new Set([...expanded].filter((p) => p !== entry.path && !p.startsWith(inner))));
      setDirs((m) => new Map([...m].filter(([p]) => !p.startsWith(inner))));
      return;
    }
    setExpanded(new Set(expanded).add(entry.path));
    void load(flightId, entry.path);
  };

  const rows = (listing: Loaded | undefined, depth: number): React.ReactNode => {
    if (!listing)
      return (
        <li className="tree-note" style={{ paddingLeft: indent(depth) }}>
          ...
        </li>
      );
    if ('error' in listing) {
      return (
        <li className="tree-note error" style={{ paddingLeft: indent(depth) }}>
          {listing.error}
        </li>
      );
    }
    if (listing.entries.length === 0) {
      return (
        <li className="tree-note" style={{ paddingLeft: indent(depth) }}>
          Empty folder
        </li>
      );
    }
    return listing.entries.map((entry) => {
      const open = expanded.has(entry.path);
      const classes = [
        'tree-row',
        entry.ignored ? 'ignored' : '',
        entry.kind === 'outside' ? 'outside' : '',
        entry.status ? `kind-${entry.status}` : '',
      ].join(' ');
      return (
        <li key={entry.path}>
          <button
            type="button"
            className={classes}
            style={{ paddingLeft: indent(depth) }}
            disabled={entry.kind === 'outside'}
            title={
              entry.kind === 'outside'
                ? `${entry.path} (a link that leads outside this folder)`
                : entry.path
            }
            aria-expanded={entry.kind === 'dir' ? open : undefined}
            onClick={() =>
              entry.kind === 'dir'
                ? toggle(entry)
                : entry.kind === 'file' && onOpenFile(flightId, entry.path, entry.name)
            }
          >
            <span className="chevron">{entry.kind === 'dir' ? (open ? '▾' : '▸') : ''}</span>
            <span className="tree-name">{entry.name}</span>
            {entry.status && (
              <span className="tree-status">
                {entry.kind === 'dir' ? '•' : LETTER[entry.status]}
              </span>
            )}
          </button>
          {entry.kind === 'dir' && open && <ul>{rows(dirs.get(entry.path), depth + 1)}</ul>}
        </li>
      );
    });
  };

  const matches = names && 'paths' in names ? rankPaths(names.paths, query) : [];
  const pick = (path: string) => {
    onOpenFile(flightId, path, path.slice(path.lastIndexOf('/') + 1));
    setQuery('');
  };

  return (
    <div className="files">
      <input
        className="small go-to-file"
        type="search"
        aria-label="Go to file"
        title="Type part of a file's path to find it, then Enter to open it"
        placeholder="Go to file"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const step = e.key === 'ArrowDown' ? 1 : -1;
            setActive((i) => Math.min(Math.max(i + step, 0), Math.max(matches.length - 1, 0)));
          } else if (e.key === 'Enter') {
            const path = matches[active];
            if (path) pick(path);
          } else if (e.key === 'Escape') {
            setQuery('');
          }
        }}
      />
      {!searching && <FindInFiles flightId={flightId} git={git} onOpenFile={onOpenFile} />}
      {searching ? (
        <ul className="tree file-matches">
          {names === null && <li className="tree-note">Reading file names...</li>}
          {names && 'error' in names && <li className="tree-note error">{names.error}</li>}
          {names && 'paths' in names && matches.length === 0 && (
            <li className="tree-note">No file matches</li>
          )}
          {matches.map((path, i) => {
            const slash = path.lastIndexOf('/');
            return (
              <li key={path}>
                <button
                  ref={i === active ? activeRow : undefined}
                  type="button"
                  className={`tree-row ${i === active ? 'active' : ''}`}
                  title={path}
                  onClick={() => pick(path)}
                >
                  <span className="tree-name">{path.slice(slash + 1)}</span>
                  {slash > 0 && <span className="match-dir">{path.slice(0, slash)}</span>}
                </button>
              </li>
            );
          })}
          {names && 'paths' in names && names.truncated && (
            <li className="tree-note">
              Only {names.paths.length} files are searched; this folder has more.
            </li>
          )}
        </ul>
      ) : (
        <>
          <div className="git-subhead" title={root.root}>
            {root.root.split(/[\\/]/).filter(Boolean).at(-1) ?? root.root}
          </div>
          <ul className="tree">{rows(root, 0)}</ul>
        </>
      )}
    </div>
  );
}

function indent(depth: number): number {
  return 8 + depth * 12;
}
