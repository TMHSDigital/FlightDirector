import { spawn } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { app, type BrowserWindow, ipcMain } from 'electron';
import { fromWindow } from './checks.js';
import {
  downloadInstaller,
  latestRelease,
  releaseCause,
  releaseProblem,
  UPDATE_REPO,
} from './github.js';
import { mainErrorLine } from './main-errors.js';
import {
  installRefusal,
  installSteps,
  installUpdate,
  lastUpdateLine,
  oneAtATime,
  readLastUpdate,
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
  /** daemon.log: what an update did, and why one did not (#467). */
  log: (text: string) => void = () => {},
): { status(): unknown } {
  // The update before this start, if one ran: did it take? Said once, then forgotten (#467).
  const record = path.join(app.getPath('userData'), 'last-update.json');
  try {
    const before = readLastUpdate(readFileSync(record, 'utf8'));
    if (before) log(lastUpdateLine(before, app.getVersion()));
    rmSync(record, { force: true });
  } catch {
    // No update ran before this start.
  }
  // The status as last published, for the Assistant's app_status (assistant-window.ts).
  let last: unknown = null;
  // A check that keeps failing (offline) is said once, not every hour.
  let loggedProblem: string | null = null;
  // What really went wrong, for daemon.log, beside the sentence the user sees (#594).
  let cause: string | null = null;
  const checker = updateChecker({
    latest: () =>
      latestRelease(fetch).then(
        (release) => {
          cause = null;
          return release;
        },
        (err: unknown) => {
          cause = releaseCause(err);
          throw err;
        },
      ),
    problem: releaseProblem,
    publish: (status) => {
      last = status;
      if (status.error && status.error !== loggedProblem) {
        log(
          mainErrorLine(
            'the update check failed',
            cause ? `${status.error} [${cause}]` : status.error,
          ),
        );
      }
      loggedProblem = status.error;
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
    const outcome = await installUpdate({
      check: steps.check,
      confirm: confirmUpdate,
      download: steps.download,
      // Silent install, then the installer reopens the app (--force-run). Detached, so it
      // outlives us. Resolves once the process has started; a failure to start rejects. What it
      // installs is written down first, so the next start can say whether it took (#467).
      run: (exe) =>
        new Promise<void>((resolve, reject) => {
          // The release this install downloaded, not whatever a later check has found (#484).
          const to = steps.version() ?? 'unknown';
          log(mainErrorLine(`installing ${to} from ${path.basename(exe)}`));
          try {
            writeFileSync(record, JSON.stringify({ from: app.getVersion(), to, at: Date.now() }));
          } catch {
            // The install goes ahead; only the next start's line is lost.
          }
          const child = spawn(exe, ['/S', '--force-run'], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          });
          child.once('error', (err) => {
            rmSync(record, { force: true });
            reject(err);
          });
          child.once('spawn', () => {
            child.unref();
            resolve();
          });
        }),
      quit,
    });
    // Refused, failed to download or check, or the installer could not start: said in the
    // Settings dialog, and kept in daemon.log.
    if (outcome && outcome !== 'cancelled')
      log(mainErrorLine('the update did not install', outcome));
    return outcome;
  }, 'An update is already being installed.');
  ipcMain.handle('fd:install-update', async (event) => {
    if (!fromBoard(event) || driving()) return 'not allowed';
    return install();
  });
  return { status: () => last };
}
