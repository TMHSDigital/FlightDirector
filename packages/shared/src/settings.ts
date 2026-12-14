// The app's settings as saved in settings.json (docs/SPEC.md, Settings), and what reads them.
import { z } from 'zod';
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

/** The Assistant's levels (docs/SPEC.md, Assistant): what it may do in the app. */
export const ASSISTANT_LEVELS = ['limited', 'full'] as const;
export type AssistantLevel = (typeof ASSISTANT_LEVELS)[number];

/** How many folders the user keeps hands off for the Assistant (#538). */
export const MAX_HANDS_OFF_FOLDERS = 50;

/** How many quick actions of their own a user keeps for the Assistant, and how long one is. */
export const MAX_QUICK_ACTIONS = 30;
export const MAX_QUICK_ACTION_NAME = 40;
export const MAX_QUICK_ACTION_PROMPT = 4000;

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
      /** Its own session may use Claude in Chrome (`claude --chrome`), from its next start. */
      chrome: z.boolean().optional(),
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
