// Asking a flight's tile to put the keyboard in its terminal (#558). A tile focuses its terminal
// when its panel becomes active, but revealing a flight whose tile is already active changes
// nothing, so focus would stay where the click was (the flight's row) and Enter would click the
// row again instead of reaching Claude Code.

const EVENT = 'fd:focus-tile';

/** Ask the tile of `flightId`, in this window, to focus its terminal. */
export function requestTileFocus(flightId: string): void {
  window.dispatchEvent(new CustomEvent<string>(EVENT, { detail: flightId }));
}

/** Call `focus` whenever the tile of `flightId` is asked to focus; returns the unsubscribe. */
export function onTileFocusRequest(flightId: string, focus: () => void): () => void {
  const listener = (e: Event) => {
    if ((e as CustomEvent<string>).detail === flightId) focus();
  };
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
