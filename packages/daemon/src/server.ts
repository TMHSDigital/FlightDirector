// The daemon's HTTP server (#303): the request routing, and the composition of the services the
// route modules in routes/, the WebSocket (ws-server.ts), and the pushes share.

import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { assistantEnabled, memberLabel, SIGN_IN_UNKNOWN } from '@fd/shared';
import { AppAnswers } from './app-answers.js';
import { AppFolders } from './app-folders.js';
import { AppHostBridge } from './app-host.js';
import { AppLooking } from './app-looking.js';
import { AppSteering } from './app-steer.js';
import { AppsService } from './apps.js';
import { AssistantService, AssistantStore } from './assistant.js';
import { AssistantAsks } from './assistant-asks.js';
import { AssistantLog } from './assistant-log.js';
import { AssistantWork } from './assistant-work.js';
import { requestToken, tokensMatch } from './auth.js';
import { ChangeJournal } from './changes.js';
import { CloneService, readGitHubRepos } from './clone.js';
import {
  type DiagnosticsSource,
  daemonDiagnostics,
  daemonErrors,
  ErrorLog,
  type FeatureFacts,
} from './diagnostics.js';
import { RequestError } from './errors.js';
import { FlightRecords } from './flight-record.js';
import { GitError, isGitWrite } from './git.js';
import { hookTimes } from './hook-timing.js';
import { CORS, sendJson } from './http-body.js';
import { readIssueDetail, readIssues } from './issues.js';
import { createMissionServices } from './mission-services.js';
import { missionList } from './mission-start.js';
import { missionFlightsKey } from './missions.js';
import { backsFor } from './move-back.js';
import { MoveOpenService } from './move-open.js';
import { MovePackService } from './move-pack.js';
import { PhoneService } from './phone.js';
import { servePhone } from './phone-server.js';
import { QuestionDesk } from './questions.js';
import { RecordingService } from './recording.js';
import { RepeatService } from './repeat.js';
import { RepoDefaultsStore } from './repo-defaults.js';
import { ReportBack } from './report-back.js';
import { APP_PATHS, APP_ROUTES } from './routes/app.js';
import { APPS_PATHS, APPS_ROUTES } from './routes/apps.js';
import { FLIGHT_PATHS, FLIGHT_ROUTES } from './routes/flights.js';
import { GIT_PATHS, GIT_ROUTES } from './routes/git.js';
import { handleBoard, handleHook } from './routes/hooks.js';
import { MISSION_PATHS, MISSION_ROUTES } from './routes/missions.js';
import { PHONE_PATHS, PHONE_ROUTES } from './routes/phone.js';
import type { Call, DaemonServices, FixedRoute, Route, Services } from './routes/types.js';
import { SignInWatch, wireSignIn } from './sign-in.js';
import { busy, routeLabel, stallSummary } from './stall-watch.js';
import { trace } from './trace.js';
import { handleStatusLine, UsageStore } from './usage.js';
import { WindowBridge } from './window-bridge.js';
import { attachWebSocket } from './ws-server.js';

/** Who answered a question card, and how one ended unanswered, in the Assistant log (#637). */
const QUESTION_BY = {
  app: 'in the app',
  phone: 'from a phone',
  assistant: 'by the Assistant',
  'connected-app': 'by voice, in a connected app',
} as const;
const QUESTION_END = {
  tile: 'answered in the tile',
  timeout: 'timed out',
  ended: 'ended unanswered',
} as const;

export function createDaemonServer(token: string, withoutDefaults: DaemonServices): http.Server {
  // Kept in memory when omitted (tests, a bare daemon); the missions get the same one.
  const given = {
    ...withoutDefaults,
    repoDefaults: withoutDefaults.repoDefaults ?? new RepoDefaultsStore(null),
  };
  const mission = given.mission ?? createMissionServices(given);
  const signIn = given.signIn ?? new SignInWatch(async () => SIGN_IN_UNKNOWN);
  const base = {
    ...given,
    ...mission,
    clones: given.clones ?? new CloneService((folder) => given.recent.add(folder)),
    packs: given.packs ?? new MovePackService(),
    opens: given.opens ?? new MoveOpenService((folder) => given.recent.add(folder)),
    backs: given.backs ?? backsFor(given.registry, null),
    githubRepos: given.githubRepos ?? readGitHubRepos,
    issues: given.issues ?? readIssues,
    issueDetail: given.issueDetail ?? readIssueDetail,
    signIn,
    signInFolder: given.signInFolder ?? os.tmpdir(),
    assistant:
      given.assistant ??
      new AssistantService({
        registry: given.registry,
        settings: given.settings,
        signIn,
        store: new AssistantStore(null),
        folder: path.join(os.tmpdir(), 'FlightDirector', 'assistant'),
      }),
    asks: given.asks ?? new AssistantAsks(),
    questions: given.questions ?? new QuestionDesk(),
    usage: given.usage ?? new UsageStore(),
    assistantLog: given.assistantLog ?? new AssistantLog(null),
    work: new AssistantWork({
      flights: () => given.registry.list(),
      show: (flightId, work) => given.registry.setWork(flightId, work),
    }),
    flightRecords: new FlightRecords({
      dir: given.activityDir ?? null,
      on: async () => (await given.settings.get()).activityRecord !== false,
      secrets: () => [token, ...given.registry.hookTokens()],
    }),
    // With no Electron main above (tests, a bare daemon) nothing answers, and it says so at once.
    window: given.window ?? new WindowBridge(() => {}, 0),
    // Off, with nothing on disk: no phone listener ever starts.
    phone: given.phone ?? new PhoneService({ file: null }),
    // Off, with no Electron main to keep a key: no app can connect.
    apps:
      given.apps ??
      new AppsService({
        file: null,
        linkFile: null,
        host: new AppHostBridge(() => {}, 0),
        version: '0.0.0',
      }),
    // What changed on the board, for the Assistant's checks (changes.ts).
    changes: given.changes ?? new ChangeJournal(),
    recording: given.recording ?? new RecordingService(trace),
  };
  const repeat = repeatFor(base);
  const services = { ...base, repeat, assistantReports: reportsFor(base, repeat) };
  wireSignIn(services.registry, services.signIn);
  // A prompt of the Assistant's held for the end of a turn went in, or never will (#707).
  services.registry.onAssistantQueue((flightId, end) => {
    services.assistantReports.heldEnded(flightId, end);
    const flight = services.registry.find(flightId);
    void services.assistantLog.add({
      tool: 'prompt_flight',
      text: `The prompt held for ${flight ? memberLabel(flight) : 'a flight'}`,
      outcome: end === 'typed' ? 'typed, its turn ended' : 'dropped, never typed',
    });
  });
  // Dictated to the Assistant and sent with a tap (#698): the user's own, as Enter in its tile is.
  services.registry.onSpoken((flightId) => services.repeat.userActed(flightId));
  services.registry.onLatePrompt((flightId, text, taken) =>
    services.assistantReports.latePrompt(flightId, text, taken),
  );
  void services.repeat
    .load()
    .catch((err: unknown) => console.error('daemon: could not read the repeat:', err));
  services.repeat.start();
  services.assistantReports.start();
  wireFlightRecords(services);
  // Each line of the Assistant log says which of its turns it was in, and who started it (#542).
  // A turn as the daemon saw it start, never one the Assistant's own hook posted.
  services.assistantLog.setTurnSource(() => {
    const me = services.registry.list().find((f) => f.role === 'assistant' && !f.exit);
    const turn = services.repeat.assistantTurn();
    return me && turn ? { turn: turn.at, startedBy: turn.by } : null;
  });
  services.assistantLog.onDone = (tool) => services.work.did(tool);
  wireChanges(services);
  wireLooking(services);
  const diagnostics: DiagnosticsSource = given.diagnostics ?? {
    appVersion: null,
    errors: new ErrorLog(),
    startedAt: Date.now(),
    versionOf: async () => null,
  };
  // The report for Copy diagnostics, with this run's token and every hook token taken out.
  const report = async (window?: { since: number; until: number }) =>
    daemonDiagnostics(diagnostics, {
      tokens: [token, ...given.registry.hookTokens()],
      flights: given.registry.list(),
      missions: missionList(services),
      preflight: given.preflight ?? { missing: [] },
      signIn: services.signIn.state(),
      // The last ten minutes of the detailed trace, at most 300 events, when it is on; for a
      // recording (#521), its own time.
      trace: (window ? trace.between(window.since, window.until) : trace.recent(10 * 60_000)).slice(
        -300,
      ),
      phones: services.phone.state().devices,
      features: await features(),
      slowHooks: hookTimes.summary(),
      stalls: stallSummary(),
    });
  /** Which features are in use, for the report: levels and counts only (#523). */
  const features = async (): Promise<FeatureFacts> => {
    const settings = await services.settings.get();
    const { launches } = await services.launches.get();
    return {
      assistant: {
        on: assistantEnabled(settings),
        level: services.assistant.level(),
        repeatMinutes: services.repeat.state().repeat?.minutes ?? null,
      },
      phone: { on: services.phone.enabled(), paired: services.phone.state().devices.length },
      logging: {
        level: settings.logging?.level ?? 'off',
        content: settings.logging?.content === true,
      },
      worktreeFolder: settings.worktreeRoot !== undefined,
      launches: launches.length,
      goalTemplates: settings.missionTemplates?.length ?? 0,
      quickActions: settings.assistant?.quickActions?.length ?? 0,
    };
  };
  /** The last errors for Settings, Logs (#524), redacted with the same private details as the report. */
  const errorList = () =>
    daemonErrors(diagnostics, {
      tokens: [token, ...given.registry.hookTokens()],
      flights: given.registry.list(),
      missions: missionList(services),
      phones: services.phone.state().devices,
    });
  const full: Services = {
    ...services,
    report,
    errorLog: diagnostics.errors,
    daemonErrors: errorList,
  };
  wirePushes(full);
  const server = http.createServer((req, res) => {
    handleHttp(req, res, token, full).catch((err: unknown) => answerFailure(res, err, req));
  });
  // Anyone on this PC can send an upgrade: only one that carries the app's token is taken.
  attachWebSocket(
    server,
    (req, pathname) =>
      pathname === '/ws' && tokensMatch(token, requestToken(req.headers, req.url)) ? {} : null,
    full,
  );
  // The phone listener is a server of its own, up only while device access is on; it goes when
  // this one closes.
  const phoneListener = servePhone(full.phone, full, given.phoneUiDir ?? null);
  server.on('close', () => {
    void phoneListener.dispose();
    services.repeat.dispose();
  });
  return server;
}

/**
 * Each flight's activity record (#517): its hooks and its permissions' outcomes are appended, and
 * its record goes when it is closed. Records left by earlier runs go once they are old.
 */
function wireFlightRecords(
  services: Pick<Services, 'registry' | 'permissions' | 'flightRecords'>,
): void {
  const { registry, permissions, flightRecords } = services;
  registry.onHook((flightId, payload) => {
    const flight = registry.find(flightId);
    if (flight && !flight.exit && !flight.signIn) flightRecords.hook(flight, payload);
  });
  permissions.onOutcome((o) => flightRecords.permission(o));
  permissions.onLapse((l) => registry.setLapsed(l.flightId, l));
  let known = new Set(registry.list().map((f) => f.id));
  registry.onChange(() => {
    const now = new Set(registry.list().map((f) => f.id));
    for (const id of known) if (!now.has(id)) void flightRecords.remove(id);
    known = now;
  });
  void flightRecords.prune(known);
}

/** Reports to the Assistant on the flights it prompted with report: true (#534). */
function reportsFor(
  services: Omit<Services, 'report' | 'repeat' | 'assistantReports' | 'errorLog' | 'daemonErrors'>,
  repeat: RepeatService,
): ReportBack {
  return new ReportBack({
    flights: () => services.registry.list(),
    hasDraft: (flightId) => services.registry.hasDraft(flightId),
    asksWaiting: () => services.asks.cards().length,
    repeatBusy: () => repeat.busyForNote(),
    type: (flightId, text) => services.registry.typeFor(flightId, text).sent.length > 0,
    settled: (flightId) => services.registry.promptSettled(flightId),
    appTyped: () => repeat.appTyped(),
    log: (entry) => {
      trace.info('repeat', entry.text);
      return services.assistantLog.add(entry);
    },
  });
}

/** The repeating quick action, typed through the app's own prompt path (repeat.ts). */
function repeatFor(
  services: Omit<Services, 'report' | 'repeat' | 'assistantReports' | 'errorLog' | 'daemonErrors'>,
): RepeatService {
  return new RepeatService({
    flights: () => services.registry.list(),
    missions: () => missionList(services),
    hasDraft: (flightId) => services.registry.hasDraft(flightId),
    type: (flightId, text) => services.registry.typeFor(flightId, text).sent.length > 0,
    asksWaiting: () => services.asks.cards().length,
    settings: services.settings,
    journal: services.changes,
    log: (entry) => {
      trace.info('repeat', entry.text, {}, entry.outcome ? { outcome: entry.outcome } : undefined);
      return services.assistantLog.add(entry);
    },
  });
}

/** Connected apps see the board (#691): app-looking.ts sends it, app-board.ts says what is in it. */
function wireLooking(
  services: Omit<Services, 'report' | 'repeat' | 'assistantReports' | 'errorLog' | 'daemonErrors'>,
): void {
  const { registry, apps, permissions, questions, asks } = services;
  const missions = () => missionList(services);
  const visible = (id: string) =>
    registry.list().some((f) => f.id === id && f.role !== 'assistant' && !f.signIn);
  const folders = new AppFolders(services, () => looking.changed());
  const handsOff = async () => (await services.settings.get()).assistant?.handsOff ?? [];
  const looking = new AppLooking({
    facts: async () => {
      const kept = await handsOff();
      const seen = await folders.now();
      return () => ({
        flights: registry.list(),
        marks: (id) => registry.marks(id),
        missions: missions(),
        permissions: permissions.allCards(),
        speech: (id) => permissions.speech(id),
        questions: questions.cards(),
        asks: asks.cards().map((a) => a.id),
        handsOff: kept,
        folders: seen,
        secret: apps.secret,
        now: Date.now(),
      });
    },
    revs: () => [
      registry.list(),
      [...permissions.allCards(), ...questions.cards()],
      (id) => registry.marks(id),
    ],
    last: (id) => (visible(id) ? (registry.lastMessage(id) ?? null) : null),
    show: (id) => apps.show(id !== null && visible(id) ? id : null),
  });
  const changed = () => looking.changed();
  registry.onChange(changed);
  services.missions.onChange(changed);
  permissions.onChange(changed);
  questions.onChange(changed);
  asks.onChange(changed);
  apps.front = () => looking.front;
  apps.onFront = (front) => looking.setFront(front);
  const answers = new AppAnswers(
    services,
    (app) => apps.mayAnswer(app),
    (line) => apps.log(line),
  );
  const steering = new AppSteering(
    services,
    (app) => apps.maySteer(app),
    (line) => apps.log(line),
  );
  permissions.onLapse((l) => answers.lapsed(l, (app, message) => apps.send(app, message)));
  apps.onReady = (connection) => {
    const asked = looking.ready(connection);
    return (message) => {
      if (message.type === 'answer') void answers.answer(connection, message);
      else if (message.type === 'steer') void steering.steer(connection, message);
      else asked(message);
    };
  };
  apps.onGone = (app) => looking.gone(app);
}

/** The change journal looks at the board whenever flights, missions, cards, or asks change. */
function wireChanges(services: Omit<Services, 'report' | 'errorLog' | 'daemonErrors'>): void {
  const look = () =>
    services.changes.observe({
      flights: services.registry.list(),
      missions: missionList(services),
      cards: services.permissions.waitingIds(),
      asks: services.asks.cards().map((a) => a.id),
    });
  services.registry.onChange(() => {
    look();
    services.repeat.flightsChanged();
    services.assistantReports.check();
  });
  // The Assistant's own hooks start and end the repeat's turn (its Limited window).
  services.registry.onHook((flightId, payload) => services.repeat.hook(flightId, payload));
  services.registry.onHook((flightId, payload) => services.work.hook(flightId, payload));
  services.missions.onChange(look);
  services.permissions.onChange(look);
  services.asks.onChange(look);
  look();
}

/** What every window hears of without asking: missions, cards, notes, and resume saving. */
function wirePushes(services: Services): void {
  const { registry, resume, notes, missions } = services;
  // Missions reach every window whenever one changes, or one of their flights does.
  let lastMissions = '[]';
  const pushMissions = () => {
    const list = missionList(services);
    const json = JSON.stringify(list);
    if (json === lastMissions) return;
    lastMissions = json;
    registry.announce({ type: 'missions', missions: list });
  };
  missions.onChange(pushMissions);
  missions.onLog((missionId, entry) =>
    registry.announce({ type: 'mission-log', missionId, entry }),
  );
  // Flight pushes come with every tool call of any flight: rebuild the missions only when what
  // they are made of changed.
  let lastFlightsKey = '';
  registry.onChange(() => {
    const key = missionFlightsKey(registry.list());
    if (key === lastFlightsKey) return;
    lastFlightsKey = key;
    pushMissions();
  });
  services.permissions.onChange(pushMissions);
  // So do the cards of flights in no mission (a mission flight's come with its mission).
  let lastCards = '[]';
  services.permissions.onChange(() => {
    const permissions = services.permissions.flightCards();
    const json = JSON.stringify(permissions);
    if (json === lastCards) return;
    lastCards = json;
    registry.announce({ type: 'permissions', permissions });
  });
  // A flight that ends takes its permission cards with it, and its question cards.
  registry.onChange(() => {
    for (const f of registry.list()) {
      if (!f.exit) continue;
      services.permissions.clear(f.id);
      services.questions.clear(f.id);
    }
  });
  // The plan's usage reaches every window and phone (#640).
  services.usage.onChange((usage) => registry.announce({ type: 'usage', usage }));
  // Question cards reach every window and phone (#637).
  let lastQuestions = '[]';
  services.questions.onChange(() => {
    const questions = services.questions.cards();
    const json = JSON.stringify(questions);
    if (json === lastQuestions) return;
    lastQuestions = json;
    registry.announce({ type: 'questions', questions });
  });
  // And each one's end goes to the Assistant log: who answered it, or how it ended unanswered.
  services.questions.onOutcome((card, outcome) => {
    const asked = card.questions.map((q) => q.question).join(' | ');
    const text =
      outcome.kind === 'answered'
        ? `${card.member} asked: ${asked} | Answered ${QUESTION_BY[outcome.by]}: ${Object.values(outcome.answers).join(' | ')}`
        : `${card.member} asked: ${asked}`;
    void services.assistantLog.add({
      tool: 'question',
      text,
      outcome: outcome.kind === 'answered' ? 'answered' : QUESTION_END[outcome.kind],
    });
  });
  // What the Assistant asks reaches every window, and goes when its flight has ended or left.
  let lastAsks = '[]';
  services.asks.onChange(() => {
    const asks = services.asks.cards();
    const json = JSON.stringify(asks);
    if (json === lastAsks) return;
    lastAsks = json;
    registry.announce({ type: 'assistant-asks', asks });
  });
  services.repeat.onChange(() =>
    registry.announce({ type: 'assistant-repeat', state: services.repeat.state() }),
  );
  services.recording.onChange(() =>
    registry.announce({ type: 'recording', state: services.recording.state() }),
  );
  services.assistant.onLevel(() =>
    registry.announce({ type: 'assistant-level', state: services.assistant.state() }),
  );
  registry.onChange(() => {
    const assistant = registry.list().find((f) => f.role === 'assistant');
    if ((!assistant || assistant.exit) && services.asks.cards().length > 0) services.asks.clear();
  });
  // Board notes reach the user too, not only the members.
  notes.onPost((constellationId, list) =>
    registry.announce({ type: 'board-notes', constellationId, notes: list }),
  );
  resume.onSaved(() => registry.announce({ type: 'resume-unsaved', unsaved: false }));
  // The count of daemon errors in the flight list's foot (#524), at most once a second: pushed
  // after a pause, never from inside console.error, so a push that logs cannot call itself.
  let errorsPush: ReturnType<typeof setTimeout> | null = null;
  let lastUnseen = services.errorLog.unseen();
  services.errorLog.onChange(() => {
    errorsPush ??= setTimeout(() => {
      errorsPush = null;
      const unseen = services.errorLog.unseen();
      if (unseen === lastUnseen) return;
      lastUnseen = unseen;
      registry.announce({ type: 'daemon-errors', unseen });
    }, 1000);
    errorsPush.unref?.();
  });
}

/**
 * Routes with an id in their path, tried in order: the first that takes the request answers it.
 * A path that fits two patterns must have the narrower one first.
 */
const ROUTES: Route[] = [
  ...MISSION_ROUTES,
  ...GIT_ROUTES,
  ...FLIGHT_ROUTES,
  ...APP_ROUTES,
  ...APPS_ROUTES,
  ...PHONE_ROUTES,
];

/**
 * The routes with a fixed path, by path and then method. A path here asked with another method is
 * a 405, worked out from this table, so a new route cannot be left out of it (#327).
 */
const FIXED_ROUTES: Record<string, FixedRoute> = {
  ...FLIGHT_PATHS,
  ...MISSION_PATHS,
  ...GIT_PATHS,
  ...APP_PATHS,
  ...APPS_PATHS,
  ...PHONE_PATHS,
};

async function handleHttp(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  token: string,
  services: Services,
): Promise<void> {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS).end();
    return;
  }
  const presented = requestToken(req.headers, undefined);
  const { pathname, searchParams } = new URL(req.url ?? '/', 'http://127.0.0.1');
  const call: Call = { req, res, services, searchParams };
  // Noted while it runs, so a stall can say what was going on (#549).
  res.once('close', busy.begin(routeLabel(req.method, pathname), res));
  traceRequest(
    req,
    res,
    pathname,
    presented === null ? 'none' : tokensMatch(token, presented) ? 'app' : 'other',
  );
  // The routes a flight's own hook token opens come first; the rest need the app's token.
  const hookMatch = /^\/hooks\/([^/]+)$/.exec(pathname);
  if (hookMatch && req.method === 'POST') {
    await handleHook(call, hookMatch, token, presented);
    return;
  }
  const statusLineMatch = /^\/status-line\/([^/]+)$/.exec(pathname);
  if (statusLineMatch && req.method === 'POST') {
    await handleStatusLine(
      req,
      res,
      call.services,
      decodeURIComponent(statusLineMatch[1] as string),
      presented,
    );
    return;
  }
  const mcpMatch = /^\/mcp\/([^/]+)$/.exec(pathname);
  if (mcpMatch) {
    await handleBoard(call, mcpMatch, presented);
    return;
  }
  if (!tokensMatch(token, presented)) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }
  await routeApi(call, pathname);
}

/**
 * The app's API, for a request that has already shown it may use it: the app's own token here,
 * or a paired phone's token and an allowed route at the phone listener (phone-server.ts).
 */
export async function routeApi(call: Call, pathname: string): Promise<void> {
  for (const route of ROUTES) {
    const match = route.pattern.exec(pathname);
    if (match && route.takes(call.req.method, match)) {
      await route.handle(call, match);
      return;
    }
  }
  await handleFixedRoute(call, pathname);
}

let requests = 0;
/** Posts that say nothing the trace does not hold already: a hook has its own line (#708). */
const ROUTINE = /^\/(hooks|status-line)\/|^\/trace$/;
/** How long an answer took to be worth a line whatever was asked. */
const SLOW_MS = 1000;
/** A request with no answer after this long gets a line, in case it never gets one. */
const UNANSWERED_MS = 30_000;
/**
 * One request in the trace (debug), in one line once it is answered (#708): its method, path, which
 * token opened it (never the token), its status, and its time. Ids in the path are kept; query
 * values are not. The routine posts are left out unless they failed or were slow, or the level is
 * Trace. One not answered yet is said after UNANSWERED_MS, and one never answered when it closes.
 */
export function traceRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  auth: string,
): void {
  if (!trace.on('debug')) return;
  const reqId = `r${++requests}`;
  const started = Date.now();
  const line = (event: string, status?: number) =>
    trace.debug('http', event, { reqId }, () => ({
      method: req.method,
      path: pathname,
      auth,
      ...(status === undefined ? {} : { status }),
      ms: Date.now() - started,
    }));
  const waiting = setTimeout(() => line('not answered yet'), UNANSWERED_MS);
  waiting.unref();
  res.once('close', () => {
    clearTimeout(waiting);
    if (!res.writableFinished) return line('never answered');
    const quiet = ROUTINE.test(pathname) && !trace.on('trace');
    if (quiet && res.statusCode < 400 && Date.now() - started < SLOW_MS) return;
    line('answer', res.statusCode);
  });
}

/** Answer a request that failed in a handler: a refusal with its own status, or a 500. */
export function answerFailure(
  res: http.ServerResponse,
  err: unknown,
  req?: http.IncomingMessage,
): void {
  // A request the daemon refuses says why, with its own status, from any route (#327).
  if (err instanceof RequestError) {
    // Not the request's mistake: one of the daemon's own git writes failed, such as a launch's
    // `git worktree add`. Kept in daemon.log, with the command and how it ended (#462).
    if (err instanceof GitError && err.run && isGitWrite(err.run.args)) {
      const where = req ? `${req.method} ${(req.url ?? '').split('?')[0]}` : 'a request';
      console.warn(
        `daemon: ${where} failed: git ${err.run.args.join(' ')} ended with ${err.run.code ?? 'no code'}: ${err.message}`,
      );
    }
    sendJson(res, err.status, { error: err.message });
    return;
  }
  // A target that is not a URL ("//"), or an id that cannot be decoded ("%zz"), is the
  // request's mistake, not the daemon's.
  const badPath =
    err instanceof URIError || (err as NodeJS.ErrnoException)?.code === 'ERR_INVALID_URL';
  // A failure of the daemon's own is logged, as the WebSocket's are, so daemon.log and Copy
  // diagnostics have its stack (#356). The path only: a query can carry a folder or a token.
  if (!badPath) {
    const where = req ? `${req.method} ${(req.url ?? '').split('?')[0]}` : 'a request';
    console.error(`daemon: ${where} failed:`, err);
  }
  // The detail is in daemon.log; the board gets a sentence, not the daemon's own message (#655).
  sendJson(res, badPath ? 400 : 500, {
    error: badPath
      ? 'That request names something that cannot be read.'
      : 'FlightDirector could not do that because of a problem of its own. daemon.log (Settings, Logs) has the details.',
  });
}

/** The fixed paths, each with the methods it takes, for tests. */
export const FIXED_ROUTE_METHODS: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  Object.entries(FIXED_ROUTES).map(([p, methods]) => [p, Object.keys(methods)]),
);

/** A request to a fixed path: its handler, a 405 for a method the path does not take, or a 404. */
async function handleFixedRoute(call: Call, pathname: string): Promise<void> {
  const route = Object.hasOwn(FIXED_ROUTES, pathname) ? FIXED_ROUTES[pathname] : undefined;
  if (!route) {
    sendJson(call.res, 404, { error: 'not found' });
    return;
  }
  const handler = Object.hasOwn(route, call.req.method ?? '')
    ? route[call.req.method ?? '']
    : undefined;
  if (!handler) {
    call.res.setHeader('Allow', Object.keys(route).join(', '));
    sendJson(call.res, 405, { error: 'method not allowed' });
    return;
  }
  await handler(call);
}

export type { DaemonServices } from './routes/types.js';
