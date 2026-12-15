import { errorText, type FlightInfo, type MissionInfo } from '@fd/shared';
import { useEffect, useRef, useState } from 'react';

/**
 * Whether a mission may be removed from history (#444): it has ended (landed, abandoned, or
 * stopped) and no flight of it is still running. The daemon checks the same before it forgets,
 * and also refuses while a flight of it waits to be resumed or its cleanup has not finished
 * (#561); the view then shows the reason it gives.
 */
export function canForgetMission(
  mission: Pick<MissionInfo, 'id' | 'phase'>,
  flights: readonly FlightInfo[],
): boolean {
  const ended =
    mission.phase === 'landed' || mission.phase === 'abandoned' || mission.phase === 'stopped';
  return ended && !flights.some((f) => f.constellation?.id === mission.id && f.exit === null);
}

/**
 * Remove from history, in a past mission's view (#444). It asks first, in place, saying what goes
 * and that it cannot be undone; Cancel has focus, and Esc is Cancel. Not on the phone.
 */
export function MissionForget({
  mission,
  onForget,
  onRemoved,
}: {
  mission: Pick<MissionInfo, 'id' | 'name'>;
  onForget: (missionId: string) => Promise<void>;
  /** After the daemon has forgotten it: close the view. */
  onRemoved?: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (asking) cancel.current?.focus();
  }, [asking]);

  const close = () => {
    setAsking(false);
    // The opener comes back once the question is gone.
    setTimeout(() => opener.current?.focus(), 0);
  };
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await onForget(mission.id);
      setAsking(false);
      onRemoved?.();
    } catch (err) {
      setError(`Could not remove the mission: ${errorText(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mission-forget">
      {asking ? (
        <div
          className="mission-forget-confirm"
          role="alertdialog"
          aria-label={`Remove the mission ${mission.name} from history`}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            close();
          }}
        >
          <p>
            <strong>Remove the mission {mission.name} from history?</strong>
          </p>
          <p>
            Its record and its log are deleted. This cannot be undone. Its branches and commits in
            the repo are not touched.
          </p>
          <div className="row">
            <button type="button" disabled={busy} onClick={() => void remove()}>
              Remove from history
            </button>
            <button ref={cancel} type="button" className="primary" disabled={busy} onClick={close}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button
          ref={opener}
          type="button"
          className="quiet"
          title="Forget this mission and delete its log. You are asked first."
          onClick={() => setAsking(true)}
        >
          Remove from history...
        </button>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
