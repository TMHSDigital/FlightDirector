// Flight Director missions (docs/SPEC.md, Flight Director): start, plan, permissions, abandon, log.
import type http from 'node:http';
import {
  CreateMissionRequest,
  type CreateMissionResponse,
  ForgetMissionRequest,
  type ForgetMissionResponse,
  MissionApproveRequest,
  MissionChangeRequest,
  type MissionInfo,
  type MissionPlan,
  PauseMissionRequest,
  PermissionAnswer,
  QuestionAnswer,
} from '@fd/shared';
import { startFlight } from '../flight-start.js';
import { readJson, sendJson } from '../http-body.js';
import { abandonMission } from '../mission-cleanup.js';
import { missionList, startMission } from '../mission-start.js';
import { missionAgain, missionEnded, repoMissionDefaults, whyKeepMission } from '../missions.js';
import { samePath } from '../path-list.js';
import { addRule } from '../permissions.js';
import { type Call, type FixedRoute, post, type Route, type Services } from './types.js';

/** Start a Flight Director mission (docs/SPEC.md, Flight Director, step 1). */
export async function handleCreateMission(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  services: Services,
): Promise<void> {
  const body = await readJson(req, res, CreateMissionRequest);
  if (!body) return;
  // A RequestError (a MissionConflict is a 409, a FlightError its own) goes on to the server,
  // which answers it (#327, #399).
  const started = await startMission(services, body, (cwd, options) =>
    startFlight(services, cwd, options),
  );
  sendJson(res, 201, started satisfies CreateMissionResponse);
}

/** Who acted: the user in the app, or the Assistant for them in Full (docs/SPEC.md, Assistant). */
export type Actor = 'user' | 'assistant' | 'voice';
const WHO: Record<Actor, string> = {
  user: 'You',
  assistant: 'The Assistant (for you)',
  voice: 'You, by voice,',
};

/**
 * Approve a mission's plan, for the app's Approve and for the Assistant in Full. `sameAsRead`
 * says whether the plan as it is now is the one that was read: nothing is awaited between that
 * read and the update, which changes the record before its first await, so the plan compared is
 * the plan approved. Null once approved, or why not.
 */
export async function approvePlan(
  services: Pick<Services, 'missions' | 'inbox'>,
  id: string,
  sameAsRead: (plan: MissionPlan) => boolean,
  by: Actor,
): Promise<{ status: number; error: string } | null> {
  const mission = services.missions.get(id);
  if (!mission) return { status: 404, error: 'That mission is no longer there.' };
  if (missionEnded(mission)) return { status: 409, error: 'This mission is over.' };
  if (!mission.plan) return { status: 409, error: 'The Director has not proposed a plan yet.' };
  // Approved with changes asked for, the Director would hear both at once, and its revision would
  // then take the approval back (#556).
  if (mission.changesAskedAt !== undefined) {
    return {
      status: 409,
      error:
        "Changes to this plan were asked for. Wait for the Director's changed plan, then approve that.",
    };
  }
  if (!sameAsRead(mission.plan)) {
    return {
      status: 409,
      error: 'The Director changed the plan. Read the new one, then approve it.',
    };
  }
  if (!mission.approved) {
    await services.missions.update(id, (r) => {
      const { reapprove: _done, ...rest } = r;
      return { ...rest, approved: true };
    });
    await services.missions.log(id, { kind: 'plan', text: `${WHO[by]} approved the plan.` });
    services.inbox.tell(id, 'The user approved the plan. Start its members with start_member.');
  }
  return null;
}

/**
 * Ask the Director for changes to its plan, for the app's Request changes and the Assistant's
 * change_plan: the plan waits for its revision, and approving it is refused until then (#556).
 * Null once asked, or why not: both callers are held to the same checks (#612).
 */
export async function askPlanChanges(
  services: Pick<Services, 'missions' | 'inbox'>,
  id: string,
  changes: string,
  by: Actor,
): Promise<{ status: number; error: string } | null> {
  const mission = services.missions.get(id);
  if (!mission) return { status: 404, error: 'That mission is no longer there.' };
  if (missionEnded(mission)) return { status: 409, error: 'This mission is over.' };
  if (!mission.plan) return { status: 409, error: 'The Director has not proposed a plan yet.' };
  await services.missions.update(id, (r) => ({
    ...r,
    changesAskedAt: Date.now(),
    changes: changes.slice(0, 4000),
  }));
  await services.missions.log(id, {
    kind: 'plan',
    text: `${WHO[by]} asked for changes: ${changes}`,
  });
  services.inbox.tell(
    id,
    `The user wants changes to the plan${by === 'assistant' ? ' (asked through the Assistant)' : ''}: ${changes}\nPropose the changed plan with propose_plan.`,
  );
  return null;
}

/**
 * Answer a mission flight's permission card, for the app's card and for the Assistant in Full.
 * False when no such card of that mission waits. "Allow like this" is kept in the mission's
 * record, so a daemon restart does not ask again.
 */
export async function answerMissionCard(
  services: Pick<Services, 'missions' | 'permissions'>,
  missionId: string,
  cardId: string,
  body: PermissionAnswer,
  by: Actor,
): Promise<boolean> {
  // Only a card of this mission: one of a flight in no mission is answered on its own route.
  const done = services.permissions.cards(missionId).some((c) => c.id === cardId)
    ? services.permissions.answer(cardId, body, by === 'voice' ? 'by voice' : undefined)
    : null;
  if (!done) return false;
  const rule = done.rule;
  let kept = true;
  if (rule) {
    await services.missions
      .update(missionId, (r) =>
        missionEnded(r) ? r : { ...r, rules: addRule(r.rules ?? [], rule) },
      )
      .catch((err: unknown) => {
        kept = false;
        console.error(`daemon: could not keep a permission rule for mission ${missionId}:`, err);
      });
  }
  // The log says what holds (#618): a rule whose save failed allows this call only.
  const how =
    body.decision === 'deny'
      ? `${WHO[by]} denied${body.reason ? ` (${body.reason})` : ''}`
      : rule && kept
        ? `${WHO[by]} allowed this and calls like it for the mission`
        : rule
          ? `${WHO[by]} allowed this once; the rule for calls like it could not be kept`
          : `${WHO[by]} allowed`;
  await services.missions.log(missionId, {
    kind: 'permission',
    member: done.card.member,
    text: `${how}: ${done.card.tool} ${done.card.summary}`,
  });
  return true;
}

/**
 * The plan card: approve the Director's plan, or ask for changes (docs/SPEC.md, Flight Director,
 * step 2). Only the app can approve; no flight token reaches here.
 */
export async function handlePlan(
  { req, res, services }: Call,
  match: RegExpExecArray,
): Promise<void> {
  const id = decodeURIComponent(match[1] as string);
  const mission = services.missions.get(id);
  if (!mission) {
    sendJson(res, 404, { error: 'That mission is no longer there.' });
    return;
  }
  // A plan of a mission that landed or was abandoned is not approved or changed (#488).
  if (missionEnded(mission)) {
    sendJson(res, 409, { error: 'This mission is over.' });
    return;
  }
  if (match[2] === 'approve') {
    const body = await readJson(req, res, MissionApproveRequest);
    if (!body) return;
    // Only the plan the user read is approved, never one proposed since.
    const refused = await approvePlan(
      services,
      id,
      (plan) => JSON.stringify(body.plan) === JSON.stringify(plan),
      'user',
    );
    if (refused) {
      sendJson(res, refused.status, { error: refused.error });
      return;
    }
  } else {
    const body = await readJson(req, res, MissionChangeRequest);
    if (!body) return;
    const refused = await askPlanChanges(services, id, body.text, 'user');
    if (refused) {
      sendJson(res, refused.status, { error: refused.error });
      return;
    }
  }
  sendJson(
    res,
    200,
    missionList(services).find((m) => m.id === id),
  );
}

/**
 * A permission card's answer (docs/SPEC.md, Flight Director, step 4). The app's token only: no
 * flight, and so no agent, can answer a permission.
 */
export async function handlePermission(
  { req, res, services }: Call,
  match: RegExpExecArray,
): Promise<void> {
  const body = await readJson(req, res, PermissionAnswer);
  if (!body) return;
  if (body.decision === 'allow-flight') {
    sendJson(res, 400, { error: 'This flight is in a mission.' });
    return;
  }
  const missionId = decodeURIComponent(match[1] as string);
  const cardId = decodeURIComponent(match[2] as string);
  if (!(await answerMissionCard(services, missionId, cardId, body, 'user'))) {
    sendJson(res, 404, { error: GONE_PERMISSION });
    return;
  }
  sendJson(res, 200, {});
}

export const GONE_PERMISSION = 'that permission was already answered, or is no longer asked';

/**
 * The answer on the card of a flight in no mission (docs/SPEC.md, Hook wiring). The app's token
 * only, as for a mission's card. "Allow like this" (`allow-flight`, #609) is remembered until the
 * flight ends: only from the app at the PC, never a phone, and only on a card that offers it.
 */
export async function handleFlightPermission(
  { req, res, services, viaPhone }: Call,
  match: RegExpExecArray,
): Promise<void> {
  const body = await readJson(req, res, PermissionAnswer);
  if (!body) return;
  const cardId = decodeURIComponent(match[1] as string);
  if (body.decision === 'allow-mission') {
    sendJson(res, 400, { error: 'This flight is in no mission.' });
    return;
  }
  if (body.decision === 'allow-flight') {
    if (viaPhone) {
      sendJson(res, 403, { error: 'Allow like this is only for the app at the PC.' });
      return;
    }
    const card = services.permissions.flightCards().find((c) => c.id === cardId);
    if (card && card.like === undefined) {
      sendJson(res, 400, { error: 'This call cannot be remembered: allow or deny it.' });
      return;
    }
    const done = card ? services.permissions.answer(cardId, body) : null;
    if (!done?.rule) {
      sendJson(res, 404, { error: GONE_PERMISSION });
      return;
    }
    services.registry.remember(done.card.flightId, done.rule);
    sendJson(res, 200, {});
    return;
  }
  if (!answerFlightCard(services, cardId, body)) {
    sendJson(res, 404, { error: GONE_PERMISSION });
    return;
  }
  sendJson(res, 200, {});
}

/**
 * Answer the card of a flight in no mission, for the app's route and the Assistant's answer_card
 * alike (#435): that one call only, never "Allow like this", and only a card still waiting.
 * Whether it was answered.
 */
export function answerFlightCard(
  services: Pick<Services, 'permissions'>,
  cardId: string,
  answer: PermissionAnswer,
  how?: 'by voice',
): boolean {
  if (answer.decision === 'allow-mission' || answer.decision === 'allow-flight') return false;
  const mine = services.permissions.flightCards().some((c) => c.id === cardId);
  return mine && services.permissions.answer(cardId, answer, how) !== null;
}

/**
 * Abandon a mission that has not landed (docs/SPEC.md, Flight Director, step 6): the app's token
 * only, so no flight can end a mission. Its flights stop and its clean worktrees and merged
 * branches go; unmerged work stays on its branch.
 */
export async function handleAbandon(
  { res, services }: Call,
  match: RegExpExecArray,
): Promise<void> {
  const id = decodeURIComponent(match[1] as string);
  const mission = services.missions.get(id);
  if (!mission) {
    sendJson(res, 404, { error: 'That mission is no longer there.' });
    return;
  }
  if (mission.landedAt !== null) {
    sendJson(res, 409, { error: 'This mission has already landed.' });
    return;
  }
  // One that landed (or was forgotten) between the check above and the abandon throws a
  // MissionConflict, which the server answers with 409.
  await abandonMission(services.director, id, services.cleanup);
  sendJson(
    res,
    200,
    missionList(services).find((m) => m.id === id),
  );
}

/**
 * Remove from history (#444): forget one mission and delete its log, through the same forget the
 * daemon uses for the oldest ended missions. The app's token only (never a flight's, never a
 * phone's: not in PHONE_ALLOWED), and only for a mission that has ended and has no flight running.
 */
export async function handleForget({ res, services }: Call, match: RegExpExecArray): Promise<void> {
  const asked = ForgetMissionRequest.safeParse({ id: decodeURIComponent(match[1] as string) });
  if (!asked.success) {
    sendJson(res, 400, { error: 'That is not a mission id.' });
    return;
  }
  const { id } = asked.data;
  const mission = services.missions.get(id);
  if (!mission) {
    sendJson(res, 404, { error: 'That mission is no longer there.' });
    return;
  }
  const why = whyKeepMission(mission, services.registry.list(), services.resume.pending());
  if (why) {
    sendJson(res, 409, { error: why });
    return;
  }
  await services.missions.remove([id]);
  sendJson(res, 200, { forgotten: id } satisfies ForgetMissionResponse);
}

/**
 * Pause or resume a mission (#510), for the app's Pause and Resume. Pausing stops nothing: its
 * flights finish their turns and its worktrees and branches stay; the Director's start_member,
 * send_member, and land are refused, and FlightDirector holds what it would type to the Director
 * or to a member. Resuming types the Director's held notes together, after a line that says so,
 * and the members' held notes as their turns allow. Null once done (or already so), or why not.
 */
export async function setMissionPaused(
  services: Pick<Services, 'missions' | 'inbox' | 'outbox'>,
  id: string,
  paused: boolean,
): Promise<{ status: number; error: string } | null> {
  const mission = services.missions.get(id);
  if (!mission) return { status: 404, error: 'That mission is no longer there.' };
  if (missionEnded(mission)) return { status: 409, error: 'This mission is over.' };
  if ((mission.pausedAt !== undefined) === paused) return null;
  await services.missions.update(id, ({ pausedAt: _was, ...r }) =>
    paused ? { ...r, pausedAt: Date.now() } : r,
  );
  await services.missions.log(id, {
    kind: 'mission',
    text: paused ? 'You paused the mission.' : 'You resumed the mission.',
  });
  if (!paused) {
    const held = services.inbox.queued(id).length;
    services.inbox.tell(
      id,
      held
        ? 'The user resumed the mission. The notes above came while it was paused. start_member, send_member, and land work again.'
        : 'The user resumed the mission. start_member, send_member, and land work again.',
    );
    services.outbox.flush();
  }
  return null;
}

/**
 * The mission view's Pause and Resume (#510): the app's token only (never a flight's, never a
 * phone's: not in PHONE_ALLOWED, and no tool of the Assistant's). Answers with the mission.
 */
export async function handlePause({ res, services }: Call, match: RegExpExecArray): Promise<void> {
  const asked = PauseMissionRequest.safeParse({ id: decodeURIComponent(match[1] as string) });
  if (!asked.success) {
    sendJson(res, 400, { error: 'That is not a mission id.' });
    return;
  }
  const { id } = asked.data;
  const refused = await setMissionPaused(services, id, match[2] === 'pause');
  if (refused) {
    sendJson(res, refused.status, { error: refused.error });
    return;
  }
  sendJson(
    res,
    200,
    missionList(services).find((m) => m.id === id) satisfies MissionInfo | undefined,
  );
}

/** A mission's log, oldest first (docs/SPEC.md, Flight Director, step 5). */
export async function handleMissionLog(
  { res, services }: Call,
  match: RegExpExecArray,
): Promise<void> {
  const id = decodeURIComponent(match[1] as string);
  if (!services.missions.get(id)) {
    sendJson(res, 404, { error: 'That mission is no longer there.' });
    return;
  }
  sendJson(res, 200, await services.missions.readLog(id));
}

/**
 * Answer a question card (#637), from the app or a paired phone: the picks are checked against
 * its options. 404 when it is gone (answered, or ended), 400 when the answer does not fit.
 */
export async function handleQuestion(
  { req, res, services, viaPhone }: Call,
  match: RegExpExecArray,
): Promise<void> {
  const body = await readJson(req, res, QuestionAnswer);
  if (!body) return;
  const done = services.questions.answer(
    decodeURIComponent(match[1] as string),
    body,
    viaPhone ? 'phone' : 'app',
  );
  if (!done.ok) {
    sendJson(res, done.gone ? 404 : 400, { error: done.error });
    return;
  }
  sendJson(res, 200, {});
}

/** Routes with a mission or card id in their path. */
export const MISSION_ROUTES: Route[] = [
  { pattern: /^\/missions\/([^/]+)\/(approve|change)$/, takes: post, handle: handlePlan },
  { pattern: /^\/missions\/([^/]+)\/permissions\/([^/]+)$/, takes: post, handle: handlePermission },
  { pattern: /^\/permissions\/([^/]+)$/, takes: post, handle: handleFlightPermission },
  { pattern: /^\/questions\/([^/]+)$/, takes: post, handle: handleQuestion },
  { pattern: /^\/missions\/([^/]+)\/abandon$/, takes: post, handle: handleAbandon },
  { pattern: /^\/missions\/([^/]+)\/forget$/, takes: post, handle: handleForget },
  { pattern: /^\/missions\/([^/]+)\/(pause|resume)$/, takes: post, handle: handlePause },
  {
    pattern: /^\/missions\/([^/]+)\/log$/,
    takes: (method) => method === 'GET',
    handle: handleMissionLog,
  },
  {
    // What started a mission, to start another like it (#362). Read only.
    pattern: /^\/missions\/([^/]+)\/request$/,
    takes: (method) => method === 'GET',
    handle: async ({ res, services }, match) => {
      const id = decodeURIComponent(match[1] as string);
      const record = services.missions.get(id);
      if (!record) sendJson(res, 404, { error: 'That mission is no longer there.' });
      else sendJson(res, 200, missionAgain(record) satisfies CreateMissionRequest);
    },
  },
];

/** Fixed paths for missions and permission cards. */
export const MISSION_PATHS: Record<string, FixedRoute> = {
  '/missions': {
    GET: ({ res, services }) => sendJson(res, 200, missionList(services)),
    POST: ({ req, res, services }) => handleCreateMission(req, res, services),
  },
  '/missions/repo-defaults': {
    // What the last mission in this repo used, to start the next one from (step 7).
    GET: async ({ res, services, searchParams }) => {
      const asked = searchParams.get('repo') ?? '';
      const root = asked ? await services.git.root(asked).catch(() => null) : null;
      sendJson(res, 200, root ? repoMissionDefaults(services.missions.list(), root, samePath) : {});
    },
  },
  '/permissions': {
    // The cards of flights in no mission; a mission's come with it in /missions.
    GET: ({ res, services }) => sendJson(res, 200, services.permissions.flightCards()),
  },
  '/questions': {
    // Every flight's question cards (#637).
    GET: ({ res, services }) => sendJson(res, 200, services.questions.cards()),
  },
};
