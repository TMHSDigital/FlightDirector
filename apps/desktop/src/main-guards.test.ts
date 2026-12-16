// Electron main's IPC handlers cannot run in a unit test (they need Electron), so the checks that
// keep the user's own actions from the Assistant's window control are pinned here, in its source.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const main = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'main.ts'),
  'utf8',
);
const updater = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'updater.ts'),
  'utf8',
);
/** The source of one IPC handler, from its name to the next handler. */
const handler = (name: string): string => {
  const at = main.indexOf(`'${name}'`);
  const next = main.indexOf('ipcMain.', at);
  return at < 0 ? '' : main.slice(at, next < 0 ? undefined : next);
};

describe('main refuses while the Assistant uses the window', () => {
  it.each(['fd:quit', 'fd:phone-serve'])('%s', (name) => {
    expect(handler(name)).toContain('!windowControl?.driving()');
  });

  it('fd:install-update (#623)', () => {
    const at = updater.indexOf(`ipcMain.handle('fd:install-update'`);
    expect(at).toBeGreaterThan(-1);
    expect(updater.slice(at, updater.indexOf('});', at))).toContain(
      "if (!fromBoard(event) || driving()) return 'not allowed';",
    );
  });
});

describe('the user taking over from the Assistant (#623)', () => {
  it('fd:assistant-interrupted is taken from any of the app windows, the board or a pop-out', () => {
    expect(handler('fd:assistant-interrupted')).toContain(
      'mayGetConnection(event, BrowserWindow.fromWebContents(event.sender) !== null)',
    );
  });
});

describe('the updater (#484)', () => {
  it('records the version its own check downloaded, not the latest status', () => {
    expect(updater).toContain('const to = steps.version()');
    expect(updater).not.toContain('checker.status().available?.version');
  });
});
