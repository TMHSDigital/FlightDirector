// Hook events and the constellation board (MCP), each sent with a flight's own hook token.

import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { errorText, type FlightInfo, HookPayload } from '@fd/shared';
import {
  ACT_INPUTS,
  ACT_TOOLS,
  type ActState,
  type AssistantActServices,
  callAssistantAct,
  newActState,
  noteCardsRead,
} from '../assistant-acts.js';
import { guardedCallReal } from '../assistant-guard.js';
import {
  ASSISTANT_INSTRUCTIONS,
  ASSISTANT_TOOLS,
  type AssistantToolServices,
  callAssistantTool,
  planDigest,
} from '../assistant-tools.js';
import { tokensMatch } from '../auth.js';
import { handleMcp, serveMcp } from '../board.js';
import { callDirectorTool } from '../director.js';
import type { DirectorInbox } from '../director-mail.js';
import { askAnswer, type RuleVerdict, ruleAsk, ruleRefusal, ruleVerdict } from '../flight-rules.js';
import { createFlight, resumeOffer, startExitedAgain, startFlight } from '../flight-start.js';
import { FlightError, type FlightRegistry, flightRoot } from '../flights.js';
import { HTTP_HOOK_EVENTS } from '../hook-settings.js';
import { hookTimes, MAYBE_LATE_HOOK_MS } from '../hook-timing.js';
import {
  HOOK_HEAD,
  hookEventInHead,
  MAX_HOOK_BODY,
  parseJson,
  readBody,
  readBodyOrHead,
  sendJson,
} from '../http-body.js';
import { abandonMission } from '../mission-cleanup.js';
import { missionList, startMission } from '../mission-start.js';
import {
  type MissionRecord,
  type MissionService,
  missionEnded,
  missionRules,
} from '../missions.js';
import { MOVED_AWAY } from '../move.js';
import { denyAnswer, type RefusedEdits, refusedEdit } from '../ownership.js';
import {
  COUNTDOWN_MS,
  countsDown,
  denyPermission,
  editsInsideWithin,
  type PermissionDesk,
  permissionSummary,
} from '../permissions.js';
import type { QuestionDesk } from '../questions.js';
import { rememberable } from '../remember.js';
import { canonicalRepo, defaultsFor } from '../repo-defaults.js';
import { busy } from '../stall-watch.js';
import { ASK_TOOL } from '../status.js';
import { EDIT_TOOLS, editPath, realPathWithin } from '../touched.js';
import { trace } from '../trace.js';
import { saveSettings } from './app.js';
import { takeWorktreeOut } from './git.js';
import { answerFlightCard, answerMissionCard, approvePlan, askPlanChanges } from './missions.js';
import type { Call, Services } from './types.js';

/** How long the Assistant's tools wait for a folder's real path: a slow share is checked as written. */
const REAL_PATH_WAIT_MS = 5000;

/**
 * A hook's answer for a mission member (docs/SPEC.md, Flight Director, step 3): a PreToolUse edit
 * to a file another member owns is refused, logged, and told to the Director. Anything else, or
 * any failure here, lets the call through: a hook must never break a session. A real path that
 * does not answer in time refuses the edit instead (#432; see refusedEdit).
 */
export async function missionHookAnswer(
  services: {
    registry: FlightRegistry;
    missions: MissionService;
    inbox: DirectorInbox;
    refusals: RefusedEdits;
  },
  flightId: string,
  payload: HookPayload,
  /** When the hook arrived (`performance.now()`), to tell an answer Claude Code no longer waits for. */
  arrived = performance.now(),
): Promise<object> {
  if (payload.hook_event_name !== 'PreToolUse') return {};
  // Known to the catch below, so an edit that goes ahead unchecked is told where it matters.
  let me: FlightInfo | undefined;
  let mission: MissionRecord | undefined;
  try {
    const flights = services.registry.list();
    me = flights.find((f) => f.id === flightId);
    mission = me?.constellation ? services.missions.get(me.constellation.id) : undefined;
    // A member edits only in its own worktree: never the mission's repo or another of its flights'.
    const missionId = mission?.id;
    const guarded = mission
      ? [
          mission.repo,
          ...flights
            .filter((f) => f.id !== flightId && f.constellation?.id === missionId)
            .map(flightRoot),
        ]
      : [];
    const refused = me && mission ? await refusedEdit(me, payload, mission, guarded) : null;
    if (!me || !mission || !refused) return {};
    const who = me.name ?? flightId;
    // Past Claude Code's hook timeout the edit has gone ahead: a refusal now would tell the log
    // and the Director the opposite of what happened (#548).
    if (performance.now() - arrived > MAYBE_LATE_HOOK_MS) {
      const owned = refused.owner ? ` (${refused.owner} owns it)` : '';
      void services.missions.log(mission.id, {
        kind: 'ownership',
        member: who,
        text: `Could not check an edit to ${refused.file}${owned} in time: Claude Code went ahead without the check.`,
      });
      services.inbox.tell(
        mission.id,
        `${who}'s edit to ${refused.file}${owned} could not be checked in time and went ahead unchecked; look at it before merging.`,
      );
      return {};
    }
    const why = refused.owner
      ? `which ${refused.owner} owns`
      : refused.slow
        ? 'as where it really is could not be read in time'
        : 'outside its own worktree (in the repo or another flight of the mission)';
    // Remembered, so the member is told if set_owner later opens the file to it.
    if (refused.owner) services.refusals.add(mission.id, who, refused.file);
    void services.missions.log(mission.id, {
      kind: 'refused',
      member: who,
      text: `Refused an edit to ${refused.file}, ${why}.`,
    });
    services.inbox.tell(mission.id, `${who} was refused an edit to ${refused.file}, ${why}.`);
    return denyAnswer(refused.reason);
  } catch (err) {
    const where = mission ? ` mission ${mission.id}` : '';
    console.error(
      `daemon: ownership check failed for flight ${flightId}${where} (the edit goes ahead):`,
      err,
    );
    // As for a check that came too late (#548): the mission and its Director hear of it (#588).
    if (me && mission) {
      const who = me.name ?? flightId;
      const file = editPath(payload) ?? 'a file';
      void services.missions
        .log(mission.id, {
          kind: 'ownership',
          member: who,
          text: `Could not check an edit to ${file} (${errorText(err)}): it went ahead unchecked.`,
        })
        .catch(() => {});
      services.inbox.tell(
        mission.id,
        `${who}'s edit to ${file} could not be checked (${errorText(err)}) and went ahead unchecked; look at it before merging.`,
      );
    }
    return {};
  }
}

/**
 * A flight's PermissionRequest (docs/SPEC.md, Hook wiring, and Flight Director, step 4): held
 * open while the user answers on its card, then answered with their decision, or with none
 * (Claude Code's own prompt decides) if the request ends another way. A mission flight's card is
 * under its mission, with the mission's rules and log; any other flight's is on its own row, with
 * that flight's own remembered answers (#609).
 */
export async function answerPermission(
  services: {
    registry: FlightRegistry;
    missions: MissionService;
    permissions: PermissionDesk;
    inbox: DirectorInbox;
    questions: QuestionDesk;
    settings: Services['settings'];
    flightRecords: Services['flightRecords'];
  },
  flightId: string,
  payload: HookPayload,
  res: http.ServerResponse,
): Promise<void> {
  const me = services.registry.find(flightId);
  const mission = me?.constellation ? services.missions.get(me.constellation.id) : undefined;
  // A flight that has exited gets no card: a hook that arrives late has no prompt left to answer.
  if (!me || me.exit) {
    sendJson(res, 200, {});
    return;
  }
  // A question to the user is not a permission: it becomes a question card (#637), never a
  // permission card or an "Allow like this" rule.
  if (payload.tool_name === ASK_TOOL) {
    await holdQuestion(services, me, payload, res);
    return;
  }
  // Claude Code may give up on the request while the paths are read: then no card is raised (#612).
  let closed = false;
  const onClose = () => {
    closed = true;
  };
  res.once('close', onClose);
  // Whether an edit stays in the flight's worktree, for the mission's rules: its real paths are
  // read off the event loop (#549), and the flight is looked at again after.
  const inside =
    mission && EDIT_TOOLS.has(payload.tool_name ?? '')
      ? await editsInsideWithin(
          flightRoot(me),
          payload.tool_input as Record<string, unknown> | undefined,
        )
      : undefined;
  // The user's rules again (#519): a call one asks about is theirs, whatever the mission's own
  // "Allow like this" rules say, and one it refuses is refused here if PreToolUse was too late.
  // Which answer of the user's may cover it, for a flight in no mission (#609).
  let own = mission ? null : await rememberable(me, payload);
  const verdict = await flightRuleVerdict(services, me, payload, () => {
    // Rules that could not be read may hold one that asks: nothing is allowed by itself.
    own = null;
  });
  res.off('close', onClose);
  if (closed || res.destroyed) return;
  const now = services.registry.find(flightId);
  if (!now || now.exit) {
    sendJson(res, 200, {});
    return;
  }
  if (verdict?.action === 'deny') {
    noteRule(services, flightId, payload, verdict);
    services.registry.permissionAnswered(flightId, payload);
    sendJson(res, 200, denyPermission(ruleRefusal(verdict.rule)));
    return;
  }
  const asked = services.permissions.ask(
    mission?.id ?? null,
    now,
    payload,
    mission ? missionRules(mission) : services.registry.rememberedRules(flightId),
    inside,
    verdict ? ruleAsk(verdict) : undefined,
    own,
  );
  if (mission) {
    const { tool, summary } = permissionSummary(payload);
    const who = me.name ?? flightId;
    void services.missions.log(mission.id, {
      kind: 'permission',
      member: who,
      text: asked.auto
        ? `Allowed by your earlier choice: ${tool} ${summary}`
        : `Asks to use ${tool}: ${summary}`,
    });
    if (!asked.auto && me.role !== 'director') {
      services.inbox.tell(
        mission.id,
        `${who} is waiting for the user to allow ${tool}: ${summary}. They answer on the card in the app; tell them what it is for.`,
      );
    }
  }
  // Claude Code gave up waiting (its tile was answered, or it timed out): the card goes too.
  const id = asked.id;
  res.on('close', () => {
    if (id && !res.writableEnded) services.permissions.drop(id);
  });
  const stopWatch = id ? watchCountdown(services, flightId, payload, id) : null;
  const answer = await asked.answer;
  stopWatch?.();
  // Decided in the app (a card's Allow or Deny, or an earlier "Allow like this"): the call no
  // longer waits on the user, though its PostToolUse comes only once the tool has run, and never
  // for a denied call. With no decision the tile's prompt is still open, so it goes on waiting.
  if (Object.keys(answer).length > 0) services.registry.permissionAnswered(flightId, payload);
  sendJson(res, 200, answer);
}

/** How often the terminal is looked at once Claude Code's countdown is over, and how many times. */
const COUNTDOWN_LOOK_MS = 500;
const COUNTDOWN_LOOKS = 20;

/**
 * Claude Code's prompt for some calls counts down and then denies the call (COUNTDOWN_MS), which
 * no hook says until every call of the batch is over. So once the time is up and no key stopped
 * it, the terminal is looked at: with the prompt gone from it, twice in a row, the card lapses at
 * once and its Allow cannot be pressed for nothing (#704). Returns what ends the watch.
 */
export function watchCountdown(
  services: Pick<Services, 'registry' | 'permissions'>,
  flightId: string,
  payload: HookPayload,
  cardId: string,
): () => void {
  if (!countsDown(payload)) return () => undefined;
  const { registry, permissions } = services;
  const askedAt = Date.now();
  let looks = 0;
  let gone = 0;
  const look = () => {
    if (!permissions.waits(cardId) || registry.typedSince(flightId, askedAt)) return;
    gone = registry.promptGone(flightId) ? gone + 1 : 0;
    if (gone === 2) {
      permissions.lapse(cardId);
      registry.permissionAnswered(flightId, payload);
    } else if (++looks < COUNTDOWN_LOOKS) timer = setTimeout(look, COUNTDOWN_LOOK_MS);
  };
  let timer = setTimeout(look, COUNTDOWN_MS + COUNTDOWN_LOOK_MS);
  return () => clearTimeout(timer);
}

/**
 * A flight's later hooks show a held permission waits no longer: its tool ran (that call's card),
 * its agent's batch of calls is over (that agent's cards, #704: a call not allowed sends nothing
 * else), its turn ended or a new one began (the main agent's cards; a subagent's outlives the
 * turn, #681), its subagent stopped (that agent's cards), or the session ended (all its cards).
 * In step with nextWaiting (status.ts), which the flight's status follows.
 */
export function settlePermissions(
  desk: PermissionDesk,
  flightId: string,
  payload: HookPayload,
  /** Whether a key was pressed in the flight's terminal since a time. */
  typed: (since: number) => boolean = () => false,
): void {
  const event = payload.hook_event_name;
  const agent = payload.agent_id ?? '';
  if ((event === 'PostToolUse' || event === 'PostToolUseFailure') && payload.tool_name) {
    desk.ran(flightId, agent, payload.tool_name);
    desk.clear(flightId, {
      tool: payload.tool_name,
      input: payload.tool_input as Record<string, unknown> | undefined,
    });
  } else if (event === 'PostToolBatch') {
    desk.batchEnded(flightId, agent, typed);
  } else if (event === 'SessionEnd') {
    desk.clear(flightId);
    desk.forget(flightId);
  } else if (
    event === 'Stop' ||
    event === 'StopFailure' ||
    event === 'Interrupt' ||
    event === 'UserPromptSubmit'
  ) {
    // The main agent's cards only: a background agent's prompt outlives the turn (#681).
    desk.clearTurn(flightId);
    desk.forget(flightId, '');
  } else if (event === 'SubagentStop' && payload.agent_id) {
    desk.clearAgent(flightId, payload.agent_id);
    desk.forget(flightId, payload.agent_id);
  }
}

/**
 * A flight's later hooks show its held question was answered in the tile or left behind (#637):
 * its question tool ran, or its turn ended or a new one began.
 */
export function settleQuestions(desk: QuestionDesk, flightId: string, payload: HookPayload): void {
  const event = payload.hook_event_name;
  if (
    (event === 'PostToolUse' && payload.tool_name === ASK_TOOL) ||
    event === 'Stop' ||
    event === 'Interrupt' ||
    event === 'UserPromptSubmit' ||
    event === 'SessionEnd'
  ) {
    desk.clear(flightId);
  }
}

/**
 * A flight's question menu (#637), held open as a question card while the user answers it in the
 * app, from a phone, or through the Assistant; then answered with their picks, or with no
 * decision (Claude Code's own menu decides) if the request ends another way.
 */
async function holdQuestion(
  services: { registry: FlightRegistry; questions: QuestionDesk },
  flight: FlightInfo,
  payload: HookPayload,
  res: http.ServerResponse,
): Promise<void> {
  const asked = services.questions.ask(flight, payload);
  if (!asked) {
    sendJson(res, 200, {});
    return;
  }
  // Claude Code gave up waiting: answered in the tile, or it timed out.
  res.on('close', () => {
    if (!res.writableEnded) services.questions.drop(asked.id);
  });
  const answer = await asked.answer;
  if (Object.keys(answer).length > 0) services.registry.permissionAnswered(flight.id, payload);
  if (!res.writableEnded && !res.destroyed) sendJson(res, 200, answer);
}

/** The hook events the daemon asks for: the http ones, and SessionStart, sent with curl. */
const KNOWN_HOOK_EVENTS: ReadonlySet<string> = new Set([...HTTP_HOOK_EVENTS, 'SessionStart']);

/** Hook troubles already logged, as `<kind> <flight>`; cleared past this many. */
const loggedHookTroubles = new Set<string>();
const MAX_HOOK_TROUBLES = 1000;

/**
 * A hook the daemon refused or could not use, in daemon.log (#464): once per flight and kind, so
 * a flight whose every hook fails says so once, not on each one. Never the body or a token.
 */
export function logHookTrouble(
  flightId: string,
  kind: 'token' | 'body' | 'event' | 'mcp-token' | 'mcp-flight' | 'mcp-body',
  why: string,
): void {
  const id = flightId.replace(/[^\w-]/g, '?').slice(0, 64);
  const key = `${kind} ${id}`;
  if (loggedHookTroubles.has(key)) return;
  if (loggedHookTroubles.size >= MAX_HOOK_TROUBLES) loggedHookTroubles.clear();
  loggedHookTroubles.add(key);
  // The MCP board's refusals too (#618): a Director's or the Assistant's tools that never connect.
  const what = kind.startsWith('mcp') ? 'an MCP board request' : 'a hook';
  console.warn(`daemon: ${what} for flight ${id} ${why} (said once per flight)`);
}

/**
 * Claude Code hook events for one flight, sent with that flight's own hook token (its FD_TOKEN),
 * which opens nothing else. Always 200 for a valid payload, so a hook never reports an error the
 * user has to read.
 */
export async function handleHook(
  { req, res, services }: Call,
  match: RegExpExecArray,
  token: string,
  presented: string | null,
): Promise<void> {
  const { registry } = services;
  const started = performance.now();
  const id = decodeURIComponent(match[1] as string);
  /** How long this hook took to answer, from its arrival (#522). */
  const timed = (event: string, tool?: string) =>
    hookTimes.record(KNOWN_HOOK_EVENTS.has(event) ? event : 'other', performance.now() - started, {
      flightId: id,
      ...(tool ? { tool } : {}),
    });
  if (!registry.hookTokenMatches(id, presented) && !tokensMatch(token, presented)) {
    logHookTrouble(
      id,
      'token',
      registry.find(id)
        ? "was refused: its token is not that flight's"
        : 'was refused: no flight has that id (one that outlived its daemon?)',
    );
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }
  const typed = (since: number) => registry.typedSince(id, since);
  const { text: raw, head } = await readBodyOrHead(req, MAX_HOOK_BODY, HOOK_HEAD);
  // Even an oversized post gets 200, so the hook never reports an error in the session. Its
  // event still counts (a Stop still makes the flight done), read from the start of the post;
  // the rest is dropped, so it raises no permission card and refuses no edit.
  if (raw === null) {
    const event = HookPayload.safeParse({ hook_event_name: hookEventInHead(head) });
    if (event.success) {
      registry.hook(id, event.data);
      settlePermissions(services.permissions, id, event.data, typed);
    }
    sendJson(res, 200, {});
    if (event.success) timed(event.data.hook_event_name);
    return;
  }
  const body = parseJson(res, raw, HookPayload, (why) =>
    logHookTrouble(id, 'body', `could not be read (${why}); its status may stop changing`),
  );
  if (!body) return;
  if (!KNOWN_HOOK_EVENTS.has(body.hook_event_name)) {
    logHookTrouble(
      id,
      'event',
      `named an event the daemon does not know (${JSON.stringify(body.hook_event_name)}); a newer Claude Code?`,
    );
  }
  if (KNOWN_HOOK_EVENTS.has(body.hook_event_name)) {
    res.once('close', busy.begin(`hook ${body.hook_event_name}`, res));
  }
  registry.hook(id, body);
  if (body.hook_event_name === 'PermissionRequest') {
    // Held while the user answers: waiting, not work, so a stall does not name it as such (#568).
    busy.hold(res);
    await answerPermission(services, id, body, res);
    return;
  }
  settlePermissions(services.permissions, id, body, typed);
  settleQuestions(services.questions, id, body);
  sendJson(res, 200, await preToolAnswer(services, id, body, started));
  timed(body.hook_event_name, body.tool_name);
}

/**
 * What a flight's hook is answered: the Assistant's guard or a mission's ownership first, whose
 * refusals stand, then the user's own rules (#519). They are checked at the same time, so their
 * waits for a slow folder do not add up past Claude Code's timeout.
 */
async function preToolAnswer(
  services: Services,
  id: string,
  body: HookPayload,
  started: number,
): Promise<object> {
  if (body.hook_event_name !== 'PreToolUse') return {};
  const [own, verdict] = await Promise.all([
    assistantHookAnswer(services, id, body).then(
      (answer) => answer ?? missionHookAnswer(services, id, body, started),
    ),
    flightRuleVerdict(services, services.registry.find(id), body),
  ]);
  if (!verdict || Object.keys(own).length > 0) return own;
  const late = performance.now() - started > MAYBE_LATE_HOOK_MS;
  noteRule(services, id, body, verdict, late);
  return verdict.action === 'deny'
    ? denyAnswer(ruleRefusal(verdict.rule))
    : askAnswer(ruleAsk(verdict));
}

/**
 * What the user's rules say of a call (#519), or null for none. A check that fails says so in
 * daemon.log and lets the call through, as every hook's does.
 */
export async function flightRuleVerdict(
  services: Pick<Services, 'settings'>,
  flight: FlightInfo | undefined,
  payload: HookPayload,
  onFail?: () => void,
): Promise<RuleVerdict | null> {
  try {
    if (!flight) return null;
    const { rules } = await services.settings.get();
    return rules ? await ruleVerdict(rules, flight, payload) : null;
  } catch (err) {
    console.error(
      `daemon: the user's rules could not be checked for flight ${flight?.id} (the call goes ahead):`,
      err,
    );
    onFail?.();
    return null;
  }
}

/** What a rule did, in the flight's activity record and its mission's log (#519). */
function noteRule(
  services: Pick<Services, 'registry' | 'missions' | 'flightRecords'>,
  flightId: string,
  payload: HookPayload,
  { action, rule, unsure }: RuleVerdict,
  late = false,
): void {
  const { tool, summary } = permissionSummary(payload);
  const by =
    unsure === 'file'
      ? 'as your rules could not be checked in time'
      : unsure
        ? `as it may match your rule (${rule.match})`
        : `by your rule (${rule.match})`;
  // Past Claude Code's timeout the call has gone ahead: never told as refused (#548).
  const how = late
    ? `matched your rule (${rule.match}) too late: Claude Code may have gone ahead`
    : action === 'deny'
      ? `refused ${by}`
      : `sent to you ${by}`;
  const denied = action === 'deny' && !late;
  services.flightRecords.permission({
    flightId,
    tool,
    summary,
    decision: denied ? 'deny' : null,
    how,
  });
  trace.info('cards', 'user rule', { flightId }, () => ({ tool, action, match: rule.match, late }));
  const me = services.registry.find(flightId);
  if (!me?.constellation) return;
  void services.missions
    .log(me.constellation.id, {
      kind: denied ? 'refused' : 'permission',
      member: me.name ?? flightId,
      text: `${tool} ${summary}: ${how}.`,
    })
    .catch(() => {});
}

/**
 * A hook's answer for the Assistant's own flight (assistant-guard.ts): a PreToolUse call that
 * would reach the app's own files is refused and logged. Null for any other flight or call, and
 * on any failure here: a hook must never break a session.
 */
export async function assistantHookAnswer(
  services: Pick<Services, 'registry' | 'assistant' | 'assistantLog'>,
  flightId: string,
  payload: HookPayload,
): Promise<object | null> {
  if (payload.hook_event_name !== 'PreToolUse') return null;
  try {
    const me = services.registry.find(flightId);
    if (me?.role !== 'assistant') return null;
    const own = services.assistant.folder;
    const reason = await guardedCallReal(payload, { dataDir: path.dirname(own), own });
    if (!reason) return null;
    void services.assistantLog.add({
      tool: payload.tool_name ?? 'tool',
      text: "Tried to reach FlightDirector's own files from its own session",
      outcome: 'refused',
    });
    return denyAnswer(reason);
  } catch (err) {
    console.error('daemon: the Assistant guard failed (the call goes ahead):', err);
    // In its log too, where its refusals are (#588).
    void services.assistantLog
      .add({
        tool: payload.tool_name ?? 'tool',
        text: "Its own session's call could not be checked against FlightDirector's own files, and went ahead",
        outcome: `not checked: ${errorText(err)}`.slice(0, 200),
      })
      .catch(() => {});
    return null;
  }
}

/** Why a call of a turn the user stopped does nothing (#694). */
const STOPPED = 'the user stopped this turn';

/** What the Assistant's tools read from (assistant-tools.ts), over the daemon's services. */
function assistantTools(services: Services): AssistantToolServices {
  return {
    flights: () => services.registry.list(),
    usage: () => services.usage.usage(),
    tail: (flightId, lines) => services.registry.tail(flightId, lines),
    missions: () => missionList(services),
    flightCards: () => services.permissions.flightCards(),
    settings: () => services.settings.get(),
    launches: () => services.launches.get(),
    knownFolders: async () => {
      const flights = services.registry.list();
      const launches = await services.launches.get();
      return [
        ...flights.flatMap((f) => [f.cwd, ...(f.worktree ? [f.worktree.repo] : [])]),
        ...services.missions.list().map((m) => m.repo),
        ...(await services.recent.get()),
        ...launches.launches.flatMap((l) => l.flights.map((f) => f.repoPath)),
      ];
    },
    gitRoot: (cwd) => services.git.root(cwd),
    gitSummary: (cwd, base) => services.git.summary(cwd, base),
    issues: services.issues,
    issueDetail: services.issueDetail,
    changes: (cursor) => {
      const { registry } = services;
      return services.changes.read(cursor, {
        flights: registry.list(),
        missions: missionList(services),
      });
    },
    signIn: () => services.signIn.state(),
    // Keyed by the turn as answer_card reads it (assistantTurn below).
    cardsShown: (ids) =>
      noteCardsRead(actStateOf(services), services.repeat.assistantTurn()?.at ?? null, ids),
    update: async () => {
      const out = await services.window.request('app_update');
      try {
        return out.ok ? JSON.parse(out.text) : null;
      } catch {
        return null;
      }
    },
  };
}

/** The Assistant's ActState of each daemon, by its services (one per daemon). */
const actStates = new WeakMap<Services, ActState>();

/** The daemon's ActState, made on first use: what the tools keep between calls (#633). */
function actStateOf(services: Services): ActState {
  let state = actStates.get(services);
  if (!state) {
    state = newActState();
    actStates.set(services, state);
  }
  return state;
}

/**
 * What the Assistant's act tools use (assistant-acts.ts): the services the app's routes use.
 * `gone` is aborted when the MCP call that asked went away before its answer (Claude Code stopped
 * waiting): a card it put up is then taken down, so a later Allow acts on nothing (#554).
 */
function assistantActs(services: Services, gone?: AbortSignal): AssistantActServices {
  const { registry } = services;
  // The user's Stop (#694): what it asks goes, and a call part way through a batch does no more.
  const stop = services.work.stopSignal();
  const unlessStopped = () => {
    if (stop.aborted) throw new FlightError(STOPPED);
  };
  // Built anew for each call, so what the tools keep between calls is held per daemon (#633).
  return {
    state: actStateOf(services),
    flights: () => registry.list(),
    settings: () => services.settings.get(),
    home: os.homedir(),
    appData: path.dirname(services.assistant.folder),
    // The disk's own name for a folder, from the nearest part of it that exists, so a folder not
    // made yet under a junction is still seen for where it goes; one that cannot be read is
    // checked as it was written.
    realPath: (folder) =>
      realPathWithin(folder, REAL_PATH_WAIT_MS).then(
        (real) => real ?? folder,
        () => folder,
      ),
    ask: async (what, why, details) => {
      const outcome = await services.asks.ask(
        what,
        why,
        details,
        gone ? AbortSignal.any([gone, stop]) : stop,
      );
      if (outcome === 'timeout') services.work.note('It asked you, and no answer came in time.');
      return outcome;
    },
    log: (entry) => services.assistantLog.add(entry),
    // Its row says the Assistant started it.
    startFlight: async (body) => {
      unlessStopped();
      return createFlight(services, body, { startedBy: 'assistant' });
    },
    // A turn the repeat started runs at Limited until the user acts, whatever the level (repeat.ts).
    level: () => (services.repeat.inRepeatTurn() ? 'limited' : services.assistant.level()),
    missions: () => missionList(services),
    flightCards: () => services.permissions.flightCards(),
    questions: () => services.questions.cards(),
    answerQuestion: (cardId, answer) => {
      unlessStopped();
      const done = services.questions.answer(cardId, answer, 'assistant');
      return done.ok ? done : { ok: false, error: done.error };
    },
    answerCard: async (cardId, missionId, answer) => {
      unlessStopped();
      return missionId
        ? answerMissionCard(services, missionId, cardId, answer, 'assistant')
        : answerFlightCard(services, cardId, answer);
    },
    approvePlan: async (missionId, digest) => {
      unlessStopped();
      const matches = (plan: Parameters<typeof planDigest>[0]) => planDigest(plan) === digest;
      return (await approvePlan(services, missionId, matches, 'assistant'))?.error ?? null;
    },
    // The mission's own log says who asked, as it does for everything done for the user.
    tellDirector: (missionId, text) => {
      unlessStopped();
      void services.missions.log(missionId, {
        kind: 'mission',
        text: 'The Assistant (for you) asked the Director to land.',
      });
      services.inbox.tell(missionId, text);
    },
    abandon: async (missionId) => {
      unlessStopped();
      return abandonMission(
        services.director,
        missionId,
        services.cleanup,
        'The Assistant (for you)',
      );
    },
    saveSettings: async (next) => {
      unlessStopped();
      await saveSettings(services, next);
    },
    startMission: async (body) => {
      unlessStopped();
      // Its Director's row says the Assistant started it, as a flight's does.
      return startMission(services, body, (cwd, options) => {
        unlessStopped();
        return startFlight(services, cwd, { ...options, startedBy: 'assistant' });
      });
    },
    queue: (flightId, text) => !stop.aborted && registry.queueFor(flightId, text),
    prompt: (flightId, text) => {
      if (stop.aborted) return { sent: false, status: null, why: STOPPED };
      const { sent, skipped } = registry.typeFor(flightId, text);
      const why = skipped[0]?.why;
      return {
        sent: sent.length > 0,
        status: skipped[0]?.status ?? null,
        ...(why ? { why } : {}),
      };
    },
    promptSettled: (flightId) => registry.promptSettled(flightId),
    stop: (flightId) => {
      unlessStopped();
      registry.stop(flightId);
    },
    setIssue: (flightId, issue) => registry.setIssue(flightId, issue),
    issueHolder: (folder, issue, except) =>
      registry.issueHolder(folder, issue, (dir) => services.git.cachedRoot(dir), except),
    repoOf: async (folder) => (await services.git.cachedRoot(folder).catch(() => null)) ?? folder,
    repoDefaults: async (folder) => {
      const repo = await canonicalRepo(services.git, folder).catch(() => null);
      return repo ? defaultsFor(services, repo) : {};
    },
    followUp: (ids, decision, minutes) => services.changes.followUp(ids, decision, minutes),
    clearFollowUp: (flightId) => services.changes.clearFollowUp(flightId),
    hasDraft: (flightId) => registry.hasDraft(flightId),
    waitingTools: (flightId) => registry.waitingTools(flightId),
    repeatTurn: () => services.repeat.inRepeatTurn(),
    assistantTurn: () => services.repeat.assistantTurn()?.at ?? null,
    reportBack: (flightIds, what, held) => services.assistantReports.add(flightIds, what, held),
    close: (flightId) => {
      unlessStopped();
      registry.remove(flightId);
    },
    removeWorktree: async (target) => {
      unlessStopped();
      return takeWorktreeOut(services, target, false);
    },
    window: (tool, args) => services.window.request(tool, args),
    // A moved one asks the user first (#687), which only the app can.
    startAgain: async (flightId) => {
      unlessStopped();
      if (registry.info(flightId).moved) throw new FlightError(MOVED_AWAY);
      return startExitedAgain(services, flightId);
    },
    sendFirstPrompt: (flightId) => {
      unlessStopped();
      return registry.sendPrompt(flightId);
    },
    clone: async (request) => {
      unlessStopped();
      return services.clones.start(request);
    },
    cloneStatus: (id) => services.clones.status(id),
    previous: () => services.resume.pending(),
    resumePrevious: async (id) => {
      unlessStopped();
      if (services.resume.pending().some((r) => r.id === id && r.moved)) {
        throw new FlightError(MOVED_AWAY);
      }
      return resumeOffer(services, id);
    },
    rename: (flightId, name) => registry.setName(flightId, name),
    mute: (flightId, muted) => registry.setMuted(flightId, muted),
    // As the app's own "Ask for changes", with the mission's log saying who asked.
    changePlan: (missionId, changes) => {
      unlessStopped();
      return askPlanChanges(services, missionId, changes, 'assistant');
    },
    search: (query) => registry.search(query),
    missionLog: (missionId) => services.missions.readLog(missionId),
  };
}

/**
 * The constellation board (MCP, docs/SPEC.md, Constellation): one member's requests, sent with
 * that flight's own hook token only, so every answer is about that member's constellation. The
 * Assistant's tools are served here too. In order (#633): who is calling, what it sent, and the
 * answer for the Assistant or for a mission's flight.
 */
export async function handleBoard(
  { req, res, services }: Call,
  match: RegExpExecArray,
  presented: string | null,
): Promise<void> {
  const id = decodeURIComponent(match[1] as string);
  const me = boardCaller(services.registry, id, presented, res);
  if (!me) return;
  // No server-to-client stream: everything is a plain JSON answer to a POST.
  if (req.method !== 'POST') {
    res.writeHead(405, { Allow: 'POST' }).end();
    return;
  }
  const message = await readBoardMessage(id, req, res);
  if (message === undefined) return;
  const traced = traceToolCall(id, me.role ?? 'member', message, res);
  const called = message as { method?: unknown; params?: { name?: unknown } };
  if (called?.method === 'tools/call' && typeof called.params?.name === 'string') {
    // A tool's name only, so a stall can say what was going on (#549).
    res.once('close', busy.begin(`tool ${called.params.name.slice(0, 64)}`));
  }
  // The caller hung up before its answer was written (it stopped waiting): what it asked the user
  // is withdrawn (#554).
  const hangUp = new AbortController();
  res.once('close', () => {
    if (!res.writableFinished) hangUp.abort();
  });
  const answer =
    me.role === 'assistant' || !me.constellation
      ? await assistantBoard(services, me, message, hangUp.signal)
      : await missionBoard(services, me, message);
  traced(answer);
  if (answer === null) res.writeHead(202).end();
  else sendJson(res, 200, answer);
}

/**
 * The flight a board request speaks for, or null once it has been answered with a refusal: the
 * token must be that flight's, the flight the Assistant or in a constellation, and still running.
 */
function boardCaller(
  registry: FlightRegistry,
  id: string,
  presented: string | null,
  res: http.ServerResponse,
): FlightInfo | null {
  if (!registry.hookTokenMatches(id, presented)) {
    logHookTrouble(id, 'mcp-token', 'was refused: no flight has that id and token');
    sendJson(res, 401, { error: 'unauthorized' });
    return null;
  }
  const me = registry.find(id);
  // The Assistant has its own tools here; every other flight needs a constellation.
  if (!me || (me.role !== 'assistant' && !me.constellation)) {
    logHookTrouble(id, 'mcp-flight', 'was refused: the flight is in no mission');
    sendJson(res, 404, { error: 'This flight is not a member of a constellation.' });
    return null;
  }
  // The token is in the environment of everything the flight ran, and a program can outlive
  // it. Once the flight has ended (Stop, a crash, the mission's cleanup) nothing speaks for it:
  // an ended Director must not go on starting or steering members.
  if (me.exit) {
    logHookTrouble(id, 'mcp-flight', 'was refused: the flight has ended');
    sendJson(res, 409, { error: 'This flight has ended.' });
    return null;
  }
  return me;
}

/** A board request's JSON-RPC message, or undefined once a parse error has been answered. */
async function readBoardMessage(
  id: string,
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<unknown> {
  const raw = await readBody(req, MAX_HOOK_BODY);
  let message: unknown;
  try {
    message = raw === null ? undefined : JSON.parse(raw);
  } catch {
    message = undefined;
  }
  if (message === undefined) {
    logHookTrouble(id, 'mcp-body', 'could not be read (not JSON, or too large)');
    sendJson(res, 400, {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    });
  }
  return message;
}

/** The Assistant's answer: its read tools and its act tools, over the daemon's services. */
function assistantBoard(
  services: Services,
  me: FlightInfo,
  message: unknown,
  callerGone: AbortSignal,
): Promise<object | null> {
  return serveMcp(message, {
    instructions: ASSISTANT_INSTRUCTIONS,
    tools: [...ASSISTANT_TOOLS, ...ACT_TOOLS],
    // A tool that throws is that call's error, which the Assistant can read and act on.
    call: async (tool, args) => {
      // Still coming in as its turn ends.
      if (services.work.stopSignal().aborted)
        return { text: `Not done: ${STOPPED}.`, isError: true };
      try {
        return Object.hasOwn(ACT_INPUTS, tool)
          ? await callAssistantAct(assistantActs(services, callerGone), me, tool, args)
          : await callAssistantTool(assistantTools(services), me, tool, args);
      } catch (err) {
        console.error(`daemon: the Assistant's ${tool} failed (flight ${me.id}):`, err);
        return { text: `${tool} failed: ${errorText(err)}`, isError: true };
      }
    },
  });
}

/** A mission flight's answer: the constellation board, and a Director's own tools. */
function missionBoard(
  services: Services,
  me: FlightInfo,
  message: unknown,
): Promise<object | null> {
  const constellation = me.constellation as NonNullable<FlightInfo['constellation']>;
  // A member's note is typed to its mission's Director, which does not poll the board.
  const mission = services.missions.get(constellation.id);
  const missionId = mission && !missionEnded(mission) && me.role !== 'director' ? mission.id : null;
  return handleMcp(message, {
    me,
    flights: services.registry.list(),
    notes: services.notes,
    now: Date.now(),
    ...(missionId ? { tellDirector: (text: string) => services.inbox.tell(missionId, text) } : {}),
    // A mission's Director also runs its crew (docs/SPEC.md, Flight Director, step 2).
    ...(me.role === 'director'
      ? {
          // A tool that throws is that call's error, which the Director can read and act on.
          // An HTTP 500 would look to it like the whole board had broken.
          director: async (tool: string, args: Record<string, unknown>) => {
            try {
              return await callDirectorTool(services.director, me, tool, args);
            } catch (err) {
              console.error(
                `daemon: the Director's ${tool} failed (flight ${me.id}, mission ${constellation.id}):`,
                err,
              );
              const why = errorText(err);
              return { text: `${tool} failed: ${why}`, isError: true };
            }
          },
        }
      : {}),
  });
}

/**
 * A tool call of a flight's (the Assistant's, a Director's, a member's) in the trace: the tool,
 * its arguments (what was written cut to its length unless Include content), and once answered,
 * whether it was an error and how long it took.
 */
function traceToolCall(
  flightId: string,
  role: string,
  message: unknown,
  res: http.ServerResponse,
): (answer: unknown) => void {
  if (!trace.on('info')) return () => {};
  const m = message as { method?: unknown; params?: { name?: unknown; arguments?: unknown } };
  if (m?.method !== 'tools/call') return () => {};
  const tool = typeof m.params?.name === 'string' ? m.params.name : '?';
  const started = Date.now();
  trace.info('tools', tool, { flightId }, () => ({ role, args: m.params?.arguments ?? {} }));
  // A tool's failure is answered 200 like its success, so the answer says which it was (#465), and
  // why (#671).
  let error = false;
  let failed: string | null = null;
  res.once('finish', () =>
    trace.info(
      'tools',
      `${tool} answered`,
      { flightId },
      { status: res.statusCode, error, ...(failed ? { failed } : {}), ms: Date.now() - started },
    ),
  );
  return (answer) => {
    error = mcpAnswerIsError(answer);
    failed = error ? mcpFailureText(answer) : null;
  };
}

/**
 * Why an MCP answer failed, for the trace (#671): its error's message or its first text, with
 * what it quotes (the flight's or the user's words) left out as its length.
 */
export function mcpFailureText(answer: unknown): string | null {
  const a = answer as {
    error?: { message?: unknown };
    result?: { content?: { type?: unknown; text?: unknown }[] };
  } | null;
  const raw =
    typeof a?.error?.message === 'string'
      ? a.error.message
      : a?.result?.content?.find((c) => c.type === 'text' && typeof c.text === 'string')?.text;
  if (typeof raw !== 'string' || raw === '') return null;
  return raw.replace(/"[^"]*"|“[^”]*”/g, (q) => `[${q.length - 2} chars]`);
}

/** Whether an MCP answer is a failure: a JSON-RPC error, or a tool result marked isError. */
export function mcpAnswerIsError(answer: unknown): boolean {
  const a = answer as { error?: unknown; result?: { isError?: unknown } } | null;
  return (
    a !== null && typeof a === 'object' && (a.error !== undefined || a.result?.isError === true)
  );
}
