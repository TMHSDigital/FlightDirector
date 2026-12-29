// The Assistant's act tools (docs/SPEC.md, Assistant): what it can do in the app, each through a
// service the app's own routes use, none by running a command. In Limited the limits in
// assistant-limits.ts decide each call from the request and the user's settings: within them it
// runs, past them it becomes a card the user answers (assistant-asks.ts), and what could answer
// for the user is refused outright. In Full (the user's choice, held by the daemon) what Limited
// would ask is done and logged as not asked, and a few tools act as the user (FULL_TOOLS). Every
// action is written to the Assistant log.
import path from 'node:path';
import {
  ABSOLUTE_PATH,
  type AssistantLevel,
  BranchName,
  CloneRequest,
  type CloneStatus,
  CreateFlightRequest,
  CreateMissionRequest,
  claudeFlags,
  errorText,
  FirstPrompt,
  FlightId,
  type FlightInfo,
  FlightName,
  type FlightRecord,
  type FlightStatus,
  type FlightWorktree,
  holdsPrompt,
  IssueNumber,
  issueFromBranch,
  MAX_ASK_DETAIL,
  MAX_ASK_DETAILS,
  MAX_MEMBER_CAP,
  MAX_WINDOW_TYPE,
  MISSION_OVER_PHASES,
  type MissionInfo,
  type MissionLogEntry,
  PERMISSION_MODES,
  type PermissionAnswer,
  type PermissionCard,
  promptable,
  QuestionAnswer,
  type QuestionCard,
  type RepoDefaults,
  repoNameFromUrl,
  SEARCH_QUERY,
  type SearchHit,
  type Settings,
  Settings as SettingsSchema,
  WINDOW_INPUTS,
  WINDOW_KEYS,
} from '@fd/shared';
import { z } from 'zod';
import type { AskOutcome } from './assistant-asks.js';
import {
  commandRefusal,
  commandStart,
  flightsNamed,
  handsOffFolder,
  launchNeedsUser,
  MAX_UNASKED_FLIGHTS,
  missionNeedsUser,
  promptRefusal,
  reachesAppData,
  shortPath,
  TURN_LIMITS,
  UNCOUNTED_ACTS,
} from './assistant-limits.js';
import { RequestError } from './errors.js';
import { FlightError, STILL_WAKING } from './flights.js';
import { badArguments, type ToolResult } from './mcp-tools.js';
import { pathKey, samePath } from './path-list.js';
import { quoted } from './report-back.js';
import { ASK_TOOL } from './status.js';
import type { WindowTool } from './window-bridge.js';

/** How many flights one prompt_flights types into at most. */
export const MAX_PROMPT_FLIGHTS = 50;
/** How many flights one set_followup records at most. */
export const MAX_FOLLOWUP_FLIGHTS = 100;
/** How long ask me later waits, in minutes. */
export const FOLLOWUP_MINUTES = { min: 15, max: 1440 } as const;

/** How many flights one start_launch starts at most. */
export const MAX_LAUNCH_ROWS = 8;

const folder = z.string().max(1024).regex(ABSOLUTE_PATH, 'must be an absolute path');
const mode = z.enum(PERMISSION_MODES);
const model = z.string().trim().min(1).max(100);
const why = z.string().trim().min(1).max(1000);

const LaunchRow = z.object({
  folder,
  name: FlightName.optional(),
  prompt: FirstPrompt.optional(),
  mode: mode.optional(),
  model: model.optional(),
  addDirs: z.array(folder).max(8).optional(),
  chrome: z.boolean().optional(),
  worktree: z.object({ branch: BranchName, base: BranchName.optional() }).optional(),
  issue: IssueNumber.optional(),
});
type LaunchRow = z.infer<typeof LaunchRow>;

/** Each act tool's arguments, checked before it runs. They must say what ACT_TOOLS tells the model. */
export const ACT_INPUTS = {
  start_launch: z.object({
    flights: z.array(LaunchRow).min(1).max(MAX_LAUNCH_ROWS),
    why,
    report: z.boolean().optional(),
    preview: z.boolean().optional(),
  }),
  start_mission: z.object({
    repo: folder,
    goal: z.string().trim().min(1).max(8000),
    name: z.string().trim().min(1).max(80).optional(),
    base: BranchName.optional(),
    mode: mode.optional(),
    model: model.optional(),
    cap: z.number().int().min(1).max(MAX_MEMBER_CAP).optional(),
    why,
  }),
  prompt_flight: z.object({
    flight: FlightId,
    text: z.string().trim().min(1).max(20_000),
    issue: IssueNumber.optional(),
    report: z.boolean().optional(),
    when_ready: z.boolean().optional(),
  }),
  prompt_flights: z
    .object({
      flights: z.array(FlightId).min(1).max(MAX_PROMPT_FLIGHTS),
      text: z.string().trim().min(1).max(20_000),
      why,
      issue: IssueNumber.optional(),
      report: z.boolean().optional(),
      when_ready: z.boolean().optional(),
      preview: z.boolean().optional(),
    })
    // An issue goes to one flight.
    .refine((i) => i.issue === undefined || i.flights.length === 1, {
      message: 'An issue is for one flight: prompt each flight on its own issue.',
    }),
  waiting_questions: z.object({}),
  relay_answer: z
    .object({
      flight: FlightId,
      text: z.string().trim().min(1).max(20_000).optional(),
      answers: QuestionAnswer.shape.answers.optional(),
    })
    .refine((i) => (i.text === undefined) !== (i.answers === undefined), {
      message:
        'give text (for a turn that ended on a question) or answers (for a question menu), not both',
    }),
  set_followup: z.object({
    flights: z.array(FlightId).min(1).max(MAX_FOLLOWUP_FLIGHTS),
    decision: z.enum(['leave', 'later']),
    minutes: z.number().int().min(FOLLOWUP_MINUTES.min).max(FOLLOWUP_MINUTES.max).optional(),
  }),
  stop_flight: z.object({ flight: FlightId }),
  close_flight: z.object({ flight: FlightId, why }),
  close_flights: z.object({
    flights: z.array(FlightId).min(1).max(MAX_PROMPT_FLIGHTS),
    why,
    preview: z.boolean().optional(),
  }),
  remove_worktree: z.object({ flight: FlightId, why }),
  answer_card: z.object({
    card: z.string().min(1).max(64),
    decision: z.enum(['allow', 'allow-mission', 'deny']),
    reason: z.string().trim().max(1000).optional(),
  }),
  approve_plan: z.object({ mission: z.string().min(1).max(100), plan: z.string().min(8).max(128) }),
  land_mission: z.object({ mission: z.string().min(1).max(100) }),
  abandon_mission: z.object({ mission: z.string().min(1).max(100), why }),
  set_settings: z.object({ settings: z.record(z.string(), z.unknown()) }),
  resume_flight: z.object({ flight: FlightId }),
  list_previous: z.object({}),
  resume_previous: z.object({ id: FlightId }),
  rename_flight: z.object({ flight: FlightId, name: FlightName }),
  mute_flight: z.object({ flight: FlightId, muted: z.boolean() }),
  change_plan: z.object({
    mission: z.string().min(1).max(100),
    changes: z.string().trim().min(1).max(4000),
  }),
  search_output: z.object({ query: z.string().min(SEARCH_QUERY.min).max(SEARCH_QUERY.max) }),
  mission_log: z.object({
    mission: z.string().min(1).max(100),
    lines: z.number().int().min(1).max(500).optional(),
  }),
  send_first_prompt: z.object({ flight: FlightId, why }),
  clone_repo: z.object({
    url: z.string().trim().max(2000),
    parent: folder,
    folder: z.string().max(200).optional(),
    why,
  }),
  clone_status: z.object({ id: z.string().min(1).max(100) }),
  window_look: WINDOW_INPUTS.window_look,
  window_click: WINDOW_INPUTS.window_click,
  window_type: WINDOW_INPUTS.window_type,
  window_key: WINDOW_INPUTS.window_key,
  window_scroll: WINDOW_INPUTS.window_scroll,
  ask_user: z.object({
    what: z.string().trim().min(1).max(300),
    why: z.string().trim().min(1).max(600),
  }),
} satisfies Record<string, z.ZodType>;

const text = (maxLength: number) => ({ type: 'string', maxLength });
const WHY = {
  ...text(1000),
  description: 'Why, in a sentence the user can check. It is shown to them and kept in the log.',
};
const MODE = { type: 'string', enum: [...PERMISSION_MODES] };

const FULL_ONLY = 'Only in Full ("act as me"), which the user turns on in Settings.';

/**
 * The settings no tool changes, one list for the refusal, the write-back, and the tool's
 * description (#632): the Assistant's own section, the hotkeys, detailed logging, and the flights'
 * activity record (#517: an audit trail, not the Assistant's to turn off), and the ask window (it
 * decides how plainly the Assistant's own requests are seen), and the user's rules for every
 * flight (#519).
 */
export const PROTECTED_SETTINGS = [
  'assistant',
  'hotkeys',
  'logging',
  'activityRecord',
  'askWindow',
  'rules',
] as const;
const PROTECTED_LOWER = PROTECTED_SETTINGS.map((k) => k.toLowerCase());

/** The tools that act as the user, and so only work in Full. */
export const FULL_TOOLS: ReadonlySet<string> = new Set([
  'answer_card',
  'approve_plan',
  'land_mission',
  'abandon_mission',
  'set_settings',
  'window_click',
  'window_type',
  'window_key',
  'window_scroll',
]);

/** The act tools, as MCP lists them. */
export const ACT_TOOLS = [
  {
    name: 'start_launch',
    description: `Start one to ${MAX_LAUNCH_ROWS} flights, as the Launch dialog does: each in a folder, optionally with a name, a first prompt, a model, extra folders (addDirs), its own git worktree on a branch (worktree.branch, from worktree.base or the checked-out branch), and the GitHub issue it works on (issue; no two running flights in a repo take one issue). Leave mode unset to use the user's own permission mode, or choose plan. chrome: true lets the flight use Claude in Chrome (the user's own Chrome, with their sign-ins). Any other mode, a whole drive, the user's home folder, or chrome is put to the user as a card first, and starts only if they allow it. Set report to true to get one note from FlightDirector when the flights have finished the turn this starts, need the user, or ended (after 30 minutes it says which still work, and one more note comes as each finishes): end your turn then instead of checking on them; the turn the note starts runs at Limited. Set preview to true to run every check and get exactly what it would do (which flights, which are skipped and why, whether a card would ask the user) with nothing done; show that to the user before you ask them, and call again without preview to do it (it checks everything again).`,
    inputSchema: {
      type: 'object',
      properties: {
        flights: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_LAUNCH_ROWS,
          items: {
            type: 'object',
            properties: {
              folder: text(1024),
              name: text(80),
              prompt: text(20_000),
              mode: MODE,
              model: text(100),
              addDirs: { type: 'array', maxItems: 8, items: text(1024) },
              chrome: { type: 'boolean' },
              worktree: {
                type: 'object',
                properties: { branch: text(200), base: text(200) },
                required: ['branch'],
                additionalProperties: false,
              },
              issue: { type: 'integer', minimum: 1 },
            },
            required: ['folder'],
            additionalProperties: false,
          },
        },
        why: WHY,
        report: { type: 'boolean' },
        preview: { type: 'boolean' },
      },
      required: ['flights', 'why'],
      additionalProperties: false,
    },
  },
  {
    name: 'start_mission',
    description:
      "Start a mission: a Flight Director plans a crew for the goal in one repo. The user still approves its plan in the app before anything starts. Unset options use the user's mission defaults from Settings. A mode looser than that default, a whole drive, or the home folder is put to the user as a card first.",
    inputSchema: {
      type: 'object',
      properties: {
        repo: text(1024),
        goal: text(8000),
        name: text(80),
        base: text(200),
        mode: MODE,
        model: text(100),
        cap: { type: 'integer', minimum: 1, maximum: MAX_MEMBER_CAP },
        why: WHY,
      },
      required: ['repo', 'goal', 'why'],
      additionalProperties: false,
    },
  },
  {
    name: 'prompt_flight',
    description:
      'Type a prompt into a flight waiting for its next prompt (idle, done, scheduled, paused, or in background with only shells running), as the user would. Text only. Refused while the flight is working, starting, in background with other work (a subagent, for example), or waiting on the user (only they answer its permission prompts and questions), and for text that starts with /, !, or #, which Claude Code reads as a command. Refused for a member of a running mission, which its Flight Director steers: prompt the Director instead. flight is an id from app_status. Set when_ready to true to have the prompt held for a flight that is working, starting, or in background, and typed once when its turn ends, instead of refused: use it when the user wants it done next and need not hear back first. The user sees that it is held and can cancel it. Set report to true to get one note from FlightDirector when the flights have finished the turn this starts, need the user, or ended (after 30 minutes it says which still work, and one more note comes as each finishes): end your turn then instead of checking on them; the turn the note starts runs at Limited.',
    inputSchema: {
      type: 'object',
      properties: {
        flight: { type: 'string' },
        text: text(20_000),
        issue: { type: 'integer', minimum: 1 },
        report: { type: 'boolean' },
        when_ready: { type: 'boolean' },
      },
      required: ['flight', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'prompt_flights',
    description: `Type one prompt into each of 1 to ${MAX_PROMPT_FLIGHTS} flights, as prompt_flight does, for the same next step in many at once. Each must be waiting for its next prompt, as for prompt_flight: a flight that is working, starting, in background with work other than shells, ended, or waiting on the user is skipped (in Full too), and the answer says which got it and why each other did not. Give issue only with one flight (an issue goes to one flight): that flight then works on it. Set when_ready to true to have the prompt held for each flight that is busy and typed when its turn ends, as prompt_flight does. Set report to true to get one note from FlightDirector when the flights have finished the turn this starts, need the user, or ended (after 30 minutes it says which still work, and one more note comes as each finishes): end your turn then instead of checking on them; the turn the note starts runs at Limited. Set preview to true to run every check and get exactly what it would do (which flights, which are skipped and why, whether a card would ask the user) with nothing done; show that to the user before you ask them, and call again without preview to do it (it checks everything again).`,
    inputSchema: {
      type: 'object',
      properties: {
        flights: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_PROMPT_FLIGHTS,
          items: { type: 'string' },
        },
        text: text(20_000),
        why: WHY,
        issue: { type: 'integer', minimum: 1 },
        report: { type: 'boolean' },
        when_ready: { type: 'boolean' },
        preview: { type: 'boolean' },
      },
      required: ['flights', 'text', 'why'],
      additionalProperties: false,
    },
  },
  {
    name: 'waiting_questions',
    description:
      'The questions flights are waiting on the user for (#637): each open question menu (its questions and options, by flight), and each flight whose turn ended on a question in its last message (askedUser; read the whole message with flight_detail). Call it in the turn you tell the user about them: relay_answer works only for a flight whose question this read in the same turn. Tell the user what each flight asks, in its own words, and wait for their answer. Never answer a question yourself, and never guess what the user wants.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'relay_answer',
    description:
      "Pass on the user's own answer to a flight that waits on a question (#637), when they give it to you, for example from Claude Duet or the Claude app. Only what the user said, never an answer of your own. For an open question menu give answers: for each question, by its exact text, {labels: [the options the user picked]} or {other: their own words}. For a turn that ended on a question give text, typed to the flight as the user's reply. Refused unless waiting_questions showed that flight's question in this turn, and for a flight kept hands off or a member of a running mission (tell its Director instead). It never answers a permission card: that is answer_card, in Full.",
    inputSchema: {
      type: 'object',
      properties: {
        flight: { type: 'string' },
        text: text(20_000),
        answers: {
          type: 'object',
          additionalProperties: {
            type: 'object',
            properties: {
              labels: { type: 'array', items: { type: 'string' } },
              other: { type: 'string' },
            },
            additionalProperties: false,
          },
        },
      },
      required: ['flight'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_followup',
    description: `Record the user's answer about idle flights from changes_since: leave (do not ask again until the flight changes) or later (ask again after minutes, ${FOLLOWUP_MINUTES.min} to ${FOLLOWUP_MINUTES.max}, 60 by default). Prompting, stopping, or closing a flight clears it by itself.`,
    inputSchema: {
      type: 'object',
      properties: {
        flights: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_FOLLOWUP_FLIGHTS,
          items: { type: 'string' },
        },
        decision: { type: 'string', enum: ['leave', 'later'] },
        minutes: { type: 'integer', minimum: FOLLOWUP_MINUTES.min, maximum: FOLLOWUP_MINUTES.max },
      },
      required: ['flights', 'decision'],
      additionalProperties: false,
    },
  },
  {
    name: 'stop_flight',
    description:
      'Stop a running flight, and wait until it has exited (a few seconds). It stays in the list and can be resumed with its conversation. Refused for a member of a running mission: ask its Flight Director to stop it, so the mission knows it was left out.',
    inputSchema: {
      type: 'object',
      properties: { flight: { type: 'string' } },
      required: ['flight'],
      additionalProperties: false,
    },
  },
  {
    name: 'close_flight',
    description:
      'Take an exited flight off the list. The user is asked first, with a card; it is closed only if they allow it.',
    inputSchema: {
      type: 'object',
      properties: { flight: { type: 'string' }, why: WHY },
      required: ['flight', 'why'],
      additionalProperties: false,
    },
  },
  {
    name: 'close_flights',
    description: `Stop and close 1 to ${MAX_PROMPT_FLIGHTS} finished flights at once, as the app's Clear finished does: each must be done or idle (or already exited) and in no running mission. The user is asked first with one card that names them all. A flight that started a turn meanwhile, or is in a running mission, is skipped, and the answer says which were closed and why each other was not. A closed flight's conversation can still be resumed from its folder, and a worktree stays on disk. Set preview to true to run every check and get exactly what it would do (which flights, which are skipped and why, whether a card would ask the user) with nothing done; show that to the user before you ask them, and call again without preview to do it (it checks everything again).`,
    inputSchema: {
      type: 'object',
      properties: {
        flights: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: MAX_PROMPT_FLIGHTS,
        },
        why: WHY,
        preview: { type: 'boolean' },
      },
      required: ['flights', 'why'],
      additionalProperties: false,
    },
  },
  {
    name: 'remove_worktree',
    description:
      'Delete the worktree folder of an exited flight that is in no mission (its branch stays). The user is asked first, with a card. A worktree with uncommitted changes is kept, and the answer says how many.',
    inputSchema: {
      type: 'object',
      properties: { flight: { type: 'string' }, why: WHY },
      required: ['flight', 'why'],
      additionalProperties: false,
    },
  },
  {
    name: 'resume_flight',
    description:
      'Start an exited flight again, as its row does: with its conversation when it has one, else a new one with the same folder and settings. flight is an id from app_status.',
    inputSchema: {
      type: 'object',
      properties: { flight: { type: 'string' } },
      required: ['flight'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_previous',
    description:
      'The flights of the last run of FlightDirector that can be resumed (the resume banner): id, name, folder, and when each was saved.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'resume_previous',
    description: 'Resume one flight of the last run, by its id from list_previous.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'rename_flight',
    description:
      "Give a flight its own name, kept when it resumes. Not for a mission's flights, which keep the names their mission knows them by.",
    inputSchema: {
      type: 'object',
      properties: { flight: { type: 'string' }, name: text(80) },
      required: ['flight', 'name'],
      additionalProperties: false,
    },
  },
  {
    name: 'mute_flight',
    description:
      'Mute or unmute Houston for a flight. Unmuting works always. Muting hides its alerts from the user, so it only works in Full ("act as me").',
    inputSchema: {
      type: 'object',
      properties: { flight: { type: 'string' }, muted: { type: 'boolean' } },
      required: ['flight', 'muted'],
      additionalProperties: false,
    },
  },
  {
    name: 'change_plan',
    description:
      'Ask a mission\'s Director to change its proposed plan, as the user\'s "Ask for changes" does. The Director proposes a new plan, which the user still approves.',
    inputSchema: {
      type: 'object',
      properties: { mission: { type: 'string' }, changes: text(4000) },
      required: ['mission', 'changes'],
      additionalProperties: false,
    },
  },
  {
    name: 'search_output',
    description: `Find which flights printed some text: lines of any flight's terminal that hold query (any case, ${SEARCH_QUERY.min} to ${SEARCH_QUERY.max} characters), newest first, with the flight each is from.`,
    inputSchema: {
      type: 'object',
      properties: { query: text(SEARCH_QUERY.max) },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'mission_log',
    description:
      "A mission's log, oldest first: every step from its start to its landing (plans, members started, permissions, refusals, merges). lines is how many of the newest to give (100 by default, at most 500).",
    inputSchema: {
      type: 'object',
      properties: {
        mission: { type: 'string' },
        lines: { type: 'integer', minimum: 1, maximum: 500 },
      },
      required: ['mission'],
      additionalProperties: false,
    },
  },
  {
    name: 'send_first_prompt',
    description:
      'Type a flight\'s waiting first prompt now, as "Send first prompt" on its row does, for a flight that is stuck starting because Claude\'s SessionStart never arrived. If Claude is asking whether to trust the folder, the prompt would go into that question, so the user is asked first with a card.',
    inputSchema: {
      type: 'object',
      properties: { flight: { type: 'string' }, why: WHY },
      required: ['flight', 'why'],
      additionalProperties: false,
    },
  },
  {
    name: 'clone_repo',
    description:
      "Clone a git repository from an https or ssh URL into a new folder (folder, by default the repository's name) inside an existing one (parent), as the app's Clone does. It reaches the network and makes a folder, so the user is asked first with a card. clone_status says how far it is.",
    inputSchema: {
      type: 'object',
      properties: { url: text(2000), parent: text(1024), folder: text(200), why: WHY },
      required: ['url', 'parent', 'why'],
      additionalProperties: false,
    },
  },
  {
    name: 'clone_status',
    description: 'How far a clone started with clone_repo is: cloning, done, failed, or cancelled.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'window_look',
    description:
      "Look at FlightDirector's own window: a screenshot, and a list of the controls on screen, each with a number (id), a role, a name, and where it is. Controls marked protected are the user's alone. window names another of the app's windows (the answer lists them); the default is the board. Never anything outside FlightDirector.",
    inputSchema: {
      type: 'object',
      properties: { window: text(64) },
      additionalProperties: false,
    },
  },
  {
    name: 'window_click',
    description: `${FULL_ONLY} Click in FlightDirector's window as the user would: a control by its id from the last window_look, or a point (x, y) when it has none. Protected controls refuse. Look again afterwards to see what changed.`,
    inputSchema: {
      type: 'object',
      properties: {
        window: text(64),
        id: { type: 'integer', minimum: 1 },
        x: { type: 'integer', minimum: 0 },
        y: { type: 'integer', minimum: 0 },
        button: { type: 'string', enum: ['left', 'right'] },
        double: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'window_type',
    description: `${FULL_ONLY} Type text into whatever has the keyboard in FlightDirector's window (click a field first). Text only: use window_key for Enter and the like.`,
    inputSchema: {
      type: 'object',
      properties: { window: text(64), text: text(MAX_WINDOW_TYPE) },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'window_key',
    description: `${FULL_ONLY} Press one key in FlightDirector's window: ${Object.keys(WINDOW_KEYS).join(', ')}. shift goes with Tab only. No other keys or modifiers exist here, so no app hotkey can be pressed.`,
    inputSchema: {
      type: 'object',
      properties: {
        window: text(64),
        key: { type: 'string', enum: Object.keys(WINDOW_KEYS) },
        shift: { type: 'boolean' },
      },
      required: ['key'],
      additionalProperties: false,
    },
  },
  {
    name: 'window_scroll',
    description: `${FULL_ONLY} Scroll FlightDirector's window at a point by dy pixels (positive scrolls down).`,
    inputSchema: {
      type: 'object',
      properties: {
        window: text(64),
        x: { type: 'integer', minimum: 0 },
        y: { type: 'integer', minimum: 0 },
        dy: { type: 'integer', minimum: -5000, maximum: 5000 },
      },
      required: ['x', 'y', 'dy'],
      additionalProperties: false,
    },
  },
  {
    name: 'ask_user',
    description:
      'Ask the user to allow something you may not do yourself, with a card that says what and why and has Allow and Deny. Answers allowed, denied, or that they have not answered. Use it before telling them to do something by hand.',
    inputSchema: {
      type: 'object',
      properties: { what: text(300), why: { ...WHY, maxLength: 600 } },
      required: ['what', 'why'],
      additionalProperties: false,
    },
  },
  {
    name: 'answer_card',
    description: `${FULL_ONLY} Answer a permission card for the user: allow or deny the one call, or allow-mission for a mission flight's card (that call and calls like it for the mission). card is an id from list_cards. Never one of your own cards. reason is told to the flight when you deny. A card with an agent (one of the flight's agents asked, often because a project's hook wants a person to confirm) is refused unless the user turned that on in Settings, and then only one list_cards showed in this turn: tell the user what it asks, and answer only as they say.`,
    inputSchema: {
      type: 'object',
      properties: {
        card: { type: 'string' },
        decision: { type: 'string', enum: ['allow', 'allow-mission', 'deny'] },
        reason: text(1000),
      },
      required: ['card', 'decision'],
      additionalProperties: false,
    },
  },
  {
    name: 'approve_plan',
    description: `${FULL_ONLY} Approve a mission's plan for the user, so its Director can start the members. Pass plan: the planDigest mission_detail gave with the plan you read. A plan the Director has changed since, in any part, is not approved.`,
    inputSchema: {
      type: 'object',
      properties: { mission: { type: 'string' }, plan: text(128) },
      required: ['mission', 'plan'],
      additionalProperties: false,
    },
  },
  {
    name: 'land_mission',
    description: `${FULL_ONLY} Tell a mission's Director that the user wants the work landed now. The Director merges, tests, and lands it, fast-forward only; nothing is pushed.`,
    inputSchema: {
      type: 'object',
      properties: { mission: { type: 'string' } },
      required: ['mission'],
      additionalProperties: false,
    },
  },
  {
    name: 'abandon_mission',
    description: `${FULL_ONLY} Abandon a mission that has not landed: its flights stop and its clean worktrees and merged branches go. Unmerged work stays on its branch.`,
    inputSchema: {
      type: 'object',
      properties: { mission: { type: 'string' }, why: WHY },
      required: ['mission', 'why'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_settings',
    description: `${FULL_ONLY} Change FlightDirector's settings: pass only the settings to change, as get_settings names them; null unsets one. The Assistant's own settings, the hotkeys, detailed logging, the flights' activity record, and the user's rules for every flight (${PROTECTED_SETTINGS.join(', ')}) are the user's alone and are refused.`,
    inputSchema: {
      type: 'object',
      properties: { settings: { type: 'object' } },
      required: ['settings'],
      additionalProperties: false,
    },
  },
] as const;

/** What the act tools use: the daemon's own services, each as the app's routes call it. */
export interface AssistantActServices {
  /**
   * What the tools keep between calls, the same object on every call of one daemon (newActState).
   * Without it, kept by this services object, which a test reuses across its calls.
   */
  state?: ActState;
  flights: () => FlightInfo[];
  settings: () => Promise<Settings>;
  /** The user's home folder, which no flight of the Assistant's starts in unasked. */
  home: string;
  /** FlightDirector's own data folder, which holds its settings: no flight starts there unasked. */
  appData: string;
  /** The folder as the disk has it (short names and links resolved), or as given when it cannot be read. */
  realPath: (folder: string) => Promise<string>;
  ask: (what: string, why: string, details?: readonly string[]) => Promise<AskOutcome>;
  log: (entry: { tool: string; text: string; outcome?: string }) => Promise<void>;
  startFlight: (body: CreateFlightRequest) => Promise<FlightInfo>;
  startMission: (
    body: CreateMissionRequest,
  ) => Promise<{ mission: MissionInfo; director: FlightInfo }>;
  /** Types a prompt as the app does; answers whether it was sent, or the status that refused it. */
  prompt: (
    flightId: string,
    text: string,
  ) => { sent: boolean; status: FlightStatus | null; why?: string };
  /** Holds a prompt for the end of the flight's turn (#707); false when it cannot be held. */
  queue: (flightId: string, text: string) => boolean;
  /** Whether Claude took the prompt just typed: null when it did, else why not (#682). */
  promptSettled?: (flightId: string) => Promise<string | null>;
  /** The Assistant was told that this flight has not taken its prompt yet: a note if it does (#728). */
  promptDoubted?: (flightId: string) => void;
  stop: (flightId: string) => void;
  close: (flightId: string) => void;
  /**
   * What the Assistant may do right now, held by the daemon (assistant.ts): read on every call,
   * never taken from the call.
   */
  level: () => AssistantLevel;
  missions: () => MissionInfo[];
  /** The cards of flights in no mission. */
  flightCards: () => PermissionCard[];
  /** Answer a card as the app's own route would; false when it no longer waits. */
  answerCard: (
    cardId: string,
    missionId: string | null,
    answer: PermissionAnswer,
  ) => Promise<boolean>;
  /** Approve the plan if it is still the one read, by its digest; null once approved, or why not. */
  approvePlan: (missionId: string, digest: string) => Promise<string | null>;
  /** Types a line to a mission's Director, as the app does for the user. */
  tellDirector: (missionId: string, text: string) => void;
  abandon: (missionId: string) => Promise<void>;
  /** Saves settings and tells every window, as the app's own save does. */
  saveSettings: (next: Settings) => Promise<void>;
  /** Type a flight's pending first prompt now, as its row's Send first prompt does. */
  sendFirstPrompt: (flightId: string) => void;
  /** Start a clone as the app's Clone does; throws a RequestError when it cannot start. */
  clone: (request: CloneRequest) => Promise<CloneStatus>;
  cloneStatus: (id: string) => CloneStatus | null;
  /** Start an exited flight again (Resume, or Start again), as its row does. */
  startAgain: (flightId: string) => Promise<FlightInfo>;
  /** The previous run's flights that can be resumed, and resuming one. */
  previous: () => FlightRecord[];
  resumePrevious: (id: string) => Promise<FlightInfo>;
  rename: (flightId: string, name: string) => void;
  mute: (flightId: string, muted: boolean) => void;
  /**
   * Tell a mission's Director what to change in its plan, with a line in the mission's log: the
   * app's own function, so its checks too. Null once asked, or why not (#612).
   */
  changePlan: (missionId: string, changes: string) => Promise<{ error: string } | null>;
  search: (query: string) => Promise<SearchHit[]>;
  missionLog: (missionId: string) => Promise<MissionLogEntry[]>;
  /**
   * Ask Electron main to look at or use the app's window (window-bridge.ts). Never rejects: a
   * window that is not there, or does not answer, is a failed result.
   */
  window: (
    tool: WindowTool,
    args: Record<string, unknown>,
  ) => Promise<{ ok: boolean; text: string; image?: string }>;
  /** Null once the worktree is gone, or why it was kept. */
  removeWorktree: (
    target: Pick<FlightWorktree, 'repo' | 'path'>,
  ) => Promise<{ error: string; changes?: number } | null>;
  /** The issue a flight works on now (null for none). */
  setIssue: (flightId: string, issue: number | null) => void;
  /**
   * The running flight, but `except`, that works on this issue in the repo `folder` is in (any
   * folder of it, or a worktree of it), or null.
   */
  issueHolder: (folder: string, issue: number, except?: string) => Promise<FlightInfo | null>;
  /** The git root of the repo `folder` is in, or the folder itself outside a repo. */
  repoOf: (folder: string) => Promise<string>;
  /**
   * The defaults the user keeps for the repo `folder` is in (Settings, Repos, #511): a start
   * takes from them only what it leaves out. Read only: no tool changes them. None when omitted.
   */
  repoDefaults?: (folder: string) => Promise<RepoDefaults>;
  /** Record what the user decided about idle flights (changes.ts); returns the ids recorded. */
  followUp: (
    flightIds: readonly string[],
    decision: 'leave' | 'later',
    minutes?: number,
  ) => string[];
  /** A flight was acted on: what was decided about it no longer holds. */
  clearFollowUp: (flightId: string) => void;
  /** Whether the user is typing in this flight's tile now: nothing is typed into their words. */
  hasDraft: (flightId: string) => boolean;
  /** The tools of a flight's calls waiting on the user; none known when not given (#557). */
  waitingTools?: (flightId: string) => readonly string[];
  /** Whether the Assistant's current turn was started by the repeat (#539); false if not given. */
  repeatTurn?: () => boolean;
  /**
   * When the Assistant's current turn started, as the daemon saw it start (RepeatService
   * assistantTurn): its own hook cannot start one. Without it, FlightInfo.turnSince.
   */
  assistantTurn?: () => number | null;
  /** Report back on these flights once they have done the turn just given (#534): why not, or null. */
  reportBack?: (flightIds: string[], what: string, held?: string[]) => string | null;
  /** Every flight's question cards (#637); none when not given. */
  questions?: () => QuestionCard[];
  /** Answer a question card as the app's route does, marked as the Assistant's relay (#637). */
  answerQuestion?: (
    cardId: string,
    answer: QuestionAnswer,
  ) => { ok: true; answers: Record<string, string> } | { ok: false; error: string };
}

const error = (text: string): ToolResult => ({ text, isError: true });
const ok = (value: unknown): ToolResult => ({
  text: typeof value === 'string' ? value : JSON.stringify(value),
});

/** What the Assistant is told when a card did not end in Allow. */
function notAllowed(outcome: Exclude<AskOutcome, 'allow'>): ToolResult {
  if (outcome === 'deny') {
    return error(
      'The user said no on the card. Do not do it another way; tell them it was not done.',
    );
  }
  if (outcome === 'timeout') {
    return error(
      'The user has not answered the card, and it has gone. Nothing was done. Tell them what you wanted to do and wait for them to ask again.',
    );
  }
  return error(
    'The card could not be shown (too many are waiting already, or FlightDirector is closing). Nothing was done.',
  );
}

/** A flight's name, else its branch, else its folder; callAssistantAct's label() tells twins apart. */
const baseLabel = (f: FlightInfo) => f.name ?? f.worktree?.branch ?? shortPath(f.cwd);

/** Text cut to fit, with a mark that it was. */
const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 3)}...` : text;

/**
 * One flight of a launch as a card shows it: what decides how much it can do first (its mode and
 * every folder it reaches), then the rest, with its prompt's start last.
 */
function rowFacts(row: LaunchRow): string {
  return [
    row.mode ? `mode ${row.mode}` : 'your own permission mode',
    `in ${shortPath(row.folder)}`,
    row.addDirs?.length
      ? `also reaching ${row.addDirs.map((dir) => shortPath(dir, 40)).join(', ')}`
      : null,
    row.chrome ? 'with Claude in Chrome' : null,
    row.worktree
      ? `worktree ${row.worktree.branch}${row.worktree.base ? ` from ${row.worktree.base}` : ''}`
      : null,
    row.model ? `model ${row.model}` : null,
    row.name ? `named ${row.name}` : null,
    row.prompt ? `prompt: ${clip(row.prompt.replace(/\s+/g, ' '), 100)}` : null,
  ]
    .filter(Boolean)
    .join(', ');
}

/** The phases of a mission that is over: its flights are the user's to close then. */
const ENDED_PHASES = MISSION_OVER_PHASES;
/**
 * Why the Assistant may not prompt or stop this flight, or null: a member of a running mission is
 * steered by its Flight Director alone (#532). The Director may be prompted: it is how the user
 * talks to a mission.
 */
function missionMemberRefusal(
  missions: readonly MissionInfo[],
  flight: FlightInfo,
  verb: 'prompt' | 'stop',
): string | null {
  if (!flight.constellation || flight.role === 'director') return null;
  const mission = missions.find((m) => m.id === flight.constellation?.id);
  if (!mission || ENDED_PHASES.includes(mission.phase)) return null;
  return `it is a member of the running mission ${mission.name}, which its Flight Director steers: ${verb === 'prompt' ? 'prompt the Director instead (prompt_flight to it), or use change_plan for the plan' : 'ask the Director to stop it (prompt_flight to the Director), so the mission knows it was left out'}`;
}

/** How long stop_flight and close_flights wait for the flights they stopped to exit. */
const EXIT_WAIT_MS = 15_000;

/**
 * Names as card lines, as many to a line as fit, so one card can name up to MAX_PROMPT_FLIGHTS
 * flights. A list that does not fit is refused by the card, never cut.
 */
function wrapNames(names: readonly string[]): string[] {
  const lines: string[] = [];
  for (const name of names) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + name.length + 2 <= MAX_ASK_DETAIL) {
      lines[lines.length - 1] = `${last}, ${name}`;
    } else lines.push(name);
  }
  return lines;
}

/** Why nothing is typed into a flight: the user's unsent words there would be sent with it. */
const TYPING = 'the user is typing in that flight; try again once they have sent it';
const NOT_HELD = 'its prompt could not be held: its turn just ended, or too much is held already';

/** What the Assistant's tools keep between calls, one per daemon (#633). */
export interface ActState {
  /**
   * The issues a start_launch has checked and not yet started, by repo and number (#528): a
   * second start, or a prompt that moves a flight, finds one taken while the first start still
   * waits on its card or on `git worktree add`. Given back once the start is over: its flight
   * holds the issue then.
   */
  claimedIssues: Set<string>;
  /**
   * The flights each start_launch underway has not started yet, by the order the starts claimed
   * in, so a start counts those of the starts before it (#528).
   */
  startsUnderway: Map<number, number>;
  lastStart: number;
  /**
   * What the Assistant has done in its current turn (#539), told apart by when the turn began as
   * the daemon saw it start (ActServices.assistantTurn), never by a hook its own token can post:
   * acting calls, the flights they named, and whether the user let it go on past the limit for
   * the rest of the turn.
   */
  turnActs: { turn: number | null | undefined; calls: number; flights: number; allowed: boolean };
  /**
   * The flights whose question waiting_questions showed in the Assistant's current turn (#637),
   * told apart by when the turn began, as turnActs is: relay_answer passes on an answer only to
   * one of them.
   */
  questionsRead: { turn: number | null | undefined; flights: Set<string> };
  /**
   * The cards list_cards showed in the Assistant's current turn (#681), keyed as questionsRead
   * is: answer_card answers a card one of a flight's agents asked for only among them.
   */
  cardsRead: { turn: number | null | undefined; cards: Set<string> };
}

/** list_cards showed these cards in the Assistant's turn that began at `turn` (#681). */
export function noteCardsRead(state: ActState, turn: number | null, ids: readonly string[]): void {
  if (state.cardsRead.turn !== turn) state.cardsRead = { turn, cards: new Set() };
  for (const id of ids) state.cardsRead.cards.add(id);
}
/** A daemon's ActState, made once and passed in AssistantActServices.state on every call. */
export function newActState(): ActState {
  return {
    claimedIssues: new Set(),
    startsUnderway: new Map(),
    lastStart: 0,
    turnActs: { turn: undefined, calls: 0, flights: 0, allowed: false },
    questionsRead: { turn: undefined, flights: new Set() },
    cardsRead: { turn: undefined, cards: new Set() },
  };
}

/** The Assistant's current turn as the daemon saw it start: what turnActs and questionsRead key on. */
function turnNow(s: AssistantActServices, me: FlightInfo): number | null | undefined {
  return s.assistantTurn ? s.assistantTurn() : me.turnSince;
}

/** A flight whose turn ended on a question and that takes a prompt: the user's reply goes there. */
function endedOnQuestion(f: FlightInfo): boolean {
  return f.asked === true && promptable(f);
}
const actStates = new WeakMap<AssistantActServices, ActState>();
function actState(s: AssistantActServices): ActState {
  if (s.state) return s.state;
  let state = actStates.get(s);
  if (!state) {
    state = newActState();
    actStates.set(s, state);
  }
  return state;
}
const issueKey = (repo: string, issue: number) => `${pathKey(repo)}#${issue}`;

/** Why a flight may not take an issue: this one already works on it. */
const issueTaken = (holder: string, issue: number) =>
  `${holder} already works on issue #${issue}; send it there, or pick another issue`;

/** Why a flight may not take an issue: a start underway is putting a flight on it. */
const issueStarting = (issue: number) =>
  `another start is putting a flight on issue #${issue} now; send the work there once it has started`;

const describeRow = (row: LaunchRow) =>
  `${row.name ?? row.worktree?.branch ?? 'a flight'} in ${row.folder}${row.mode ? ` (mode ${row.mode})` : ''}${row.addDirs?.length ? `, with ${row.addDirs.join(', ')}` : ''}${row.chrome ? ', with Claude in Chrome' : ''}`;

/** Why a folder is the user's alone (#538): it is inside one they keep hands off. Null if not. */
function folderHandsOffIn(handsOffFolders: readonly string[], folder: string): string | null {
  const root = handsOffFolder(folder, handsOffFolders);
  return root ? `the user keeps ${shortPath(root)} hands off` : null;
}

/**
 * How cards, answers, and the log name a flight (#540): as baseLabel, with its repo's folder name
 * added when another running flight reads the same ("api (shop)"), its short path when that is the
 * same too, and the start of its id when even the folder is.
 */
function flightLabelAmong(flights: readonly FlightInfo[], f: FlightInfo): string {
  const base = baseLabel(f);
  const twins = flights.filter(
    (o) => o.id !== f.id && !o.exit && !o.signIn && baseLabel(o) === base,
  );
  if (twins.length === 0) return base;
  const repo = (x: FlightInfo) => path.basename(x.worktree?.repo ?? x.cwd);
  if (!twins.some((o) => repo(o) === repo(f))) return `${base} (${repo(f)})`;
  if (!twins.some((o) => samePath(o.cwd, f.cwd))) return `${base} (${shortPath(f.cwd)})`;
  return `${base} (${shortPath(f.cwd)}, ${f.id.slice(0, 8)})`;
}

/**
 * Why a start with worktrees in the repos of `folders` needs the user because of where they go:
 * the repo's own worktree folder (Settings, Repos), or else the worktree folder setting, reaches
 * FlightDirector's own data. Null when none does, or none is set.
 */
async function worktreeRootReasonFor(
  s: AssistantActServices,
  appData: string,
  folders: readonly string[],
): Promise<string | null> {
  const { worktreeRoot } = await s.settings();
  for (const folder of folders) {
    const root = (await s.repoDefaults?.(folder))?.worktreeRoot ?? worktreeRoot;
    if (root && reachesAppData(await s.realPath(root), appData)) {
      return `its worktree would be in ${shortPath(root)}, which reaches FlightDirector's own data folder`;
    }
  }
  return null;
}

/**
 * What every Assistant act shares for one call (#633): the services, the calling Assistant, the
 * tool, the level read once for the call, and the helpers that name flights, refuse, and ask the
 * user. Built once per call by actContext.
 */
interface ActContext {
  s: AssistantActServices;
  me: FlightInfo;
  tool: string;
  /** The level, read once for the call: Full acts as the user. */
  full: boolean;
  /** A preview (#543): checked as the call would be, with nothing done, logged, or asked. */
  preview: boolean;
  /** A flight the Assistant may act on: any but its own, the sign-in, and one kept hands off. */
  target(id: string): FlightInfo | null;
  /** The answer for an id `target` did not give: no such flight, or one kept hands off. */
  unknown(id: string): Promise<ToolResult>;
  /** Why `id` is not a target, for a batch's skipped list. */
  missing(id: string): string;
  /** Why a flight is the user's alone (#538): its own mark, or its repo's or folder's. Null if not. */
  handsOff(f: Pick<FlightInfo, 'cwd' | 'handsOff' | 'worktree'>): string | null;
  /** Why a folder is the user's alone (#538), or null. */
  folderHandsOff(folder: string): string | null;
  /** Why a mission is the user's alone: its repo, or a flight of it, is hands off. Null if not. */
  missionHandsOff(m: MissionInfo): string | null;
  /** How cards, answers, and the log name a flight (#540). */
  label(f: FlightInfo): string;
  /** Refuse, with a line in the Assistant log (none in a preview). */
  refused(text: string, why: string): Promise<ToolResult>;
  /** Put a card to the user; null when they allowed it, else what to answer. */
  needsUser(
    what: string,
    reason: string,
    details?: readonly string[],
    always?: boolean,
  ): Promise<ToolResult | null>;
  /** Why worktrees in these folders' repos would reach FlightDirector's own data, or null. */
  worktreeRootReason(appData: string, folders: readonly string[]): Promise<string | null>;
  /** Why this flight may not move to this issue: another running flight in its repo has it. */
  issueRefusal(flight: FlightInfo, issue: number): Promise<string | null>;
  /** Past MAX_UNASKED_FLIGHTS running, a resume asks first (#535). Null when it may go on. */
  resumeLimit(name: string): Promise<ToolResult | null>;
  /** A flight was prompted: it works on `issue` now when given, and no follow-up waits on it. */
  moved(flightId: string, issue: number | undefined): void;
}

/** The context of one Assistant act (ActContext). */
function actContext(
  s: AssistantActServices,
  me: FlightInfo,
  tool: string,
  full: boolean,
  /** The folders the user keeps hands off (#538), read once for the call. */
  handsOffFolders: readonly string[],
  /** A preview (#543): checked as the call would be, with nothing done, logged, or asked. */
  preview = false,
): ActContext {
  const folderHandsOff = (folder: string) => folderHandsOffIn(handsOffFolders, folder);
  /** Why a flight is the user's alone (#538): its own mark, or its repo's or folder's. Null if not. */
  const handsOff = (f: Pick<FlightInfo, 'cwd' | 'handsOff' | 'worktree'>): string | null =>
    f.handsOff
      ? 'the user keeps that flight hands off'
      : (folderHandsOff(f.worktree?.repo ?? f.cwd) ?? folderHandsOff(f.cwd));
  /** Why a mission is the user's alone: its repo, or a flight of it, is hands off. Null if not. */
  const missionHandsOff = (m: MissionInfo): string | null =>
    folderHandsOff(m.repo) ??
    (s.flights().some((f) => f.constellation?.id === m.id && f.handsOff)
      ? `the user keeps a flight of ${m.name} hands off`
      : null);
  const found = (id: string): FlightInfo | null =>
    s.flights().find((f) => f.id === id && f.id !== me.id && !f.signIn) ?? null;
  /** A flight the Assistant may act on: any but its own, the sign-in, and one kept hands off. */
  const target = (id: string): FlightInfo | null => {
    const f = found(id);
    return f && !handsOff(f) ? f : null;
  };
  /** Why `id` is not a target, for a batch's skipped list. */
  const missing = (id: string): string => {
    const f = found(id);
    return (f && handsOff(f)) ?? 'no flight has this id';
  };
  const label = (f: FlightInfo): string => flightLabelAmong(s.flights(), f);
  const refused = async (text: string, why: string): Promise<ToolResult> => {
    if (preview) return error(`Preview: it would not be done: ${why}.`);
    await s.log({ tool, text, outcome: `refused: ${why}` });
    return error(`Not done: ${why}.`);
  };
  /** The answer for an id `target` did not give: no such flight, or one kept hands off. */
  const unknown = async (id: string): Promise<ToolResult> => {
    const f = found(id);
    const why = f && handsOff(f);
    if (f && why) return refused(`${tool} on ${label(f)}`, `${why}; it can be read, not acted on`);
    return error(`No flight has the id ${id}. app_status lists them.`);
  };
  /**
   * Put a card to the user; null when they allowed it, else what to answer. `details` are the
   * facts of the request, written here and never by the Assistant. A request with more to show
   * than a card holds is refused: nothing is ever cut from what the user is asked to allow.
   */
  const needsUser = async (
    what: string,
    reason: string,
    details: readonly string[] = [],
    /** Asked in Full too: the Assistant's own question. */
    always = false,
  ): Promise<ToolResult | null> => {
    // In Full it acts as the user: what Limited would ask is done, and the log says it was not asked.
    if (full && !always) {
      await s.log({
        tool,
        text: `Not asked, in Full: ${[what, ...details].join(' | ')} (${reason})`,
      });
      return null;
    }
    if (
      what.length > 300 ||
      details.length > MAX_ASK_DETAILS ||
      details.some((line) => line.length > MAX_ASK_DETAIL)
    ) {
      return refused(
        what.slice(0, 300),
        'it is too much to show the user on one card; ask for less at a time',
      );
    }
    const outcome = await s.ask(what, reason, details);
    await s.log({ tool, text: `Asked: ${[what, ...details].join(' | ')} (${reason})`, outcome });
    return outcome === 'allow' ? null : notAllowed(outcome);
  };

  const worktreeRootReason = (appData: string, folders: readonly string[]) =>
    worktreeRootReasonFor(s, appData, folders);

  /** Why this flight may not move to this issue: another running flight in its repo has it. */
  const issueRefusal = async (flight: FlightInfo, issue: number): Promise<string | null> => {
    const folder = flight.worktree?.repo ?? flight.cwd;
    const holder = await s.issueHolder(folder, issue, flight.id);
    if (holder) return issueTaken(label(holder), issue);
    const claimed = actState(s).claimedIssues;
    return claimed.has(issueKey(await s.repoOf(folder), issue)) ? issueStarting(issue) : null;
  };
  /**
   * A resume starts a flight too: past MAX_UNASKED_FLIGHTS running it asks, as a start does (#535).
   * Its options were the user's own, so nothing else is asked. Null when it may go on.
   */
  const resumeLimit = async (name: string): Promise<ToolResult | null> => {
    let underway = 0;
    for (const left of actState(s).startsUnderway.values()) underway += left;
    const after =
      s.flights().filter((f) => !f.exit && !f.signIn && f.id !== me.id).length + underway + 1;
    if (after <= MAX_UNASKED_FLIGHTS) return null;
    return needsUser(`Resume ${name}`, 'The Assistant would start it again.', [
      `It asks because it would bring the running flights to ${after}, more than ${MAX_UNASKED_FLIGHTS}.`,
    ]);
  };
  /** A flight was prompted: it works on `issue` now when given, and nothing waits on the user's word about it. */
  const moved = (flightId: string, issue: number | undefined) => {
    if (issue) s.setIssue(flightId, issue);
    s.clearFollowUp(flightId);
  };
  return {
    s,
    me,
    tool,
    full,
    preview,
    target,
    unknown,
    missing,
    handsOff,
    folderHandsOff,
    missionHandsOff,
    label,
    refused,
    needsUser,
    worktreeRootReason,
    issueRefusal,
    resumeLimit,
    moved,
  };
}

/** One act tool's handler, given the input its own schema in ACT_INPUTS parsed. */
type ActHandler<K extends keyof typeof ACT_INPUTS> = (
  c: ActContext,
  input: z.infer<(typeof ACT_INPUTS)[K]>,
) => Promise<ToolResult>;

/**
 * Wait until these flights have exited (a stop ends them in a moment), for at most EXIT_WAIT_MS:
 * whether they have.
 */
async function exitedAll(c: ActContext, ids: readonly string[]): Promise<boolean> {
  const { s } = c;
  const until = Date.now() + EXIT_WAIT_MS;
  const ended = () => {
    const now = new Map(s.flights().map((f) => [f.id, f]));
    return ids.every((id) => now.get(id)?.exit !== null);
  };
  while (!ended() && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  return ended();
}

/**
 * Why a start needs the user, by where its flights would go (#633, from launch): a folder or extra
 * folder past the limits, one that reaches FlightDirector's own data, or a worktree folder that
 * does. `dataReached`: a start that reaches the app's own data asks in Full too.
 */
async function launchReasons(
  c: ActContext,
  input: z.infer<typeof ACT_INPUTS.start_launch>,
): Promise<{ reasons: string[]; dataReached: boolean }> {
  const { s } = c;
  // The limits look at the folders as the disk has them: a short name, a link, or another
  // spelling of the home folder is still the home folder.
  const home = await s.realPath(s.home);
  const appData = await s.realPath(s.appData);
  const reasons: string[] = [];
  let dataReached = false;
  const rootReason = await c.worktreeRootReason(
    appData,
    input.flights.filter((row) => row.worktree).map((row) => row.folder),
  );
  for (const row of input.flights) {
    const real = {
      ...row,
      folder: await s.realPath(row.folder),
      addDirs: await Promise.all((row.addDirs ?? []).map((dir) => s.realPath(dir))),
    };
    reasons.push(...launchNeedsUser(real, home, appData));
    for (const folder of [real.folder, ...real.addDirs]) {
      if (!reachesAppData(folder, appData)) continue;
      // Said even when a whole drive or the home folder was said first.
      reasons.push(`${shortPath(folder)} reaches FlightDirector's own data folder`);
      dataReached = true;
    }
  }
  if (rootReason) {
    reasons.push(rootReason);
    dataReached = true;
  }
  return { reasons, dataReached };
}

/**
 * Start each row of a launch the limits let through (#633, from launch), one line in the log for
 * each, counting `order` down in startsUnderway as each start is over. A start the request made
 * fail is listed, not thrown.
 */
async function startRows(
  c: ActContext,
  input: z.infer<typeof ACT_INPUTS.start_launch>,
  bodies: CreateFlightRequest[],
  order: number,
): Promise<{
  started: { id: string; name: string; folder: string }[];
  /** The started flights given a first prompt: what a report waits on (#534). */
  prompted: string[];
  failed: { folder: string; error: string }[];
}> {
  const { s, tool, label } = c;
  const underway = actState(s).startsUnderway;
  const started: { id: string; name: string; folder: string }[] = [];
  const prompted: string[] = [];
  const failed: { folder: string; error: string }[] = [];
  for (const [i, body] of bodies.entries()) {
    const row = input.flights[i] as LaunchRow;
    try {
      const flight = await s.startFlight(body).finally(() => {
        underway.set(order, (underway.get(order) ?? 1) - 1);
      });
      started.push({ id: flight.id, name: label(flight), folder: flight.cwd });
      if (row.prompt) prompted.push(flight.id);
      await s.log({
        tool,
        text: `Started ${describeRow(row)}${row.prompt ? `, with the prompt: ${row.prompt}` : ''}. ${input.why}`,
      });
    } catch (err) {
      if (!(err instanceof RequestError)) throw err;
      failed.push({ folder: row.folder, error: err.message });
      await s.log({
        tool,
        text: `Start ${describeRow(row)}`,
        outcome: `failed: ${err.message}`,
      });
    }
  }
  return { started, prompted, failed };
}

/**
 * The rest of start_launch, once its issues are claimed (#528): the limits, the card, a second
 * look at what may have changed while the card waited, and the starts. `order` is its place in
 * `startsUnderway`, counted down as each flight's start is over.
 */
async function launch(
  c: ActContext,
  input: z.infer<typeof ACT_INPUTS.start_launch>,
  bodies: CreateFlightRequest[],
  issues: readonly { issue: number; row: LaunchRow }[],
  order: number,
): Promise<ToolResult> {
  const { s, me, full, label, refused, needsUser } = c;
  const underway = actState(s).startsUnderway;
  /** Why a row may not start: a running flight already works on its issue. */
  const taken = async (): Promise<ToolResult | null> => {
    for (const { issue, row } of issues) {
      const holder = await s.issueHolder(row.folder, issue);
      if (holder) return refused(`Start ${describeRow(row)}`, issueTaken(label(holder), issue));
    }
    return null;
  };
  const first = await taken();
  if (first) return first;
  /** The running flights but the Assistant's own, and those the starts before this one will start. */
  const running = () => {
    let ahead = 0;
    for (const [other, left] of underway) if (other < order) ahead += left;
    return s.flights().filter((f) => !f.exit && !f.signIn && f.id !== me.id).length + ahead;
  };
  const { reasons, dataReached } = await launchReasons(c, input);
  const over = (n: number) => !full && n + input.flights.length > MAX_UNASKED_FLIGHTS;
  const countAsked = over(running());
  if (countAsked) {
    reasons.push(
      `it would bring the running flights to ${running() + input.flights.length}, more than ${MAX_UNASKED_FLIGHTS}`,
    );
  }
  const count = `${input.flights.length} flight${input.flights.length === 1 ? '' : 's'}`;
  if (c.preview) {
    // In Full only a start that reaches the app's own data still asks.
    const asks = reasons.length > 0 && (!c.full || dataReached);
    return ok({
      preview: 'nothing was started; the real call checks everything again',
      wouldStart: input.flights.map(describeRow),
      card: asks ? `a card first, because ${[...new Set(reasons)].join('; ')}` : null,
    });
  }
  if (reasons.length > 0) {
    const stop = await needsUser(
      `Start ${count}`,
      input.why,
      [
        `It asks because ${[...new Set(reasons)].join('; ')}.`,
        ...input.flights.map((row, i) => `Flight ${i + 1}: ${rowFacts(row)}`),
      ],
      dataReached,
    );
    if (stop) return stop;
    // The board went on while the card waited: an issue may be taken now.
    const late = await taken();
    if (late) return late;
  }
  // Flights the user started meanwhile count too; a count the card did not name is asked again.
  if (!countAsked && over(running())) {
    return refused(
      `Start ${count}`,
      `the running flights grew to ${running()} meanwhile, and past ${MAX_UNASKED_FLIGHTS} the user is asked; call start_launch again`,
    );
  }
  const { started, prompted, failed } = await startRows(c, input, bodies, order);
  const report =
    input.report && prompted.length > 0
      ? reportOn(
          s,
          prompted,
          `the ${prompted.length} flight${prompted.length === 1 ? '' : 's'} you started (${input.why})`,
        )
      : input.report
        ? 'none of them was given a prompt'
        : null;
  const out = {
    started,
    ...(failed.length ? { failed } : {}),
    ...(input.report
      ? { report: report ?? 'a note comes when they have finished; end your turn now' }
      : {}),
  };
  return started.length > 0 ? ok(out) : error(JSON.stringify(out));
}

/** window_click, window_type, window_key, window_scroll: one handler, each call checked by its own tool's schema. */
const windowAct =
  (tool: 'window_click' | 'window_type' | 'window_key' | 'window_scroll') =>
  async (c: ActContext, args: Record<string, unknown>) => {
    const { s } = c;
    const out = await s.window(tool, args);
    // Every click and keystroke is the user's to see afterwards, with the text it typed.
    await s.log({
      tool,
      text: `${tool.replace('window_', 'Window ')}, for the user: ${clip(JSON.stringify(args), 4000)}`,
      ...(out.ok ? {} : { outcome: `refused: ${clip(out.text, 150)}` }),
    });
    return out.ok ? ok(out.text) : error(out.text);
  };

/** What a prompt tool answers for a prompt that was typed and not taken so far (#682, #728). */
const notTakenText = (name: string, why: string, asleep = false): string =>
  asleep
    ? `${name} was asleep, and ${why}. The prompt is kept and goes in once, when it is awake: do not send it again.`
    : `${name} has not taken the prompt yet: ${why}. It may still go in by itself, and a note tells you if it does. Never type it again; if it matters now, tell the user to look at its prompt box.`;

/** Ask for a report on these flights (#534): why there will be none, or null when one comes. */
const reportOn = (
  s: AssistantActServices,
  ids: string[],
  what: string,
  /** Those whose prompt is held until their turn ends (#707). */
  held: string[] = [],
): string | null => (s.reportBack ? s.reportBack(ids, what, held) : 'reports are off');

/** Whether all a needs-you flight waits on is a question to the user (AskUserQuestion), #557. */
function onlyAsking(c: ActContext, f: FlightInfo): boolean {
  if (f.status !== 'needs-you') return false;
  const tools = c.s.waitingTools?.(f.id) ?? [];
  return tools.length > 0 && tools.every((t) => t === ASK_TOOL);
}

/** Every act tool's handler. Each runs only after callAssistantAct's checks: input, level, turn. */
const ACT_HANDLERS: { [K in keyof typeof ACT_INPUTS]: ActHandler<K> } = {
  start_launch: async (c, input) => {
    const { s, tool, refused, folderHandsOff } = c;
    for (const row of input.flights) {
      const off = folderHandsOff(row.folder);
      if (off) return refused(`Start ${describeRow(row)}`, off);
    }
    // Each row is what the app's own route would take, checked as it checks it.
    const bodies: CreateFlightRequest[] = [];
    for (const row of input.flights) {
      // What the row leaves out comes from its repo's defaults (#511): its mode, and a worktree's
      // base. Only the Assistant's own choice of mode is checked against the limits.
      const own = (await s.repoDefaults?.(row.folder)) ?? {};
      const worktree = row.worktree && {
        ...row.worktree,
        ...(row.worktree.base === undefined && own.base ? { base: own.base } : {}),
      };
      const body = CreateFlightRequest.safeParse({
        cwd: row.folder,
        ...(row.name ? { name: row.name } : {}),
        ...(row.prompt ? { prompt: row.prompt } : {}),
        args: claudeFlags({ ...row, mode: row.mode ?? own.mode }),
        ...(worktree ? { worktree } : {}),
        ...(row.issue ? { issue: row.issue } : {}),
      });
      if (!body.success) return error(badArguments(tool, body.error));
      // A first prompt is typed like any other: never one Claude Code reads as a command, in Full
      // too (a `!` line runs with no permission prompt).
      const command = row.prompt ? commandStart(row.prompt) : null;
      if (command) {
        return refused(
          `Start ${describeRow(row)}`,
          `a first prompt may not start with ${command}: Claude Code would read it as a command`,
        );
      }
      bodies.push(body.data);
    }
    // One flight per issue: never one another flight already works on, nor two in one start.
    // The same number in another repo is another issue.
    const issues: { key: string; issue: number; row: LaunchRow }[] = [];
    for (const row of input.flights) {
      const issue = row.issue ?? issueFromBranch(row.worktree?.branch);
      if (issue === null) continue;
      const key = issueKey(await s.repoOf(row.folder), issue);
      if (issues.some((i) => i.key === key)) {
        return refused(
          `Start ${describeRow(row)}`,
          `two flights of this start would work on issue #${issue}; start one per issue`,
        );
      }
      issues.push({ key, issue, row });
    }
    // Claimed with no wait between the look and the claim, so overlapping starts see each other.
    const state = actState(s);
    const busy = issues.find((i) => state.claimedIssues.has(i.key));
    if (busy) return refused(`Start ${describeRow(busy.row)}`, issueStarting(busy.issue));
    // A preview claims nothing and counts after every start under way.
    if (c.preview) return launch(c, input, bodies, issues, Number.MAX_SAFE_INTEGER);
    for (const i of issues) state.claimedIssues.add(i.key);
    const order = ++state.lastStart;
    state.startsUnderway.set(order, input.flights.length);
    try {
      return await launch(c, input, bodies, issues, order);
    } finally {
      for (const i of issues) state.claimedIssues.delete(i.key);
      state.startsUnderway.delete(order);
    }
  },
  start_mission: async (c, input) => {
    const { s, tool, refused, needsUser, worktreeRootReason, folderHandsOff } = c;
    const off = folderHandsOff(input.repo);
    if (off) return refused(`Start a mission in ${shortPath(input.repo)}`, off);
    const defaults = (await s.settings()).missionDefaults ?? {};
    // Unset options start from the repo's own defaults (Settings, Repos, #511), then the user's
    // mission defaults, as the dialog does.
    const own = (await s.repoDefaults?.(input.repo)) ?? {};
    const used = {
      mode: input.mode ?? own.mode ?? defaults.mode,
      model: input.model ?? defaults.model,
      cap: input.cap ?? own.cap ?? defaults.cap,
    };
    const base = input.base ?? own.base;
    const body = CreateMissionRequest.safeParse({
      repo: input.repo,
      goal: input.goal,
      ...(input.name ? { name: input.name } : {}),
      ...(base ? { base } : {}),
      args: claudeFlags(used),
      ...(used.cap ? { cap: used.cap } : {}),
      ...(own.testCommand ? { testCommand: own.testCommand } : {}),
    });
    if (!body.success) return error(badArguments(tool, body.error));
    const what = `Start a mission in ${shortPath(input.repo)}`;
    // Only a mode the Assistant chose is checked: the user's own default is theirs.
    const appData = await s.realPath(s.appData);
    const realRepo = await s.realPath(input.repo);
    const reasons = missionNeedsUser(
      { repo: realRepo, mode: input.mode },
      own.mode ?? defaults.mode,
      await s.realPath(s.home),
      appData,
    );
    // A mission's flights work in worktrees; one that reaches the app's own data asks in Full too.
    const rootReason = await worktreeRootReason(appData, [input.repo]);
    if (rootReason) reasons.push(rootReason);
    const repoReached = reachesAppData(realRepo, appData);
    const repoReason = `${shortPath(realRepo)} reaches FlightDirector's own data folder`;
    if (repoReached && !reasons.includes(repoReason)) reasons.push(repoReason);
    const dataReached = rootReason !== null || repoReached;
    if (reasons.length > 0) {
      const stop = await needsUser(
        what,
        input.why,
        [
          `It asks because ${reasons.join('; ')}.`,
          [
            used.mode ? `mode ${used.mode}` : 'your own permission mode',
            used.model ? `model ${used.model}` : null,
            used.cap ? `at most ${used.cap} members` : null,
            base ? `from ${base}` : null,
            input.name ? `named ${input.name}` : null,
          ]
            .filter(Boolean)
            .join(', '),
          `Goal: ${clip(input.goal, 300)}`,
        ],
        dataReached,
      );
      if (stop) return stop;
    }
    try {
      const { mission, director } = await s.startMission(body.data);
      await s.log({
        tool,
        text: `Started a mission in ${input.repo}${input.mode ? ` (mode ${input.mode})` : ''}: ${input.goal}. ${input.why}`,
      });
      return ok({
        mission: mission.id,
        name: mission.name,
        director: director.id,
        next: 'The Director proposes a plan. The user approves it in the app before any member starts.',
      });
    } catch (err) {
      if (!(err instanceof RequestError)) throw err;
      await s.log({ tool, text: what, outcome: `failed: ${err.message}` });
      return error(`The mission did not start: ${err.message}`);
    }
  },
  prompt_flight: async (c, input) => {
    const { s, tool, target, unknown, label, refused, issueRefusal, moved } = c;
    const flight = target(input.flight);
    if (!flight) return unknown(input.flight);
    const typed = `Type to ${label(flight)}: ${input.text}`;
    const member = missionMemberRefusal(s.missions(), flight, 'prompt');
    if (member) return refused(typed, member);
    const taken = input.issue ? await issueRefusal(flight, input.issue) : null;
    if (taken) return refused(typed, taken);
    if (input.when_ready && holdsPrompt(flight)) {
      const no = commandRefusal(input.text);
      if (no) return refused(typed, no);
      if (!s.queue(flight.id, input.text)) return refused(typed, NOT_HELD);
      moved(flight.id, input.issue);
      await s.log({ tool, text: `Queued for ${label(flight)}: ${input.text}` });
      const noReport = input.report
        ? reportOn(s, [flight.id], `your prompt ${quoted(input.text)} to ${label(flight)}`, [
            flight.id,
          ])
        : null;
      return ok(
        `Not typed yet: ${label(flight)} is ${flight.status}. The prompt is held, and typed once when its turn ends.${
          !input.report
            ? ''
            : noReport
              ? ` No report: ${noReport}.`
              : ' A note comes when it has finished; end your turn now.'
        }`,
      );
    }
    if (s.hasDraft(flight.id)) return refused(typed, TYPING);
    // The Limited checks in Full too: only the user answers a flight that needs them, and
    // a command is never typed for them.
    const no = promptRefusal(input.text, flight.status, flight.exit !== null, flight);
    if (no)
      return refused(typed, holdsPrompt(flight) ? `${no}, or held until then with when_ready` : no);
    const { sent, status, why } = s.prompt(flight.id, input.text);
    // Its status changed between the look and the typing, or its screen says what its status does
    // not yet: the registry's own rule held.
    if (!sent) return refused(typed, why ?? `that flight is ${status ?? 'gone'} now`);
    moved(flight.id, input.issue);
    await s.log({ tool, text: `Typed to ${label(flight)}: ${input.text}` });
    const noReport = input.report
      ? reportOn(s, [flight.id], `your prompt ${quoted(input.text)} to ${label(flight)}`)
      : null;
    const lost = await s.promptSettled?.(flight.id);
    if (lost) {
      if (lost !== STILL_WAKING) s.promptDoubted?.(flight.id);
      await s.log({ tool, text: typed, outcome: `not taken yet: ${lost}` });
      return ok(notTakenText(label(flight), lost, flight.status === 'asleep'));
    }
    if (input.report) {
      return ok(
        noReport
          ? `Typed to ${label(flight)}. No report: ${noReport}.`
          : `Typed to ${label(flight)}. A note comes when it has finished; end your turn now.`,
      );
    }
    return ok(`Typed to ${label(flight)}. flight_detail shows what it answers.`);
  },
  prompt_flights: async (c, input) => {
    const { s, tool, preview, target, missing, label, issueRefusal, moved } = c;
    // The Limited checks, in Full too: a batch never types into a flight that needs the user.
    const sent: { id: string; name: string }[] = [];
    const queued: { id: string; name: string }[] = [];
    const would: { id: string; name: string }[] = [];
    const wouldQueue: { id: string; name: string }[] = [];
    const skipped: { id: string; name?: string; why: string }[] = [];
    for (const id of new Set(input.flights)) {
      const flight = target(id);
      if (!flight) {
        skipped.push({ id, why: missing(id) });
        continue;
      }
      const hold = input.when_ready === true && holdsPrompt(flight);
      const no =
        missionMemberRefusal(s.missions(), flight, 'prompt') ??
        (input.issue ? await issueRefusal(flight, input.issue) : null) ??
        (hold
          ? commandRefusal(input.text)
          : ((s.hasDraft(flight.id) ? TYPING : null) ??
            promptRefusal(input.text, flight.status, flight.exit !== null, flight)));
      if (no) {
        skipped.push({ id, name: label(flight), why: no });
        continue;
      }
      if (preview) {
        (hold ? wouldQueue : would).push({ id, name: label(flight) });
        continue;
      }
      if (hold) {
        if (!s.queue(flight.id, input.text)) {
          skipped.push({ id, name: label(flight), why: NOT_HELD });
          continue;
        }
        moved(flight.id, input.issue);
        queued.push({ id, name: label(flight) });
        await s.log({ tool, text: `Queued for ${label(flight)}: ${input.text} (${input.why})` });
        continue;
      }
      const { sent: ok1, status, why } = s.prompt(flight.id, input.text);
      if (!ok1) {
        skipped.push({
          id,
          name: label(flight),
          why: why ?? `that flight is ${status ?? 'gone'} now`,
        });
        continue;
      }
      moved(flight.id, input.issue);
      sent.push({ id, name: label(flight) });
      await s.log({ tool, text: `Typed to ${label(flight)}: ${input.text} (${input.why})` });
    }
    if (preview) {
      return ok({
        preview: 'nothing was typed; the real call checks each flight again',
        wouldType: would,
        ...(input.when_ready ? { wouldHoldUntilReady: wouldQueue } : {}),
        skipped,
      });
    }
    const given = [...sent, ...queued];
    const report =
      input.report && given.length > 0
        ? reportOn(
            s,
            given.map((f) => f.id),
            `your prompt ${quoted(input.text)} to ${given.length} flight${given.length === 1 ? '' : 's'} (${input.why})`,
            queued.map((f) => f.id),
          )
        : null;
    // Each has about ten seconds to be taken, all at once.
    const lost = await Promise.all(
      sent.map(async (f) => {
        const why = (await s.promptSettled?.(f.id)) ?? null;
        // It still goes in, by itself.
        if (why === null || why === STILL_WAKING) return { ...f, why: null };
        s.promptDoubted?.(f.id);
        return { ...f, why };
      }),
    );
    const notTaken = lost.filter((f) => f.why !== null);
    const out = {
      sent,
      ...(queued.length > 0 ? { heldUntilReady: queued } : {}),
      ...(notTaken.length > 0
        ? {
            notTakenYet: notTaken,
            notTakenNote:
              'these may still go in by themselves, and a note tells you if one does: never type the prompt again',
          }
        : {}),
      skipped,
      ...(input.report && given.length > 0
        ? { report: report ?? 'a note comes when they have finished; end your turn now' }
        : {}),
    };
    return given.length > 0 ? ok(out) : error(JSON.stringify(out));
  },
  waiting_questions: async (c) => {
    const { s, me, label, handsOff } = c;
    const others = s.flights().filter((f) => f.id !== me.id && !f.signIn && !f.exit);
    const menus = (s.questions?.() ?? []).filter((q) => others.some((f) => f.id === q.flightId));
    const ended = others.filter(endedOnQuestion);
    // What relay_answer may answer in this turn: these, and no other.
    const state = actState(s);
    const turn = turnNow(s, me);
    if (state.questionsRead.turn !== turn) state.questionsRead = { turn, flights: new Set() };
    const flightOf = (id: string) => others.find((f) => f.id === id) as FlightInfo;
    const listed = [...menus.map((q) => flightOf(q.flightId)), ...ended];
    for (const f of listed) if (!handsOff(f)) state.questionsRead.flights.add(f.id);
    return ok({
      menus: menus.map((q) => {
        const f = flightOf(q.flightId);
        return {
          flight: f.id,
          name: label(f),
          questions: q.questions,
          ...(handsOff(f) ? { handsOff: true } : {}),
        };
      }),
      endedOnQuestion: ended.map((f) => ({
        flight: f.id,
        name: label(f),
        status: f.status,
        lastMessage: f.summary ?? null,
        ...(handsOff(f) ? { handsOff: true } : {}),
      })),
    });
  },
  relay_answer: async (c, input) => {
    const { s, me, tool, target, unknown, label, refused, moved } = c;
    const flight = target(input.flight);
    if (!flight) return unknown(input.flight);
    const said = input.text ?? JSON.stringify(input.answers);
    const what = `Pass on the user's answer to ${label(flight)}: ${said}`;
    const member = missionMemberRefusal(s.missions(), flight, 'prompt');
    if (member) return refused(what, member);
    const read = actState(s).questionsRead;
    if (read.turn !== turnNow(s, me) || !read.flights.has(flight.id)) {
      return refused(
        what,
        "waiting_questions has not shown that flight's question in this turn: read it, tell the user, and pass on only what they answer",
      );
    }
    const menu = s.questions?.().find((q) => q.flightId === flight.id);
    if (menu) {
      if (!input.answers || !s.answerQuestion) {
        return refused(
          what,
          'it waits on a question menu: give answers, for each question by its text, with the labels the user picked or their own words as other',
        );
      }
      const done = s.answerQuestion(menu.id, { answers: input.answers });
      if (!done.ok) return refused(what, done.error);
      await s.log({
        tool,
        text: `Passed on the user's answer to ${label(flight)}: ${Object.entries(done.answers)
          .map(([q, a]) => `${q} ${a}`)
          .join(' | ')}`,
      });
      moved(flight.id, undefined);
      return ok(`Answered ${label(flight)}'s question. flight_detail shows what it does next.`);
    }
    if (!endedOnQuestion(flight)) {
      return refused(what, 'it is not waiting on a question now');
    }
    if (input.text === undefined) {
      return refused(
        what,
        "its turn ended on a question in its message: give the user's reply as text",
      );
    }
    if (s.hasDraft(flight.id)) return refused(what, TYPING);
    const no = promptRefusal(input.text, flight.status, flight.exit !== null, flight);
    if (no) return refused(what, no);
    const { sent, status } = s.prompt(flight.id, input.text);
    if (!sent) return refused(what, `that flight is ${status ?? 'gone'} now`);
    moved(flight.id, undefined);
    await s.log({ tool, text: `Passed on the user's answer to ${label(flight)}: ${input.text}` });
    return ok(`Typed the user's answer to ${label(flight)}. flight_detail shows what it answers.`);
  },
  set_followup: async (c, input) => {
    const { s, tool, target, label } = c;
    const known = [...new Set(input.flights)].filter((id) => target(id));
    const recorded = known.length ? s.followUp(known, input.decision, input.minutes) : [];
    await s.log({
      tool,
      text: `${input.decision === 'leave' ? 'Leave' : `Ask again in ${input.minutes ?? 60} minutes about`} ${recorded.length} flight${recorded.length === 1 ? '' : 's'}: ${recorded.map((id) => label(target(id) as FlightInfo)).join(', ')}`,
    });
    return ok({ recorded, decision: input.decision });
  },
  stop_flight: async (c, input) => {
    const { s, tool, target, unknown, label } = c;
    const flight = target(input.flight);
    if (!flight) return unknown(input.flight);
    if (flight.exit) return error(`${label(flight)} has already ended.`);
    const member = missionMemberRefusal(s.missions(), flight, 'stop');
    if (member) return error(`${label(flight)} was not stopped: ${member}.`);
    // A flight waiting on the user is stopped only on the user's word, in Full too, as
    // close_flights closes one (#557): stopping it ends what it waits on.
    if (flight.status === 'needs-you') {
      const asked = await c.needsUser(
        `Stop ${label(flight)}`,
        `It is waiting on you${onlyAsking(c, flight) ? ' with a question' : ''}; stopping it ends that.`,
        [],
        true,
      );
      if (asked) return asked;
    }
    try {
      s.stop(flight.id);
    } catch (err) {
      await s.log({
        tool,
        text: `Stop ${label(flight)}`,
        outcome: `failed: ${errorText(err)}`,
      });
      return error(`${label(flight)} could not be stopped: ${errorText(err)}`);
    }
    // Answered once it has exited, so a resume or a close right after it works (#685).
    if (!(await exitedAll(c, [flight.id]))) {
      const seconds = EXIT_WAIT_MS / 1000;
      await s.log({
        tool,
        text: `Told ${label(flight)} to stop; it had not exited after ${seconds} s`,
      });
      return ok(
        `${label(flight)} is still stopping after ${seconds} s. It can be resumed or closed once flight_detail shows it exited.`,
      );
    }
    await s.log({ tool, text: `Stopped ${label(flight)}` });
    return ok(`Stopped ${label(flight)}. It can be resumed with its conversation.`);
  },
  close_flight: async (c, input) => {
    const { s, tool, target, unknown, label, needsUser } = c;
    const flight = target(input.flight);
    if (!flight) return unknown(input.flight);
    if (!flight.exit) {
      return error(
        `${label(flight)} is still running. Only an exited flight can be closed; stop_flight ends it.`,
      );
    }
    const stop = await needsUser(
      `Close the flight ${label(flight)} (take it off the list)`,
      input.why,
    );
    if (stop) return stop;
    try {
      s.close(flight.id);
    } catch (err) {
      if (!(err instanceof FlightError)) throw err;
      await s.log({ tool, text: `Close ${label(flight)}`, outcome: `failed: ${err.message}` });
      return error(`${label(flight)} was not closed: ${err.message}`);
    }
    await s.log({ tool, text: `Closed ${label(flight)}. ${input.why}` });
    return ok(`Closed ${label(flight)}.`);
  },
  close_flights: async (c, input) => {
    const { s, tool, full, preview, target, missing, label, needsUser } = c;
    const running = new Set(
      s
        .missions()
        .filter((m) => !ENDED_PHASES.includes(m.phase))
        .map((m) => m.id),
    );
    /** Why this flight is not one to close now, or null. */
    const notFinished = (f: FlightInfo): string | null =>
      f.constellation && running.has(f.constellation.id)
        ? 'it is in a running mission, whose Flight Director decides about it'
        : f.exit || ['done', 'idle', 'asleep'].includes(f.status) || onlyAsking(c, f)
          ? null
          : `it is ${f.status}`;
    const skipped: { id: string; name?: string; why: string }[] = [];
    const chosen: FlightInfo[] = [];
    for (const id of new Set(input.flights)) {
      const flight = target(id);
      const why = flight ? notFinished(flight) : missing(id);
      if (flight && !why) chosen.push(flight);
      else skipped.push({ id, ...(flight ? { name: label(flight) } : {}), why: why as string });
    }
    if (chosen.length === 0) return error(JSON.stringify({ closed: [], skipped }));
    const names = chosen.map(label);
    if (preview) {
      return ok({
        preview: 'nothing was closed; the real call checks each flight again',
        wouldClose: chosen.map((f) => ({ id: f.id, name: label(f) })),
        skipped,
        card: full ? null : 'one card naming them all, for the user to allow',
      });
    }
    // A flight with a question open for the user is closed only on the user's word, in Full too:
    // the card names it, so they decide knowing (#557).
    const asking = chosen.filter((f) => !f.exit && onlyAsking(c, f)).map(label);
    const stop = await needsUser(
      `Stop and close ${chosen.length} finished flight${chosen.length === 1 ? '' : 's'} (take them off the list)`,
      input.why,
      [
        ...wrapNames(names),
        ...(asking.length > 0
          ? wrapNames(asking).map((line, i) =>
              i === 0 ? `A question waits for you in: ${line}` : line,
            )
          : []),
      ],
      asking.length > 0,
    );
    if (stop) return stop;
    // As the app's own close: one that started a turn while the card waited is left alone.
    const now = new Map(s.flights().map((f) => [f.id, f]));
    const go: FlightInfo[] = [];
    for (const flight of chosen) {
      const f = now.get(flight.id);
      const why = f ? notFinished(f) : 'it was closed meanwhile';
      if (f && !why) go.push(f);
      else skipped.push({ id: flight.id, name: label(flight), why: `${why} now` });
    }
    for (const f of go) {
      if (f.exit) continue;
      try {
        s.stop(f.id);
      } catch (err) {
        skipped.push({
          id: f.id,
          name: label(f),
          why: `it could not be stopped: ${errorText(err)}`,
        });
      }
    }
    const toClose = go.filter((f) => !skipped.some((k) => k.id === f.id));
    await exitedAll(
      c,
      toClose.map((f) => f.id),
    );
    const closed: { id: string; name: string }[] = [];
    for (const f of toClose) {
      try {
        s.close(f.id);
      } catch (err) {
        if (!(err instanceof FlightError)) throw err;
        skipped.push({ id: f.id, name: label(f), why: `it was not closed: ${err.message}` });
        await s.log({ tool, text: `Close ${label(f)}`, outcome: `failed: ${err.message}` });
        continue;
      }
      closed.push({ id: f.id, name: label(f) });
      await s.log({ tool, text: `Stopped and closed ${label(f)}. ${input.why}` });
    }
    const out = { closed, skipped };
    return closed.length > 0 ? ok(out) : error(JSON.stringify(out));
  },
  remove_worktree: async (c, input) => {
    const { s, tool, target, unknown, label, needsUser } = c;
    const flight = target(input.flight);
    if (!flight) return unknown(input.flight);
    if (!flight.worktree || flight.worktreeRemoved) {
      return error(`${label(flight)} has no worktree to remove.`);
    }
    // A mission removes its own worktrees when it lands or is abandoned.
    if (flight.constellation) {
      return error(`${label(flight)} is in a mission, which cleans up its own worktrees.`);
    }
    if (!flight.exit) {
      return error(`${label(flight)} is still running in its worktree. Stop it first.`);
    }
    const { repo, path: folderPath, branch } = flight.worktree;
    const what = `Delete the worktree folder ${shortPath(folderPath, 180)} (the branch ${branch} stays)`;
    const stop = await needsUser(what, input.why);
    if (stop) return stop;
    const kept = await s.removeWorktree({ repo, path: folderPath });
    if (kept) {
      const whyKept = kept.changes
        ? `it has ${kept.changes} uncommitted change${kept.changes === 1 ? '' : 's'}`
        : kept.error;
      await s.log({ tool, text: what, outcome: `kept: ${whyKept}` });
      return error(`The worktree was kept: ${whyKept}.`);
    }
    await s.log({ tool, text: `${what}. ${input.why}` });
    return ok(`Removed the worktree ${folderPath}. The branch ${branch} is still there.`);
  },
  answer_card: async (c, input) => {
    const { s, me, tool, refused, handsOff, missionHandsOff } = c;
    const missions = s.missions();
    const mission = missions.find((m) => m.permissions.some((c) => c.id === input.card));
    const card =
      mission?.permissions.find((c) => c.id === input.card) ??
      s.flightCards().find((c) => c.id === input.card);
    if (!card) return error(`No card with the id ${input.card} is waiting. list_cards shows them.`);
    // A card one of the flight's agents asked for says so, in the log too (#681).
    const asker =
      card.agent === undefined
        ? card.member
        : `${card.member}'s ${card.agent ? `${card.agent} agent` : 'subagent'}`;
    const about = `${asker}'s ${card.tool} (${clip(card.summary, 300)})`;
    const flight = s.flights().find((f) => f.id === card.flightId);
    const off = (flight && handsOff(flight)) ?? (mission ? missionHandsOff(mission) : null);
    if (off) return refused(`Answer ${about}`, off);
    // Its own prompts are the user's to answer, in either level.
    if (card.flightId === me.id)
      return refused(
        `Answer its own card: ${about}`,
        'the Assistant never answers its own permission cards',
      );
    // The user's own rule sent it to them (#519): theirs to answer, in either level.
    if (card.rule !== undefined) {
      return refused(
        `Answer ${about}`,
        "one of the user's own rules (Settings, Rules) sends this call to them, so only they answer it",
      );
    }
    // An agent's card (#681): only when the user let it, in Settings, and only one list_cards
    // showed in this turn, so it answers what it told the user of, as they say.
    if (card.agent !== undefined) {
      if ((await s.settings()).assistant?.agentCards !== true) {
        return refused(
          `Answer ${about}`,
          "the user has not let the Assistant answer cards from a flight's agents (Settings, Assistant)",
        );
      }
      const read = actState(s).cardsRead;
      if (read.turn !== turnNow(s, me) || !read.cards.has(card.id)) {
        return refused(
          `Answer ${about}`,
          'list_cards has not shown that card in this turn: read it, tell the user, and answer only as they say',
        );
      }
    }
    if (input.decision === 'allow-mission' && !mission) {
      return error("allow-mission is only for a mission flight's card. Use allow.");
    }
    const answered = await s.answerCard(card.id, mission?.id ?? null, {
      decision: input.decision,
      ...(input.reason ? { reason: input.reason } : {}),
    });
    if (!answered) return error('That card was already answered, or is no longer asked.');
    const did =
      input.decision === 'deny'
        ? `Denied${input.reason ? ` (${input.reason})` : ''}`
        : input.decision === 'allow-mission'
          ? 'Allowed, and calls like it for the mission,'
          : 'Allowed';
    await s.log({ tool, text: `${did} ${about}, for the user` });
    return ok(`${did} ${about}.`);
  },
  approve_plan: async (c, input) => {
    const { s, tool, refused, missionHandsOff } = c;
    const mission = s.missions().find((m) => m.id === input.mission);
    if (!mission) return error(`No mission has the id ${input.mission}. app_status lists them.`);
    const off = missionHandsOff(mission);
    if (off) return refused(`approve_plan for ${mission.name}`, off);
    const why = await s.approvePlan(mission.id, input.plan);
    if (why) {
      await s.log({
        tool,
        text: `Approve the plan of ${mission.name}`,
        outcome: `refused: ${why}`,
      });
      return error(`The plan was not approved: ${why}`);
    }
    await s.log({
      tool,
      text: `Approved the plan of ${mission.name}, for the user: ${clip(JSON.stringify(mission.plan ?? null), 4000)}`,
    });
    return ok(`Approved the plan of ${mission.name}. Its Director starts the members.`);
  },
  land_mission: async (c, input) => {
    const { s, tool, refused, missionHandsOff } = c;
    const mission = s.missions().find((m) => m.id === input.mission);
    if (!mission) return error(`No mission has the id ${input.mission}. app_status lists them.`);
    const off = missionHandsOff(mission);
    if (off) return refused(`land_mission for ${mission.name}`, off);
    if (mission.landedAt !== null) return error(`${mission.name} has already landed.`);
    // As the app's own routes: an ended mission has no Director to land it (#612).
    if (mission.phase === 'abandoned') return error(`${mission.name} was abandoned.`);
    if (mission.phase === 'stopped') {
      return error(`The Director of ${mission.name} has ended, so there is no one to land it.`);
    }
    if (!mission.approved)
      return error(`${mission.name} has no approved plan yet, so there is nothing to land.`);
    s.tellDirector(
      mission.id,
      'The user wants the work landed now (asked through the Assistant, acting for them). When the members are done and the tests pass, land it with land; if it cannot land yet, say why.',
    );
    await s.log({ tool, text: `Told the Director of ${mission.name} to land, for the user` });
    return ok(`Told the Director of ${mission.name} to land. mission_detail shows when it has.`);
  },
  abandon_mission: async (c, input) => {
    const { s, tool, refused, missionHandsOff } = c;
    const mission = s.missions().find((m) => m.id === input.mission);
    if (!mission) return error(`No mission has the id ${input.mission}. app_status lists them.`);
    const off = missionHandsOff(mission);
    if (off) return refused(`abandon_mission for ${mission.name}`, off);
    if (mission.landedAt !== null) return error(`${mission.name} has already landed.`);
    try {
      await s.abandon(mission.id);
    } catch (err) {
      if (!(err instanceof RequestError)) throw err;
      await s.log({ tool, text: `Abandon ${mission.name}`, outcome: `failed: ${err.message}` });
      return error(`${mission.name} was not abandoned: ${err.message}`);
    }
    await s.log({
      tool,
      text: `Abandoned the mission ${mission.name}, for the user. ${input.why}`,
    });
    return ok(`Abandoned ${mission.name}. Unmerged work stays on its branches.`);
  },
  set_settings: async (c, input) => {
    const { s, tool, refused, needsUser } = c;
    const keys = Object.keys(input.settings);
    // Its own switch and level, and the keys that reach or stop it, are the user's alone.
    const own = keys.filter((k) => PROTECTED_LOWER.includes(k.trim().toLowerCase()));
    if (own.length > 0) {
      return refused(
        `Change the settings ${keys.join(', ')}`,
        `the settings ${own.join(' and ')} are the user's alone to change, in Settings`,
      );
    }
    if (keys.length === 0) return error('set_settings needs at least one setting to change.');
    // Worktrees would go there: a folder in the app's own data asks, in Full too.
    const root = input.settings.worktreeRoot;
    if (typeof root === 'string') {
      const appData = await s.realPath(s.appData);
      if (reachesAppData(await s.realPath(root), appData)) {
        const stop = await needsUser(
          `Change the worktree folder to ${shortPath(root)}`,
          'the Assistant asked to change it',
          [`It asks because ${shortPath(root)} reaches FlightDirector's own data folder.`],
          true,
        );
        if (stop) return stop;
      }
    }
    const current = await s.settings();
    const merged: Record<string, unknown> = { ...current };
    for (const key of keys) {
      if (input.settings[key] === null) delete merged[key];
      else merged[key] = input.settings[key];
    }
    const next = SettingsSchema.strict().safeParse(merged);
    if (!next.success) return error(badArguments(tool, next.error));
    // Whatever was sent, the protected settings are written back exactly as they were.
    const saved = { ...next.data };
    for (const key of PROTECTED_SETTINGS) {
      if (current[key] === undefined) delete saved[key];
      else Object.assign(saved, { [key]: current[key] });
    }
    await s.saveSettings(saved);
    await s.log({
      tool,
      text: `Changed the settings, for the user: ${clip(JSON.stringify(input.settings), 4000)}`,
    });
    return ok(`Saved: ${keys.join(', ')}.`);
  },
  resume_flight: async (c, input) => {
    const { s, tool, target, unknown, label, resumeLimit } = c;
    const flight = target(input.flight);
    if (!flight) return unknown(input.flight);
    if (!flight.exit) return error(`${label(flight)} is still running.`);
    const stop = await resumeLimit(label(flight));
    if (stop) return stop;
    try {
      const next = await s.startAgain(flight.id);
      await s.log({
        tool,
        text: `Started ${label(flight)} again${next.hasConversation ? ', with its conversation' : ''}`,
      });
      return ok({ id: next.id, name: label(next), resumed: next.hasConversation });
    } catch (err) {
      if (!(err instanceof FlightError)) throw err;
      await s.log({
        tool,
        text: `Start ${label(flight)} again`,
        outcome: `failed: ${err.message}`,
      });
      return error(`${label(flight)} did not start again: ${err.message}`);
    }
  },
  list_previous: async (c) => {
    const { s } = c;
    return ok({
      previous: s.previous().map((p) => ({
        id: p.id,
        name: p.name ?? p.worktree?.branch ?? null,
        folder: p.cwd,
        mission: p.constellation?.name ?? null,
        saved: new Date(p.savedAt).toISOString(),
        ...(p.folderGone ? { folderGone: true } : {}),
      })),
    });
  },
  resume_previous: async (c, input) => {
    const { s, tool, label, refused, resumeLimit, handsOff } = c;
    const saved = s.previous().find((p) => p.id === input.id);
    if (saved) {
      const off = handsOff({ ...saved, worktree: saved.worktree ?? null });
      if (off) return refused(`Resume ${saved.name ?? shortPath(saved.cwd)}`, off);
      const stop = await resumeLimit(saved.name ?? saved.worktree?.branch ?? shortPath(saved.cwd));
      if (stop) return stop;
    }
    try {
      const next = await s.resumePrevious(input.id);
      await s.log({ tool, text: `Resumed ${label(next)} from the last run` });
      return ok({ id: next.id, name: label(next) });
    } catch (err) {
      if (!(err instanceof FlightError)) throw err;
      await s.log({ tool, text: `Resume ${input.id}`, outcome: `failed: ${err.message}` });
      return error(
        `It was not resumed: ${err.message.replace(/\.$/, '')}. list_previous shows what can be.`,
      );
    }
  },
  rename_flight: async (c, input) => {
    const { s, tool, target, unknown, label } = c;
    const flight = target(input.flight);
    if (!flight) return unknown(input.flight);
    if (flight.constellation) {
      return error(`${label(flight)} is in a mission, which knows it by that name.`);
    }
    s.rename(flight.id, input.name);
    await s.log({ tool, text: `Renamed ${label(flight)} to ${input.name}` });
    return ok(`Renamed to ${input.name}.`);
  },
  mute_flight: async (c, input) => {
    const { s, tool, full, target, unknown, label, refused } = c;
    const flight = target(input.flight);
    if (!flight) return unknown(input.flight);
    // A muted flight raises no toast when it needs the user: hiding that is theirs to choose.
    if (input.muted && !full) {
      return refused(
        `Mute ${label(flight)}`,
        'muting hides a flight\'s alerts from the user, which needs Full ("act as me"). Ask them with ask_user, or tell them to mute it from its row',
      );
    }
    s.mute(flight.id, input.muted);
    await s.log({ tool, text: `${input.muted ? 'Muted' : 'Unmuted'} ${label(flight)}` });
    return ok(`${input.muted ? 'Muted' : 'Unmuted'} ${label(flight)}.`);
  },
  change_plan: async (c, input) => {
    const { s, tool, refused, missionHandsOff } = c;
    const mission = s.missions().find((m) => m.id === input.mission);
    if (!mission) return error(`No mission has the id ${input.mission}. app_status lists them.`);
    const off = missionHandsOff(mission);
    if (off) return refused(`change_plan for ${mission.name}`, off);
    if (mission.approved) {
      return error(
        `The plan of ${mission.name} is already approved; its members may have started.`,
      );
    }
    if (!mission.plan) return error(`The Director of ${mission.name} has not proposed a plan yet.`);
    const notAsked = await s.changePlan(mission.id, input.changes);
    if (notAsked) return error(`Did not ask the Director of ${mission.name}: ${notAsked.error}.`);
    await s.log({
      tool,
      text: `Asked the Director of ${mission.name} to change its plan: ${input.changes}`,
    });
    return ok(`Asked the Director of ${mission.name} for the changes. It proposes a new plan.`);
  },
  search_output: async (c, input) => {
    const { s, me, label } = c;
    const flights = s.flights();
    // Never its own output, nor the sign-in flight's, which can hold its codes (#477).
    const hidden = new Set(flights.filter((f) => f.id === me.id || f.signIn).map((f) => f.id));
    hidden.add(me.id);
    return ok({
      hits: (await s.search(input.query))
        .filter((h) => !hidden.has(h.flightId))
        .map((h) => {
          const from = flights.find((f) => f.id === h.flightId);
          return { flight: h.flightId, name: from ? label(from) : null, text: h.text };
        }),
    });
  },
  mission_log: async (c, input) => {
    const { s } = c;
    const mission = s.missions().find((m) => m.id === input.mission);
    if (!mission) return error(`No mission has the id ${input.mission}. app_status lists them.`);
    const log = await s.missionLog(mission.id);
    return ok({
      mission: mission.name,
      log: log.slice(-(input.lines ?? 100)).map((entry) => ({
        at: new Date(entry.at).toISOString(),
        kind: entry.kind,
        ...(entry.member ? { member: entry.member } : {}),
        text: entry.text,
      })),
    });
  },
  send_first_prompt: async (c, input) => {
    const { s, tool, target, unknown, label, needsUser } = c;
    const flight = target(input.flight);
    if (!flight) return unknown(input.flight);
    if (flight.exit || !flight.promptPending) {
      return error(`${label(flight)} has no first prompt waiting to be typed.`);
    }
    const stop = await needsUser(
      `Type the waiting first prompt of ${label(flight)} now`,
      input.why,
      [
        'If Claude Code is asking whether to trust that folder, nothing is typed. Answer it in the tile first.',
      ],
    );
    if (stop) return stop;
    try {
      s.sendFirstPrompt(flight.id);
    } catch (err) {
      await s.log({
        tool,
        text: `Type the waiting first prompt of ${label(flight)}`,
        outcome: `failed: ${errorText(err)}`,
      });
      return error(errorText(err));
    }
    await s.log({
      tool,
      text: `Typed the waiting first prompt of ${label(flight)}. ${input.why}`,
    });
    return ok(`Typed the first prompt of ${label(flight)}.`);
  },
  clone_repo: async (c, input) => {
    const { s, tool, refused, needsUser, folderHandsOff } = c;
    // What the app's own Clone takes, checked as it checks it: an https or ssh URL, an
    // existing parent, and a plain new folder name.
    const request = CloneRequest.safeParse({
      url: input.url,
      parent: input.parent,
      folder: input.folder ?? repoNameFromUrl(input.url),
    });
    if (!request.success) return error(badArguments(tool, request.error));
    const into = `${shortPath(request.data.parent)}\\${request.data.folder}`;
    const off = folderHandsOff(path.join(request.data.parent, request.data.folder));
    if (off) return refused(`Clone ${request.data.url} into ${into}`, off);
    // A clone into the app's own data asks, in Full too, as a start there does.
    const appData = await s.realPath(s.appData);
    const target = await s.realPath(path.join(request.data.parent, request.data.folder));
    const intoAppData = reachesAppData(target, appData);
    const stop = await needsUser(
      'Clone a repository from the network',
      input.why,
      [
        `From ${clip(request.data.url, 300)}`,
        `Into the new folder ${into}`,
        ...(intoAppData
          ? [`It asks because ${into} reaches FlightDirector's own data folder.`]
          : []),
      ],
      intoAppData,
    );
    if (stop) return stop;
    try {
      const status = await s.clone(request.data);
      await s.log({
        tool,
        text: `Cloning ${request.data.url} into ${status.path}. ${input.why}`,
      });
      return ok({
        id: status.id,
        state: status.state,
        path: status.path,
        next: 'clone_status says when it is done.',
      });
    } catch (err) {
      if (!(err instanceof RequestError)) throw err;
      await s.log({
        tool,
        text: `Clone ${request.data.url}`,
        outcome: `failed: ${err.message}`,
      });
      return error(`The clone did not start: ${err.message}`);
    }
  },
  clone_status: async (c, input) => {
    const { s } = c;
    const status = s.cloneStatus(input.id);
    return status ? ok(status) : error(`No clone has the id ${input.id}.`);
  },
  window_look: async (c, input) => {
    const { s } = c;
    const out = await s.window('window_look', input);
    return out.ok
      ? { text: out.text, ...(out.image ? { image: out.image } : {}) }
      : error(out.text);
  },
  window_click: windowAct('window_click'),
  window_type: windowAct('window_type'),
  window_key: windowAct('window_key'),
  window_scroll: windowAct('window_scroll'),
  ask_user: async (c, input) => {
    const { needsUser } = c;
    // Nothing is done by this card: its text is all the Assistant's own, and shown as such.
    const stop = await needsUser(
      'Answer a question from the Assistant (the card itself does nothing)',
      `${input.what} ${input.why}`,
      [],
      true,
    );
    return stop ?? ok('The user allowed it.');
  },
};

/**
 * Run one of the Assistant's act tools for `me`, the Assistant's own flight. A refusal, a card the
 * user did not allow, and a start that failed are errors the model can read; nothing throws for
 * what the model sent.
 */
export async function callAssistantAct(
  services: AssistantActServices,
  me: FlightInfo,
  tool: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  // Whether this call wrote its own line to the Assistant log, so a failure that did not (no such
  // flight, arguments that do not fit) gets one with its reason (#671).
  let logged = false;
  const s: AssistantActServices = {
    ...services,
    state: actState(services),
    log: (entry) => {
      logged = true;
      return services.log(entry);
    },
  };
  const result = await runAct(s, me, tool, args);
  const preview = (args as { preview?: unknown }).preview === true;
  if (result.isError && !logged && !preview && Object.hasOwn(ACT_INPUTS, tool)) {
    await s.log({
      tool,
      text: `${tool} was not done`,
      outcome: `failed: ${clip(result.text, 150)}`,
    });
  }
  return result;
}

async function runAct(
  s: AssistantActServices,
  me: FlightInfo,
  tool: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  if (!Object.hasOwn(ACT_INPUTS, tool)) return error(`Unknown tool: ${tool}`);
  const name = tool as keyof typeof ACT_INPUTS;
  const checked = ACT_INPUTS[name].safeParse(args);
  if (!checked.success) return error(badArguments(tool, checked.error));
  // Read once for this call: turning Full off applies from the next call on.
  const full = s.level() === 'full';
  if (FULL_TOOLS.has(tool) && !full) {
    await s.log({ tool, text: `Tried ${tool} in Limited`, outcome: 'refused' });
    return error(
      `Not done: ${tool} needs Full ("act as me"), and the Assistant is in Limited. Only the user changes that, in Settings, Assistant. Ask them with ask_user, or tell them what to click in the app.`,
    );
  }
  const preview = (checked.data as { preview?: boolean }).preview === true;
  const c = actContext(s, me, tool, full, (await s.settings()).assistant?.handsOff ?? [], preview);
  const { needsUser } = c;

  // A runaway turn (#539): past the turn's limit the next acting call asks, in Full too. Counted
  // before any await, so calls made at once all count.
  if (!UNCOUNTED_ACTS.has(tool) && !preview) {
    const current = turnNow(s, me);
    const state = actState(s);
    if (state.turnActs.turn !== current) {
      state.turnActs = { turn: current, calls: 0, flights: 0, allowed: false };
    }
    const acts = state.turnActs;
    const repeat = s.repeatTurn?.() ?? false;
    const limit = TURN_LIMITS[repeat ? 'repeat' : 'user'];
    const done = { calls: acts.calls, flights: acts.flights };
    acts.calls += 1;
    acts.flights += flightsNamed(checked.data);
    if (!acts.allowed && (acts.calls > limit.calls || acts.flights > limit.flights)) {
      const turn = acts.turn;
      const asked = await needsUser(
        `Go on acting this turn: ${tool}`,
        `The Assistant has acted ${done.calls} times this turn, on ${done.flights} flights${repeat ? ', in a turn the repeat started' : ''}. Allow lets it go on for the rest of this turn.`,
        [],
        true,
      );
      if (asked) return asked;
      // The turn may have changed while the card waited: only its own record is let go on.
      if (state.turnActs.turn === turn) state.turnActs.allowed = true;
    }
  }

  try {
    // Parsed by this tool's own schema above, so the input is the handler's own.
    const handler = ACT_HANDLERS[name] as (c: ActContext, input: unknown) => Promise<ToolResult>;
    return await handler(c, checked.data);
  } catch (err) {
    // What the model sent never throws; this is the app failing, and the log says so too.
    await s.log({ tool, text: `${tool} did not finish`, outcome: `failed: ${errorText(err)}` });
    throw err;
  }
}
