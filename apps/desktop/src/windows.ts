import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, Menu, session } from 'electron';
import { allowsPermission, demoBackground, devUiUrl } from './checks.js';
import { uiDir } from './ui-dir.js';

/** This app's compiled code folder (dist), for the preload, the UI, and build-info.json. */
export const here = path.dirname(fileURLToPath(import.meta.url));

/** The icons drawn by scripts/make-icons.mjs, shipped beside dist in the app. */
export const assets = path.join(here, '..', 'assets');

/**
 * Replace Electron's default menu. Its accelerators (Ctrl+R reload, Ctrl+C/V/A edit roles, and
 * so on) fire before the page sees the key, so they would steal keys from the terminals. Only
 * dev builds get a menu, with reload and DevTools on keys a terminal does not need. The menu
 * bar stays hidden; its accelerators still work.
 */
export function installMenu(): void {
  if (app.isPackaged) {
    Menu.setApplicationMenu(null);
    return;
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'Dev',
        submenu: [
          { label: 'Reload', accelerator: 'Ctrl+Shift+R', role: 'reload' },
          { label: 'Toggle DevTools', accelerator: 'F12', role: 'toggleDevTools' },
        ],
      },
    ]),
  );
}

// The Vite dev server (pnpm dev). The installed app never loads anything but its built UI.
const devUrl = devUiUrl(process.env.FD_UI_URL, app.isPackaged);

/**
 * The built UI: beside the app in an installed build (packaging copies it to ui/), or in the
 * monorepo's apps/ui/dist when run from the repo (FlightDirector.cmd).
 */
function uiIndex(): string {
  return path.join(uiDir(), 'index.html');
}

/**
 * Deny every browser permission but the ones the UI uses (checks.ts), and those only to the app's
 * own page. Without handlers Electron grants them all. Every window (the board and the pop-outs)
 * is in the default session, so this covers them all. Call once the app is ready.
 */
export function installPermissions(): void {
  const appUrl = devUrl ?? pathToFileURL(uiIndex()).href;
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
    callback(
      allowsPermission(permission, details.requestingUrl, {
        appUrl,
        isMainFrame: details.isMainFrame,
      }),
    );
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission, origin, details) =>
    // A check may come with only the origin; the page it is for is then the window's own.
    allowsPermission(permission, details.requestingUrl ?? contents?.getURL() ?? origin, {
      appUrl,
      isMainFrame: details.isMainFrame,
    }),
  );
}

/** The demo harness's background mode (checks.ts, demoBackground): no window takes focus. */
export const background = demoBackground(process.env.FD_DEMO_BACKGROUND, app.isPackaged);
// Off every screen, Windows reports the window as covered, and Chromium stops drawing a covered
// window: its terminals then paint nothing, and pnpm e2e reads empty tiles. Set before the app is
// ready, so the window is drawn as if it were in front.
if (background) {
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
}

/** The board window's smallest size (#672): the sidebar, a side panel, and a usable centre. */
export const BOARD_MIN_WIDTH = 960;
export const BOARD_MIN_HEIGHT = 600;

/**
 * A window running the UI, sandboxed, with no navigation or new windows. `hash` selects a mode:
 * empty for the board, "popout=<flightId>" for one flight in its own window.
 */
export function createWindow(
  hash = '',
  bounds: { width: number; height: number; x?: number; y?: number } = { width: 1200, height: 800 },
): BrowserWindow {
  const win = new BrowserWindow({
    ...bounds,
    // The board, not a pop-out: narrower, its centre is squeezed to a sliver (#672).
    ...(hash === '' ? { minWidth: BOARD_MIN_WIDTH, minHeight: BOARD_MIN_HEIGHT } : {}),
    // Off every screen, and shown below without being activated.
    ...(background ? { x: -20_000, y: -20_000, show: false } : {}),
    backgroundColor: '#1e1e1e',
    title: 'FlightDirector',
    icon: path.join(assets, 'icon.ico'),
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  if (background) win.showInactive();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());

  if (devUrl) void win.loadURL(hash ? `${devUrl}#${hash}` : devUrl);
  else void win.loadFile(uiIndex(), { hash });
  return win;
}

/** Bring a window to the front, restoring it if minimized. */
export function showWindow(win: BrowserWindow): void {
  // The demo harness in the background: shown, never brought to the front.
  if (background) {
    win.showInactive();
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
