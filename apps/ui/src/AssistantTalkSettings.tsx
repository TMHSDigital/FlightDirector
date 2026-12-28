// Talk to the Assistant (#698): Claude Code's own dictation, turned on for the Assistant's session
// only. FlightDirector has no speech engine and never opens a microphone. The user's alone, like the
// whole page: every control is data-assistant-protected.
import { remoteEligible, resolveHotkeys, type Settings, type SignInState } from '@fd/shared';
import { onPhone } from './phone';
import { RestartAssistant } from './RestartAssistant';
import { useBoard } from './store';

/** Why dictation does not work with this sign-in, and what to do; null when it does, or may. */
export function talkProblem(signIn: SignInState): string | null {
  if (remoteEligible(signIn)) return null;
  const now = signIn.loggedIn
    ? `Claude Code is signed in with ${signIn.method ?? 'another method'}`
    : 'Claude Code is not signed in';
  return `${now}, so dictation does not work: sign in with a claude.ai account in Settings, Claude Code.`;
}

export function AssistantTalkSettings({
  settings,
  onSave,
  onRestart,
}: {
  settings: Settings;
  onSave: (on: boolean) => void;
  onRestart: () => Promise<unknown>;
}) {
  const problem = useBoard((s) => talkProblem(s.signIn));
  const running = useBoard((s) => s.flights.find((f) => f.role === 'assistant' && !f.exit));
  const on = settings.assistant?.voice === true;
  const live = running?.voice === true;
  return (
    <div className="assistant-talk-settings" data-assistant-protected>
      <label
        className="row"
        title="Turns on Claude Code's own dictation for the Assistant's session, from its next start. Your other flights and your own Claude Code settings stay as they are."
      >
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => onSave(e.target.checked)}
          data-assistant-protected
        />
        Talk to the Assistant
      </label>
      <p className="muted">
        Go to its tile ({resolveHotkeys(settings).assistant}), tap Space in the empty box, speak,
        and tap Space again to send. Nothing listens before you tap. Your voice is sent to Anthropic
        to be turned into text, and it needs Claude Code signed in with a claude.ai account.
      </p>
      {problem && (
        <p className="muted talk-problem" role="note">
          {problem}
        </p>
      )}
      {on && (
        <p className="muted">
          If it does not hear you, look in Windows Settings: Privacy & security, Microphone, where
          desktop apps must be allowed, and System, Sound, for the input it uses.
        </p>
      )}
      {(on || live) && (
        <RestartAssistant
          onRestart={onRestart}
          idle={
            !running
              ? ''
              : live === on
                ? 'Running with dictation on.'
                : on
                  ? 'Restart it to talk to it now.'
                  : 'Dictation is still on until it restarts.'
          }
        />
      )}
    </div>
  );
}

/** Under the Assistant's terminal while its session takes dictation: how, in one line. */
export function TalkLine({ flightId }: { flightId: string }) {
  const talks = useBoard((s) => s.flights.some((f) => f.id === flightId && f.voice && !f.exit));
  const problem = useBoard((s) => talkProblem(s.signIn));
  // The microphone is this PC's: Space on a phone or in another PC's browser does not start it.
  if (!talks || onPhone) return null;
  return (
    <p className="muted assistant-talk">
      {problem ?? (
        <>
          <kbd>Space</kbd> in the empty box to talk, <kbd>Space</kbd> again to send, <kbd>Esc</kbd>{' '}
          to drop it. Type to fix a word first, then <kbd>Enter</kbd>.
        </>
      )}
    </p>
  );
}
