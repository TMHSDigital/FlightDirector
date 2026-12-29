import type { FlightInfo, FlightStatus } from '@fd/shared';

/** What the UI shows a flight as: its status, or that its last turn ended on an error. */
export type ShownStatus = FlightStatus | 'stopped';

/**
 * A flight's status as it is shown (#731). The daemon calls a turn that ended on an API error or
 * the usage limit `done` (and `idle` once looked at), since the flight can take a prompt; shown so,
 * it would read as a finished run. It is stopped until its next prompt.
 */
export function shownStatus(
  flight: Pick<FlightInfo, 'status'> & { turnError?: string | undefined },
): ShownStatus {
  return flight.turnError && (flight.status === 'done' || flight.status === 'idle')
    ? 'stopped'
    : flight.status;
}
