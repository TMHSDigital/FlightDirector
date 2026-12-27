// The phone page (docs/SPEC.md, Device access): this same build, served to a paired phone by the
// daemon's phone listener. There is no Electron here, so no preload: this module stands in for
// `window.fd` with what a phone can do (nothing of the PC's: no folder pickers, pop-outs, hotkeys,
// updates, or quitting), and keeps the phone's own token. Import it before anything that uses
// `window.fd`.
import { PhonePairResponse } from '@fd/shared';
import type { FdApi } from '../../desktop/src/preload-api';
import { unexplained } from './httpError';

/** Whether this page was served by the phone listener, which marks its copy of the page. */
export const onPhone =
  typeof document !== 'undefined' && document.querySelector('meta[name="fd-phone"]') !== null;

const TOKEN_KEY = 'fd-phone-token';

export function phoneToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

/** Drop this phone's token: it was removed at the PC, or never finished pairing. */
export function forgetPhone(): void {
  try {
    window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Storage that cannot be written holds no token either.
  }
}

/** The pairing code in the address the QR code holds (`#pair=<code>`), or null. */
export function pairingCode(hash: string): string | null {
  return /^#pair=([0-9a-f]{32})$/.exec(hash)?.[1] ?? null;
}

/** A code as Settings shows it, to read and type. */
export const inFours = (code: string): string => code.match(/.{4}/g)?.join(' ') ?? code;

/**
 * The code as the user types it (#689): in groups, in any case, with spaces or dashes, or as the
 * whole address. Null until it is a whole code.
 */
export function typedCode(text: string): string | null {
  const code = (text.split('#pair=').at(-1) ?? '').replace(/[\s-]/g, '').toLowerCase();
  return /^[0-9a-f]{32}$/.test(code) ? code : null;
}

/** A name to offer for this device, from what its browser says it is. */
export function guessPhoneName(userAgent: string, touches = 0): string {
  if (/iPhone/.test(userAgent)) return 'iPhone';
  // An iPad asks for desktop sites as a Mac does; no Mac has a touch screen.
  if (/iPad/.test(userAgent) || (/Macintosh/.test(userAgent) && touches > 1)) return 'iPad';
  if (/Android/.test(userAgent))
    return /Mobile/.test(userAgent) ? 'Android phone' : 'Android tablet';
  if (/Windows/.test(userAgent)) return 'Windows PC';
  if (/Macintosh/.test(userAgent)) return 'Mac';
  if (/CrOS/.test(userAgent)) return 'Chromebook';
  if (/Linux/.test(userAgent)) return 'Linux PC';
  return 'Device';
}

/**
 * Trade the pairing code for this phone's token. The request stays open until the user confirms
 * the phone at the PC (or two minutes pass), then the token is kept in this browser's storage.
 */
export async function pairPhone(code: string, name: string): Promise<void> {
  const res = await fetch('/phone/pair', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, name }),
  });
  const json: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = (json as { error?: unknown }).error;
    throw new Error(typeof error === 'string' ? error : unexplained(res.status));
  }
  window.localStorage.setItem(TOKEN_KEY, PhonePairResponse.parse(json).token);
}

const never = () => () => {};

/** `window.fd` on a phone: the connection, GitHub links, and nothing of the PC's. */
const phoneFd: FdApi = {
  getConnection: async () => ({
    port: Number(window.location.port) || 443,
    token: phoneToken() ?? '',
    devCwds: [],
    origin: window.location.origin,
  }),
  getUpdateStatus: async () => null,
  installUpdate: async () => null,
  onUpdateStatus: never,
  popout: async () => false,
  focusPopout: () => {},
  getPopouts: async () => [],
  onPopouts: never,
  pickFolder: async () => null,
  pickFolders: async () => [],
  pickPackage: async () => null,
  setHouston: () => {},
  setUnsaved: () => {},
  openExternal: (url) => {
    if (url.startsWith('https://github.com/')) window.open(url, '_blank', 'noopener,noreferrer');
  },
  openLegal: async () => false,
  setGlobalHotkeys: async () => [],
  quit: () => {},
  openLogs: () => {},
  openFlightFolder: () => {},
  pathForFile: () => '',
  phoneServeStatus: async () => null,
  phoneServe: async () => null,
  hasEditor: async () => false,
  openInEditor: () => {},
  onFocusFlight: never,
  onPointOutFlight: never,
  onNextFlight: never,
  onAssistantDriving: never,
  assistantInterrupted: () => {},
  onAssistant: never,
  onFlushCloses: never,
  onBoardHidden: never,
  onPcAwake: never,
};

/**
 * Keep the page as tall as what shows of it. A phone's keyboard covers the foot of the page
 * without making it shorter, so the height comes from the visual viewport, and while the keyboard
 * is up the bar at the foot gives its room to what is being typed.
 */
function followViewport(): void {
  const root = document.documentElement;
  const view = window.visualViewport;
  if (!view) return;
  const apply = () => {
    root.style.setProperty('--phone-h', `${Math.round(view.height)}px`);
    root.classList.toggle('phone-typing', window.innerHeight - view.height > 120);
  };
  apply();
  view.addEventListener('resize', apply);
}

if (onPhone) {
  (window as { fd: FdApi }).fd = phoneFd;
  document.documentElement.classList.add('phone');
  followViewport();
}
