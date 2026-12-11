// Flights: start, stop, resume, start again, close, and the offers to resume.
import type http from 'node:http';
import {
  CONTINUE_WITHIN_MS,
  ContinueRequest,
  CreateFlightRequest,
  type FlightInfo,
  type FlightRecord,
  PromptFlightsRequest,
  type PromptFlightsResponse,
  SEARCH_QUERY,
  type SearchHits,
  SessionId,
} from '@fd/shared';
import { RequestError } from '../errors.js';
import {
  type CreateOptions,
  FlightError,
  type FlightRegistry,
  UnknownFlightError,
} from '../flights.js';
import { readJson, sendJson } from '../http-body.js';
import { missionEnded } from '../missions.js';
import { longPath } from '../path-list.js';
import { recentFolder } from '../recent.js';
import { restartOptions, resumeOptions } from '../resume.js';
import { insidePath, startInWorktree } from '../worktrees.js';
import { cleanupEnded } from './missions.js';
import type { Call, FixedRoute, Route, Services } from './types.js';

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

/**
 * Start an exited flight again as its row does, for the Assistant's resume_flight: with its
 * conversation when it has one (Resume), else a new one with the same settings (Start again).
 * The old row is replaced. Throws a FlightError when it cannot.
 */
export async function startExitedAgain(
  services: Pick<Services, 'registry' | 'recent'>,
  id: string,
): Promise<FlightInfo> {
  const { registry } = services;
  const old = registry.info(id);
  if (!old.exit) throw new FlightError('only an exited flight can start again');
  if (old.worktreeRemoved) throw new FlightError(worktreeGone(old));
  const session = SessionId.safeParse(old.sessionId);
  const options =
    old.hasConversation && session.success ? resumeOptions(old, session.data) : restartOptions(old);
  return startFlight(services, old.cwd, options, {
    still: () => stillStartable(registry, id),
    take: () => registry.remove(id),
  });
}

/**
 * Why a resume offer cannot start, or null when it can: its folder is gone, its mission is over, or
 * a running flight is in its folder. A member's worktree folder comes from the mission and member
 * names, so a new mission of the same name puts its own member in the old one's folder (#371).
 */
export async function resumeRefusal(
  services: Pick<Services, 'registry' | 'missions'>,
  record: FlightRecord,
): Promise<string | null> {
  const { registry, missions } = services;
  if (!(await registry.isDirectory(record.cwd)))
    return `this flight's folder is gone: ${record.cwd}`;
  const mission = record.constellation && missions?.get(record.constellation.id);
  if (mission && missionEnded(mission)) {
    return `its mission ${mission.name} is over, so this flight cannot resume`;
  }
  // Plain flights may share a folder; a worktree is one flight's own.
  const running =
    record.worktree &&
    registry.list().find((f) => f.exit === null && insidePath(f.cwd, record.cwd));
  if (running)
    return `${running.name ?? 'another flight'} is running in this flight's worktree now`;
  return null;
}

/**
 * Resume one of the previous run's flights (an offer of the resume banner), for the Assistant's
 * resume_previous. Throws a FlightError when the offer is gone or its folder is.
 */
export async function resumeOffer(
  services: Pick<Services, 'registry' | 'recent' | 'resume' | 'missions'>,
  id: string,
): Promise<FlightInfo> {
  const { resume } = services;
  const record = resume.pending().find((r) => r.id === id);
  if (!record) throw new UnknownFlightError(`nothing to resume with id ${id}`);
  const refusal = await resumeRefusal(services, record);
  if (refusal) throw new FlightError(refusal);
  return startFlight(services, record.cwd, resumeOptions(record, record.sessionId), {
    still: () => {
      if (!resume.pending().some((r) => r.id === id)) {
        throw new UnknownFlightError(`nothing to resume with id ${id}`);
      }
    },
    take: () => resume.take(id),
  });
}

/** Start again on an exited sign-in while another sign-in runs. */
const SIGN_IN_RUNNING = "Claude Code's sign-in is already running: finish it in its tile.";

/** Why a flight whose worktree was removed cannot resume or start again. */
export function worktreeGone(flight: FlightInfo): string {
  return `this flight's worktree was removed: ${flight.cwd}`;
}

/** The flight with this id, or null after answering 404. */
export function flightOr404(
  res: http.ServerResponse,
  registry: FlightRegistry,
  id: string,
): ReturnType<FlightRegistry['info']> | null {
  try {
    return registry.info(id);
  } catch (err) {
    if (!(err instanceof UnknownFlightError)) throw err;
    sendJson(res, 404, { error: err.message });
    return null;
  }
}

/** The resume offers as the banner gets them: one whose folder no longer exists says so. */
export function resumeOffers({ resume, registry }: Services): Promise<FlightRecord[]> {
  return Promise.all(
    resume
      .pending()
      .map(async (r) => ((await registry.isDirectory(r.cwd)) ? r : { ...r, folderGone: true })),
  );
}

/** Resume: previous flights waiting to be resumed or dismissed (docs/SPEC.md, Lifecycle). */
export async function handleResumable(
  { req, res, services }: Call,
  match: RegExpExecArray,
): Promise<void> {
  const { resume } = services;
  const id = decodeURIComponent(match[1] as string);
  if (match[2] && req.method === 'POST') {
    const record = resume.pending().find((r) => r.id === id);
    if (!record) {
      sendJson(res, 404, { error: `nothing to resume with id ${id}` });
      return;
    }
    const refusal = await resumeRefusal(services, record);
    if (refusal) {
      sendJson(res, 409, { error: refusal });
      return;
    }
    // Take the record only once the flight has started, so a failed start can be retried. A
    // FlightError goes on to the server, which answers it with its own status (#399).
    const flight = await startFlight(
      services,
      record.cwd,
      resumeOptions(record, record.sessionId),
      {
        // Resumed or dismissed by another request while the folder was being checked.
        still: () => {
          if (!resume.pending().some((r) => r.id === id)) {
            throw new UnknownFlightError(`nothing to resume with id ${id}`);
          }
        },
        take: () => resume.take(id),
      },
    );
    sendJson(res, 201, flight);
    return;
  }
  if (!match[2] && req.method === 'DELETE') {
    await resume.dismiss(id);
    cleanupEnded(services);
    sendJson(res, 200, await resumeOffers(services));
    return;
  }
  sendJson(res, 405, { error: 'method not allowed' });
}

/** One flight: stop it, resume or restart it in place once it has exited, or close (forget) it. */
export async function handleFlightAction(
  { req, res, services }: Call,
  match: RegExpExecArray,
): Promise<void> {
  const { registry } = services;
  const id = decodeURIComponent(match[1] as string);
  if (req.method === 'DELETE') {
    registry.remove(id);
    sendJson(res, 200, {});
  } else if (match[2] === 'stop') {
    registry.stop(id);
    sendJson(res, 200, registry.info(id));
  } else if (registry.info(id).role === 'assistant') {
    // Its own service starts it (assistant.ts): it knows the switch and its saved session.
    sendJson(res, 409, { error: 'the Assistant starts with Start Assistant, on its row' });
  } else if (match[2] === 'restart') {
    // A new conversation with the same settings, for a flight that has none to resume.
    const old = registry.info(id);
    if (!old.exit) {
      sendJson(res, 409, { error: 'only an exited flight can start again' });
      return;
    }
    if (old.worktreeRemoved) {
      sendJson(res, 409, { error: worktreeGone(old) });
      return;
    }
    // One sign-in at a time, as POST /sign-in keeps it (#384): checked again after the folder.
    const signingIn = () => old.signIn === true && registry.list().some((f) => f.signIn && !f.exit);
    if (signingIn()) {
      sendJson(res, 409, { error: SIGN_IN_RUNNING });
      return;
    }
    const next = await startFlight(services, old.cwd, restartOptions(old), {
      // Throws (a 404) when another request has already started it again, and (a 409) when
      // its worktree was removed while its folder was checked.
      still: () => {
        stillStartable(registry, id);
        if (signingIn()) throw new FlightError(SIGN_IN_RUNNING);
      },
      take: () => registry.remove(id),
    });
    sendJson(res, 201, next);
  } else {
    const old = registry.info(id);
    const session = SessionId.safeParse(old.sessionId);
    if (!old.exit || !old.hasConversation || !session.success) {
      sendJson(res, 409, { error: 'only an exited flight with a conversation can resume' });
      return;
    }
    if (old.worktreeRemoved) {
      sendJson(res, 409, { error: worktreeGone(old) });
      return;
    }
    const next = await startFlight(services, old.cwd, resumeOptions(old, session.data), {
      still: () => stillStartable(registry, id),
      take: () => registry.remove(id),
    });
    sendJson(res, 201, next);
  }
}

/**
 * Start a flight as the app does, in a launch worktree made for it when the request asks for one.
 * The API's own route and the Assistant's start_launch both start flights here. Throws a
 * FlightError (or a RequestError) when it cannot.
 */
export async function createFlight(
  services: Pick<Services, 'registry' | 'recent' | 'settings' | 'worktrees' | 'worktreeRepos'>,
  body: CreateFlightRequest,
  /** What a request cannot say of itself: that the Assistant started it. */
  more: Pick<CreateOptions, 'startedBy'> = {},
): Promise<FlightInfo> {
  const { cwd, worktree: spec, ...asked } = body;
  const options = { ...asked, ...more };
  if (!spec) return startFlight(services, cwd, options);
  const { worktreeRoot } = await services.settings.get();
  // A worktree made for a flight that did not start is taken back out; the branch stays.
  return startInWorktree(
    services.worktrees,
    { repo: cwd, flight: options.name ?? spec.branch, spec, root: worktreeRoot },
    async (made) => {
      // A worktree that was already there is reused only for a flight starting again in it, never
      // beside one still running there: two rows whose names make the same folder (api and api.)
      // would edit each other's files (#379).
      const there = (p: string | undefined) => p !== undefined && insidePath(p, made.cwd);
      const running = services.registry
        .list()
        .find((f) => f.exit === null && (there(f.cwd) || there(f.worktree?.path)));
      if (!made.created && running) {
        throw new FlightError(
          `${running.name ?? 'another flight'} is already running in the worktree ${made.cwd}. Give this flight another name or branch.`,
        );
      }
      // So Settings still lists it once nothing else points at the repo.
      await services.worktreeRepos
        .add(made.worktree.repo)
        .catch((e: unknown) => console.error('daemon: could not save worktree repos:', e));
      return startFlight(services, made.cwd, { ...options, worktree: made.worktree });
    },
  );
}

/** Start a flight, in a launch worktree made for it when the request asks for one. */
export async function handleCreateFlight(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  services: Services,
): Promise<void> {
  const body = await readJson(req, res, CreateFlightRequest);
  if (!body) return;
  // A FlightError or a RequestError goes on to the server, which answers it (#327, #399).
  sendJson(res, 201, await createFlight(services, body));
}

/** Routes with a flight or offer id in their path. */
export const FLIGHT_ROUTES: Route[] = [
  {
    // Type "continue" into a flight at a time, or cancel that (#363).
    pattern: /^\/flights\/([^/]+)\/continue$/,
    takes: (method) => method === 'POST' || method === 'DELETE',
    handle: async ({ req, res, services }, match) => {
      const id = decodeURIComponent(match[1] as string);
      if (req.method === 'DELETE') {
        services.registry.cancelContinue(id);
        sendJson(res, 200, services.registry.info(id));
        return;
      }
      const body = await readJson(req, res, ContinueRequest);
      if (!body) return;
      const now = Date.now();
      if (body.at < now - 60_000 || body.at > now + CONTINUE_WITHIN_MS) {
        throw new RequestError('pick a time within the next two days');
      }
      services.registry.continueAt(id, body.at);
      sendJson(res, 200, services.registry.info(id));
    },
  },
  {
    // Cancel the prompt queued for the end of a flight's turn (#344).
    pattern: /^\/flights\/([^/]+)\/queued$/,
    takes: (method) => method === 'DELETE',
    handle: async ({ res, services }, match) => {
      const id = decodeURIComponent(match[1] as string);
      services.registry.cancelQueued(id);
      sendJson(res, 200, services.registry.info(id));
    },
  },
  { pattern: /^\/resumable\/([^/]+)(\/resume)?$/, takes: () => true, handle: handleResumable },
  {
    pattern: /^\/flights\/([^/]+)(?:\/(stop|resume|restart))?$/,
    takes: (method, match) => (method === 'POST' ? !!match[2] : method === 'DELETE' && !match[2]),
    handle: handleFlightAction,
  },
];

/** Fixed paths for flights. */
export const FLIGHT_PATHS: Record<string, FixedRoute> = {
  '/flights': {
    GET: ({ res, services }) => sendJson(res, 200, services.registry.list()),
    POST: ({ req, res, services }) => handleCreateFlight(req, res, services),
  },
  '/prompt': {
    // One follow-up prompt for several flights; only idle and done ones get it.
    POST: async ({ req, res, services }) => {
      const body = await readJson(req, res, PromptFlightsRequest);
      if (!body) return;
      sendJson(
        res,
        200,
        services.registry.promptFlights(
          body.flightIds,
          body.prompt,
          body.hold === true,
        ) satisfies PromptFlightsResponse,
      );
    },
  },
  '/resumable': {
    GET: async ({ res, services }) => sendJson(res, 200, await resumeOffers(services)),
    DELETE: async ({ res, services }) => {
      await services.resume.dismiss();
      cleanupEnded(services);
      sendJson(res, 200, []);
    },
  },
  '/search': {
    // Which flight printed that (#331): read-only, over the daemon's own copy of every terminal.
    GET: async ({ res, services, searchParams }) => {
      const q = searchParams.get('q') ?? '';
      if (q.length < SEARCH_QUERY.min || q.length > SEARCH_QUERY.max) {
        sendJson(res, 400, {
          error: `search for ${SEARCH_QUERY.min} to ${SEARCH_QUERY.max} characters`,
        });
        return;
      }
      sendJson(res, 200, (await services.registry.search(q)) satisfies SearchHits);
    },
  },
  '/recent': {
    GET: async ({ res, services }) => sendJson(res, 200, await services.recent.list()),
    // Only one folder at a time; the list is otherwise built from flights started.
    DELETE: async ({ res, services, searchParams }) => {
      const folder = searchParams.get('path');
      if (!folder) {
        sendJson(res, 400, { error: 'path is required' });
        return;
      }
      await services.recent.remove(folder);
      sendJson(res, 200, await services.recent.list());
    },
  },
};
