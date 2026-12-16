import { describe, expect, it } from 'vitest';
import {
  commandStart,
  flightsNamed,
  launchNeedsUser,
  missionNeedsUser,
  modeNeedsUser,
  promptRefusal,
  riskyFolder,
  shortPath,
} from './assistant-limits.js';

const HOME = 'C:\\Users\\Jane Doe';

describe('the Assistant limits', () => {
  it('needs the user for a mode looser than their default, never for none or plan', () => {
    for (const fine of [undefined, 'plan'] as const) {
      expect(modeNeedsUser(fine, undefined)).toBe(false);
      expect(modeNeedsUser(fine, 'plan')).toBe(false);
    }
    // A flight has no default in Settings: any mode it names is the Assistant's own choice.
    for (const mode of ['manual', 'acceptEdits', 'auto'] as const) {
      expect([mode, modeNeedsUser(mode, undefined)]).toEqual([mode, true]);
    }
    expect(modeNeedsUser('acceptEdits', 'acceptEdits')).toBe(false);
    expect(modeNeedsUser('manual', 'acceptEdits')).toBe(false);
    expect(modeNeedsUser('auto', 'acceptEdits')).toBe(true);
    expect(modeNeedsUser('manual', 'plan')).toBe(true);
  });

  it.runIf(process.platform === 'win32')(
    'needs the user for a whole drive, a whole share, or the home folder, however it is written',
    () => {
      for (const risky of [
        'C:\\',
        'c:/',
        'C:',
        'D:\\\\',
        'C:\\Windows\\..',
        '\\\\server\\share',
        '\\\\server\\share\\',
        HOME,
        'c:\\users\\jane doe\\',
        // The same folders by the names Windows also takes, and the folders that hold them.
        '\\\\?\\C:\\Users\\Jane Doe',
        '\\\\.\\C:\\',
        '\\\\?\\UNC\\server\\share',
        'C:\\Users',
        '\\\\localhost\\C$\\Users\\Jane Doe\\work',
        '\\\\server\\d$',
        'C:/Users/Jane Doe',
        'C:\\Users\\Jane Doe\\work\\..',
      ]) {
        expect([risky, riskyFolder(risky, HOME) !== null]).toEqual([risky, true]);
      }
      for (const fine of [
        'C:\\Users\\Jane Doe\\work\\shop',
        'D:\\repos\\api',
        '\\\\server\\share\\repo',
        'C:\\Users\\Jane Doe 2',
      ]) {
        expect([fine, riskyFolder(fine, HOME)]).toEqual([fine, null]);
      }
    },
  );

  it.runIf(process.platform === 'win32')(
    'checks a launch row: its mode, folder, and extra folders',
    () => {
      const fine = { folder: 'D:\\repos\\api', addDirs: ['D:\\repos\\shared'] };
      expect(launchNeedsUser(fine, HOME)).toEqual([]);
      expect(launchNeedsUser({ ...fine, mode: 'plan' }, HOME)).toEqual([]);
      expect(launchNeedsUser({ ...fine, mode: 'auto' }, HOME)).toHaveLength(1);
      expect(launchNeedsUser({ ...fine, chrome: false }, HOME)).toEqual([]);
      expect(launchNeedsUser({ ...fine, chrome: true }, HOME)).toEqual([
        'Claude in Chrome lets it use your own Chrome, with your sign-ins',
      ]);
      expect(launchNeedsUser({ folder: 'C:\\' }, HOME)).toHaveLength(1);
      expect(launchNeedsUser({ folder: HOME }, HOME)).toHaveLength(1);
      expect(launchNeedsUser({ ...fine, addDirs: ['D:\\'] }, HOME)).toHaveLength(1);
      expect(launchNeedsUser({ folder: 'C:\\', mode: 'auto', addDirs: [HOME] }, HOME)).toHaveLength(
        3,
      );
    },
  );

  it.runIf(process.platform === 'win32')('checks a mission against the mission default', () => {
    const repo = 'D:\\repos\\api';
    expect(missionNeedsUser({ repo }, undefined, HOME)).toEqual([]);
    expect(missionNeedsUser({ repo, mode: 'acceptEdits' }, 'acceptEdits', HOME)).toEqual([]);
    expect(missionNeedsUser({ repo, mode: 'auto' }, 'acceptEdits', HOME)).toHaveLength(1);
    expect(missionNeedsUser({ repo, mode: 'acceptEdits' }, undefined, HOME)).toHaveLength(1);
    expect(missionNeedsUser({ repo: HOME }, undefined, HOME)).toHaveLength(1);
  });

  it('types only a plain prompt, only into a flight waiting for one', () => {
    expect(promptRefusal('Run the tests.', 'idle', false)).toBeNull();
    expect(promptRefusal('Run the tests.', 'done', false)).toBeNull();
    for (const status of ['needs-you', 'starting', 'working', 'exited', 'error'] as const) {
      expect([status, promptRefusal('Run the tests.', status, false) !== null]).toEqual([
        status,
        true,
      ]);
    }
    expect(promptRefusal('yes', 'needs-you', false)).toMatch(/only they answer/);
    // Background with only a shell running takes a prompt; with a subagent it waits (#555).
    const shell = { type: 'shell', description: 'pnpm dev' };
    expect(promptRefusal('Answer: yes.', 'background', false, { background: [shell] })).toBeNull();
    expect(
      promptRefusal('Answer: yes.', 'background', false, {
        background: [shell, { type: 'subagent', description: 'Review' }],
      }),
    ).toMatch(/background work other than a shell \(a subagent, for example\) still running/);
    expect(promptRefusal('Run the tests.', 'idle', true)).toMatch(/ended/);
    // Stopped at the usage limit (#531): not until it resets, nor while a continue waits.
    const at = Date.UTC(2026, 11, 13, 15);
    expect(promptRefusal('Go on.', 'done', false, { continueAt: at }, at - 1)).toMatch(
      /continues by itself at 2026-12-13T15:00:00.000Z/,
    );
    expect(promptRefusal('Go on.', 'done', false, { limit: { resetAt: at } }, at - 1)).toMatch(
      /resets at 2026-12-13T15:00/,
    );
    expect(promptRefusal('Go on.', 'done', false, { limit: { resetAt: at } }, at + 1)).toBeNull();
    expect(promptRefusal('Go on.', 'done', false, { limit: {} }, at)).toBeNull();
    for (const text of [
      '/permissions',
      '  /clear',
      '\n\n/model opus',
      '!rm -rf x',
      ' !dir',
      '#remember',
      // Characters that are dropped as the text is typed, or do not show, hide nothing.
      '\u0001/permissions',
      '\u001b!del x',
      '\u0000#note',
      '\u200b/clear',
      '\ufeff \u0007\u00a0!dir',
    ]) {
      expect([text, promptRefusal(text, 'idle', false) !== null]).toEqual([text, true]);
    }
    // Only the first character decides what Claude Code makes of it.
    expect(promptRefusal('Look at src/app.ts and fix #12!', 'idle', false)).toBeNull();
    expect(commandStart('\u0001 /x')).toBe('/');
    expect(commandStart('plain')).toBeNull();
  });

  it.runIf(process.platform === 'win32')(
    "needs the user for FlightDirector's own data folder",
    () => {
      const data = 'C:\\Users\\Jane Doe\\AppData\\Roaming\\FlightDirector';
      for (const folder of [
        data,
        `${data}\\assistant`,
        'c:/users/jane doe/appdata/roaming/flightdirector/hooks',
        'C:\\Users\\Jane Doe\\AppData',
      ]) {
        expect([folder, riskyFolder(folder, HOME, data) !== null]).toEqual([folder, true]);
      }
      expect(riskyFolder(`${data}-dev`, HOME, data)).toBeNull();
      expect(riskyFolder('D:\\repos\\api', HOME, data)).toBeNull();
    },
  );

  it('cuts a long path in the middle, keeping where it starts and ends', () => {
    const long = `C:\\${'a'.repeat(200)}\\repo`;
    expect(shortPath(long)).toHaveLength(80);
    expect(shortPath(long).startsWith('C:\\aaa')).toBe(true);
    expect(shortPath(long).endsWith('\\repo')).toBe(true);
    expect(shortPath('D:\\repos\\api')).toBe('D:\\repos\\api');
  });
});

describe('flightsNamed (#539)', () => {
  it('counts a flight, a previous flight, and each entry of a list', () => {
    expect(flightsNamed({ flight: 'a', name: 'x' })).toBe(1);
    expect(flightsNamed({ id: 'p1' })).toBe(1);
    expect(flightsNamed({ flights: ['a', 'b', 'c'], text: 'go' })).toBe(3);
    expect(flightsNamed({ mission: 'm1' })).toBe(0);
  });
});
