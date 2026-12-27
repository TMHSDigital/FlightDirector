// Keeps a window's connection to the daemon (#720): when the PC sleeps Chromium closes the
// socket, and a board left disconnected raises no toast, tray alert, or card. So a lost connection
// is opened again by itself, at once when the PC wakes or the window shows again.

/** How long to wait before each try, the last for every one after it. */
export const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10_000, 30_000];

export interface KeptConnection {
  /** The socket closed: open it again after a wait that grows with each try. */
  lost(): void;
  /** The socket is open. */
  opened(): void;
  dispose(): void;
}

/** `open` starts one try; its socket then says `opened`, or `lost` again. */
export function keepConnected(
  open: () => void,
  onPcAwake: (listener: () => void) => () => void,
): KeptConnection {
  let down = false;
  let tries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const now = () => {
    if (!down) return;
    clearTimeout(timer);
    open();
  };
  // The PC is awake: a wait grown long while it slept starts over.
  const offAwake = onPcAwake(() => {
    tries = 0;
    now();
  });
  const onVisible = () => {
    if (document.visibilityState === 'visible') now();
  };
  document.addEventListener('visibilitychange', onVisible);
  return {
    lost: () => {
      down = true;
      clearTimeout(timer);
      const wait = RECONNECT_DELAYS_MS[Math.min(tries, RECONNECT_DELAYS_MS.length - 1)];
      tries += 1;
      timer = setTimeout(now, wait);
    },
    opened: () => {
      down = false;
      tries = 0;
      clearTimeout(timer);
    },
    dispose: () => {
      down = false;
      clearTimeout(timer);
      offAwake();
      document.removeEventListener('visibilitychange', onVisible);
    },
  };
}
