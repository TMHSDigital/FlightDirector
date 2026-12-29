// The app's settings as saved in settings.json (docs/SPEC.md, Settings), and what reads them.
import { z } from 'zod';
import { FlightRule, MAX_FLIGHT_RULES } from './flight-rules.js';
import { Binding, HotkeyAction } from './hotkeys.js';
import { ABSOLUTE_PATH, MAX_MEMBER_CAP, PERMISSION_MODES } from './limits.js';
import { LoggingSettings } from './trace.js';

/** Terminal font size in pixels, for tiles and pop-outs. */
export const TERMINAL_FONT_SIZE = { default: 13, min: 9, max: 24 } as const;

/** How many goal templates of their own a user keeps, and how long a template's name is. */
export const MAX_MISSION_TEMPLATES = 30;
export const MAX_TEMPLATE_NAME = 40;
/** The longest goal a template keeps: a mission's own goal cap. */
export const MAX_TEMPLATE_GOAL = 8000;

/** How many reusable prompts for flights a user keeps, and how long one is (#607). */
export const MAX_FLIGHT_PROMPTS = 30;
export const MAX_FLIGHT_PROMPT_TEXT = 8000;

/** A reusable prompt for flights: a short name for its chip and the text it fills in (#607). */
export const FlightPrompt = z.object({
  name: z.string().trim().min(1).max(MAX_TEMPLATE_NAME),
  text: z.string().trim().min(1).max(MAX_FLIGHT_PROMPT_TEXT),
});
export type FlightPrompt = z.infer<typeof FlightPrompt>;

/** The Assistant's levels (docs/SPEC.md, Assistant): what it may do in the app. */
export const ASSISTANT_LEVELS = ['limited', 'full'] as const;
export type AssistantLevel = (typeof ASSISTANT_LEVELS)[number];

/** How many folders the user keeps hands off for the Assistant (#538). */
export const MAX_HANDS_OFF_FOLDERS = 50;

/** How many quick actions of their own a user keeps for the Assistant, and how long one is. */
export const MAX_QUICK_ACTIONS = 30;
export const MAX_QUICK_ACTION_NAME = 40;
export const MAX_QUICK_ACTION_PROMPT = 4000;
/** The most the user's standing notes for the Assistant may hold (#697). */
export const MAX_ASSISTANT_NOTES = 2000;

/** The groups quick actions are shown in; the user's own go in Yours unless they pick another. */
export const QUICK_ACTION_GROUPS = [
  'Board',
  'Wrap up',
  'Issues',
  'Missions',
  'Upkeep',
  'Yours',
] as const;
export type QuickActionGroup = (typeof QUICK_ACTION_GROUPS)[number];

/** How often a repeating quick action may run, in minutes. */
export const REPEAT_MINUTES = { min: 10, max: 1440 } as const;

/**
 * One quick action repeating (docs/SPEC.md, Assistant, Autopilot): a built-in id or the name of
 * one of the user's own, how often, and the folder that fills `{repo}` for the whole repeat.
 * Only the user sets it; settings.json only records it, and a run starts with it off.
 */
export const AssistantRepeat = z.object({
  action: z.string().trim().min(1).max(80),
  minutes: z.number().int().min(REPEAT_MINUTES.min).max(REPEAT_MINUTES.max),
  repo: z.string().max(1024).regex(ABSOLUTE_PATH, 'must be an absolute path').optional(),
});
export type AssistantRepeat = z.infer<typeof AssistantRepeat>;

/**
 * A Remote Control session's name (#637), as `claude --remote-control <name>` takes it. It goes on
 * a command line, through cmd.exe for an npm shim, so only plain characters, and it starts with a
 * letter or digit so it can never be read as a flag.
 */
export const REMOTE_NAME_MAX = 60;
const REMOTE_NAME_CHARS = /^[A-Za-z0-9][A-Za-z0-9 ._,:'()-]*$/;
export const RemoteName = z
  .string()
  .trim()
  .min(1)
  .max(REMOTE_NAME_MAX)
  .regex(REMOTE_NAME_CHARS, "letters, digits, spaces, and . _ , : ' ( ) - only");

/** `text` with only the characters a Remote Control name may hold, spaces squeezed. */
function remoteChars(text: string): string {
  return text
    .replace(/[^A-Za-z0-9 ._,:'()-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[^A-Za-z0-9]+/, '');
}

/** The rule every flight's Remote Control name carries, so Duet answers it only when asked. */
export const REMOTE_FLIGHT_RULE = '(FlightDirector: answer only when the Assistant asks)';
/** The most of a flight's own name that goes before the rule. */
export const REMOTE_FLIGHT_LABEL_MAX = 40;

/** The Assistant's Remote Control name when the user set none: "FlightDirector Assistant (PC)". */
export function defaultRemoteName(computer: string): string {
  const host = remoteChars(computer).slice(0, 30).trim();
  return host ? `FlightDirector Assistant (${host})` : 'FlightDirector Assistant';
}

/**
 * The Remote Control name a flight starts with (#637), or null for none: the Assistant's when
 * its switch is on (the user's name, or the automatic one), and any other flight's, named with
 * REMOTE_FLIGHT_RULE, when "every flight" is on.
 */
export function remoteSessionName(
  settings: Settings,
  flight: { role?: string | undefined; label: string; computer: string },
): string | null {
  const a = settings.assistant;
  if (flight.role === 'assistant') {
    if (a?.remoteControl !== true) return null;
    return a.remoteName ?? defaultRemoteName(flight.computer);
  }
  if (a?.remoteFlights !== true) return null;
  const label = remoteChars(flight.label).slice(0, REMOTE_FLIGHT_LABEL_MAX).trim() || 'Flight';
  return `${label} ${REMOTE_FLIGHT_RULE}`;
}

/**
 * Whether Remote Control can connect with this sign-in: a claude.ai plan through Anthropic's own
 * API. Unknown counts as yes, since Claude Code says so itself when it cannot.
 */
export function remoteEligible(s: {
  known: boolean;
  method: string | null;
  provider: string | null;
}): boolean {
  if (!s.known) return true;
  return s.method === 'claude.ai' && (s.provider === null || s.provider === 'firstParty');
}

/**
 * How long a permission prompt that Claude Code would block by itself after two minutes waits for
 * the user (#718): a number of minutes, or Claude Code's own time. Unset waits until answered.
 */
export const PromptWait = z.enum(['30', '10', 'claude']);
export type PromptWait = z.infer<typeof PromptWait>;
export const PROMPT_WAIT_MINUTES = { '30': 30, '10': 10 } as const satisfies Record<
  Exclude<PromptWait, 'claude'>,
  number
>;

/** After how many minutes at rest a flight is put to sleep (#641), or never. */
export const SleepAfter = z.enum(['30', '60', '120', '240', '480', 'off']);
export type SleepAfter = z.infer<typeof SleepAfter>;
export const DEFAULT_SLEEP_AFTER: SleepAfter = '60';

/** Saved overrides; actions not listed use their default. */
export const Settings = z.object({
  hotkeys: z.partialRecord(HotkeyAction, Binding).optional(),
  /**
   * Where launch worktrees go: <root>\<repo>\<flight>. Unset means beside each repo:
   * <repo's parent>\.flights\<repo>\<flight>.
   */
  worktreeRoot: z.string().max(1024).regex(ABSOLUTE_PATH, 'must be an absolute path').optional(),
  /** Opt-in: a toast when a flight finishes while the board is not in front. */
  toastOnDone: z.boolean().optional(),
  /** Opt-in: a toast when a flight's pull request checks go from pending to failing (#643). */
  toastOnPrFail: z.boolean().optional(),
  /**
   * Open a window over the board when a flight asks a question or the Assistant asks the user's
   * OK (docs/SPEC.md, The ask window): on unless false. It decides how plainly the Assistant's own
   * requests are seen, so it is the user's alone: the Assistant's set_settings refuses it.
   */
  askWindow: z.boolean().optional(),
  /** Detailed logging (docs/SPEC.md, Detailed logging): off unless set. */
  logging: LoggingSettings.optional(),
  terminalFontSize: z
    .number()
    .int()
    .min(TERMINAL_FONT_SIZE.min)
    .max(TERMINAL_FONT_SIZE.max)
    .optional(),
  /**
   * What a new mission's Advanced settings start with (docs/SPEC.md, Flight Director): the member
   * cap (1 to MAX_MEMBER_CAP), the permission mode, and the model. Unset uses the built-in ones.
   */
  missionDefaults: z
    .object({
      cap: z.number().int().min(1).max(MAX_MEMBER_CAP).optional(),
      mode: z.enum(PERMISSION_MODES).optional(),
      model: z.string().trim().min(1).max(100).optional(),
    })
    .optional(),
  /**
   * The user's own goal templates for missions (docs/SPEC.md, Flight Director, step 7): a short
   * name for the chip and the goal text it fills in.
   */
  missionTemplates: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(MAX_TEMPLATE_NAME),
        goal: z.string().trim().min(1).max(MAX_TEMPLATE_GOAL),
      }),
    )
    .max(MAX_MISSION_TEMPLATES)
    .optional(),
  /**
   * Show the plan's usage windows (#640): each flight gets a status line that reports them to the
   * daemon, in place of the user's own status line in that flight. On unless false.
   */
  usageStatusLine: z.boolean().optional(),
  /** Programs that flights' commands start run at Below Normal priority (#714). On unless false. */
  lowPriority: z.boolean().optional(),
  /** Tiles draw their terminals with the graphics card where it can (#774). On unless false. */
  gpuTerminals: z.boolean().optional(),
  /** How long a permission prompt with a countdown waits (#718). Until answered unless set. */
  promptWait: PromptWait.optional(),
  /** When flights that have long been idle are put to sleep (#641). After an hour unless set. */
  sleepAfter: SleepAfter.optional(),
  /** Whether those with Remote Control sleep too: asleep they cannot be reached that way. */
  sleepRemote: z.boolean().optional(),
  /**
   * The user's reusable prompts for flights (#607): chips above the prompt boxes fill one in,
   * never sending it. They hold no power, so the Assistant's set_settings may change them.
   */
  flightPrompts: z.array(FlightPrompt).max(MAX_FLIGHT_PROMPTS).optional(),
  /**
   * Calls that are always refused, or always asked about, in every flight (#519). The user's
   * alone: the Assistant's set_settings refuses it.
   */
  rules: z.array(FlightRule).max(MAX_FLIGHT_RULES).optional(),
  /** Built-in goal templates the user hid, by id. */
  hiddenMissionTemplates: z.array(z.string().max(40)).max(40).optional(),
  /** Standing instructions given to the Director of every mission. */
  directorInstructions: z.string().trim().min(1).max(4000).optional(),
  /**
   * Keep a record of what each flight ran, edited, and was allowed (#517): on unless false. The
   * user's alone: the Assistant's set_settings refuses it.
   */
  activityRecord: z.boolean().optional(),
  /**
   * The Assistant (docs/SPEC.md, Assistant): on unless `enabled` is false. Its own Claude Code
   * permission mode and model apply the next time it starts. Quick actions are saved prompts for
   * it: the user's own, and the built-in ones they hid, by id.
   */
  assistant: z
    .object({
      enabled: z.boolean().optional(),
      /**
       * How much it may do in the app: `limited` (the default), or `full`, where it acts as the
       * user. Only the user changes it, in Settings; no tool of the Assistant's can.
       */
      mode: z.enum(ASSISTANT_LEVELS).optional(),
      permissionMode: z.enum(PERMISSION_MODES).optional(),
      model: z.string().trim().min(1).max(100).optional(),
      /**
       * The user's standing notes for it (#697), given to its session at its next start. Wishes, not
       * rights: no limit reads them. The user's alone, like the whole section.
       */
      notes: z.string().trim().min(1).max(MAX_ASSISTANT_NOTES).optional(),
      /** Its own session may use Claude in Chrome (`claude --chrome`), from its next start. */
      chrome: z.boolean().optional(),
      /**
       * Talk to the Assistant (#698): Claude Code's own dictation, on for its session only, from
       * its next start. The user's alone, like the whole section.
       */
      voice: z.boolean().optional(),
      /**
       * In Full only: it may answer a permission card one of a flight's agents asked for, as the
       * user tells it to (#681). Off by default; the user's alone, like the whole section.
       */
      agentCards: z.boolean().optional(),
      /**
       * Its session starts with Claude Code's Remote Control (#637), so Claude Duet, claude.ai,
       * and the Claude app reach it; from its next start. The user's alone, like the whole section.
       */
      remoteControl: z.boolean().optional(),
      /** The name its Remote Control session shows; automatic when absent. */
      remoteName: RemoteName.optional(),
      /** Every other flight started from then on gets Remote Control too, named with a rule. */
      remoteFlights: z.boolean().optional(),
      /**
       * Folders whose flights the Assistant reads but never acts on (#538): none in them, or in a
       * folder inside one, is prompted, stopped, closed, resumed, or started. The user's alone:
       * `set_settings` refuses the whole section.
       */
      handsOff: z
        .array(z.string().max(1024).regex(ABSOLUTE_PATH, 'must be an absolute path'))
        .max(MAX_HANDS_OFF_FOLDERS)
        .optional(),
      quickActions: z
        .array(
          z.object({
            name: z.string().trim().min(1).max(MAX_QUICK_ACTION_NAME),
            prompt: z.string().trim().min(1).max(MAX_QUICK_ACTION_PROMPT),
            group: z.enum(QUICK_ACTION_GROUPS).optional(),
          }),
        )
        .max(MAX_QUICK_ACTIONS)
        .optional(),
      hiddenQuickActions: z.array(z.string().max(40)).max(40).optional(),
      /** The repeating quick action, as last set; the daemon holds the one in force. */
      repeat: AssistantRepeat.optional(),
    })
    .optional(),
});
export type Settings = z.infer<typeof Settings>;

/** The Assistant's level as saved: Limited unless the user chose Full. */
export function assistantLevel(settings: Settings): AssistantLevel {
  return settings.assistant?.mode === 'full' ? 'full' : 'limited';
}

/** Whether the Assistant runs: on by default, for new installs and existing users alike. */
export function assistantEnabled(settings: Settings): boolean {
  return settings.assistant?.enabled !== false;
}

/** The terminal font size to use: the user's choice, or the default. */
export function terminalFontSize(settings: Settings): number {
  return settings.terminalFontSize ?? TERMINAL_FONT_SIZE.default;
}
