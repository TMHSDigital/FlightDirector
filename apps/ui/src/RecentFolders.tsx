import { errorText, type FlightInfo, type RecentFolder } from '@fd/shared';
import { useEffect, useState } from 'react';
import type { LaunchApi } from './daemon';
import { flightTitle } from './layout';

/** How many recent folders show before More. */
const RECENT_SHOWN = 5;

/**
 * Folders flights were started in, newest first (docs/SPEC.md, Launches). A click starts a plain
 * flight there, as + Flight does; Launch... opens the Launch dialog with the folder filled in.
 * Reloaded whenever `reload` changes, so a flight started anywhere moves its folder to the top.
 */
export function RecentFolders({
  launches,
  reload,
  open,
  onToggle,
  onStarted,
  onLaunchIn,
}: {
  launches: LaunchApi;
  reload: unknown;
  /** Whether the section is expanded; collapsed, only its heading shows. */
  open: boolean;
  onToggle: () => void;
  onStarted: (flight: FlightInfo) => void;
  onLaunchIn: (folder: string) => void;
}) {
  const [recent, setRecent] = useState<RecentFolder[]>([]);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload is only a trigger to read again
  useEffect(() => {
    let live = true;
    launches.recent().then(
      (list) => {
        if (live) setRecent(list);
      },
      // Recent is a shortcut; when it cannot load, the section just stays hidden.
      () => {
        if (live) setRecent([]);
      },
    );
    return () => {
      live = false;
    };
  }, [launches, reload]);

  if (recent.length === 0) return null;

  const run = async (folder: string, action: () => Promise<void>) => {
    setError(null);
    setBusy(folder);
    try {
      await action();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const start = (folder: string) =>
    run(folder, async () => {
      onStarted(await launches.startIn(folder));
      setRecent(await launches.recent());
    });

  const forget = (folder: string) =>
    run(folder, async () => setRecent(await launches.forgetRecent(folder)));

  const shown = !open ? [] : all ? recent : recent.slice(0, RECENT_SHOWN);
  return (
    <div className="recent-folders">
      <button
        type="button"
        className="control-label section-toggle"
        aria-expanded={open}
        title={open ? 'Hide recent folders' : 'Show recent folders'}
        onClick={onToggle}
      >
        Recent <span className="count">{recent.length}</span>
      </button>
      <ul>
        {shown.map((f) => {
          const name = flightTitle(f.path);
          return (
            <li key={f.path} className={f.exists ? undefined : 'gone'}>
              <button
                type="button"
                className="recent-start"
                disabled={!f.exists || busy !== null}
                title={f.exists ? `Start a flight in ${f.path}` : `${f.path} no longer exists`}
                onClick={() => void start(f.path)}
              >
                {busy === f.path ? 'Starting...' : name}
              </button>
              <span className="recent-actions">
                {f.exists && (
                  <button
                    type="button"
                    className="small"
                    title="Open Launch with this folder, for a first prompt, options, or a worktree"
                    onClick={() => onLaunchIn(f.path)}
                  >
                    Launch...
                  </button>
                )}
                <button
                  type="button"
                  className="small"
                  aria-label={`Remove ${name} from recent`}
                  title="Remove from recent"
                  disabled={busy !== null}
                  onClick={() => void forget(f.path)}
                >
                  Remove
                </button>
              </span>
            </li>
          );
        })}
      </ul>
      {open && recent.length > RECENT_SHOWN && (
        <button type="button" className="quiet small" onClick={() => setAll((a) => !a)}>
          {all ? 'Fewer' : `More (${recent.length - RECENT_SHOWN})`}
        </button>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
