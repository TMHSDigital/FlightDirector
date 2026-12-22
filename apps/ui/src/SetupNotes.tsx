import type { FlightInfo } from '@fd/shared';

/**
 * What a flight waits on before it starts: a past conversation to choose (#645); and what its new
 * worktree is missing, or still doing (#639). On its row and in the list view.
 */
export function SetupNotes({ flight }: { flight: FlightInfo }) {
  const left = flight.exit ? [] : (flight.notCopied ?? []);
  return (
    <>
      {flight.choosing && !flight.exit && (
        <span
          className="merged"
          title="Claude Code lists this folder's past conversations in the flight's tile: choose one there. Esc there ends the flight."
        >
          choose a conversation in its tile
        </span>
      )}
      {flight.settingUp && !flight.exit && (
        <span
          className="merged"
          title="Claude runs this repo's setup step (Settings, Repos) before the rest of its first prompt"
        >
          setting up
        </span>
      )}
      {left.length > 0 && (
        <span
          className="overlap"
          title={`Listed in Settings, Repos, but not copied into this worktree:\n${left
            .map((n) => `${n.path}: ${n.why}`)
            .join('\n')}`}
        >
          {left[0]?.path}
          {left.length > 1 ? ` and ${left.length - 1} more` : ''} not copied
        </span>
      )}
    </>
  );
}
