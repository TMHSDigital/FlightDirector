// Raw input of one kind of device, from Windows (docs/SPEC.md, Connected apps; #691): it says
// which device a key or a press came from, and has none for one a program made up. It goes to a
// window of its own, which never shows. koffi is loaded only here and in program-of.ts.
import { createRequire } from 'node:module';

const WM_INPUT = 0xff;
const WM_CLOSE = 0x10;
const HWND_MESSAGE = -3;
const GWLP_WNDPROC = -4;
const RIDEV_INPUTSINK = 0x100;
const RIDEV_REMOVE = 0x1;

let loaded: ReturnType<typeof load> | null = null;
export const library = () => {
  loaded ??= load();
  return loaded;
};
function load() {
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi');
  return {
    koffi,
    user32: koffi.load('user32.dll'),
    Window: koffi.proto(
      'intptr __stdcall FdWindowProc(void *window, uint32 message, uintptr w, intptr l)',
    ),
    Device: koffi.struct('FdRawDevice', {
      page: 'uint16',
      usage: 'uint16',
      flags: 'uint32',
      window: 'void *',
    }),
  };
}

/** `page` and `usage` say which devices: 1 and 6 are keyboards, 1 and 2 are mice. */
export function rawWindow(
  device: { page: number; usage: number },
  heard: (data: Buffer) => void,
): { alive(): boolean; end(): void } | null {
  if (process.platform !== 'win32') return null;
  const undo: (() => void)[] = [];
  const end = () => {
    for (const step of undo.splice(0).reverse()) step();
  };
  try {
    const { koffi, user32, Window, Device } = library();
    const next = user32.func(
      'intptr __stdcall DefWindowProcW(void *window, uint32 message, uintptr w, intptr l)',
    );
    const read = user32.func(
      'uint32 __stdcall GetRawInputData(intptr input, uint32 command, void *data, _Inout_ uint32 *size, uint32 header)',
    );
    const data = Buffer.alloc(64);
    const proc = koffi.register(
      (window: unknown, message: number, w: number | bigint, l: number | bigint) => {
        try {
          // Any program can ask a window to close; this one ends only with `end`.
          if (message === WM_CLOSE) return 0;
          if (message === WM_INPUT) {
            const got = read(l, 0x10000003, data, [data.length], 24);
            if (got > 0 && got <= data.length) heard(data.subarray(0, got));
          }
        } catch {
          // One less heard, so what it was does not count.
        }
        return next(window, message, w, l);
      },
      koffi.pointer(Window),
    );
    undo.push(() => koffi.unregister(proc));
    const window = user32.func(
      'void *__stdcall CreateWindowExW(uint32 ex, str16 kind, str16 name, uint32 style, int x, int y, int w, int h, intptr parent, void *menu, void *instance, void *more)',
    )(0, 'STATIC', '', 0, 0, 0, 0, 0, HWND_MESSAGE, null, null, null);
    if (!window) throw new Error('no window for raw input');
    undo.push(() => user32.func('bool __stdcall DestroyWindow(void *window)')(window));
    const setProc = user32.func(
      'intptr __stdcall SetWindowLongPtrW(void *window, int index, FdWindowProc *proc)',
    );
    if (!setProc(window, GWLP_WNDPROC, proc)) throw new Error('no window for raw input');
    const register = user32.func(
      'bool __stdcall RegisterRawInputDevices(FdRawDevice *devices, uint32 count, uint32 size)',
    );
    const size = koffi.sizeof(Device);
    if (!register([{ ...device, flags: RIDEV_INPUTSINK, window }], 1, size)) {
      throw new Error('no raw input');
    }
    undo.push(() => register([{ ...device, flags: RIDEV_REMOVE, window: null }], 1, size));
    // One registration for each kind in a process: another part of it can take ours over.
    const registered = user32.func(
      'uint32 __stdcall GetRegisteredRawInputDevices(void *devices, _Inout_ uint32 *count, uint32 size)',
    );
    const ours = koffi.address(window);
    const isWindow = user32.func('bool __stdcall IsWindow(void *window)');
    const alive = () => {
      if (undo.length === 0 || !isWindow(window)) return false;
      const list = Buffer.alloc(size * 16);
      const n = registered(list, [16], size);
      for (let i = 0; i < n && i < 16; i++) {
        const at = i * size;
        if (list.readUInt16LE(at) === device.page && list.readUInt16LE(at + 2) === device.usage) {
          return list.readBigUInt64LE(at + 8) === BigInt(ours);
        }
      }
      return false;
    };
    return { alive, end };
  } catch (err) {
    console.error('main: raw input could not start:', err);
    end();
    return null;
  }
}
