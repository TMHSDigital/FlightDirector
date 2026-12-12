import { spawn } from 'node:child_process';
import { app, type BrowserWindow, ipcMain } from 'electron';
import { fromWindow } from './checks.js';
import { downloadInstaller, latestRelease, releaseProblem, UPDATE_REPO } from './github.js';
import {
  installRefusal,
  installSteps,
  installUpdate,
  oneAtATime,
  removeOldInstallerCopies,
  updateChecker,
} from './update.js';

/** How often the app looks for a new release while it runs, besides at start and Check now. */
const CHECK_EVERY_MS = 60 * 60 * 1000;

/**
 * In-app updates from this repo's GitHub Releases (docs/SPEC.md, Updates). Each release carries
 * the installer and update.json from `pnpm package`. The app looks at start, every hour, and on
 * Check now. Installing downloads the release's installer into a new private folder under temp,
 * checks its size and SHA-512 against update.json, runs it silently with --force-run (it reopens
 * the app), and quits. `confirmUpdate` only asks; `quit` commits to quitting, and is called only
 * once the installer is running.
 */
export function startUpdates(
  board: BrowserWindow,
  confirmUpdate: () => Promise<boolean>,
  quit: () => void | Promise<void>,
  /** Whether the Assistant is using the window now: installing quits, which is the user's alone. */
  driving: () => boolean = () => false,
): { status(): unknown } {
  // The status as last published, for the Assistant's app_status (assistant-window.ts).
  let last: unknown = null;
  const checker = updateChecker({
    latest: () => latestRelease(fetch),
    problem: releaseProblem,
    publish: (status) => {
      last = status;
      if (!board.isDestroyed()) board.webContents.send('fd:update-status', status);
    },
    initial: {
      current: app.getVersion(),
      source: `GitHub Releases (${UPDATE_REPO})`,
      available: null,
      canInstall: app.isPackaged,
      error: null,
    },
  });
  const check = async () => (await checker.check()).status;

  // The installer an earlier update downloaded is still in temp: it could not remove itself.
  // Only the installed app makes them, so only it clears them.
  if (app.isPackaged) void removeOldInstallerCopies(app.getPath('temp'));

  void check();
  const timer = setInterval(() => void check(), CHECK_EVERY_MS);
  timer.unref();

  const fromBoard = (event: Electron.IpcMainInvokeEvent) => fromWindow(event, board.webContents);

  ipcMain.handle('fd:get-update-status', (event) => (fromBoard(event) ? check() : null));

  // One install at a time, whatever the dialog shows (#383).
  const install = oneAtATime(async () => {
    // Before anything is read: only the installed app installs updates.
    const refused = installRefusal(checker.status().canInstall);
    if (refused) return refused;
    // A fresh look at the newest release, so what is installed is what it says now; and the
    // download is of the release that check found (#298).
    const steps = installSteps(checker, (release) =>
      downloadInstaller(fetch, release.tag, release.manifest, app.getPath('temp')),
    );
    return installUpdate({
      check: steps.check,
      confirm: confirmUpdate,
      download: steps.download,
      // Silent install, then the installer reopens the app (--force-run). Detached, so it
      // outlives us. Resolves once the process has started; a failure to start rejects.
      run: (exe) =>
        new Promise<void>((resolve, reject) => {
          const child = spawn(exe, ['/S', '--force-run'], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          });
          child.once('error', reject);
          child.once('spawn', () => {
            child.unref();
            resolve();
          });
        }),
      quit,
    });
  }, 'An update is already being installed.');
  ipcMain.handle('fd:install-update', async (event) => {
    if (!fromBoard(event) || driving()) return 'not allowed';
    return install();
  });
  return { status: () => last };
}
