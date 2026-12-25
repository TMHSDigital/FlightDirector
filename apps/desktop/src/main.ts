// Electron main: starts the daemon, opens the board, and wires the tray, Houston, hotkeys,
// pop-outs, updates, Close vs Quit, and the daemon supervisor (docs/SPEC.md, Architecture).

import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import inspector from 'node:inspector';
import path from 'node:path';
import { type DaemonConnection, HEALTH, HEALTH_EVERY_MS, WindowRequest } from '@fd/shared';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Notification,
  safeStorage,
  screen,
  shell,
} from 'electron';
import { createAppHost } from './app-host.js';
import { createWindowControl, type Page, type WindowControl } from './assistant-window.js';
import {
  allowedExternalUrl,
  devProfileFolder,
  fromWindow,
  mayGetConnection,
  shouldReloadAfterCrash,
  stopQuestion,
  unsavedCount,
} from './checks.js';
import { DaemonLog } from './daemon-log.js';
import { daemonFlights, daemonPhonePort, startDaemon, stopDaemon } from './daemon-process.js';
import { parseDevCwds } from './dev-cwds.js';
import { editorEnv, findVsCode } from './editor.js';
import { restartFailure, startFailure, stopped } from './failure-text.js';
import { registerHotkeys } from './global-hotkeys.js';
import {
  errorsSender,
  logMainErrors,
  MainErrors,
  mainErrorLine,
  watchWindow,
} from './main-errors.js';
import { appMemory, MainTrace, traceSender } from './main-trace.js';
import { flightFolder, openFlightFolder, openLegal } from './open-actions.js';
import { startPopouts } from './popouts.js';
import { programOf } from './program-of.js';
import { createKeyWatch } from './real-keys.js';
import { createPressWatch } from './real-press.js';
import { onDaemonClosed } from './supervise.js';
import { findTailscale, phoneServe } from './tailscale.js';
import { createTray, startHouston } from './tray.js';
import { startUpdates } from './updater.js';
import { onScreen, readWindowState, writeWindowState } from './window-state.js';
import {
  background,
  createWindow,
  installMenu,
  installPermissions,
  showWindow,
} from './windows.js';

// Toasts need an app identity on Windows. Unpackaged, Electron's own exe stands in for it.
// Installed, it matches the installer's appId (scripts/electron-builder.json), which Windows ties
// to the Start menu shortcut.
app.setAppUserModelId(app.isPackaged ? 'com.flightdirector.app' : process.execPath);

// FD_PROFILE=dev (dev builds only): its own data folder, so it runs beside the installed app.
const profile = devProfileFolder(process.env.FD_PROFILE, app.isPackaged);
if (profile) app.setPath('userData', path.join(app.getPath('appData'), profile));

if (!app.requestSingleInstanceLock()) {
  if (!app.isPackaged) {
    console.error(
      'Another FlightDirector with the same data folder is running (the installed app?), so this one exits and shows that one. Set FD_PROFILE=dev to run beside it.',
    );
  }
  app.exit(0);
}

// The daemon's stderr and main's own failures, since the installed app has no console
// (docs/SPEC.md, Lifecycle; #461). Kept from here, so an error while starting is kept too.
const log = new DaemonLog(path.join(app.getPath('userData'), 'logs'));
// Main's own lines (`main: ...`) also go to the daemon's error list, once it is up (#593).
const mainErrors = new MainErrors();
const toFile = log.write.bind(log);
log.write = (chunk) => {
  toFile(chunk);
  if (typeof chunk === 'string' && chunk.startsWith('main: ')) mainErrors.add(chunk);
};
logMainErrors(process, (text) => log.write(text));
// A GPU, utility, or other helper process that ended badly (a renderer has its own handlers).
app.on('child-process-gone', (_event, details) => {
  if (details.reason === 'clean-exit') return;
  log.write(
    mainErrorLine(`${details.type} process gone (${details.reason}, code ${details.exitCode})`),
  );
});

app
  .whenReady()
  .then(async () => {
    // Window control for the Assistant (docs/SPEC.md, Assistant): the daemon asks on its stdout,
    // and the answer goes back on its stdin. Set once the windows exist; until then, and for a
    // line that is not a request, nothing is answered and the daemon says the window is not there.
    let windowControl: WindowControl | null = null;
    // Electron main's events for the detailed trace (main-trace.ts), once the daemon is up.
    let mainTrace: MainTrace | null = null;
    // Connected apps (#691): their keys in protected storage, and, for acting alone, which
    // digits real keys typed. Those count only in the board's own window; its page says when the field has the focus.
    let board: BrowserWindow | null = null;
    let appNote: Notification | null = null;
    const realKeys = createKeyWatch(
      () => board !== null && BrowserWindow.getFocusedWindow() === board,
    );
    const realPresses = createPressWatch();
    const appHost = createAppHost({
      file: path.join(app.getPath('userData'), 'app-keys.json'),
      protector: safeStorage,
      keys: realKeys,
      show: (flight) => {
        if (!board || board.isDestroyed()) return;
        showWindow(board);
        // Never as a click on a toast does: that marks the flight as seen and puts the keyboard
        // in its terminal, where the next key could answer Claude's own prompt.
        board.webContents.send('fd:point-out-flight', flight);
      },
      presses: realPresses,
      programOf,
      debugged: () =>
        inspector.url() !== undefined ||
        app.commandLine.hasSwitch('remote-debugging-port') ||
        app.commandLine.hasSwitch('remote-debugging-pipe'),
      tell: (text) => {
        // One at a time, and never in a run that keeps off the user's screen.
        appNote?.close();
        // The board shows it itself; a pop-out does not.
        if (background || (board && !board.isDestroyed() && board.isFocused())) return;
        appNote = new Notification({ title: 'FlightDirector', body: text, silent: true });
        appNote.on('click', () => {
          if (board && !board.isDestroyed()) showWindow(board);
        });
        appNote.show();
      },
    });
    const onDaemonRequest = (line: string, answer: (line: string) => void) => {
      void appHost(line).then((reply) => {
        if (reply !== null) answer(reply);
      });
      let request: ReturnType<typeof WindowRequest.safeParse>;
      try {
        request = WindowRequest.safeParse(JSON.parse(line));
      } catch {
        return;
      }
      if (!request.success || !windowControl) return;
      const asked = request.data;
      void windowControl.handle(asked).then((result) => {
        mainTrace?.event('window', asked.tool, { request: String(asked.id) }, { ok: result.ok });
        answer(JSON.stringify(result));
      });
    };
    let daemon = await startDaemon(log, onDaemonRequest);
    // A connected app is told whether FlightDirector is in front. A window that loses the focus to
    // another of ours says so before that one has it, so this looks a moment later.
    let front = false;
    const tellFront = () => {
      if (!daemon.child.stdin.writable) return;
      daemon.child.stdin.write(`${JSON.stringify({ type: 'front', front })}\n`);
    };
    const lookFront = () =>
      setTimeout(() => {
        const now = BrowserWindow.getFocusedWindow() !== null;
        if (now === front) return;
        front = now;
        tellFront();
      }, 50);
    app.on('browser-window-focus', lookFront);
    app.on('browser-window-blur', lookFront);
    // Updated in place when the daemon is restarted; the renderer reads it on every load.
    const connection: DaemonConnection = {
      port: daemon.ready.port,
      token: daemon.ready.token,
      devCwds: parseDevCwds(process.env.FD_DEV_CWD, process.cwd(), app.isPackaged),
    };
    mainTrace = new MainTrace(traceSender(connection));
    mainTrace.event('daemon', 'ready', {}, { port: connection.port, version: app.getVersion() });
    setInterval(
      () => mainTrace?.event(HEALTH, 'app', {}, appMemory(app.getAppMetrics())),
      HEALTH_EVERY_MS,
    ).unref();
    mainErrors.connect(errorsSender(connection));
    // The token unlocks every flight, so only the app's own windows (the board and pop-outs, which
    // never navigate away from the UI) get it, and never a frame inside them.
    ipcMain.handle('fd:connection', (event) =>
      mayGetConnection(event, BrowserWindow.fromWebContents(event.sender) !== null)
        ? connection
        : null,
    );

    // Quit ends this process, and closing the daemon's stdin makes it stop every flight. That
    // also happens if this process dies. Quit waits for the daemon to exit, a few seconds at most,
    // and ends it if it has not (#617).
    let daemonStopped = false;
    let updating = false;
    app.on('will-quit', (event) => {
      if (daemonStopped) return;
      event.preventDefault();
      // Connected apps are told why it goes, which the daemon cannot see.
      const stopping = { type: 'stopping', why: updating ? 'update' : 'quit' };
      if (daemon.child.stdin.writable) daemon.child.stdin.write(`${JSON.stringify(stopping)}\n`);
      void stopDaemon(daemon.child)
        .then((ended) => {
          if (ended) log.write('main: the daemon did not stop in time at Quit, so it was ended\n');
        })
        .catch(() => {})
        .finally(() => {
          daemonStopped = true;
          app.quit();
        });
    });

    installMenu();
    installPermissions();
    // The board and pop-outs reopen where they were, if that is still on a display.
    const stateFile = path.join(app.getPath('userData'), 'window-state.json');
    const windowState = readWindowState(stateFile);
    const workAreas = () => screen.getAllDisplays().map((d) => d.workArea);
    const boardBounds = onScreen(windowState.board?.bounds, workAreas());
    const win = createWindow('', boardBounds);
    board = win;
    // A board page that could not load, or stopped responding, in daemon.log (#463).
    watchWindow(win.webContents, 'board', (text) => log.write(text));
    // Each message the board sends main (not the answers it waits on), by channel only.
    win.webContents.on('ipc-message', (_event, channel) => mainTrace?.event('ipc', channel));
    if (boardBounds && windowState.board?.maximized && !background) win.maximize();
    let boardTimer: ReturnType<typeof setTimeout> | undefined;
    const rememberBoard = () => {
      clearTimeout(boardTimer);
      boardTimer = setTimeout(() => {
        // Quit can destroy the window before this runs, and a destroyed window throws.
        if (win.isDestroyed()) return;
        windowState.board = { bounds: win.getNormalBounds(), maximized: win.isMaximized() };
        writeWindowState(stateFile, windowState);
      }, 500);
    };
    win.on('resize', rememberBoard);
    win.on('move', rememberBoard);
    win.on('maximize', rememberBoard);
    win.on('unmaximize', rememberBoard);
    // The folder for a new flight, asked for by the board only. Only the path the user picked
    // goes back to the renderer.
    ipcMain.handle('fd:pick-folder', async (event, purpose: unknown) => {
      if (!fromWindow(event, win.webContents)) return null;
      const title =
        purpose === 'package'
          ? 'Save the package in...'
          : purpose === 'moved'
            ? 'Put the project in...'
            : purpose === 'back'
              ? 'Bring the work back into...'
              : 'Start a flight in...';
      const options = { title, properties: ['openDirectory' as const] };
      const result = await dialog.showOpenDialog(win, options);
      return result.canceled ? null : (result.filePaths[0] ?? null);
    });
    // A project packed on another computer (#688): only its path goes back, the daemon reads it.
    ipcMain.handle('fd:pick-package', async (event) => {
      if (!fromWindow(event, win.webContents)) return null;
      const result = await dialog.showOpenDialog(win, {
        title: 'Open a moved project',
        filters: [{ name: 'Moved project', extensions: ['zip'] }],
        properties: ['openFile'],
      });
      return result.canceled ? null : (result.filePaths[0] ?? null);
    });
    // Folders for a launch: several at once. Only the picked paths go back to the renderer.
    ipcMain.handle('fd:pick-folders', async (event) => {
      if (!fromWindow(event, win.webContents)) return [];
      const options = {
        title: 'Add folders to the launch',
        properties: ['openDirectory' as const, 'multiSelections' as const],
      };
      const result = await dialog.showOpenDialog(win, options);
      return result.canceled ? [] : result.filePaths;
    });

    // Close hides the window; flights keep running. Only Quit stops them (docs/SPEC.md, Lifecycle).
    // Never quit just because no window is open; app.quit() still quits.
    app.on('window-all-closed', () => {});
    // While the board is hidden its tiles detach, so the renderer stops parsing every flight's
    // output; shown again, they reattach from the daemon's snapshot.
    win.on('hide', () => win.webContents.send('fd:board-hidden', true));
    win.on('show', () => win.webContents.send('fd:board-hidden', false));
    let quitting = false;
    let toldAboutTray = false;
    win.on('close', (event) => {
      if (quitting) return;
      event.preventDefault();
      win.hide();
      if (!toldAboutTray) {
        toldAboutTray = true;
        tray.note(
          'FlightDirector is still running',
          'Your flights keep going. Quit from the tray icon menu.',
        );
      }
    });

    // File tabs with unsaved edits, as the board reports them: Quit, Update, and a daemon restart
    // close the board and would drop those edits.
    let unsaved = 0;
    ipcMain.on('fd:unsaved', (event, raw: unknown) => {
      if (!fromWindow(event, win.webContents)) return;
      const n = unsavedCount(raw);
      if (n !== null) unsaved = n;
    });
    const unsavedNote = () => (unsaved > 0 ? `\n\nUnsaved changes in the editor are lost.` : '');

    // A board whose renderer crashed is a blank window with the flights still running behind it.
    // Reload it: it reconnects and reattaches from the daemon's state. Its unsaved edits are gone.
    const crashReloads: number[] = [];
    win.webContents.on('render-process-gone', (_event, details) => {
      if (quitting || win.isDestroyed()) return;
      const now = Date.now();
      const reload = shouldReloadAfterCrash(details.reason, crashReloads, now);
      log.write(
        `board renderer gone (${details.reason}, exit code ${details.exitCode}); ${reload ? 'reloading' : 'not reloading'}\n`,
      );
      if (!reload) {
        // Crashed again and again: say so, rather than leave a blank window (#619).
        if (details.reason === 'clean-exit') return;
        void dialog
          .showMessageBox(win, {
            type: 'error',
            title: 'FlightDirector',
            message: 'The board crashed repeatedly.',
            detail: `${details.reason}, exit code ${details.exitCode}. Your flights keep running. daemon.log in the logs folder (${path.join(app.getPath('userData'), 'logs')}) has more.`,
            buttons: ['Reload', 'Quit'],
            defaultId: 0,
            cancelId: 0,
          })
          .then(({ response }) => {
            if (win.isDestroyed() || quitting) return;
            if (response === 1) {
              // The app's own Quit: it asks as any Quit does, and sets quitting, without which the
              // board's close handler would cancel the quit and hide it.
              void requestQuit();
              return;
            }
            crashReloads.length = 0;
            unsaved = 0;
            win.reload();
          });
        return;
      }
      crashReloads.push(now);
      unsaved = 0;
      win.reload();
    });

    let asking = false;
    /**
     * True unless a flight is working or a file has unsaved edits and the user cancels. `action`
     * names the button.
     */
    const confirmStop = async (action: string, detail: string): Promise<boolean> => {
      const flights = await daemonFlights(connection);
      // No list from the daemon: ask rather than stop flights it could not see.
      const working = flights ? flights.filter((f) => f.status === 'working').length : null;
      const message = stopQuestion(working, unsaved);
      if (!message) return true;
      // Quit from the tray can come while the board is hidden, and a dialog on a hidden window
      // may never be seen. Show the board first, as the daemon restart dialog does.
      showWindow(win);
      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        buttons: [action, 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        title: 'FlightDirector',
        message,
        detail: `${detail}${unsavedNote()}`,
      });
      return response === 0;
    };
    const requestQuit = async () => {
      if (asking) return;
      asking = true;
      try {
        if (
          !(await confirmStop(
            'Quit',
            'Quitting stops every flight. You can resume them the next time you start.',
          ))
        ) {
          return;
        }
        await flushCloses();
        quitting = true;
        app.quit();
      } finally {
        asking = false;
      }
    };
    // The board sends the closes still waiting on Undo, so a flight closed just before Quit is
    // not offered for resume. Up to two seconds: a page that does not answer does not hold Quit.
    const flushCloses = () =>
      new Promise<void>((resolve) => {
        if (win.isDestroyed()) {
          resolve();
          return;
        }
        const finish = () => {
          clearTimeout(timer);
          ipcMain.off('fd:closes-flushed', answered);
          resolve();
        };
        const answered = (event: Electron.IpcMainEvent) => {
          if (fromWindow(event, win.webContents)) finish();
        };
        const timer = setTimeout(finish, 2000);
        ipcMain.on('fd:closes-flushed', answered);
        win.webContents.send('fd:flush-closes');
      });
    // Links out from the page. Only GitHub https URLs, plus the one fixed donation link matched
    // exactly, so a page can never make the app open an arbitrary program, file, or site.
    // From the main frame of any of the app's own windows: a pop-out tile has GitHub links too.
    ipcMain.on('fd:open-external', (event, raw: unknown) => {
      if (!mayGetConnection(event, BrowserWindow.fromWebContents(event.sender) !== null)) return;
      const url = allowedExternalUrl(raw);
      if (url) void shell.openExternal(url);
    });
    ipcMain.on('fd:quit', (event) => {
      if (!fromWindow(event, win.webContents)) return;
      // Never while the Assistant is using the window: Quit is the user's alone. Their own key
      // or click stops it first (the page says so before it asks to quit), so theirs still works.
      if (!windowControl?.driving()) void requestQuit();
    });
    // The logs folder, from Settings. Main builds the path; the page never sends one.
    ipcMain.on('fd:open-logs', (event) => {
      if (fromWindow(event, win.webContents)) void shell.openPath(path.dirname(log.file));
    });
    // The licence or the third-party notices, from Settings, About (open-actions.ts). Resolves to
    // whether it opened.
    const opener = { stat, openPath: (p: string) => shell.openPath(p) };
    ipcMain.handle('fd:open-legal', (event, raw: unknown) =>
      fromWindow(event, win.webContents) ? openLegal(raw, app.getAppPath(), opener) : false,
    );
    // A flight's folder in Explorer. The page sends a flight id, never a path: main opens only
    // the folder the daemon reports for that flight (open-actions.ts).
    ipcMain.on('fd:open-flight-folder', (event, raw: unknown) => {
      if (!fromWindow(event, win.webContents)) return;
      void openFlightFolder(raw, () => daemonFlights(connection), opener);
    });
    // The same folder in VS Code (#333): its Code.exe, found once, with the folder as its only
    // argument and no shell. The page learns only whether VS Code is there.
    const vsCode = findVsCode(process.env, (file) =>
      stat(file).then(
        (s) => s.isFile(),
        () => false,
      ),
    );
    ipcMain.handle('fd:has-editor', async (event) =>
      fromWindow(event, win.webContents) ? (await vsCode) !== null : false,
    );
    ipcMain.on('fd:open-in-editor', async (event, raw: unknown) => {
      if (!fromWindow(event, win.webContents)) return;
      const exe = await vsCode;
      const folder = exe ? await flightFolder(raw, () => daemonFlights(connection), opener) : null;
      if (!exe || !folder) return;
      spawn(exe, [folder], { detached: true, stdio: 'ignore', env: editorEnv(process.env) })
        .on('error', (err) => log.write(mainErrorLine('could not start VS Code', err)))
        .unref();
    });

    // Tailscale Serve for device access (tailscale.ts): the board's Settings asks for its state, or
    // to turn the phone port on or off. The page sends only that choice; the port is the daemon's.
    const tailscale = findTailscale(process.env, (file) =>
      stat(file).then(
        (s) => s.isFile(),
        () => false,
      ),
    );
    ipcMain.handle('fd:phone-serve-status', async (event) =>
      fromWindow(event, win.webContents)
        ? phoneServe(await tailscale, await daemonPhonePort(connection), null)
        : null,
    );
    // Never while the Assistant is using the window (#482): device access is the user's alone.
    ipcMain.handle('fd:phone-serve', async (event, raw: unknown) =>
      fromWindow(event, win.webContents) && typeof raw === 'boolean' && !windowControl?.driving()
        ? phoneServe(await tailscale, await daemonPhonePort(connection), raw ? 'on' : 'off').then(
            (status) => {
              if (status.error) {
                log.write(
                  mainErrorLine(`tailscale serve ${raw ? 'on' : 'off'} failed`, status.error),
                );
              }
              mainTrace?.event(
                'tailscale',
                raw ? 'serve on' : 'serve off',
                {},
                {
                  serving: status.serving,
                  error: status.error,
                },
              );
              return status;
            },
          )
        : null,
    );

    const tray = createTray(win, () => void requestQuit());
    registerHotkeys(win);
    startHouston(win, tray);
    const popouts = startPopouts(
      win,
      {
        bounds: () => onScreen(windowState.popout, workAreas()),
        remember: (bounds) => {
          windowState.popout = bounds;
          writeWindowState(stateFile, windowState);
        },
      },
      (text) => log.write(text),
    );
    const updates = startUpdates(
      win,
      async () => {
        if (asking) return false;
        asking = true;
        try {
          return await confirmStop(
            'Update',
            'Updating restarts FlightDirector and stops every flight. They are offered for resume when it reopens.',
          );
        } finally {
          asking = false;
        }
      },
      // Only once the installer is running, so a failed install leaves Close hiding the window.
      // The closes still waiting on Undo go first, as for Quit, or they come back as resume
      // offers in the updated app (#350).
      async () => {
        await flushCloses();
        updating = true;
        quitting = true;
        app.quit();
      },
      () => windowControl?.driving() ?? false,
      (text) => log.write(text),
    );
    // The app's own windows, and nothing else on the desktop: the board, and each pop-out.
    const appWindows = () => {
      const all = new Map<string, BrowserWindow>([['board', win]]);
      for (const [flightId, popout] of popouts.windows()) all.set(`popout:${flightId}`, popout);
      return all;
    };
    const pageOf = (target: BrowserWindow): Page => ({
      capture: async (maxWidth) => {
        const image = await target.webContents.capturePage();
        const [width = 1, height = 1] = target.getContentSize();
        // At the page's own size in CSS pixels, so a point in the picture is a point in the page.
        const shown = Math.min(width, maxWidth);
        return { png: image.resize({ width: shown }).toPNG(), width, height, scale: width / shown };
      },
      ask: (expression) => target.webContents.executeJavaScript(expression),
      visible: () => target.isVisible() && !target.isMinimized(),
      input: (event) => target.webContents.sendInputEvent(event as never),
    });
    windowControl = createWindowControl({
      pages: () =>
        new Map(
          [...appWindows()]
            .filter(([, w]) => !w.isDestroyed())
            .map(([name, w]) => [name, pageOf(w)] as const),
        ),
      update: () => updates.status(),
      // The banner "Assistant is using the app", in every window of the app.
      onDriving: (on) => {
        for (const w of appWindows().values()) {
          if (!w.isDestroyed()) w.webContents.send('fd:assistant-driving', on);
        }
      },
    });
    // The user used the mouse or keyboard while the Assistant drove, or pressed Stop on the
    // banner: its window input stands down. Only from one of the app's own windows.
    ipcMain.on('fd:assistant-interrupted', (event) => {
      if (!mayGetConnection(event, BrowserWindow.fromWebContents(event.sender) !== null)) return;
      windowControl?.interrupted();
    });

    // Supervisor: the daemon should only stop when we quit. If it exits on its own, its flights
    // stopped with it; say so and offer a fresh daemon, which offers to resume them. 'close'
    // rather than 'exit', so its last stderr is in the log before the dialog shows it.
    // How the last daemon ended, for the restarted one's diagnostics report (#470).
    let previousRun: string | undefined;
    const supervise = (watched: typeof daemon) => {
      watched.child.once('close', () => {
        realKeys.stop();
        realPresses.stop();
      });
      watched.child.once('close', (code: number | null) =>
        onDaemonClosed({
          quitting: () => quitting,
          askRestart: async () => {
            log.write(`daemon exited unexpectedly (code ${code})\n`);
            mainTrace?.event('daemon', 'exited unexpectedly', {}, { code });
            previousRun = `at ${new Date().toISOString()} with code ${code}; its last lines:\n${log.tail(8)}`;
            showWindow(win);
            // Windows may keep the dialog from taking focus; flash the taskbar button instead.
            win.flashFrame(true);
            const { response } = await dialog.showMessageBox(win, {
              type: 'error',
              buttons: ['Restart', 'Quit'],
              defaultId: 0,
              cancelId: 1,
              title: 'FlightDirector',
              ...stopped(path.dirname(log.file), unsaved > 0),
            });
            win.flashFrame(false);
            return response === 0;
          },
          start: () => startDaemon(log, onDaemonRequest, previousRun),
          use: (next) => {
            daemon = next;
            connection.port = next.ready.port;
            connection.token = next.ready.token;
            tellFront();
            mainTrace?.event('daemon', 'restarted', {}, { port: next.ready.port });
          },
          rearm: supervise,
          reload: () => {
            popouts.closeAll();
            win.reload();
          },
          failed: (err) => {
            log.write(mainErrorLine('could not restart the daemon', err));
            dialog.showErrorBox(
              'FlightDirector could not restart',
              restartFailure(err, path.dirname(log.file)),
            );
          },
          quit: () => {
            quitting = true;
            app.quit();
          },
        }),
      );
    };
    supervise(daemon);

    // A second launch (double-clicking the launcher again) shows this window instead.
    app.on('second-instance', () => showWindow(win));
  })
  .catch((err: unknown) => {
    log.write(mainErrorLine('could not start', err));
    dialog.showErrorBox(
      'FlightDirector could not start',
      startFailure(err, path.dirname(log.file)),
    );
    // Not app.quit(): if the board window already exists, its close handler would hide it
    // instead, and the app would stay running with no window and no tray. Exiting also closes
    // the daemon's stdin, which stops it.
    app.exit(1);
  });
