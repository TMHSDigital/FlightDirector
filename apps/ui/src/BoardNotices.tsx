// The notices across the top of the board (#304): the daemon connection lost, an error the daemon
// carried on from, and layouts or flights that cannot be saved.
import { assistantEnabled, quickActionByKey } from '@fd/shared';
import { drivingText } from './assistant';
import { daemonErrorNotice } from './daemonError';
import { confirmUnsaved, useBoard } from './store';

export function BoardNotices({
  onReconnect,
  onAssistantNoted,
  onSettings,
  onAssistantLevel,
  onStopAssistant,
}: {
  onReconnect: () => void;
  /** The user has read that the Assistant is on: the note is not shown again. */
  onAssistantNoted: () => void;
  /** Open Settings at the Assistant. */
  onSettings: () => void;
  /** The user's choice of level, here after a restart with Full on. */
  onAssistantLevel: (level: 'limited' | 'full') => void;
  /** Stop what the Assistant is doing, not only its use of the window (#694). */
  onStopAssistant: () => void;
}) {
  // Full was on when the app last closed. The file alone never turns it on again: the Assistant
  // is in Limited until the user says to keep it.
  const fullPending = useBoard((s) => assistantEnabled(s.settings) && s.assistantLevel.pending);
  // A repeat from the last run waits for the user's word (docs/SPEC.md, Assistant, Autopilot).
  const repeatPending = useBoard((s) => s.assistantRepeat.pending);
  const repeatName = useBoard((s) =>
    s.assistantRepeat.pending
      ? (quickActionByKey(s.settings, s.assistantRepeat.pending.action)?.name ??
        s.assistantRepeat.pending.action)
      : '',
  );
  // Said once, to new installs and to existing users after the update that brought it.
  const assistantNote = useBoard(
    (s) => assistantEnabled(s.settings) && s.layouts.assistantNoted !== true,
  );
  const driving = useBoard((s) => s.assistantDriving);
  const drivingLine = useBoard((s) => drivingText(s.flights));
  const stoodDown = useBoard((s) => s.assistantStoodDown);
  const disconnected = useBoard((s) => s.disconnected);
  const daemonError = useBoard((s) => s.daemonError);
  const layoutsUnsaved = useBoard((s) => s.layoutsUnsaved);
  const resumeUnsaved = useBoard((s) => s.resumeUnsaved);
  return (
    <>
      {disconnected && (
        <p className="board-notice board-disconnected" role="alert">
          <span>
            Disconnected from FlightDirector. The board is out of date, and what you type does not
            reach your flights. It keeps trying to connect again.
          </span>
          <button
            type="button"
            className="primary"
            title="Connect again and show the flights as they are now"
            onClick={() => {
              if (confirmUnsaved('Reconnect')) onReconnect();
            }}
          >
            Reconnect
          </button>
        </p>
      )}
      {daemonError && (
        <p className="board-notice board-daemon-error" role="status">
          <span>
            {daemonErrorNotice(daemonError)}
            <span className="reason">Last error: {daemonError.reason}</span>
          </span>
          <button
            type="button"
            title="Hide this notice. It comes back if the daemon hits another error."
            onClick={() => useBoard.setState({ daemonError: null })}
          >
            Dismiss
          </button>
        </p>
      )}
      {/* Where the banner was, over the board: one above it would move what the user clicks. */}
      {stoodDown && !driving && (
        <p
          className="board-notice board-assistant-note board-driving"
          role="status"
          data-assistant-protected
        >
          <span>You used the app yourself, so the Assistant stopped using it.</span>
        </p>
      )}
      {driving && (
        <p
          className="board-notice board-assistant-note board-driving"
          role="status"
          data-assistant-protected
        >
          <span>{drivingLine}</span>
          <button
            type="button"
            className="primary"
            title="Stop what the Assistant is doing. Your own mouse or keyboard only stops it using the app."
            onClick={() => {
              window.fd.assistantInterrupted();
              onStopAssistant();
              useBoard.setState({ assistantDriving: false });
            }}
          >
            Stop
          </button>
        </p>
      )}
      {repeatPending && (
        <p className="board-notice board-assistant-note" role="status" data-assistant-protected>
          <span>
            "{repeatName}" was repeating every {repeatPending.minutes} minutes
            {repeatPending.repo ? ` in ${repeatPending.repo}` : ''} when FlightDirector last closed.
            It does not start again until you say so.
          </span>
          <button
            type="button"
            title="Repeat it again, as before"
            onClick={() => void useBoard.getState().repeatApi?.confirm(true)}
          >
            Keep it
          </button>
          <button
            type="button"
            className="primary"
            title="Stop repeating it"
            onClick={() => void useBoard.getState().repeatApi?.confirm(false)}
          >
            Stop
          </button>
        </p>
      )}
      {fullPending && (
        <p className="board-notice board-assistant-note" role="status" data-assistant-protected>
          <span>
            The Assistant was in Full ("act as me") when FlightDirector last closed. It is in
            Limited now, and asks you first, until you say to keep Full: in Full it answers
            permission cards, approves plans, and changes settings without asking.
          </span>
          <button
            type="button"
            title="Full again: the Assistant acts as you, without asking"
            onClick={() => onAssistantLevel('full')}
          >
            Keep Full
          </button>
          <button
            type="button"
            className="primary"
            title="Leave it in Limited: it asks you first"
            onClick={() => onAssistantLevel('limited')}
          >
            Stay Limited
          </button>
        </p>
      )}
      {assistantNote && (
        <p className="board-notice board-assistant-note" role="status" data-assistant-protected>
          <span>
            The Assistant is on: an agent you can ask about everything running here. Click its row
            at the top of the flight list to talk to it (the first time, Claude Code asks whether to
            trust its folder). You can turn it off in Settings, Assistant.
          </span>
          <button type="button" title="Open Settings at the Assistant" onClick={onSettings}>
            Settings
          </button>
          <button type="button" title="Hide this note for good" onClick={onAssistantNoted}>
            Got it
          </button>
        </p>
      )}
      {layoutsUnsaved && (
        <p className="board-notice" role="status">
          The layout could not be saved to layouts.json, so changes to it are lost when the app
          restarts. The daemon log says why.
        </p>
      )}
      {resumeUnsaved && (
        <p className="board-notice" role="status">
          Flights cannot be saved for resume: flights.json could not be read. They will be saved
          once it can be.
        </p>
      )}
    </>
  );
}
