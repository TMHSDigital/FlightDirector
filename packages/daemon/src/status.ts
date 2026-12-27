import { createHash } from 'node:crypto';
import type { FlightInfo, FlightStatus, HookPayload } from '@fd/shared';

export type StatusEvent =
  | { type: 'hook'; payload: HookPayload }
  /** The user focused the flight in the UI. */
  | { type: 'seen' }
  /** A permission the flight asked for was answered in the app (a mission's card or rule). */
  | { type: 'answered' }
  /** The PTY ended; `stopped` when the user stopped the flight, so the kill is not an error. */
  | { type: 'exit'; exitCode: number; stopped?: boolean }
  /** A continue was scheduled for the flight (Continue at, #363), or it was dropped (#545). */
  | { type: 'continue'; scheduled: boolean }
  /**
   * What the terminal of a flight between turns shows (prompt-box.ts, #682): a menu of Claude
   * Code's own, a local command still running, or its prompt box again, with the status it had
   * before. Claude Code sends no hook for any of them.
   */
  | { type: 'screen'; shows: LocalKind }
  /** A turn ended and Claude Code went on with a prompt sent during it, which no hook says (#694). */
  | { type: 'went-on' }
  /**
   * Its Claude Code was ended to free memory (#641), or did not come up again; and it is there
   * again, at its prompt.
   */
  | { type: 'slept' }
  | { type: 'woke' }
  | { type: 'screen'; shows: 'prompt'; back: FlightStatus };

/** What a flight between turns does that sends no hook: a menu is open, or a command runs. */
export type LocalKind = NonNullable<FlightInfo['local']>;

/**
 * The one place flight status changes (see docs/SPEC.md, Status model). Pure: the registry
 * feeds it every hook event, "seen" intent, and PTY exit. `waiting` is how many of the flight's
 * calls still wait on the user once this event is counted (see nextWaiting).
 */
export function nextStatus(
  current: FlightStatus,
  event: StatusEvent,
  waiting = 0,
  /** Whether a question (AskUserQuestion) is among the calls still waiting. */
  asking = false,
  /**
   * The status the main agent's turn ended in while a subagent's call still waited on the user
   * (nextResting), or null while the turn runs: once that call is answered the flight goes back to
   * it, not to working (#681).
   */
  resting: FlightStatus | null = null,
): FlightStatus {
  if (current === 'exited' || current === 'error') return current;

  switch (event.type) {
    case 'exit':
      return event.exitCode === 0 || event.stopped ? 'exited' : 'error';
    case 'seen':
      return current === 'done' ? 'idle' : current;
    case 'answered':
      return answered(current, waiting, resting);
    case 'hook':
      return fromHook(current, event.payload, waiting, asking, resting);
    case 'continue':
      // Paused until the continue is typed. Dropped (cancelled, typed, or Claude Code's own
      // auto-resume took over) it is idle, not done: the user has heard of that turn already.
      if (event.scheduled) return current === 'done' || current === 'idle' ? 'paused' : current;
      return current === 'paused' ? 'idle' : current;
    case 'went-on':
      return AT_REST.includes(current) ? 'working' : current;
    case 'slept':
      return 'asleep';
    case 'woke':
      return current === 'asleep' ? 'idle' : current;
    case 'screen':
      if (event.shows === 'prompt') return event.back;
      return event.shows === 'menu' ? 'needs-you' : 'working';
  }
}

/**
 * Notifications that mean Claude is waiting on the user: a permission prompt, or an MCP server's
 * form or URL to open (#547).
 */
export const BLOCKING_NOTIFICATIONS: readonly string[] = [
  'permission_prompt',
  'elicitation_dialog',
  'elicitation_url_dialog',
];

/**
 * Sent when the flight's terminal waits on the user for something of Claude Code's own: a
 * background session in agent view, a teammate's setup question, a notice to accept (#547). It
 * makes a running turn needs-you; a flight between turns has no event that would end it.
 */
export const AGENT_INPUT_NOTIFICATION = 'agent_needs_input';

/**
 * The prompt of a turn Claude Code started by itself, when background work it began finished
 * (#544, #547), not one the user sent.
 */
export function automatedTurn(payload: HookPayload): boolean {
  const prompt: unknown = payload.prompt;
  return typeof prompt === 'string' && prompt.trimStart().startsWith('<task-notification>');
}

/** Sent when Claude's prompt has waited for input for about a minute. */
export const IDLE_NOTIFICATION = 'idle_prompt';

/** Sent when Claude Code resumes a session itself after a usage limit resets (#545). */
export const AUTO_RESUME_NOTIFICATION = 'quota_auto_resume_fired';

/** The tool Claude uses to ask the user a question; it waits for the answer. */
export const ASK_TOOL = 'AskUserQuestion';

/**
 * A needs-you flight goes back to work once none of its calls waits on the user; or, when the
 * main agent's turn ended while a subagent's call waited, to the status that turn ended in (#681).
 */
const answered = (
  current: FlightStatus,
  waiting: number,
  resting: FlightStatus | null = null,
): FlightStatus => (current === 'needs-you' && waiting === 0 ? (resting ?? 'working') : current);

/**
 * The status a turn's end gives a flight, unless a subagent's call still waits on the user: then
 * it stays needs-you (#681). Such a call outlives the turn (nextWaiting), so `waiting` counts only
 * subagents' calls here.
 */
const turnEnded = (ended: FlightStatus, waiting: number): FlightStatus =>
  waiting > 0 ? 'needs-you' : ended;

function fromHook(
  current: FlightStatus,
  payload: HookPayload,
  waiting: number,
  asking: boolean,
  resting: FlightStatus | null,
): FlightStatus {
  switch (payload.hook_event_name) {
    case 'SessionStart':
      // Also fires on /clear, resume, and auto-compaction, which can happen mid-run.
      return current === 'starting' ? 'idle' : current;
    case 'UserPromptSubmit':
      // A background agent's prompt still open needs the user, whatever the main agent does (#681).
      return turnEnded('working', waiting);
    case 'Notification':
      // Claude's prompt has waited about a minute for input. A turn the user interrupted with Esc
      // (or a permission prompt declined with Esc) sends no Stop; Claude Code before 2.1.335
      // sends no Interrupt either, so this is what ends it there.
      if (payload.notification_type === IDLE_NOTIFICATION) {
        // A question still open is still the user's to answer (#573): the flight stays needs-you,
        // so nothing is typed into it, and its answer's PostToolUse takes it back to working.
        if (current === 'needs-you' && asking) return current;
        // Nor is a subagent's call that outlived the main agent's turn (#681).
        if (current === 'needs-you' && resting !== null) return current;
        return current === 'working' || current === 'needs-you' ? 'done' : current;
      }
      if (payload.notification_type === AGENT_INPUT_NOTIFICATION) {
        return current === 'working' ? 'needs-you' : current;
      }
      return BLOCKING_NOTIFICATIONS.includes(payload.notification_type ?? '')
        ? 'needs-you'
        : current;
    case 'PermissionRequest':
      // Claude is about to show a permission prompt for this call.
      return 'needs-you';
    case 'PreToolUse':
      // Asking a question blocks until the user answers it.
      if (payload.tool_name === ASK_TOOL) return 'needs-you';
      return answered(current, waiting);
    case 'PostToolUse':
    case 'PostToolUseFailure':
    case 'PostToolBatch':
    case 'SubagentStop':
      // The call that waited ran, or its batch is over, or its agent stopped. While another call
      // still waits (a parallel call, a subagent's), the flight stays needs-you.
      return answered(current, waiting, resting);
    case 'Interrupt':
      // The turn ended without a Stop (#547): Esc, a permission declined, a rewind. One the user
      // stopped is no news to them, so idle; one stopped some other way is done.
      if (current !== 'working' && current !== 'needs-you') return current;
      return turnEnded(interrupted(payload), waiting);
    case 'Stop':
    case 'StopFailure':
      return turnEnded(stopped(payload), waiting);
    default:
      return current;
  }
}

/** The status an Interrupt ends a turn in. */
const interrupted = (payload: HookPayload): FlightStatus =>
  payload.source === 'user' ? 'idle' : 'done';

/** The status a Stop (or StopFailure) ends a turn in. */
function stopped(payload: HookPayload): FlightStatus {
  // Background work it started still runs, and Claude Code starts a turn by itself when that
  // work finishes (#544); the Stop that ends with none running is done, or scheduled.
  if (payload.background_tasks?.length) return 'background';
  // A schedule it set will start a turn in it later (#546).
  return payload.session_crons ? 'scheduled' : 'done';
}

/**
 * The status the main agent's turn ended in, kept while a subagent's call still waits on the user
 * after it (#681), for nextStatus to go back to once that call is answered. A new turn clears it.
 * Pure; `waiting` counts the calls still waiting once this event is counted (nextWaiting).
 */
export function nextResting(
  resting: FlightStatus | null,
  current: FlightStatus,
  payload: HookPayload,
  waiting: number,
): FlightStatus | null {
  switch (payload.hook_event_name) {
    case 'UserPromptSubmit':
      return null;
    case 'Stop':
    case 'StopFailure':
      return waiting > 0 ? stopped(payload) : null;
    case 'Interrupt':
      if (current !== 'working' && current !== 'needs-you') return resting;
      return waiting > 0 ? interrupted(payload) : null;
    default:
      if (waiting === 0) return null;
      // A background agent asks after the main agent's turn has ended (as Claude Code 2.1.353
      // does, seconds after the Stop): the flight was at rest, and goes back to it once answered.
      return resting ?? (AT_REST.includes(current) ? current : null);
  }
}

/**
 * Whether a hook event says itself what the flight does, so it ends what the screen said (#682).
 * Any other (a background agent's tool call, the idle reminder) leaves an open menu open.
 */
export function endsLocal(payload: HookPayload): boolean {
  switch (payload.hook_event_name) {
    case 'UserPromptSubmit':
    case 'Stop':
    case 'StopFailure':
    case 'Interrupt':
    case 'PermissionRequest':
      return true;
    case 'PreToolUse':
      return payload.tool_name === ASK_TOOL;
    case 'Notification':
      return BLOCKING_NOTIFICATIONS.includes(payload.notification_type ?? '');
    default:
      return false;
  }
}

/** The statuses of a flight whose main agent is not running a turn. */
export const AT_REST: readonly FlightStatus[] = [
  'background',
  'done',
  'idle',
  'scheduled',
  'paused',
];

/** A tool call waiting on the user: a permission prompt, or a question Claude asked. */
export interface WaitingCall {
  tool: string;
  /** A digest of the call's input, which with the tool tells one call from another. */
  input: string;
  /** The subagent that made the call, or '' for the main agent. */
  agent: string;
}

/** The most waiting calls kept for a flight; past it the oldest is forgotten. */
export const MAX_WAITING = 64;

/** The call a tool hook is about. PermissionRequest carries no call id, so the input stands in. */
export function callOf(payload: HookPayload): WaitingCall {
  return {
    tool: payload.tool_name ?? '',
    input: createHash('sha256')
      .update(JSON.stringify(payload.tool_input ?? {}))
      .digest('hex'),
    agent: typeof payload.agent_id === 'string' ? payload.agent_id : '',
  };
}

const sameCall = (a: WaitingCall, b: WaitingCall) => a.tool === b.tool && a.input === b.input;

/** `waiting` without the call this hook is about (it ran, or was answered in the app). */
export function withoutCall(
  waiting: readonly WaitingCall[],
  payload: HookPayload,
): readonly WaitingCall[] {
  const call = callOf(payload);
  // That agent's call only: another subagent may wait on the same tool and input (#489). An
  // event that names no agent, with no such call of the main agent waiting, takes off the same
  // call of any agent, as before, so a call is never left waiting for a hook that has no agent_id.
  const mine = (w: WaitingCall) => sameCall(w, call) && w.agent === call.agent;
  if (call.agent !== '' || waiting.some(mine)) return keep(waiting, (w) => !mine(w));
  return keep(waiting, (w) => !sameCall(w, call));
}

/**
 * The calls still waiting on the user after a hook event (docs/SPEC.md, Status model). A
 * PermissionRequest or a question adds its call. The call's own PostToolUse (or
 * PostToolUseFailure) takes it off. A denied call sends neither, so the end of its agent's batch
 * of calls (PostToolBatch) takes off whatever that agent still had waiting. Returns the same
 * array when nothing changed.
 */
export function nextWaiting(
  waiting: readonly WaitingCall[],
  payload: HookPayload,
): readonly WaitingCall[] {
  switch (payload.hook_event_name) {
    case 'PermissionRequest':
      return add(waiting, callOf(payload));
    case 'PreToolUse':
      return payload.tool_name === ASK_TOOL ? add(waiting, callOf(payload)) : waiting;
    case 'PostToolUse':
    case 'PostToolUseFailure':
      return withoutCall(waiting, payload);
    case 'PostToolBatch': {
      const { agent } = callOf(payload);
      return keep(waiting, (w) => w.agent !== agent);
    }
    // The main agent's turn ended, or a new one began: its own calls no longer wait, but a
    // subagent's can, as a background agent goes on after the turn (#681).
    case 'Stop':
    case 'StopFailure':
    case 'Interrupt':
    case 'UserPromptSubmit':
      return keep(waiting, (w) => w.agent !== '');
    // The agent stopped: none of its calls waits any longer.
    case 'SubagentStop': {
      const { agent } = callOf(payload);
      return agent === '' ? waiting : keep(waiting, (w) => w.agent !== agent);
    }
    case 'SessionEnd':
      return waiting.length ? [] : waiting;
    default:
      return waiting;
  }
}

function add(waiting: readonly WaitingCall[], call: WaitingCall): readonly WaitingCall[] {
  // A question can arrive as both its PreToolUse and a PermissionRequest: one call, counted once.
  if (waiting.some((w) => sameCall(w, call) && w.agent === call.agent)) return waiting;
  return [...waiting, call].slice(-MAX_WAITING);
}

function keep(
  waiting: readonly WaitingCall[],
  wanted: (w: WaitingCall) => boolean,
): readonly WaitingCall[] {
  const kept = waiting.filter(wanted);
  return kept.length === waiting.length ? waiting : kept;
}
