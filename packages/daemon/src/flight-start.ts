// Starting flights: a new one (in a launch worktree when asked), one exited started again, and a
// previous run's offer resumed. No HTTP here: the routes, the Assistant's tools, and missions all
// start flights through these (#359).
import {
  type CreateFlightRequest,
  type FlightInfo,
  type FlightRecord,
  SessionId,
  setupFirst,
} from '@fd/shared';
import {
  type CreateOptions,
  FlightError,
  type FlightRegistry,
  UnknownFlightError,
} from './flights.js';
import { missionEnded } from './missions.js';
import { isInside, longPath } from './path-list.js';
import { recentFolder } from './recent.js';
import {
  copyFilesFor,
  defaultsFor,
  newFlightArgs,
  type RepoDefaultsSource,
  worktreeRootFor,
} from './repo-defaults.js';
import { restartOptions, resumeOptions } from './resume.js';
import type { Services } from './routes/types.js';
import { startInWorktree } from './worktrees.js';

/**
 * Start a flight and put its folder at the top of Recent. The folder check is awaited, so two
 * requests for the same resume or restart can both be waiting on it: `claim.still` runs after
 * it and throws if the old flight or offer has gone meanwhile. `claim.take` runs as soon as the
 * flight has started, with nothing awaited between the two, so the second request finds it gone
 * instead of starting a second claude.
 */
export async function startFlight(
  { registry, recent }: Pick<Services, 'registry' | 'recent'>,
  given: string,
  options: Parameters<FlightRegistry['create']>[1],
  claim?: { still: () => void; take: () => void },
): Promise<FlightInfo> {
  // Written long, as git reports folders, so its worktree and repo checks match (#337).
  const cwd = await longPath(given);
  await registry.requireFolder(cwd);
  claim?.still();
  const flight = registry.create(cwd, options);
  claim?.take();
  // The sign-in flight's folder is the app's own, not one of the user's.
  if (flight.signIn) return flight;
  await recent
    .add(recentFolder(flight))
    .catch((e: unknown) => console.error('daemon: could not save recent folders:', e));
  return flight;
}

/**
 * Throws unless the exited flight `id` can still be started again after the folder check's wait:
 * not taken by another request (UnknownFlightError) and its worktree not removed meanwhile.
 */
export function stillStartable(registry: FlightRegistry, id: string): void {
  const info = registry.info(id);
  if (info.worktreeRemoved) throw new FlightError(worktreeGone(info));
}

/** Start again on an exited sign-in while another sign-in runs. */
export const SIGN_IN_RUNNING = "Claude Code's sign-in is already running: finish it in its tile.";

/**
 * Start an exited flight again, for its row (Resume, Start again) and the Assistant's
 * resume_flight, one function for both (#435): 'resume' with its conversation, 'restart' as a new
 * one with the same settings, 'either' the first when it has a conversation. The old row is
 * replaced. Never the Assistant (its own service starts it), and one sign-in at a time (#384).
 * Throws a FlightError when it cannot.
 */
export async function startExitedAgain(
  services: Pick<Services, 'registry' | 'recent'>,
  id: string,
  how: 'resume' | 'restart' | 'either' = 'either',
): Promise<FlightInfo> {
  const { registry } = services;
  const old = registry.info(id);
  if (old.role === 'assistant') {
    throw new FlightError('The Assistant starts with Start Assistant, on its row.');
  }
  const session = SessionId.safeParse(old.sessionId);
  const resumes = old.hasConversation && session.success;
  if (old.status === 'asleep') {
    // Resumed is what waking does, in its own row (#641).
    if (how !== 'restart') {
      registry.wake(id);
      return registry.info(id);
    }
    if (!old.wakeFailed) throw new FlightError('Wake the flight, or stop it to start again.');
  }
  /** Asleep with no way back: a new session takes its place, and the prompt that was kept. */
  const lost = old.status === 'asleep';
  if (how === 'resume' && (!old.exit || !resumes)) {
    throw new FlightError(
      'Only a flight that has exited, with a conversation to go back to, can resume.',
    );
  }
  if (!old.exit && !lost) throw new FlightError('Only a flight that has exited can start again.');
  if (old.worktreeRemoved) throw new FlightError(worktreeGone(old));
  // A flight it was handed off to may be running in its worktree (#508): a worktree is one's own.
  const refuseShared = () => {
    const running = runningInWorktree(registry, old, id);
    if (running) {
      throw new FlightError(
        `${running.name ?? 'another flight'} is running in this flight's worktree now`,
      );
    }
  };
  refuseShared();
  // Checked again after the folder.
  const signingIn = () => old.signIn === true && registry.list().some((f) => f.signIn && !f.exit);
  if (signingIn()) throw new FlightError(SIGN_IN_RUNNING);
  const options =
    how !== 'restart' && resumes && session.success
      ? resumeOptions(old, session.data)
      : restartOptions(old);
  const held = lost ? registry.heldAsleep(id) : undefined;
  if (held) options.prompt = held;
  return startFlight(services, old.cwd, options, {
    // Throws (a 404) when another request has already started it again, and (a 409) when its
    // worktree was removed while its folder was checked.
    still: () => {
      stillStartable(registry, id);
      refuseShared();
      if (signingIn()) throw new FlightError(SIGN_IN_RUNNING);
    },
    take: () => {
      if (lost) registry.stop(id);
      // Its last program can still be ending, for a moment: the row then stays, as a stopped one.
      if (!lost || registry.info(id).exit) registry.remove(id);
    },
  });
}

/**
 * The running flight in a resume offer's worktree, if any (#485): one whose folder is in it, or
 * whose own worktree is it or holds it. A plain flight in a folder above it is not counted.
 */
export function runningInWorktree(
  registry: Pick<Services['registry'], 'list'>,
  record: { worktree?: FlightInfo['worktree'] | undefined },
  except?: string,
): FlightInfo | undefined {
  const wt = record.worktree?.path;
  if (!wt) return undefined;
  return registry
    .list()
    .find(
      (f) =>
        f.exit === null &&
        (except === undefined || f.id !== except) &&
        (isInside(f.cwd, wt) ||
          (f.worktree != null && (isInside(f.worktree.path, wt) || isInside(wt, f.worktree.path)))),
    );
}

/**
 * Why a resume offer cannot start, or null when it can: its folder is gone, its mission is over
 * (except a landed mission's Director, kept to talk to, #485), or a running flight is in its
 * worktree. A member's worktree folder comes from the mission and member names, so a new mission
 * of the same name puts its own member in the old one's folder (#371).
 */
export async function resumeRefusal(
  services: Pick<Services, 'registry' | 'missions'>,
  record: FlightRecord,
): Promise<string | null> {
  const { registry, missions } = services;
  if (!(await registry.isDirectory(record.cwd)))
    return `this flight's folder is gone: ${record.cwd}`;
  const mission = record.constellation && missions?.get(record.constellation.id);
  // A mission removed from history has no record to resume into: its Director's tools and its
  // members' board would answer "no mission" (#561).
  if (record.constellation && missions && !mission) {
    return 'its mission is no longer kept, so this flight cannot resume';
  }
  // A landed mission keeps its Director's worktree and branch while it waits here
  // (mission-cleanup.ts), so the user can resume it and keep talking to it (#485).
  const keptDirector = record.role === 'director' && mission && mission.landedAt !== null;
  if (mission && missionEnded(mission) && !keptDirector) {
    return `its mission ${mission.name} is over, so this flight cannot resume`;
  }
  // Plain flights may share a folder; a worktree is one flight's own.
  const running = runningInWorktree(registry, record);
  if (running)
    return `${running.name ?? 'another flight'} is running in this flight's worktree now`;
  return null;
}

/**
 * Resume one of the previous run's flights (an offer of the resume banner), for the Assistant's
 * resume_previous. Throws a FlightError when the offer is gone or its folder is.
 */
export async function resumeOffer(
  services: Pick<Services, 'registry' | 'recent' | 'resume' | 'missions'> &
    Partial<Pick<Services, 'flightRecords'>>,
  id: string,
): Promise<FlightInfo> {
  const { resume } = services;
  const record = resume.pending().find((r) => r.id === id);
  if (!record)
    throw new UnknownFlightError('That flight is no longer among those that can be resumed.');
  const refusal = await resumeRefusal(services, record);
  if (refusal) throw new FlightError(refusal);
  const flight = await startFlight(services, record.cwd, resumeOptions(record, record.sessionId), {
    still: () => {
      if (!resume.pending().some((r) => r.id === id)) {
        throw new UnknownFlightError('That flight is no longer among those that can be resumed.');
      }
      // Another flight may have started in its worktree while its folder was checked (#485).
      const running = runningInWorktree(services.registry, record);
      if (running) {
        throw new FlightError(
          `${running.name ?? 'another flight'} is running in this flight's worktree now`,
        );
      }
    },
    take: () => resume.take(id),
  });
  // Its activity record goes on in one file, under the new id (#663).
  void services.flightRecords?.carry(record.id, flight.id);
  return flight;
}

/** Why a flight whose worktree was removed cannot resume or start again. */
export function worktreeGone(flight: FlightInfo): string {
  return `this flight's worktree was removed: ${flight.cwd}`;
}

/**
 * Start a flight as the app does, in a launch worktree made for it when the request asks for one.
 * The API's own route and the Assistant's start_launch both start flights here. Throws a
 * FlightError (or a RequestError) when it cannot.
 */
export async function createFlight(
  services: Pick<
    Services,
    'registry' | 'recent' | 'settings' | 'worktrees' | 'worktreeRepos' | 'git'
  > &
    RepoDefaultsSource,
  body: CreateFlightRequest,
  /** What a request cannot say of itself: that the Assistant started it. */
  more: Pick<CreateOptions, 'startedBy'> = {},
): Promise<FlightInfo> {
  const { cwd, worktree: spec, ...asked } = body;
  const args = await newFlightArgs(services, cwd, asked.args);
  const options = { ...asked, ...more, ...(args.length ? { args } : {}) };
  if (!spec) return startFlight(services, cwd, options);
  // A worktree made for a flight that did not start is taken back out; the branch stays.
  return startInWorktree(
    services.worktrees,
    {
      repo: cwd,
      flight: options.name ?? spec.branch,
      spec,
      // The repo's own worktree folder (Settings, Repos, #511), else Settings, Worktrees'.
      root: (repo) => worktreeRootFor(services, repo),
      copyFiles: (repo) => copyFilesFor(services, repo),
    },
    async (made) => {
      // A worktree that was already there is reused only for a flight starting again in it, never
      // beside one still running there: two rows whose names make the same folder (api and api.)
      // would edit each other's files (#379).
      const there = (p: string | undefined) => p !== undefined && isInside(p, made.cwd);
      const refuseRunning = () => {
        const running = services.registry
          .list()
          .find((f) => f.exit === null && (there(f.cwd) || there(f.worktree?.path)));
        if (running) {
          throw new FlightError(
            `${running.name ?? 'another flight'} is already running in the worktree ${made.cwd}. Give this flight another name or branch.`,
          );
        }
      };
      if (!made.created) refuseRunning();
      // So Settings still lists it once nothing else points at the repo.
      await services.worktreeRepos
        .add(made.worktree.repo)
        .catch((e: unknown) => console.error('daemon: could not save worktree repos:', e));
      const setup = made.created
        ? (await defaultsFor(services, made.worktree.repo)).setup
        : undefined;
      // Checked again after the waits above, just before it starts (#502): another start may
      // have reused the same worktree meanwhile.
      return startFlight(
        services,
        made.cwd,
        {
          ...options,
          worktree: made.worktree,
          notCopied: made.notCopied,
          // Claude runs the repo's setup step, first thing in a worktree made for it (#639).
          ...(setup ? { prompt: setupFirst(setup, options.prompt), settingUp: true } : {}),
        },
        { still: refuseRunning, take: () => {} },
      );
    },
  );
}
