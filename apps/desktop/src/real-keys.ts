// Which digits real keys typed (docs/SPEC.md, Connected apps; #691). Letting an app act
// must be the user's own doing, and any program can send keys or text to a window. So those digits
// (never the ones that connect an app, which can only look) must come twice,
// the same: from a low-level keyboard hook, where Windows marks the keys a program made up, and
// from raw input, which names the keyboard they came from and has none for made-up keys. A program
// can put a hook of its own in front and take the mark off; it cannot name a keyboard that way.
// Text posted straight to a window shows in neither. On only while an app asks to act, and only
// digits and Backspace typed in the digits field are looked at.
import { library, rawWindow } from './raw-input.js';

/** It is off by itself after this, in case nobody turns it off: a question takes 2 minutes. */
const LONGEST_MS = 5.5 * 60_000;
const WH_KEYBOARD_LL = 13;
const WM_KEYDOWN = 0x100;
const WM_SYSKEYDOWN = 0x104;
/** LLKHF_INJECTED and LLKHF_LOWER_IL_INJECTED. */
const MADE_UP = 0x10 | 0x02;
const RIM_TYPEKEYBOARD = 1;
const BACKSPACE = 8;
const ENTER = 13;
const SPACE = 32;
/** A press of Allow is one of the last three seconds. */
const CONFIRM_MS = 3000;
const MAX_KEPT = 64;

export interface Typed {
  digits: string;
  /** A program typed a digit or Backspace there, or it cannot be ruled out. */
  madeUp: boolean;
}
export const NOTHING: Typed = { digits: '', madeUp: false };

/** What was typed after one more key press. */
export function withKey(typed: Typed, vkCode: number, flags: number): Typed {
  const digit =
    vkCode >= 0x30 && vkCode <= 0x39
      ? vkCode - 0x30
      : vkCode >= 0x60 && vkCode <= 0x69
        ? vkCode - 0x60
        : null;
  if (digit === null && vkCode !== BACKSPACE) return typed;
  if (flags & MADE_UP) return { ...typed, madeUp: true };
  const digits = digit === null ? typed.digits.slice(0, -1) : `${typed.digits}${digit}`;
  return { ...typed, digits: digits.slice(-MAX_KEPT) };
}

export interface KeyWatch {
  /** Start watching; false when Windows does not let us, and then nothing typed counts. */
  start(): boolean;
  stop(): void;
  /** Whether the digits field has the focus: nothing typed anywhere else counts. */
  count(on: boolean): void;
  /** What was typed since the last time, or null while it does not watch. */
  take(): (Typed & { confirmed: boolean }) | null;
}

export interface Native {
  /**
   * Hear of every key that goes down, from the hook with its flags, and from raw input with
   * whether a keyboard sent it. Null if either cannot run.
   */
  watch(on: {
    hook: (vkCode: number, flags: number) => void;
    raw: (vkCode: number, fromKeyboard: boolean) => void;
  }): (() => void) | null;
}

/** `focused`: whether the board's window has the keyboard. */
export function createKeyWatch(
  focused: () => boolean,
  native: Native = windowsKeys(),
  now: () => number = () => performance.now(),
): KeyWatch {
  let end: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let counting = false;
  let hook = NOTHING;
  let raw = NOTHING;
  /** When a keyboard sent Enter or Space to the board, the field's or a button's. */
  let confirmedAt = Number.NEGATIVE_INFINITY;
  const clear = () => {
    hook = NOTHING;
    raw = NOTHING;
  };
  const watch: KeyWatch = {
    start() {
      clear();
      counting = false;
      end ??= native.watch({
        hook: (vkCode, flags) => {
          if (counting && focused()) hook = withKey(hook, vkCode, flags);
        },
        raw: (vkCode, fromKeyboard) => {
          if (!focused()) return;
          if (fromKeyboard && (vkCode === ENTER || vkCode === SPACE)) confirmedAt = now();
          if (counting) raw = withKey(raw, vkCode, fromKeyboard ? 0 : MADE_UP);
        },
      });
      clearTimeout(timer);
      if (end) {
        timer = setTimeout(watch.stop, LONGEST_MS);
        timer.unref();
      }
      return end !== null;
    },
    stop() {
      clearTimeout(timer);
      end?.();
      end = null;
      counting = false;
      clear();
    },
    count(on) {
      counting = on;
    },
    take() {
      if (!end) return null;
      const madeUp = hook.madeUp || raw.madeUp || hook.digits !== raw.digits;
      const typed = {
        ...{ digits: hook.digits, madeUp },
        confirmed: now() - confirmedAt <= CONFIRM_MS,
      };
      confirmedAt = Number.NEGATIVE_INFINITY;
      clear();
      return typed;
    },
  };
  return watch;
}

/** The real thing. koffi is loaded only here, so without it only acting is lost. */
export function windowsKeys(): Native {
  return {
    watch(on) {
      if (process.platform !== 'win32') return null;
      const undo: (() => void)[] = [];
      const stop = () => {
        for (const step of undo.splice(0).reverse()) step();
      };
      try {
        const { koffi, user32 } = library();
        const { Key, Hook } = hookTypes(koffi);
        const callNext = user32.func(
          'intptr __stdcall CallNextHookEx(void *hook, int code, uintptr w, void *l)',
        );
        const hookProc = koffi.register((code: number, w: number | bigint, l: unknown) => {
          try {
            const message = Number(w);
            if (code === 0 && (message === WM_KEYDOWN || message === WM_SYSKEYDOWN)) {
              const key = koffi.decode(l, Key) as { vkCode: number; flags: number };
              on.hook(key.vkCode, key.flags);
            }
          } catch {
            // The key still goes on to where it was typed.
          }
          return callNext(null, code, w, l);
        }, koffi.pointer(Hook));
        undo.push(() => koffi.unregister(hookProc));
        const hook = user32.func(
          'void *__stdcall SetWindowsHookExW(int id, FdHookProc *proc, void *module, uint32 thread)',
        )(WH_KEYBOARD_LL, hookProc, null, 0);
        if (!hook) throw new Error('no keyboard hook');
        undo.push(() => user32.func('bool __stdcall UnhookWindowsHookEx(void *hook)')(hook));

        const raw = rawWindow({ page: 1, usage: 6 }, (data) => {
          const key = data.length >= 36 ? rawKey(data) : null;
          if (key) on.raw(key.vkCode, key.fromKeyboard);
        });
        if (!raw) throw new Error('no raw input');
        undo.push(raw.end);
        return stop;
      } catch (err) {
        console.error('main: the keyboard check could not start:', err);
        stop();
        return null;
      }
    },
  };
}

/** A RAWINPUT of a key going down, or null. */
export function rawKey(data: Buffer): { vkCode: number; fromKeyboard: boolean } | null {
  if (data.readUInt32LE(0) !== RIM_TYPEKEYBOARD) return null;
  const message = data.readUInt32LE(32);
  if (message !== WM_KEYDOWN && message !== WM_SYSKEYDOWN) return null;
  return { vkCode: data.readUInt16LE(30), fromKeyboard: data.readBigUInt64LE(8) !== 0n };
}

let hooks: { Key: ReturnType<Koffi['struct']>; Hook: ReturnType<Koffi['proto']> } | null = null;
type Koffi = ReturnType<typeof library>['koffi'];
const hookTypes = (koffi: Koffi) => {
  hooks ??= {
    Key: koffi.struct('FdKey', {
      vkCode: 'uint32',
      scanCode: 'uint32',
      flags: 'uint32',
      time: 'uint32',
      extra: 'uintptr',
    }),
    Hook: koffi.proto('intptr __stdcall FdHookProc(int code, uintptr w, void *l)'),
  };
  return hooks;
};
