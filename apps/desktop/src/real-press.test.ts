import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { ownerOf, programOf } from './program-of.js';
import { library, rawWindow } from './raw-input.js';
import { createPressWatch, type MouseSource, rawPress } from './real-press.js';

function setUp({ works = true } = {}) {
  const world = { at: 0, alive: true, ended: 0, press: () => {} };
  const source: MouseSource = {
    watch: (pressed) => {
      if (!works) return null;
      world.press = pressed;
      return { alive: () => world.alive, end: () => void world.ended++ };
    },
  };
  return { world, watch: createPressWatch(source, () => world.at) };
}

describe('a press of a real mouse button', () => {
  it('counts for one act, and for three seconds', () => {
    const { world, watch } = setUp();
    expect(watch.take()).toBeNull();
    expect(watch.start()).toBe(true);
    expect(watch.take()).toBe(false);
    world.press();
    world.at = 3000;
    expect(watch.take()).toBe(true);
    expect(watch.take()).toBe(false);
    // Two presses are not kept for two acts.
    world.press();
    world.press();
    expect(watch.take()).toBe(true);
    expect(watch.take()).toBe(false);
    world.press();
    world.at = 6001;
    expect(watch.take()).toBe(false);
  });

  it('says so when it cannot watch, or no longer does', () => {
    expect(setUp({ works: false }).watch.start()).toBe(false);
    const { world, watch } = setUp();
    watch.start();
    world.press();
    world.alive = false;
    expect(watch.take()).toBeNull();
    watch.stop();
    expect(world.ended).toBe(1);
    expect(watch.take()).toBeNull();
  });

  it('is told from a move, a release, a key, and a press a program made up', () => {
    const raw = ({ type = 0, device = 5n, buttons = 1 } = {}) => {
      const data = Buffer.alloc(48);
      data.writeUInt32LE(type, 0);
      data.writeBigUInt64LE(device, 8);
      data.writeUInt16LE(buttons, 28);
      return data;
    };
    expect([1, 4, 16, 64, 256].every((buttons) => rawPress(raw({ buttons })))).toBe(true);
    expect([0, 2, 8, 32, 128, 0x400].some((buttons) => rawPress(raw({ buttons })))).toBe(false);
    expect(rawPress(raw({ device: 0n }))).toBe(false);
    expect(rawPress(raw({ type: 1 }))).toBe(false);
    expect(rawPress(Buffer.alloc(10))).toBe(false);
  });
});

it.runIf(process.platform === 'win32')('keeps its window when a program asks it to close', () => {
  const raw = rawWindow({ page: 1, usage: 2 }, () => {});
  expect(raw?.alive()).toBe(true);
  const { user32 } = library();
  const find = user32.func(
    'void *__stdcall FindWindowExW(intptr parent, void *after, str16 kind, void *name)',
  );
  const owner = user32.func(
    'uint32 __stdcall GetWindowThreadProcessId(void *window, _Out_ uint32 *pid)',
  );
  const send = user32.func(
    'intptr __stdcall SendMessageW(void *window, uint32 message, uintptr w, intptr l)',
  );
  let asked = 0;
  for (let at = find(-3, null, 'STATIC', null); at; at = find(-3, at, 'STATIC', null)) {
    const pid = [0];
    owner(at, pid);
    if (pid[0] !== process.pid) continue;
    send(at, 0x10, 0, 0);
    asked++;
    break;
  }
  expect(asked).toBe(1);
  expect(raw?.alive()).toBe(true);
  raw?.end();
  expect(raw?.alive()).toBe(false);
});

describe('the program at the other end', () => {
  const row = (port: number, ours: number, pid: number, state = 5, from = 0x0100007f) => {
    const data = Buffer.alloc(24);
    data.writeUInt32LE(state, 0);
    data.writeUInt32LE(from, 4);
    data.writeUInt16BE(port, 8);
    data.writeUInt32LE(0x0100007f, 12);
    data.writeUInt16BE(ours, 16);
    data.writeUInt32LE(pid, 20);
    return data;
  };
  const table = (...rows: Buffer[]) => {
    const head = Buffer.alloc(4);
    head.writeUInt32LE(rows.length, 0);
    return Buffer.concat([head, ...rows]);
  };

  it('is the one that owns its end, not ours, and only when that is plain', () => {
    const rows = [row(700, 80, 1), row(80, 700, 2), row(700, 81, 3), row(700, 80, 4, 8)];
    expect(ownerOf(table(...rows), 700, 80)).toBe(1);
    expect(ownerOf(table(row(700, 80, 1, 5, 0x0200007f)), 700, 80)).toBeNull();
    expect(ownerOf(table(row(700, 80, 1), row(700, 80, 9)), 700, 80)).toBeNull();
    expect(ownerOf(table(), 700, 80)).toBeNull();
  });

  it.runIf(process.platform === 'win32')('is found by Windows for a real connection', async () => {
    const server = net.createServer(() => {});
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const ours = (server.address() as net.AddressInfo).port;
    const socket = net.connect(ours, '127.0.0.1');
    await new Promise((done) => socket.once('connect', done));
    const found = programOf(socket.localPort as number, ours);
    expect(found).toMatchObject({ pid: process.pid });
    expect(found?.file.toLowerCase()).toBe(process.execPath.toLowerCase());
    const started = Date.now() - process.uptime() * 1000;
    expect(Math.abs((found?.startedAt ?? 0) - started)).toBeLessThan(5000);
    expect(programOf(1, ours)).toBeNull();
    socket.destroy();
    server.close();
  });
});
