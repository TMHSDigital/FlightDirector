// The daemon's last errors and warnings in Settings, Logs (#524). Read while the page shows, which
// marks them seen, so the count in the flight list's foot goes; read again when more arrive.
import { type DaemonErrors, errorText } from '@fd/shared';
import { useEffect, useState } from 'react';
import { useBoard } from './store';

export function DaemonErrorsList({
  shown,
  read,
}: {
  shown: boolean;
  /** Reads them and marks them seen. */
  read: () => Promise<DaemonErrors>;
}) {
  const unseen = useBoard((s) => s.daemonErrors);
  const [list, setList] = useState<DaemonErrors['errors'] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    // Read again whenever more arrive while the page shows.
    if (!shown || (list !== null && unseen === 0)) return;
    let live = true;
    read().then(
      (d) => {
        if (!live) return;
        setList(d.errors);
        setFailed(null);
        // Seen now: the foot's count goes at once, not at the daemon's next push.
        useBoard.setState({ daemonErrors: d.unseen });
      },
      (err: unknown) => live && setFailed(errorText(err)),
    );
    return () => {
      live = false;
    };
  }, [shown, unseen, read, list]);

  return (
    <div className="daemon-errors">
      <h4>Daemon errors</h4>
      {failed ? (
        <p className="error">Could not read them: {failed}</p>
      ) : list === null ? (
        <p className="muted">Reading...</p>
      ) : list.length === 0 ? (
        <p className="muted">None since the daemon started.</p>
      ) : (
        <>
          <p className="muted">
            The newest {list.length} since the daemon started, newest first, with paths, names, and
            tokens replaced as in Copy diagnostics. daemon.log has them all.
          </p>
          <ul>
            {list.map((e) => (
              <li key={`${e.at} ${e.level} ${e.text}`}>
                <span className="muted">
                  {new Date(e.at).toLocaleTimeString()} {e.level === 'warn' ? 'warning' : 'error'}
                </span>
                <pre>{e.text}</pre>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
