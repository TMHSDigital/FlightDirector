// Whether the user pressed a mouse button just now (docs/SPEC.md, Connected apps, Acting; #691).
// Every act of a connected app needs a press of its own, so a program that got hold of an Allow
// can do nothing while the user is away. Raw input names the mouse a press came from, and has
// none for one a program made up. It cannot tell where the press was. On only while an app may
// act or asks to, or a note about one waits for the user.
import { rawWindow } from './raw-input.js';

const RIM_TYPEMOUSE = 0;
/** RI_MOUSE_LEFT_BUTTON_DOWN, RIGHT, MIDDLE, and the two at the side. */
const DOWN = 0x1 | 0x4 | 0x10 | 0x40 | 0x100;
export const PRESS_MS = 3000;

export interface PressWatch {
  /** Start watching; false when Windows does not let us, and then nothing may act. */
  start(): boolean;
  stop(): void;
  /**
   * Whether a press waits that has not counted yet; it and all before it are used up. Null when
   * it does not watch any more.
   */
  take(): boolean | null;
}

export interface MouseSource {
  /** Tell of each press a mouse sent. Null when it cannot. */
  watch(pressed: () => void): { alive(): boolean; end(): void } | null;
}

export function createPressWatch(
  source: MouseSource = windowsMouse,
  now: () => number = () => performance.now(),
): PressWatch {
  let on: ReturnType<MouseSource['watch']> = null;
  let at: number | null = null;
  return {
    start() {
      at = null;
      on ??= source.watch(() => {
        at = now();
      });
      return on !== null;
    },
    stop() {
      on?.end();
      on = null;
      at = null;
    },
    take() {
      if (!on?.alive()) return null;
      const good = at !== null && now() - at <= PRESS_MS;
      at = null;
      return good;
    },
  };
}

/** Whether a RAWINPUT is a mouse's button going down, and a mouse sent it. */
export function rawPress(data: Buffer): boolean {
  return (
    data.length >= 30 &&
    data.readUInt32LE(0) === RIM_TYPEMOUSE &&
    data.readBigUInt64LE(8) !== 0n &&
    (data.readUInt16LE(28) & DOWN) !== 0
  );
}

const windowsMouse: MouseSource = {
  watch: (pressed) =>
    rawWindow({ page: 1, usage: 2 }, (data) => {
      if (rawPress(data)) pressed();
    }),
};
