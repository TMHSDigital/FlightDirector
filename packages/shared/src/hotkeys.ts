// Rebindable hotkeys (docs/SPEC.md, Hotkeys). A binding is a string like "Ctrl+Alt+N": modifiers
// in the order Ctrl, Alt, Shift, then one key. Keys are physical positions (KeyboardEvent.code),
// so bindings work on any keyboard layout. The same string is an Electron accelerator, which is
// how the global ones are registered.
import { z } from 'zod';
import type { Settings } from './settings.js';

export const HotkeyAction = z.enum([
  'nextFlight',
  'previousFlight',
  'showHide',
  'switcher',
  'preset1',
  'preset2',
  'preset4',
  'preset8',
  'gitPanel',
  'filesPanel',
  'sidebar',
  'flightList',
  'firstCard',
  'listView',
  'findInTile',
  'launch',
  'mission',
  'assistant',
  'help',
  'quit',
]);
export type HotkeyAction = z.infer<typeof HotkeyAction>;

/** What each action does, for the hotkeys dialog. */
export const HOTKEY_LABELS: Record<HotkeyAction, string> = {
  nextFlight: 'Next flight that needs you (works from any app)',
  previousFlight: 'Back to the flight you were on before (again to go back and forth)',
  showHide: 'Show or hide FlightDirector (works from any app)',
  switcher: 'Go to a flight',
  preset1: 'Layout: 1 tile',
  preset2: 'Layout: 2 tiles',
  preset4: 'Layout: 4 tiles',
  preset8: 'Layout: 8 tiles',
  gitPanel: 'Show or hide the side panel (Files and Git)',
  filesPanel: 'Show the Files view',
  sidebar: 'Collapse the flight list to a rail of status dots, or show it again',
  flightList: 'Move focus to the flight list, for its arrow keys',
  firstCard:
    'Open the ask window, or move focus to the first card waiting on you (A allows, D denies a permission)',
  listView: 'Switch between tiles and the list view',
  findInTile: "Find in the focused tile's scrollback",
  launch: 'New launch: start flights in several folders',
  mission: 'New mission: a Flight Director plans and runs a crew on one repo',
  assistant: 'Go to the Assistant (works from any app)',
  help: 'Open the guide: how FlightDirector works',
  quit: 'Quit FlightDirector',
};

/** Registered with the OS by Electron main, so they work while another app has focus. */
export const GLOBAL_ACTIONS: readonly HotkeyAction[] = ['nextFlight', 'showHide', 'assistant'];

export const DEFAULT_HOTKEYS: Record<HotkeyAction, string> = {
  nextFlight: 'Ctrl+Alt+F12',
  previousFlight: 'Ctrl+Alt+F10',
  showHide: 'Ctrl+Alt+Space',
  switcher: 'Ctrl+Alt+K',
  preset1: 'Ctrl+Alt+1',
  preset2: 'Ctrl+Alt+2',
  preset4: 'Ctrl+Alt+4',
  preset8: 'Ctrl+Alt+8',
  gitPanel: 'Ctrl+Alt+B',
  filesPanel: 'Ctrl+Alt+E',
  sidebar: 'Ctrl+Alt+S',
  flightList: 'Ctrl+Alt+J',
  firstCard: 'Ctrl+Alt+P',
  listView: 'Ctrl+Alt+L',
  findInTile: 'Ctrl+Alt+F',
  launch: 'Ctrl+Shift+L',
  mission: 'Ctrl+Shift+M',
  assistant: 'Ctrl+Alt+F11',
  help: 'F1',
  quit: 'Ctrl+Shift+Q',
};

const KEY = /^(?:[A-Z]|[0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Space)$/;
const BINDING = /^(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?[A-Za-z0-9]+$/;

/**
 * A binding the app will register: the same rule as the hotkeys dialog (bindingProblem), so one
 * written into settings.json by hand or sent by another client cannot take Ctrl+K from the terminal.
 */
export const Binding = z
  .string()
  .max(40)
  .regex(BINDING)
  .refine(
    (b) => bindingProblem(b) === null,
    'needs two of Ctrl, Alt, and Shift, or a function key',
  );

/** The binding for every action: the user's overrides over the defaults. */
export function resolveHotkeys(settings: Settings): Record<HotkeyAction, string> {
  return { ...DEFAULT_HOTKEYS, ...settings.hotkeys };
}

export interface KeyLike {
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  code: string;
  /** KeyboardEvent's; true for 'AltGraph' while AltGr is held. */
  getModifierState?(key: string): boolean;
}

/** The key part of a binding for a KeyboardEvent.code, or null for keys that cannot be bound. */
function keyOf(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  if (code === 'Space') return 'Space';
  return null;
}

/**
 * The binding a key press makes, or null (a lone modifier, the Windows key, an unbindable key, or
 * AltGr: Windows reports it as Ctrl+Alt, and on many layouts it types characters such as the
 * euro sign or brackets, which must reach the terminal or editor).
 */
export function bindingFromEvent(e: KeyLike): string | null {
  if (e.metaKey || e.getModifierState?.('AltGraph')) return null;
  const key = keyOf(e.code);
  if (!key) return null;
  return [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', key]
    .filter(Boolean)
    .join('+');
}

/** Whether a key press is exactly this binding (no extra modifiers). */
export function matchesBinding(binding: string, e: KeyLike): boolean {
  return bindingFromEvent(e) === binding;
}

/**
 * Why a binding cannot be used, or null if it can. Combinations with one modifier (Ctrl+K,
 * Alt+F) belong to the terminal and Claude Code's prompt, so a binding needs two of Ctrl, Alt,
 * and Shift, or a function key.
 */
export function bindingProblem(binding: string): string | null {
  const parts = binding.split('+');
  const key = parts.at(-1) ?? '';
  const mods = parts.slice(0, -1);
  if (!KEY.test(key) || !BINDING.test(binding)) return 'That key cannot be used.';
  if (/^F\d+$/.test(key)) return null;
  if (mods.length < 2) {
    return 'Use two of Ctrl, Alt, and Shift (or a function key). Keys with one modifier, like Ctrl+K, belong to the terminal.';
  }
  return null;
}

/** Actions that share a binding with another action. */
export function conflicts(bindings: Record<HotkeyAction, string>): HotkeyAction[] {
  const seen = new Map<string, HotkeyAction[]>();
  for (const action of HotkeyAction.options) {
    const list = seen.get(bindings[action]) ?? [];
    list.push(action);
    seen.set(bindings[action], list);
  }
  return [...seen.values()].filter((l) => l.length > 1).flat();
}
