import type { FlightInfo } from '@fd/shared';

/** What a flight's new worktree is missing, or still doing (#639), on its row and in the list view. */
export function SetupNotes({ flight }: { flight: FlightInfo }) {
  const left = flight.exit ? [] : (flight.notCopied ?? []);
  return (
    <>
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
