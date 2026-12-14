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
});
