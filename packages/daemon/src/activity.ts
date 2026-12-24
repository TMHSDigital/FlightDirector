import type { FlightInfo, FlightStatus, HookPayload } from '@fd/shared';

/**
 * What a flight is doing, for the list view: its running turn, the tool in it, its turns, and the
 * time its finished turns took (#507).
 */
export type Activity = Pick<FlightInfo, 'turnSince' | 'tool' | 'turns' | 'workedMs' | 'lastTurnMs'>;

/** A turn runs while Claude works on a prompt, a wait for the user included. */
export const turnRuns = (status: FlightStatus): boolean =>
  status === 'working' || status === 'needs-you';

/** What stays of an activity between turns: the count of turns and the time they took. */
function kept(activity: Activity): Activity {
  return {
    ...(activity.turns !== undefined ? { turns: activity.turns } : {}),
    ...(activity.workedMs !== undefined ? { workedMs: activity.workedMs } : {}),
    ...(activity.lastTurnMs !== undefined ? { lastTurnMs: activity.lastTurnMs } : {}),
  };
}

/**
 * An activity with no running turn: the turn that was running, if one was, is added to the time
 * its turns took, as of `now`.
 */
export function turnEnded(activity: Activity, now: number): Activity {
  if (activity.turnSince === undefined) return kept(activity);
  const took = Math.max(0, Math.round(now - activity.turnSince));
  return { ...kept(activity), workedMs: (activity.workedMs ?? 0) + took, lastTurnMs: took };
}

/**
 * A flight's activity after a hook event (docs/SPEC.md, Status model). Pure. `status` is the
 * flight's status once the reducer has counted this event: a prompt Claude took starts a turn
 * (ending one still running), a tool call in it names the tool, and whatever ends the turn (Stop,
 * an idle prompt) clears both and counts the time the turn took. It only reads status, and never
 * sets it.
 */
export function nextActivity(
  prev: Activity,
  payload: HookPayload,
  status: FlightStatus,
  now: number,
): Activity {
  if (payload.hook_event_name === 'UserPromptSubmit') {
    return { ...turnEnded(prev, now), turnSince: now, turns: (prev.turns ?? 0) + 1 };
  }
  if (!turnRuns(status)) return turnEnded(prev, now);
  if (payload.hook_event_name === 'PreToolUse' && payload.tool_name) {
    return { ...prev, tool: payload.tool_name };
  }
  return prev;
}
