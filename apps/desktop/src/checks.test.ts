import { DONATE_URL } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import {
  allowedExternalUrl,
  allowsPermission,
  CRASH_WINDOW_MS,
  demoBackground,
  devProfileFolder,
  devUiUrl,
  fromWindow,
  isPopoutId,
  legalFileName,
  MAX_CRASH_RELOADS,
  MAX_POPOUTS,
  mayGetConnection,
  mayOpenPopout,
  PAGE_PERMISSIONS,
  shouldReloadAfterCrash,
  stopQuestion,
  unsavedCount,
} from './checks.js';

describe('demoBackground', () => {
  it('is on only for FD_DEMO_BACKGROUND=1 in a build that is not installed', () => {
    expect(demoBackground('1', false)).toBe(true);
    expect(demoBackground('1', true)).toBe(false);
    expect(demoBackground(undefined, false)).toBe(false);
    expect(demoBackground('true', false)).toBe(false);
  });
});

describe('devProfileFolder', () => {
  it('names a separate data folder for a dev build only, from a short plain name', () => {
    expect(devProfileFolder('dev', false)).toBe('FlightDirector-dev');
    expect(devProfileFolder('dev', true)).toBeNull();
    expect(devProfileFolder(undefined, false)).toBeNull();
    for (const bad of ['', '..\\x', 'a/b', 'x'.repeat(40)]) {
      expect(devProfileFolder(bad, false)).toBeNull();
    }
  });
});

describe('mayOpenPopout', () => {
  it('allows pop-outs up to the cap and no further', () => {
    expect(mayOpenPopout(0)).toBe(true);
    expect(mayOpenPopout(MAX_POPOUTS - 1)).toBe(true);
    expect(mayOpenPopout(MAX_POPOUTS)).toBe(false);
  });
});

describe('shouldReloadAfterCrash', () => {
  it('reloads after a crash, but not after a clean exit', () => {
    expect(shouldReloadAfterCrash('crashed', [], 1000)).toBe(true);
    expect(shouldReloadAfterCrash('oom', [], 1000)).toBe(true);
    expect(shouldReloadAfterCrash('clean-exit', [], 1000)).toBe(false);
  });

  it('stops reloading a board that keeps crashing, until the crashes are old', () => {
    const now = 10 * CRASH_WINDOW_MS;
    const recent = Array.from({ length: MAX_CRASH_RELOADS }, (_, i) => now - 1000 * (i + 1));
    expect(shouldReloadAfterCrash('crashed', recent.slice(1), now)).toBe(true);
    expect(shouldReloadAfterCrash('crashed', recent, now)).toBe(false);
    expect(shouldReloadAfterCrash('crashed', recent, now + CRASH_WINDOW_MS)).toBe(true);
  });
});

describe('stopQuestion and unsavedCount', () => {
  it('asks when flights are working or files are unsaved, and only then', () => {
    expect(stopQuestion(0, 0)).toBeNull();
    expect(stopQuestion(1, 0)).toBe('1 flight is still working.');
    expect(stopQuestion(0, 2)).toBe('2 files have unsaved changes.');
    expect(stopQuestion(3, 1)).toBe('3 flights are still working, and 1 file has unsaved changes.');
    // The daemon did not answer: ask anyway.
    expect(stopQuestion(null, 0)).toBe(
      'FlightDirector could not tell whether flights are still working.',
    );
    expect(stopQuestion(null, 1)).toMatch(/could not tell .*, and 1 file has unsaved changes\.$/);
  });

  it('accepts only a small whole count from the page', () => {
    expect(unsavedCount(2)).toBe(2);
    for (const raw of [-1, 1.5, '2', null, 1e6]) expect(unsavedCount(raw)).toBeNull();
  });
});

describe('allowedExternalUrl', () => {
  it('allows https GitHub links', () => {
    expect(allowedExternalUrl('https://github.com/a/b')).toBe('https://github.com/a/b');
  });

  it('allows the one donation link, exactly', () => {
    expect(allowedExternalUrl(DONATE_URL)).toBe(DONATE_URL);
    for (const raw of [
      `${DONATE_URL}/other`,
      `${DONATE_URL}?x=1`,
      'https://buymeacoffee.com/someone-else',
      DONATE_URL.replace('https:', 'http:'),
    ]) {
      expect(allowedExternalUrl(raw)).toBeNull();
    }
  });

  it('refuses everything else', () => {
    for (const raw of [
      'http://github.com/a',
      'https://github.com.evil.example/',
      'https://evil.example/?github.com',
      'https://gist.github.com/x',
      'file:///C:/Windows/System32/calc.exe',
      'javascript:alert(1)',
      'not a url',
      '',
      42,
      null,
      undefined,
      { href: 'https://github.com/a' },
    ]) {
      expect(allowedExternalUrl(raw)).toBeNull();
    }
  });
});

describe('legalFileName', () => {
  it('names the two fixed files', () => {
    expect(legalFileName('licence')).toBe('LICENSE.md');
    expect(legalFileName('notices')).toBe('THIRD-PARTY-NOTICES.txt');
  });

  it('refuses anything else, including paths and other keys', () => {
    for (const raw of ['LICENSE.md', '../LICENSE.md', 'toString', 'constructor', '', null, 1, {}]) {
      expect(legalFileName(raw)).toBeNull();
    }
  });
});

describe('IPC sender checks', () => {
  const mainFrame = { name: 'main' };
  const board = { mainFrame };
  const popout = { mainFrame: { name: 'popout' } };
  const fromBoard = { sender: board, senderFrame: mainFrame };
  const fromSubframe = { sender: board, senderFrame: { name: 'iframe' } };
  const fromPopout = { sender: popout, senderFrame: popout.mainFrame };

  it('takes board-only messages from the board main frame alone', () => {
    expect(fromWindow(fromBoard, board)).toBe(true);
    expect(fromWindow(fromPopout, board)).toBe(false);
    expect(fromWindow(fromSubframe, board)).toBe(false);
    expect(fromWindow({ sender: board, senderFrame: null }, board)).toBe(false);
  });

  it('gives the connection only to the main frame of an app window', () => {
    expect(mayGetConnection(fromBoard, true)).toBe(true);
    expect(mayGetConnection(fromPopout, true)).toBe(true);
    expect(mayGetConnection(fromSubframe, true)).toBe(false);
    expect(mayGetConnection(fromBoard, false)).toBe(false);
  });
});

describe('isPopoutId', () => {
  it('accepts a UUID', () => {
    expect(isPopoutId('0b4f2a8e-1c3d-4e5f-8a9b-0c1d2e3f4a5b')).toBe(true);
  });

  it('refuses paths, empty, too long, and non-strings', () => {
    for (const raw of ['../x', '', 'a'.repeat(65), 'a/b', 'a b', 7, null, undefined]) {
      expect(isPopoutId(raw)).toBe(false);
    }
  });
});

describe('allowsPermission', () => {
  const appUrl = 'file:///C:/Program%20Files/FlightDirector/resources/app.asar/ui/index.html';
  const board = { appUrl, isMainFrame: true };

  it('allows the clipboard to the app page, board or pop-out', () => {
    for (const permission of PAGE_PERMISSIONS) {
      expect(allowsPermission(permission, appUrl, board)).toBe(true);
      expect(allowsPermission(permission, `${appUrl}#popout=0b4f2a8e-1c3d`, board)).toBe(true);
    }
    expect(PAGE_PERMISSIONS).toEqual(['clipboard-read', 'clipboard-sanitized-write']);
  });

  it('denies everything else, whoever asks', () => {
    for (const permission of [
      'media',
      'geolocation',
      'notifications',
      'midi',
      'midiSysex',
      'display-capture',
      'fullscreen',
      'pointerLock',
      'openExternal',
      'fileSystem',
      'hid',
      'serial',
      'usb',
      'deprecated-sync-clipboard-read',
      'unknown',
      '',
    ]) {
      expect(allowsPermission(permission, appUrl, board)).toBe(false);
    }
  });

  it('denies a frame inside the page, and any other page', () => {
    expect(allowsPermission('clipboard-read', appUrl, { appUrl, isMainFrame: false })).toBe(false);
    for (const url of [
      'https://example.com/',
      'file:///C:/Users/Jane%20Doe/Downloads/index.html',
      'file:///C:/Program%20Files/FlightDirector/resources/app.asar/ui/other.html',
      'file://nas/Program%20Files/FlightDirector/resources/app.asar/ui/index.html',
      'file:///',
      'about:blank',
      'not a url',
      '',
      undefined,
    ]) {
      expect(allowsPermission('clipboard-read', url, board)).toBe(false);
    }
  });

  it('knows the app page by its file whatever the case or escaping of the path', () => {
    const spaced = 'file:///d:/Work Repos/FlightDirector/apps/ui/dist/index.html';
    const escaped = 'file:///D:/Work%20Repos/FlightDirector/apps/ui/dist/index.html';
    expect(allowsPermission('clipboard-read', escaped, { appUrl: spaced, isMainFrame: true })).toBe(
      true,
    );
    const share = 'file://nas/Team%20Share/FlightDirector/ui/index.html';
    expect(allowsPermission('clipboard-read', share, { appUrl: share, isMainFrame: true })).toBe(
      true,
    );
  });

  it('knows the dev server by its origin', () => {
    const dev = { appUrl: 'http://127.0.0.1:5173/', isMainFrame: true };
    expect(allowsPermission('clipboard-read', 'http://127.0.0.1:5173/#popout=x', dev)).toBe(true);
    expect(allowsPermission('clipboard-read', 'http://127.0.0.1:5174/', dev)).toBe(false);
    expect(allowsPermission('clipboard-read', 'http://localhost:5173/', dev)).toBe(false);
    expect(allowsPermission('clipboard-read', appUrl, dev)).toBe(false);
  });
});

describe('devUiUrl', () => {
  it('is ignored by the installed app', () => {
    expect(devUiUrl('http://127.0.0.1:5173/', true)).toBeNull();
  });

  it('allows only an http dev server on this machine', () => {
    expect(devUiUrl('http://localhost:5173/', false)).toBe('http://localhost:5173/');
    expect(devUiUrl('http://127.0.0.1:5173', false)).toBe('http://127.0.0.1:5173/');
    for (const raw of [undefined, '', 'https://localhost:5173/', 'http://evil.example/', 'nope']) {
      expect(devUiUrl(raw, false)).toBeNull();
    }
  });
});
