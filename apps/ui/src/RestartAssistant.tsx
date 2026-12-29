// Settings, Assistant: the one restart (#743), so what applies at the Assistant's start (its mode,
// model, Chrome, notes, dictation, Remote Control) applies now. Its conversation goes on. Shown only
// while a change waits for it.
import type { Settings } from '@fd/shared';
import { useEffect, useState } from 'react';
import { useBoard } from './store';

/** What of the settings the Assistant's session reads only when it starts. Pure. */
function startSettings(settings: Settings): string {
  const { permissionMode, model, chrome, notes, voice, remoteControl, remoteName } =
    settings.assistant ?? {};
  return JSON.stringify([
    permissionMode ?? '',
    model ?? '',
    chrome === true,
    notes ?? '',
    voice === true,
    remoteControl === true,
    remoteName ?? '',
  ]);
}

/** The settings the running session started with, for as long as this window is open. */
let started: { run: string; settings: string } | null = null;

/** For the board: notes what each session of the Assistant starts with. */
export function useAssistantStart(): void {
  const run = useBoard((s) => {
    const f = s.flights.find((x) => x.role === 'assistant' && !x.exit);
    // The settings still to come from the daemon are not what it started with.
    return f && s.settings !== useBoard.getInitialState().settings ? `${f.id} ${f.pid}` : null;
  });
  useEffect(() => {
    if (run === null) started = null;
    else if (started?.run !== run) {
      started = { run, settings: startSettings(useBoard.getState().settings) };
    }
  }, [run]);
}

/** Whether the running Assistant has yet to follow a setting it reads only when it starts. */
export function useRestartWaits(settings: Settings): boolean {
  return useBoard((s) => {
    const f = s.flights.find((x) => x.role === 'assistant' && !x.exit);
    if (!f) return false;
    const { voice, remoteControl } = settings.assistant ?? {};
    // These two the session itself tells, also when this window opened after the change.
    if ((voice === true) !== (f.voice === true)) return true;
    if ((remoteControl === true) !== (f.remote !== undefined)) return true;
    return started?.run === `${f.id} ${f.pid}` && started.settings !== startSettings(settings);
  });
}

export function RestartAssistant({
  settings,
  onRestart,
}: {
  settings: Settings;
  /** Stop the Assistant and start it again on its conversation. */
  onRestart: () => Promise<unknown>;
}) {
  const waits = useRestartWaits(settings);
  const [restart, setRestart] = useState<{ busy: boolean; text: string | null }>({
    busy: false,
    text: null,
  });
  if (!waits && !restart.busy && restart.text === null) return null;
  return (
    <div className="row assistant-restart" data-assistant-protected>
      {(waits || restart.busy) && (
        <button
          type="button"
          disabled={restart.busy}
          title="Stop the Assistant and start it again on the same conversation, so your changes apply now."
          onClick={() => {
            setRestart({ busy: true, text: null });
            onRestart().then(
              () => setRestart({ busy: false, text: 'The Assistant started again.' }),
              (err: unknown) =>
                setRestart({
                  busy: false,
                  text: `Could not restart it: ${err instanceof Error ? err.message : String(err)}`,
                }),
            );
          }}
          data-assistant-protected
        >
          {restart.busy ? 'Restarting...' : 'Restart the Assistant'}
        </button>
      )}
      <span className="muted" role="status">
        {waits || restart.busy
          ? (restart.text ?? 'Your changes apply when it starts again.')
          : restart.text}
      </span>
    </div>
  );
}
