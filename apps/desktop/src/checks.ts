// Checks on values the page sends to Electron main. They do not import electron, so they can be
// unit tested.
import { DONATE_URL, LEGAL_FILES } from '@fd/shared';

/**
 * The URL to open in the user's browser, or null. Only https://github.com links, plus the one
 * fixed donation link matched exactly, so a page can never make the app open an arbitrary
 * program, file, or site.
 */
export function allowedExternalUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.href === DONATE_URL) return url.href;
  return url.protocol === 'https:' && url.hostname === 'github.com' ? url.href : null;
}

/**
 * The file name in the install folder for a legal file the page asks to open (Settings, About),
 * or null. The page names one of two fixed files, never a path.
 */
export function legalFileName(raw: unknown): string | null {
  return raw === 'licence' || raw === 'notices' ? LEGAL_FILES[raw] : null;
}

/**
 * The opt-in data folder name for a dev build (FD_PROFILE=dev gives FlightDirector-dev), or null.
 * A separate folder means a separate single-instance lock, daemon, and data, so the dev app runs
 * beside the installed one. Never in the installed app, and only a short plain name.
 */
export function devProfileFolder(profile: string | undefined, isPackaged: boolean): string | null {
  if (isPackaged || !profile || !/^[a-z0-9-]{1,32}$/i.test(profile)) return null;
  return `FlightDirector-${profile}`;
}

/**
 * Whether the demo harness asked for its background mode (FD_DEMO_BACKGROUND=1): every window is
 * shown off the screens without being activated, so a scripted tour or `pnpm demo:shots` never
 * takes focus on the PC it runs on. Never in the installed app.
 */
export function demoBackground(value: string | undefined, isPackaged: boolean): boolean {
  return !isPackaged && value === '1';
}

/** The number of file tabs with unsaved edits, as the board reports it, or null if invalid. */
export function unsavedCount(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw < 10_000 ? raw : null;
}

/**
 * What to ask before Quit or Update stops the flights and closes the board, or null when nothing
 * would be lost: flights that are working, and file tabs with unsaved edits. `working` is null
 * when the daemon did not say: it asks then too, rather than stop flights it could not see.
 */
export function stopQuestion(working: number | null, unsaved: number): string | null {
  const flights =
    working === null
      ? 'FlightDirector could not tell whether flights are still working'
      : `${working} flight${working === 1 ? ' is' : 's are'} still working`;
  const files = `${unsaved} file${unsaved === 1 ? ' has' : 's have'} unsaved changes`;
  if (working === null) return unsaved > 0 ? `${flights}, and ${files}.` : `${flights}.`;
  if (working > 0 && unsaved > 0) return `${flights}, and ${files}.`;
  if (working > 0) return `${flights}.`;
  if (unsaved > 0) return `${files}.`;
  return null;
}

/** The parts of an Electron IPC event that say who sent it. */
export interface IpcSender {
  sender: { mainFrame: unknown };
  senderFrame: unknown;
}

/**
 * Whether a message comes from the page of the window whose webContents is `expected`, and from
 * its main frame, never another window or a frame inside it.
 */
export function fromWindow(event: IpcSender, expected: unknown): boolean {
  return event.sender === expected && event.senderFrame === event.sender.mainFrame;
}

/**
 * Whether a sender may have the daemon connection. The token unlocks every flight, so only the
 * main frame of one of the app's own windows (the board and pop-outs) gets it.
 */
export function mayGetConnection(event: IpcSender, isAppWindow: boolean): boolean {
  return isAppWindow && event.senderFrame === event.sender.mainFrame;
}

/** Whether a flight id from the page is safe to key a pop-out window and its URL by. */
export function isPopoutId(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[\w-]{1,64}$/.test(raw);
}

/** The most pop-out windows open at once. Each is a whole renderer process. */
export const MAX_POPOUTS = 12;

/** Whether one more pop-out may open when `open` already are. */
export function mayOpenPopout(open: number): boolean {
  return open < MAX_POPOUTS;
}

/** The most board reloads after a renderer crash within `CRASH_WINDOW_MS`. */
export const MAX_CRASH_RELOADS = 3;
export const CRASH_WINDOW_MS = 60_000;

/**
 * Whether to reload the board after its renderer process is gone. `reason` is Electron's
 * (`render-process-gone`); a clean exit is not a crash. `reloads` holds the times of earlier crash
 * reloads: a board that crashes again on every load is not reloaded forever.
 */
export function shouldReloadAfterCrash(reason: string, reloads: number[], now: number): boolean {
  if (reason === 'clean-exit') return false;
  return reloads.filter((t) => now - t < CRASH_WINDOW_MS).length < MAX_CRASH_RELOADS;
}

/**
 * The browser permissions the app's pages use, by Electron's names: reading the clipboard (paste
 * into a terminal) and writing text to it (copy from a terminal, Copy path, Copy diagnostics).
 * Toasts, links, and folders go through the preload, so the pages need nothing else.
 */
export const PAGE_PERMISSIONS: readonly string[] = ['clipboard-read', 'clipboard-sanitized-write'];

/** What a page's URL says about which page it is: the file, or the origin of a dev server. */
function pageOf(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'file:') return url.origin;
    // Windows paths: case does not matter, and the two sides may escape characters differently.
    return `file://${url.host}${decodeURIComponent(url.pathname)}`.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Whether a page may have a browser permission (Electron's session permission handlers). Only the
 * permissions in PAGE_PERMISSIONS, only for the app's own page (`appUrl`: the built UI's file, or
 * the dev server), and only its main frame. Everything else is denied: camera, microphone,
 * location, notifications, MIDI, devices, and whatever Chromium adds later.
 */
export function allowsPermission(
  permission: string,
  requestingUrl: string | undefined,
  details: { appUrl: string; isMainFrame: boolean },
): boolean {
  if (!PAGE_PERMISSIONS.includes(permission) || !details.isMainFrame) return false;
  const page = pageOf(requestingUrl);
  return page !== null && page === pageOf(details.appUrl);
}

/**
 * The dev server to load instead of the built UI (FD_UI_URL, set by pnpm dev), or null. Never in
 * the installed app, and only an http URL on this machine.
 */
export function devUiUrl(raw: string | undefined, packaged: boolean): string | null {
  if (packaged || !raw) return null;
  try {
    const url = new URL(raw);
    const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
    return url.protocol === 'http:' && local ? url.href : null;
  } catch {
    return null;
  }
}
