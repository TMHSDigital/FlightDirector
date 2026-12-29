import type { FlightInfo } from '@fd/shared';
import type { ShownStatus } from './shownStatus';

export const STATUS_LABEL: Record<ShownStatus, string> = {
  starting: 'starting',
  working: 'working',
  'needs-you': 'needs you',
  background: 'background',
  scheduled: 'scheduled',
  paused: 'paused',
  done: 'done',
  stopped: 'stopped',
  idle: 'idle',
  asleep: 'asleep',
  exited: 'exited',
  error: 'error',
};

/** Shown on a flight whose hooks never reached the daemon (FlightInfo.hooksMissing). */
export const HOOKS_MISSING_NOTE = 'No status from Claude: hooks are not reaching FlightDirector';

/** Where to look when hooks are missing: what FlightDirector's hooks need. */
export const HOOKS_MISSING_HELP =
  'Status comes from Claude Code hooks. If Claude is asking whether to trust this folder, answer that first: hooks start once it is trusted. Otherwise check that Git for Windows (for its curl and Git Bash) is installed, and that hooks are not turned off in your Claude settings (disableAllHooks or managed-only hooks).';

/**
 * Whether to say a flight's SessionStart hook cannot arrive (FlightInfo.sessionStartMissing):
 * while it still shows starting, and unless the wider hooks-missing note already shows.
 */
export function showsSessionStartMissing(flight: FlightInfo): boolean {
  return (
    flight.sessionStartMissing === true &&
    flight.status === 'starting' &&
    !flight.hooksMissing &&
    !flight.exit
  );
}

export const SESSION_START_MISSING_NOTE = 'No curl: Claude cannot say this session started';

export const SESSION_START_MISSING_HELP =
  'FlightDirector found no curl when it started, and Claude needs it to report that a session started. The flight shows starting until its first prompt, and a first prompt from a launch is not typed for you: use Send first prompt once Claude is ready. Git for Windows brings curl; quit FlightDirector and start it again after installing.';

/** What to do about a flight that is asleep and could not be woken (#641). */
export const WAKE_FAILED_HELP =
  'Its conversation and any prompt kept for it are still here. Wake tries again; Start again puts a new session in its place, with the kept prompt but without the conversation.';

/** A colored dot for a flight's status; the label is its accessible name. */
export function StatusDot({ status }: { status: ShownStatus }) {
  return (
    <span
      className={`status-dot status-${status}`}
      role="img"
      aria-label={STATUS_LABEL[status]}
      title={STATUS_LABEL[status]}
    />
  );
}
