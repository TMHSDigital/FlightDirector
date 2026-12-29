// What every route handler gets: the daemon's services and the request.

import type http from 'node:http';
import type { DaemonErrors, FlightInfo, GitHubRepoList, IssueList, Preflight } from '@fd/shared';
import type { AppsService } from '../apps.js';
import type { AssistantService } from '../assistant.js';
import type { AssistantAsks } from '../assistant-asks.js';
import type { AssistantLog } from '../assistant-log.js';
import type { AssistantWork } from '../assistant-work.js';
import type { ChangeJournal } from '../changes.js';
import type { CloneService } from '../clone.js';
import type { DiagnosticsSource, ErrorLog } from '../diagnostics.js';
import type { FileService } from '../files.js';
import type { FlightRecords } from '../flight-record.js';
import type { GitService } from '../git.js';
import type { IssueDetail, IssueQuery } from '../issues.js';
import type { LaunchStore, LayoutStore } from '../layouts.js';
import type { MissionBase, MissionServices } from '../mission-services.js';
import type { MoveBackService } from '../move-back.js';
import type { MoveOpenService } from '../move-open.js';
import type { MovePackService } from '../move-pack.js';
import type { PhoneService } from '../phone.js';
import type { QuestionDesk } from '../questions.js';
import type { RecordingService } from '../recording.js';
import type { RepeatService } from '../repeat.js';
import type { RepoDefaultsStore } from '../repo-defaults.js';
import type { ReportBack } from '../report-back.js';
import type { SignInWatch } from '../sign-in.js';
import type { SleepAround } from '../sleep.js';
import type { UsageStore } from '../usage.js';
import type { WindowBridge } from '../window-bridge.js';
import type { WorktreeRepoStore } from '../worktrees.js';

/** What the daemon's API serves, created once in main.ts. */
export interface DaemonServices extends MissionBase {
  /** The mission objects main.ts built (and disposes); built from the rest when omitted. */
  mission?: MissionServices;
  layouts: LayoutStore;
  git: GitService;
  files: FileService;
  launches: LaunchStore;
  worktreeRepos: WorktreeRepoStore;
  /** Conflict checks, run again after a merge so the board shows it as merged. */
  conflictWatch?: { schedule(constellationId: string): void };
  /** Runs what flights start at low priority, as the user's setting says (#714). */
  load?: { setLow(on: boolean): void } | undefined;
  /** What decides, besides the flight itself, whether it may sleep (sleep.ts, #641). */
  sleepAround?: ((info: FlightInfo) => SleepAround) | undefined;
  /** The programs not found when the daemon started; none when omitted. */
  preflight?: Preflight;
  /** What changed on the board, for the Assistant's checks; one that keeps nothing when omitted. */
  changes?: ChangeJournal;
  /** Record a bug (#521); one on the daemon's own trace when omitted. */
  recording?: RecordingService;
  /** Clones into new folders (#102); a real one that adds to Recent when omitted. */
  clones?: CloneService;
  /** Packages for another computer being made (#687). */
  packs?: MovePackService;
  /** Moved projects being set up (#688); a real one that adds to Recent when omitted. */
  opens?: MoveOpenService;
  /** Moved work being brought back into its project (#690). */
  backs?: MoveBackService;
  /** The user's GitHub repositories for Clone; gh when omitted. */
  githubRepos?: () => Promise<GitHubRepoList>;
  /** A repo root's open GitHub issues for Launch's Issue picker (#332); gh when omitted. */
  issues?: (root: string, query?: IssueQuery) => Promise<IssueList['issues']>;
  /** One issue of a repo for the Assistant's issue_detail; gh when omitted. */
  issueDetail?: (root: string, issue: number) => Promise<IssueDetail | null>;
  /** What the diagnostics report needs from main.ts; no version, errors, or queries when omitted. */
  diagnostics?: DiagnosticsSource;
  /** Claude Code's sign-in (docs/SPEC.md, Signing in); one that never knows when omitted. */
  signIn?: SignInWatch;
  /** Where the sign-in flight runs: the app's data folder; the temp folder when omitted. */
  signInFolder?: string;
  /** The Assistant flight (assistant.ts); one kept in memory, in the temp folder, when omitted. */
  assistant?: AssistantService;
  /** What the Assistant asks the user to allow (assistant-asks.ts); a fresh desk when omitted. */
  asks?: AssistantAsks;
  /** The Assistant log (assistant-log.ts); kept in memory when omitted. */
  assistantLog?: AssistantLog;
  /** Question cards (questions.ts, #637); a fresh desk when omitted. */
  questions?: QuestionDesk;
  usage?: UsageStore | undefined;
  /** Where each flight's activity record goes (flight-record.ts, #517); none kept when omitted. */
  activityDir?: string | null;
  /** Asks Electron main to look at or use the window (window-bridge.ts); none above when omitted. */
  window?: WindowBridge;
  /** Device access (phone.ts); one that is off and kept in memory when omitted. */
  phone?: PhoneService;
  /** Connected apps (apps.ts); off and kept in memory when omitted. */
  apps?: AppsService;
  /** The built UI the phone listener serves as the phone page; none when omitted. */
  phoneUiDir?: string | null;
}

/** The daemon's services with every optional one filled in, as the HTTP handlers get them. */
export type Services = DaemonServices &
  Omit<MissionServices, 'dispose'> & {
    clones: CloneService;
    packs: MovePackService;
    opens: MoveOpenService;
    backs: MoveBackService;
    githubRepos: () => Promise<GitHubRepoList>;
    issues: (root: string, query?: IssueQuery) => Promise<IssueList['issues']>;
    issueDetail: (root: string, issue: number) => Promise<IssueDetail | null>;
    signIn: SignInWatch;
    signInFolder: string;
    assistant: AssistantService;
    asks: AssistantAsks;
    assistantLog: AssistantLog;
    /** What the Assistant is doing now, for its row (#693). */
    work: AssistantWork;
    questions: QuestionDesk;
    /** The plan's usage windows, as flights last reported them (usage.ts, #640). */
    usage: UsageStore;
    /** Each flight's activity record (#517). */
    flightRecords: FlightRecords;
    window: WindowBridge;
    phone: PhoneService;
    apps: AppsService;
    /** What changed on the board, for the Assistant's checks. */
    changes: ChangeJournal;
    /** The repeating quick action (repeat.ts). */
    repeat: RepeatService;
    /** Record a bug (recording.ts, #521). */
    recording: RecordingService;
    /** The user's defaults for each repo (repo-defaults.ts, #511). */
    repoDefaults: RepoDefaultsStore;
    /** Reports to the Assistant on flights it prompted (report-back.ts, #534). */
    assistantReports: ReportBack;
    /**
     * The diagnostics report, already redacted; with `window`, its trace is that time's (a
     * recording, #521) in place of the last ten minutes.
     */
    report: (window?: { since: number; until: number }) => Promise<string>;
    /** The daemon's errors since it started (#524): the count the user has not seen, and marking them seen. */
    errorLog: Pick<ErrorLog, 'add' | 'unseen' | 'markSeen' | 'onChange'>;
    /** Its last errors and warnings, redacted as the report is (#524). */
    daemonErrors: () => DaemonErrors;
  };

/** One HTTP request, as every route handler gets it. */
export interface Call {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  services: Services;
  searchParams: URLSearchParams;
  /** Asked by a paired phone (phone-server.ts), not the app: for logs that say where. */
  viaPhone?: boolean;
}

/** A route with an id in its path, for requests that carry the app's token. */
export interface Route {
  pattern: RegExp;
  /** Whether this route takes the request; if not, the routes after it are tried. */
  takes: (method: string | undefined, match: RegExpExecArray) => boolean;
  handle: (call: Call, match: RegExpExecArray) => Promise<void>;
}

/** A route with a fixed path: its handler for each method it takes. */
export type FixedRoute = Partial<Record<string, (call: Call) => Promise<void> | void>>;

export const post = (method: string | undefined) => method === 'POST';
