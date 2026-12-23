// The keyboard check against Windows itself (real-keys.ts, #691). It sends keys, so it runs only on
// GitHub's runner, never on a PC someone uses.
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { createKeyWatch, windowsKeys } from './real-keys.js';

describe.runIf(process.env.GITHUB_ACTIONS === 'true' && process.platform === 'win32')(
  'made-up keys, on Windows',
  () => {
    it.each([false, true])(
      'are not taken for real ones (mark taken off: %s)',
      async (hidden) => {
        const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi');
        const user32 = koffi.load('user32.dll');
        const seen: string[] = [];
        const real = windowsKeys();
        const keys = createKeyWatch(() => true, {
          watch: (on) =>
            real.watch({
              hook: (vk, flags) => {
                seen.push(`hook ${vk} ${flags}`);
                on.hook(vk, flags);
              },
              raw: (vk, from) => {
                seen.push(`raw ${vk} ${from}`);
                on.raw(vk, from);
              },
            }),
        });
        expect(keys.start()).toBe(true);
        keys.count(true);
        const undo: (() => void)[] = [() => keys.stop()];
        try {
          if (hidden) {
            // A later hook hears first, and hands the key on without its mark.
            const Hook = koffi.proto('intptr __stdcall FdTestHook(int code, uintptr w, void *l)');
            const next = user32.func(
              'intptr __stdcall CallNextHookEx(void *hook, int code, uintptr w, void *l)',
            );
            const proc = koffi.register((code: number, w: number, l: unknown) => {
              const key = Buffer.from(koffi.decode(l, koffi.array('uint8', 24, 'Typed')));
              key.writeUInt32LE(0, 8);
              return next(null, code, w, key);
            }, koffi.pointer(Hook));
            const hook = user32.func(
              'void *__stdcall SetWindowsHookExW(int id, FdTestHook *proc, void *module, uint32 thread)',
            )(13, proc, null, 0);
            undo.push(() => {
              user32.func('bool __stdcall UnhookWindowsHookEx(void *hook)')(hook);
              koffi.unregister(proc);
            });
          }
          const send = user32.func(
            'void __stdcall keybd_event(uint8 vk, uint8 scan, uint32 flags, uintptr extra)',
          );
          const peek = user32.func(
            'bool __stdcall PeekMessageW(void *message, void *window, uint32 min, uint32 max, uint32 remove)',
          );
          const dispatch = user32.func('intptr __stdcall DispatchMessageW(void *message)');
          const message = Buffer.alloc(64);
          const pump = async () => {
            for (let i = 0; i < 20; i++) {
              while (peek(message, null, 0, 0, 1)) dispatch(message);
              await new Promise((r) => setTimeout(r, 10));
            }
          };
          for (const flags of [0, 2]) {
            send.async(0x31, 0, flags, 0, () => {});
            await pump();
          }
          console.log('keys seen:', seen.join(', ') || 'none');
          expect(seen.some((s) => s.startsWith('hook 49'))).toBe(true);
          expect(seen).toContain('raw 49 false');
          if (hidden) expect(seen).toContain('hook 49 0');
          expect(keys.take()?.madeUp).toBe(true);
        } finally {
          for (const step of undo.reverse()) step();
        }
      },
      20_000,
    );
  },
);
