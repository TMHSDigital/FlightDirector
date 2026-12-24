// The Assistant in the UI (docs/SPEC.md, Assistant): the one flight with the role `assistant` is
// not one of the user's flights. It has a pinned row of its own and is left out of the flight
// list and everything that acts on several flights at once. Kept pure so it can be tested.
import type { FlightInfo, PromptFlightsResponse } from '@fd/shared';

export const isAssistant = (flight: Pick<FlightInfo, 'role'>): boolean =>
  flight.role === 'assistant';

/** The Assistant's flight, running or exited, if there is one. */
export function assistantOf(flights: readonly FlightInfo[]): FlightInfo | null {
  return flights.find(isAssistant) ?? null;
}

/** The user's own flights: the same array when the Assistant is not among them. */
export function withoutAssistant<T extends Pick<FlightInfo, 'role'>>(flights: T[]): T[] {
  return flights.some(isAssistant) ? flights.filter((f) => !isAssistant(f)) : flights;
}

/**
 * What the Assistant's pinned row shows: nothing while it is off; its flight while it runs; Start
 * Assistant once it has exited or has not started; and the sign-in when it has not started
 * because Claude Code is signed out.
 */
export type AssistantRowState = 'off' | 'running' | 'stopped' | 'signedOut' | 'notStarted';

export function assistantRowState(at: {
  enabled: boolean;
  flight: Pick<FlightInfo, 'exit'> | null;
  /** Claude Code is known to be signed out. */
  signedOut: boolean;
}): AssistantRowState {
  if (!at.enabled) return 'off';
  if (at.flight) return at.flight.exit ? 'stopped' : 'running';
  return at.signedOut ? 'signedOut' : 'notStarted';
}

/** Whether the Assistant has work to stop: a turn that runs, a wait for the user included (#694). */
export function inTurn(flight: Pick<FlightInfo, 'status' | 'exit'>): boolean {
  return !flight.exit && (flight.status === 'working' || flight.status === 'needs-you');
}

export const STOP_TITLE =
  'Stop what the Assistant is doing now. It keeps its conversation and is ready for your next message.';

/** The banner while it uses the app's windows, with the step it is on (#693). */
export function drivingText(flights: readonly FlightInfo[]): string {
  const doing = assistantOf(flights)?.work?.doing;
  if (!doing) return 'The Assistant is using the app.';
  return `The Assistant is using the app: ${doing[0]?.toLowerCase()}${doing.slice(1)}.`;
}

/** Why a message to the Assistant was not taken, or null when it was. */
export function assistantBusy({ sent, skipped }: PromptFlightsResponse): string | null {
  if (sent.length > 0) return null;
  const { status, why } = skipped[0] ?? {};
  if (status === 'needs-you') {
    return 'The Assistant waits on your answer. Answer it first, or press Stop.';
  }
  if (status === 'starting') return 'The Assistant is still starting. Try again in a moment.';
  if (why) return `The Assistant did not take it: ${why}.`;
  return 'The Assistant is busy. Try again in a moment.';
}
