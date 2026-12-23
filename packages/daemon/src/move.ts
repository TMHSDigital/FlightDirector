// Move a flight's work to another computer (docs/SPEC.md, Moving to another computer; #687): what
// the dialog shows, and stopping the flight before its work is packed (move-pack.ts).
import {
  type FlightInfo,
  MOVED_HERE,
  type MoveDraft,
  type MovedMark,
  type MoveRequest,
  type MoveStatus,
} from '@fd/shared';
import { ConflictError } from './errors.js';
import { worktreeGone } from './flight-start.js';
import { FlightError } from './flights.js';
import { handoffPrompt, handoffRefusal, stopped } from './handoff.js';
import { listMove } from './move-pack.js';
import { isInside, samePath } from './path-list.js';
import type { Services } from './routes/types.js';

/** Told to the Assistant when it would resume a flight whose work was moved. */
export const MOVED_AWAY =
  "This flight's work was moved to another computer. Only the user resumes it here, in the app.";

/** Refuse to start a moved flight again unless the request says the user was asked and agreed. */
export function askMoved(
  flight: { moved?: MovedMark | undefined } | undefined,
  params: URLSearchParams,
): void {
  if (!flight?.moved || params.get(MOVED_HERE) === '1') return;
  throw new ConflictError(
    `This flight's work was packed for another computer (${flight.moved.file}). Reload the page, then start it again: it asks you first.`,
  );
}

const refuse = (flight: FlightInfo): void => {
  if (flight.worktreeRemoved) throw new FlightError(worktreeGone(flight));
  // The same flights as Hand off: the user's own ordinary ones.
  if (handoffRefusal(flight)) {
    throw new FlightError(
      "Only one of your own flights can be moved, not the Assistant, a mission's flight, or the sign-in.",
    );
  }
};

const label = (f: FlightInfo) => f.name ?? f.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? f.cwd;

/** What would go into the package, with the handoff text to edit. Nothing is written. */
export async function moveDraft(
  { registry, git }: Pick<Services, 'registry' | 'git'>,
  id: string,
): Promise<MoveDraft> {
  const flight = registry.info(id);
  refuse(flight);
  const [{ draft }, summary] = await Promise.all([
    listMove(flight.cwd),
    git.summary(flight.cwd, flight.worktree?.base),
  ]);
  const from = [
    ...(draft.origin ? [`Origin: ${draft.origin}`] : []),
    `Last commit when it was packed: ${draft.head}`,
  ].join('\n');
  const text = handoffPrompt(flight, summary, registry.lastMessage(id), 'computer');
  const last = text.lastIndexOf('\n\n');
  return {
    ...draft,
    running: registry
      .list()
      .filter(
        (f) =>
          f.id !== id &&
          !f.exit &&
          (isInside(f.cwd, draft.root) ||
            (flight.worktree && f.worktree && samePath(f.worktree.repo, flight.worktree.repo))),
      )
      .map(label),
    handoff: `${text.slice(0, last)}\n\n${from}${text.slice(last)}`.slice(0, 20_000),
  };
}

/** Stop the flight, then pack. It stays in the list, resumable, and its row says it was moved. */
export async function startMove(
  { registry, packs, backs }: Pick<Services, 'registry' | 'packs' | 'backs'>,
  id: string,
  body: MoveRequest,
  waitMs?: number,
): Promise<MoveStatus> {
  const flight = registry.info(id);
  refuse(flight);
  await registry.requireFolder(flight.cwd);
  // Before anything is stopped: a folder mistyped must not end a flight in the middle of its turn.
  if (!flight.exit) await packs.check(flight.cwd, body);
  await stopped(registry, id, 'nothing was packed', waitMs);
  return packs.start(flight.cwd, label(flight), body, async (file, packed) => {
    registry.markMoved(id, file);
    // Without it the work can still come back, as branches.
    if (packed) {
      await backs
        .packed(packed)
        .catch((e: unknown) => console.error('daemon: could not save packed.json:', e));
    }
  });
}
