// Flights: start, stop, resume, start again, close, and the offers to resume.
import type http from 'node:http';
import {
  CONTINUE_WITHIN_MS,
  ContinueRequest,
  CreateFlightRequest,
  type FlightRecord,
  PromptFlightsRequest,
  type PromptFlightsResponse,
  SEARCH_QUERY,
  type SearchHits,
  SessionId,
} from '@fd/shared';
import { RequestError } from '../errors.js';
import {
  createFlight,
  resumeRefusal,
  startFlight,
  stillStartable,
  worktreeGone,
} from '../flight-start.js';
import { FlightError, type FlightRegistry, UnknownFlightError } from '../flights.js';
import { readJson, sendJson } from '../http-body.js';
import { restartOptions, resumeOptions } from '../resume.js';
import type { Call, FixedRoute, Route, Services } from './types.js';

/** Start again on an exited sign-in while another sign-in runs. */
const SIGN_IN_RUNNING = "Claude Code's sign-in is already running: finish it in its tile.";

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
    services.cleanupEnded();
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
      for (const id of body.flightIds) services.repeat.userActed(id);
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
      services.cleanupEnded();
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
