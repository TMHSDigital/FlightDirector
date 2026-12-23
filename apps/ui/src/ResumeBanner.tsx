import { errorText } from '@fd/shared';
import { type CSSProperties, useState } from 'react';
import { flightLabel, pathTail } from './layout';
import { movedText } from './moved';
import { useBoard } from './store';

/**
 * Previous flights to resume, shown until they are all resumed or dismissed: a card at the top
 * of the board, narrow enough that each flight's Resume and Dismiss sit beside its name.
 */
export function ResumeBanner({
  onResumeAll,
  onResume,
  onDismiss,
  onDismissOne,
}: {
  onResumeAll: () => Promise<void>;
  onResume: (id: string) => Promise<void>;
  onDismiss: () => Promise<void>;
  onDismissOne: (id: string) => Promise<void>;
}) {
  const records = useBoard((s) => s.resumable);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (records.length === 0) return null;

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const n = records.length;

  return (
    <section className="resume" aria-labelledby="resume-title">
      <div className="resume-card">
        <div className="resume-head">
          <div className="resume-text">
            <h2 id="resume-title">
              {n} flight{n === 1 ? ' was' : 's were'} running when FlightDirector last closed
            </h2>
            <p>Nothing restarts until you choose. Each resumes with its conversation.</p>
          </div>
          <div className="resume-actions">
            <button
              type="button"
              className="primary"
              disabled={busy || records.every((r) => r.folderGone || r.moved)}
              title="Start every flight below again, each with its conversation"
              onClick={() => run(onResumeAll)}
            >
              Resume all
            </button>
            <button
              type="button"
              className="quiet"
              disabled={busy}
              title="Do not offer any of these flights again"
              onClick={() => run(onDismiss)}
            >
              Dismiss all
            </button>
          </div>
        </div>
        <ul>
          {records.map((r) => {
            const name = flightLabel(r);
            return (
              <li
                key={r.id}
                style={r.color ? ({ '--accent': r.color } as CSSProperties) : undefined}
              >
                <span className="accent" aria-hidden="true" />
                <span className="name">{name}</span>
                <span className="path" title={r.cwd}>
                  {pathTail(r.cwd)}
                </span>
                {r.moved && <span className="path">{movedText(r.moved)}</span>}
                {r.folderGone ? (
                  <span
                    className="gone"
                    title="This flight's folder no longer exists, so it cannot start"
                  >
                    Folder is gone
                  </span>
                ) : (
                  <button
                    type="button"
                    className="small"
                    disabled={busy}
                    aria-label={`Resume ${name}`}
                    title="Start this flight again with its conversation"
                    onClick={() => run(() => onResume(r.id))}
                  >
                    Resume
                  </button>
                )}
                <button
                  type="button"
                  className="quiet small"
                  disabled={busy}
                  aria-label={`Dismiss ${name}`}
                  title="Do not offer this flight again"
                  onClick={() => run(() => onDismissOne(r.id))}
                >
                  Dismiss
                </button>
              </li>
            );
          })}
        </ul>
        {error && <p className="error">{error}</p>}
      </div>
    </section>
  );
}
