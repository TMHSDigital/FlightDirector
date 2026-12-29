import { z } from 'zod';
import { ABSOLUTE_PATH, MAX_MEMBER_CAP, PERMISSION_MODES } from './limits.js';
import { MovedMark } from './move.js';
import { ASSISTANT_LEVELS, AssistantRepeat, Settings } from './settings.js';
import { SignInState } from './sign-in.js';
import { PlanUsage } from './usage.js';
import { MAX_WORKTREE_FILES, NotCopied } from './worktree-setup.js';

// Daemon startup: the single JSON line the daemon prints on stdout once it is listening.

export const DaemonReady = z.object({
  type: z.literal('ready'),
  port: z.number().int().min(1).max(65535),
  token: z.string().min(32),
});
export type DaemonReady = z.infer<typeof DaemonReady>;

// What Electron main hands the renderer through preload so it can reach the daemon.
export const DaemonConnection = z.object({
  port: z.number().int().min(1).max(65535),
  token: z.string().min(32),
  // Dev only: one flight per folder, from FD_DEV_CWD (pnpm dev). Usually empty.
  devCwds: z.array(z.string().min(1)),
  /**
   * On a phone only (docs/SPEC.md, Device access): where the page came from, the PC's tailnet
   * name, which it talks to in place of 127.0.0.1. The token is then the phone's own.
   */
  origin: z
    .string()
    .max(300)
    .regex(/^https?:\/\/[A-Za-z0-9.-]+(?::\d+)?$/)
    .optional(),
});
export type DaemonConnection = z.infer<typeof DaemonConnection>;

// HTTP

/** Lines of scrollback a tile keeps, so the daemon's attach snapshot sends no more than that. */
export const TILE_SCROLLBACK = 1000;

/** Characters in one `input` message. The client splits a longer paste into several. */
export const INPUT_MAX = 65536;

/** The daemon makes these (UUIDs), and they go into paths and URLs, so only plain characters. */
export const FlightId = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);
export type FlightId = z.infer<typeof FlightId>;

// Flags that load config (--settings, --mcp-config, --plugin-dir, ...) can run arbitrary
// commands through hooks or MCP servers, so claudeArgs are allowlisted, never denylisted.
// Each allowed flag takes exactly one value as the next argument. The daemon sets
// --settings and --resume itself.
const ALLOWED_CLAUDE_FLAGS = new Set(['--permission-mode', '--model', '--add-dir']);

/**
 * Claude in Chrome for a flight (`claude --chrome`): it may drive the user's own Chrome through
 * the Claude in Chrome extension, with their sign-ins. It takes no value; the forms write it
 * after the others that do. Never for a mission's flights.
 */
export const CHROME_FLAG = '--chrome';

/**
 * A flight without the user's own MCP servers (#777): Claude Code then uses only those of an
 * --mcp-config, which only the daemon passes (a member's board). It takes no value, and loads
 * nothing, so it is allowed though it is about config.
 */
export const NO_MCP_FLAG = '--strict-mcp-config';

/** Whether a flight with these flags starts without the user's MCP servers. */
export const leavesOutMcp = (args: readonly string[] | undefined): boolean =>
  args?.includes(NO_MCP_FLAG) ?? false;

const FLAGS_WITH_NO_VALUE: ReadonlySet<string> = new Set([CHROME_FLAG, NO_MCP_FLAG]);

/** Whether a flight with these flags may use Claude in Chrome. */
export const usesChrome = (args: readonly string[] | undefined): boolean =>
  args?.includes(CHROME_FLAG) ?? false;

/** Why `args` may not be passed to `claude`, or null if every flag is allowlisted. */
export function claudeArgsError(args: readonly string[]): string | null {
  const given = new Set<string>();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i] as string;
    if (FLAGS_WITH_NO_VALUE.has(flag)) {
      if (given.has(flag)) return `${flag} is given twice`;
      given.add(flag);
      // It takes no value: the next argument is the next flag.
      i -= 1;
      continue;
    }
    if (!ALLOWED_CLAUDE_FLAGS.has(flag)) return `claude argument not allowed: ${flag}`;
    const value = args[i + 1];
    if (value === undefined || value === '' || value.startsWith('-')) {
      return `${flag} needs a value`;
    }
    // A mode, a model name, or a folder never holds one, and a line break would end the command
    // line an npm claude.cmd shim runs under cmd.exe.
    if ([...value].some((c) => c < ' ' || c === '\x7f')) {
      return `${flag} has a control character in its value`;
    }
    if (flag === '--permission-mode' && !(PERMISSION_MODES as readonly string[]).includes(value)) {
      return `--permission-mode not allowed: ${value} (one of ${PERMISSION_MODES.join(', ')})`;
    }
    if (flag === '--add-dir' && !ABSOLUTE_PATH.test(value)) {
      return `--add-dir must be an absolute path: ${value}`;
    }
  }
  return null;
}

/**
 * A flight's options as claude flags, the one way every form and tool writes them (#632): a
 * permission mode, a model, extra folders, and last the flags with no value.
 */
export function claudeFlags(o: {
  mode?: string | undefined;
  model?: string | undefined;
  addDirs?: readonly string[] | undefined;
  chrome?: boolean | undefined;
  noMcp?: boolean | undefined;
}): string[] {
  return [
    ...(o.mode ? ['--permission-mode', o.mode] : []),
    ...(o.model ? ['--model', o.model] : []),
    ...(o.addDirs ?? []).flatMap((dir) => ['--add-dir', dir]),
    ...(o.chrome ? [CHROME_FLAG] : []),
    ...(o.noMcp ? [NO_MCP_FLAG] : []),
  ];
}

/** Every value given after `flag` in `args`, in order. */
export function flagValues(args: readonly string[] | undefined, flag: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < (args?.length ?? 0); i++) {
    const value = args?.[i + 1];
    if (args?.[i] === flag && value !== undefined) out.push(value);
  }
  return out;
}

/** The value after `flag` in `args`, or ''. */
export function flagValue(args: readonly string[] | undefined, flag: string): string {
  const i = args?.indexOf(flag) ?? -1;
  return i >= 0 ? (args?.[i + 1] ?? '') : '';
}

/** Tile accent colors: a launch's flights take them in order unless a template sets one. */
export const FLIGHT_COLORS = [
  '#4e94ce',
  '#c586c0',
  '#4ec9b0',
  '#dcdcaa',
  '#ce9178',
  '#9cdcfe',
  '#d16969',
  '#b5cea8',
] as const;

export const FlightColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);

/** A display name for a flight; the folder name is used when there is none. */
export const FlightName = z.string().trim().min(1).max(80);

/** A first prompt, typed into the flight once Claude is ready. */
export const FirstPrompt = z.string().trim().min(1).max(20_000);
/** The most text held for one flight's next turn, queued prompts joined (#344). */
export const MAX_QUEUED_PROMPT = 20_000;

/** Extra `claude` flags, checked against the allowlist. */
export const ClaudeArgs = z
  .array(z.string().max(4096))
  .max(64)
  .superRefine((args, ctx) => {
    const error = claudeArgsError(args);
    if (error) ctx.addIssue({ code: 'custom', message: error });
  });

/**
 * A branch or base ref for a worktree. Stricter than git (which the daemon also asks, through
 * check-ref-format): letters and digits of any script (and their accents), and . _ / - only,
 * never starting with - (so it can never be read as an option), no "..", "//", "@{", or a
 * trailing "/" or ".", and no part between slashes that starts with "." or ends with ".lock" (git
 * refuses both). A branch such as `développement` or `разработка` is a valid one (#579).
 */
export const BranchName = z
  .string()
  .min(1)
  .max(200)
  .regex(
    /^(?![-/.])(?!.*\.\.)(?!.*\/\/)(?!.*\/\.)(?!.*[/.]$)(?!.*\.lock(?:\/|$))[\p{L}\p{M}\p{N}._/-]+$/u,
    'not a valid branch name',
  );

/** Run the flight in its own git worktree on `branch`, created from `base` (default HEAD). */
export const WorktreeSpec = z.object({
  branch: BranchName,
  base: BranchName.optional(),
});
export type WorktreeSpec = z.infer<typeof WorktreeSpec>;

/** A worktree the daemon created (or reused) for a flight. */
export const FlightWorktree = z.object({
  /** The main repo's root. */
  repo: z.string(),
  /** The worktree folder. */
  path: z.string(),
  // Always a launch's branch (WorktreeSpec), and read back from flights.json on resume.
  branch: BranchName,
  /**
   * What the branch was launched from (the launch's base, or the branch the repo had checked out),
   * so the Git panel compares against it. Missing for worktrees made before it was kept.
   */
  base: BranchName.optional(),
});
export type FlightWorktree = z.infer<typeof FlightWorktree>;

/** A launch worktree on disk, listed in Settings whether or not a flight still has it. */
export const LaunchWorktree = z.object({
  /** The main repo's root. */
  repo: z.string(),
  path: z.string(),
  /** Null when detached. */
  branch: z.string().nullable(),
  /** Files with uncommitted changes, or null if git could not tell. */
  changes: z.number().int().nonnegative().nullable(),
  /** A running flight is in it, so it cannot be removed. */
  inUse: z.boolean(),
});
export type LaunchWorktree = z.infer<typeof LaunchWorktree>;

/** Remove a listed launch worktree. Without `force`, one with uncommitted changes is kept. */
export const RemoveWorktreeRequest = z.object({
  repo: z.string().max(1024).regex(ABSOLUTE_PATH, 'must be an absolute path'),
  path: z.string().max(1024).regex(ABSOLUTE_PATH, 'must be an absolute path'),
  force: z.boolean().optional(),
});
export type RemoveWorktreeRequest = z.infer<typeof RemoveWorktreeRequest>;

/**
 * A worktree removal refused (status 409) because files have uncommitted changes: how many. The
 * answer of DELETE /flights/<id>/worktree and POST /worktrees/remove without force.
 */
export const WorktreeChanges = z.object({
  error: z.string(),
  changes: z.number().int().positive(),
});
export type WorktreeChanges = z.infer<typeof WorktreeChanges>;

/**
 * The constellation a flight belongs to (docs/SPEC.md, Constellation): an id the UI picks when it
 * starts the members (a UUID), and the constellation's name.
 */
export const ConstellationRef = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(80),
});
export type ConstellationRef = z.infer<typeof ConstellationRef>;

/** Notes kept per constellation on its board; the oldest go first. */
export const MAX_NOTES = 200;
/** The longest note on a constellation's board, in characters. */
export const MAX_NOTE = 2000;

/** A note a constellation member posted on its board (docs/SPEC.md, Constellation, step 4). */
export const BoardNote = z.object({
  /** Increasing, so a member can read only what is new. */
  id: z.number().int().nonnegative(),
  /** The flight that posted it, and its name then. */
  from: z.string(),
  name: z.string(),
  text: z.string().max(MAX_NOTE),
  at: z.number(),
});
export type BoardNote = z.infer<typeof BoardNote>;

/** How many edited files are kept per flight (docs/SPEC.md, Constellation). */
export const MAX_TOUCHED = 500;
const MAX_PATH_LENGTH = 1024;
export const TouchedFiles = z.array(z.string().min(1).max(MAX_PATH_LENGTH)).max(MAX_TOUCHED);

/** At most this many predicted conflicts are kept per member, one per other branch. */
export const MAX_CONFLICTS = 64;

/** A predicted merge conflict (docs/SPEC.md, Constellation, step 3). */
export const FlightConflict = z.object({
  with: FlightId.nullable(),
  files: TouchedFiles,
});
export type FlightConflict = z.infer<typeof FlightConflict>;

/** A constellation member's task, as the other members see it on the board. */
export const MemberTask = z.string().trim().min(1).max(4000);

// Flight Director missions (docs/SPEC.md, Flight Director): one flight, the Director, plans a
// crew, starts members once the user approves, and lands their work on the base branch.

/**
 * A flight's part: a mission's Director leads it (members are the rest of its constellation), and
 * the Assistant is the one app-wide flight the user talks to (docs/SPEC.md, Assistant).
 */
export const FlightRole = z.enum(['director', 'assistant']);
export type FlightRole = z.infer<typeof FlightRole>;

/** How much of the Assistant's last reply its flight carries. */
export const MAX_ASSISTANT_REPLY = 8000;

/** The Assistant flight's name, on its row and its tile. */
export const ASSISTANT_NAME = 'Assistant';

/**
 * "The Assistant asks" (docs/SPEC.md, Assistant): something the Assistant may not do by itself,
 * put to the user as a card with what it wants to do and why. Only the user answers.
 */
/** How many lines of facts a card carries, and how long one is. */
export const MAX_ASK_DETAILS = 12;
export const MAX_ASK_DETAIL = 400;

export const AssistantAsk = z.object({
  id: z.string().min(1).max(64),
  /** What it wants to do. For an action of the app's, written by the daemon from the request. */
  what: z.string().max(300),
  /**
   * The facts of the request, written by the daemon, never by the Assistant: why it needs the
   * user, then each thing it would start or remove with what matters most first.
   */
  details: z.array(z.string().max(MAX_ASK_DETAIL)).max(MAX_ASK_DETAILS).optional(),
  /** The Assistant's own reason, in its words. */
  why: z.string().max(1000),
  askedAt: z.number(),
});
export type AssistantAsk = z.infer<typeof AssistantAsk>;

/**
 * A line of the Assistant log (docs/SPEC.md, Assistant): one thing it did in the app, or tried.
 * The longest line holds a whole prompt (20,000 characters at most) with what it was typed to.
 */
export const MAX_ASSISTANT_LOG_TEXT = 24_000;
export const AssistantLogEntry = z.object({
  at: z.number(),
  by: z.literal('Assistant'),
  /** The tool it used: start_launch, prompt_flight, and so on. */
  tool: z.string().max(64),
  /** What it did, in words, with the text it sent. */
  text: z.string().max(MAX_ASSISTANT_LOG_TEXT),
  /** How it ended when that is not plain from the text: refused, denied, failed. */
  outcome: z.string().max(200).optional(),
  /** The Assistant's turn it was in (#542): when that turn started, and who started it. */
  turn: z.number().optional(),
  startedBy: z.enum(['user', 'repeat', 'report', 'outside']).optional(),
});

/**
 * Who started one of the Assistant's turns (#542): the user (the app, a tile, or a phone), the
 * repeat, a report note, or, while it runs with Remote Control (#637), a prompt that none of
 * those typed, taken to come from Claude Duet, claude.ai, or the Claude app.
 */
export type TurnStarter = NonNullable<AssistantLogEntry['startedBy']>;
export type AssistantLogEntry = z.infer<typeof AssistantLogEntry>;

/** The acts that decide for the user in Full: the log's Decisions filter (#442). */
export const ASSISTANT_DECISION_TOOLS = [
  'answer_card',
  'approve_plan',
  'land_mission',
  'abandon_mission',
  'set_settings',
] as const;

/**
 * GET /assistant/log's query (#442): lines before a time (to read older ones), of some tools only,
 * or with an outcome that starts with a word (refused, failed, deny...). Still capped per read.
 */
export const AssistantLogQuery = z.object({
  before: z.coerce.number().int().min(0).optional(),
  tools: z
    .string()
    .max(1000)
    .transform((s) =>
      s
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 20),
    )
    .optional(),
  outcome: z.string().trim().min(1).max(40).optional(),
});
export type AssistantLogQuery = z.infer<typeof AssistantLogQuery>;

/**
 * Window control (docs/SPEC.md, Assistant): the daemon asks Electron main to look at or use the
 * app's own window for the Assistant, over the daemon process's stdio (a line on its stdout, the
 * answer as a line on its stdin). Nothing listens anywhere for this.
 */
export const WINDOW_TOOLS = [
  'window_look',
  'window_click',
  'window_type',
  'window_key',
  'window_scroll',
  'app_update',
] as const;
export const WindowRequest = z.object({
  type: z.literal('window-request'),
  id: z.number().int().min(1),
  tool: z.enum(WINDOW_TOOLS),
  args: z.record(z.string(), z.unknown()),
});
export type WindowRequest = z.infer<typeof WindowRequest>;

/** The longest screenshot an answer carries, as base64 PNG. */
export const MAX_WINDOW_IMAGE = 12_000_000;
export const WindowAnswer = z.object({
  type: z.literal('window-answer'),
  id: z.number().int().min(1),
  /** False when it was refused or failed; `text` says why. */
  ok: z.boolean(),
  text: z.string().max(200_000),
  /** A screenshot, PNG as base64, for window_look. */
  image: z.string().max(MAX_WINDOW_IMAGE).optional(),
});
export type WindowAnswer = z.infer<typeof WindowAnswer>;

/**
 * The Assistant's level as the daemon holds it. `pending`: Full was on when the app last closed,
 * and it is Limited until the user says to keep Full; settings.json alone never grants it.
 */
export const AssistantLevelState = z.object({
  level: z.enum(ASSISTANT_LEVELS),
  pending: z.boolean(),
});
export type AssistantLevelState = z.infer<typeof AssistantLevelState>;
export const AssistantLevelRequest = z.object({ level: z.enum(ASSISTANT_LEVELS) });

/**
 * The repeating quick action as the daemon holds it (docs/SPEC.md, Assistant, Autopilot). `pending`:
 * one was on when the app last closed, and it waits for the user's Keep or Stop. `paused`: why it
 * is not firing now, or null.
 */
export const RepeatState = z.object({
  repeat: AssistantRepeat.nullable(),
  pending: AssistantRepeat.nullable(),
  paused: z.string().max(300).nullable(),
  nextAt: z.number().nullable(),
  lastAt: z.number().nullable(),
});
export type RepeatState = z.infer<typeof RepeatState>;
export const RepeatConfirmRequest = z.object({ keep: z.boolean() });

/** A GitHub issue number. */
export const IssueNumber = z.number().int().positive();

/** The issue a branch works on, as Launch names its branches (`issue-<n>`, as the last part). */
export function issueFromBranch(branch: string | undefined): number | null {
  const m = branch ? /(?:^|\/)issue-([1-9]\d{0,8})$/.exec(branch) : null;
  return m ? Number(m[1]) : null;
}

/** How many of its asks wait at once; a further one is refused, not queued. */
export const MAX_ASSISTANT_ASKS = 20;

export const AssistantAnswer = z.object({ allow: z.boolean() });
export type AssistantAnswer = z.infer<typeof AssistantAnswer>;

/** A repo-relative file, folder, or glob a member owns, with forward slashes. */
export const OwnedPath = z
  .string()
  .trim()
  .min(1)
  .max(260)
  .refine((p) => !/^([A-Za-z]:|[\\/])/.test(p) && !p.split(/[\\/]/).includes('..'), {
    message: 'an owned path is relative to the repo, without ..',
  })
  // "." or "./" names nothing: its key would be empty.
  .refine((p) => p.split(/[\\/]/).some((part) => part !== '' && part !== '.'), {
    message: 'an owned path names a file, a folder, or a glob',
  });

/** One member of a Director's plan: its name, its task, and the files it owns. */
export const PlanMember = z.object({
  name: FlightName,
  task: MemberTask,
  owns: z.array(OwnedPath).max(200).default([]),
});
export type PlanMember = z.infer<typeof PlanMember>;

/** A Director's proposed crew (propose_plan), approved by the user in the app before it starts. */
export const MissionPlan = z.object({
  summary: z.string().trim().max(4000).default(''),
  members: z
    .array(PlanMember)
    .min(1)
    .max(MAX_MEMBER_CAP)
    .refine(
      (m) => unique(m.map((x) => x.name.toLowerCase())),
      'member names must be unique within a plan',
    ),
});
export type MissionPlan = z.infer<typeof MissionPlan>;

/**
 * Where a mission is: planning (no plan yet), approval (a plan waits for the user), working
 * (members running), integrating (no member working: the Director merges and tests), landed,
 * stopped (the Director ended without landing; it can be resumed), or abandoned (the user gave
 * it up).
 */
export const MissionPhase = z.enum([
  'planning',
  'approval',
  'working',
  'integrating',
  'landed',
  'stopped',
  'abandoned',
]);
export type MissionPhase = z.infer<typeof MissionPhase>;

/**
 * The phases of a mission that is over for its tools and lists: landed, stopped, or abandoned (a
 * stopped one can still be resumed). One list for every place that asks (#632); the daemon's
 * `missionEnded` reads the record instead, and counts a stopped one as not ended.
 */
export const MISSION_OVER_PHASES: readonly MissionPhase[] = ['landed', 'stopped', 'abandoned'];

/** How many characters of each side of an edit a card carries (PermissionCard.change). */
export const MAX_CARD_CHANGE = 2000;

/**
 * What an edit would change, for a card (#439): the text it replaces and the text it writes (an
 * empty `before` for a new file's content), each cut to MAX_CARD_CHANGE, `cut` when either was.
 */
export const PermissionChange = z.object({
  before: z.string().max(MAX_CARD_CHANGE),
  after: z.string().max(MAX_CARD_CHANGE),
  cut: z.literal(true).optional(),
});
export type PermissionChange = z.infer<typeof PermissionChange>;

/**
 * A permission a flight is waiting on (docs/SPEC.md, Hook wiring, and Flight Director, step 4):
 * which flight, the tool, what it would do, and Claude's own description. Only the user answers.
 */
/**
 * What a shell command on a permission card may do beyond reading in its own folder (#505), shown
 * as tags: advisory only, they change neither what asks nor what a rule covers.
 */
export const BashSignal = z.enum([
  'deletes',
  'network',
  'outside',
  'git-writes',
  /** It sends something to others: a push, a package, a release, a comment (#712). */
  'publishes',
  /** It cannot be read to its end: code for another program, or what only the shell knows. */
  'unclear',
]);
export type BashSignal = z.infer<typeof BashSignal>;

/** The most characters of a subagent's id, and of its kind, a hook payload carries (#681). */
export const MAX_AGENT_ID = 128;
export const MAX_AGENT_TYPE = 64;

export const PermissionCard = z.object({
  id: z.string().min(1).max(64),
  flightId: FlightId,
  member: z.string(),
  tool: z.string(),
  /** The command, file, or URL, in short. */
  summary: z.string().max(1000),
  description: z.string().max(1000).optional(),
  /** For Edit, MultiEdit, Write, and NotebookEdit: what it would change in the file. */
  change: PermissionChange.optional(),
  /** What the call may do beyond reading in its own folder (#505, #712). */
  signals: z.array(BashSignal).max(6).optional(),
  /** What "Allow like this" would cover, in words. Absent when no rule can cover this call. */
  like: z.string().max(300).optional(),
  /**
   * One of the user's own rules sent this call to them (#519): which, and why. Only the user
   * answers it, never the Assistant.
   */
  rule: z.string().max(600).optional(),
  /**
   * A subagent's call (#681): its kind ('general-purpose'), or '' when Claude Code gave none.
   * Absent for the main agent. Such a card can outlive the main agent's turn.
   */
  agent: z.string().max(MAX_AGENT_TYPE).optional(),
  askedAt: z.number(),
  /**
   * When the call is blocked unless it is answered: at the end of Claude Code's own countdown
   * (#705), or of the time the user chose (#718). Absent when it waits until it is answered.
   */
  waitsUntil: z.number().optional(),
});
export type PermissionCard = z.infer<typeof PermissionCard>;

/** The most questions, and options in one, a question card carries (Claude Code asks at most 4). */
export const MAX_CARD_QUESTIONS = 4;
export const MAX_QUESTION_OPTIONS = 8;
/** The longest answer typed for "Other" on a question card. */
export const MAX_OTHER_ANSWER = 1000;

/** One question of Claude Code's question menu (`AskUserQuestion`), as its tool call gives it. */
export const CardQuestion = z.object({
  question: z.string().min(1).max(2000),
  header: z.string().max(200).optional(),
  options: z
    .array(
      z.object({ label: z.string().min(1).max(500), description: z.string().max(2000).optional() }),
    )
    .max(MAX_QUESTION_OPTIONS),
  multiSelect: z.boolean().optional(),
});
export type CardQuestion = z.infer<typeof CardQuestion>;

/**
 * A question card (#637): Claude Code's question menu held open, as a permission card is, so it
 * can be answered in the app, from a paired phone, or by the Assistant passing on the user's
 * answer (relay_answer). The tile's own menu still works; the first answer wins.
 */
export const QuestionCard = z.object({
  id: z.string().min(1).max(64),
  flightId: FlightId,
  /** The flight's name, as its row shows it. */
  member: z.string(),
  questions: z.array(CardQuestion).min(1).max(MAX_CARD_QUESTIONS),
  askedAt: z.number(),
});
export type QuestionCard = z.infer<typeof QuestionCard>;

/**
 * The answer to a question card: for each question, by its text, the labels picked (one, or
 * several for a multi-select question), or, for "Other", text of the user's own.
 */
export const QuestionAnswer = z.object({
  answers: z.record(
    z.string().max(2000),
    z.union([
      z.object({ labels: z.array(z.string().max(500)).min(1).max(MAX_QUESTION_OPTIONS) }),
      z.object({ other: z.string().trim().min(1).max(MAX_OTHER_ANSWER) }),
    ]),
  ),
});
export type QuestionAnswer = z.infer<typeof QuestionAnswer>;

/** How many question cards one `questions` message carries. */
export const MAX_QUESTION_CARDS = 100;

/**
 * A permission's hook timeout, in seconds (#681): a day, as a question's, since a background
 * agent's prompt can wait for hours after the main agent's turn has ended. Every other end
 * (answered in the tile, the call runs, its agent stops, the flight exits, Quit) still ends it first.
 */
export const PERMISSION_TIMEOUT_S = 86_400;
/**
 * How long the daemon holds a permission request: just under its hook timeout. A card gone this
 * long after it was asked timed out, and only the tile's prompt is left.
 */
export const PERMISSION_HOLD_MS = PERMISSION_TIMEOUT_S * 1000 - 10_000;
/**
 * A question's hook timeout, in seconds (#678): a day, not 600, since only the tile has a question
 * once its card goes, so it waits as long as its menu is open. Every other end (answered in the
 * tile, the turn ends, the flight exits, Quit) still ends it first.
 */
export const QUESTION_TIMEOUT_S = 86_400;
/** How long the daemon holds a question: just under its hook timeout. */
export const QUESTION_HOLD_MS = QUESTION_TIMEOUT_S * 1000 - 10_000;
/** How long before a permission card closes Houston reminds the user of it, once (#349). */
export const REMIND_BEFORE_MS = 2 * 60_000;

/** How many cards of flights in no mission one `permissions` message carries. */
export const MAX_FLIGHT_CARDS = 100;

/** How many of one mission's cards its MissionInfo carries. */
export const MAX_MISSION_CARDS = 100;

/** The user's answer on a permission card. */
export const PermissionAnswer = z.object({
  /**
   * allow-mission: allow this and calls like it for the rest of the mission. Only for a mission
   * flight's card. allow-flight: the same until the flight ends, only for the card of a flight in
   * no mission, and only from the app at the PC (#609).
   */
  decision: z.enum(['allow', 'allow-mission', 'allow-flight', 'deny']),
  /** For a deny: told to the flight. */
  reason: z.string().trim().max(1000).optional(),
});
export type PermissionAnswer = z.infer<typeof PermissionAnswer>;

/** The most characters a recorded check's summary keeps (record_check, #510). */
export const MAX_CHECK_SUMMARY = 2000;

/**
 * A check the Director recorded with record_check (#510): the commit it checked (always the
 * landing branch's tip when it was recorded, as a full sha), what it ran and saw, in its own
 * words, and when.
 */
export const MissionCheck = z.object({
  commit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  summary: z.string().max(MAX_CHECK_SUMMARY),
  at: z.number(),
});
export type MissionCheck = z.infer<typeof MissionCheck>;

/** A mission as the board shows it. */
export const MissionInfo = z.object({
  /** The same id as its constellation. */
  id: z.uuid(),
  name: z.string(),
  goal: z.string(),
  repo: z.string(),
  base: z.string(),
  /** The Director's flight, while there is one. */
  directorId: FlightId.nullable(),
  cap: z.number().int().min(1).max(MAX_MEMBER_CAP),
  phase: MissionPhase,
  plan: MissionPlan.nullable(),
  approved: z.boolean(),
  /** Plan members started so far, by name, with their flight ids. */
  started: z.array(z.object({ name: FlightName, flightId: FlightId })).max(MAX_MEMBER_CAP * 4),
  /** Who owns what: the plan's files, as changed by set_owner. */
  owners: z.array(z.object({ path: OwnedPath, member: FlightName })).max(2400),
  /** Permissions its flights are waiting on, oldest first. */
  permissions: z.array(PermissionCard).max(MAX_MISSION_CARDS),
  createdAt: z.number(),
  landedAt: z.number().nullable(),
  /** Why the Director's last try to land was refused, while the mission has not landed. */
  landRefused: z.string().max(2000).optional(),
  /** When the user paused it (#510), while it is paused and not over. */
  pausedAt: z.number().optional(),
  /** Landing needs a check recorded for the landing branch's tip (#510). */
  requireCheck: z.literal(true).optional(),
  /** The last check its Director recorded with record_check (#510). */
  check: MissionCheck.optional(),
  /**
   * When changes to the plan were asked for, until the Director proposes the changed one: the
   * plan is not approved meanwhile (#556, #575).
   */
  changesAskedAt: z.number().optional(),
  /** The Director replaced a plan the user had approved: the new one needs approving again. */
  reapprove: z.literal(true).optional(),
});
export type MissionInfo = z.infer<typeof MissionInfo>;

/** Starting a mission from the Launch dialog. */
export const CreateMissionRequest = z.object({
  repo: z.string().max(1024).regex(ABSOLUTE_PATH, 'must be an absolute path'),
  goal: z.string().trim().min(1).max(8000),
  /** Names the constellation and its branches; from the goal when omitted. */
  name: z.string().trim().min(1).max(80).optional(),
  /** The branch every member starts from and the work lands on; the checked-out one when omitted. */
  base: BranchName.optional(),
  /** Permission mode and model, for the Director and every member. Never Claude in Chrome. */
  args: ClaudeArgs.refine((args) => !usesChrome(args), {
    message: `${CHROME_FLAG} is not for a mission's flights`,
  }).optional(),
  cap: z.number().int().min(1).max(MAX_MEMBER_CAP).optional(),
  testCommand: z.string().trim().min(1).max(500).optional(),
  instructions: z.string().trim().min(1).max(4000).optional(),
  /** A crew the user wrote: starts already approved, so the Director skips planning. */
  crew: MissionPlan.optional(),
  /** Land only once the Director has recorded a check of the landing branch's tip (#510). */
  requireCheck: z.boolean().optional(),
});
export type CreateMissionRequest = z.infer<typeof CreateMissionRequest>;

/**
 * Pausing or resuming a mission (#510): the id is the route's path (`POST /missions/<id>/pause`
 * or `/resume`, the app's token only, never a phone's); the daemon checks it here. Both answer
 * with the mission's MissionInfo.
 */
export const PauseMissionRequest = z.object({ id: z.uuid() });
export type PauseMissionRequest = z.infer<typeof PauseMissionRequest>;

/**
 * Remove from history (#444): forget one mission that has ended and delete its log. The id is the
 * route's path (`POST /missions/<id>/forget`, the app's token only); the daemon checks it here.
 */
export const ForgetMissionRequest = z.object({ id: z.uuid() });
export type ForgetMissionRequest = z.infer<typeof ForgetMissionRequest>;

/** The answer once the mission and its log are gone. */
export const ForgetMissionResponse = z.object({ forgotten: z.uuid() });
export type ForgetMissionResponse = z.infer<typeof ForgetMissionResponse>;

/**
 * What the last mission in a repo used (docs/SPEC.md, Flight Director, step 7), offered as the
 * starting values of the next one there. Empty when the repo has had no mission.
 */
export const RepoMissionDefaults = z.object({
  mode: z.string().max(40).optional(),
  model: z.string().max(100).optional(),
  cap: z.number().int().min(1).max(MAX_MEMBER_CAP).optional(),
  testCommand: z.string().max(500).optional(),
  instructions: z.string().max(4000).optional(),
});
export type RepoMissionDefaults = z.infer<typeof RepoMissionDefaults>;

/** How many branch names one answer of `GET /git/branches` carries. */
export const MAX_BRANCH_NAMES = 200;

/**
 * A repo's branches, local ones then remote ones as `origin/main`, most recently committed
 * first: suggestions for a launch worktree's Branch and From (#246). Empty outside a repo.
 */
export const BranchList = z.object({
  branches: z.array(z.string().max(255)).max(MAX_BRANCH_NAMES),
});
export type BranchList = z.infer<typeof BranchList>;

/** How many issues one answer of `GET /git/issues` carries. */
export const MAX_ISSUES = 50;

/**
 * A repo's open GitHub issues, newest first, for a launch row's Issue picker (#332). Empty
 * outside a repo, or when gh is missing, not signed in, or offline.
 */
export const IssueList = z.object({
  issues: z
    .array(
      z.object({
        number: z.number().int().positive(),
        title: z.string().max(1000),
        /** Its labels' names, when the reader asked for them (the Assistant's list_issues). */
        labels: z.array(z.string().max(100)).max(30).optional(),
      }),
    )
    .max(MAX_ISSUES),
});
export type IssueList = z.infer<typeof IssueList>;

/**
 * Approving a plan (the plan card's Approve): the plan the user read, so a plan the Director
 * replaced in the meantime is never approved unseen.
 */
export const MissionApproveRequest = z.object({ plan: MissionPlan });
export type MissionApproveRequest = z.infer<typeof MissionApproveRequest>;

/** What the user wants changed in a Director's plan (the plan card's Change...). */
export const MissionChangeRequest = z.object({ text: z.string().trim().min(1).max(4000) });
export type MissionChangeRequest = z.infer<typeof MissionChangeRequest>;

/** One line of a mission's log. */
export const MissionLogEntry = z.object({
  at: z.number(),
  kind: z.enum([
    'mission',
    'plan',
    'member',
    'ownership',
    'refused',
    'permission',
    'git',
    'director',
    'landing',
  ]),
  /** The member it is about, by name, when it is about one. */
  member: z.string().optional(),
  text: z.string().max(4000),
});
export type MissionLogEntry = z.infer<typeof MissionLogEntry>;

/**
 * Continue a Claude Code conversation the app did not start (#645): `pick` opens Claude Code's own
 * picker in the tile, `latest` goes on with the folder's newest. Never one the caller names.
 */
export const PastConversation = z.enum(['pick', 'latest']);
export type PastConversation = z.infer<typeof PastConversation>;

/** Why a flight that continues a past conversation cannot also have one of these, or null. */
export function pastConversationError(o: {
  conversation?: PastConversation | undefined;
  prompt?: unknown;
  worktree?: unknown;
  constellation?: unknown;
}): string | null {
  if (!o.conversation) return null;
  if (o.prompt !== undefined) return 'a flight that continues a conversation takes no first prompt';
  if (o.worktree) return 'a new worktree has no past conversation to continue';
  if (o.constellation) return 'a mission member cannot continue a past conversation';
  return null;
}

const CreateFlightFields = z.object({
  cwd: z.string().max(1024).regex(ABSOLUTE_PATH, 'must be an absolute path'),
  name: FlightName.optional(),
  prompt: FirstPrompt.optional(),
  color: FlightColor.optional(),
  args: ClaudeArgs.optional(),
  worktree: WorktreeSpec.optional(),
  constellation: ConstellationRef.optional(),
  /** A constellation member's own task (its first prompt is the brief, then this). */
  task: MemberTask.optional(),
  /** The GitHub issue it works on; from a worktree branch `issue-<n>` when not given. */
  issue: IssueNumber.optional(),
  /** Continue a conversation started outside the app; not with a prompt, worktree, or mission. */
  conversation: PastConversation.optional(),
});
export const CreateFlightRequest = CreateFlightFields.superRefine((body, ctx) => {
  const message = pastConversationError(body);
  if (message) ctx.addIssue({ code: 'custom', path: ['conversation'], message });
});
export type CreateFlightRequest = z.infer<typeof CreateFlightRequest>;

/** GET /flights/<id>/handoff: a first prompt for a fresh flight on this one's work (#508). */
export const HandoffDraft = z.object({
  /** For the same folder, once this flight has stopped. */
  same: z.string(),
  /** For a new worktree cut from its last commit; null where there is none to cut from. */
  worktree: z.string().nullable(),
  /** How many files have changes that are in no commit, so not in a new worktree. */
  uncommitted: z.number().int(),
});
export type HandoffDraft = z.infer<typeof HandoffDraft>;

/** POST /flights/<id>/handoff: start it, in the same folder unless a new worktree's branch is given. */
export const HandoffRequest = z.object({
  prompt: FirstPrompt,
  name: FlightName,
  branch: BranchName.optional(),
});
export type HandoffRequest = z.infer<typeof HandoffRequest>;

export const FlightExit = z.object({
  exitCode: z.number().int(),
  signal: z.number().int().optional(),
});
export type FlightExit = z.infer<typeof FlightExit>;

export const FlightStatus = z.enum([
  'starting',
  'working',
  'needs-you',
  /**
   * Its turn ended while background work it started (a subagent, a shell) still runs; Claude Code
   * starts a turn by itself when that work finishes (#544).
   */
  'background',
  /**
   * Its turn ended with a schedule set (`/loop`, `ScheduleWakeup`, `CronCreate`): Claude Code
   * starts a turn in it by itself later (#546).
   */
  'scheduled',
  /** Its turn ended on the usage limit, and a continue is scheduled for when it resets (#545). */
  'paused',
  'done',
  'idle',
  /**
   * Idle for long, so its Claude Code was ended to free memory (#641). Its conversation is kept, and
   * it wakes with `--resume` when it is opened, typed into, or prompted.
   */
  'asleep',
  'exited',
  'error',
]);
export type FlightStatus = z.infer<typeof FlightStatus>;

/** The most background tasks a flight keeps from its last Stop, and of each description. */
export const MAX_BACKGROUND_TASKS = 5;
export const MAX_BACKGROUND_TEXT = 120;

/** One piece of background work still running when a turn ended: a subagent or a shell. */
export const BackgroundTask = z.object({
  type: z.string().max(32),
  description: z.string().max(MAX_BACKGROUND_TEXT),
});
export type BackgroundTask = z.infer<typeof BackgroundTask>;

/**
 * The statuses a follow-up prompt may be typed into: Claude is waiting for the next prompt. Never
 * needs-you (it could answer a permission prompt or question), working, starting, or background
 * (its turn is not over). A scheduled flight waits at its prompt too, between the turns its
 * schedule starts (#546), and so does a paused one until its continue is typed (#545). One asleep
 * is woken by it, and the prompt is typed once it is up (#641).
 */
export const PROMPTABLE: readonly FlightStatus[] = [
  'idle',
  'done',
  'scheduled',
  'paused',
  'asleep',
];

/**
 * Whether a prompt can be held for a flight until its turn ends (#707): it is in a turn, starting,
 * or has background work running. Never one that waits on the user, or shows a menu.
 */
export const holdsPrompt = (f: Pick<FlightInfo, 'status' | 'exit' | 'local' | 'background'>) =>
  !f.exit &&
  !f.local &&
  !takesPrompt(f) &&
  (f.status === 'working' || f.status === 'starting' || f.status === 'background');

/**
 * Whether a flight in this state takes a follow-up prompt: one of PROMPTABLE, or `background` with
 * only shells still running (#555). Claude Code takes a new prompt while a background shell runs,
 * and a shell that never ends (a dev server, a watch loop) would otherwise shut the flight off from
 * every prompt for as long as it runs. A subagent still blocks it: its finish starts a turn of its
 * own, which a prompt could race.
 */
export function takesPrompt(f: Pick<FlightInfo, 'status' | 'background'>): boolean {
  if (PROMPTABLE.includes(f.status)) return true;
  const running = f.background ?? [];
  return (
    f.status === 'background' && running.length > 0 && running.every((t) => t.type === 'shell')
  );
}

/**
 * Whether Claude's last message ends on a question to the user (#571): its last line, without
 * closing emphasis, quotes, or brackets, ends with a question mark.
 */
export function endsOnQuestion(message: string): boolean {
  const last = message
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '')
    .at(-1);
  return last !== undefined && /\?[*_`"')\]]*$/.test(last);
}

/**
 * A flight in the background whose turn ended on a question (#571): it waits on the user as
 * much as on its own work, though Claude Code will also start a turn by itself when that work ends.
 */
export function asksInBackground(f: Pick<FlightInfo, 'exit' | 'status' | 'asked'>): boolean {
  return !f.exit && f.status === 'background' && f.asked === true;
}

/** Whether a follow-up prompt reaches this flight now: it runs, and waits for the next prompt. */
export function promptable(f: Pick<FlightInfo, 'exit' | 'status' | 'background'>): boolean {
  return !f.exit && takesPrompt(f);
}

/** How much of Claude's last message is kept, for a handoff (#508) and a flight asleep (#641). */
export const MAX_LAST_MESSAGE = 6000;

/** The most characters of a tool's name a hook payload and a flight carry. */
export const MAX_TOOL_NAME = 128;

/**
 * A flight's branch's pull request in short, for its row and the list view (#643). GET
 * /flights/<id>/git/pr has all of it.
 */
export const FlightPr = z.object({
  number: z.number().int(),
  state: z.enum(['open', 'draft', 'merged', 'closed']),
  /** Its checks in one word, the worst first; null with none, or once merged or closed. */
  checks: z.enum(['passing', 'pending', 'failing']).nullable(),
  /** When its checks went from pending to failing, while they fail: Houston's news. */
  failedAt: z.number().optional(),
});
export type FlightPr = z.infer<typeof FlightPr>;

const tokenCount = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** Tokens a flight's replies used (#611), as Claude Code's transcript counts them. */
export const FlightTokens = z.object({
  input: tokenCount,
  output: tokenCount,
  /** Read from the prompt cache. */
  cacheRead: tokenCount,
  /** Written to the prompt cache. */
  cacheWrite: tokenCount,
});
export type FlightTokens = z.infer<typeof FlightTokens>;

/** All of a flight's tokens, the cache's included. */
export const tokenTotal = (t: FlightTokens): number =>
  t.input + t.output + t.cacheRead + t.cacheWrite;

/** The most "Allow like this" answers one flight keeps (#609). */
export const MAX_REMEMBERED = 100;

/** An "Allow like this" answer in force for one flight (#609): its id, and what it covers in words. */
export const RememberedAnswer = z.object({
  id: z.string().min(1).max(64),
  covers: z.string().max(300),
});
export type RememberedAnswer = z.infer<typeof RememberedAnswer>;

/**
 * The Assistant's work in plain words, written by the daemon (#693): the step it is on and since
 * when, and why its last turn ended early (kept until the next one starts). Memory only.
 */
export const AssistantWorkInfo = z.object({
  doing: z.string().max(200).optional(),
  since: z.number().optional(),
  note: z.string().max(400).optional(),
});

export const FlightInfo = z.object({
  id: FlightId,
  cwd: z.string(),
  args: z.array(z.string()),
  pid: z.number().int(),
  exit: FlightExit.nullable(),
  status: FlightStatus,
  /** When status last changed (ms since epoch). Orders "next flight", oldest first. */
  statusSince: z.number(),
  /** Claude's session id from hook payloads, for resume. */
  sessionId: z.string().nullable(),
  /**
   * Whether the session has a conversation (a prompt was sent, or it was resumed). Claude Code
   * writes no transcript before that, so only such flights can be resumed.
   */
  hasConversation: z.boolean(),
  /** Houston stays quiet for this flight: no toast, taskbar badge, or tray dot. */
  muted: z.boolean(),
  /**
   * The user keeps this flight to themselves (#538): the Assistant reads it but acts on it in no
   * way. Set only from the app (its row menu), never by a tool; kept through a resume.
   */
  handsOff: z.boolean().optional(),
  /** The notification message while needs-you, for the Houston toast. */
  notice: z.string().nullable(),
  /** Display name from a launch, or null to show the folder name. */
  name: z.string().nullable(),
  /** Tile accent color. */
  color: FlightColor,
  /** The worktree the flight runs in, or null when it runs in its folder directly. */
  worktree: FlightWorktree.nullable(),
  /**
   * The flight ran in a worktree that has since been removed. Its folder is gone, so it can be
   * closed but not resumed or started again.
   */
  worktreeRemoved: z.boolean().optional(),
  /** Its work was packed for another computer (#687): when, and the file's name. */
  moved: MovedMark.optional(),
  /** Files its repo lists for new worktrees that this one did not get, each with why (#639). */
  notCopied: z.array(NotCopied).max(MAX_WORKTREE_FILES).optional(),
  /** Its first turn has the repo's setup step to run (#639); gone once its first command ends. */
  settingUp: z.literal(true).optional(),
  /** The constellation the flight is a member of, if any; kept through Resume and Start again. */
  constellation: ConstellationRef.optional(),
  /** The Flight Director of its constellation's mission, or the Assistant. */
  role: FlightRole.optional(),
  /** The Assistant started this flight for the user (docs/SPEC.md, Assistant); its row says so. */
  startedBy: z.literal('assistant').optional(),
  /** Files the flight has edited, relative to its worktree (or folder), '/'-separated. */
  touched: TouchedFiles.optional(),
  /** A constellation member's task; kept through Resume and Start again. */
  task: MemberTask.optional(),
  /** The GitHub issue it works on, so no two flights take one; kept through Resume. */
  issue: IssueNumber.optional(),
  /**
   * Resumed from a run that ended (Quit, or a crash) in the middle of its turn: that turn was cut
   * off, so its work is not finished. Cleared by its next prompt (#553).
   */
  interrupted: z.boolean().optional(),
  /**
   * For a constellation member: files its committed work would conflict on if merged with
   * another member's branch (`with` is that flight's id) or with the base (`with` is null).
   */
  conflicts: z.array(FlightConflict).max(MAX_CONFLICTS).optional(),
  /**
   * For a constellation member: its branch has commits of its own and all of them are already in
   * the constellation's landing branch. A new commit on the branch clears it at the next check.
   */
  merged: z.boolean().optional(),
  /**
   * The last call that was not run although it asked the user (#704, #705), until they dismiss it:
   * nobody answered in the time Claude Code gives, or (`allowed`) it did not take their Allow.
   */
  lapsed: z
    .object({
      tool: z.string().max(200),
      summary: z.string().max(4096),
      at: z.number(),
      allowed: z.literal(true).optional(),
    })
    .optional(),
  /** Ended with Stop: it exits as `exited` and stays resumable, like a flight stopped by Quit. */
  stopped: z.boolean(),
  /** Windows ended it as the user signed out or restarted the PC (#713): it stays resumable. */
  endedByWindows: z.literal(true).optional(),
  /**
   * The flight crashed (status error) and the user has since focused it. Until then "next flight"
   * visits it, like an unseen done flight.
   */
  crashSeen: z.boolean(),
  /**
   * No hook event has arrived since the flight started (HOOKS_MISSING_MS ago), so its status cannot
   * move past starting. A flag, not a status; cleared by the first hook that arrives.
   */
  hooksMissing: z.boolean(),
  /**
   * Claude Code's own list of past conversations is open in its tile (#645): nothing has started
   * yet, so no hook has come. Gone with the first hook; kept if it exits without one.
   */
  choosing: z.boolean().optional(),
  /** A launch's first prompt is still waiting for SessionStart, so it has not been typed yet. */
  promptPending: z.boolean(),
  /**
   * No `curl` was found when the daemon started, so this flight's SessionStart hook cannot reach
   * it: a first prompt is not typed for it, and it shows starting until its first prompt. Gone if
   * a SessionStart arrives after all.
   */
  sessionStartMissing: z.boolean().optional(),
  /** The start of Claude's last message when a run finished; gone once a new prompt is sent. */
  summary: z.string().optional(),
  /**
   * While background: what still runs, from its last Stop (#544); gone with the next prompt or a
   * turn that ends with none running.
   */
  background: z.array(BackgroundTask).max(MAX_BACKGROUND_TASKS).optional(),
  /**
   * The name its session was started with Claude Code's Remote Control under (#637), so Claude
   * Duet, claude.ai, and the Claude app can reach it; absent when it was started without.
   */
  remote: z.string().max(200).optional(),
  /** The Assistant only: its session was started with Claude Code's dictation on (#698). */
  voice: z.literal(true).optional(),
  /** Claude's last message ended on a question (#571); gone with the next prompt. */
  asked: z.literal(true).optional(),
  /**
   * For the Assistant only: its whole last reply (up to MAX_ASSISTANT_REPLY characters), so the
   * list view can show an answer without its tile. Gone once a new prompt is sent.
   */
  reply: z.string().max(MAX_ASSISTANT_REPLY).optional(),
  /** For the Assistant only: what it is doing now, and why its last turn ended early (#693). */
  work: AssistantWorkInfo.optional(),
  /**
   * Why the last turn ended on an API error (a usage limit, billing, an outage) instead of
   * finishing; gone once a new prompt is sent or a turn finishes (#300).
   */
  turnError: z.string().max(400).optional(),
  /**
   * What it does between turns that sends no hook (#682): a menu of Claude Code's own is open in
   * its terminal (it shows needs-you), or a local command such as /compact runs (working).
   */
  local: z.enum(['menu', 'command']).optional(),
  /**
   * The last prompt FlightDirector typed was not taken by Claude (#682): when that was known, and
   * why. Gone with the next prompt.
   */
  notTaken: z.object({ at: z.number(), why: z.string().max(300) }).optional(),
  /**
   * The user's "Allow like this" answers in force for this flight (#609), oldest first; in the
   * daemon's memory only, and gone when the flight ends. A mission's are in its own record.
   */
  remembered: z.array(RememberedAnswer).max(MAX_REMEMBERED).optional(),
  /** A prompt waits to be typed when its turn ends (#344); in the daemon's memory only. */
  queued: z.literal(true).optional(),
  /**
   * Its last turn stopped on the usage limit (#363), with when it resets when Claude Code said;
   * gone with the next prompt or a turn that finishes.
   */
  limit: z.object({ resetAt: z.number().optional() }).optional(),
  /** "continue" is typed at this time, if it is still idle or done then (#363); memory only. */
  continueAt: z.number().optional(),
  /** That turn ended because Claude Code is not signed in (`authentication_failed`), so the row offers Sign in. */
  signedOut: z.literal(true).optional(),
  /**
   * The sign-in flight (docs/SPEC.md, Signing in): it runs `claude auth login`, with no hooks, and
   * is not a Claude session.
   */
  signIn: z.literal(true).optional(),
  /**
   * When the turn that is running began (its UserPromptSubmit hook, ms since epoch); gone once the
   * turn has ended.
   */
  turnSince: z.number().optional(),
  /**
   * The tool Claude last started in the running turn (its newest PreToolUse hook), e.g. Bash; gone
   * once the turn has ended.
   */
  tool: z.string().max(MAX_TOOL_NAME).optional(),
  /** Turns so far: the prompts Claude has taken since this flight started. */
  turns: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  /**
   * Time spent in its finished turns, from each prompt to the end of that turn, a wait for the
   * user included (ms; #507). Memory only, like turns.
   */
  workedMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  /** How long its last finished turn took (ms; #507). */
  lastTurnMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  /**
   * The tokens its replies used since FlightDirector started it, from its transcript (#611):
   * memory only, like turns. Unset before its first counted reply.
   */
  tokens: FlightTokens.optional(),
  /**
   * Its branch's pull request (#643), or null when GitHub has none for that branch yet. Unset when
   * that is not known: no gh, no repo on GitHub, the default branch. Memory only.
   */
  pr: FlightPr.nullable().optional(),
  /**
   * How much of the PC's CPU the flight and everything it started use now, in percent, when that
   * is worth showing (#715). Memory only.
   */
  cpu: z.number().int().min(1).max(100).optional(),
  /** Asleep, and being woken (#641): in line, or its Claude Code is starting. */
  waking: z.literal(true).optional(),
  /** Asleep, and why it could not be woken the last time (#641); a held prompt is kept. */
  wakeFailed: z.string().max(400).optional(),
  /** It fell asleep with its last run finished and not looked at yet (#641). */
  unseen: z.literal(true).optional(),
  /** While asleep: Claude's last message, to read without waking it (#641). */
  lastMessage: z.string().max(MAX_LAST_MESSAGE).optional(),
});
export type FlightInfo = z.infer<typeof FlightInfo>;
export type AssistantWorkInfo = z.infer<typeof AssistantWorkInfo>;

/**
 * A line of a flight's terminal with the text searched for (`GET /search?q=`, #331): which flight,
 * the line's place in its buffer, and the part of it around the match.
 */
export const SearchHit = z.object({
  flightId: FlightId,
  line: z.number().int().min(0),
  text: z.string().max(400),
});
export type SearchHit = z.infer<typeof SearchHit>;
export const SearchHits = z.array(SearchHit).max(100);
export type SearchHits = z.infer<typeof SearchHits>;
/** The shortest and longest text `GET /search` takes. */
export const SEARCH_QUERY = { min: 2, max: 200 } as const;

/** What `POST /missions` answers: the mission as the board shows it, and its Director's flight. */
export const CreateMissionResponse = z.object({ mission: MissionInfo, director: FlightInfo });
export type CreateMissionResponse = z.infer<typeof CreateMissionResponse>;

export const FlightList = z.array(FlightInfo);
export type FlightList = z.infer<typeof FlightList>;

// Hooks. Claude Code POSTs each hook event's JSON to /hooks/<flightId>. Only the fields the
// daemon reads are checked; the rest pass through untouched.

/**
 * A display-only text field, cut to `max` characters instead of refused: a hook must never fail
 * (and lose its status change) because Claude sent a long message.
 */
const clipped = (max: number) =>
  z
    .string()
    .transform((s) => s.slice(0, max))
    .optional();

export const HookPayload = z.looseObject({
  // Required, and a string: status is driven by it. One longer than any event's name is cut, not
  // refused, so the hook still counts as heard (it matches no event, so it changes no status).
  hook_event_name: z.string().transform((s) => s.slice(0, 64)),
  // A malformed or overlong id is dropped (see SessionId), not the whole event.
  session_id: z
    .string()
    .transform((s) => (s.length <= 256 ? s : undefined))
    .optional()
    .catch(undefined),
  notification_type: clipped(64),
  /**
   * The session's transcript, from which the daemon reads only the token counts of Claude's
   * replies (#611). Anything but a path-sized string is dropped, never the hook.
   */
  transcript_path: z.string().max(MAX_PATH_LENGTH).optional().catch(undefined),
  /**
   * Interrupt: who ended the turn (`user`, `session`, `system`), and why (`stop`,
   * `permission_denied`, `rewind`, `other`) (#547). SessionStart's `source` (startup, resume,
   * clear, compact) says only whether it goes on with a past conversation (#645). Anything but text is dropped, never the hook.
   */
  source: clipped(32).catch(undefined),
  reason: clipped(32).catch(undefined),
  // Display only (the Houston toast): anything but text is dropped, not the whole event.
  message: clipped(4096).catch(undefined),
  /** PreToolUse and PostToolUse: the tool, e.g. AskUserQuestion. */
  tool_name: clipped(MAX_TOOL_NAME),
  /**
   * A tool event inside a subagent: the agent's id, and its kind (e.g. general-purpose). A call of
   * a background agent can wait on the user after the main agent's turn has ended (#681). Anything
   * but text is dropped, never the hook.
   */
  agent_id: clipped(MAX_AGENT_ID).catch(undefined),
  agent_type: clipped(MAX_AGENT_TYPE).catch(undefined),
  /**
   * PostToolUse: the tool's input, read only for the file an edit tool wrote. Anything else, or a
   * malformed value, is dropped rather than failing the hook.
   */
  tool_input: z
    .looseObject({
      file_path: z.string().max(MAX_PATH_LENGTH).optional(),
      notebook_path: z.string().max(MAX_PATH_LENGTH).optional(),
    })
    .optional()
    .catch(undefined),
  /**
   * Stop: Claude's last message, display only. Not capped here, so a long one never fails the
   * hook, and anything but text is dropped, so the flight still becomes done.
   */
  last_assistant_message: z.string().optional().catch(undefined),
  /**
   * StopFailure: what ended the turn instead of a Stop (rate_limit, billing_error, overloaded,
   * server_error, ...), and Claude Code's details. Display only (#300).
   */
  error: clipped(64).catch(undefined),
  error_details: clipped(1000).catch(undefined),
  /**
   * Stop: the background work still in flight (#544), each `{ id, type, status, description }`.
   * Only running entries are kept, cut to a few; a malformed list or entry is dropped, never the
   * hook.
   */
  background_tasks: z.array(z.unknown()).transform(runningTasks).optional().catch(undefined),
  /**
   * Stop: the schedules set in the session (`/loop`, `ScheduleWakeup`, `CronCreate`), read only
   * for how many there are (#546); a malformed list counts as none.
   */
  session_crons: z
    .array(z.unknown())
    .transform((list) => list.length)
    .optional()
    .catch(undefined),
});
export type HookPayload = z.infer<typeof HookPayload>;

/**
 * The running entries of a Stop's `background_tasks`, as a flight keeps them: at most
 * MAX_BACKGROUND_TASKS, any that is not a shell first, so a subagent past the fifth shell is
 * still kept and still blocks a prompt (takesPrompt, #574).
 */
function runningTasks(list: readonly unknown[]): BackgroundTask[] {
  const others: BackgroundTask[] = [];
  const shells: BackgroundTask[] = [];
  for (const item of list) {
    if (others.length === MAX_BACKGROUND_TASKS) break;
    if (typeof item !== 'object' || item === null) continue;
    const { type, status, description, command } = item as Record<string, unknown>;
    if (status !== 'running') continue;
    const text = typeof description === 'string' && description.trim() ? description : command;
    const task = {
      type: typeof type === 'string' ? type.slice(0, 32) : 'task',
      description:
        typeof text === 'string'
          ? text.replace(/\s+/g, ' ').trim().slice(0, MAX_BACKGROUND_TEXT)
          : '',
    };
    if (task.type !== 'shell') others.push(task);
    else if (shells.length < MAX_BACKGROUND_TASKS) shells.push(task);
  }
  return [...others, ...shells].slice(0, MAX_BACKGROUND_TASKS);
}

// Resume. A Claude session id is a UUID; only that shape is passed to `claude --resume`.

// Never starting with '-', since it follows --resume on the command line.
export const SessionId = z.string().regex(/^[0-9a-fA-F][0-9a-fA-F-]{7,63}$/);

/** What a flight asleep keeps in flights.json past a restart (#641). */
export const SleepRecord = z.object({
  since: z.number(),
  summary: z.string().max(400).optional(),
  lastMessage: z.string().max(MAX_LAST_MESSAGE).optional(),
  turnError: z.string().max(400).optional(),
  unseen: z.literal(true).optional(),
  /** Why it could not be woken. */
  wakeFailed: z.string().max(400).optional(),
  /** A prompt held for when it is awake. */
  prompt: z.string().max(MAX_QUEUED_PROMPT).optional(),
  /** The permission mode its session was in last, when a hook said so. */
  mode: z.string().max(40).optional(),
  /** The model the user chose in the session, '' for one whose id is not known. */
  model: z.string().max(100).optional(),
  /** Folders the user added in the session, for that session, and those they took out of it. */
  addDirs: z.array(z.string().max(1024).regex(ABSOLUTE_PATH)).max(20).optional(),
  dropDirs: z.array(z.string().max(1024).regex(ABSOLUTE_PATH)).max(20).optional(),
});
export type SleepRecord = z.infer<typeof SleepRecord>;

/** A flight that can be resumed: where it ran, its flags, and its Claude session. */
export const FlightRecord = z.object({
  id: FlightId,
  cwd: z.string().min(1).max(1024),
  args: ClaudeArgs,
  sessionId: SessionId,
  savedAt: z.number(),
  /** Whether Houston was muted for the flight; resumed flights keep it. */
  muted: z.boolean().optional(),
  /** Whether the user kept it hands off for the Assistant (#538); resumed flights keep it. */
  handsOff: z.boolean().optional(),
  /** Display name and accent color, kept on resume. The first prompt is never kept. */
  name: FlightName.optional(),
  color: FlightColor.optional(),
  worktree: FlightWorktree.optional(),
  /** The constellation it belongs to, kept on resume. */
  constellation: ConstellationRef.optional(),
  /** The Flight Director of its constellation's mission, or the Assistant. */
  role: FlightRole.optional(),
  /** The Assistant started this flight for the user (docs/SPEC.md, Assistant); its row says so. */
  startedBy: z.literal('assistant').optional(),
  /** Files it edited, kept on resume since its worktree still has them. */
  touched: TouchedFiles.optional(),
  task: MemberTask.optional(),
  issue: IssueNumber.optional(),
  /** Its work was packed for another computer (#687), so a resume asks first. */
  moved: MovedMark.optional(),
  /** Set by the daemon when it lists resume offers: the folder no longer exists. Never saved. */
  folderGone: z.boolean().optional(),
  /**
   * It was in a turn when last saved (working, starting, needs-you, or background): a run that
   * ended then (Quit, or a crash) cut that turn off (#553).
   */
  busy: z.boolean().optional(),
  /** Its mission was told the turn was cut off, so a later start does not say it again (#612). */
  cutOffTold: z.boolean().optional(),
  /** It was asleep (#641): it comes back asleep, with no resume to ask for. */
  asleep: SleepRecord.optional(),
});
export type FlightRecord = z.infer<typeof FlightRecord>;

export const FlightRecordList = z.array(FlightRecord);

// Git panel (read-only). Paths are relative to the repo root, with forward slashes, as git
// prints them.

export const ChangeKind = z.enum([
  'added',
  'modified',
  'deleted',
  'renamed',
  'copied',
  'typechange',
  'untracked',
  'conflicted',
]);
export type ChangeKind = z.infer<typeof ChangeKind>;

export const FileChange = z.object({
  path: z.string(),
  kind: ChangeKind,
  origPath: z.string().optional(),
});
export type FileChange = z.infer<typeof FileChange>;

export const GitStatus = z.object({
  /** Null when HEAD is detached. */
  branch: z.string().nullable(),
  detached: z.boolean(),
  upstream: z.string().nullable(),
  ahead: z.number().int(),
  behind: z.number().int(),
  staged: z.array(FileChange),
  unstaged: z.array(FileChange),
});
export type GitStatus = z.infer<typeof GitStatus>;

export const CommitInfo = z.object({
  sha: z.string(),
  short: z.string(),
  author: z.string(),
  /** Author time, ms since epoch. */
  time: z.number(),
  subject: z.string(),
});
export type CommitInfo = z.infer<typeof CommitInfo>;

export const GitSummary = z.object({
  root: z.string(),
  status: GitStatus,
  /** The branch commits are compared to (for example origin/main), or null if none. */
  base: z.string().nullable(),
  /** Commits on this branch that are not on base, or the recent history when there are none. */
  commits: z.array(CommitInfo),
  /** True when commits are the branch's own (base..HEAD), false when recent history. */
  ahead: z.boolean(),
  /** Where the branch left base (git merge-base), or null when it has no commits of its own. */
  mergeBase: z.string().nullable(),
  /** Every file the branch changed since mergeBase, committed only; empty when mergeBase is null. */
  branchFiles: z.array(FileChange),
  /**
   * How many files status.staged, status.unstaged, and branchFiles held before each was capped
   * (a codemod can change thousands of files; the panel lists the first few hundred).
   */
  totals: z.object({
    staged: z.number().int(),
    unstaged: z.number().int(),
    branchFiles: z.number().int(),
  }),
});
export type GitSummary = z.infer<typeof GitSummary>;

/** GET /flights/<id>/git: the summary, or null when the flight's folder is not in a repo. */
export const GitSummaryResponse = GitSummary.nullable();

/** One side of a diff: the file text, or why it is not shown. */
export const FileText = z.union([
  // hash: SHA-256 of the file's bytes, set by the Files view's reads so a save can tell whether
  // the file changed on disk since it was opened. Diff sides leave it out.
  // notUtf8: the Files view's read found bytes that are not valid UTF-8, so the text is a lossy
  // decode and the editor opens it read-only (a save would replace those characters).
  z.object({
    text: z.string(),
    hash: z.string().optional(),
    notUtf8: z.literal(true).optional(),
  }),
  z.object({ binary: z.literal(true) }),
  z.object({ tooLarge: z.literal(true) }),
]);
export type FileText = z.infer<typeof FileText>;

/**
 * The pictures the Files view shows (#644), by extension, with the type GET /flights/<id>/image
 * sends them as. An SVG is only ever shown as an image, never put in the page.
 */
export const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
};

/** The largest picture the Files view shows: screenshots run past the 2 MB of text. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** The type a path is shown as, when it is a picture the Files view shows; otherwise null. */
export function imageType(path: string): string | null {
  const dot = path.lastIndexOf('.');
  if (dot < 0 || dot < path.lastIndexOf('/') || dot < path.lastIndexOf('\\')) return null;
  return IMAGE_TYPES[path.slice(dot + 1).toLowerCase()] ?? null;
}

/**
 * GET /flights/<id>/file?path=&known=<hash>: the file, or that it still has the hash the editor
 * already holds, so an unchanged file is not sent again.
 */
export const FileRead = z.union([FileText, z.object({ unchanged: z.literal(true) })]);
export type FileRead = z.infer<typeof FileRead>;

/** PUT /flights/<id>/file?path=: save an edited file (docs/SPEC.md, Files view). */
export const SaveFileRequest = z.object({
  text: z.string(),
  /** The hash the file had when it was opened; the save is refused if the file has changed. */
  baseHash: z.string().regex(/^[0-9a-f]{64}$/),
});
export type SaveFileRequest = z.infer<typeof SaveFileRequest>;

/** A save's answer: the file's new hash, or that it changed on disk (status 409). */
export const SaveFileResponse = z.union([
  z.object({ hash: z.string() }),
  z.object({ conflict: z.literal(true) }),
]);
export type SaveFileResponse = z.infer<typeof SaveFileResponse>;

const RepoPath = z.string().min(1).max(4096);
const Sha = z.string().regex(/^[0-9a-fA-F]{7,40}$/);

/** POST /flights/<id>/git/diff: which file and which two versions of it. */
export const DiffSpec = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('unstaged'), path: RepoPath }),
  z.object({ kind: z.literal('staged'), path: RepoPath, origPath: RepoPath.optional() }),
  z.object({ kind: z.literal('commit'), sha: Sha, path: RepoPath, origPath: RepoPath.optional() }),
  // The branch's whole change: the file at the merge base against HEAD.
  z.object({ kind: z.literal('branch'), base: Sha, path: RepoPath, origPath: RepoPath.optional() }),
]);
export type DiffSpec = z.infer<typeof DiffSpec>;

export const DiffResponse = z.object({ original: FileText, modified: FileText });
export type DiffResponse = z.infer<typeof DiffResponse>;

export const FileChangeList = z.array(FileChange);

// Files view: the flight's folder as a tree, and the editor's reads and saves (docs/SPEC.md,
// Files view).

export const DirEntry = z.object({
  name: z.string(),
  /** Repo-relative path with forward slashes. */
  path: z.string(),
  /** "outside": a link or junction that leads out of the root; listed but never opened. */
  kind: z.enum(['dir', 'file', 'outside']),
  /** Matched by .gitignore (shown dimmed). */
  ignored: z.boolean(),
  /** Git status of the file, or for a folder, whether anything inside it changed. */
  status: ChangeKind.nullable(),
});
export type DirEntry = z.infer<typeof DirEntry>;

/** GET /flights/<id>/files?path=<dir>: one folder of the flight's root, folders first. */
export const DirListing = z.object({
  /** The folder the tree starts at: the repo root, or the flight's folder outside a repo. */
  root: z.string(),
  path: z.string(),
  entries: z.array(DirEntry),
});
export type DirListing = z.infer<typeof DirListing>;

/**
 * GET /flights/<id>/filenames: every file under the flight's root, for "Go to file". In a repo,
 * the files git knows plus untracked ones not ignored; outside one, a bounded walk.
 */
/** A search in a flight's files (#347): its text, as one fixed string. */
export const FIND_QUERY = { min: 2, max: 200 } as const;
/** The most hits one search gives, and how much of a line each shows. */
export const MAX_FIND_HITS = 500;
export const FIND_LINE = 200;
export const FileHits = z.object({
  root: z.string(),
  /** Root-relative paths with forward slashes, 1-based lines, each line cut to FIND_LINE. */
  hits: z.array(
    z.object({ path: z.string(), line: z.number().int().positive(), text: z.string() }),
  ),
  /** More hits exist than were listed. */
  truncated: z.boolean(),
  /** Outside a git repo nothing is searched. */
  repo: z.boolean(),
});
export type FileHits = z.infer<typeof FileHits>;

export const FileNames = z.object({
  root: z.string(),
  /** Root-relative paths with forward slashes. */
  paths: z.array(z.string()),
  /** More files exist than were listed. */
  truncated: z.boolean(),
});
export type FileNames = z.infer<typeof FileNames>;

export const CheckState = z.enum(['pass', 'fail', 'pending', 'skipped']);
export type CheckState = z.infer<typeof CheckState>;

/** The current branch's pull request, from `gh pr view`. */
export const PrInfo = z.object({
  number: z.number().int(),
  title: z.string(),
  url: z.string().url(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  isDraft: z.boolean(),
  /** APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED, or null when none applies. */
  reviewDecision: z.string().nullable(),
  checks: z.array(z.object({ name: z.string(), state: CheckState })),
});
export type PrInfo = z.infer<typeof PrInfo>;

/** GET /flights/<id>/git/pr: null when there is no PR, gh is missing, or it cannot be read. */
export const PrResponse = PrInfo.nullable();

// Updates. `pnpm package` writes update.json beside the installer, and both are attached to each
// GitHub release; Electron main reads the newest release's and tells the renderer what it found.

export const UpdateManifest = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  file: z.string().min(1).max(260),
  sha512: z.string().regex(/^[0-9a-f]{128}$/),
  size: z.number().int().positive(),
  builtAt: z.string(),
});
export type UpdateManifest = z.infer<typeof UpdateManifest>;

export const UpdateStatus = z.object({
  /** The running app's version. */
  current: z.string(),
  /** Where updates come from, in words (GitHub Releases of this repo), or null. */
  source: z.string().nullable(),
  /** A newer release, or null. */
  available: UpdateManifest.nullable(),
  /** False when running from the repo (pnpm dev, FlightDirector.cmd): only installs update. */
  canInstall: z.boolean(),
  /** Why the last check failed, if it did. */
  error: z.string().nullable(),
});
export type UpdateStatus = z.infer<typeof UpdateStatus>;

// Houston: the renderer tells Electron main which flights need the user, for toasts, the taskbar
// badge, and the tray dot.

export const HoustonState = z.object({
  blocked: z
    .array(
      z.object({
        id: FlightId,
        name: z.string().max(256),
        notice: z.string().max(4096).nullable(),
        /** Its oldest permission card closes within REMIND_BEFORE_MS: worth one more toast. */
        remind: z.literal(true).optional(),
      }),
    )
    .max(256),
  /** Crashed flights not yet seen, for one plain toast each (no badge: red is for needs-you). */
  crashed: z
    .array(
      z.object({
        id: FlightId,
        name: z.string().max(256),
        exitCode: z.number().int(),
      }),
    )
    .max(256),
  /**
   * Finished flights not yet seen, listed in the tray menu (no red). A toast too only when
   * toastDone is set (Settings, opt-in), with the start of Claude's last message as its body.
   */
  done: z
    .array(
      z.object({
        id: FlightId,
        name: z.string().max(256),
        summary: z.string().max(4096).optional(),
        /** Why its turn ended on an API error: a toast whatever toastDone says (#300). */
        turnError: z.string().max(400).optional(),
      }),
    )
    .max(256),
  toastDone: z.boolean().optional(),
  /** Flights still running, for the tray. */
  active: z.number().int().min(0),
  /**
   * Missions with news (docs/SPEC.md, Flight Director): a plan waiting for approval, or a recent
   * landing. One plain toast each; clicking it shows the Director.
   */
  missions: z
    .array(
      z.object({
        // The board builds it from the mission's id and its plan's member names, so it must
        // hold MAX_MEMBER_CAP names of 80 characters: a state that fails here silences Houston.
        key: z.string().max(2048),
        directorId: FlightId,
        title: z.string().max(256),
        body: z.string().max(1024),
      }),
    )
    .max(100)
    .default([]),
  /**
   * Claude Code's sign-in is close to its end, or has ended while flights run (docs/SPEC.md,
   * Signing in): one plain toast per key.
   */
  signIn: z
    .object({
      key: z.string().max(64),
      title: z.string().max(256),
      body: z.string().max(1024),
    })
    .nullable()
    .default(null),
  /** Pull requests whose checks just failed (#643), when the user asked for that: a toast per key. */
  prs: z
    .array(
      z.object({
        key: z.string().max(200),
        flightId: FlightId,
        title: z.string().max(400),
        body: z.string().max(1024),
      }),
    )
    .max(256)
    .default([]),
  /** Calls not run because their permission lapsed (#705): a toast per key. */
  lapsed: z
    .array(
      z.object({
        key: z.string().max(200),
        flightId: FlightId,
        title: z.string().max(400),
        body: z.string().max(1024),
      }),
    )
    .max(256)
    .default([]),
  /** A window of the plan's usage past USAGE_TOAST_PCT (#640): one plain toast per key. */
  usage: z
    .object({
      key: z.string().max(64),
      title: z.string().max(256),
      body: z.string().max(1024),
    })
    .nullable()
    .default(null),
});
export type HoustonState = z.infer<typeof HoustonState>;

// Layouts. The daemon stores dockview's serialized layout as opaque JSON; the renderer owns its
// shape and falls back to a preset if it cannot load one.

export const DockLayout = z.record(z.string(), z.unknown());
export type DockLayout = z.infer<typeof DockLayout>;

export const LayoutName = z.string().trim().min(1).max(64);

export const GitPanelState = z.object({
  open: z.boolean(),
  width: z.number().int().min(200).max(2000),
  /** Which view the right panel shows; missing means Git (saved before Files existed). */
  view: z.enum(['files', 'git']).optional(),
});
export type GitPanelState = z.infer<typeof GitPanelState>;

/** The sidebar (the flight list): its width, and whether it is collapsed to a rail of status dots. */
export const SidebarState = z.object({
  width: z.number().int().min(160).max(2000),
  collapsed: z.boolean(),
});
export type SidebarState = z.infer<typeof SidebarState>;

/**
 * How the sidebar orders its flights: as they started, or by status (needs you, done, working,
 * idle, ended last).
 */
export const FlightSort = z.enum(['start', 'status']);
export type FlightSort = z.infer<typeof FlightSort>;

/**
 * The sections whose height the user sets by dragging the divider under them: the sidebar's
 * sections above its flights, the Assistant in the list view, and the git panel's Changes and
 * Commits. `listReply` was 1.12.0's divider under the Assistant's reply alone: nothing reads it
 * now, and it stays here so a layouts.json that holds one is still read.
 */
export const SECTION_KEYS = [
  'sidebarSections',
  'listAssistant',
  'listReply',
  'gitChanges',
  'gitCommits',
] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];

/** The most saved layouts layouts.json holds. */
export const MAX_SAVED_LAYOUTS = 50;
/** What must differ between saved layouts' names: the names themselves, case included. */
export const layoutNameKey = (name: string): string => name;

/** The most missions layouts.json remembers a collapsed state for. */
export const MAX_MISSIONS_COLLAPSED = 200;

/** The most flights layouts.json remembers a place in the sidebar for. */
export const MAX_FLIGHT_ORDER = 500;

export const LayoutsState = z.object({
  /** The board as last seen, restored on open. */
  last: DockLayout.nullable(),
  /** The git panel's open state and width; missing means the defaults. */
  gitPanel: GitPanelState.optional(),
  /** The sidebar's width and collapsed state; missing means the defaults. */
  sidebar: SidebarState.optional(),
  /** Whether the sidebar's Recent section is open; missing means open. */
  recentOpen: z.boolean().optional(),
  /** Whether the sidebar's Saved launches section is open; missing means open. */
  savedLaunchesOpen: z.boolean().optional(),
  /** Whether the sidebar's Mission history section is open; missing means closed. */
  missionHistoryOpen: z.boolean().optional(),
  /**
   * Missions whose group in the sidebar the user collapsed (true) or opened (false), by mission
   * id; a mission not listed is collapsed once it is over, open before.
   */
  missionsCollapsed: z
    .record(z.uuid(), z.boolean())
    .refine((r) => Object.keys(r).length <= MAX_MISSIONS_COLLAPSED, {
      message: 'too many missions',
    })
    .optional(),
  /** How the sidebar orders its flights; missing means as they started. */
  flightSort: FlightSort.optional(),
  /**
   * The order the user dragged the sidebar's flights into, by flight id, used while it is sorted
   * by start; a flight not listed comes after these, in start order.
   */
  flightOrder: z.array(FlightId).max(MAX_FLIGHT_ORDER).optional(),
  /** Whether the sidebar's Ended group is open; missing means open. */
  endedOpen: z.boolean().optional(),
  /** Whether diffs show side by side; missing means side by side, as they always have. */
  diffSideBySide: z.boolean().optional(),
  /** Whether diffs hide the lines that did not change; missing means every line shows. */
  diffHideUnchanged: z.boolean().optional(),
  /** The user has dismissed the board's note that the Assistant is on. */
  assistantNoted: z.boolean().optional(),
  /** The page Settings was last on, so it opens there again (#769). One no longer there is ignored. */
  settingsPage: z.string().max(40).optional(),
  /** Heights the user dragged sections to, in pixels; a section not listed takes its own. */
  sectionSizes: z
    .partialRecord(z.enum(SECTION_KEYS), z.number().int().min(40).max(4000))
    .optional(),
  saved: z
    .array(z.object({ name: LayoutName, layout: DockLayout }))
    .max(MAX_SAVED_LAYOUTS)
    .refine((list) => new Set(list.map((l) => layoutNameKey(l.name))).size === list.length, {
      message: 'layout names must be unique',
    }),
});
export type LayoutsState = z.infer<typeof LayoutsState>;

/** POST /prompt: type one follow-up prompt into several flights (docs/SPEC.md, Layouts). */
/** When to type "continue" into a flight a usage limit stopped (#363): within the next two days. */
export const CONTINUE_WITHIN_MS = 2 * 24 * 60 * 60 * 1000;
export const ContinueRequest = z.object({ at: z.number().int().positive() });
export type ContinueRequest = z.infer<typeof ContinueRequest>;

export const PromptFlightsRequest = z.object({
  flightIds: z.array(FlightId).min(1).max(256),
  prompt: FirstPrompt,
  /** A flight that cannot take it now (working, needs you) gets it when its turn ends (#344). */
  hold: z.literal(true).optional(),
});
export type PromptFlightsRequest = z.infer<typeof PromptFlightsRequest>;

/**
 * Which flights got the prompt. Only idle and done flights do; the rest are skipped with their
 * status, or null for a flight the daemon no longer has.
 */
export const PromptFlightsResponse = z.object({
  sent: z.array(FlightId),
  /** Those of `sent` that were asleep: it is typed once each is awake (#641). */
  woken: z.array(FlightId).optional(),
  /** Held for the end of their turn, when the request asked for that. */
  queued: z.array(FlightId).optional(),
  skipped: z.array(
    z.object({
      id: FlightId,
      status: FlightStatus.nullable(),
      /** Why, when its status does not say it: a menu is open in its terminal (#682). */
      why: z.string().max(300).optional(),
    }),
  ),
});
export type PromptFlightsResponse = z.infer<typeof PromptFlightsResponse>;

export const ErrorResponse = z.object({ error: z.string() });
export type ErrorResponse = z.infer<typeof ErrorResponse>;

// WebSocket

const Cols = z.number().int().min(1).max(1000);
const Rows = z.number().int().min(1).max(500);

export const ClientMessage = z.discriminatedUnion('type', [
  // Receive the flight list now and again whenever a flight is created or exits.
  z.object({ type: z.literal('subscribe-flights') }),
  z.object({ type: z.literal('attach'), flightId: FlightId }),
  // The user focused this flight; a done flight becomes idle.
  z.object({ type: z.literal('seen'), flightId: FlightId }),
  // Mute or unmute Houston for this flight.
  z.object({ type: z.literal('set-muted'), flightId: FlightId, muted: z.boolean() }),
  // The user has read that a call of this flight's was not run (#705).
  z.object({ type: z.literal('dismiss-lapsed'), flightId: FlightId }),
  // The Assistant has no socket: only a window of the app, or the user's phone, sends this.
  z.object({ type: z.literal('set-hands-off'), flightId: FlightId, handsOff: z.boolean() }),
  // Rename the flight; null goes back to its folder name. Kept for resume.
  z.object({ type: z.literal('set-name'), flightId: FlightId, name: FlightName.nullable() }),
  // Type the flight's pending first prompt now, without waiting for SessionStart.
  z.object({ type: z.literal('send-prompt'), flightId: FlightId }),
  // Wake a flight that is asleep (#641), also after that failed. Opening or prompting it does too.
  z.object({ type: z.literal('wake'), flightId: FlightId }),
  z.object({ type: z.literal('detach'), flightId: FlightId }),
  z.object({ type: z.literal('input'), flightId: FlightId, data: z.string().max(INPUT_MAX) }),
  z.object({ type: z.literal('resize'), flightId: FlightId, cols: Cols, rows: Rows }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

/** Record a bug (#521): how long one runs, in minutes, unless the user stops it first. */
export const RECORD_MINUTES = { default: 15, max: 60 } as const;
/** POST /logging/record: start one, or move the end of the one running. */
export const RecordRequest = z.object({
  minutes: z.number().int().min(1).max(RECORD_MINUTES.max).optional(),
});
const RecordWindow = z.object({ since: z.number(), until: z.number() });
/** The recording running (its end is when it stops by itself), and the last one that ended. */
export const RecordingState = z.object({
  active: RecordWindow.nullable(),
  last: RecordWindow.nullable(),
});
export type RecordingState = z.infer<typeof RecordingState>;

export const ServerMessage = z.discriminatedUnion('type', [
  // The whole flight list: on subscribing, and when a flight is added or closed.
  z.object({ type: z.literal('flights'), flights: FlightList }),
  // One flight that changed, in place of its entry in the list (#340).
  z.object({ type: z.literal('flight'), flight: FlightInfo }),
  // A flight's repo changed; a git panel showing it should refetch.
  z.object({ type: z.literal('git-changed'), flightId: FlightId }),
  z.object({
    type: z.literal('snapshot'),
    flightId: FlightId,
    data: z.string(),
    cols: Cols,
    rows: Rows,
  }),
  z.object({ type: z.literal('output'), flightId: FlightId, data: z.string() }),
  // To a phone only (docs/SPEC.md, Device access): the size the flight's terminal has now. With
  // `follow`, a tile at the PC decides it, and the phone's tile shows that size, not its own.
  z.object({
    type: z.literal('size'),
    flightId: FlightId,
    cols: Cols,
    rows: Rows,
    follow: z.boolean(),
  }),
  z.object({ type: z.literal('exited'), flightId: FlightId, exit: FlightExit }),
  // An error: the answer to this window's own bad request, or (stray) one the daemon hit outside
  // any request and carried on from, which the board shows as a notice.
  z.object({ type: z.literal('error'), message: z.string(), stray: z.literal(true).optional() }),
  // Settings were saved; pop-outs apply them (the terminal font size) without a reload.
  z.object({ type: z.literal('settings'), settings: Settings }),
  // Whether flights.json could not be read, so this run's flights are not being saved for resume.
  z.object({ type: z.literal('resume-unsaved'), unsaved: z.boolean() }),
  // A constellation's board notes, all of them: on subscribing, and after each new note.
  z.object({
    type: z.literal('board-notes'),
    constellationId: ConstellationRef.shape.id,
    notes: z.array(BoardNote).max(MAX_NOTES),
  }),
  // Claude Code's sign-in, on subscribing and whenever it changes (docs/SPEC.md, Signing in).
  z.object({ type: z.literal('sign-in'), state: SignInState }),
  // Every mission, on subscribing and whenever one changes (docs/SPEC.md, Flight Director).
  z.object({ type: z.literal('missions'), missions: z.array(MissionInfo).max(200) }),
  // The permissions that flights in no mission are waiting on, oldest first: on subscribing and
  // whenever one is asked, answered, or dropped (docs/SPEC.md, Hook wiring). A mission flight's
  // cards come with its mission.
  z.object({
    type: z.literal('permissions'),
    permissions: z.array(PermissionCard).max(MAX_FLIGHT_CARDS),
  }),
  // The question cards of every flight, whenever they change (#637).
  z.object({
    type: z.literal('questions'),
    questions: z.array(QuestionCard).max(MAX_QUESTION_CARDS),
  }),
  // The plan's usage windows as flights last reported them (#640), whenever that changes; null
  // before any has.
  z.object({ type: z.literal('usage'), usage: PlanUsage.nullable() }),
  // What the Assistant is asking the user to allow, whenever that changes (docs/SPEC.md, Assistant).
  z.object({
    type: z.literal('assistant-asks'),
    asks: z.array(AssistantAsk).max(MAX_ASSISTANT_ASKS),
  }),
  // The Assistant's level as the daemon holds it, and whether Full waits on the user after a
  // restart (docs/SPEC.md, Assistant). The board shows this, never the level in the settings.
  z.object({ type: z.literal('assistant-level'), state: AssistantLevelState }),
  z.object({ type: z.literal('assistant-repeat'), state: RepeatState }),
  // How many daemon errors the user has not seen in Settings, Logs (#524): on subscribing, and
  // whenever that changes.
  z.object({ type: z.literal('daemon-errors'), unseen: z.number().int().min(0) }),
  // Record a bug (#521): on subscribing, and when one starts or ends.
  z.object({ type: z.literal('recording'), state: RecordingState }),
  // A new line in a mission's log, as it is written (the mission view adds it live).
  z.object({
    type: z.literal('mission-log'),
    missionId: z.uuid(),
    entry: MissionLogEntry,
  }),
]);
export type ServerMessage = z.infer<typeof ServerMessage>;

/** Parse a raw WebSocket frame into a validated message, or null if it is not valid JSON or fails the schema. */
export function parseMessage<T>(schema: z.ZodType<T>, raw: string): T | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const result = schema.safeParse(json);
  return result.success ? result.data : null;
}

// Launches (docs/SPEC.md, Launches): saved lists of flight templates, stored by the daemon in
// launches.json.

export const FlightTemplate = z.object({
  /** Display name, unique within its launch. */
  name: FlightName,
  repoPath: z.string().max(1024).regex(ABSOLUTE_PATH, 'must be an absolute path'),
  prompt: FirstPrompt.optional(),
  claudeArgs: ClaudeArgs.optional(),
  color: FlightColor.optional(),
  worktree: WorktreeSpec.optional(),
});
export type FlightTemplate = z.infer<typeof FlightTemplate>;

/** The most saved launches launches.json holds. */
export const MAX_SAVED_LAUNCHES = 100;
/** What must differ between saved launches' names, and flights' names in one: case is ignored. */
export const launchNameKey = (name: string): string => name.toLowerCase();

const unique = (names: string[]) => new Set(names.map(launchNameKey)).size === names.length;

export const SavedLaunch = z
  .object({
    name: z.string().trim().min(1).max(80),
    flights: z
      .array(FlightTemplate)
      .max(32)
      .refine((t) => unique(t.map((f) => f.name)), 'flight names must be unique within a launch'),
    /**
     * A constellation saved before missions: its name, base branch, and the brief every member's
     * first prompt started with (each flight's own prompt is its task). It now starts as a
     * mission with that crew written.
     */
    constellation: z
      .object({
        name: ConstellationRef.shape.name,
        base: BranchName.optional(),
        brief: FirstPrompt.optional(),
      })
      .optional(),
    /** A saved mission: exactly what starts it (docs/SPEC.md, Flight Director, step 7). */
    mission: CreateMissionRequest.optional(),
  })
  .refine((l) => l.flights.length > 0 || l.mission !== undefined, {
    message: 'a saved launch needs a flight or a mission',
  });
export type SavedLaunch = z.infer<typeof SavedLaunch>;

export const LaunchesState = z.object({
  launches: z
    .array(SavedLaunch)
    .max(MAX_SAVED_LAUNCHES)
    .refine((l) => unique(l.map((x) => x.name)), 'launch names must be unique'),
});
export type LaunchesState = z.infer<typeof LaunchesState>;

// Recent folders (docs/SPEC.md, Launches): where flights were started, newest first, kept by the
// daemon in recent.json.

/** The most recent folders the daemon keeps and the sidebar shows. */
export const MAX_RECENT_FOLDERS = 10;

/** recent.json: absolute folder paths, newest first. */
export const RecentFolders = z
  .array(z.string().max(1024).regex(ABSOLUTE_PATH, 'must be an absolute path'))
  .max(MAX_RECENT_FOLDERS);
export type RecentFolders = z.infer<typeof RecentFolders>;

/** A recent folder as GET /recent serves it. */
export const RecentFolder = z.object({
  path: z.string(),
  /** False once the folder is gone, so it cannot be started. */
  exists: z.boolean(),
});
export type RecentFolder = z.infer<typeof RecentFolder>;
export const RecentFolderList = z.array(RecentFolder);

// Preflight (docs/SPEC.md, Hook wiring): the programs FlightDirector needs, looked for once when
// the daemon starts.

/** `gh` is optional: only pull request info in the Git view needs it. */
export const ToolName = z.enum(['claude', 'git', 'curl', 'gh']);
export type ToolName = z.infer<typeof ToolName>;

/** What GET /preflight serves: the programs the daemon did not find. */
export const Preflight = z.object({ missing: z.array(ToolName).max(ToolName.options.length) });
export type Preflight = z.infer<typeof Preflight>;

/**
 * What GET /diagnostics serves (docs/SPEC.md, Diagnostics): a short report for a bug report, as
 * text, with paths, names, and tokens already replaced by placeholders.
 */
export const MAX_DIAGNOSTICS = 20_000;
export const Diagnostics = z.object({ report: z.string().max(MAX_DIAGNOSTICS) });
export type Diagnostics = z.infer<typeof Diagnostics>;

/**
 * GET /logs/trace (#520): a run's events that pass the filters `pnpm logs` takes, newest first,
 * before a sequence number to read older ones. The app's token only.
 */
export const TraceQuery = z.object({
  run: z.string().max(40).optional(),
  flight: z.string().max(100).optional(),
  mission: z.string().max(100).optional(),
  card: z.string().max(100).optional(),
  id: z.string().max(100).optional(),
  c: z.string().max(40).optional(),
  level: z.enum(['info', 'debug', 'trace']).optional(),
  since: z.string().max(40).optional(),
  before: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
export type TraceQuery = z.infer<typeof TraceQuery>;

export const TraceView = z.object({
  /** The runs kept, oldest first, by when each started. */
  runs: z.array(z.string()).max(50),
  /** The run read: the one asked for, or the newest. */
  run: z.string().nullable(),
  lines: z
    .array(
      z.object({
        t: z.number(),
        seq: z.number(),
        lvl: z.string(),
        proc: z.string(),
        c: z.string(),
        e: z.string(),
        id: z.record(z.string(), z.string()).optional(),
        d: z.unknown().optional(),
      }),
    )
    .max(200),
  /** Older lines that pass the filters are left. */
  more: z.boolean(),
});
export type TraceView = z.infer<typeof TraceView>;

/** GET /logs/daemon (#520): the end of daemon.log, and whether it goes on before that. */
export const DaemonLogTail = z.object({ text: z.string(), cut: z.boolean() });
export type DaemonLogTail = z.infer<typeof DaemonLogTail>;

/** DELETE /logs/trace (#622): how many trace files the user's Delete traces removed. */
export const TracesDeleted = z.object({ deleted: z.number().int().nonnegative() });
export type TracesDeleted = z.infer<typeof TracesDeleted>;

/**
 * The daemon's last errors and warnings, newest first, redacted as the report is, and how many
 * errors since it started the user has not seen (#524). GET /diagnostics/errors, the app's token only.
 */
export const DaemonErrors = z.object({
  unseen: z.number().int().min(0),
  errors: z
    .array(
      z.object({
        at: z.number(),
        level: z.enum(['error', 'warn']),
        text: z.string().max(2000),
      }),
    )
    .max(10),
});
export type DaemonErrors = z.infer<typeof DaemonErrors>;
