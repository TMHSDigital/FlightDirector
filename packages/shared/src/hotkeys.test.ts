import { describe, expect, it } from 'vitest';
import {
  Binding,
  bindingFromEvent,
  bindingProblem,
  conflicts,
  DEFAULT_HOTKEYS,
  GLOBAL_ACTIONS,
  HotkeyAction,
  matchesBinding,
  resolveHotkeys,
} from './hotkeys.js';
import { assistantEnabled, Settings, terminalFontSize } from './settings.js';

const key = (
  code: string,
  mods: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>> = {},
) => ({
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  code,
  ...mods,
});

describe('bindingFromEvent', () => {
  it('names letters, digits, function keys, and Space with modifiers in a fixed order', () => {
    expect(bindingFromEvent(key('KeyN', { altKey: true, ctrlKey: true }))).toBe('Ctrl+Alt+N');
    expect(bindingFromEvent(key('Digit4', { ctrlKey: true, altKey: true }))).toBe('Ctrl+Alt+4');
    expect(bindingFromEvent(key('Space', { ctrlKey: true, altKey: true }))).toBe('Ctrl+Alt+Space');
    expect(bindingFromEvent(key('F9'))).toBe('F9');
    expect(bindingFromEvent(key('KeyQ', { ctrlKey: true, shiftKey: true }))).toBe('Ctrl+Shift+Q');
  });

  it('ignores lone modifiers, the Windows key, and unbindable keys', () => {
    expect(bindingFromEvent(key('ControlLeft', { ctrlKey: true }))).toBeNull();
    expect(bindingFromEvent(key('KeyN', { metaKey: true }))).toBeNull();
    expect(bindingFromEvent(key('Enter', { ctrlKey: true, altKey: true }))).toBeNull();
    // AltGr arrives as Ctrl+Alt on Windows; AltGr+8 types '[' on a German layout.
    const altGr = key('Digit8', { ctrlKey: true, altKey: true });
    expect(
      bindingFromEvent({ ...altGr, getModifierState: (k: string) => k === 'AltGraph' }),
    ).toBeNull();
    expect(bindingFromEvent({ ...altGr, getModifierState: () => false })).toBe('Ctrl+Alt+8');
  });

  it('matches exactly, so an extra modifier is a different binding', () => {
    expect(matchesBinding('Ctrl+Alt+N', key('KeyN', { ctrlKey: true, altKey: true }))).toBe(true);
    expect(
      matchesBinding('Ctrl+Alt+N', key('KeyN', { ctrlKey: true, altKey: true, shiftKey: true })),
    ).toBe(false);
  });
});

describe('bindingProblem', () => {
  it('accepts two modifiers or a function key', () => {
    for (const b of ['Ctrl+Alt+N', 'Ctrl+Shift+K', 'Alt+Shift+1', 'F8', 'Ctrl+F5']) {
      expect(bindingProblem(b)).toBeNull();
    }
  });

  it('refuses keys the terminal needs and malformed bindings', () => {
    expect(bindingProblem('Ctrl+K')).toMatch(/terminal/);
    expect(bindingProblem('Alt+F')).toMatch(/terminal/);
    expect(bindingProblem('N')).toMatch(/terminal/);
    expect(bindingProblem('Ctrl+Alt+Enter')).toMatch(/cannot/);
  });
});

describe('settings and conflicts', () => {
  it('lays overrides over the defaults', () => {
    const s = Settings.parse({ hotkeys: { switcher: 'Ctrl+Shift+K' } });
    expect(resolveHotkeys(s)).toEqual({ ...DEFAULT_HOTKEYS, switcher: 'Ctrl+Shift+K' });
    expect(resolveHotkeys({})).toEqual(DEFAULT_HOTKEYS);
  });

  it('takes a terminal font size from 9 to 24, defaulting to 13', () => {
    expect(terminalFontSize({})).toBe(13);
    expect(terminalFontSize(Settings.parse({ terminalFontSize: 18 }))).toBe(18);
    for (const bad of [8, 25, 12.5, '14']) {
      expect(Settings.safeParse({ terminalFontSize: bad }).success).toBe(false);
    }
  });

  it('rejects unknown actions and bad binding strings', () => {
    expect(Settings.safeParse({ hotkeys: { nope: 'Ctrl+Alt+N' } }).success).toBe(false);
    expect(Settings.safeParse({ hotkeys: { quit: 'rm -rf' } }).success).toBe(false);
  });

  it('holds saved bindings to the same rule as the dialog', () => {
    for (const bad of ['Ctrl+K', 'Alt+F', 'N', 'Ctrl+Alt+Enter', 'Ctrl+Alt+F25']) {
      expect([bad, Binding.safeParse(bad).success]).toEqual([bad, false]);
      expect(Settings.safeParse({ hotkeys: { switcher: bad } }).success).toBe(false);
    }
    for (const good of ['Ctrl+Shift+K', 'Ctrl+Alt+Space', 'F1', 'Shift+F5', 'Ctrl+Alt+Shift+9']) {
      expect([good, Binding.safeParse(good).success]).toEqual([good, true]);
    }
    for (const binding of Object.values(DEFAULT_HOTKEYS)) {
      expect(Binding.safeParse(binding).success).toBe(true);
    }
  });

  it('finds actions sharing a binding; the defaults have none', () => {
    expect(conflicts(DEFAULT_HOTKEYS)).toEqual([]);
    expect(conflicts({ ...DEFAULT_HOTKEYS, listView: 'Ctrl+Alt+B' }).sort()).toEqual(
      ['gitPanel', 'listView'].sort(),
    );
    expect(HotkeyAction.options).toHaveLength(Object.keys(DEFAULT_HOTKEYS).length);
  });

  it('keeps global defaults off Ctrl+Alt plus a letter or digit, which AltGr types', () => {
    for (const action of GLOBAL_ACTIONS) {
      expect(DEFAULT_HOTKEYS[action]).not.toMatch(/^Ctrl\+Alt\+(?:Shift\+)?[A-Z0-9]$/);
    }
    expect(DEFAULT_HOTKEYS.nextFlight).toBe('Ctrl+Alt+F12');
  });

  it('reaches the Assistant from any app', () => {
    expect(GLOBAL_ACTIONS).toContain('assistant');
    expect(DEFAULT_HOTKEYS.assistant).toBe('Ctrl+Alt+F11');
  });

  it('runs the Assistant unless it was turned off', () => {
    expect(assistantEnabled({})).toBe(true);
    expect(assistantEnabled({ assistant: {} })).toBe(true);
    expect(assistantEnabled({ assistant: { enabled: true } })).toBe(true);
    expect(assistantEnabled({ assistant: { enabled: false } })).toBe(false);
    expect(Settings.safeParse({ assistant: { enabled: 'yes' } }).success).toBe(false);
  });
});
