import { type BrowserWindow, dialog, ipcMain } from 'electron';
import { fromWindow, isPopoutId, MAX_POPOUTS, mayOpenPopout } from './checks.js';
import { mainErrorLine, watchWindow } from './main-errors.js';
import type { Rect } from './window-state.js';
import { createWindow, showWindow } from './windows.js';

/**
 * Pop-out windows: one flight each, for another monitor. The board learns which flights are
 * popped out, so it never shows one twice. Closing a pop-out returns its flight to the list.
 */
export function startPopouts(
  board: BrowserWindow,
  place: { bounds(): Rect | undefined; remember(bounds: Rect): void },
  /** daemon.log, for a pop-out that crashed, could not load, or stopped responding (#463). */
  log: (text: string) => void = () => {},
): { closeAll(): void; windows(): ReadonlyMap<string, BrowserWindow> } {
  const popouts = new Map<string, BrowserWindow>();
  const announce = () => {
    if (!board.isDestroyed()) board.webContents.send('fd:popouts', [...popouts.keys()]);
  };

  ipcMain.handle('fd:popout', (event, flightId: unknown, title: unknown) => {
    if (!fromWindow(event, board.webContents) || !isPopoutId(flightId)) return;
    const open = popouts.get(flightId);
    if (open) {
      showWindow(open);
      return;
    }
    // Each pop-out is a whole renderer process, so a page cannot open them without limit.
    if (!mayOpenPopout(popouts.size)) {
      void dialog.showMessageBox(board, {
        type: 'info',
        title: 'FlightDirector',
        message: `${MAX_POPOUTS} flights are already popped out.`,
        detail: 'Close a pop-out window to pop out another flight.',
      });
      return;
    }
    // Where the last pop-out was (another monitor, usually), else a default size.
    const win = createWindow(
      `popout=${encodeURIComponent(flightId)}`,
      place.bounds() ?? { width: 900, height: 600 },
    );
    win.on('close', () => place.remember(win.getNormalBounds()));
    // A pop-out whose renderer crashed is a blank window. Close it: its flight returns to the
    // board's list and can be popped out again. destroy(), since close() asks a page that is gone.
    win.webContents.on('render-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit') return;
      log(mainErrorLine(`a pop-out's renderer is gone (${details.reason}); closing it`));
      if (!win.isDestroyed()) win.destroy();
    });
    watchWindow(win.webContents, 'pop-out', log);
    if (typeof title === 'string') win.setTitle(`${title.slice(0, 200)} - FlightDirector`);
    popouts.set(flightId, win);
    win.on('closed', () => {
      popouts.delete(flightId);
      announce();
    });
    announce();
  });

  ipcMain.on('fd:focus-popout', (event, flightId: unknown) => {
    if (!fromWindow(event, board.webContents) || typeof flightId !== 'string') return;
    const win = popouts.get(flightId);
    if (win) showWindow(win);
  });

  // The board asks on load (for example after a reload), so it never misses an open pop-out.
  ipcMain.handle('fd:get-popouts', (event) =>
    fromWindow(event, board.webContents) ? [...popouts.keys()] : [],
  );

  return {
    // After a daemon restart their flights are gone (resumed flights get new ids).
    // The pop-outs that are open, by flight id, for the Assistant's window control.
    windows: () => popouts,
    closeAll: () => {
      for (const win of popouts.values()) win.close();
    },
  };
}
