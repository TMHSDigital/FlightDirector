// Flights: start, stop, resume, start again, close, and the offers to resume.
import type http from 'node:http';
import {
  CONTINUE_WITHIN_MS,
  ContinueRequest,
  CreateFlightRequest,
  type FlightRecord,
  HandoffRequest,
  MoveRequest,
  type MoveStatus,
  PromptFlightsRequest,
  type PromptFlightsResponse,
  SEARCH_QUERY,
  type SearchHits,
} from '@fd/shared';
import { RequestError } from '../errors.js';
import { createFlight, resumeOffer, startExitedAgain } from '../flight-start.js';
import { FlightError, type FlightRegistry, UnknownFlightError } from '../flights.js';
import { handOff, handoffDraft } from '../handoff.js';
import { MAX_SAVE_BODY, readJson, sendJson } from '../http-body.js';
import { askMoved, moveDraft, startMove } from '../move.js';
import { awakeReason } from '../sleep.js';
import type { Call, FixedRoute, Route, Services } from './types.js';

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
  { req, res, searchParams, services }: Call,
  match: RegExpExecArray,
): Promise<void> {
  const { resume } = services;
  const id = decodeURIComponent(match[1] as string);
  if (match[2] && req.method === 'POST') {
    askMoved(
      resume.pending().find((r) => r.id === id),
      searchParams,
    );
    // The same function as the Assistant's resume_previous (#435): a missing offer is a 404, a
    // refused one a 409, and the record is taken only once the flight has started.
    sendJson(res, 201, await resumeOffer(services, id));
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
  { req, res, searchParams, services }: Call,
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
  } else if (match[2] === 'sleep') {
    // The user's own Sleep (#641): at once, also one that is on screen, but never one at work.
    const facts = registry.sleepFactsOf(id);
    const around = services.sleepAround?.(facts.info) ?? { mission: undefined, running: null };
    const no = awakeReason(facts, around);
    if (no) throw new FlightError(`The flight cannot sleep now: ${no}.`);
    registry.sleep(id);
    sendJson(res, 200, registry.info(id));
  } else {
    askMoved(registry.info(id), searchParams);

    // Resume or Start again: the same function as the Assistant's resume_flight (#435).
    const how = match[2] === 'restart' ? 'restart' : 'resume';
    sendJson(res, 201, await startExitedAgain(services, id, how));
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
        throw new RequestError('Pick a time within the next two days.');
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
  {
    // Its last commands and edits, beside a card of its that waits (#770). At the PC only
    // (PHONE_ALLOWED).
    pattern: /^\/flights\/([^/]+)\/did$/,
    takes: (method) => method === 'GET',
    handle: async ({ res, services }, match) => {
      const flight = flightOr404(res, services.registry, decodeURIComponent(match[1] as string));
      if (flight) sendJson(res, 200, await services.flightRecords.last(flight.id));
    },
  },
  {
    // Forget one of a flight's "Allow like this" answers, or all of them (#609). At the PC only
    // (PHONE_ALLOWED).
    pattern: /^\/flights\/([^/]+)\/remembered(?:\/([^/]+))?$/,
    takes: (method) => method === 'DELETE',
    handle: async ({ res, services }, match) => {
      const id = decodeURIComponent(match[1] as string);
      services.registry.forgetRemembered(id, match[2] ? decodeURIComponent(match[2]) : null);
      sendJson(res, 200, services.registry.info(id));
    },
  },
  {
    // A fresh flight on this one's work (#508): the prompt to start from, then the start. Not on
    // the phone (PHONE_ALLOWED).
    pattern: /^\/flights\/([^/]+)\/handoff$/,
    takes: (method) => method === 'GET' || method === 'POST',
    handle: async ({ req, res, services }, match) => {
      const id = decodeURIComponent(match[1] as string);
      if (req.method === 'GET') {
        sendJson(res, 200, await handoffDraft(services, id));
        return;
      }
      const body = await readJson(req, res, HandoffRequest);
      if (body) sendJson(res, 201, await handOff(services, id, body));
    },
  },
  {
    // Its work in one file for another computer (#687): what would go in, then the packing. At
    // the PC only (PHONE_ALLOWED).
    pattern: /^\/flights\/([^/]+)\/move$/,
    takes: (method) => method === 'GET' || method === 'POST',
    handle: async ({ req, res, services }, match) => {
      const id = decodeURIComponent(match[1] as string);
      if (req.method === 'GET') {
        sendJson(res, 200, await moveDraft(services, id));
        return;
      }
      const body = await readJson(req, res, MoveRequest, MAX_SAVE_BODY);
      if (body) sendJson(res, 202, await startMove(services, id, body));
    },
  },
  {
    pattern: /^\/move\/([^/]+)$/,
    takes: (method) => method === 'GET' || method === 'DELETE',
    handle: async ({ req, res, services }, match) => {
      const id = decodeURIComponent(match[1] as string);
      const { packs } = services;
      const status = req.method === 'DELETE' ? await packs.cancel(id) : packs.status(id);
      if (status) sendJson(res, 200, status satisfies MoveStatus);
      else sendJson(res, 404, { error: 'That package is no longer being made.' });
    },
  },
  { pattern: /^\/resumable\/([^/]+)(\/resume)?$/, takes: () => true, handle: handleResumable },
  {
    pattern: /^\/flights\/([^/]+)(?:\/(stop|sleep|resume|restart))?$/,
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
      const working = new Set(
        body.flightIds.filter((id) => services.registry.find(id)?.status === 'working'),
      );
      const result = services.registry.promptFlights(
        body.flightIds,
        body.prompt,
        body.hold === true,
      );
      // Only a prompt typed now is the user's turn (#474): one skipped or queued leaves a turn the
      // repeat started at Limited, and one typed later is typed on a hook, which proves nothing.
      for (const id of result.sent) services.repeat.userActed(id, working.has(id));
      sendJson(res, 200, result satisfies PromptFlightsResponse);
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
          error: `Search for ${SEARCH_QUERY.min} to ${SEARCH_QUERY.max} characters.`,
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
        sendJson(res, 400, { error: 'Give a path.' });
        return;
      }
      await services.recent.remove(folder);
      sendJson(res, 200, await services.recent.list());
    },
  },
};
