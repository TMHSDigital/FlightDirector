import path from 'node:path';
import { HoustonState, REMIND_BEFORE_MS } from '@fd/shared';
import { type BrowserWindow, ipcMain, Menu, Notification, nativeImage, Tray } from 'electron';
import { fromWindow } from './checks.js';
import {
  circleBitmap,
  flightToast,
  missionToast,
  newlyBlocked,
  staleToasts,
  type TrayFlightItem,
  trayFlightItems,
  traySummary,
} from './houston.js';
import { assets, showWindow } from './windows.js';

const RED = [241, 76, 76] as const;

/** The taskbar overlay badge (Windows 11 may draw it in the accent color anyway). */
function redDot(size = 16) {
  return nativeImage.createFromBitmap(circleBitmap(size, RED), { width: size, height: size });
}

/** The tray icon, normal or with the red "needs you" badge; the @2x file is picked on high DPI. */
function trayImage(alert: boolean) {
  return nativeImage.createFromPath(path.join(assets, alert ? 'tray-alert.png' : 'tray.png'));
}

export interface AppTray {
  /**
   * Show a one-line summary in the tooltip and menu, a menu item per flight that needs the user
   * or finished, and the red dot while anything is blocked.
   */
  update(summary: string, blocked: boolean, flights: TrayFlightItem[]): void;
  /** Show a one-time note from the tray icon. */
  note(title: string, content: string): void;
}

/**
 * The tray icon: click to show the window; its menu shows the counts, the flights that need the
 * user or finished (click one to focus it), the window, and Quit.
 */
export function createTray(win: BrowserWindow, requestQuit: () => void): AppTray {
  const tray = new Tray(trayImage(false));
  tray.on('click', () => showWindow(win));
  const focusFlight = (id: string) => {
    showWindow(win);
    win.webContents.send('fd:focus-flight', id);
  };
  const update = (summary: string, blocked: boolean, flights: TrayFlightItem[]) => {
    tray.setImage(trayImage(blocked));
    tray.setToolTip(`FlightDirector: ${summary}`);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: summary, enabled: false },
        ...flights.map(({ id, label }) =>
          id === null ? { label, enabled: false } : { label, click: () => focusFlight(id) },
        ),
        { type: 'separator' },
        { label: 'Show FlightDirector', click: () => showWindow(win) },
        { label: 'Quit FlightDirector', click: requestQuit },
      ]),
    );
  };
  update(traySummary(0, 0), false, []);
  return { update, note: (title, content) => tray.displayBalloon({ title, content }) };
}

/**
 * Houston: a toast when a flight newly needs the user (unless the window has focus, where the
 * badge is already in view), a red overlay on the taskbar button, and a red tray dot while any
 * flight needs the user. A flight that crashes gets one plain toast and no badge. Clicking a toast
 * focuses that flight.
 */
export function startHouston(win: BrowserWindow, tray: AppTray): void {
  let blocked = new Set<string>();
  // Blocked flights already reminded that their card is about to close (#349).
  let reminded = new Set<string>();
  let crashed = new Set<string>();
  let finished = new Set<string>();
  let missionNews = new Set<string>();
  // The last sign-in news toasted (docs/SPEC.md, Signing in), and its toast.
  let signInKey: string | null = null;
  let signInNote: Notification | null = null;
  let usageKey: string | null = null;
  let usageNote: Notification | null = null;
  // Held so click handlers stay alive, and closed once the flight no longer needs the user (or
  // the mission no longer has that news). Keyed by flightToast or missionToast.
  const toasts = new Map<string, Notification>();

  const toast = (key: string, flightId: string, title: string, body: string) => {
    const note = new Notification({ title, body });
    note.on('click', () => {
      showWindow(win);
      win.webContents.send('fd:focus-flight', flightId);
    });
    note.show();
    // A flight that goes from needing the user to finished gets a new toast in place of the old.
    toasts.get(key)?.close();
    toasts.set(key, note);
  };
  const flightNews = (id: string, title: string, body: string) =>
    toast(flightToast(id), id, title, body);

  ipcMain.on('fd:houston', (event, raw: unknown) => {
    if (!fromWindow(event, win.webContents)) return;
    const parsed = HoustonState.safeParse(raw);
    if (!parsed.success) return;
    const now = parsed.data.blocked;
    const nowCrashed = parsed.data.crashed;
    const nowDone = parsed.data.done;
    // News that is told once each: a mission's, and a pull request whose checks failed (#643).
    const nowNews = [
      ...parsed.data.missions.map((m) => ({ ...m, flightId: m.directorId })),
      ...parsed.data.prs,
      ...parsed.data.lapsed,
    ];

    if (!win.isFocused() && Notification.isSupported()) {
      for (const flight of newlyBlocked(blocked, now)) {
        flightNews(
          flight.id,
          `${flight.name} needs you`,
          flight.notice ?? 'Claude is waiting for you.',
        );
      }
      // A card about to close and still unanswered: one more toast, in place of the first.
      for (const flight of newlyBlocked(
        reminded,
        now.filter((f) => f.remind),
      )) {
        flightNews(
          flight.id,
          `${flight.name} still needs you`,
          `Its card closes in about ${Math.round(REMIND_BEFORE_MS / 60_000)} minutes; after that only its tile can answer.`,
        );
      }
      for (const flight of newlyBlocked(crashed, nowCrashed)) {
        flightNews(
          flight.id,
          `${flight.name} stopped unexpectedly`,
          `Claude exited with code ${flight.exitCode}.`,
        );
      }
      // A mission's plan waiting for approval, or its landing, or failed checks: one plain toast each.
      for (const news of nowNews) {
        if (missionNews.has(news.key)) continue;
        toast(missionToast(news.key), news.flightId, news.title, news.body);
      }
      // A turn that ended on an API error (a usage limit) always, since the flight waits until
      // the user acts; a finished run only when opted in (Settings). Never red.
      for (const flight of newlyBlocked(finished, nowDone)) {
        if (flight.turnError) {
          flightNews(flight.id, `${flight.name} stopped on an API error`, flight.turnError);
        } else if (parsed.data.toastDone) {
          flightNews(
            flight.id,
            `${flight.name} finished`,
            flight.summary ?? 'Claude finished its turn.',
          );
        }
      }
      // Claude Code's sign-in ending soon, or ended while flights run: one plain toast per key.
      const news = parsed.data.signIn;
      if (news && news.key !== signInKey) {
        signInNote?.close();
        signInNote = new Notification({ title: news.title, body: news.body });
        signInNote.on('click', () => showWindow(win));
        signInNote.show();
      }
      // A window of the plan's usage nearly used up (#640): one plain toast per window and reset.
      const usage = parsed.data.usage;
      if (usage && usage.key !== usageKey) {
        usageNote?.close();
        usageNote = new Notification({ title: usage.title, body: usage.body });
        usageNote.on('click', () => showWindow(win));
        usageNote.show();
      }
    }
    if (!parsed.data.signIn) {
      signInNote?.close();
      signInNote = null;
    }
    signInKey = parsed.data.signIn?.key ?? null;
    if (!parsed.data.usage) {
      usageNote?.close();
      usageNote = null;
    }
    usageKey = parsed.data.usage?.key ?? usageKey;
    const flightIds = [...now, ...nowCrashed, ...nowDone].map((f) => f.id);
    const newsKeys = nowNews.map((n) => n.key);
    for (const key of staleToasts(toasts.keys(), flightIds, newsKeys)) {
      toasts.get(key)?.close();
      toasts.delete(key);
    }
    blocked = new Set(now.map((f) => f.id));
    reminded = new Set(now.filter((f) => f.remind).map((f) => f.id));
    crashed = new Set(nowCrashed.map((f) => f.id));
    finished = new Set(nowDone.map((f) => f.id));
    missionNews = new Set(newsKeys);

    const count = now.length;
    const { done } = parsed.data;
    const summary = traySummary(parsed.data.active, count, done.length);
    win.setOverlayIcon(count > 0 ? redDot() : null, count > 0 ? summary : '');
    tray.update(summary, count > 0, trayFlightItems(now, done));
  });
}
