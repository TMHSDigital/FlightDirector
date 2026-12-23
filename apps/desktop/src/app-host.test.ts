import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAppHost } from './app-host.js';
import { createKeyWatch, NOTHING, withKey } from './real-keys.js';

const APP = `${'A'.repeat(21)}Q`;
const KEY = `${'k'.repeat(42)}A`;
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const setup = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fd app host '));
  dirs.push(dir);
  const file = path.join(dir, 'app-keys.json');
  const keyboard = {
    /** `device`: whether raw input names a keyboard. */
    press: (_vk: number, _flags = 0, _device = true) => {},
    hooked: false,
    focused: true,
  };
  const keys = createKeyWatch(() => keyboard.focused, {
    watch: (on) => {
      keyboard.press = (vk, flags = 0, device = true) => {
        on.hook(vk, flags);
        on.raw(vk, device);
      };
      keyboard.hooked = true;
      return () => {
        keyboard.hooked = false;
      };
    },
  });
  const state = { available: true };
  const shown: (string | null)[] = [];
  const told: string[] = [];
  const press = true;
  const flip = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a));
  const host = createAppHost({
    file,
    keys,
    show: (flight) => shown.push(flight),
    presses: { start: () => true, stop: () => {}, take: () => press },
    programOf: (port, ours) => ({ pid: port, startedAt: ours, file: 'C:\\Apps\\Helper.exe' }),
    debugged: () => false,
    tell: (text) => told.push(text),
    protector: {
      isAsyncEncryptionAvailable: async () => state.available,
      encryptStringAsync: async (text) => flip(Buffer.from(text)),
      decryptStringAsync: async (bytes) => ({ result: flip(bytes).toString() }),
    },
  });
  const ask = async (request: object) =>
    JSON.parse((await host(JSON.stringify({ type: 'app-host', id: 3, ...request }))) ?? 'null');
  return { file, keyboard, state, shown, told, host, ask };
};

describe('connected apps in Electron main (#691)', () => {
  it('shows a flight, or the board as it is, and nothing that is no flight id', async () => {
    const { shown, host, ask } = setup();
    expect(await ask({ do: 'show', flight: 'f1' })).toMatchObject({ ok: true });
    await ask({ do: 'show', flight: null });
    expect(await host('{"type":"app-host","id":1,"do":"show","flight":"../x"}')).toBeNull();
    expect(shown).toEqual(['f1', null]);
  });

  it('keeps keys protected, gives them back, and forgets them', async () => {
    const { file, ask } = setup();
    expect(await ask({ do: 'keys' })).toMatchObject({ id: 3, ok: true, keys: {} });
    expect(await ask({ do: 'keep', app: APP, key: KEY })).toMatchObject({ ok: true });
    expect(readFileSync(file, 'utf8')).not.toContain(KEY);
    expect((await ask({ do: 'keys' })).keys).toEqual({ [APP]: KEY });
    await ask({ do: 'forget', app: APP });
    expect((await ask({ do: 'keys' })).keys).toEqual({});
    expect(readFileSync(file, 'utf8')).toBe('{}');
  });

  it('keeps nothing without protected storage, and does not write over a damaged file', async () => {
    const { file, state, ask } = setup();
    state.available = false;
    expect((await ask({ do: 'keep', app: APP, key: KEY })).ok).toBe(false);
    expect((await ask({ do: 'keys' })).ok).toBe(false);
    state.available = true;
    writeFileSync(file, '{ damaged');
    expect((await ask({ do: 'keep', app: APP, key: KEY })).ok).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe('{ damaged');
  });

  it('says what the acts of an app need: a press, its program, and a debugger', async () => {
    const { told, ask } = setup();
    expect(await ask({ do: 'presses', on: true })).toMatchObject({ ok: true });
    expect((await ask({ do: 'press' })).press).toBe(true);
    expect((await ask({ do: 'program', port: 7, ours: 8 })).program).toMatchObject({ pid: 7 });
    expect((await ask({ do: 'debugged' })).debugged).toBe(false);
    await ask({ do: 'tell', text: 'Through Helper: stopped api' });
    expect(told).toEqual(['Through Helper: stopped api']);
  });

  it('leaves other lines to window control', async () => {
    const { host } = setup();
    expect(
      await host('{"type":"window-request","id":1,"tool":"window_look","args":{}}'),
    ).toBeNull();
    expect(await host('not json')).toBeNull();
  });

  it('takes digits from real keys in its own window only, while it is asked to', async () => {
    const { keyboard, ask } = setup();
    expect((await ask({ do: 'typed' })).ok).toBe(false);
    await ask({ do: 'watch' });
    keyboard.press(0x37);
    await ask({ do: 'count', on: true });
    for (const vk of [0x31, 0x62, 0x41, 0x39, 8, 0x33]) keyboard.press(vk);
    keyboard.focused = false;
    keyboard.press(0x34);
    expect((await ask({ do: 'typed' })).typed).toMatchObject({ digits: '123', madeUp: false });
    expect((await ask({ do: 'typed' })).typed).toMatchObject(NOTHING);
    await ask({ do: 'unwatch' });
    expect(keyboard.hooked).toBe(false);
    expect((await ask({ do: 'typed' })).ok).toBe(false);
  });

  it('counts no digit whose mark another program took off', async () => {
    const { keyboard, ask } = setup();
    await ask({ do: 'watch' });
    await ask({ do: 'count', on: true });
    keyboard.press(0x31);
    keyboard.press(0x32, 0, false);
    expect((await ask({ do: 'typed' })).typed.madeUp).toBe(true);
    keyboard.press(0x31);
    expect((await ask({ do: 'typed' })).typed).toMatchObject({ digits: '1', madeUp: false });
  });

  it('says when a program made up a digit, and does not count it', () => {
    expect(withKey({ digits: '1', madeUp: false }, 0x32, 0x10)).toEqual({
      digits: '1',
      madeUp: true,
    });
    expect(withKey({ digits: '1', madeUp: false }, 0x41, 0x10).madeUp).toBe(false);
  });
});
