import { errorText, type FlightInfo, type HandoffDraft, type HandoffRequest } from '@fd/shared';
import { useEffect, useRef, useState } from 'react';
import { useDialogFocus } from './dialogFocus';
import { branchFor, uniqueName } from './launchForm';
import { flightLabel } from './layout';
import { useBoard } from './store';

/**
 * Hand off to a new flight (docs/SPEC.md, Handing a flight off; #508): a fresh session on this
 * flight's work, with a first prompt the daemon made of its branch, commits, changes, and last
 * message. The user reads and edits it here before anything starts.
 */
export function HandoffDialog({
  flight,
  draft,
  start,
  onStarted,
  onClose,
}: {
  flight: FlightInfo;
  draft: (flightId: string) => Promise<HandoffDraft>;
  start: (flightId: string, request: HandoffRequest) => Promise<FlightInfo>;
  onStarted: (next: FlightInfo) => void;
  onClose: () => void;
}) {
  const dialog = useDialogFocus<HTMLDivElement>();
  const [name, setName] = useState(() =>
    uniqueName(flightLabel(flight), useBoard.getState().flights.map(flightLabel)),
  );
  const [where, setWhere] = useState<'same' | 'worktree'>('same');
  /** The branch as typed; until then it follows the name. */
  const [branch, setBranch] = useState<string | null>(null);
  const [made, setMade] = useState<HandoffDraft | null>(null);
  /** The prompt once the user changed it: then it stays theirs, wherever the flight starts. */
  const [edited, setEdited] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // As it is now: it may finish or exit while the dialog is open.
  const now = useBoard((s) => s.flights.find((f) => f.id === flight.id)) ?? flight;

  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  useEffect(() => {
    let current = true;
    latestDraft.current(flight.id).then(
      (d) => current && setMade(d),
      (err: unknown) => current && setError(errorText(err)),
    );
    return () => {
      current = false;
    };
  }, [flight.id]);

  const prompt = edited ?? (where === 'worktree' ? made?.worktree : made?.same) ?? '';
  const branchName = branch ?? branchFor(name);
  const ready = !busy && made !== null && prompt.trim() !== '' && name.trim() !== '';
  const stops = where === 'same' && !now.exit;
  const submit = () => {
    setBusy(true);
    setError(null);
    start(flight.id, {
      name: name.trim(),
      prompt: prompt.trim(),
      ...(where === 'worktree' ? { branch: branchName.trim() } : {}),
    }).then(onStarted, (err: unknown) => {
      setBusy(false);
      setError(errorText(err));
    });
  };
  const dismiss = () => {
    if (busy) return;
    if (edited !== null && !window.confirm('Close and discard your changes to the prompt?')) return;
    onClose();
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the dimmed backdrop closes the dialog; Cancel does the same
    // biome-ignore lint/a11y/useKeyWithClickEvents: Cancel is the keyboard path
    <div className="switcher-backdrop" onClick={dismiss}>
      <div
        ref={dialog}
        tabIndex={-1}
        className="settings feedback handoff"
        role="dialog"
        aria-modal="true"
        aria-label="Hand off to a new flight"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') dismiss();
        }}
      >
        <div className="hotkeys-head">
          <span>Hand off {flightLabel(flight)} to a new flight</span>
        </div>
        <form
          className="feedback-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) submit();
          }}
        >
          <p className="muted">
            A fresh Claude Code session takes over this work. It has none of the conversation, only
            this first prompt, and keeps this flight's permission mode and model.
          </p>
          <label className="handoff-field">
            <span>Name</span>
            <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </label>
          <fieldset className="feedback-kinds">
            <legend>Where</legend>
            <label>
              <input
                type="radio"
                name="handoff-where"
                checked={where === 'same'}
                onChange={() => setWhere('same')}
              />
              The same folder
            </label>
            <label
              title={made && !made.worktree ? 'There is no commit to cut one from' : undefined}
            >
              <input
                type="radio"
                name="handoff-where"
                disabled={!made?.worktree}
                checked={where === 'worktree'}
                onChange={() => setWhere('worktree')}
              />
              A new worktree
            </label>
          </fieldset>
          {where === 'worktree' && (
            <label className="handoff-field">
              <span>Branch</span>
              <input
                value={branchName}
                maxLength={200}
                spellCheck={false}
                onChange={(e) => setBranch(e.target.value)}
              />
            </label>
          )}
          {stops && (
            <p className="muted">
              {flightLabel(flight)} is stopped first
              {now.status === 'working' || now.status === 'background'
                ? ', in the middle of what it is doing now'
                : ''}
              . It stays in the list, and you can resume it once the new flight has ended.
            </p>
          )}
          {where === 'worktree' && made !== null && made.uncommitted > 0 && (
            <p className="handoff-warning">
              {made.uncommitted === 1 ? '1 file has' : `${made.uncommitted} files have`} uncommitted
              changes, which a new worktree does not get.
            </p>
          )}
          <textarea
            aria-label="First prompt"
            rows={14}
            maxLength={20_000}
            placeholder={made || error ? '' : 'Reading the state of this flight...'}
            disabled={made === null}
            value={prompt}
            onChange={(e) => setEdited(e.target.value)}
          />
          {error && <p className="error">{error}</p>}
          <div className="dialog-actions">
            <button type="button" className="quiet" disabled={busy} onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={!ready}>
              {busy ? 'Starting...' : stops ? 'Stop it and hand off' : 'Hand off'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
