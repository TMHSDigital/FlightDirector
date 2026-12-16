// "Remote" on a flight's row and tab while its session runs with Claude Code's Remote Control
// (#637): Claude Duet, claude.ai, and the Claude app can reach it.
import type { FlightInfo } from '@fd/shared';

/** What the mark says on hover, with the session's name. */
export function remoteTitle(name: string): string {
  return `Started with Remote Control as "${name}": reachable from Claude Duet, claude.ai, and the Claude app. Settings, Assistant turns it on or off.`;
}

export function RemoteMark({ flight }: { flight: Pick<FlightInfo, 'remote' | 'exit'> }) {
  if (!flight.remote || flight.exit) return null;
  return (
    <span className="remote-mark" title={remoteTitle(flight.remote)}>
      Remote
    </span>
  );
}
