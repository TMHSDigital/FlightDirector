// Pure helpers for Houston (docs/SPEC.md, Notifications): which flights newly need the user, and
// the small taskbar overlay badge, drawn in code. The tray icons are files in assets/.

/**
 * Flights in `now` that were not in `before`: each gets one toast when it becomes blocked (or
 * crashes).
 */
export function newlyBlocked<T extends { id: string }>(
  before: ReadonlySet<string>,
  now: readonly T[],
) {
  return now.filter((f) => !before.has(f.id));
}

/** What a flight's toast and a mission's toast are held under, so neither replaces the other. */
export const flightToast = (flightId: string): string => `flight:${flightId}`;
export const missionToast = (newsKey: string): string => `mission:${newsKey}`;

/**
 * The held toasts to close: a flight's once it no longer needs the user, is no longer an unseen
 * crash, and is no longer finished; a mission's once its news is gone. A mission's toast does not
 * depend on its Director's status: the Director is usually still working when its plan arrives.
 */
export function staleToasts(
  held: Iterable<string>,
  flightIds: Iterable<string>,
  newsKeys: Iterable<string>,
): string[] {
  const live = new Set([...[...flightIds].map(flightToast), ...[...newsKeys].map(missionToast)]);
  return [...held].filter((key) => !live.has(key));
}

/** The tray's one-line summary, for example "3 flights, 1 needs you, 2 finished". */
export function traySummary(active: number, blocked: number, done = 0): string {
  const parts = [active === 0 ? 'No flights' : `${active} flight${active === 1 ? '' : 's'}`];
  if (blocked > 0) parts.push(`${blocked} need${blocked === 1 ? 's' : ''} you`);
  if (done > 0) parts.push(`${done} finished`);
  return parts.join(', ');
}

/** A tray menu item that focuses one flight, or with a null id the "and N more" line. */
export interface TrayFlightItem {
  id: string | null;
  label: string;
}

/** The most flights the tray menu lists, so Show and Quit stay on screen. */
export const TRAY_FLIGHTS_MAX = 10;

/**
 * The tray menu's flight items: the flights that need the user, then the finished ones, at most
 * TRAY_FLIGHTS_MAX, then a line counting the rest. An `&` in a name is doubled, since Windows
 * menus read a single one as a shortcut key marker.
 */
export function trayFlightItems(
  blocked: readonly { id: string; name: string }[],
  done: readonly { id: string; name: string }[],
): TrayFlightItem[] {
  const label = (name: string, what: string) => `${name.replaceAll('&', '&&')} ${what}`;
  const items: TrayFlightItem[] = [
    ...blocked.map((f) => ({ id: f.id, label: label(f.name, 'needs you') })),
    ...done.map((f) => ({ id: f.id, label: label(f.name, 'finished') })),
  ];
  const more = items.length - TRAY_FLIGHTS_MAX;
  if (more <= 0) return items;
  return [...items.slice(0, TRAY_FLIGHTS_MAX), { id: null, label: `and ${more} more` }];
}

/**
 * A filled circle as a BGRA bitmap (Electron's nativeImage.createFromBitmap format on Windows,
 * checked by round-tripping through toPNG), with a one-pixel soft edge. Pixels outside the
 * circle are transparent. Windows 11 may draw the taskbar overlay in its accent color anyway.
 */
export function circleBitmap(size: number, [r, g, b]: readonly [number, number, number]): Buffer {
  const bmp = Buffer.alloc(size * size * 4);
  const c = (size - 1) / 2;
  const radius = size / 2 - 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const coverage = Math.max(0, Math.min(1, radius + 0.5 - Math.hypot(x - c, y - c)));
      const i = (y * size + x) * 4;
      bmp[i] = b;
      bmp[i + 1] = g;
      bmp[i + 2] = r;
      bmp[i + 3] = Math.round(coverage * 255);
    }
  }
  return bmp;
}
