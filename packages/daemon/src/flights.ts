import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  type AssistantWorkInfo,
  type ConstellationRef,
  claudeArgsError,
  cutText,
  endsOnQuestion,
  errorText,
  FLIGHT_COLORS,
  type FlightConflict,
  type FlightExit,
  type FlightInfo,
  FlightInfo as FlightInfoSchema,
  type FlightPr,
  type FlightRecord,
  type FlightRole,
  type FlightStatus,
  type FlightWorktree,
  type HookPayload,
  holdsPrompt,
  issueFromBranch,
  MAX_ASSISTANT_REPLY,
  MAX_CONFLICTS,
  MAX_LAST_MESSAGE,
  MAX_QUEUED_PROMPT,
  MAX_REMEMBERED,
  type NotCopied,
  type PastConversation,
  pastConversationError,
  type SearchHit,
  type ServerMessage,
  SessionId,
  type SleepRecord,
  TILE_SCROLLBACK,
  takesPrompt,
} from '@fd/shared';
import serializeAddon from '@xterm/addon-serialize';
import headless from '@xterm/headless';
import type { IPty } from 'node-pty';
import { type Activity, nextActivity, turnEnded, turnRuns } from './activity.js';
import { generateToken, tokensMatch } from './auth.js';
import { RequestError } from './errors.js';
import { isDirectoryWithin } from './folder-check.js';
import { limitResetAt } from './limit-reset.js';
import { guarded } from './listeners.js';
import { isInside, samePath } from './path-list.js';
import { type PermissionRule, SHELL_TOOLS, sameRule } from './permissions.js';
import {
  countdownShown,
  lookAtPrompt,
  modeShown,
  type PromptLook,
  promptOpen,
  startupQuestion,
} from './prompt-box.js';
import { rememberText } from './remember.js';
import { inATurn } from './resume.js';
import { NO_CHANGES, type SleepFacts, wakeArgs, wakeFailure } from './sleep.js';
import { loopTime } from './stall-watch.js';
import {
  ASK_TOOL,
  AT_REST,
  AUTO_RESUME_NOTIFICATION,
  automatedTurn,
  BLOCKING_NOTIFICATIONS,
  endsLocal,
  type LocalKind,
  nextResting,
  nextStatus,
  nextWaiting,
  type StatusEvent,
  type WaitingCall,
  withoutCall,
} from './status.js';
import { addTouched, touchedFileWithin } from './touched.js';
import { trace } from './trace.js';
import type { SessionChanges, TranscriptTokens } from './transcript-tokens.js';

const { Terminal } = headless;
const { SerializeAddon } = serializeAddon;

export type PtyLike = Pick<IPty, 'pid' | 'onData' | 'onExit' | 'write' | 'resize' | 'kill'>;
export interface SpawnOptions {
  flightId: string;
  cwd: string;
  args: string[];
  cols: number;
  rows: number;
  /** This flight's own token for its hook endpoint, given to claude as FD_TOKEN. */
  hookToken: string;
  /** A constellation member or the Assistant: also connect it to the daemon's MCP server. */
  board?: boolean;
  /** The user's standing notes for the Assistant (#697), for the end of its system prompt. */
  notes?: string;
  /** The Assistant with Claude Code's dictation on (#698). */
  voice?: boolean;
  /** The sign-in flight: `claude auth login` and nothing else, with no hooks (`args` is empty). */
  signIn?: boolean;
}
export type SpawnPty = (options: SpawnOptions) => PtyLike;

export interface Subscriber {
  send(msg: ServerMessage): void;
  /**
   * A paired phone's connection (docs/SPEC.md, Device access). A flight has one terminal, whose
   * size every window showing it shares, so a phone never sets it while a tile at the PC shows
   * the flight: the phone is told the size and follows it.
   */
  viewer?: boolean;
}

/** How much of Claude's last message a finished flight shows. */
export const SUMMARY_LENGTH = 200;

/** Put a flight's activity (activity.ts) on its info; returns whether anything changed. */
function setActivity(info: FlightInfo, next: Activity): boolean {
  let changed = false;
  for (const key of ['turnSince', 'tool', 'turns', 'workedMs', 'lastTurnMs'] as const) {
    if (info[key] === next[key]) continue;
    changed = true;
    // Set to undefined, never deleted: a delete turns the object slow to copy, and list() copies
    // every flight for each of a dozen listeners on every change (#432).
    Object.assign(info, { [key]: next[key] });
  }
  return changed;
}

/** What a StopFailure's error kind means, in a few words (#300). Unknown kinds say "API error". */
const TURN_ERRORS: Record<string, string> = {
  rate_limit: 'Usage limit reached',
  overloaded: 'Claude is overloaded',
  billing_error: 'A billing problem stopped it',
  authentication_failed: 'Claude Code is not signed in',
  oauth_org_not_allowed: 'This organization may not use Claude Code',
  account_on_hold: 'The account is on hold',
  verification_required: 'The account needs verifying',
  server_error: 'The API had a server error',
  invalid_request: 'The API refused the request',
  model_not_found: 'The model was not found',
  max_output_tokens: 'The reply was too long',
  cloud_credential_error: 'Cloud credentials failed',
};

/** A usage limit as a flight keeps it: with the reset time when Claude Code gave one. */
const limitInfo = (resetAt: number | null) => (resetAt === null ? {} : { resetAt });

/**
 * Why a turn ended on an API error, for the flight's row: the kind in words, then Claude Code's
 * details (which often say when a usage limit resets), on one line.
 */
export function turnErrorText(error: string | undefined, details: string | undefined): string {
  const kind = (error && TURN_ERRORS[error]) || 'The turn ended on an API error';
  const more = details?.replace(/\s+/g, ' ').trim();
  const text = more ? `${kind}: ${more}` : kind;
  return text.length > 400 ? `${text.slice(0, 397)}...` : text;
}

/** The most search hits a flight gives, and in all (#331). */
export const SEARCH_PER_FLIGHT = 5;
export const SEARCH_MAX = 100;
/** How much of a line a search hit shows, around its match. */
const EXCERPT_CHARS = 160;

/** The part of `text` around the match at `at`, trimmed, with an ellipsis where it was cut. */
export function excerpt(text: string, at: number, length: number): string {
  const room = Math.max(0, EXCERPT_CHARS - length);
  const start = Math.max(0, Math.min(at - Math.floor(room / 3), text.length - EXCERPT_CHARS));
  const end = Math.min(text.length, start + EXCERPT_CHARS);
  const part = text.slice(start, end).trim();
  return `${start > 0 ? '...' : ''}${part}${end < text.length ? '...' : ''}`;
}

/** One line from Claude's last message: its first non-empty line, cut to SUMMARY_LENGTH. */
export function summarize(message: string): string | undefined {
  const line = message
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .find((l) => l !== '');
  if (!line) return undefined;
  return line.length > SUMMARY_LENGTH ? `${cutText(line, SUMMARY_LENGTH - 3)}...` : line;
}

/** The facts about a flight's last turn that hook events set; undefined for one it no longer has. */
export type TurnFacts = Pick<
  FlightInfo,
  'reply' | 'turnError' | 'limit' | 'signedOut' | 'summary' | 'background' | 'asked'
>;

/**
 * What a flight's last turn leaves after this hook event, for the list view. A turn's end sets
 * them, the next prompt clears them, and any other event keeps them:
 * - summary: the first line of Claude's last message;
 * - reply (the Assistant only): that message whole, to a cap, which the list view shows in place;
 * - turnError: why it ended on an API error, until a turn finishes or the next prompt;
 * - limit: that the usage limit stopped it, with the reset time Claude Code gave (Continue at);
 * - signedOut: that it ended because Claude Code is not signed in, while that error stands;
 * - background: the background work still running when it ended (#544);
 * - asked: that Claude's last message ended on a question (#571).
 */
export function turnFacts(info: FlightInfo, payload: HookPayload, now: number): TurnFacts {
  const event = payload.hook_event_name;
  const ended = event === 'Stop' || event === 'StopFailure';
  const prompted = event === 'UserPromptSubmit';
  const message = payload.last_assistant_message ?? '';
  const turnError =
    event === 'StopFailure'
      ? turnErrorText(payload.error, payload.error_details)
      : event === 'Stop' || prompted
        ? undefined
        : info.turnError;
  const signedOut =
    event === 'StopFailure'
      ? payload.error === 'authentication_failed'
      : turnError !== undefined && info.signedOut === true;
  return {
    ...(info.role === 'assistant'
      ? {
          reply: ended
            ? message.trim().slice(0, MAX_ASSISTANT_REPLY) || undefined
            : prompted
              ? undefined
              : info.reply,
        }
      : {}),
    turnError,
    limit:
      event === 'StopFailure' && payload.error === 'rate_limit'
        ? limitInfo(limitResetAt(payload.error_details, now))
        : ended || prompted
          ? undefined
          : info.limit,
    signedOut: signedOut || undefined,
    summary: ended ? summarize(message) : prompted ? undefined : info.summary,
    background: ended
      ? payload.background_tasks?.length
        ? payload.background_tasks
        : undefined
      : prompted
        ? undefined
        : info.background,
    asked: ended
      ? (event === 'Stop' && endsOnQuestion(message)) || undefined
      : prompted
        ? undefined
        : info.asked,
  };
}

/**
 * Puts `next` on `info`, deleting a key whose value is undefined, and says whether anything
 * changed, so no field can be set without the board hearing of it.
 */
export function assignChanged(info: FlightInfo, next: Partial<FlightInfo>): boolean {
  const target = info as Record<string, unknown>;
  let changed = false;
  for (const [key, value] of Object.entries(next)) {
    if (JSON.stringify(value) === JSON.stringify(target[key])) continue;
    if (value === undefined) delete target[key];
    else target[key] = value;
    changed = true;
  }
  return changed;
}

const QUESTION_NOTICE = 'Claude is asking you a question';

/** What an agent's permission notice says after its name (#681), so a later notification keeps it. */
const AGENT_NOTICE = ' needs your permission to use ';

/** A subagent, by its kind when Claude Code gives one: "The general-purpose agent" (#681). */
export const agentName = (type: string | undefined): string =>
  type ? `The ${type} agent` : 'A subagent';

/** Whether a notice is an agent's permission notice, not the main agent's ("Claude needs ..."). */
const agentNotice = (notice: string | null): boolean =>
  notice !== null && notice.includes(AGENT_NOTICE) && !notice.startsWith('Claude ');

/**
 * What a needs-you flight shows: that Claude is asking a question, the tool a permission is asked
 * for (and the agent asking, when it is a subagent), or the prompt's own message once its
 * notification arrives.
 */
export function needsYouNotice(payload: HookPayload, current: string | null): string | null {
  // A question's own PermissionRequest keeps saying it is a question.
  if (payload.tool_name === ASK_TOOL) {
    const asking = ['PreToolUse', 'PermissionRequest'].includes(payload.hook_event_name);
    return asking ? QUESTION_NOTICE : current;
  }
  if (payload.hook_event_name === 'PermissionRequest') {
    const tool = payload.tool_name ?? 'a tool';
    // A subagent's call, which can wait after the main agent's turn has ended (#681).
    if (payload.agent_id) return `${agentName(payload.agent_type)}${AGENT_NOTICE}${tool}`;
    return `Claude needs your permission to use ${tool}`;
  }
  // Claude Code's own notification for an agent's prompt names no agent: the agent's notice stays.
  if (payload.notification_type === 'permission_prompt' && agentNotice(current)) {
    return current;
  }
  if (BLOCKING_NOTIFICATIONS.includes(payload.notification_type ?? '')) {
    // Claude Code's notification for an open question menu says only "Claude needs your
    // permission": the question's own notice stays, unless the message names another tool (#664).
    const naming = payload.message?.includes(' to use ') ?? false;
    if (current === QUESTION_NOTICE && !naming) return current;
    return payload.message ?? null;
  }
  return current;
}

/**
 * A flight that cannot be started or acted on. A RequestError, so the server answers it in one
 * place (#399): a 409 when it conflicts with the flight's state, a 400 when the flight could not
 * start at all (its folder, its flags, claude itself).
 */
export class FlightError extends RequestError {
  override readonly status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.status = status;
  }
}

/** A flight that cannot start: the request's folder, flags, or claude itself. A 400. */
const cannotStart = (message: string) => new FlightError(message, 400);

/** No flight has the id asked for: a 404. */
export class UnknownFlightError extends FlightError {
  constructor(message: string) {
    super(message, 404);
  }
}

export interface CreateOptions {
  /** Allowlisted claude flags (see claudeArgsError). */
  args?: string[];
  /** The daemon itself adds `--resume <id>`; callers never pass --resume through args. */
  resumeSessionId?: string;
  /**
   * Continue a conversation the app did not start (#645): the daemon adds `--resume` with no id,
   * or `--continue`. Never through args, so no caller can name a session.
   */
  conversation?: PastConversation;
  muted?: boolean;
  /** Kept hands off for the Assistant (#538), as the flight it resumes was. */
  handsOff?: boolean;
  name?: string;
  /** Accent color; the next palette color when omitted. */
  color?: string;
  /** Typed into the flight once, when Claude reports SessionStart (after any trust prompt). */
  prompt?: string;
  /** The worktree `cwd` is in, when the daemon made one for the flight. */
  worktree?: FlightWorktree;
  /** The constellation the flight is a member of (docs/SPEC.md, Constellation). */
  constellation?: ConstellationRef;
  /** The Flight Director of that constellation's mission (docs/SPEC.md, Flight Director). */
  role?: FlightRole;
  /** The Assistant only: the user's standing notes for it (#697). */
  notes?: string;
  /** The Assistant only: Claude Code's dictation is on in its session (#698). */
  voice?: boolean;
  /** Files it edited before, when resumed or started again in the same worktree. */
  touched?: string[];
  /** A constellation member's own task, shown to the other members. */
  task?: string;
  /** The sign-in flight: `claude auth login`, no hooks; `args` and the prompt must be absent. */
  signIn?: boolean;
  /** The Assistant started it for the user; kept through Resume and Start again. */
  startedBy?: 'assistant';
  /** The GitHub issue it works on; from a worktree branch `issue-<n>` when not given. */
  issue?: number;
  /** Resumed after the last run cut its turn off (#553): shown so until its next prompt. */
  interrupted?: boolean;
  /** Files listed for its repo's new worktrees that this one did not get (#639). */
  notCopied?: NotCopied[];
  /** Its first prompt starts with the repo's setup step (#639): shown so until that has run. */
  settingUp?: boolean;
}

/**
 * A first prompt as one bracketed paste, so a multi-line prompt arrives as one message. Control
 * characters other than newline and tab are dropped, so the text can never end the paste early
 * or send keys of its own.
 */
export function promptPaste(prompt: string): string {
  return `\u001b[200~${cleanPrompt(prompt)}\u001b[201~`;
}

/** A prompt as it is typed: line ends as newlines, and no control character but newline and tab. */
export function cleanPrompt(prompt: string): string {
  return (
    prompt
      .replace(/\r\n?/g, '\n')
      // biome-ignore lint/suspicious/noControlCharactersInRegex: removing control characters is the point
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
  );
}

/** How long after the paste the daemon presses Enter, so Claude has taken the paste in. */
export const PROMPT_ENTER_DELAY_MS = 300;

/**
 * How long a typed prompt counts as in flight when no UserPromptSubmit hook confirms it. The
 * flight still shows idle or done in that time, so a second prompt would be typed on top of it.
 */
export const PROMPT_IN_FLIGHT_MS = 5000;

/** How often, and how many times, a pasted prompt is looked for before its Enter (#682): 6 s. */
const ENTER_RETRY_MS = 100;
export const ENTER_TRIES = 60;
/** How many seconds more its Enter can still come, once it was said not to have shown. */
const LATE_TRIES = 120;
/** How long after its Enter a prompt's UserPromptSubmit is first missed (#682). */
export const PROMPT_TAKEN_MS = 4000;
/** How many seconds more it is given: a busy PC can be that late with an Enter, or a hook (#728). */
const SENT_TRIES = 4;
/** How many seconds more it is given while something still runs in the flight. */
const TAKEN_TRIES = 60;
/** How long after input or output a flight's screen is looked at (#682). */
export const LOOK_MS = 300;
/** How many lines above the screen are read with it. */
const ABOVE_SCREEN = 50;
/** After this many looks (10 s) a dialog in the way of a first prompt needs the user. */
const FIRST_TRIES = 33;

/** Why nothing is typed while Claude's prompt box is not on the screen (#682). */
export const MENU_OPEN = "a menu or a question is open in its terminal, not Claude's prompt";
const COMMAND_RUNS = 'a command still runs in its terminal';
/** What a flight with a menu open shows it waits on. */
export const MENU_NOTICE = 'A menu is open in its terminal';
/** The same for a permission prompt that is still open after the user's Allow (#718). */
export const ALLOW_NOTICE = 'Claude Code did not take your Allow. Answer in its tile';
/**
 * F20, which stops the countdown on Claude Code's permission prompts and does nothing else (#718,
 * tried with 2.1.358): it neither moves the highlight, as an arrow key does, nor types into a
 * comment or the prompt box, so one that comes a moment late does no harm either.
 */
const STOP_COUNTDOWN_KEY = '\x1b[34~';
/** The same before its session has started (#706), when Claude Code sends no hook. */
export const STARTUP_NOTICE = {
  trust: 'Claude asks whether you trust this folder. Answer in its tile',
  choice: 'Claude asks you something before it starts. Answer in its tile',
} as const;
/** How long a question must stay on the screen of a starting flight before it counts. */
export const STARTUP_LOOK_MS = 1000;

/** A flight a prompt was not typed into: its status, and why when that does not say it. */
type SkippedFlight = { id: string; status: FlightStatus | null; why?: string };

/**
 * How long after a prompt is typed the same text sent again with "Send when it finishes" counts
 * as a resend after a lost answer, not as a second prompt to hold (#620). Longer than the page's
 * own wait for an answer (REQUEST_TIMEOUT_MS, 60 s), after which it says to try again; short
 * enough that the same prompt sent again on purpose later is held.
 */
export const RESEND_WINDOW_MS = 90_000;

/** Where a flight works: its worktree, or its folder when it has none. */
export const flightRoot = (
  flight: Pick<FlightInfo, 'cwd' | 'worktree' | 'worktreeRemoved'>,
): string => (flight.worktree && !flight.worktreeRemoved ? flight.worktree.path : flight.cwd);

/** How long a flight may run without any hook event before it is flagged hooksMissing. */
export const HOOKS_MISSING_MS = 20_000;

/** How many sleeping flights start at once (#641): a board opened again must not start twenty. */
export const WAKES_AT_ONCE = 3;
/** How long a waking flight is given to show Claude's prompt box. */
export const WAKE_LIMIT_MS = 3 * 60_000;
/** With no SessionStart by then, the prompt box alone says that it is up. */
const WAKE_HOOK_MS = 5000;
/** How many looks in a row must agree: that the box is there, and that a question is. */
const AWAKE_LOOKS = 2;
const ASKING_LOOKS = 4;
/** How long a prompt's sender waits to hear how the wake went. */
const WAKE_TOLD_MS = 45_000;
export const STILL_WAKING = 'it is still waking up';

/** A flight without its Claude Code (#641): from its sleep until it is awake again, or ended. */
interface Asleep {
  /** Its last program, until that has ended: only then can the next one start. */
  falling?: PtyLike;
  /** What its terminal showed, put back when a wake fails. */
  screen?: string;
  /** What was typed in its tile meanwhile and not sent. */
  keys: string;
  /** The program that wakes it: when it started, whether it drew yet, and what was seen of it. */
  startedAt: number;
  drew: boolean;
  ready: number;
  asking: number;
}

/** The terminal of a flight that has no program. */
const NO_PTY: PtyLike = {
  pid: 0,
  onData: () => ({ dispose: () => {} }),
  onExit: () => ({ dispose: () => {} }),
  write: () => {},
  resize: () => {},
  kill: () => {},
};

/** A prompt being typed: pasted, then sent once it shows in Claude's prompt box (#682). */
interface Typing {
  /** What was pasted. */
  text: string;
  /** What the box held before the paste. */
  before: string;
  /** Starts a command (`/`, `!`, `#`), for which Claude Code may send no UserPromptSubmit. */
  command: boolean;
  /** How often the box, and then the hook, has been looked for. */
  tries: number;
  /** Enter was pressed. */
  entered: boolean;
  /** The user typed in its tile since, so a late Enter would send what is theirs. */
  usersToo?: boolean;
  /** Told once: why it was not taken, or null. */
  settled: ((why: string | null) => void)[];
}

/** Text at least this long is told apart from another prompt's words wherever it stands. */
const TELLING_TEXT = 20;

/** Whether the prompt Claude took is, or holds, `text`: with more typed after it, for example. */
function holdsText(prompt: unknown, text: string): boolean {
  // A Claude Code that does not say: nothing else was typed since.
  if (typeof prompt !== 'string') return true;
  const took = cleanPrompt(prompt).trim();
  const typed = cleanPrompt(text).trim();
  return took === typed || (typed.length >= TELLING_TEXT && took.includes(typed));
}

interface Flight {
  info: FlightInfo;
  /** Prompts typed and said not to be taken yet (#728), until Claude's next prompt tells. */
  unsure?: string[];
  /** The user's "Allow like this" answers for it (#609); `info.remembered` says them in words. */
  remembered: { id: string; rule: PermissionRule }[];
  /** Accepted only on this flight's /hooks/<id>, never as the API token. */
  hookToken: string;
  /**
   * A first prompt still waiting for SessionStart. A prompt typed by hand (sendPrompt) stays here
   * until Claude's UserPromptSubmit confirms it, since it may have gone into the trust dialog.
   */
  prompt: string | null;
  /** The first prompt was typed by hand once, so the row stops offering it. */
  typedByHand: boolean;
  /** Whether any hook event has arrived for this flight. */
  hooked: boolean;
  /**
   * A typed prompt is in flight until this time or until its UserPromptSubmit hook arrives,
   * whichever is first. A flag beside the status, not a status. 0 when there is none.
   */
  promptUntil: number;
  /** The prompt FlightDirector typed last, until Claude has taken it or it is given up (#682). */
  typing?: Typing;
  /** Whether its terminal has shown anything yet; before that there is no screen to read. */
  drawn: boolean;
  /** Claude's prompt box was seen on its screen, so a screen without one says something (#682). */
  boxSeen: boolean;
  /**
   * What was typed in its tile since the last turn began (#682): keys, or an Enter while it was at
   * rest. Only then can a menu be open or a local command run, so only then is its screen watched.
   */
  touched?: 'keys' | 'sent';
  /** How often its first prompt has waited for the prompt box (#682). */
  firstTries?: number;
  /** A look at its screen is waiting on a timer. */
  looking?: boolean;
  /** What the last look saw that is not its status yet: it counts once a second look agrees. */
  odd?: LocalKind | 'prompt';
  /** The menu or local command it shows (`info.local`), and the status it goes back to after. */
  local?: { from: FlightStatus };
  /** When text was last typed into the tile and not yet sent; 0 for none. */
  draftAt: number;
  /** The user dictates into the Assistant's box (#698): when they last tapped Space for it. */
  spoken?: { at: number; sent: boolean };
  /** When a key was last pressed in its tile (not a focus or mouse report of the terminal's). */
  keyAt?: number;
  /** A prompt queued for the end of its turn (#344), in memory only. */
  queued?: string;
  /** What of it the Assistant queued (#707): `all`, or `some` beside the user's own. */
  queuedByAssistant?: 'all' | 'some';
  /** When this run of it began, and how many prompts were typed or queued for it (#691). */
  marks: { startedAt: number; prompts: number };
  /** The start of Claude's last whole message, for a handoff (#508); in memory only. */
  lastMessage?: string;
  /** The last prompt promptFlights typed, and when: a held resend of it is not queued (#620). */
  lastSent?: { text: string; at: number };
  /** The prompt Claude took last, as its UserPromptSubmit gave it (#716). */
  began?: string | undefined;
  /** A try again of the queued prompt is waiting on a timer, so no second one is set. */
  queuedRetry?: boolean;
  /** The queued prompt was sent while it was asleep, so an error before then does not drop it. */
  queuedAsleep?: boolean;
  /** Asleep or waking (#641). */
  asleep?: Asleep;
  /** Told once a prompt sent while it was asleep is taken: null, or why it was not. */
  wakers?: ((why: string | null) => void)[];
  /** When its program started. */
  runSince: number;
  /** When a tile or a phone last showed it. */
  shownAt: number;
  /** The permission mode its session was in at its last hook. */
  mode?: string;
  /** Its session's transcript, as its last hook named it. */
  transcript?: string;
  /** What the user changed in the session that its flags do not say; and that being read. */
  changes: SessionChanges;
  changesRead?: Promise<void>;
  /** Which scheduled continue is current, so one cancelled or replaced does not type (#363). */
  continueToken?: symbol;
  /** Its calls waiting on the user (status.ts, nextWaiting); needs-you lasts while any does. */
  waiting: readonly WaitingCall[];
  /**
   * The status the main agent's turn ended in while a subagent's call still waited on the user
   * (status.ts, nextResting), or null: needs-you goes back to it once that call is answered (#681).
   */
  resting: FlightStatus | null;
  /** How many turns of the main agent have ended: a Stop knows by it that its Esc was taken. */
  ended: number;
  /**
   * A prompt sent while the turn runs, which Claude Code holds until its next step. An Esc then
   * starts a turn with it, and no hook says so (#694).
   */
  steered?: boolean;
  /** The turn it runs is being stopped (interruptTurn): nothing is typed meanwhile. */
  stopping?: boolean;
  /** The edited files still being placed, one after another in the order of their hooks (#432). */
  touching?: Promise<void>;
  pty: PtyLike;
  term: InstanceType<typeof Terminal>;
  serializer: InstanceType<typeof SerializeAddon>;
  subscribers: Set<Subscriber>;
  /** The size each connection showing the flight asked for, the latest ask last. */
  wanted: Map<Subscriber, { cols: number; rows: number }>;
  /** Counts its changes, so its info is checked against the board schema once per change (#340). */
  version: number;
}

/** What a terminal sends by itself: that it gained or lost focus, and where the mouse is. */
const TERMINAL_REPORT = /^\[(?:[IO]|<[\d;]+[Mm])$/;
const onlyReports = (data: string): boolean => {
  const [before, ...sequences] = data.split('\x1b');
  return before === '' && sequences.length > 0 && sequences.every((s) => TERMINAL_REPORT.test(s));
};

/** The smallest size a phone's tile may give a flight's terminal. */
const MIN_PHONE_COLS = 20;
const MIN_PHONE_ROWS = 5;

const DEFAULT_COLS = 120;
const DEFAULT_ROWS = 30;

/**
 * Whether the user's prompt can join the turn that runs (#694): the Assistant's, while it works.
 * Claude Code hands it over after the tool that runs now. Never while it waits on the user, where
 * text could answer a menu.
 */
const steerable = (flight: Flight): boolean =>
  flight.info.role === 'assistant' && flight.info.status === 'working' && !flight.info.local;

/** How often a turn being stopped is looked at, and how long one Esc is given to end it (#694). */
const STOP_LOOK_MS = 100;
const STOP_ESC_MS = 2000;
/** How long after a turn was stopped a prompt sent meanwhile has started the next one. */
const STOP_NEXT_MS = 400;
/** Two Esc closer than this are one double Esc to Claude Code, which clears what is typed. */
const DOUBLE_ESC_MS = 1000;

/** How a prompt held for the end of a turn ended: typed, or why it never will be. */
export type QueueEnd = 'typed' | 'cancelled' | 'stopped' | 'failed';

export class FlightRegistry {
  readonly #flights = new Map<string, Flight>();
  readonly #listSubscribers = new Set<Subscriber>();
  readonly #changeListeners = new Set<() => void>();
  readonly #hookListeners = new Set<(flightId: string, payload: HookPayload) => void>();
  readonly #spokenListeners = new Set<(flightId: string) => void>();
  readonly #lateListeners = new Set<(flightId: string, text: string, taken: boolean) => void>();
  readonly #queueListeners = new Set<(flightId: string, end: QueueEnd) => void>();
  readonly #spawn: SpawnPty;
  readonly #isDirectory: (p: string) => boolean | Promise<boolean>;
  readonly #now: () => number;
  readonly #later: (fn: () => void, ms: number) => void;
  readonly #noSessionStart: boolean;
  readonly #soon: (fn: () => void) => void;
  readonly #remoteFor:
    | ((flight: { role?: FlightRole | undefined; label: string }) => string | null)
    | undefined;
  /** Each flight's tokens, from its transcript (#611); none counted when omitted. */
  readonly #tokens: TranscriptTokens | undefined;
  #colorIndex = 0;
  /** Until when an exit counts as Windows' doing: see windowsEnding (#713). */
  #endingUntil = 0;

  constructor(
    spawn: SpawnPty,
    {
      isDirectory = isDirectoryWithin,
      now = Date.now,
      later = (fn, ms) => void setTimeout(fn, ms),
      noSessionStart = false,
      soon = (fn) => void setImmediate(fn),
      remoteFor,
      tokens,
    }: {
      /** Reads each flight's tokens from its transcript (#611). */
      tokens?: TranscriptTokens;
      /**
       * The Remote Control name a flight starts with, from the settings as the daemon holds them
       * (#637), or null for none. Never asked for the sign-in flight.
       */
      remoteFor?: (flight: { role?: FlightRole | undefined; label: string }) => string | null;
      isDirectory?: (p: string) => boolean | Promise<boolean>;
      now?: () => number;
      later?: (fn: () => void, ms: number) => void;
      /** The preflight found no curl, so no flight's SessionStart hook can reach the daemon. */
      noSessionStart?: boolean;
      /** When the flight list goes to the boards: once the current turn of the event loop is done. */
      soon?: (fn: () => void) => void;
    } = {},
  ) {
    this.#noSessionStart = noSessionStart;
    this.#remoteFor = remoteFor;
    this.#tokens = tokens;
    this.#soon = soon;
    this.#spawn = spawn;
    this.#isDirectory = isDirectory;
    this.#now = now;
    this.#later = later;
  }

  /** Whether a flight could start in this folder: it exists and is a directory. */
  async isDirectory(p: string): Promise<boolean> {
    return this.#isDirectory(p);
  }

  /**
   * Refuses a folder no flight could start in. Awaited before `create`, which stays synchronous:
   * the check is timed and off the event loop, since a dead network path can take a minute to
   * answer. A caller that must not start twice checks again after this (server.ts, startFlight).
   */
  async requireFolder(cwd: string): Promise<void> {
    // A relative path is create's own error.
    if (path.isAbsolute(cwd) && !(await this.#isDirectory(cwd))) {
      throw cannotStart(`cwd is not a directory: ${cwd}`);
    }
  }

  /** Start a flight in `cwd`, a folder `requireFolder` has passed. */
  /** Why no flight may start in a folder just now, or null (set by move-back.ts, #690). */
  refuseStart: (cwd: string) => string | null = () => null;

  create(cwd: string, options: CreateOptions = {}): FlightInfo {
    const { args = [], resumeSessionId } = options;
    if (!path.isAbsolute(cwd)) throw cannotStart(`cwd must be an absolute path: ${cwd}`);
    const refused = this.refuseStart(cwd);
    if (refused) throw cannotStart(refused);
    // Every start path (new, launch, resume) comes through here, so the allowlist holds for all.
    const argsError = claudeArgsError(args);
    if (argsError) throw cannotStart(argsError);
    const signIn = options.signIn === true;
    if (
      signIn &&
      (args.length || resumeSessionId || options.prompt !== undefined || options.constellation)
    ) {
      throw cannotStart('the sign-in flight takes no flags, prompt, session, or mission');
    }

    const { conversation } = options;
    if (conversation && (signIn || resumeSessionId || options.role)) {
      throw cannotStart('only a plain flight can continue a past conversation');
    }
    const conversationError = pastConversationError(options);
    if (conversationError) throw cannotStart(conversationError);

    const id = randomUUID();
    const hookToken = generateToken();
    // Remote Control (#637): the daemon adds it, as it adds --resume, never a caller's args.
    const remote = signIn ? null : this.#remoteName(options, cwd);
    const spawnArgs = [
      ...(remote ? ['--remote-control', remote] : []),
      ...(resumeSessionId ? ['--resume', resumeSessionId] : []),
      ...args,
      // Last, so nothing after `--resume` can be read as the id it may take.
      ...(conversation === 'pick' ? ['--resume'] : []),
      ...(conversation === 'latest' ? ['--continue'] : []),
    ];
    let pty: PtyLike;
    try {
      // Starting a flight's terminal is synchronous: timed for a stall line (#568).
      pty = loopTime.time('start a terminal', () =>
        this.#spawn({
          flightId: id,
          cwd,
          args: spawnArgs,
          cols: DEFAULT_COLS,
          rows: DEFAULT_ROWS,
          hookToken,
          // A constellation's board, or the Assistant's own tools: both are the daemon's MCP server.
          ...(options.constellation || options.role === 'assistant' ? { board: true } : {}),
          ...(options.role === 'assistant' && options.notes ? { notes: options.notes } : {}),
          ...(options.role === 'assistant' && options.voice ? { voice: true } : {}),
          ...(signIn ? { signIn: true } : {}),
        }),
      );
    } catch (err) {
      // claude not on PATH, or the PTY failing to start: the request's problem, not the daemon's.
      throw cannotStart(errorText(err));
    }
    const flight = this.#build(id, cwd, options, { pty, hookToken, remote });
    trace.info('flights', 'started', { flightId: id }, () => ({
      cwd,
      args,
      // On Windows known only later: 'process', below.
      ...(pty.pid ? { pid: pty.pid } : {}),
      name: options.name ?? null,
      role: options.role ?? null,
      worktree: options.worktree?.branch ?? null,
      resumed: resumeSessionId !== undefined,
      remote,
    }));
    if (remote) this.#sayRemote(flight, remote);
    this.#wire(flight, pty);
    this.#pushList();
    return { ...flight.info };
  }

  #remoteName(options: Pick<CreateOptions, 'role' | 'name'>, cwd: string): string | null {
    const label = options.name ?? path.basename(cwd);
    return this.#remoteFor?.({ role: options.role, label }) ?? null;
  }

  /** Reachable from outside the app from now on (#637): said in daemon.log too, every time. */
  #sayRemote({ info }: Flight, remote: string): void {
    trace.info('remote', 'started', { flightId: info.id }, () => ({
      name: remote,
      role: info.role ?? null,
    }));
    process.stderr.write(
      `daemon: flight ${info.id}${info.role === 'assistant' ? ' (the Assistant)' : ''} started with Remote Control as "${remote}"\n`,
    );
  }

  /** The flight itself, on the board, with a terminal of its own. */
  #build(
    id: string,
    cwd: string,
    options: CreateOptions,
    run: { pty: PtyLike; hookToken: string; remote: string | null; status?: FlightStatus },
  ): Flight {
    const { args = [], resumeSessionId, muted = false, conversation } = options;
    const { pty, hookToken, remote } = run;
    const signIn = options.signIn === true;
    const term = new Terminal({
      cols: DEFAULT_COLS,
      rows: DEFAULT_ROWS,
      // An attach snapshot is the mirror's only reader, and a tile keeps no more than this. More
      // would cost memory and reflow time on every resize.
      scrollback: TILE_SCROLLBACK,
      allowProposedApi: true,
    });
    const serializer = new SerializeAddon();
    term.loadAddon(serializer);

    const startedAt = this.#now();
    // The issue it works on: the one it was started on, or the one its branch names.
    const issue = options.issue ?? issueFromBranch(options.worktree?.branch);
    const flight: Flight = {
      info: {
        id,
        cwd,
        args,
        pid: pty.pid,
        exit: null,
        status: run.status ?? 'starting',
        statusSince: startedAt,
        sessionId: resumeSessionId ?? null,
        hasConversation: resumeSessionId !== undefined,
        muted,
        ...(options.handsOff ? { handsOff: true } : {}),
        notice: null,
        name: options.name ?? null,
        color:
          options.color ?? (FLIGHT_COLORS[this.#colorIndex++ % FLIGHT_COLORS.length] as string),
        worktree: options.worktree ?? null,
        ...(options.constellation ? { constellation: options.constellation } : {}),
        ...(options.role ? { role: options.role } : {}),
        ...(options.startedBy ? { startedBy: options.startedBy } : {}),
        ...(options.touched?.length ? { touched: options.touched } : {}),
        ...(options.task ? { task: options.task } : {}),
        ...(options.interrupted ? { interrupted: true } : {}),
        ...(options.notCopied?.length ? { notCopied: options.notCopied } : {}),
        ...(options.settingUp ? { settingUp: true as const } : {}),
        ...(issue !== null ? { issue } : {}),
        ...(signIn ? { signIn: true as const } : {}),
        ...(remote ? { remote } : {}),
        ...(options.role === 'assistant' && options.voice ? { voice: true as const } : {}),
        stopped: false,
        crashSeen: false,
        hooksMissing: false,
        ...(conversation === 'pick' ? { choosing: true } : {}),
        promptPending: options.prompt !== undefined,
        // Known at once, so a first prompt can be sent by hand without the HOOKS_MISSING_MS wait.
        ...(this.#noSessionStart && !signIn ? { sessionStartMissing: true } : {}),
      },
      hookToken,
      marks: { startedAt, prompts: 0 },
      prompt: options.prompt ?? null,
      typedByHand: false,
      remembered: [],
      hooked: false,
      promptUntil: 0,
      drawn: false,
      boxSeen: false,
      draftAt: 0,
      waiting: [],
      resting: null,
      ended: 0,
      runSince: startedAt,
      changes: NO_CHANGES,
      shownAt: 0,
      pty,
      term,
      serializer,
      subscribers: new Set(),
      wanted: new Map(),
      version: 0,
    };
    this.#flights.set(id, flight);
    return flight;
  }

  /**
   * Follow a program that runs in the flight: its output, its end, and whether its hooks come. One
   * that is no longer the flight's (it fell asleep) is not listened to any more.
   */
  #wire(flight: Flight, pty: PtyLike): void {
    const { term, info } = flight;
    const { id, cwd } = info;
    // Broadcast each chunk only after the headless terminal has parsed it. Then, at any
    // synchronous point, the serialized snapshot holds exactly the chunks already broadcast,
    // so a newly attached subscriber neither misses nor repeats output.
    pty.onData((output) => {
      if (flight.pty !== pty) return;
      flight.drawn = true;
      let data = output;
      // What a waking flight draws takes the place of the screen it fell asleep with.
      if (flight.asleep && !flight.asleep.drew) {
        flight.asleep.drew = true;
        data = `${RESET_TERMINAL}${output}`;
      }
      // node-pty on Windows knows it only once its terminal has connected, just before this.
      if (!flight.info.pid && pty.pid) {
        flight.info.pid = pty.pid;
        trace.info('flights', 'process', { flightId: id }, () => ({ pid: pty.pid }));
        this.#pushList(flight);
      }
      const parsed = loopTime.terminalWrite(id, data.length);
      loopTime.time('terminal output', () =>
        term.write(data, () => {
          parsed();
          loopTime.time('terminal output', () =>
            broadcast(flight, { type: 'output', flightId: id, data }),
          );
          if (flight.touched) this.#lookSoon(flight);
          else if (!flight.hooked && !flight.asleep) this.#lookAtStart(flight);
        }),
      );
    });
    pty.onExit(({ exitCode, signal }) => {
      term.write('', () => this.#exited(flight, pty, exitCode, signal));
    });

    // Hooks fail silently by design (curl or Git Bash missing, hooks turned off in the user's
    // Claude settings), which would leave the flight starting forever. Say so instead.
    // The sign-in flight has no hooks to miss.
    const checkHooks = () => {
      if (info.signIn || flight.hooked || info.exit || !this.#flights.has(id)) return;
      if (flight.pty !== pty) return;
      // Claude Code's list waits for the user to choose, with no hook until then (#645).
      if (flight.info.choosing) return;
      // Nor while it asks the user something first (#706): hooks can come once that is answered.
      if (flight.local) {
        this.#later(checkHooks, HOOKS_MISSING_MS);
        return;
      }
      flight.info.hooksMissing = true;
      console.warn(
        `daemon: no hook has reached flight ${id} in ${cwd} after ${HOOKS_MISSING_MS / 1000}s (hooks off or not delivered${this.#noSessionStart ? ', and curl was not found for SessionStart' : ''}, or it waits at Claude's folder trust prompt); its status will not change until one does`,
      );
      this.#pushList(flight);
    };
    this.#later(checkHooks, HOOKS_MISSING_MS);
  }

  /** A program of the flight's has ended: the flight with it, unless it sleeps or was waking. */
  #exited(flight: Flight, pty: PtyLike, code: number, signal: number | undefined): void {
    const { info, asleep } = flight;
    if (asleep?.falling === pty) {
      delete asleep.falling;
      // Stopped while its program was still ending.
      if (info.stopped) this.#ended(flight, 0);
      else this.#wakeNext();
      return;
    }
    if (flight.pty !== pty) return;
    const exitCode = exitCodeOr(code, info.stopped);
    if (asleep && !info.stopped && (flight.local || takesPrompt(info))) {
      this.#wakeLost(flight, wakeFailure(this.#screenLines(flight), exitCode));
      return;
    }
    this.#ended(flight, exitCode, signal);
  }

  #ended(flight: Flight, exitCode: number, signal?: number): void {
    const { info } = flight;
    const { id, cwd } = info;
    const exit: FlightExit = signal ? { exitCode, signal } : { exitCode };
    // Before the exit is told: what is kept for Resume is read from it (#713).
    if (
      !info.stopped &&
      (exitCode === ENDED_BY_WINDOWS || (exitCode !== 0 && this.#now() < this.#endingUntil))
    ) {
      info.endedByWindows = true;
      if (inATurn(info)) info.interrupted = true;
    }
    info.exit = exit;
    // A crash, kept in daemon.log after its row is closed (#462). Not a stop, not a clean
    // exit, and not the sign-in flight, whose `claude auth login` ends however the user left.
    if (exitCode !== 0 && !info.stopped && !info.signIn) {
      const ran = Math.round((this.#now() - flight.runSince) / 1000);
      console.warn(
        `daemon: flight ${id} in ${cwd} exited with code ${exitCode}${signal ? ` (signal ${signal})` : ''} after ${ran}s`,
      );
    }
    trace.info('flights', 'exited', { flightId: id }, () => ({
      ...exit,
      stopped: info.stopped,
      ranMs: this.#now() - flight.runSince,
    }));
    broadcast(flight, { type: 'exited', flightId: id, exit });
    this.#dropQueued(flight);
    this.#dropContinue(flight);
    this.#setRemembered(flight, []);
    this.#settle(flight, 'the flight ended');
    delete info.notTaken;
    delete info.cpu;
    // Esc in Claude Code's list of past conversations ends it with code 1: no crash (#645).
    // So does a No to a question before the session starts (#706).
    const stopped =
      info.stopped ||
      info.endedByWindows === true ||
      info.choosing === true ||
      (!flight.hooked && flight.local !== undefined);
    this.#notAsleep(flight);
    this.#transition(flight, { type: 'exit', exitCode, stopped });
    setActivity(info, turnEnded(info, this.#now()));
    this.#pushList(flight);
  }

  // Asleep (docs/SPEC.md, Flights asleep; #641). An idle flight's Claude Code is ended, and started
  // again with --resume in the same flight: its id, its row, and its terminal stay.

  /** What decides whether flights sleep, for those that run and are at rest (sleep.ts). */
  sleepFacts(): SleepFacts[] {
    return [...this.#flights.values()]
      .filter(({ info }) => !info.exit && (info.status === 'done' || info.status === 'idle'))
      .map((f) => this.#sleepFacts(f));
  }

  sleepFactsOf(flightId: string): SleepFacts {
    return this.#sleepFacts(this.#get(flightId));
  }

  #sleepFacts(flight: Flight): SleepFacts {
    const screen = flight.drawn ? this.#screen(flight) : null;
    return {
      info: { ...flight.info },
      shown: flight.subscribers.size > 0,
      boxEmpty: screen?.shows === 'prompt' && screen.text === '',
      typing:
        flight.typing !== undefined ||
        flight.promptUntil > this.#now() ||
        flight.prompt !== null ||
        flight.stopping === true,
      waiting: flight.waiting.length > 0,
      usedAt: Math.max(flight.info.statusSince, flight.runSince, flight.shownAt, flight.keyAt ?? 0),
    };
  }

  /**
   * End the Claude Code of a flight at rest to free its memory, and keep the flight. The caller has
   * asked sleep.ts whether it may.
   */
  sleep(flightId: string): void {
    const flight = this.#get(flightId);
    const { info, pty } = flight;
    if (info.exit || flight.asleep || (info.status !== 'done' && info.status !== 'idle')) return;
    // Changed since its last turn, only its screen says so.
    const mode = modeShown(this.#screenLines(flight)) ?? flight.mode;
    flight.asleep = { ...freshRun(), falling: pty, keys: '' };
    flight.pty = NO_PTY;
    try {
      loopTime.time('end a terminal', () => ignoreIfExited(() => pty.kill()));
    } catch (err) {
      flight.pty = pty;
      delete flight.asleep;
      console.error(`daemon: could not put flight ${flightId} to sleep:`, err);
      throw new FlightError(`The flight could not be put to sleep: ${errorText(err)}`);
    }
    if (mode) flight.mode = mode;
    this.#readChanges(flight);
    // A hook its old program still sends is not one of the next program's.
    flight.hookToken = generateToken();
    this.#settle(flight, null);
    if (info.status === 'done') info.unseen = true;
    if (flight.lastMessage) info.lastMessage = flight.lastMessage;
    info.pid = 0;
    delete info.cpu;
    delete info.remote;
    delete info.notTaken;
    flight.draftAt = 0;
    trace.info('flights', 'asleep', { flightId }, () => ({ ranMs: this.#now() - flight.runSince }));
    this.#transition(flight, { type: 'slept' });
    this.#pushList(flight);
  }

  /** Find out what the user changed in the session: its transcript says so. */
  #readChanges(flight: Flight): void {
    const { transcript, runSince } = flight;
    const tokens = this.#tokens;
    if (!tokens || !transcript) return;
    flight.changesRead = Promise.resolve(flight.changesRead).then(async () => {
      flight.changes = await tokens.changes(transcript, runSince, flight.changes);
      // Kept with it, for a restart of the app meanwhile.
      if (flight.asleep) this.#pushList(flight);
    });
  }

  /** Wake a sleeping flight, or put it in line when others are starting. */
  wake(flightId: string): void {
    const flight = this.#get(flightId);
    if (this.#wake(flight)) this.#pushList(flight);
  }

  #wake(flight: Flight): boolean {
    const { info } = flight;
    if (!flight.asleep || info.waking || info.exit) return false;
    delete info.wakeFailed;
    info.waking = true;
    this.#wakeLine.push(info.id);
    this.#wakeNext();
    return true;
  }

  /** The flights waiting to be started, in the order they were asked for, and those starting. */
  #wakeLine: string[] = [];
  readonly #starting = new Set<string>();

  #wakeNext(): void {
    for (const id of [...this.#wakeLine]) {
      if (this.#starting.size >= WAKES_AT_ONCE) return;
      const flight = this.#flights.get(id);
      // Its last program is still ending: its end asks again.
      if (flight?.asleep?.falling) continue;
      this.#wakeLine = this.#wakeLine.filter((w) => w !== id);
      if (!flight?.asleep || !flight.info.waking) continue;
      this.#starting.add(id);
      void this.#startAgain(flight, flight.asleep);
    }
  }

  /** It no longer holds up the others in line. */
  #started(flight: Flight): void {
    if (this.#starting.delete(flight.info.id)) this.#wakeNext();
  }

  async #startAgain(flight: Flight, asleep: Asleep): Promise<void> {
    const { info } = flight;
    const there = await Promise.resolve(this.#isDirectory(info.cwd)).catch(() => false);
    await flight.changesRead;
    // Stopped meanwhile.
    if (flight.asleep !== asleep || info.exit) return this.#started(flight);
    const refused = there ? this.refuseStart(info.cwd) : `its folder is gone: ${info.cwd}`;
    if (refused) return this.#wakeLost(flight, refused);
    // Only now: kept for every sleeping flight, it would take more memory than all else of it.
    asleep.screen ??= loopTime.time('snapshots', () => flight.serializer.serialize());
    const { role } = info;
    const remote = this.#remoteName(
      { ...(role ? { role } : {}), ...(info.name ? { name: info.name } : {}) },
      info.cwd,
    );
    let pty: PtyLike;
    try {
      pty = loopTime.time('start a terminal', () =>
        this.#spawn({
          flightId: info.id,
          cwd: info.cwd,
          args: [
            ...(remote ? ['--remote-control', remote] : []),
            '--resume',
            info.sessionId as string,
            ...wakeArgs(info.args, flight.mode, flight.changes),
          ],
          cols: flight.term.cols,
          rows: flight.term.rows,
          hookToken: flight.hookToken,
          ...(info.constellation ? { board: true } : {}),
        }),
      );
    } catch (err) {
      return this.#wakeLost(flight, errorText(err));
    }
    Object.assign(asleep, freshRun(), { startedAt: this.#now() });
    Object.assign(flight, {
      pty,
      runSince: this.#now(),
      hooked: false,
      drawn: false,
      boxSeen: false,
      promptUntil: 0,
      stopping: false,
      steered: false,
      resting: null,
    });
    delete flight.touched;
    delete flight.odd;
    info.pid = pty.pid;
    info.hooksMissing = false;
    if (remote) {
      info.remote = remote;
      this.#sayRemote(flight, remote);
    }
    trace.info('flights', 'waking', { flightId: info.id }, () => (pty.pid ? { pid: pty.pid } : {}));
    this.#wire(flight, pty);
    this.#later(() => this.#lookAwake(flight, pty), LOOK_MS);
    this.#pushList(flight);
  }

  /** Look whether a waking flight is up: Claude's prompt box is there, or a question before it. */
  #lookAwake(flight: Flight, pty: PtyLike): void {
    const { info, asleep } = flight;
    if (flight.pty !== pty || !asleep || info.exit) return;
    const again = (ms: number) => this.#later(() => this.#lookAwake(flight, pty), ms);
    // It asks the user something first. Others need not wait for that.
    if (flight.local) {
      this.#started(flight);
      again(1000);
      return;
    }
    const ran = this.#now() - asleep.startedAt;
    const shows = flight.drawn ? this.#screen(flight).shows : 'blank';
    const heard = flight.hooked || this.#noSessionStart || ran > WAKE_HOOK_MS;
    // A status of its own means a turn runs already.
    const up = !takesPrompt(info) || (shows === 'prompt' && heard);
    asleep.ready = up ? asleep.ready + 1 : 0;
    if (asleep.ready >= AWAKE_LOOKS) {
      this.#awake(flight);
      return;
    }
    const asks = shows === 'other' ? startupQuestion(this.#screenLines(flight)) : null;
    asleep.asking = asks ? asleep.asking + 1 : 0;
    if (asks && asleep.asking >= ASKING_LOOKS) {
      asleep.asking = 0;
      flight.touched = 'keys';
      flight.local = { from: 'idle' };
      info.local = 'menu';
      this.#transition(flight, { type: 'screen', shows: 'menu' });
      info.notice = STARTUP_NOTICE[asks];
      this.#pushList(flight);
    } else if (ran > WAKE_LIMIT_MS) {
      // Its hooks say it is there: what its screen shows is for the user to see.
      if (flight.hooked) {
        this.#awake(flight);
        return;
      }
      this.#wakeLost(flight, `Claude Code did not come up in ${WAKE_LIMIT_MS / 60_000} minutes`);
      asleep.falling = pty;
      ignoreIfExited(() => pty.kill());
      return;
    }
    again(LOOK_MS);
  }

  /** It is up: what was sent to it meanwhile goes in, once. */
  #awake(flight: Flight): void {
    const { info, asleep, pty } = flight;
    if (!asleep) return;
    this.#notAsleep(flight);
    this.#transition(flight, { type: 'woke' });
    flight.touched = 'keys';
    flight.draftAt = 0;
    trace.info('flights', 'awake', { flightId: info.id }, () => ({
      tookMs: this.#now() - asleep.startedAt,
    }));
    this.#flushQueued(flight);
    if (flight.queued === undefined) this.#tellWakers(flight, null);
    if (asleep.keys) {
      // What the user had typed and not sent, after what was.
      const { keys } = asleep;
      void this.promptSettled(info.id).then(() => {
        if (flight.pty !== pty || info.exit) return;
        this.input(info.id, keys.includes('\n') ? promptPaste(keys) : keys);
      });
    }
    this.#pushList(flight);
  }

  /** It could not be woken: it sleeps on, says why, and keeps what was sent to it. */
  #wakeLost(flight: Flight, why: string): void {
    const { info, asleep } = flight;
    if (!asleep) return;
    console.warn(`daemon: flight ${info.id} could not be woken: ${why}`);
    flight.pty = NO_PTY;
    flight.hookToken = generateToken();
    info.pid = 0;
    delete info.waking;
    delete info.remote;
    delete info.cpu;
    info.hooksMissing = false;
    // It had asked the user something, and ended on it.
    delete flight.local;
    delete info.local;
    info.notice = null;
    info.wakeFailed = cutText(why, 400);
    if (asleep.drew) {
      asleep.drew = false;
      const data = `${RESET_TERMINAL}${asleep.screen ?? ''}`;
      flight.term.write(data, () => broadcast(flight, { type: 'output', flightId: info.id, data }));
    }
    this.#transition(flight, { type: 'slept' });
    this.#tellWakers(flight, `it could not be woken: ${why}`);
    this.#started(flight);
    this.#pushList(flight);
  }

  #notAsleep(flight: Flight): void {
    const { info } = flight;
    if (!flight.asleep) return;
    delete flight.asleep;
    delete info.waking;
    delete info.wakeFailed;
    delete info.unseen;
    delete info.lastMessage;
    this.#started(flight);
  }

  #tellWakers(flight: Flight, why: string | null): void {
    const wakers = flight.wakers ?? [];
    delete flight.wakers;
    for (const told of wakers) told(why);
  }

  /**
   * Keep a prompt for a sleeping flight and wake it. The same text sent again while it is still
   * held is one sent twice after a lost answer. False when no more can be held.
   */
  #holdForWake(flight: Flight, prompt: string): boolean {
    if (!`\n\n${flight.queued ?? ''}\n\n`.includes(`\n\n${prompt}\n\n`)) {
      if (!this.#queue(flight, prompt)) return false;
      flight.queuedAsleep = true;
      flight.lastSent = { text: prompt, at: this.#now() };
    }
    this.#wake(flight);
    return true;
  }

  /** Keys typed in the tile of a flight that is not up yet: kept, and a line sent is a prompt. */
  #keysAsleep(flight: Flight, asleep: Asleep, data: string): void {
    const typed = data.replace(CONTROL_SEQUENCE, '');
    const pasted = data.includes(PASTE_START);
    if (data === '\x03' || data === '\x15' || data === '\x1b') asleep.keys = '';
    else if (data === '\x7f' || data === '\b') asleep.keys = [...asleep.keys].slice(0, -1).join('');
    else {
      const enter = !pasted && typed.endsWith('\r');
      const text = cleanPrompt(enter ? typed.slice(0, -1) : typed);
      // An arrow key, or the terminal's own answer to a question of the last program's.
      if (!enter && !text) return;
      asleep.keys = (asleep.keys + text).slice(0, MAX_QUEUED_PROMPT);
      if (enter && asleep.keys.trim() && this.#holdForWake(flight, asleep.keys)) asleep.keys = '';
    }
    flight.keyAt = this.#now();
    flight.draftAt = asleep.keys ? this.#now() : 0;
    this.#wake(flight);
    this.#pushList(flight);
  }

  /** The prompt held for a sleeping flight, for a new session to start with instead. */
  heldAsleep(flightId: string): string | undefined {
    const flight = this.#get(flightId);
    return flight.asleep && flight.queued;
  }

  /** What flights.json keeps of a sleeping flight; undefined for one that is awake. */
  sleepRecord(flightId: string): SleepRecord | undefined {
    const flight = this.#flights.get(flightId);
    if (!flight?.asleep || flight.info.exit) return undefined;
    const { info, queued, mode } = flight;
    return {
      since: info.statusSince,
      ...(info.summary ? { summary: info.summary } : {}),
      ...(info.lastMessage ? { lastMessage: info.lastMessage } : {}),
      ...(info.turnError ? { turnError: info.turnError } : {}),
      ...(info.unseen ? { unseen: true as const } : {}),
      ...(info.wakeFailed ? { wakeFailed: info.wakeFailed } : {}),
      ...(queued ? { prompt: queued } : {}),
      ...(mode ? { mode } : {}),
      ...(flight.changes.model === null ? {} : { model: flight.changes.model }),
      ...(flight.changes.dirs.length ? { addDirs: flight.changes.dirs.slice(-20) } : {}),
      ...(flight.changes.dropped.length ? { dropDirs: flight.changes.dropped.slice(-20) } : {}),
    };
  }

  /**
   * Put a flight that was asleep when the last run ended back on the board, asleep, under its own
   * id. One with a prompt still held for it is woken, as that asked for.
   */
  restoreAsleep(record: FlightRecord & { asleep: SleepRecord }, options: CreateOptions): void {
    const { id, cwd, asleep } = record;
    if (this.#flights.has(id) || claudeArgsError(record.args)) return;
    const flight = this.#build(id, cwd, options, {
      pty: NO_PTY,
      hookToken: generateToken(),
      remote: null,
      status: 'asleep',
    });
    const { info } = flight;
    info.statusSince = asleep.since;
    for (const key of ['summary', 'lastMessage', 'turnError', 'unseen', 'wakeFailed'] as const) {
      if (asleep[key] !== undefined) Object.assign(info, { [key]: asleep[key] });
    }
    if (record.moved) info.moved = record.moved;
    if (asleep.lastMessage) flight.lastMessage = asleep.lastMessage;
    if (asleep.mode) flight.mode = asleep.mode;
    flight.changes = {
      model: asleep.model ?? null,
      dirs: asleep.addDirs ?? [],
      dropped: asleep.dropDirs ?? [],
    };
    const said = cleanPrompt(asleep.lastMessage ?? asleep.summary ?? '').replaceAll('\n', '\r\n');
    flight.asleep = { ...freshRun(), screen: said, keys: '' };
    if (said) flight.term.write(said);
    if (asleep.prompt) {
      flight.queued = asleep.prompt;
      flight.queuedAsleep = true;
      info.queued = true;
      // Moved work goes on here only after a question, which its tile asks.
      if (!asleep.wakeFailed && !record.moved) this.#wake(flight);
    }
    this.#pushList();
  }

  /** Every flight's hook token, only to take them out of the diagnostics report. */
  hookTokens(): string[] {
    return [...this.#flights.values()].map((f) => f.hookToken);
  }

  /** Whether `token` is this flight's hook token. False for an unknown flight. */
  hookTokenMatches(flightId: string, token: string | null): boolean {
    const flight = this.#flights.get(flightId);
    return flight !== undefined && tokensMatch(flight.hookToken, token);
  }

  /**
   * A Claude Code hook event for this flight. Unknown flights are ignored, and so is a hook that
   * arrives after the flight exited (a slow post, or a program the flight left running): it
   * changes nothing and reaches no listener.
   */
  hook(flightId: string, payload: HookPayload): void {
    const flight = this.#flights.get(flightId);
    // One asleep has no program: a hook that comes now is a last one of the old.
    if (!flight || flight.info.exit || flight.pty === NO_PTY) return;
    if (typeof payload.permission_mode === 'string' && !payload.agent_id) {
      flight.mode = payload.permission_mode.slice(0, 40);
    }
    if (payload.transcript_path && !payload.agent_id) {
      // After /clear the session goes on in another file, on the model chosen before.
      if (flight.transcript && flight.transcript !== payload.transcript_path) {
        this.#readChanges(flight);
      }
      flight.transcript = payload.transcript_path;
    }
    trace.debug('hooks', payload.hook_event_name, { flightId }, () => ({
      tool: payload.tool_name,
      session: payload.session_id,
      // A turn Claude Code started itself, and why a turn was interrupted (#547).
      ...(automatedTurn(payload) ? { automated: true } : {}),
      ...(payload.hook_event_name === 'Interrupt'
        ? { source: payload.source, reason: payload.reason }
        : {}),
      // The kind of API error only (#686): its details are free text.
      ...(payload.hook_event_name === 'StopFailure' ? { error: payload.error } : {}),
    }));
    loopTime.time('hook listeners', () => {
      for (const listener of this.#hookListeners) {
        guarded(() => listener(flightId, payload), 'a flight');
      }
    });
    // In this order: each step may read what an earlier one set, so the order stays here, in one
    // place (#633). Each says whether it changed what the board shows; every one of them runs.
    const before = flight.info.status;
    const changes = [
      this.#hookArrived(flight, payload),
      this.#readEdited(flightId, flight, payload),
      this.#readTokens(flightId, flight, payload),
      this.#hookStatus(flight, payload),
      this.#promptTaken(flight, payload),
      this.#setUp(flight, payload),
      this.#sessionSeen(flight, payload),
      this.#turnFacts(flight, payload),
      this.#neededNotice(flight, payload),
      this.#turnRested(flight, payload, before),
    ];
    // Most events (tool calls in a busy turn) change nothing; only push real changes.
    if (changes.includes(true)) this.#pushList(flight);
  }

  /** It has hooks after all, and a SessionStart that came late types the first prompt. */
  #hookArrived(flight: Flight, payload: HookPayload): boolean {
    let changed = false;
    flight.hooked = true;
    if (flight.info.hooksMissing) {
      flight.info.hooksMissing = false;
      changed = true;
    }
    if (flight.info.choosing) {
      delete flight.info.choosing;
      changed = true;
    }
    if (payload.hook_event_name === 'SessionStart') {
      // A past conversation, chosen or continued, can be resumed before its next prompt (#645).
      if (payload.source === 'resume' && !flight.info.hasConversation) {
        flight.info.hasConversation = true;
        changed = true;
      }
      // It arrived after all (a curl the preflight did not see).
      if (flight.info.sessionStartMissing) {
        flight.info.sessionStartMissing = undefined;
        changed = true;
      }
      if (this.#typePrompt(flight)) changed = true;
    }
    return changed;
  }

  /**
   * The file it edited, once its real path is read off the event loop (#432): a share that is
   * slow to answer holds up only this, never the hook or the board. In the order of their hooks,
   * so the first spelling of a file is the one kept. Pushed by itself when read: false here.
   */
  #readEdited(flightId: string, flight: Flight, payload: HookPayload): boolean {
    if (payload.hook_event_name !== 'PostToolUse') return false;
    const root = flightRoot(flight.info);
    flight.touching = (flight.touching ?? Promise.resolve())
      .then(() => touchedFileWithin(root, payload))
      .then((file) => {
        if (file === null || this.#flights.get(flightId) !== flight) return;
        const touched = addTouched(flight.info.touched ?? [], file);
        if (!touched) return;
        flight.info.touched = touched;
        this.#pushList(flight);
      })
      .catch((err: unknown) =>
        console.error(`daemon: could not read the file flight ${flightId} edited:`, err),
      );
    return false;
  }

  /** The tokens its replies used (#611): the numbers only, read off the event loop's way. */
  #readTokens(flightId: string, flight: Flight, payload: HookPayload): boolean {
    if (!payload.transcript_path || !this.#tokens) return false;
    void this.#tokens
      .see(flightId, payload.transcript_path, payload.hook_event_name)
      .then((tokens) => {
        if (!tokens || this.#flights.get(flightId) !== flight) return;
        flight.info.tokens = tokens;
        this.#pushList(flight);
      });
    return false;
  }

  /** What it waits on, its status, and the turn, its tool, and the count of turns. */
  #hookStatus(flight: Flight, payload: HookPayload): boolean {
    let changed = false;
    const midTurn = turnRuns(flight.info.status);
    flight.waiting = nextWaiting(flight.waiting, payload);
    if (this.#transition(flight, { type: 'hook', payload })) changed = true;
    const event = payload.hook_event_name;
    if (!payload.agent_id) {
      const over = event === 'Stop' || event === 'StopFailure' || event === 'Interrupt';
      if (over) flight.ended++;
      if (over && flight.steered && !flight.stopping)
        this.#lookForNext(flight.info.id, flight.ended);
      if (event === 'UserPromptSubmit') flight.steered = midTurn;
      // A turn being stopped leaves it to interruptTurn, which has to know.
      else if ((over && !flight.stopping) || event === 'PostToolBatch') flight.steered = false;
    }
    if (event === 'UserPromptSubmit') delete flight.touched;
    // A menu opened while the turn ran is still open after it; and the first look at a new
    // session finds its prompt box.
    else if (event === 'SessionStart') flight.touched ??= 'keys';
    else if (event === 'Stop' && flight.touched) flight.touched = 'keys';
    if (flight.touched) this.#lookSoon(flight);
    // The turn, its tool, and the count of turns, for the list view.
    if (
      setActivity(flight.info, nextActivity(flight.info, payload, flight.info.status, this.#now()))
    ) {
      changed = true;
    }
    return changed;
  }

  /**
   * A turn ended with a prompt sent during it not read yet (#694): Claude Code starts the next turn
   * with it, with no UserPromptSubmit, or read it as the turn ended. Its screen tells which.
   */
  #lookForNext(flightId: string, ended: number, tries = 3): void {
    this.#later(() => {
      const flight = this.#flights.get(flightId);
      if (!flight || flight.info.exit || flight.stopping || flight.ended !== ended) return;
      if (flight.local || !AT_REST.includes(flight.info.status)) return;
      if (this.#screen(flight).shows !== 'busy') {
        if (tries > 1) this.#lookForNext(flightId, ended, tries - 1);
        return;
      }
      this.#transition(flight, { type: 'went-on' });
      setActivity(flight.info, { ...turnEnded(flight.info, this.#now()), turnSince: this.#now() });
      this.#pushList(flight);
    }, STOP_NEXT_MS);
  }

  /** A prompt Claude took: nothing typed waits any longer, and it now has a conversation. */
  #promptTaken(flight: Flight, payload: HookPayload): boolean {
    if (payload.hook_event_name !== 'UserPromptSubmit') return false;
    let changed = false;
    flight.promptUntil = 0;
    flight.draftAt = 0;
    if (flight.spoken?.sent) delete flight.spoken;
    // One that came between the paste and its Enter is another prompt (a background agent's).
    if (flight.typing?.entered) this.#settle(flight, null);
    if (flight.info.notTaken) {
      delete flight.info.notTaken;
      changed = true;
    }
    const unsure = flight.unsure ?? [];
    delete flight.unsure;
    for (const text of unsure) {
      const taken = holdsText(payload.prompt, text);
      for (const listener of this.#lateListeners) listener(flight.info.id, text, taken);
    }
    // Sent on again: the turn the last run cut off is no longer what it waits on (#553).
    if (flight.info.interrupted) {
      delete flight.info.interrupted;
      changed = true;
    }
    // Whatever Claude took, a first prompt typed by hand is no longer waiting. Nor is one that
    // was never typed (SessionStart did not arrive): it is dropped here, so the flag must not
    // go on saying it waits.
    flight.prompt = null;
    if (flight.info.promptPending) {
      flight.info.promptPending = false;
      changed = true;
    }
    if (!flight.info.hasConversation) {
      flight.info.hasConversation = true;
      changed = true;
    }
    return changed;
  }

  /**
   * Its setup step is over (#639): the first command it was told to run has ended, well or not, or
   * the turn did without one. A subagent's command is not it.
   */
  #setUp(flight: Flight, payload: HookPayload): boolean {
    if (!flight.info.settingUp) return false;
    const event = payload.hook_event_name;
    const ran =
      (event === 'PostToolUse' || event === 'PostToolUseFailure') &&
      !payload.agent_id &&
      SHELL_TOOLS.has(payload.tool_name ?? '');
    if (!ran && event !== 'Stop' && event !== 'StopFailure' && event !== 'Interrupt') return false;
    delete flight.info.settingUp;
    return true;
  }

  /** Its session id. Only a well-formed id is kept: it is saved to flights.json and passed to --resume. */
  #sessionSeen(flight: Flight, payload: HookPayload): boolean {
    if (
      !payload.session_id ||
      payload.session_id === flight.info.sessionId ||
      !SessionId.safeParse(payload.session_id).success
    ) {
      return false;
    }
    flight.info.sessionId = payload.session_id;
    return true;
  }

  /** What the turn said and how it ended, and what that means for a continue at a set time. */
  #turnFacts(flight: Flight, payload: HookPayload): boolean {
    const event = payload.hook_event_name;
    if (event === 'Stop' && payload.last_assistant_message?.trim()) {
      flight.lastMessage = payload.last_assistant_message.trim().slice(0, MAX_LAST_MESSAGE);
    }
    if (event === 'UserPromptSubmit') {
      const { prompt } = payload;
      flight.began = typeof prompt === 'string' ? prompt.slice(0, MAX_QUEUED_PROMPT) : undefined;
    }
    let changed = false;
    // What the turn said and how it ended, for the list view.
    if (assignChanged(flight.info, turnFacts(flight.info, payload, this.#now()))) changed = true;
    // A prompt sent meanwhile means the user went on themselves: no continue on top of it.
    if (event === 'UserPromptSubmit' && this.#dropContinue(flight)) changed = true;
    // Claude Code resumes the session itself (#545): its own continue is not typed on top.
    if (
      event === 'Notification' &&
      payload.notification_type === AUTO_RESUME_NOTIFICATION &&
      this.#dropContinue(flight)
    ) {
      changed = true;
    }
    // A continue scheduled while the turn still ran pauses it once the turn ends.
    if (
      flight.info.continueAt !== undefined &&
      this.#transition(flight, { type: 'continue', scheduled: true })
    ) {
      changed = true;
    }
    return changed;
  }

  /** What a flight that needs the user shows it is waiting on. */
  #neededNotice(flight: Flight, payload: HookPayload): boolean {
    if (flight.info.status !== 'needs-you') return false;
    const notice = needsYouNotice(payload, flight.info.notice);
    if (notice === flight.info.notice) return false;
    flight.info.notice = notice;
    return true;
  }

  /**
   * A prompt the user queued for the end of this turn goes in now, or is dropped (#344): on its
   * Stop, or when a turn that sent none (ended with Esc, or a start with no first prompt) comes to
   * rest (#416). Never from needs-you: a prompt would answer what waits there (a question that has
   * waited a minute stays needs-you, #573). `before` is its status before this hook.
   */
  #turnRested(flight: Flight, payload: HookPayload, before: FlightStatus): boolean {
    const event = payload.hook_event_name;
    const rested = (before === 'working' || before === 'starting') && takesPrompt(flight.info);
    return (event === 'Stop' || event === 'StopFailure' || rested) && this.#flushQueued(flight);
  }

  /**
   * A permission this flight asked for (its PermissionRequest hook, `payload`) was answered in the
   * app, by a mission's card or an "Allow like this" rule: that call no longer waits on the user,
   * though its PostToolUse comes only when the tool has run, and never for a denied call. Unknown
   * and exited flights are ignored.
   */
  permissionAnswered(flightId: string, payload: HookPayload): void {
    const flight = this.#flights.get(flightId);
    if (!flight || flight.info.exit) return;
    flight.waiting = withoutCall(flight.waiting, payload);
    if (this.#transition(flight, { type: 'answered' })) this.#pushList(flight);
  }

  /**
   * The user focused this flight, which turns a done flight into idle. A crashed flight keeps its
   * error status but is marked seen, so "next flight" stops visiting it.
   */
  seen(flightId: string): void {
    const flight = this.#get(flightId);
    let changed = this.#transition(flight, { type: 'seen' });
    if (flight.info.unseen) {
      delete flight.info.unseen;
      changed = true;
    }
    if (flight.info.status === 'error' && !flight.info.crashSeen) {
      flight.info.crashSeen = true;
      changed = true;
    }
    if (changed) this.#pushList(flight);
  }

  /**
   * Type the flight's pending first prompt now, for when SessionStart never arrives (hooks are
   * not reaching the daemon). Typed by hand at most once. The prompt stays pending until Claude
   * takes it (UserPromptSubmit): if it went into Claude's folder trust prompt instead, the next
   * SessionStart types it again.
   */
  sendPrompt(flightId: string): void {
    const flight = this.#get(flightId);
    if (flight.info.exit || flight.prompt === null || flight.typedByHand) return;
    // Claude's folder trust question, most of the time: an Enter would answer it (#682).
    const closed = this.#closed(flight);
    if (closed) {
      this.#notTaken(flight, closed);
      throw new FlightError(`The prompt was not typed: ${closed}.`);
    }
    flight.typedByHand = true;
    flight.info.promptPending = false;
    this.#paste(flight.info.id, flight.prompt);
    this.#pushList(flight);
  }

  /**
   * Type text into one flight as FlightDirector (a Director's board, its mail, a report note):
   * promptFlights with nothing held and the draft and first-prompt guards on, so no caller can
   * swap the two flags and drop the guard (#632).
   */
  typeFor(flightId: string, text: string): { sent: string[]; skipped: SkippedFlight[] } {
    return this.promptFlights([flightId], text, false, true);
  }

  /**
   * Type one follow-up prompt into each listed flight that is idle or done (PROMPTABLE), the
   * same way as a first prompt; and the user's into the Assistant while it works, which joins the
   * turn it is in (#694). The others are skipped with their status, or null if unknown. A
   * flight with a prompt still in flight is skipped as working, which it is about to be.
   */
  promptFlights(
    flightIds: readonly string[],
    prompt: string,
    /** Hold it for a running flight that cannot take it now, to type when its turn ends. */
    hold = false,
    /**
     * Typed by FlightDirector itself (the Assistant, the repeat, a Director's mail), not by the
     * user: a flight whose first prompt is still waiting, or that the user is typing in, is
     * skipped too (see #readiness).
     */
    auto = false,
  ): { sent: string[]; skipped: SkippedFlight[]; queued?: string[]; woken?: string[] } {
    const sent: string[] = [];
    const woken: string[] = [];
    const queued: string[] = [];
    const skipped: SkippedFlight[] = [];
    for (const id of new Set(flightIds)) {
      const flight = this.#flights.get(id);
      const promptable =
        flight && !flight.info.exit && (takesPrompt(flight.info) || (!auto && steerable(flight)));
      if (flight?.asleep) {
        // Typed once it is awake (#641).
        if (this.#holdForWake(flight, prompt)) {
          sent.push(id);
          woken.push(id);
        } else {
          skipped.push({ id, status: flight.info.status, why: 'too much is held for it already' });
        }
      } else if (flight && this.#readiness(flight, auto) === 'now') {
        // One still queued from a turn that never said it ended goes in first, with this one.
        const text = flight.queued ? `${flight.queued}\n\n${prompt}` : prompt;
        if (this.#dropQueued(flight, 'typed')) queued.push(id);
        trace.debug('flights', 'prompt typed', { flightId: id }, () => ({ prompt: text }));
        this.#paste(id, text);
        flight.lastSent = { text: prompt, at: this.#now() };
        sent.push(id);
      } else if (
        hold &&
        flight?.lastSent?.text === prompt &&
        this.#now() - flight.lastSent.at < RESEND_WINDOW_MS
      ) {
        // The same prompt again, moments after it was typed: a resend after a lost answer (a
        // phone's dropped link), not a second prompt to hold for the turn's end (#620).
        sent.push(id);
      } else if (hold && flight && !flight.info.exit && this.#queue(flight, prompt)) {
        queued.push(id);
        // At rest behind a menu that is not its status yet: no turn's end will type it.
        if (promptable && this.#closed(flight)) this.#flushQueued(flight);
      } else {
        const why = flight && !flight.info.exit ? this.#closed(flight) : null;
        skipped.push({
          id,
          status: flight ? (promptable ? 'working' : flight.info.status) : null,
          ...(why ? { why } : {}),
        });
      }
    }
    // A queue a typed prompt took along changed too, though nothing is held for it now.
    const changed = [...queued, ...woken];
    if (changed.length) this.#pushList(...changed.map((id) => this.#get(id)));
    const held = queued.filter((id) => !sent.includes(id));
    return {
      sent,
      skipped,
      ...(hold ? { queued: held } : {}),
      ...(woken.length ? { woken } : {}),
    };
  }

  /**
   * Hold a prompt of the Assistant's for the end of the turn that runs (#707), as the user's own is
   * held (#344): shown in the app, where the user can cancel it. False when it cannot be held.
   */
  queueFor(flightId: string, prompt: string): boolean {
    const flight = this.#flights.get(flightId);
    if (!flight || !holdsPrompt(flight.info)) return false;
    const by = flight.queued === undefined || flight.queuedByAssistant === 'all' ? 'all' : 'some';
    if (!this.#queue(flight, prompt)) return false;
    flight.queuedByAssistant = by;
    this.#pushList(flight);
    return true;
  }

  /**
   * The user's own words, passed on by voice (#716): typed now, or held as a prompt of theirs is
   * (#344) until the turn ends, or for a flight at rest until its prompt box is free. Null when it
   * takes neither.
   */
  tell(flightId: string, text: string): 'typed' | 'held' | 'woken' | null {
    const flight = this.#flights.get(flightId);
    if (!flight || flight.info.exit) return null;
    if (flight.asleep) {
      return this.typeFor(flightId, text).sent.length > 0 ? 'woken' : null;
    }
    if (this.#readiness(flight, true) === 'now') {
      return this.typeFor(flightId, text).sent.length > 0 ? 'typed' : null;
    }
    const atRest = takesPrompt(flight.info);
    if ((!atRest && !holdsPrompt(flight.info)) || !this.#queue(flight, text)) return null;
    // No turn's end will type it then.
    if (atRest) this.#flushQueued(flight);
    this.#pushList(flight);
    return 'held';
  }

  /** Take a held text out again (#716), and leave what else is held. False when it is not there. */
  takeBack(flightId: string, text: string): boolean {
    const flight = this.#flights.get(flightId);
    const parts = `\n\n${flight?.queued ?? ''}\n\n`;
    const at = parts.lastIndexOf(`\n\n${text}\n\n`);
    if (!flight || flight.queued === undefined || at === -1) return false;
    const rest = (parts.slice(0, at) + parts.slice(at + text.length + 2)).slice(2, -2);
    if (rest) flight.queued = rest;
    else this.#dropQueued(flight);
    this.#pushList(flight);
    return true;
  }

  /** Whether the turn that a typed text began still runs, was begun with others too, or is over. */
  toldTurn(flightId: string, text: string): 'runs' | 'with-others' | 'over' {
    const flight = this.#flights.get(flightId);
    if (!flight || flight.info.exit || !turnRuns(flight.info.status)) return 'over';
    const began = cleanPrompt(flight.began ?? '').trim();
    const told = cleanPrompt(text).trim();
    if (began === told) return 'runs';
    return `\n\n${began}\n\n`.includes(`\n\n${told}\n\n`) ? 'with-others' : 'over';
  }

  /** Called when the user sends the Assistant what they dictated (#698): a tap, with no Enter. */
  onSpoken(listener: (flightId: string) => void): void {
    this.#spokenListeners.add(listener);
  }

  /**
   * Called when a prompt said not to be taken yet went in after all, or another prompt did without
   * it, so it never will by itself (#728).
   */
  onLatePrompt(listener: (flightId: string, text: string, taken: boolean) => void): void {
    this.#lateListeners.add(listener);
  }

  /** Called when a queue that held a prompt of the Assistant's was typed, or dropped. */
  onAssistantQueue(listener: (flightId: string, end: QueueEnd) => void): void {
    this.#queueListeners.add(listener);
  }

  /** Hold `prompt` for the end of the flight's turn, after any already held. False when full. */
  #queue(flight: Flight, prompt: string): boolean {
    if (flight.queuedByAssistant) flight.queuedByAssistant = 'some';
    const joined = flight.queued ? `${flight.queued}\n\n${prompt}` : prompt;
    if (joined.length > MAX_QUEUED_PROMPT) return false;
    flight.queued = joined;
    flight.marks.prompts++;
    flight.info.queued = true;
    return true;
  }

  /**
   * Type `prompt` ("continue") into the flight at `at`, for a flight a usage limit stopped (#363):
   * then, only if it is still running, idle or done, and no prompt was sent since; a moment later
   * if the user is writing in its tile. A later call replaces it.
   */
  continueAt(flightId: string, at: number, prompt = 'continue'): void {
    const flight = this.#get(flightId);
    if (flight.info.exit) throw new FlightError('The flight has exited.');
    const token = Symbol('continue');
    flight.continueToken = token;
    flight.info.continueAt = at;
    this.#transition(flight, { type: 'continue', scheduled: true });
    this.#pushList(flight);
    // Found again by id when it fires, so a continue cancelled or a flight closed is not kept in
    // memory by its timer until then (up to two days).
    const fire = () => {
      const flight = this.#flights.get(flightId);
      if (flight?.continueToken !== token) return;
      if (flight.info.exit) {
        if (this.#dropContinue(flight)) this.#pushList(flight);
        return;
      }
      if (flight.asleep) {
        this.#dropContinue(flight);
        this.#holdForWake(flight, prompt);
        this.#pushList(flight);
        return;
      }
      const ready = this.#readiness(flight, true);
      // Nor over an open menu or a local command (#682): once the prompt box is back.
      if (
        flight.info.local ||
        (ready === 'wait' && (this.hasDraft(flightId) || this.#closed(flight)))
      ) {
        this.#later(fire, 1000);
        return;
      }
      this.#dropContinue(flight);
      if (ready === 'now') {
        trace.debug('flights', 'continue typed', { flightId }, () => ({ prompt }));
        this.#paste(flightId, prompt);
      }
      this.#pushList(flight);
    };
    this.#later(fire, Math.max(0, at - this.#now()));
  }

  /** Forget a scheduled continue: the user's Cancel. */
  cancelContinue(flightId: string): void {
    const flight = this.#get(flightId);
    if (this.#dropContinue(flight)) this.#pushList(flight);
  }

  #dropContinue(flight: Flight): boolean {
    if (flight.info.continueAt === undefined) return false;
    delete flight.continueToken;
    flight.info.continueAt = undefined;
    this.#transition(flight, { type: 'continue', scheduled: false });
    return true;
  }

  /** Forget the prompt queued for a flight (the user's Cancel, a Stop, an exit). */
  cancelQueued(flightId: string): void {
    const flight = this.#get(flightId);
    if (this.#dropQueued(flight)) this.#pushList(flight);
  }

  #dropQueued(flight: Flight, end: QueueEnd = 'cancelled'): boolean {
    if (flight.queued === undefined) return false;
    delete flight.queued;
    delete flight.queuedAsleep;
    flight.info.queued = undefined;
    if (end !== 'typed') this.#tellWakers(flight, 'it was cancelled');
    if (flight.queuedByAssistant) {
      delete flight.queuedByAssistant;
      for (const listener of this.#queueListeners) {
        guarded(() => listener(flight.info.id, end), 'a flight');
      }
    }
    return true;
  }

  /**
   * Type the queued prompt once the flight can take it: its turn ended (idle or done), no first
   * prompt is still on its way, and the user is not writing one in its tile, in which case it is
   * tried again shortly. A turn that ended on an API error (a usage limit) drops it rather than
   * send it into the same error (#363 is the way to go on after a limit). True when it changed.
   */
  #flushQueued(flight: Flight): boolean {
    if (flight.queued === undefined) return false;
    // Not up yet: it goes in once it is.
    if (flight.asleep) return false;
    if (flight.info.exit || (flight.info.turnError && !flight.queuedAsleep)) {
      return this.#dropQueued(flight, 'failed');
    }
    const ready = this.#readiness(flight, true);
    if (ready === 'never') return false;
    if (ready === 'wait') {
      // One retry at a time, however many events ask meanwhile, and by id, as continueAt does.
      if (flight.queuedRetry) return false;
      flight.queuedRetry = true;
      const id = flight.info.id;
      this.#later(() => {
        const again = this.#flights.get(id);
        if (!again) return;
        again.queuedRetry = false;
        if (this.#flushQueued(again)) this.#pushList(again);
      }, 1000);
      return false;
    }
    const prompt = flight.queued;
    this.#dropQueued(flight, 'typed');
    trace.debug('flights', 'queued prompt typed', { flightId: flight.info.id }, () => ({ prompt }));
    this.#paste(flight.info.id, prompt);
    const { typing, wakers } = flight;
    if (typing && wakers) {
      delete flight.wakers;
      typing.settled.push(...wakers);
    }
    return true;
  }

  /**
   * End the turn that runs in a flight and keep its session (#694), as Esc in its terminal does.
   * Claude Code goes on with a prompt sent meanwhile, and puts one it had not begun on back in its
   * box: the first is stopped too, and the box is left as the user had it. Resolves once it is
   * at rest; false when it did not stop.
   */
  async interruptTurn(flightId: string): Promise<boolean> {
    const flight = this.#get(flightId);
    if (flight.stopping || flight.info.exit || !turnRuns(flight.info.status)) return true;
    flight.stopping = true;
    try {
      this.#dropQueued(flight, 'stopped');
      const { typing } = flight;
      const pasting = typing !== undefined && !typing.entered;
      this.#settle(flight, 'it was stopped');
      // What the user has typed in its tile stays theirs, however long ago. Told by the box as it
      // is before the Esc: what shows there after it was put back, or is a paste cut off here.
      const box = pasting && !typing.usersToo ? typing.before : this.#screen(flight).text;
      const draft = box !== '';
      if (!(await this.#escTurn(flight))) return false;
      if (!(await this.#escNext(flight, draft))) return false;
      if (draft) return true;
      // A paste cut off above can still be on its way into the box.
      const left = () => {
        const { shows, text } = this.#screen(flight);
        return shows === 'prompt' && text !== '';
      };
      if (pasting) await this.#until(left, STOP_ESC_MS);
      // Two Esc clear it. Then its screen gets time to say so: two on an empty box open Claude
      // Code's rewind menu.
      for (let i = 0; i < 2 && left(); i++) {
        this.#esc(flight);
        await this.#pause(2 * STOP_LOOK_MS);
        if (left()) this.#esc(flight);
        await this.#until(() => !left(), STOP_ESC_MS);
      }
      flight.draftAt = 0;
      return true;
    } finally {
      flight.stopping = false;
      flight.promptUntil = 0;
      // One that began later than was waited for still shows as working.
      if (flight.steered) this.#lookForNext(flightId, flight.ended);
      flight.steered = false;
      this.#pushList(flight);
    }
  }

  /**
   * Stop the turn a prompt sent meanwhile has started, if one was. The words a user has typed hide
   * whether it runs: one Esc then, which their draft survives. False when it runs on.
   */
  async #escNext(flight: Flight, draft: boolean): Promise<boolean> {
    await this.#pause(draft ? DOUBLE_ESC_MS : STOP_NEXT_MS);
    if (!flight.steered) return true;
    const busy = () => this.#screen(flight).shows === 'busy';
    if (!draft) await this.#until(busy, STOP_ESC_MS);
    for (let i = 0; i < 2 && (draft ? i === 0 : busy()); i++) {
      const before = flight.ended;
      this.#esc(flight);
      await this.#until(() => flight.ended !== before, STOP_ESC_MS);
      await this.#pause(STOP_NEXT_MS);
    }
    return !busy();
  }

  /** Esc until the turn has ended: a menu open in its terminal can take the first one. */
  async #escTurn(flight: Flight): Promise<boolean> {
    const before = flight.ended;
    const over = () =>
      flight.info.exit !== null || flight.ended !== before || !turnRuns(flight.info.status);
    for (let i = 0; i < 3 && !over(); i++) {
      this.#esc(flight);
      await this.#until(over, STOP_ESC_MS);
    }
    return over();
  }

  #esc(flight: Flight): void {
    if (!flight.info.exit) ignoreIfExited(() => flight.pty.write('\x1b'));
  }

  #pause(ms: number): Promise<void> {
    return new Promise((resolve) => this.#later(resolve, ms));
  }

  async #until(done: () => boolean, ms: number): Promise<void> {
    for (let left = ms; left > 0 && !done(); left -= STOP_LOOK_MS) await this.#pause(STOP_LOOK_MS);
  }

  /** What the Assistant is doing, for its row (assistant-work.ts, #693). */
  setWork(flightId: string, work: AssistantWorkInfo): void {
    const flight = this.#get(flightId);
    if (JSON.stringify(flight.info.work ?? {}) === JSON.stringify(work)) return;
    flight.info.work = work;
    this.#pushList(flight);
  }

  /** The GitHub issue a flight works on now, or null for none. */
  setIssue(flightId: string, issue: number | null): void {
    const flight = this.#get(flightId);
    if ((flight.info.issue ?? null) === issue) return;
    if (issue === null) flight.info.issue = undefined;
    else flight.info.issue = issue;
    this.#pushList(flight);
  }

  /**
   * The running flight, but `except`, that works on this issue in the repo `folder` is in, or
   * null: no two flights take one issue. Repos are compared by their git root (`rootOf`, null
   * outside a repo), so a subfolder of a repo and a worktree flight of it are one repo (#529); a
   * folder in no repo is its own.
   */
  async issueHolder(
    folder: string,
    issue: number,
    rootOf: (dir: string) => Promise<string | null>,
    except?: string,
  ): Promise<FlightInfo | null> {
    const holders = [...this.#flights.values()]
      .map(({ info }) => info)
      .filter((info) => info.id !== except && !info.exit && info.issue === issue);
    if (holders.length === 0) return null;
    const repoOf = async (dir: string) => (await rootOf(dir).catch(() => null)) ?? dir;
    const repo = await repoOf(folder);
    for (const info of holders) {
      const theirs = await repoOf(info.worktree?.repo ?? info.cwd);
      // It may have ended or moved on while the roots were read.
      if (!info.exit && info.issue === issue && samePath(theirs, repo)) return info;
    }
    return null;
  }

  /** Mute or unmute Houston for a flight. Not a status: the flight still shows as needs-you. */
  /** Whether a key was pressed in the flight's tile since `at`. */
  typedSince(flightId: string, at: number): boolean {
    return (this.#flights.get(flightId)?.keyAt ?? 0) >= at;
  }

  /** Whether Claude's prompt box is back on the flight's screen, so no permission prompt is open. */
  promptGone(flightId: string): boolean {
    const flight = this.#flights.get(flightId);
    if (!flight || flight.info.exit || !flight.drawn) return false;
    const { shows } = this.#screen(flight);
    return shows === 'prompt' || shows === 'busy';
  }

  /** What its permission prompt says of how long it still waits (prompt-box.ts, #718). */
  countdown(flightId: string): number | 'cut' | null {
    const flight = this.#flights.get(flightId);
    return !flight || flight.info.exit ? null : countdownShown(this.#screenLines(flight, 0));
  }

  /** Whether a permission prompt is open on the flight's screen. */
  promptOpen(flightId: string): boolean {
    const flight = this.#flights.get(flightId);
    return !!flight && !flight.info.exit && promptOpen(this.#screenLines(flight, 0));
  }

  /** Stop the countdown on its permission prompt. No key of the user's: nothing counts as typed. */
  stopCountdown(flightId: string): void {
    const flight = this.#flights.get(flightId);
    if (!flight || flight.info.exit) return;
    trace.info('flights', 'countdown stopped', { flightId });
    ignoreIfExited(() => flight.pty.write(STOP_COUNTDOWN_KEY));
  }

  /** Its prompt is still open after the user allowed the call: it needs them again, in its tile. */
  allowNotTaken(flightId: string): void {
    const flight = this.#flights.get(flightId);
    if (!flight || flight.info.exit || flight.info.status !== 'working') return;
    this.#transition(flight, { type: 'screen', shows: 'menu' });
    flight.info.notice = ALLOW_NOTICE;
    this.#pushList(flight);
  }

  /** A call of its that asked the user was not run, though they did not refuse it (#705). */
  setLapsed(flightId: string, lapse: { tool: string; summary: string; allowed: boolean }): void {
    const flight = this.#flights.get(flightId);
    if (!flight || flight.info.exit) return;
    const { tool, summary, allowed } = lapse;
    flight.info.lapsed = { tool, summary, at: this.#now(), ...(allowed ? { allowed } : {}) };
    this.#pushList(flight);
  }

  /** The user has read it. */
  dismissLapsed(flightId: string): void {
    const flight = this.#get(flightId);
    if (!flight.info.lapsed) return;
    delete flight.info.lapsed;
    this.#pushList(flight);
  }

  setMuted(flightId: string, muted: boolean): void {
    const flight = this.#get(flightId);
    if (flight.info.muted === muted) return;
    flight.info.muted = muted;
    this.#pushList(flight);
  }

  /**
   * Keep a flight hands off for the Assistant, or give it back (#538). Only the app sends this (a
   * window or the user's phone); no tool of the Assistant's can.
   */
  setHandsOff(flightId: string, handsOff: boolean): void {
    const flight = this.#get(flightId);
    if ((flight.info.handsOff === true) === handsOff) return;
    if (handsOff) {
      flight.info.handsOff = true;
      // Nothing of the Assistant's goes in any more; what the user queued stays (#707).
      if (flight.queuedByAssistant === 'all') this.#dropQueued(flight);
    } else flight.info.handsOff = undefined;
    this.#pushList(flight);
  }

  /** What the user's "Allow like this" answers cover for a flight (#609); none once it has ended. */
  rememberedRules(flightId: string): PermissionRule[] {
    const flight = this.#flights.get(flightId);
    return !flight || flight.info.exit ? [] : flight.remembered.map((r) => r.rule);
  }

  /** Keep an "Allow like this" answer until the flight ends (#609). Only the app's route calls it. */
  remember(flightId: string, rule: PermissionRule): void {
    const flight = this.#flights.get(flightId);
    if (!flight || flight.info.exit || flight.remembered.length >= MAX_REMEMBERED) return;
    if (flight.remembered.some((r) => sameRule(r.rule, rule))) return;
    this.#setRemembered(flight, [...flight.remembered, { id: randomUUID(), rule }]);
    this.#pushList(flight);
  }

  /** Forget one remembered answer, or all of them: the next call like it asks again (#609). */
  forgetRemembered(flightId: string, id: string | null): void {
    const flight = this.#get(flightId);
    const left = id === null ? [] : flight.remembered.filter((r) => r.id !== id);
    if (left.length === flight.remembered.length) return;
    this.#setRemembered(flight, left);
    this.#pushList(flight);
  }

  #setRemembered(flight: Flight, list: Flight['remembered']): void {
    flight.remembered = list;
    flight.info.remembered = list.length
      ? list.map(({ id, rule }) => ({ id, covers: rememberText(rule) }))
      : undefined;
  }

  /** Rename a flight, or with null go back to its folder name. Saved for resume like any name. */
  setName(flightId: string, name: string | null): void {
    const flight = this.#get(flightId);
    if (flight.info.name === name) return;
    flight.info.name = name;
    this.#pushList(flight);
  }

  /**
   * A constellation member's predicted conflicts, and whether its branch is already in the
   * landing branch (conflicts.ts). Unknown flights are ignored.
   */
  setConflicts(flightId: string, conflicts: FlightConflict[], merged = false): void {
    const flight = this.#flights.get(flightId);
    if (!flight) return;
    const kept = conflicts.slice(0, MAX_CONFLICTS);
    const same =
      JSON.stringify(flight.info.conflicts ?? []) === JSON.stringify(kept) &&
      (flight.info.merged ?? false) === merged;
    if (same) return;
    if (kept.length > 0) flight.info.conflicts = kept;
    else flight.info.conflicts = undefined;
    if (merged) flight.info.merged = true;
    else flight.info.merged = undefined;
    this.#pushList(flight);
  }

  /**
   * A flight's pull request (pr-watch.ts, #643): null when its branch has none yet, undefined when
   * there is nothing to say. Unknown flights are ignored.
   */
  setPr(flightId: string, pr: FlightPr | null | undefined): void {
    const flight = this.#flights.get(flightId);
    if (!flight || JSON.stringify(flight.info.pr) === JSON.stringify(pr)) return;
    flight.info.pr = pr;
    this.#pushList(flight);
  }

  /** How much of the CPU a flight uses, in percent, 0 for nothing worth showing (#715). */
  setCpu(flightId: string, percent: number): void {
    const flight = this.#flights.get(flightId);
    if (!flight || (flight.info.cpu ?? 0) === percent) return;
    if (percent > 0) flight.info.cpu = percent;
    else delete flight.info.cpu;
    this.#pushList(flight);
  }

  /** The flight's worktree was removed; it no longer has one. */
  clearWorktree(flightId: string): void {
    const flight = this.#get(flightId);
    if (flight.info.worktree === null) return;
    flight.info.worktree = null;
    flight.info.worktreeRemoved = true;
    this.#pushList(flight);
  }

  /**
   * Its work was packed for another computer (#687): its row says so, and a resume asks first. A
   * flight closed meanwhile is ignored.
   */
  markMoved(flightId: string, file: string, at = Date.now()): void {
    const flight = this.#flights.get(flightId);
    if (!flight) return;
    flight.info.moved = { at, file };
    this.#pushList(flight);
  }

  /** Its moved work is back in this folder (#690), so it may go on here without a question. */
  clearMoved(root: string): void {
    for (const flight of this.#flights.values()) {
      if (!flight.info.moved || !isInside(flight.info.cwd, root)) continue;
      delete flight.info.moved;
      this.#pushList(flight);
    }
  }

  /** One flight's info; throws FlightError for an unknown id. */
  info(flightId: string): FlightInfo {
    return { ...this.#get(flightId).info };
  }

  /** One flight's info, or undefined for an unknown id: for a lookup that need not copy the list. */
  find(flightId: string): FlightInfo | undefined {
    const flight = this.#flights.get(flightId);
    return flight ? { ...flight.info } : undefined;
  }

  list(): FlightInfo[] {
    return [...this.#flights.values()].map((f) => ({ ...f.info }));
  }

  /**
   * Lines with `query` in them (any case), across every flight's screen and scrollback (#331):
   * newest first within each flight, at most SEARCH_PER_FLIGHT per flight and SEARCH_MAX in all.
   * Each hit is cut to the part around the match.
   */
  async search(query: string): Promise<SearchHit[]> {
    const q = query.toLowerCase();
    const hits: SearchHit[] = [];
    let first = true;
    for (const flight of [...this.#flights.values()]) {
      // A flight's lines at a time, then the event loop's turn: at a hundred flights a search
      // reads about a hundred thousand lines, and hooks and output must not wait for it (#351).
      if (!first) await new Promise<void>((resolve) => setImmediate(resolve));
      first = false;
      const buffer = flight.term.buffer.active;
      let found = 0;
      for (let i = buffer.length - 1; i >= 0 && found < SEARCH_PER_FLIGHT; i--) {
        const text = buffer.getLine(i)?.translateToString(true) ?? '';
        const at = text.toLowerCase().indexOf(q);
        if (at < 0) continue;
        hits.push({ flightId: flight.info.id, line: i, text: excerpt(text, at, q.length) });
        found++;
        if (hits.length >= SEARCH_MAX) return hits;
      }
    }
    return hits;
  }

  /**
   * The last `lines` lines of a flight's screen and scrollback that have text, oldest first, for
   * the Assistant's flight_detail. Throws for an unknown flight.
   */
  tail(flightId: string, lines: number): string[] {
    const buffer = this.#get(flightId).term.buffer.active;
    const out: string[] = [];
    for (let i = buffer.length - 1; i >= 0 && out.length < lines; i--) {
      const text = buffer.getLine(i)?.translateToString(true) ?? '';
      if (text.trim()) out.push(text);
    }
    return out.reverse();
  }

  attach(flightId: string, sub: Subscriber): void {
    const flight = this.#get(flightId);
    trace.debug('flights', 'attach', { flightId }, () => ({
      viewer: sub.viewer === true,
      cols: flight.term.cols,
      rows: flight.term.rows,
    }));
    sub.send({
      type: 'snapshot',
      flightId,
      // The whole mirror, which keeps as much scrollback as a tile (TILE_SCROLLBACK).
      data: loopTime.time('snapshots', () => flight.serializer.serialize()),
      cols: flight.term.cols,
      rows: flight.term.rows,
    });
    flight.subscribers.add(sub);
    // Opened: a sleeping one wakes, unless that failed already, which its row says (#641).
    if (!flight.info.wakeFailed && this.#wake(flight)) this.#pushList(flight);
    if (flight.info.exit) sub.send({ type: 'exited', flightId, exit: flight.info.exit });
  }

  detach(flightId: string, sub: Subscriber): void {
    trace.debug('flights', 'detach', { flightId }, { viewer: sub.viewer === true });
    const flight = this.#flights.get(flightId);
    if (!flight) return;
    if (flight.subscribers.delete(sub)) flight.shownAt = this.#now();
    // Its size goes with it: if it was the PC's tile, a phone still showing the flight sets it.
    if (flight.wanted.delete(sub)) this.#applySize(flight);
  }

  subscribeFlights(sub: Subscriber): void {
    this.#listSubscribers.add(sub);
    sub.send({ type: 'flights', flights: this.#readableList() });
  }

  detachAll(sub: Subscriber): void {
    this.#listSubscribers.delete(sub);
    for (const flight of this.#flights.values()) {
      if (flight.subscribers.delete(sub)) flight.shownAt = this.#now();
      if (flight.wanted.delete(sub)) this.#applySize(flight);
    }
  }

  /** `viewer`: typed on a paired phone or another PC, not at this one. */
  input(flightId: string, data: string, viewer = false): void {
    trace.trace('flights', 'input', { flightId }, () => ({ data }));
    const flight = this.#get(flightId);
    if (flight.info.exit) return;
    // Not up yet; a question Claude Code asks as it starts is answered in its tile, though.
    if (flight.asleep && !flight.local) {
      if (!onlyReports(data)) this.#keysAsleep(flight, flight.asleep, data);
      return;
    }
    if (flight.info.voice && !onlyReports(data) && !this.#dictation(flight, data, viewer)) return;
    if (!onlyReports(data)) flight.keyAt = this.#now();
    // Text typed and not yet sent is a draft; Enter sends it, Ctrl+C, Ctrl+U, or Esc drop it.
    if (/[\r\n]/.test(data) || data === '\x03' || data === '\x15' || data === '\x1b') {
      flight.draftAt = 0;
    } else if (hasPrintable(data)) {
      flight.draftAt = this.#now();
    }
    const typing = flight.typing;
    if (typing && !typing.entered && data !== '\r') typing.usersToo = true;
    if (data === '\r' && typing && !typing.entered && flight.drawn) {
      typing.entered = true;
      typing.tries = 0;
      this.#later(() => this.#checkTaken(flightId, typing), PROMPT_TAKEN_MS);
    }
    loopTime.time('terminal input', () => ignoreIfExited(() => flight.pty.write(data)));
    const resting = flight.local !== undefined || AT_REST.includes(flight.info.status);
    if (data === '\r' && resting) flight.touched = 'sent';
    else flight.touched ??= 'keys';
    this.#lookSoon(flight);
  }

  /**
   * Keys for the Assistant while Claude Code's dictation is on (#698). Space in its empty box starts
   * it, and the next one ends it and sends what was said, with no Enter: that tap is the user
   * sending it. Any other key ends the dictation. False for a Space that must not reach Claude: one
   * tapped on another device would open the microphone of this PC.
   */
  #dictation(flight: Flight, data: string, viewer: boolean): boolean {
    if (data !== ' ') {
      delete flight.spoken;
      return true;
    }
    // One that ran out by itself is over: this tap starts anew.
    if (flight.spoken && !this.#dictates(flight)) delete flight.spoken;
    if (!flight.spoken) {
      const { shows, text } = this.#screen(flight);
      if ((shows !== 'prompt' && shows !== 'busy') || text !== '') return true;
    }
    if (viewer) return false;
    const sent = flight.spoken !== undefined;
    flight.spoken = { at: this.#now(), sent };
    if (sent) for (const listener of this.#spokenListeners) listener(flight.info.id);
    return true;
  }

  /**
   * Whether the user may still be dictating: for as long as Claude Code goes on without a word, and
   * up to its own limit while the box holds words or it says that it listens. Pasting now would end
   * the dictation, and send what was said so far with the paste.
   */
  #dictates(flight: Flight): boolean {
    if (!flight.spoken) return false;
    const age = this.#now() - flight.spoken.at;
    if (age < SPOKEN_SILENCE_MS) return true;
    if (age >= SPOKEN_MAX_MS) return false;
    return (
      this.#screen(flight).text !== '' ||
      this.#screenLines(flight, 0).some((l) => l.includes('tap to send'))
    );
  }

  /** What the flight's screen shows where Claude's prompt box belongs (prompt-box.ts). */
  #screen(flight: Flight): PromptLook {
    const buffer = flight.term.buffer.active;
    const from = Math.max(0, buffer.baseY - ABOVE_SCREEN);
    const look = lookAtPrompt(this.#screenLines(flight), {
      x: buffer.cursorX,
      y: buffer.baseY - from + buffer.cursorY,
    });
    if (look.shows !== 'blank' && look.shows !== 'other') flight.boxSeen = true;
    return look;
  }

  #screenLines(flight: Flight, above = ABOVE_SCREEN): string[] {
    const buffer = flight.term.buffer.active;
    const lines: string[] = [];
    // With some lines above it: in a small tile the top of a long prompt's box scrolls off.
    const from = Math.max(0, buffer.baseY - above);
    for (let i = from; i < buffer.baseY + flight.term.rows; i++) {
      lines.push(buffer.getLine(i)?.translateToString(true) ?? '');
    }
    return lines;
  }

  /**
   * Why nothing may be typed into the flight's terminal now, whatever its status says, or null
   * (#682): Claude's prompt box is not there to take it, and an Enter could choose an option.
   */
  #closed(flight: Flight): string | null {
    if (flight.info.local === 'menu') return MENU_OPEN;
    if (flight.info.local === 'command') return COMMAND_RUNS;
    if (!flight.drawn) return null;
    const { shows } = this.#screen(flight);
    if (shows === 'other') return MENU_OPEN;
    if (shows === 'shell') return 'its prompt is in shell mode, where it would run as a command';
    // Just after a turn its own Stop hooks can still run: Claude Code holds a prompt until then.
    if (shows === 'busy' && flight.touched === 'sent') return COMMAND_RUNS;
    return null;
  }

  /** Look at the screen of a flight at rest a moment from now, once however often it is asked. */
  #lookSoon(flight: Flight): void {
    if (flight.looking || !flight.drawn || flight.info.signIn) return;
    if (!flight.local && !AT_REST.includes(flight.info.status)) return;
    flight.looking = true;
    const id = flight.info.id;
    this.#later(() => {
      const again = this.#flights.get(id);
      if (!again) return;
      again.looking = false;
      this.#lookNow(again);
    }, LOOK_MS);
  }

  /**
   * Before its session starts Claude Code can ask the user something, such as whether they trust
   * the folder, and sends no hook until it is answered (#706). Such a question on the screen, in
   * two looks, makes the flight needs-you; from there it is a menu like any other.
   */
  #lookAtStart(flight: Flight, seen: 'trust' | 'choice' | null = null): void {
    const { info } = flight;
    if (flight.looking || info.signIn || info.choosing || info.status !== 'starting') return;
    flight.looking = true;
    const id = info.id;
    this.#later(() => {
      const again = this.#flights.get(id);
      if (!again) return;
      again.looking = false;
      if (again.hooked || again.info.exit || again.info.status !== 'starting') return;
      const asks =
        this.#screen(again).shows === 'other' ? startupQuestion(this.#screenLines(again)) : null;
      if (asks === null) return;
      if (asks !== seen) return this.#lookAtStart(again, asks);
      again.boxSeen = true;
      again.touched = 'keys';
      again.local = { from: 'starting' };
      again.info.local = 'menu';
      this.#transition(again, { type: 'screen', shows: 'menu' });
      again.info.notice = STARTUP_NOTICE[asks];
      this.#pushList(again);
    }, STARTUP_LOOK_MS);
  }

  /**
   * A menu open, or a local command running, in a flight at rest is its status until the prompt
   * box is back (#682). Two looks must agree, so a screen caught half drawn changes nothing.
   */
  #lookNow(flight: Flight): void {
    if (flight.info.exit || (!flight.local && !AT_REST.includes(flight.info.status))) return;
    const known = flight.boxSeen;
    const { shows } = this.#screen(flight);
    if (shows === 'blank' || (shows === 'other' && !known)) return;
    // A prompt FlightDirector typed is not a command: its hook is on its way.
    const prompting = flight.typing?.entered === true && !flight.typing.command;
    const running = shows === 'busy' && flight.touched === 'sent' && !prompting;
    const now = shows === 'other' ? 'menu' : running ? 'command' : 'prompt';
    if (now === (flight.info.local ?? 'prompt')) {
      delete flight.odd;
      return;
    }
    if (flight.odd !== now) {
      flight.odd = now;
      this.#lookSoon(flight);
      return;
    }
    delete flight.odd;
    if (now === 'prompt') {
      const back = flight.local?.from ?? 'idle';
      delete flight.local;
      delete flight.info.local;
      flight.touched = 'keys';
      this.#transition(flight, { type: 'screen', shows: 'prompt', back });
      // Held while it could not be typed.
      this.#flushQueued(flight);
    } else {
      // The user is at its tile: a finished turn is no news once they are done there.
      const status = flight.info.status === 'done' ? 'idle' : flight.info.status;
      flight.local ??= { from: status };
      flight.info.local = now;
      this.#transition(flight, { type: 'screen', shows: now });
      if (now === 'menu') flight.info.notice = MENU_NOTICE;
    }
    this.#pushList(flight);
  }

  /** The tools of the flight's calls waiting on the user (a permission prompt, a question). */
  waitingTools(flightId: string): string[] {
    return (this.#flights.get(flightId)?.waiting ?? []).map((w) => w.tool);
  }

  /**
   * Whether the user seems to be writing a prompt in this flight: something was typed in its
   * tile and not sent, within the last DRAFT_MS. Text pasted now would be sent with theirs.
   */
  hasDraft(flightId: string): boolean {
    const flight = this.#flights.get(flightId);
    if (!flight) return false;
    if (this.#dictates(flight)) return true;
    return flight.draftAt > 0 && this.#now() - flight.draftAt < DRAFT_MS;
  }

  /**
   * A tile's size. The flight's terminal takes the size the PC's tile asked for last; a phone's
   * (`sub.viewer`) counts only while no tile at the PC shows the flight. Each phone showing it is
   * told the size the terminal has, and whether to follow it.
   */
  resize(flightId: string, cols: number, rows: number, sub?: Subscriber): void {
    const flight = this.#get(flightId);
    if (flight.info.exit) return;
    trace.debug(
      'flights',
      'resize asked',
      { flightId },
      { cols, rows, viewer: sub?.viewer === true },
    );
    if (!sub) {
      this.#setSize(flight, cols, rows);
      return;
    }
    // A phone's tile measured before its screen was laid out asks for a few columns: never a
    // size to give a terminal. It is left unanswered; the tile asks again once it has its room.
    if (sub.viewer && (cols < MIN_PHONE_COLS || rows < MIN_PHONE_ROWS)) return;
    // Asked again, it is the latest: last in the map.
    flight.wanted.delete(sub);
    flight.wanted.set(sub, { cols, rows });
    this.#applySize(flight);
  }

  #setSize(flight: Flight, cols: number, rows: number): void {
    if (flight.term.cols === cols && flight.term.rows === rows) return;
    trace.info('flights', 'resized', { flightId: flight.info.id }, () => ({
      from: { cols: flight.term.cols, rows: flight.term.rows },
      to: { cols, rows },
    }));
    loopTime.time('terminal resize', () => ignoreIfExited(() => flight.pty.resize(cols, rows)));
    flight.term.resize(cols, rows);
  }

  #applySize(flight: Flight): void {
    if (flight.info.exit) return;
    let pc: { cols: number; rows: number } | null = null;
    let phone: { cols: number; rows: number } | null = null;
    for (const [sub, size] of flight.wanted) {
      if (sub.viewer) phone = size;
      else pc = size;
    }
    const size = pc ?? phone;
    if (size) this.#setSize(flight, size.cols, size.rows);
    const { cols, rows } = flight.term;
    for (const [sub, asked] of flight.wanted) {
      if (!sub.viewer) continue;
      sub.send({
        type: 'size',
        flightId: flight.info.id,
        cols,
        rows,
        follow: asked.cols !== cols || asked.rows !== rows,
      });
    }
  }

  /** When this run of it began, and how many prompts FlightDirector typed or queued (#691). */
  marks(flightId: string): Readonly<{ startedAt: number; prompts: number }> {
    return this.#get(flightId).marks;
  }

  /** What Claude last said when a turn of this flight ended, if one has in this run (#508). */
  lastMessage(flightId: string): string | undefined {
    return this.#get(flightId).lastMessage;
  }

  /**
   * End a running flight at the user's request. It stays resumable (see resumableRecords), and
   * its exit counts as exited, not error.
   */
  stop(flightId: string): void {
    const flight = this.#get(flightId);
    if (flight.info.exit) return;
    flight.info.stopped = true;
    // Asleep there is no program to end, or it is ending already (#exited).
    if (flight.asleep && flight.pty === NO_PTY) {
      if (flight.asleep.falling) this.#pushList(flight);
      else this.#ended(flight, 0);
      return;
    }
    this.#pushList(flight);
    try {
      loopTime.time('end a terminal', () => ignoreIfExited(() => flight.pty.kill()));
    } catch (err) {
      // Still running, and not stopped by the user: a crash later must show as one.
      flight.info.stopped = false;
      this.#pushList(flight);
      // Logged with its stack, and answered as a refusal rather than a 500 (#399).
      console.error(`daemon: could not stop flight ${flightId}:`, err);
      throw new FlightError(`The flight could not be stopped: ${errorText(err)}`);
    }
  }

  /** Forget an exited flight: it leaves the list and is no longer offered for resume. */
  remove(flightId: string): void {
    const flight = this.#get(flightId);
    if (!flight.info.exit) throw new FlightError('Stop the flight before closing it.');
    trace.info('flights', 'closed', { flightId });
    this.#flights.delete(flightId);
    this.#tokens?.forget(flightId);
    flight.subscribers.clear();
    flight.wanted.clear();
    flight.term.dispose();
    this.#pushList();
  }

  /**
   * Windows is signing the user out: it may end the flights before the daemon, and a flight that
   * ends from here on ends for that, whatever its exit code (#713). The user can still cancel it.
   */
  windowsEnding(): void {
    this.#endingUntil = this.#now() + WINDOWS_ENDING_MS;
  }

  shutdown(): void {
    for (const flight of this.#flights.values()) {
      // One PTY that cannot be killed must not leave the others running or cut off the
      // shutdown's last writes: log it and go on.
      try {
        if (!flight.info.exit) ignoreIfExited(() => flight.pty.kill());
      } catch (err) {
        console.error(`daemon: could not kill flight ${flight.info.id} on shutdown:`, err);
      }
      flight.term.dispose();
    }
  }

  /**
   * Type the pending first prompt as one paste, then Enter a moment later. Returns whether there
   * was one; it is typed at most once.
   */
  #typePrompt(flight: Flight): boolean {
    if (flight.prompt === null) return false;
    // Claude draws its prompt box a moment after SessionStart, or a dialog of its own first: the
    // prompt stays pending until the box is there (#682).
    if (this.#closed(flight)) {
      const id = flight.info.id;
      // A dialog that stays needs the user: the next looks make it the flight's status.
      flight.firstTries = (flight.firstTries ?? 0) + 1;
      if (flight.firstTries > FIRST_TRIES) {
        flight.boxSeen = true;
        this.#lookSoon(flight);
      }
      this.#later(() => {
        const again = this.#flights.get(id);
        if (again && !again.info.exit && this.#typePrompt(again)) this.#pushList(again);
      }, LOOK_MS);
      return false;
    }
    const prompt = flight.prompt;
    flight.prompt = null;
    flight.info.promptPending = false;
    this.#paste(flight.info.id, prompt);
    return true;
  }

  /**
   * Whether a prompt can be typed into the flight: 'now'; 'wait' a moment (a prompt it was just
   * sent is not taken yet, or, for one FlightDirector types itself, the user is typing in its
   * tile); or 'never' until its status changes (exited, not idle or done, or, for one
   * FlightDirector types, its first prompt still waits to be sent). The one rule for every
   * caller (#426): the user's prompt, the queue, continue, the Assistant, the repeat, and mail.
   */
  #readiness(flight: Flight, auto: boolean): 'now' | 'wait' | 'never' {
    // A background flight with only shells still running takes one too (#555).
    if (flight.info.exit) return 'never';
    if (flight.asleep) return 'wait';
    // Not between a Stop and the end of the turn it stops: it would be sent as that ends (#694).
    if (flight.stopping) return 'wait';
    if (!takesPrompt(flight.info) && (auto || !steerable(flight))) return 'never';
    if (auto && flight.info.promptPending) return 'never';
    if (flight.promptUntil > this.#now()) return 'wait';
    if (auto && this.hasDraft(flight.info.id)) return 'wait';
    // Its status can lag behind its screen, or miss a menu altogether (#682).
    if (this.#closed(flight)) return 'wait';
    return 'now';
  }

  /**
   * Type a prompt as one paste, then Enter once Claude's prompt box shows it (#682), so no Enter
   * ever reaches a menu that opened meanwhile.
   */
  #paste(id: string, prompt: string): void {
    const flight = this.#flights.get(id);
    if (!flight) return;
    this.#settle(flight, null);
    flight.marks.prompts++;
    flight.promptUntil = this.#now() + PROMPT_IN_FLIGHT_MS;
    delete flight.info.notTaken;
    const typing: Typing = {
      text: prompt,
      before: flight.drawn ? this.#screen(flight).text : '',
      command: /^\s*[/!#]/.test(prompt),
      tries: 0,
      entered: false,
      settled: [],
    };
    this.input(id, promptPaste(prompt));
    flight.typing = typing;
    this.#later(() => this.#pressEnter(id, typing), PROMPT_ENTER_DELAY_MS);
  }

  #pressEnter(id: string, typing: Typing): void {
    const flight = this.#flights.get(id);
    if (!flight || flight.typing !== typing || typing.entered) return;
    if (flight.drawn) {
      const { shows, text } = this.#screen(flight);
      const there =
        (shows === 'prompt' || shows === 'busy') && text !== '' && text !== typing.before;
      if (!there) {
        typing.tries++;
        if (typing.tries === ENTER_TRIES) {
          this.#notTaken(
            flight,
            shows === 'other' ? MENU_OPEN : "it never showed in Claude's prompt box",
          );
        }
        if (typing.tries < ENTER_TRIES) {
          flight.promptUntil = this.#now() + PROMPT_IN_FLIGHT_MS;
          this.#later(() => this.#pressEnter(id, typing), ENTER_RETRY_MS);
        } else if (typing.tries < ENTER_TRIES + LATE_TRIES && !typing.usersToo) {
          // Said by now, but a PC at its limit can take longer to show it.
          flight.typing = typing;
          this.#later(() => this.#pressEnter(id, typing), 1000);
        }
        return;
      }
      if (typing.tries >= ENTER_TRIES) {
        if (typing.usersToo) return;
        delete flight.info.notTaken;
        this.#pushList(flight);
      }
    }
    this.input(id, '\r');
    // No screen to tell by, or no UserPromptSubmit to wait for.
    if (!flight.drawn || typing.command || !flight.hooked) this.#settle(flight, null);
  }

  /** The time Claude has to take a prompt is up: its UserPromptSubmit would have settled it. */
  #checkTaken(id: string, typing: Typing): void {
    const flight = this.#flights.get(id);
    if (!flight || flight.typing !== typing) return;
    // Claude Code holds it until what runs now is over; or its hook is slow to come.
    const { shows, text } = this.#screen(flight);
    typing.tries++;
    // Nothing runs yet, whether its text is gone from the box or still there: on a busy PC both
    // the Enter and the hook can take a few seconds more (#728).
    const maybe = shows === 'prompt' && typing.tries <= SENT_TRIES;
    if (maybe || (shows === 'busy' && typing.tries < TAKEN_TRIES)) {
      this.#later(() => this.#checkTaken(id, typing), 1000);
      return;
    }
    if (shows === 'busy' || (!flight.local && !AT_REST.includes(flight.info.status))) {
      this.#settle(flight, null);
      return;
    }
    const why =
      text === '' ? 'Claude has not started on it' : 'its text is still in the prompt box';
    this.#notTaken(flight, shows === 'other' ? MENU_OPEN : why);
  }

  /**
   * A typed prompt Claude has not taken in time (#682): said on the flight's row, in seconds. It
   * can still go in by itself, so what was typed is kept until Claude's next prompt tells (#728).
   */
  #notTaken(flight: Flight, why: string): void {
    console.warn(
      `daemon: flight ${flight.info.id} has not taken the prompt typed into it yet: ${why}`,
    );
    const text = flight.typing?.text;
    if (text !== undefined && !flight.unsure?.includes(text)) {
      flight.unsure = [...(flight.unsure ?? []), text];
    }
    flight.promptUntil = 0;
    flight.info.notTaken = { at: this.#now(), why };
    this.#settle(flight, why);
    this.#pushList(flight);
  }

  #settle(flight: Flight, why: string | null): void {
    const typing = flight.typing;
    delete flight.typing;
    for (const told of typing?.settled.splice(0) ?? []) told(why);
  }

  /**
   * Resolves once it is known whether Claude took the prompt typed last (#682): null when it did,
   * or nothing says otherwise, else why not. Within about ten seconds; longer only while
   * something still runs in the flight.
   */
  promptSettled(flightId: string): Promise<string | null> {
    const flight = this.#flights.get(flightId);
    if (flight?.asleep && flight.queued !== undefined) {
      return new Promise((resolve) => {
        flight.wakers = [...(flight.wakers ?? []), resolve];
        this.#later(() => resolve(STILL_WAKING), WAKE_TOLD_MS);
      });
    }
    const typing = flight?.typing;
    if (!typing) return Promise.resolve(null);
    return new Promise((resolve) => typing.settled.push(resolve));
  }

  /** Apply the status reducer; returns whether the status changed. */
  #transition(flight: Flight, event: StatusEvent): boolean {
    let current = flight.info.status;
    let ended = false;
    if (flight.local && event.type !== 'screen') {
      // A menu is open or a local command runs (#682): what it goes back to can change, but only
      // a hook that says itself what the flight does, or its exit, ends that.
      if (event.type === 'continue') {
        flight.local.from = nextStatus(flight.local.from, event);
        return false;
      }
      if (event.type === 'seen' || event.type === 'answered') return false;
      // It asked something before its session started (#706), which has started now.
      if (event.type === 'hook' && event.payload.hook_event_name === 'SessionStart') {
        flight.local.from = nextStatus(flight.local.from, event);
      }
      if (event.type === 'hook' && !endsLocal(event.payload)) return false;
      current = flight.local.from;
      delete flight.local;
      delete flight.info.local;
      ended = true;
    }
    const next = nextStatus(
      current,
      event,
      flight.waiting.length,
      flight.waiting.some((w) => w.tool === ASK_TOOL),
      flight.resting,
    );
    // Whatever ended needs-you (the turn, a new prompt, the exit) ended its waiting calls too.
    if (next !== 'needs-you') flight.waiting = [];
    // What it goes back to once a subagent's call that outlived the turn is answered (#681).
    flight.resting =
      flight.waiting.length === 0
        ? null
        : event.type === 'hook'
          ? nextResting(flight.resting, current, event.payload, flight.waiting.length)
          : flight.resting;
    if (next === flight.info.status) return ended;
    trace.info('flights', 'status', { flightId: flight.info.id }, () => ({
      from: flight.info.status,
      to: next,
      cause: event.type === 'hook' ? event.payload.hook_event_name : event.type,
    }));
    flight.info.status = next;
    flight.info.statusSince = this.#now();
    if (next !== 'needs-you') flight.info.notice = null;
    return true;
  }

  /** Called with every hook event for a known flight. */
  onHook(listener: (flightId: string, payload: HookPayload) => void): void {
    this.#hookListeners.add(listener);
  }

  /** Send a message to every client subscribed to the flight list. */
  announce(msg: ServerMessage): void {
    for (const sub of this.#listSubscribers) sub.send(msg);
  }

  /** Called after any change to the flight list: a flight added, exited, or changed. */
  onChange(listener: () => void): void {
    this.#changeListeners.add(listener);
  }

  /**
   * Tell the listeners and the boards. With the flights that changed, the boards get each of
   * those alone (a `flight` message); with none, a flight was added or closed, and they get the
   * whole list.
   */
  #pushList(...changed: Flight[]): void {
    for (const flight of changed) {
      flight.version++;
      this.#changed.add(flight.info.id);
    }
    if (changed.length === 0) this.#wholeList = true;
    loopTime.time('flight change listeners', () => {
      for (const listener of this.#changeListeners) guarded(listener, 'a flight');
    });
    // The boards hear once per turn of the event loop, as things are then: a burst of hook
    // changes (a hundred flights' worth) costs one push, not one each (#340).
    if (this.#listPushQueued) return;
    this.#listPushQueued = true;
    this.#soon(() => {
      this.#listPushQueued = false;
      const whole = this.#wholeList;
      const ids = [...this.#changed];
      this.#wholeList = false;
      this.#changed.clear();
      if (this.#listSubscribers.size === 0) return;
      const msgs: ServerMessage[] = [];
      if (!whole) {
        for (const id of ids) {
          const flight = this.#flights.get(id);
          if (!flight) continue;
          const sent = this.#readable(flight);
          // One the board cannot read goes as it does in the whole list: left out of it.
          if (sent === null) {
            msgs.length = 0;
            break;
          }
          msgs.push({ type: 'flight', flight: sent });
        }
      }
      if (whole || (ids.length > 0 && msgs.length === 0)) {
        msgs.length = 0;
        msgs.push({ type: 'flights', flights: this.#readableList() });
      }
      loopTime.time('board push', () => {
        for (const msg of msgs) for (const sub of this.#listSubscribers) sub.send(msg);
      });
    });
  }
  #listPushQueued = false;
  /** Flights changed since the boards last heard, each to be sent alone. */
  readonly #changed = new Set<string>();
  /** A flight was added or closed since the boards last heard: they get the whole list. */
  #wholeList = false;
  /** Each flight's info as last sent, checked against the board schema, by its version (#340). */
  readonly #sent = new Map<string, { version: number; info: FlightInfo | null }>();

  /** The flight's info as the board can read it, or null when it cannot (see readable). */
  #readable(flight: Flight): FlightInfo | null {
    const id = flight.info.id;
    const kept = this.#sent.get(id);
    if (kept?.version === flight.version) return kept.info;
    const info = readable([{ ...flight.info }])[0] ?? null;
    this.#sent.set(id, { version: flight.version, info });
    return info;
  }

  /** The flight list as the board can read it, each flight checked only once per change. */
  #readableList(): FlightInfo[] {
    for (const id of this.#sent.keys()) if (!this.#flights.has(id)) this.#sent.delete(id);
    const list: FlightInfo[] = [];
    for (const flight of this.#flights.values()) {
      const info = this.#readable(flight);
      if (info) list.push(info);
    }
    return list;
  }

  #get(flightId: string): Flight {
    const flight = this.#flights.get(flightId);
    // No id in the message: it reaches the board and the Assistant as it is (#655).
    if (!flight) throw new UnknownFlightError('That flight is no longer on the board.');
    return flight;
  }
}

/**
 * Whether typed data holds a character that shows in the prompt. Escape sequences do not count:
 * arrow keys, focus reports, the marks around a paste (the pasted text between them does), and
 * the terminal's own answers to the program's questions (colours, size, device), which arrive
 * the same way as typing.
 */
export function hasPrintable(data: string): boolean {
  let i = 0;
  while (i < data.length) {
    const c = data.charCodeAt(i);
    if (c !== 27) {
      if (c >= 32 && c !== 127) return true;
      i++;
      continue;
    }
    const kind = data[i + 1];
    i += 2;
    if (kind === '[') {
      // CSI: parameters, then one final byte from @ to ~.
      while (i < data.length && (data.charCodeAt(i) < 0x40 || data.charCodeAt(i) > 0x7e)) i++;
      i++;
    } else if (kind === 'O') {
      i++;
    } else if (kind === ']' || kind === 'P' || kind === '^' || kind === '_' || kind === 'X') {
      // A string (OSC, DCS, and the like), up to BEL or ESC \.
      while (i < data.length && data.charCodeAt(i) !== 7) {
        if (data.charCodeAt(i) === 27 && data[i + 1] === '\\') {
          i++;
          break;
        }
        i++;
      }
      i++;
    }
    // Anything else was Alt with one key, which moves the cursor or edits: not new text.
  }
  return false;
}

/** What a waking program starts from: nothing drawn, and nothing seen of it. */
const freshRun = () => ({ startedAt: 0, drew: false, ready: 0, asking: 0 });

/** RIS: a terminal empty as a new one. */
const RESET_TERMINAL = '\x1bc';
const PASTE_START = '\x1b[200~';
// biome-ignore lint/suspicious/noControlCharactersInRegex: control sequences are what it matches
const CONTROL_SEQUENCE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|O.|\][^\x07\x1b]*(?:\x07|\x1b\\))/g;

/** DBG_TERMINATE_PROCESS: what Windows ends programs with when the user signs out (#713). */
const ENDED_BY_WINDOWS = 0x40010004;
/** How long a sign-out that Windows announced can take, with a program that holds it up. */
const WINDOWS_ENDING_MS = 2 * 60_000;

/** How long unsent typing counts as a draft (see FlightRegistry.hasDraft). */
export const DRAFT_MS = 60_000;
/** Claude Code ends a dictation after a minute without a word, or after ten (#698); and a little. */
export const SPOKEN_SILENCE_MS = 65_000;
export const SPOKEN_MAX_MS = 10.5 * 60_000;

/**
 * The exit code to keep for a flight. node-pty on Windows can report none: after a kill, the
 * PTY's socket often closes before the process's exit code is known. The board needs a number, so
 * a flight FlightDirector stopped counts as a clean exit and any other as a failed one.
 */
export function exitCodeOr(code: unknown, stopped: boolean): number {
  if (typeof code === 'number' && Number.isInteger(code)) return code;
  return stopped ? 0 : 1;
}

const reported = new Set<string>();

/**
 * The flight list as the board can read it. The board drops a message that fails the shared
 * schema, which would leave it showing old state for every flight. So a flight whose info does
 * not pass is sent without the fields at fault when they are optional extras; with a made-up exit
 * code when its exit is at fault; and is left out of the list when neither makes it pass. Which
 * of the three is logged, once per fault.
 */
export function readable(flights: FlightInfo[]): FlightInfo[] {
  const sent: FlightInfo[] = [];
  for (const info of flights) {
    const parsed = FlightInfoSchema.safeParse(info);
    if (parsed.success) {
      sent.push(info);
      continue;
    }
    const keys = [...new Set(parsed.error.issues.map((i) => String(i.path[0])))];
    const copy = { ...info } as Record<string, unknown>;
    for (const key of keys) delete copy[key];
    let outcome = 'sent without the fields at fault';
    if (!FlightInfoSchema.safeParse(copy).success) {
      // A required field is at fault. An exit can be repaired; anything else cannot be guessed.
      if (keys.includes('exit')) {
        copy.exit = { exitCode: exitCodeOr(info.exit?.exitCode, info.stopped === true) };
        outcome = 'sent with its exit code repaired';
      }
      if (!FlightInfoSchema.safeParse(copy).success) outcome = 'left out of the list';
    }
    const name = typeof info.name === 'string' ? info.name : path.basename(String(info.cwd));
    const what = `${name} (${info.id}): ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`;
    if (!reported.has(what) && reported.size < 200) {
      reported.add(what);
      console.error(`daemon: a flight did not pass the board schema, ${outcome}:`, what);
    }
    if (outcome !== 'left out of the list') sent.push(copy as FlightInfo);
  }
  return sent;
}

/**
 * node-pty throws when a PTY has exited but its exit event has not been handled yet (for example
 * a resize from a tile in that moment). The exit arrives right after; until then, ignore it.
 */
function ignoreIfExited(action: () => void): void {
  try {
    action();
  } catch (err) {
    if (!(err instanceof Error && /exited/i.test(err.message))) throw err;
  }
}

/**
 * Runs a listener and logs what it throws. Listeners (missions, the git panel, saving for resume)
 * run inside hook requests and PTY exit events: one that throws must not lose the flight's own
 * state change, fail the hook, or escape from an exit event, where nothing would catch it and the
 * daemon would end with every flight.
 */
function broadcast(flight: Flight, msg: ServerMessage): void {
  for (const sub of flight.subscribers) sub.send(msg);
}
