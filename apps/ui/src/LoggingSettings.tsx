import {
  errorText,
  RECORD_MINUTES,
  type RecordingState,
  type Settings,
  type TraceLevel,
} from '@fd/shared';
import { useState } from 'react';
import { RecordingLeft } from './RecordingLeft';

const LEVELS: readonly { value: TraceLevel; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'info', label: 'Info: what changes' },
  { value: 'debug', label: 'Debug: every event' },
  { value: 'trace', label: 'Trace: also every keystroke and frame' },
];

/**
 * Settings, Logs: detailed logging (docs/SPEC.md, Detailed logging, #406). Off unless the user
 * turns it on; Include content lets what was typed, prompted, and printed be written whole. It is
 * the user's alone: the Assistant has no tool for it, and window control refuses these controls.
 */
export function LoggingSettings({
  settings,
  onSaveSettings,
  recording = { active: null, last: null },
  onRecord,
  onStopRecording,
  onCopyRecording,
  onDeleteTraces,
}: {
  settings: Settings;
  onSaveSettings: (settings: Settings) => Promise<void> | void;
  /** Record a bug (#521): running, or the last that ended. */
  recording?: RecordingState;
  onRecord?: () => void;
  onStopRecording?: () => void;
  /** Copy diagnostics with the last recording's trace. */
  onCopyRecording?: () => void;
  /** Delete every trace file (#622); how many went. */
  onDeleteTraces?: () => Promise<number>;
}) {
  const [error, setError] = useState<string | null>(null);
  // Delete traces asks once more before it deletes, then says how many files went.
  const [deleting, setDeleting] = useState<'ask' | 'busy' | null>(null);
  const [deleted, setDeleted] = useState<string | null>(null);
  const deleteTraces = () => {
    if (!onDeleteTraces) return;
    setDeleting('busy');
    setError(null);
    onDeleteTraces()
      .then((n) => setDeleted(n === 1 ? 'Deleted 1 trace file.' : `Deleted ${n} trace files.`))
      .catch((err: unknown) => setError(errorText(err)))
      .finally(() => setDeleting(null));
  };
  const level = settings.logging?.level ?? 'off';
  const content = settings.logging?.content === true;
  const save = (next: { level: TraceLevel; content?: boolean }) => {
    setError(null);
    const { logging: _old, ...rest } = settings;
    const value =
      next.level === 'off'
        ? rest
        : { ...rest, logging: { level: next.level, ...(next.content ? { content: true } : {}) } };
    void Promise.resolve(onSaveSettings(value)).catch((err: unknown) => setError(errorText(err)));
  };
  return (
    <div className="logging-settings" data-assistant-protected>
      <h4>Detailed logging</h4>
      <p className="muted">
        A step-by-step record of what the app does, for finding a bug: flights, their status and
        hooks, permission cards, the Assistant's and Directors' tool calls, missions, requests, and
        the windows. It is written to the logs folder (trace-*.jsonl, the last five runs kept, at
        most 100 MB of each) and added to Copy diagnostics. It never holds a token, and stays on
        this PC.
      </p>
      <label className="row">
        <span>Level</span>
        <select
          value={level}
          onChange={(e) => save({ level: e.target.value as TraceLevel, content })}
        >
          {LEVELS.map((l) => (
            <option key={l.value} value={l.value}>
              {l.label}
            </option>
          ))}
        </select>
      </label>
      {level !== 'off' && (
        <label className="row">
          <input
            type="checkbox"
            checked={content}
            onChange={(e) => save({ level, content: e.target.checked })}
          />
          <span>
            Include content: what you type, prompts, and terminal output are written whole. Off,
            only their length is. Turn it off again before sharing a log.
          </span>
        </label>
      )}
      {onDeleteTraces && (
        <div className="row">
          {deleting === 'ask' ? (
            <>
              <span>Delete every trace in the logs folder, this run's too?</span>
              <button type="button" onClick={deleteTraces}>
                Delete
              </button>
              <button type="button" onClick={() => setDeleting(null)}>
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              title="Delete the trace files (trace-*.jsonl), with anything written with content; daemon.log stays"
              disabled={deleting === 'busy'}
              onClick={() => {
                setDeleted(null);
                setDeleting('ask');
              }}
            >
              Delete traces
            </button>
          )}
          {deleted && <span role="status">{deleted}</span>}
        </div>
      )}
      <h4>Activity record</h4>
      <label className="row">
        <input
          type="checkbox"
          checked={settings.activityRecord !== false}
          onChange={(e) => {
            setError(null);
            const { activityRecord: _old, ...rest } = settings;
            void Promise.resolve(
              onSaveSettings(e.target.checked ? rest : { ...rest, activityRecord: false }),
            ).catch((err: unknown) => setError(errorText(err)));
          }}
        />
        <span>
          Keep a record of what each flight ran and edited, and how its permissions were decided, in
          the activity folder of the app's data, with secrets taken out. Never a prompt, a reply, or
          a file's contents. A flight's record goes when you close it.
        </span>
      </label>
      {error && <p className="error">{error}</p>}
      {onRecord && (
        <>
          <h4>Record a bug</h4>
          <p className="muted">
            Logs at Debug for {RECORD_MINUTES.default} minutes, or until you stop it, then goes back
            to your setting above, even if the app is closed meanwhile. Make the problem happen
            while it records, then copy the diagnostics for that time into your bug report.
          </p>
          <div className="row">
            {recording.active ? (
              <>
                <span role="status">
                  Recording, <RecordingLeft until={recording.active.until} /> left
                </span>
                <button type="button" title="Stop recording now" onClick={onStopRecording}>
                  Stop recording
                </button>
              </>
            ) : (
              <button
                type="button"
                title={`Log at Debug for ${RECORD_MINUTES.default} minutes, then go back to your setting`}
                onClick={onRecord}
              >
                Record a bug
              </button>
            )}
            {!recording.active && recording.last && (
              <button
                type="button"
                title="Put the diagnostics on the clipboard, with what was logged while it recorded"
                onClick={onCopyRecording}
              >
                Copy diagnostics for the recording
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
