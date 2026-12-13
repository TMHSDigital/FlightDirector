import { errorText, type Settings, type TraceLevel } from '@fd/shared';
import { useState } from 'react';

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
}: {
  settings: Settings;
  onSaveSettings: (settings: Settings) => Promise<void> | void;
}) {
  const [error, setError] = useState<string | null>(null);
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
      {error && <p className="error">{error}</p>}
    </div>
  );
}
