// Draws a tile's terminal with the graphics card (#774): with flights working, about half the CPU
// of xterm's own way, which sends each change through the page's style, layout, and paint. Where
// that cannot be had or stops working, the terminal goes on as before, in the page.
import type { WebglAddon } from '@xterm/addon-webgl';
import type { ITerminalAddon, Terminal } from '@xterm/xterm';

/** Chromium keeps about 16 of these at once and drops the oldest, so tiles past this go without. */
export const GPU_TILES = 12;
let drawing = 0;

/** Whether a real graphics card draws: in software it costs more than the page does. */
export function hasGpu(): boolean {
  const gl = document
    .createElement('canvas')
    .getContext('webgl2', { failIfMajorPerformanceCaveat: true });
  // Given back at once, not when the page next clears up.
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  return gl != null;
}

let gpu: boolean | undefined;

/**
 * Starts once the addon has loaded; the returned function stops it, also before that. `changed` is
 * called at each start and end, as letters are then a little narrower or wider: here they are
 * whole pixels wide, in the page not.
 */
export function drawWithGpu(
  terminal: Pick<Terminal, 'loadAddon'>,
  changed: () => void,
  load: () => Promise<{ WebglAddon: new (keep?: boolean) => WebglAddon }> = () =>
    import('@xterm/addon-webgl'),
): () => void {
  let stop = () => {};
  let gone = false;
  gpu ??= hasGpu();
  if (gpu && drawing < GPU_TILES) {
    drawing++;
    let counted = true;
    let addon: WebglAddon | undefined;
    stop = () => {
      gone = true;
      if (counted) drawing--;
      counted = false;
      addon?.dispose();
      addon = undefined;
    };
    void load()
      .then(({ WebglAddon }) => {
        if (gone) return;
        // Kept after each frame, so a tile that closes can leave its picture (lastDrawn).
        addon = new WebglAddon(true);
        // The driver was updated, or the card reset: the page draws this tile from here on.
        addon.onContextLoss(() => {
          stop();
          changed();
        });
        terminal.loadAddon(addon as ITerminalAddon);
        changed();
      })
      .catch((err: unknown) => {
        console.warn('terminal: not drawn with the graphics card:', err);
        stop();
      });
  }
  return () => stop();
}
