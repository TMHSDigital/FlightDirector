import {
  ActivityFeed,
  type ActivityShow,
  ActsLogLine,
  AppsState,
  AssistantLogEntry,
  type AssistantRepeat,
  BranchList,
  type CloneRequest,
  CloneStatus,
  type ContinueRequest,
  type CreateFlightRequest,
  CreateMissionRequest,
  CreateMissionResponse,
  DaemonConnection,
  DaemonErrors,
  DaemonLogTail,
  Diagnostics,
  DiffResponse,
  type DiffSpec,
  DirListing,
  ErrorResponse,
  errorText,
  FileChangeList,
  FileHits,
  FileNames,
  FileRead,
  FlightDid,
  FlightInfo,
  FlightList,
  type FlightRecord,
  FlightRecordList,
  type FlightTemplate,
  ForgetMissionRequest,
  ForgetMissionResponse,
  GitHubRepoList,
  GitSummaryResponse,
  HandoffDraft,
  type HandoffRequest,
  IssueList,
  LaunchesState,
  LaunchWorktree,
  LayoutsState,
  MissionInfo,
  MissionLogEntry,
  type MissionPlan,
  MOVED_HERE,
  MoveDraft,
  type MovedBackRequest,
  MovedBackStatus,
  MovedLook,
  MovedNotice,
  type MovedOpenRequest,
  MovedStatus,
  type MoveRequest,
  MoveStatus,
  type PageError,
  type PastConversation,
  PauseMissionRequest,
  type PermissionAnswer,
  PhoneState,
  Preflight,
  type PromptFlightsRequest,
  PromptFlightsResponse,
  PrResponse,
  type QuestionAnswer,
  type RecentFolder,
  RecentFolderList,
  RecordingState,
  RepeatState,
  RepoDefaults,
  RepoDefaultsList,
  RepoDefaultsState,
  RepoMissionDefaults,
  type SaveFileRequest,
  SaveFileResponse,
  type SearchHit,
  SearchHits,
  Settings,
  type TraceQuery,
  TracesDeleted,
  TraceView,
  type WindowTraceEvent,
  WorktreeChanges,
} from '@fd/shared';
import type { GitApi } from './GitPanel';
import { unexplained } from './httpError';
import { forgetPhone } from './phone';

/** A phone's token was refused: forget it and show the pairing screen, once. */
let removed = false;
function phoneRemoved(): void {
  if (removed) return;
  removed = true;
  forgetPhone();
  window.location.replace(`${window.location.pathname}#removed`);
  window.location.reload();
}

export async function getConnection(): Promise<DaemonConnection> {
  return DaemonConnection.parse(await window.fd.getConnection());
}

/** How long the page waits for most answers: well past the daemon's own git and gh limits. */
export const REQUEST_TIMEOUT_MS = 60_000;
/**
 * Starting a flight or a mission, removing a worktree, or abandoning a mission (which answers once
 * its worktrees are removed): git may write a whole checkout.
 */
export const SLOW_REQUEST_TIMEOUT_MS = 330_000;

/** How long to wait for an answer to this request (#620). */
export function requestTimeout(method: string, path: string): number {
  const route = path.split('?')[0] ?? path;
  const slow =
    (method === 'POST' &&
      (['/flights', '/missions', '/worktrees/remove'].includes(route) ||
        /^\/missions\/[^/]+\/abandon$/.test(route))) ||
    route.endsWith('/worktree');
  return slow ? SLOW_REQUEST_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
}

/**
 * One daemon request: the response body, for the caller to validate. A failure status throws its
 * error message, except the statuses in `answers`, whose bodies are answers too (a save refused
 * because the file changed, a worktree kept for its uncommitted changes).
 */
async function request(
  conn: DaemonConnection,
  method: string,
  path: string,
  body?: unknown,
  answers: readonly number[] = [],
  keepalive = false,
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${conn.origin ?? `http://127.0.0.1:${conn.port}`}${path}`, {
      method,
      keepalive,
      headers: { Authorization: `Bearer ${conn.token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(requestTimeout(method, path)),
    });
  } catch (err) {
    // A connection that stalled: said, instead of a load or a button that waits for ever (#620).
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw new Error('FlightDirector did not answer in time. Try again.');
    }
    throw err;
  }
  const json: unknown = await res.json().catch(() => ({}));
  // A phone whose token opens nothing has been removed at the PC: back to its pairing screen.
  if (res.status === 401 && conn.origin) phoneRemoved();
  if (!res.ok && !answers.includes(res.status)) {
    throw new Error(ErrorResponse.safeParse(json).data?.error ?? unexplained(res.status));
  }
  return json;
}

/** A picture of a flight's files (#644), as its bytes; a failure throws the daemon's message. */
async function requestImage(conn: DaemonConnection, path: string): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(`${conn.origin ?? `http://127.0.0.1:${conn.port}`}${path}`, {
      headers: { Authorization: `Bearer ${conn.token}` },
      signal: AbortSignal.timeout(requestTimeout('GET', path)),
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw new Error('FlightDirector did not answer in time. Try again.');
    }
    throw err;
  }
  if (res.status === 401 && conn.origin) phoneRemoved();
  if (!res.ok) {
    const json: unknown = await res.json().catch(() => ({}));
    throw new Error(ErrorResponse.safeParse(json).data?.error ?? unexplained(res.status));
  }
  return res.blob();
}

/**
 * One live flight per dev folder: reuse the ones the daemon already has (so a reload
 * reattaches), create the rest. Returns them in dev folder order.
 */
export async function ensureDevFlights(conn: DaemonConnection): Promise<FlightInfo[]> {
  const flights = FlightList.parse(await request(conn, 'GET', '/flights'));
  return Promise.all(
    conn.devCwds.map(async (cwd) => {
      const live = flights.find((f) => f.exit === null && f.cwd === cwd);
      return live ?? FlightInfo.parse(await request(conn, 'POST', '/flights', { cwd }));
    }),
  );
}

/**
 * Ending flights: stop a running one, resume or restart an exited one in place, close (forget)
 * one. And typing one follow-up prompt into several.
 */
export interface FlightActions {
  stop(flightId: string): Promise<void>;
  /** Resolves to the new flight that replaces the exited one. */
  resume(flightId: string, moved?: boolean): Promise<FlightInfo>;
  /** Like resume, with a new conversation. */
  restart(flightId: string, moved?: boolean): Promise<FlightInfo>;
  /** A first prompt for a fresh flight on this one's work (#508). */
  handoffDraft(flightId: string): Promise<HandoffDraft>;
  /** Start that flight; in the same folder, this one is stopped first. */
  handOff(flightId: string, request: HandoffRequest): Promise<FlightInfo>;
  /** What moving this flight's work to another computer would take (#687). */
  moveDraft(flightId: string): Promise<MoveDraft>;
  /** Stop the flight and pack its work into one file. */
  move(flightId: string, request: MoveRequest): Promise<MoveStatus>;
  moveStatus(id: string): Promise<MoveStatus>;
  /** Stop packing and remove the unfinished file. */
  cancelMove(id: string): Promise<MoveStatus>;
  /** What a package from another computer holds (#688). */
  lookMoved(file: string): Promise<MovedLook>;
  /** Set it up in a new folder. */
  openMoved(request: MovedOpenRequest): Promise<MovedStatus>;
  movedStatus(id: string): Promise<MovedStatus>;
  /** Stop setting it up and remove its folder. */
  cancelMoved(id: string): Promise<MovedStatus>;
  /** Bring it back into a project that is there (#690): see MovedApi. */
  bringBack(request: MovedBackRequest): Promise<MovedBackStatus>;
  /** What a start did with a switch to moved work that was cut off, or null. */
  movedNotice(): Promise<string | null>;
  movedNoticeSeen(): Promise<void>;
  backStatus(id: string): Promise<MovedBackStatus>;
  backAgain(id: string): Promise<MovedBackStatus>;
  backSwitch(id: string, state: string): Promise<MovedBackStatus>;
  closeBack(id: string): Promise<MovedBackStatus>;
  /** Start a flight in it, with the handoff text the user read as its first prompt. */
  startMoved(cwd: string, prompt: string): Promise<FlightInfo>;
  close(flightId: string): Promise<void>;
  /**
   * Type one prompt into each of these flights that waits for its next prompt; the rest are
   * skipped. With `hold`, a flight that cannot take it now gets it when its turn ends (#344).
   */
  prompt(flightIds: string[], prompt: string, hold?: boolean): Promise<PromptFlightsResponse>;
  /** Cancel the prompt queued for a flight's turn end. */
  cancelQueued(flightId: string): Promise<void>;
  /** End an idle flight's Claude Code to free its memory; it wakes when opened or prompted (#641). */
  sleep(flightId: string): Promise<void>;
  /** Forget one of a flight's "Allow like this" answers, or with null all of them (#609). */
  forgetRemembered(flightId: string, id: string | null): Promise<void>;
  /** Type "continue" into a flight at `at` (a usage limit, #363), or cancel that with null. */
  continueAt(flightId: string, at: number | null): Promise<void>;
  /**
   * Approve a mission's proposed plan, so its Director can start the members. `plan` is the plan
   * the user read: the daemon refuses if the Director has replaced it since.
   */
  approvePlan(missionId: string, plan: MissionPlan): Promise<void>;
  /** Tell a mission's Director what to change in its plan. */
  changePlan(missionId: string, text: string): Promise<void>;
  /** Abandon a mission that has not landed: its flights stop and its worktrees are removed. */
  abandonMission(missionId: string): Promise<void>;
  /**
   * Remove a mission that has ended from history, and delete its log (#444). The daemon refuses
   * one still running.
   */
  forgetMission(missionId: string): Promise<void>;
  /**
   * Pause a mission that is not over (#510), or resume it: while paused its Director starts,
   * steers, and lands nothing, and its notes wait. Not on the phone.
   */
  pauseMission(missionId: string, paused: boolean): Promise<void>;
  /** Answer a permission a mission's flight is waiting on. Only the user does this. */
  answerPermission(missionId: string, cardId: string, answer: PermissionAnswer): Promise<void>;
  /** Answer a permission a flight in no mission is waiting on. Only the user does this. */
  answerFlightPermission(cardId: string, answer: PermissionAnswer): Promise<void>;
  /** Answer a question card (#637) with the options picked, or text of the user's own. */
  answerQuestion(cardId: string, answer: QuestionAnswer): Promise<void>;
  /** Lines with this text in any flight's terminal, newest first (#331). */
  search(query: string): Promise<SearchHit[]>;
  /** The sign-in flight (docs/SPEC.md, Signing in): the one running, or a new one. */
  signIn(): Promise<FlightInfo>;
  /** Start the Assistant (docs/SPEC.md, Assistant): the one running, or a new one in its place. */
  startAssistant(): Promise<FlightInfo>;
  /** Stop what the Assistant is doing now; its session goes on (#694). */
  interruptAssistant(): Promise<void>;
  /** Stop the Assistant and start it again, so its start settings apply now (#637). */
  restartAssistant(): Promise<FlightInfo>;
  /** Answer one of the Assistant's asks. Only the user does this. */
  answerAssistantAsk(askId: string, allow: boolean): Promise<void>;
  /**
   * Set the Assistant's level. Only the user does this: from the confirm in Settings, or the note
   * after a restart.
   */
  setAssistantLevel(level: 'limited' | 'full'): Promise<void>;
  /** The newest lines of the Assistant log that match the query (#442), oldest first. */
  assistantLog(query?: {
    before?: number;
    tools?: readonly string[];
    outcome?: string;
  }): Promise<AssistantLogEntry[]>;
  /** What happened across the board (#506), newest first. */
  activity(show: ActivityShow, limit: number): Promise<ActivityFeed>;
  /** A flight's last commands and edits (#770). */
  did(flightId: string): Promise<FlightDid>;
  /** Device access, for Settings, Devices. */
  phone: PhoneApi;
  /** Connected apps, for Settings. */
  apps: AppsApi;
  /** The repeating quick action. */
  repeat: RepeatApi;
}

/** Device access, as Settings, Devices drives it (docs/SPEC.md, Device access). */
export interface PhoneApi {
  get(): Promise<PhoneState>;
  setEnabled(enabled: boolean): Promise<PhoneState>;
  /** Start a pairing: the state then carries its code, for the QR. */
  startPairing(): Promise<PhoneState>;
  cancelPairing(): Promise<PhoneState>;
  /** The user's answer to the phone that gave the code. */
  confirm(allow: boolean): Promise<PhoneState>;
  remove(id: string): Promise<PhoneState>;
  removeAll(): Promise<PhoneState>;
}

/** Connected apps (docs/SPEC.md, Connected apps; #691), for Settings. */
export interface AppsApi {
  get(): Promise<AppsState>;
  setOn(on: boolean): Promise<AppsState>;
  setLabel(label: string): Promise<AppsState>;
  startPairing(): Promise<AppsState>;
  cancelPairing(): Promise<AppsState>;
  /** The digits the app shows, typed or pasted; rejects with why they are not taken. */
  digits(digits: string): Promise<AppsState>;
  remove(id: string): Promise<AppsState>;
  /** Whether that app may answer cards by voice. */
  setSwitch(id: string, what: 'answers' | 'steers', on: boolean): Promise<AppsState>;
  dismissNotice(): Promise<AppsState>;
  actsLog(): Promise<ActsLogLine[]>;
  clearActsLog(): Promise<void>;
}

export function appsApi(conn: DaemonConnection): AppsApi {
  const ask = async (method: string, path: string, body?: unknown) =>
    AppsState.parse(await request(conn, method, path, body));
  return {
    get: () => ask('GET', '/apps'),
    setOn: (on) => ask('POST', '/apps/on', { on }),
    setLabel: (label) => ask('POST', '/apps/label', { label }),
    startPairing: () => ask('POST', '/apps/pairing'),
    cancelPairing: () => ask('DELETE', '/apps/pairing'),
    digits: (digits) => ask('POST', '/apps/pairing/digits', { digits }),
    remove: (id) => ask('DELETE', `/apps/paired/${encodeURIComponent(id)}`),
    setSwitch: (id, what, on) =>
      ask('POST', `/apps/paired/${encodeURIComponent(id)}/${what}`, { on }),
    dismissNotice: () => ask('DELETE', '/apps/notice'),
    clearActsLog: async () => {
      await request(conn, 'DELETE', '/apps/acts/log');
    },
    actsLog: async () => ActsLogLine.array().parse(await request(conn, 'GET', '/apps/acts/log')),
  };
}

/** The repeating quick action, as the user sets it (docs/SPEC.md, Assistant, Autopilot). */
export interface RepeatApi {
  set(repeat: AssistantRepeat): Promise<RepeatState>;
  stop(): Promise<RepeatState>;
  /** The user's answer after a restart: keep the saved repeat, or stop it. */
  confirm(keep: boolean): Promise<RepeatState>;
  resume(): Promise<RepeatState>;
}

export function repeatApi(conn: DaemonConnection): RepeatApi {
  const ask = async (method: string, path: string, body?: unknown) =>
    RepeatState.parse(await request(conn, method, path, body));
  return {
    set: (repeat) => ask('POST', '/assistant/repeat', repeat),
    stop: () => ask('DELETE', '/assistant/repeat'),
    confirm: (keep) => ask('POST', '/assistant/repeat/confirm', { keep }),
    resume: () => ask('POST', '/assistant/repeat/resume'),
  };
}

export function phoneApi(conn: DaemonConnection): PhoneApi {
  const ask = async (method: string, path: string, body?: unknown) =>
    PhoneState.parse(await request(conn, method, path, body));
  return {
    get: () => ask('GET', '/phone'),
    setEnabled: (enabled) => ask('POST', '/phone/enabled', { enabled }),
    startPairing: () => ask('POST', '/phone/pairing'),
    cancelPairing: () => ask('DELETE', '/phone/pairing'),
    confirm: (allow) => ask('POST', '/phone/pairing/confirm', { allow }),
    remove: (id) => ask('DELETE', `/phone/devices/${encodeURIComponent(id)}`),
    removeAll: () => ask('DELETE', '/phone/devices'),
  };
}

export function flightActions(conn: DaemonConnection): FlightActions {
  const path = (id: string) => `/flights/${encodeURIComponent(id)}`;
  return {
    search: async (query) =>
      SearchHits.parse(await request(conn, 'GET', `/search?q=${encodeURIComponent(query)}`)),
    stop: async (id) => {
      await request(conn, 'POST', `${path(id)}/stop`);
    },
    resume: async (id, moved) =>
      FlightInfo.parse(await request(conn, 'POST', `${path(id)}/resume${agreed(moved)}`)),
    restart: async (id, moved) =>
      FlightInfo.parse(await request(conn, 'POST', `${path(id)}/restart${agreed(moved)}`)),
    handoffDraft: async (id) =>
      HandoffDraft.parse(await request(conn, 'GET', `${path(id)}/handoff`)),
    handOff: async (id, body) =>
      FlightInfo.parse(await request(conn, 'POST', `${path(id)}/handoff`, body)),
    moveDraft: async (id) => MoveDraft.parse(await request(conn, 'GET', `${path(id)}/move`)),
    move: async (id, body) =>
      MoveStatus.parse(await request(conn, 'POST', `${path(id)}/move`, body)),
    moveStatus: async (id) =>
      MoveStatus.parse(await request(conn, 'GET', `/move/${encodeURIComponent(id)}`)),
    cancelMove: async (id) =>
      MoveStatus.parse(await request(conn, 'DELETE', `/move/${encodeURIComponent(id)}`)),
    lookMoved: async (file) =>
      MovedLook.parse(await request(conn, 'POST', '/moved/look', { file })),
    openMoved: async (body) => MovedStatus.parse(await request(conn, 'POST', '/moved/open', body)),
    movedStatus: async (id) =>
      MovedStatus.parse(await request(conn, 'GET', `/moved/open/${encodeURIComponent(id)}`)),
    cancelMoved: async (id) =>
      MovedStatus.parse(await request(conn, 'DELETE', `/moved/open/${encodeURIComponent(id)}`)),
    movedNotice: async () => MovedNotice.parse(await request(conn, 'GET', '/moved/notice')).text,
    movedNoticeSeen: async () => {
      await request(conn, 'DELETE', '/moved/notice');
    },
    bringBack: async (body) =>
      MovedBackStatus.parse(await request(conn, 'POST', '/moved/back', body)),
    backStatus: async (id) => MovedBackStatus.parse(await request(conn, 'GET', backPath(id))),
    backAgain: async (id) =>
      MovedBackStatus.parse(await request(conn, 'POST', `${backPath(id)}/again`)),
    backSwitch: async (id, state) =>
      MovedBackStatus.parse(await request(conn, 'POST', `${backPath(id)}/switch`, { state })),
    closeBack: async (id) => MovedBackStatus.parse(await request(conn, 'DELETE', backPath(id))),
    startMoved: async (cwd, prompt) =>
      FlightInfo.parse(
        await request(conn, 'POST', '/flights', { cwd, prompt } satisfies CreateFlightRequest),
      ),
    signIn: async () => FlightInfo.parse(await request(conn, 'POST', '/sign-in')),
    startAssistant: async () => FlightInfo.parse(await request(conn, 'POST', '/assistant/start')),
    interruptAssistant: async () => {
      await request(conn, 'POST', '/assistant/interrupt');
    },
    restartAssistant: async () =>
      FlightInfo.parse(await request(conn, 'POST', '/assistant/restart')),
    setAssistantLevel: async (level) => {
      await request(conn, 'POST', '/assistant/level', { level });
    },
    assistantLog: async (query = {}) => {
      const params = new URLSearchParams();
      if (query.before !== undefined) params.set('before', String(query.before));
      if (query.tools?.length) params.set('tools', query.tools.join(','));
      if (query.outcome) params.set('outcome', query.outcome);
      const search = params.toString();
      return AssistantLogEntry.array().parse(
        await request(conn, 'GET', `/assistant/log${search ? `?${search}` : ''}`),
      );
    },
    activity: async (show, limit) =>
      ActivityFeed.parse(await request(conn, 'GET', `/activity?show=${show}&limit=${limit}`)),
    did: async (id) => FlightDid.parse(await request(conn, 'GET', `${path(id)}/did`)),
    phone: phoneApi(conn),
    apps: appsApi(conn),
    repeat: repeatApi(conn),
    answerAssistantAsk: async (askId, allow) => {
      await request(conn, 'POST', `/assistant/asks/${encodeURIComponent(askId)}`, { allow });
    },
    // Sent after its time for Undo, which may be as the page goes: keepalive lets it finish then.
    close: async (id) => {
      await request(conn, 'DELETE', path(id), undefined, [], true);
    },
    approvePlan: async (id, plan) => {
      await request(conn, 'POST', `/missions/${encodeURIComponent(id)}/approve`, { plan });
    },
    changePlan: async (id, text) => {
      await request(conn, 'POST', `/missions/${encodeURIComponent(id)}/change`, { text });
    },
    abandonMission: async (id) => {
      await request(conn, 'POST', `/missions/${encodeURIComponent(id)}/abandon`);
    },
    forgetMission: async (missionId) => {
      const { id } = ForgetMissionRequest.parse({ id: missionId });
      ForgetMissionResponse.parse(await request(conn, 'POST', `/missions/${id}/forget`));
    },
    pauseMission: async (missionId, paused) => {
      const { id } = PauseMissionRequest.parse({ id: missionId });
      MissionInfo.parse(
        await request(conn, 'POST', `/missions/${id}/${paused ? 'pause' : 'resume'}`),
      );
    },
    answerPermission: async (id, cardId, answer) => {
      await request(
        conn,
        'POST',
        `/missions/${encodeURIComponent(id)}/permissions/${encodeURIComponent(cardId)}`,
        answer,
      );
    },
    answerQuestion: async (cardId, answer) => {
      await request(conn, 'POST', `/questions/${encodeURIComponent(cardId)}`, answer);
    },
    answerFlightPermission: async (cardId, answer) => {
      await request(conn, 'POST', `/permissions/${encodeURIComponent(cardId)}`, answer);
    },
    prompt: async (flightIds, prompt, hold) =>
      PromptFlightsResponse.parse(
        await request(conn, 'POST', '/prompt', {
          flightIds,
          prompt,
          ...(hold ? { hold: true as const } : {}),
        } satisfies PromptFlightsRequest),
      ),
    continueAt: async (flightId, at) => {
      const route = `/flights/${encodeURIComponent(flightId)}/continue`;
      if (at === null) await request(conn, 'DELETE', route);
      else await request(conn, 'POST', route, { at } satisfies ContinueRequest);
    },
    sleep: async (flightId) => {
      await request(conn, 'POST', `/flights/${encodeURIComponent(flightId)}/sleep`);
    },
    cancelQueued: async (flightId) => {
      await request(conn, 'DELETE', `/flights/${encodeURIComponent(flightId)}/queued`);
    },
    forgetRemembered: async (flightId, id) => {
      const all = `/flights/${encodeURIComponent(flightId)}/remembered`;
      await request(conn, 'DELETE', id === null ? all : `${all}/${encodeURIComponent(id)}`);
    },
  };
}

export interface LaunchResult {
  started: FlightInfo[];
  failed: { name: string; error: string }[];
}

/** Saved launches, and starting flights from templates (docs/SPEC.md, Launches). */
/** A flight to start: a launch's row, or one that continues a past conversation (#645). */
export type FlightStart = FlightTemplate & { conversation?: PastConversation };

export interface LaunchApi {
  get(): Promise<LaunchesState>;
  put(state: LaunchesState): Promise<void>;
  /** Folders from a multi-folder picker; empty if cancelled. */
  pickFolders(): Promise<string[]>;
  /**
   * Start one flight per template, in order. One failure (a worktree folder in the way, a folder
   * gone) does not stop the rest; it is reported by flight name.
   */
  start(templates: readonly FlightStart[]): Promise<LaunchResult>;
  /**
   * Remove an exited flight's worktree. Without `force`, resolves to the number of files with
   * uncommitted changes when there are any (and removes nothing); 0 means it was removed.
   */
  removeWorktree(flightId: string, force: boolean): Promise<number>;
  /** Launch worktrees on disk, including ones left by closed flights. */
  worktrees(): Promise<LaunchWorktree[]>;
  /** Remove a listed launch worktree; resolves like removeWorktree. */
  removeLaunchWorktree(worktree: LaunchWorktree, force: boolean): Promise<number>;
  /** Folders flights were started in, newest first. */
  recent(): Promise<RecentFolder[]>;
  /** Take one folder off Recent; resolves to the folders left. */
  forgetRecent(path: string): Promise<RecentFolder[]>;
  /** Start a plain flight in a folder, as + Flight does once a folder is picked. */
  startIn(cwd: string): Promise<FlightInfo>;
  /** Start a Flight Director mission: resolves to the mission and its Director flight. */
  startMission(body: CreateMissionRequest): Promise<CreateMissionResponse>;
  /** A mission's log, oldest first. */
  missionLog(missionId: string): Promise<MissionLogEntry[]>;
  /** What the last mission in this repo used, to start the next one from. */
  missionRepoDefaults(repo: string): Promise<RepoMissionDefaults>;
  /** Each repo's defaults (Settings, Repos, #511), and the other repos used, for Settings. */
  repoDefaults(): Promise<RepoDefaultsList>;
  /** Keep these defaults for the repo `repo` is in, in place of what it had. */
  setRepoDefaults(repo: string, defaults: RepoDefaults): Promise<RepoDefaultsState>;
  /** Forget a repo's defaults, by the root it was saved under. */
  removeRepoDefaults(repo: string): Promise<RepoDefaultsState>;
  /** The defaults of the repo a folder is in; none when it has none. */
  repoDefaultsFor(folder: string): Promise<RepoDefaults>;
  /** What started a mission, to start another like it (#362). */
  missionAgain(missionId: string): Promise<CreateMissionRequest>;
  /** A repo's branch names, for a worktree's Branch and From suggestions (#246). */
  branches(repo: string): Promise<string[]>;
  /** A repo's open GitHub issues, for a launch row's Issue picker (#332); none without gh. */
  issues(repo: string): Promise<IssueList['issues']>;
  /** Start cloning a repository into a new folder (#102). */
  clone(request: CloneRequest): Promise<CloneStatus>;
  /** A clone's progress. */
  cloneStatus(id: string): Promise<CloneStatus>;
  /** Stop a clone and remove its folder. */
  cancelClone(id: string): Promise<CloneStatus>;
  /** The user's GitHub repositories, through gh, for Clone's list. */
  githubRepos(): Promise<GitHubRepoList>;
  /**
   * The daemon's report for a bug report, with private details already removed; with
   * `recording`, its trace is the last recording's (#521).
   */
  diagnostics(recording?: boolean): Promise<string>;
  /** Record a bug (#521): Debug for `minutes`, then back to the user's setting. */
  record(minutes?: number): Promise<RecordingState>;
  /** The detailed trace and the end of daemon.log, to read in Settings, Logs (#520). */
  trace(query: TraceQuery): Promise<TraceView>;
  daemonLog(): Promise<DaemonLogTail>;
  /** Delete traces (#622): every trace file; how many went. */
  deleteTraces(): Promise<number>;
  stopRecording(): Promise<RecordingState>;
  /** The daemon's last errors, redacted, now marked seen (#524). */
  seenDaemonErrors(): Promise<DaemonErrors>;
}

export function launchApi(conn: DaemonConnection): LaunchApi {
  return {
    get: async () => LaunchesState.parse(await request(conn, 'GET', '/launches')),
    put: async (state) => {
      await request(conn, 'PUT', '/launches', state);
    },
    pickFolders: async () => {
      const picked = await window.fd.pickFolders();
      if (!Array.isArray(picked) || !picked.every((p) => typeof p === 'string')) {
        throw new Error(
          'The folder picker gave back folders FlightDirector cannot use. Pick them again.',
        );
      }
      return picked;
    },
    start: async (templates) => {
      const result: LaunchResult = { started: [], failed: [] };
      for (const t of templates) {
        const body: CreateFlightRequest = {
          cwd: t.repoPath,
          name: t.name,
          ...(t.prompt ? { prompt: t.prompt } : {}),
          ...(t.color ? { color: t.color } : {}),
          ...(t.claudeArgs?.length ? { args: t.claudeArgs } : {}),
          ...(t.worktree ? { worktree: t.worktree } : {}),
          ...(t.conversation ? { conversation: t.conversation } : {}),
        };
        try {
          result.started.push(FlightInfo.parse(await request(conn, 'POST', '/flights', body)));
        } catch (err) {
          result.failed.push({
            name: t.name,
            error: errorText(err),
          });
        }
      }
      return result;
    },
    removeWorktree: async (flightId, force) =>
      removal(
        await request(
          conn,
          'DELETE',
          `/flights/${encodeURIComponent(flightId)}/worktree${force ? '?force=1' : ''}`,
          undefined,
          [409],
        ),
      ),
    worktrees: async () => LaunchWorktree.array().parse(await request(conn, 'GET', '/worktrees')),
    removeLaunchWorktree: async ({ repo, path }, force) =>
      removal(await request(conn, 'POST', '/worktrees/remove', { repo, path, force }, [409])),
    recent: async () => RecentFolderList.parse(await request(conn, 'GET', '/recent')),
    forgetRecent: async (path) =>
      RecentFolderList.parse(
        await request(conn, 'DELETE', `/recent?path=${encodeURIComponent(path)}`),
      ),
    startIn: (cwd) => startFlight(conn, cwd),
    startMission: async (body) =>
      CreateMissionResponse.parse(await request(conn, 'POST', '/missions', body)),
    missionAgain: async (id) =>
      CreateMissionRequest.parse(
        await request(conn, 'GET', `/missions/${encodeURIComponent(id)}/request`),
      ),
    missionRepoDefaults: async (repo) =>
      RepoMissionDefaults.parse(
        await request(conn, 'GET', `/missions/repo-defaults?repo=${encodeURIComponent(repo)}`),
      ),
    repoDefaults: async () => RepoDefaultsList.parse(await request(conn, 'GET', '/repo-defaults')),
    setRepoDefaults: async (repo, defaults) =>
      RepoDefaultsState.parse(await request(conn, 'PUT', '/repo-defaults', { repo, defaults })),
    removeRepoDefaults: async (repo) =>
      RepoDefaultsState.parse(
        await request(conn, 'DELETE', `/repo-defaults?repo=${encodeURIComponent(repo)}`),
      ),
    repoDefaultsFor: async (folder) =>
      RepoDefaults.parse(
        await request(conn, 'GET', `/repo-defaults/for?folder=${encodeURIComponent(folder)}`),
      ),
    branches: async (repo) =>
      BranchList.parse(await request(conn, 'GET', `/git/branches?repo=${encodeURIComponent(repo)}`))
        .branches,
    issues: async (repo) =>
      IssueList.parse(await request(conn, 'GET', `/git/issues?repo=${encodeURIComponent(repo)}`))
        .issues,
    clone: async (body) => CloneStatus.parse(await request(conn, 'POST', '/clone', body)),
    cloneStatus: async (id) =>
      CloneStatus.parse(await request(conn, 'GET', `/clone/${encodeURIComponent(id)}`)),
    cancelClone: async (id) =>
      CloneStatus.parse(await request(conn, 'DELETE', `/clone/${encodeURIComponent(id)}`)),
    githubRepos: async () => GitHubRepoList.parse(await request(conn, 'GET', '/github/repos')),
    missionLog: async (id) =>
      MissionLogEntry.array().parse(
        await request(conn, 'GET', `/missions/${encodeURIComponent(id)}/log`),
      ),
    diagnostics: async (recording) =>
      Diagnostics.parse(
        await request(conn, 'GET', recording ? '/diagnostics?recording=last' : '/diagnostics'),
      ).report,
    record: async (minutes) =>
      RecordingState.parse(
        await request(conn, 'POST', '/logging/record', minutes ? { minutes } : {}),
      ),
    trace: async (query) => {
      const params = new URLSearchParams(
        Object.entries(query).map(([k, v]) => [k, String(v)]),
      ).toString();
      return TraceView.parse(
        await request(conn, 'GET', `/logs/trace${params ? `?${params}` : ''}`),
      );
    },
    daemonLog: async () => DaemonLogTail.parse(await request(conn, 'GET', '/logs/daemon')),
    deleteTraces: async () =>
      TracesDeleted.parse(await request(conn, 'DELETE', '/logs/trace')).deleted,
    stopRecording: async () =>
      RecordingState.parse(await request(conn, 'DELETE', '/logging/record')),
    seenDaemonErrors: async () =>
      DaemonErrors.parse(await request(conn, 'POST', '/diagnostics/errors/seen', {})),
  };
}

async function startFlight(
  conn: DaemonConnection,
  cwd: string,
  conversation?: PastConversation,
): Promise<FlightInfo> {
  const body: CreateFlightRequest = { cwd, ...(conversation ? { conversation } : {}) };
  return FlightInfo.parse(await request(conn, 'POST', '/flights', body));
}

/**
 * 0 when a worktree was removed, or the count of uncommitted files that kept it. Any other 409
 * (the flight is still running, for example) throws its message.
 */
function removal(body: unknown): number {
  const kept = WorktreeChanges.safeParse(body);
  if (kept.success) return kept.data.changes;
  const refused = ErrorResponse.safeParse(body);
  if (refused.success) throw new Error(refused.data.error);
  return 0;
}

/** Ask the user for a folder and start a flight there. Resolves to null if they cancel. */
export async function addFlight(
  conn: DaemonConnection,
  conversation?: PastConversation,
): Promise<FlightInfo | null> {
  const cwd = await window.fd.pickFolder();
  if (cwd === null) return null;
  if (typeof cwd !== 'string')
    throw new Error(
      'The folder picker gave back a folder FlightDirector cannot use. Pick it again.',
    );
  return startFlight(conn, cwd, conversation);
}

const backPath = (id: string) => `/moved/back/${encodeURIComponent(id)}`;
/** `moved`: the flight was moved to another computer, and the user said to go on here (#687). */
const agreed = (moved = false) => (moved ? `?${MOVED_HERE}=1` : '');

/** Flights from the previous run that can be resumed (docs/SPEC.md, Lifecycle). */
export async function getResumable(conn: DaemonConnection): Promise<FlightRecord[]> {
  return FlightRecordList.parse(await request(conn, 'GET', '/resumable'));
}

/** Start a previous flight again with `claude --resume`. */
export async function resumeFlight(
  conn: DaemonConnection,
  id: string,
  moved = false,
): Promise<FlightInfo> {
  return FlightInfo.parse(
    await request(conn, 'POST', `/resumable/${encodeURIComponent(id)}/resume${agreed(moved)}`),
  );
}

/** Forget every previous flight. */
export async function dismissResumable(conn: DaemonConnection): Promise<void> {
  await request(conn, 'DELETE', '/resumable');
}

/** Forget one previous flight; resolves to the ones still offered. */
export async function dismissOneResumable(
  conn: DaemonConnection,
  id: string,
): Promise<FlightRecord[]> {
  return FlightRecordList.parse(
    await request(conn, 'DELETE', `/resumable/${encodeURIComponent(id)}`),
  );
}

/** Read-only git queries for one flight's repo. */
export function gitApi(conn: DaemonConnection): GitApi {
  const base = (flightId: string) => `/flights/${encodeURIComponent(flightId)}/git`;
  return {
    summary: async (flightId) =>
      GitSummaryResponse.parse(await request(conn, 'GET', base(flightId))),
    diff: async (flightId, spec: DiffSpec) =>
      DiffResponse.parse(await request(conn, 'POST', `${base(flightId)}/diff`, spec)),
    pr: async (flightId) => PrResponse.parse(await request(conn, 'GET', `${base(flightId)}/pr`)),
    commitFiles: async (flightId, sha) =>
      FileChangeList.parse(
        await request(conn, 'GET', `${base(flightId)}/commits/${encodeURIComponent(sha)}/files`),
      ),
    listDir: async (flightId, path) =>
      DirListing.parse(
        await request(
          conn,
          'GET',
          `/flights/${encodeURIComponent(flightId)}/files?path=${encodeURIComponent(path)}`,
        ),
      ),
    findInFiles: async (flightId, query, matchCase) =>
      FileHits.parse(
        await request(
          conn,
          'GET',
          `/flights/${encodeURIComponent(flightId)}/find?q=${encodeURIComponent(query)}${matchCase ? '&case=1' : ''}`,
        ),
      ),
    fileNames: async (flightId) =>
      FileNames.parse(
        await request(conn, 'GET', `/flights/${encodeURIComponent(flightId)}/filenames`),
      ),
    readFile: async (flightId, path, known) =>
      FileRead.parse(
        await request(
          conn,
          'GET',
          `/flights/${encodeURIComponent(flightId)}/file?path=${encodeURIComponent(path)}${
            known ? `&known=${encodeURIComponent(known)}` : ''
          }`,
        ),
      ),
    readImage: (flightId, path) =>
      requestImage(
        conn,
        `/flights/${encodeURIComponent(flightId)}/image?path=${encodeURIComponent(path)}`,
      ),
    saveFile: async (flightId, path, text, baseHash) =>
      SaveFileResponse.parse(
        await request(
          conn,
          'PUT',
          `/flights/${encodeURIComponent(flightId)}/file?path=${encodeURIComponent(path)}`,
          { text, baseHash } satisfies SaveFileRequest,
          // 409 is an answer (the file changed on disk), not a failure.
          [409],
        ),
      ),
  };
}

/** The programs the daemon did not find when it started. */
export async function getPreflight(conn: DaemonConnection): Promise<Preflight> {
  return Preflight.parse(await request(conn, 'GET', '/preflight'));
}

export async function getSettings(conn: DaemonConnection): Promise<Settings> {
  return Settings.parse(await request(conn, 'GET', '/settings'));
}

export async function putSettings(conn: DaemonConnection, settings: Settings): Promise<void> {
  await request(conn, 'PUT', '/settings', settings);
}

export async function getLayouts(conn: DaemonConnection): Promise<LayoutsState> {
  return LayoutsState.parse(await request(conn, 'GET', '/layouts'));
}

export async function putLayouts(conn: DaemonConnection, state: LayoutsState): Promise<void> {
  await request(conn, 'PUT', '/layouts', state);
}

/** The page's own trace events, to the daemon's detailed trace (POST /trace). */
export async function postTrace(conn: DaemonConnection, events: WindowTraceEvent[]): Promise<void> {
  await request(conn, 'POST', '/trace', { events });
}

/** The page's errors, to daemon.log whatever the trace level (POST /page-errors, #463). */
export async function postPageErrors(conn: DaemonConnection, errors: PageError[]): Promise<void> {
  await request(conn, 'POST', '/page-errors', { errors });
}

export function openSocket(conn: DaemonConnection): WebSocket {
  const base = conn.origin ? conn.origin.replace(/^http/, 'ws') : `ws://127.0.0.1:${conn.port}`;
  return new WebSocket(`${base}/ws?token=${encodeURIComponent(conn.token)}`);
}
