// @vitest-environment jsdom
import type { WebglAddon } from '@xterm/addon-webgl';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** A stand-in for the addon: its context can be lost, and it says whether it was disposed. */
class Addon {
  static made: Addon[] = [];
  lose = () => {};
  disposed = false;
  constructor() {
    Addon.made.push(this);
  }
  onContextLoss(listener: () => void) {
    this.lose = listener;
    return { dispose() {} };
  }
  activate() {}
  dispose() {
    this.disposed = true;
  }
}
const load = async () => ({ WebglAddon: Addon as unknown as new () => WebglAddon });
const changed = vi.fn();
const settled = () => new Promise((r) => setTimeout(r));

async function renderer(gpu = true) {
  vi.resetModules();
  Addon.made = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    (gpu ? { getExtension: () => null } : null) as never,
  );
  return import('./tileRenderer');
}

describe('drawWithGpu (#774)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    changed.mockClear();
  });

  it('loads the addon, and lets go of it with the tile', async () => {
    const { drawWithGpu } = await renderer();
    const loadAddon = vi.fn();
    const stop = drawWithGpu({ loadAddon }, changed, load);
    await settled();
    expect(loadAddon).toHaveBeenCalledWith(Addon.made[0]);
    stop();
    expect(Addon.made[0]?.disposed).toBe(true);
  });

  it('leaves the page to draw without a graphics card, or when the addon fails', async () => {
    const loadAddon = vi.fn();
    const without = await renderer(false);
    without.drawWithGpu({ loadAddon }, changed, load);
    await settled();
    expect(loadAddon).not.toHaveBeenCalled();

    const { drawWithGpu } = await renderer();
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    loadAddon.mockImplementation(() => {
      throw new Error('WebGL2 not supported');
    });
    drawWithGpu({ loadAddon }, changed, load);
    await settled();
    expect(Addon.made[0]?.disposed).toBe(true);
    expect(warned).toHaveBeenCalledOnce();
  });

  it('hands a tile back to the page when its context is lost, and never loads into a closed one', async () => {
    const { drawWithGpu } = await renderer();
    const loadAddon = vi.fn();
    const stop = drawWithGpu({ loadAddon }, changed, load);
    await settled();
    expect(changed).toHaveBeenCalledTimes(1);
    Addon.made[0]?.lose();
    expect(changed).toHaveBeenCalledTimes(2);
    expect(Addon.made[0]?.disposed).toBe(true);
    stop();
    drawWithGpu({ loadAddon }, changed, load)();
    await settled();
    expect(loadAddon).toHaveBeenCalledOnce();
  });

  it('takes only so many tiles, and another once one has gone', async () => {
    const { drawWithGpu, GPU_TILES } = await renderer();
    const loadAddon = vi.fn();
    const stops = Array.from({ length: GPU_TILES + 3 }, () =>
      drawWithGpu({ loadAddon }, changed, load),
    );
    await settled();
    expect(loadAddon).toHaveBeenCalledTimes(GPU_TILES);
    stops[0]?.();
    stops[0]?.();
    drawWithGpu({ loadAddon }, changed, load);
    drawWithGpu({ loadAddon }, changed, load);
    await settled();
    expect(loadAddon).toHaveBeenCalledTimes(GPU_TILES + 1);
  });
});
