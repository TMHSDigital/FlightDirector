// Settings, Assistant, Remote Control (#637): the Assistant's session, and optionally every
// flight's, started with Claude Code's Remote Control, so Claude Duet, claude.ai, and the Claude
// app can reach it. The user's alone: every control is data-assistant-protected, and no tool of
// the Assistant's reads or changes these settings.
import { REMOTE_NAME_MAX, RemoteName, remoteEligible, type Settings } from '@fd/shared';
import { useState } from 'react';
import { useBoard } from './store';

type AssistantSettings = NonNullable<Settings['assistant']>;

export function RemoteControlSettings({
  settings,
  saveAssistant,
  onRestart,
}: {
  settings: Settings;
  saveAssistant: (change: Partial<AssistantSettings>) => void;
  /** Stop the Assistant and start it again on its conversation, so the change applies now. */
  onRestart: () => Promise<unknown>;
}) {
  const signIn = useBoard((s) => s.signIn);
  const running = useBoard((s) => s.flights.some((f) => f.role === 'assistant' && !f.exit));
  const live = useBoard((s) => s.flights.find((f) => f.role === 'assistant' && !f.exit)?.remote);
  const a = settings.assistant ?? {};
  const [name, setName] = useState(a.remoteName ?? '');
  const [nameError, setNameError] = useState<string | null>(null);
  const [restart, setRestart] = useState<{ busy: boolean; text: string | null }>({
    busy: false,
    text: null,
  });
  const eligible = remoteEligible(signIn);

  const saveName = () => {
    const text = name.trim();
    if (text === '') {
      setNameError(null);
      if (a.remoteName !== undefined) saveAssistant({ remoteName: undefined });
      return;
    }
    const checked = RemoteName.safeParse(text);
    if (!checked.success) {
      setNameError(
        `At most ${REMOTE_NAME_MAX} characters: letters, digits, spaces, and . _ , : ' ( ) -, starting with a letter or digit.`,
      );
      return;
    }
    setNameError(null);
    if (checked.data !== a.remoteName) saveAssistant({ remoteName: checked.data });
  };

  return (
    <div className="remote-control" data-assistant-protected>
      <h4>Remote Control</h4>
      <p className="muted">
        Starts the Assistant's Claude Code session with Remote Control, so you can reach it from
        Claude Duet, claude.ai, and the Claude app while you are away: ask what needs you, and give
        it your answers for flights that wait on you. Anyone signed in to your claude.ai account can
        then reach it, and in Full act as you. Messages pass through Anthropic's servers.
      </p>
      {!eligible && (
        <p className="muted remote-ineligible" role="note">
          Remote Control needs Claude Code signed in with a claude.ai plan (Pro, Max, Team, or
          Enterprise). You are signed in with {signIn.method ?? 'another method'}, so a session
          started with it does not connect.
        </p>
      )}
      <label
        className="row"
        title="The Assistant's session starts with claude --remote-control. It applies the next time the Assistant starts, or now with Restart the Assistant. Only you can change this."
      >
        <input
          type="checkbox"
          checked={a.remoteControl === true}
          onChange={(e) => saveAssistant({ remoteControl: e.target.checked || undefined })}
          data-assistant-protected
        />
        Reachable from Claude Duet
      </label>
      <label
        className="remote-name"
        title="The name its Remote Control session shows in Duet, claude.ai, and the Claude app. Empty uses FlightDirector Assistant with this computer's name."
      >
        <span>Session name</span>
        <input
          value={name}
          maxLength={REMOTE_NAME_MAX}
          placeholder="FlightDirector Assistant (this computer's name)"
          aria-invalid={nameError !== null}
          onChange={(e) => setName(e.target.value)}
          onBlur={saveName}
          data-assistant-protected
        />
      </label>
      {nameError && (
        <p className="error" role="alert">
          {nameError}
        </p>
      )}
      <label
        className="row"
        title="Every flight started from now on gets Remote Control too, named with its own name and the rule (FlightDirector: answer only when the Assistant asks). Flights already running keep how they started."
      >
        <input
          type="checkbox"
          checked={a.remoteFlights === true}
          onChange={(e) => saveAssistant({ remoteFlights: e.target.checked || undefined })}
          data-assistant-protected
        />
        Also every flight
      </label>
      <p className="muted">
        With every flight on, Duet can type into any of them. Each is named so Duet answers it only
        when the Assistant has told you what it asks, but that is a request to Duet, not something
        the app can enforce.
      </p>
      <div className="row">
        <button
          type="button"
          disabled={!running || restart.busy}
          title="Stop the Assistant and start it again on the same conversation, so these settings apply now."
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
        <span className="muted" role="status">
          {restart.text ??
            (running
              ? live
                ? `Running with Remote Control as "${live}".`
                : 'Running without Remote Control.'
              : '')}
        </span>
      </div>
    </div>
  );
}
