// The controls window control must refuse are marked `data-assistant-protected` in the components
// themselves (docs/SPEC.md, Assistant). A mark taken out by accident would leave every other test
// passing, so each one is pinned here, by the element that carries it.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const dir = path.dirname(fileURLToPath(import.meta.url));
const source = (file: string) => readFileSync(path.join(dir, file), 'utf8');
/** The opening tag whose text matches `start`, up to its closing bracket. */
const tagAt = (text: string, start: RegExp): string => {
  const found = start.exec(text);
  if (!found) return '';
  return text.slice(found.index, text.indexOf('>', found.index + found[0].length) + 1);
};

describe('protected controls', () => {
  it.each([
    ['AssistantRow.tsx', /<section\s+className="assistant-row"/, "the Assistant's row"],
    ['panels.tsx', /<div className="assistant-tile"/, "the Assistant's tile and its terminal"],
    ['SettingsDialog.tsx', /<section\s+id="settings-hotkeys"/, 'Settings, Hotkeys'],
    ['SettingsDialog.tsx', /<section\s+id="settings-assistant"/, 'Settings, Assistant'],
    ['SettingsDialog.tsx', /<section\s+id="settings-actions"/, 'Settings, Quick actions'],
    ['SettingsDialog.tsx', /<section\s+id="settings-log"/, 'Settings, Assistant log'],
    ['SettingsDialog.tsx', /<section\s+id="settings-phone"/, 'Settings, Devices'],
    ['SettingsDialog.tsx', /<section\s+id="settings-updates"/, 'Settings, Updates'],
    ['SettingsDialog.tsx', /<section\s+id="settings-claude"/, 'Settings, Claude Code (#482)'],
    [
      'SignInStatus.tsx',
      /<button\s+type="button"\s+className=\{`sign-in-status/,
      'the sign-in status',
    ],
    ['panels.tsx', /<div className="sign-in-tile"/, "the sign-in flight's tile (#482)"],
    ['PhoneSettings.tsx', /<div\s+className="phone-settings"/, 'device access and pairing'],
    ['LoggingSettings.tsx', /<div className="logging-settings"/, 'detailed logging'],
    [
      'TraceViewer.tsx',
      /<div\s+className="trace-viewer"/,
      'reading the trace and daemon.log (#520)',
    ],
    ['AssistantLevelSettings.tsx', /<div className="assistant-level"/, 'the level and the warning'],
    [
      'AssistantListPanel.tsx',
      /<section\s+className="assistant-list"/,
      'the Assistant in the list view',
    ],
    [
      'Sidebar.tsx',
      /<button\s+type="button"\s+className="rail-flight rail-assistant"/,
      "the Assistant's dot on the rail",
    ],
    [
      'AskWindow.tsx',
      /<div\s+className="switcher-backdrop ask-window-backdrop"/,
      'the ask window, all of it',
    ],
  ] as const)('%s marks %s', (file, start, _what) => {
    const tag = tagAt(source(file), start);
    expect(tag, `${file}: ${start} not found`).not.toBe('');
    expect(tag).toContain('data-assistant-protected');
  });

  it("marks the Assistant's tab and its pop-out, the sign-in flight's (#482), and hands-off ones (#538)", () => {
    for (const file of ['panels.tsx', 'Popout.tsx']) {
      expect(source(file)).toMatch(
        /\{\.\.\.\((?:flight\.)?role === 'assistant' \|\| (?:flight\.)?signIn \|\| handsOff \? PROTECTED_MARK : \{\}\)\}/,
      );
    }
    expect(source('panels.tsx')).toMatch(/if \(signInTile \|\| handsOff\) \{/);
    expect(source('FlightRow.tsx')).toMatch(
      /\{\.\.\.\(flight\.signIn \|\| handsOff \? PROTECTED_MARK : \{\}\)\}/,
    );
    expect(source('PermissionCards.tsx')).toMatch(
      /\{\.\.\.\(handsOff \|\| card\.rule !== undefined \? PROTECTED_MARK : \{\}\)\}/,
    );
    expect(source('handsOff.ts')).toMatch(
      /PROTECTED_MARK = \{ 'data-assistant-protected': '' \} as const/,
    );
  });

  it("marks the switch for the ask window, which decides how plainly the Assistant's asks show", () => {
    expect(source('SettingsDialog.tsx')).toMatch(
      /<label className="row" \{\.\.\.PROTECTED_MARK\}>\s*<input\s+type="checkbox"\s+checked=\{settings\.askWindow/,
    );
  });

  it('keeps device access and the logs from window_look, and their Settings entries from clicks', () => {
    expect(tagAt(source('PhoneSettings.tsx'), /<div\s+className="phone-settings"/)).toContain(
      'data-assistant-private="Settings, Devices"',
    );
    expect(tagAt(source('TraceViewer.tsx'), /<div\s+className="trace-viewer"/)).toContain(
      'data-assistant-private="Settings, Logs"',
    );
    const pages = source('settingsSearch.ts');
    expect(pages).toMatch(/\{ id: 'phone', label: 'Devices', protect: true \}/);
    expect(pages).toMatch(/\{ id: 'logs', label: 'Logs', protect: true \}/);
    // The user's rules, which hold for the Assistant's own flight too (#519).
    expect(pages).toMatch(/\{ id: 'rules', label: 'Rules', protect: true \}/);
    expect(tagAt(source('SettingsDialog.tsx'), /<section\s+id="settings-rules"/)).toContain(
      'data-assistant-protected',
    );
    expect(source('PageNav.tsx')).toMatch(
      /\{\.\.\.\(p\.protect \? \{ 'data-assistant-protected': '' \} : \{\}\)\}/,
    );
    // The group that opens on one of them (#769).
    expect(source('SettingsGroups.tsx')).toMatch(
      /\{\.\.\.\(alone\(group\) \? \{ 'data-assistant-protected': '' \} : \{\}\)\}/,
    );
    // And a search result on those pages (#526).
    expect(source('SettingsDialog.tsx')).toMatch(
      /\{\.\.\.\(h\.protect \? \{ 'data-assistant-protected': '' \} : \{\}\)\}/,
    );
  });

  it('shows that it stood down over the board, not above it, which would move the board (#693)', () => {
    expect(source('BoardNotices.tsx')).toMatch(
      /stoodDown && !driving && \(\s+<p\s+className="board-notice board-assistant-note board-driving"/,
    );
  });

  it('marks every note about the Assistant on the board, and the banner in each window', () => {
    for (const [file, notes] of [
      ['BoardNotices.tsx', 5],
      ['Popout.tsx', 1],
    ] as const) {
      const text = source(file);
      const all = text.match(/className="board-notice board-assistant-note[^"]*"/g)?.length;
      const marked = text.match(
        /className="board-notice board-assistant-note[^"]*"\s+role="status"\s+data-assistant-protected/g,
      )?.length;
      expect([file, all, marked]).toEqual([file, notes, notes]);
    }
  });

  it('shows the banner out of the page flow, so it never moves a control (#430)', () => {
    const css = readFileSync(path.join(dir, 'styles', 'assistant.css'), 'utf8');
    expect(css).toMatch(/\.board-driving \{[^}]*position: fixed;/);
    for (const file of ['BoardNotices.tsx', 'Popout.tsx']) {
      expect(source(file)).toContain('board-notice board-assistant-note board-driving');
    }
  });

  it("marks a menu item that is the user's alone, and Hands off is one, in the palette too (#538)", () => {
    expect(source('Menu.tsx')).toMatch(
      /\{\.\.\.\(item\.protect \? \{ 'data-assistant-protected': '' \} : \{\}\)\}/,
    );
    const rows = source('rowActions.ts');
    const at = rows.indexOf("id: 'handsOff'");
    expect(at).toBeGreaterThan(-1);
    expect(rows.slice(at, rows.indexOf('});', at))).toContain('protect: true');
    expect(source('commands.ts')).toMatch(/\.\.\.\(a\.protect \? \{ protected: true \} : \{\}\)/);
  });

  it("offers no Quit, nor the Assistant's own commands, in the palette while it drives (#496)", () => {
    const board = source('commands.ts');
    expect(board).toMatch(/c\.id === 'app:quit' \? \{ \.\.\.c, protected: true \}/);
    expect(board).toMatch(/assistantDriving && c\.protected/);
    for (const id of [
      /id: 'app:assistant',/,
      /id: 'app:assistantPopOut',/,
      /id: 'app:assistantStop',/,
      /id: 'app:assistantEnd',/,
      /id: `assistant:/,
    ]) {
      const at = id.exec(board)?.index ?? -1;
      expect(at, String(id)).toBeGreaterThan(-1);
      expect(board.slice(at, board.indexOf('run:', at)), String(id)).toContain('protected: true');
    }
    expect(source('Switcher.tsx')).toMatch(
      /\{\.\.\.\(c\.protected \? \{ 'data-assistant-protected': '' \} : \{\}\)\}/,
    );
  });
});
