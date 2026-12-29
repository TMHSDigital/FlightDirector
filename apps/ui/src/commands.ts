import {
  type FlightInfo,
  HOTKEY_LABELS,
  type HotkeyAction,
  type MissionInfo,
  type QuickAction,
} from '@fd/shared';
import { inTurn } from './assistant';
import { fuzzyScore } from './fuzzy';
import { flightLabel } from './layout';
import { type FlightActionId, flightActionGroups } from './rowActions';
import {
  pageInGroup,
  SETTINGS_INDEX,
  SETTINGS_SECTIONS,
  type SettingsPage,
  settingsSection,
} from './settingsSearch';

/** One thing the switcher's command mode can do (#251): an app action or a flight's own action. */
export interface Command {
  id: string;
  label: string;
  /** Its hotkey, shown beside it, when it has one. */
  hotkey?: string;
  /**
   * Only the user's (#496): quitting, and the Assistant's own commands. Marked
   * data-assistant-protected, left out while the Assistant uses the window, and not run then.
   */
  protected?: boolean;
  run: () => void;
}

/** What starts command mode in the switcher, as in VS Code. */
export const COMMAND_PREFIX = '>';
/** What starts searching every flight's terminal text (#331). */
export const SEARCH_PREFIX = '?';

/** The text to search every flight's terminal for, or null while not searching. */
export function searchQuery(input: string): string | null {
  const trimmed = input.trimStart();
  return trimmed.startsWith(SEARCH_PREFIX) ? trimmed.slice(SEARCH_PREFIX.length).trim() : null;
}

/** The command-mode query, or null while the switcher is finding flights. */
export function commandQuery(input: string): string | null {
  const trimmed = input.trimStart();
  return trimmed.startsWith(COMMAND_PREFIX) ? trimmed.slice(COMMAND_PREFIX.length).trim() : null;
}

/**
 * The commands for a query: all of them, in their own order, for none; otherwise those whose
 * label has the query's letters in order, best first (ties keep their order). Each word of the
 * query is matched on its own, so "stop api" finds "Stop api" and "Stop and close api".
 */
export function rankCommands(commands: readonly Command[], query: string): Command[] {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...commands];
  const scored: { command: Command; score: number; at: number }[] = [];
  commands.forEach((command, at) => {
    let score = 0;
    for (const word of words) {
      const s = fuzzyScore(word, command.label);
      if (s === null) return;
      score += s;
    }
    scored.push({ command, score, at });
  });
  return scored.sort((a, b) => b.score - a.score || a.at - b.at).map((s) => s.command);
}

/** The app's hotkey actions the palette offers, in its order (#251). */
const PALETTE: readonly HotkeyAction[] = [
  'launch',
  'mission',
  'preset1',
  'preset2',
  'preset4',
  'preset8',
  'listView',
  'gitPanel',
  'filesPanel',
  'sidebar',
  'flightList',
  'firstCard',
  'help',
  'quit',
];

/** What the command palette is built from: the board's actions and what it shows now. */
export interface PaletteInput {
  /** Every in-app hotkey's action. */
  appActions: Partial<Record<HotkeyAction, () => void>>;
  hotkeys: Record<HotkeyAction, string>;
  assistant: {
    /** It is turned on in Settings. */
    on: boolean;
    goTo: () => void;
    /** Absent while it is in a window of its own. */
    popOut: (() => void) | undefined;
    /** Its flight, while it has one. */
    flight: FlightInfo | null;
    onStop: () => void;
    onEnd: () => void;
    runQuickAction: (action: QuickAction) => void;
  };
  quickActions: readonly QuickAction[];
  /** Open Settings where it was last, or on a page, with one of its settings shown. */
  openSettings: (page: SettingsPage | 'last', setting?: string) => void;
  openFeedback: () => void;
  openActivity: () => void;
  /** Pick a folder, then a past conversation in it (#645); absent on a phone. */
  continuePast: (() => void) | undefined;
  /** How many flights Clear finished would clear, and asking it. */
  finished: number;
  askFinished: () => void;
  exited: number;
  clearExited: () => void;
  /** How many flights a usage limit stopped can be continued at its reset, and doing it. */
  limited: number;
  continueLimited: () => void;
  /** The flights the list shows, in its order. */
  listed: readonly FlightInfo[];
  missions: readonly MissionInfo[];
  poppedOut: readonly string[];
  /** Run a flight's action on its row, so it asks the same. */
  runOnRow: (flight: FlightInfo, action: FlightActionId) => void;
  /** The Assistant is using the window now. */
  assistantDriving: boolean;
  /** A paired device's page: what is only done at the PC is not offered. */
  onPhone?: boolean;
}

const PC_ONLY = new Set([
  ...['app:settings', 'app:hotkeys', 'app:feedback', 'app:quit', 'app:sidebar', 'app:gitPanel'],
]);

/**
 * Settings' pages and every setting on them (#769), after all else: by name from anywhere. Those
 * on a page that is the user's alone are marked so, as in Settings' own search.
 */
function settingsCommands(open: PaletteInput['openSettings']): Command[] {
  const command = (page: SettingsPage, label: string, setting?: string): Command => ({
    id: `settings:${page}${setting === undefined ? '' : `:${setting}`}`,
    label,
    ...(settingsSection(page).protect ? { protected: true } : {}),
    run: () => open(page, setting),
  });
  return [
    ...SETTINGS_SECTIONS.map((s) => command(s.id, `Settings: ${pageInGroup(s.id)}`)),
    ...SETTINGS_INDEX.map((s) =>
      command(s.page, `Settings: ${s.label} (${settingsSection(s.page).label})`, s.label),
    ),
  ];
}

/**
 * The command palette (">" in the switcher, #251): the app's hotkey actions with their keys, a
 * few more, and each listed flight's own actions. While the Assistant uses the window, Quit and
 * its own commands are not offered: they are the user's alone (#496). Pure.
 */
export function paletteCommands(input: PaletteInput): Command[] {
  const { assistantDriving, onPhone } = input;
  return [...allPaletteCommands(input), ...(onPhone ? [] : settingsCommands(input.openSettings))]
    .map((c) => (c.id === 'app:quit' ? { ...c, protected: true } : c))
    .filter((c) => !(assistantDriving && c.protected) && !(onPhone && PC_ONLY.has(c.id)));
}

function allPaletteCommands({
  appActions,
  hotkeys,
  assistant,
  quickActions,
  openSettings,
  openFeedback,
  openActivity,
  continuePast,
  finished,
  askFinished,
  exited,
  clearExited,
  limited,
  continueLimited,
  listed,
  missions,
  poppedOut,
  runOnRow,
}: PaletteInput): Command[] {
  return [
    ...PALETTE.flatMap((id) => {
      const run = appActions[id];
      return run ? [{ id: `app:${id}`, label: HOTKEY_LABELS[id], hotkey: hotkeys[id], run }] : [];
    }),
    ...(assistant.on
      ? [
          {
            id: 'app:assistant',
            label: 'Go to the Assistant',
            hotkey: hotkeys.assistant,
            protected: true,
            run: assistant.goTo,
          },
          ...(assistant.popOut
            ? [
                {
                  id: 'app:assistantPopOut',
                  label: 'Pop out the Assistant',
                  protected: true,
                  run: assistant.popOut,
                },
              ]
            : []),
          ...(assistant.flight && inTurn(assistant.flight)
            ? [
                {
                  id: 'app:assistantStop',
                  label: 'Stop what the Assistant is doing',
                  protected: true,
                  run: assistant.onStop,
                },
              ]
            : []),
          ...(assistant.flight && !assistant.flight.exit
            ? [
                {
                  id: 'app:assistantEnd',
                  label: "End the Assistant's session",
                  protected: true,
                  run: assistant.onEnd,
                },
              ]
            : []),
          ...quickActions.map((action) => ({
            id: `assistant:${action.id ?? `own:${action.name}`}`,
            label: `Assistant: ${action.name}`,
            protected: true,
            run: () => assistant.runQuickAction(action),
          })),
        ]
      : []),
    ...(continuePast
      ? [{ id: 'app:continuePast', label: 'Continue a past conversation...', run: continuePast }]
      : []),
    { id: 'app:settings', label: 'Settings', run: () => openSettings('last') },
    { id: 'app:hotkeys', label: 'Change hotkeys', run: () => openSettings('hotkeys') },
    { id: 'app:activity', label: 'Activity', run: openActivity },
    { id: 'app:feedback', label: 'Send feedback', run: openFeedback },
    ...(finished > 0
      ? [{ id: 'app:clearFinished', label: `Clear finished (${finished})`, run: askFinished }]
      : []),
    ...(exited > 0
      ? [{ id: 'app:clearExited', label: `Clear exited (${exited})`, run: clearExited }]
      : []),
    // Every flight a usage limit stopped, with a reset time Claude Code gave: continue each then.
    ...(limited > 0
      ? [
          {
            id: 'app:continueLimited',
            label: `Continue every flight the usage limit stopped, when it resets (${limited})`,
            run: continueLimited,
          },
        ]
      : []),
    ...listed.flatMap((flight) => {
      const inMission = missions.some((m) => m.id === flight.constellation?.id);
      const popped = poppedOut.includes(flight.id);
      return flightActionGroups(flight, { popped, inMission })
        .flat()
        .map((a) => ({
          id: `flight:${flight.id}:${a.id}`,
          label: `${a.label.replace(/\.\.\.$/, '')}: ${flightLabel(flight)}`,
          ...(a.protect ? { protected: true } : {}),
          run: () => runOnRow(flight, a.id),
        }));
    }),
  ];
}
