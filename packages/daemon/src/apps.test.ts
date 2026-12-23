import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { AppName } from '@fd/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { connect, hello, pair } from '../../../scripts/app-link/client.mjs';
import type { AppHost } from './app-host.js';
import { agree, b64, commitOf, pairKeys } from './app-pairing.js';
import { AppsService } from './apps.js';
import { phoneMay } from './phone-server.js';
import { APPS_PATHS } from './routes/apps.js';

const undo: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step();
});

/** Electron main as the tests play it: `typed` is what real keys typed. */
const fakeHost = () => {
  const host = {
    kept: {} as Record<string, string>,
    keyboard: { digits: '', madeUp: false } as { digits: string; madeUp: boolean } | null,
    watching: false,
    counting: false,
    canWatch: true,
    storage: true,
  };
  const api: AppHost = {
    keys: async () => (host.storage ? { ...host.kept } : null),
    keep: async (app, key) => {
      if (host.storage) host.kept[app] = key;
      return host.storage;
    },
    forget: async (app) => delete host.kept[app],
    watch: async (on) => {
      host.watching = on && host.canWatch;
      return host.canWatch;
    },
    count: async (on) => {
      host.counting = on;
      return true;
    },
    show: async () => true,
    presses: async () => true,
    press: async () => false,
    program: async () => null,
    debugged: async () => false,
    tell: async () => true,
    typed: async () => {
      const typed = host.keyboard && { ...host.keyboard, confirmed: true };
      if (host.keyboard) host.keyboard = { digits: '', madeUp: false };
      return typed;
    },
  };
  return { host, api };
};

const start = async (given: { dir?: string; fake?: ReturnType<typeof fakeHost> } = {}) => {
  const dir = given.dir ?? (await mkdtemp(path.join(os.tmpdir(), 'fd apps ')));
  if (!given.dir) undo.push(() => rm(dir, { recursive: true, force: true }));
  const fake = given.fake ?? fakeHost();
  const clock = { ahead: 0 };
  const linkFile = path.join(dir, 'app-link.json');
  const apps = new AppsService({
    file: path.join(dir, 'connected-apps.json'),
    linkFile,
    host: fake.api,
    version: '9.9.9',
    startedAt: 5,
    now: () => Date.now() + clock.ahead,
  });
  await apps.load();
  undo.push(() => apps.dispose('quit'));
  const port = async () => JSON.parse(await readFile(linkFile, 'utf8')).port as number;
  const until = async (is: () => boolean) => {
    for (let i = 0; i < 300 && !is(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(is()).toBe(true);
  };
  /** Type digits on the real keyboard and press Connect. */
  const type = (digits: string) => {
    fake.host.keyboard = { digits, madeUp: false };
    return apps.digits(digits);
  };
  /** Pair an app the way a user does. */
  const paired = async (name = 'Helper') => {
    await apps.startPairing();
    let shown = '';
    const result = pair(await port(), name, (digits) => {
      shown = digits;
    });
    await until(() => apps.state().pairing?.app === name);
    expect(await type(shown)).toBeNull();
    const app = await result;
    if (!app) throw new Error('did not pair');
    return app;
  };
  return { apps, dir, fake, clock, port, until, type, paired };
};

describe('connected apps: pairing (#691)', () => {
  it('is off until the user turns it on, and leaves no port behind when it goes off', async () => {
    const { apps, port } = await start();
    expect(apps.state()).toMatchObject({ on: false, listening: false });
    await expect(port()).rejects.toThrow();
    await expect(apps.startPairing()).rejects.toThrow('Turn on');
    await apps.setOn(true);
    const at = await port();
    await apps.setOn(false);
    await expect(port()).rejects.toThrow();
    await expect(connect(at, 'pairing-1', Buffer.alloc(32))).rejects.toThrow();
  });

  it("is the PC's to set: a paired phone has none of its routes", () => {
    const id = b64(Buffer.alloc(16));
    const paths = [...Object.keys(APPS_PATHS), `/apps/paired/${id}`];
    expect(paths.length).toBeGreaterThan(5);
    for (const p of paths) {
      for (const method of ['GET', 'POST', 'PUT', 'DELETE'])
        expect(phoneMay(method, p)).toBe(false);
    }
  });

  it('pairs once the user types the digits the app shows, and keeps the key only with main', async () => {
    const { apps, dir, fake, port, paired } = await start();
    await apps.setOn(true);
    const app = await paired();
    expect(fake.host.kept[app.id]).toBe(b64(app.key));
    expect(fake.host.watching).toBe(false);
    expect(await readFile(path.join(dir, 'connected-apps.json'), 'utf8')).not.toContain(
      b64(app.key),
    );
    expect(JSON.stringify(apps.state())).not.toContain(b64(app.key));
    const link = await hello(await port(), app.id, app.key, 'Helper');
    expect(link.hello).toMatchObject({
      type: 'hello',
      link: 1,
      version: '9.9.9',
      startedAt: 5,
      computer: { label: 'This PC' },
      acts: 'none',
    });
    expect(JSON.stringify(link.hello)).not.toContain(os.hostname());
  });

  it('keeps the apps of a file from before folders had ids', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fd apps '));
    undo.push(() => rm(dir, { recursive: true, force: true }));
    const app = { id: b64(Buffer.alloc(16)), name: 'Helper', pairedAt: 1, lastSeenAt: null };
    const old = { on: false, label: 'This PC', computer: null, apps: [app] };
    await writeFile(path.join(dir, 'connected-apps.json'), JSON.stringify(old));
    const { apps } = await start({ dir });
    expect(apps.state()).toMatchObject({ error: null, apps: [{ name: 'Helper' }] });
    await apps.setOn(true);
    expect(apps.secret).toHaveLength(32);
  });

  it('takes the pairing key only while the user pairs', async () => {
    const { apps, port } = await start();
    await apps.setOn(true);
    await expect(connect(await port(), 'pairing-1', Buffer.alloc(32))).rejects.toThrow();
    await apps.startPairing();
    await connect(await port(), 'pairing-1', Buffer.alloc(32));
    apps.cancelPairing();
    await expect(connect(await port(), 'pairing-1', Buffer.alloc(32))).rejects.toThrow();
  });

  it('counts only digits that real keys typed', async () => {
    const { apps, fake, port, until, type } = await start();
    await apps.setOn(true);
    await apps.startPairing();
    let shown = '';
    const result = pair(await port(), 'Helper', (digits) => {
      shown = digits;
    });
    await until(() => apps.state().pairing?.app === 'Helper');
    // The right digits, but sent by a program: nothing was typed, or keys were made up.
    expect(await apps.digits(shown)).toContain('Type all six');
    fake.host.keyboard = { digits: shown, madeUp: true };
    expect(await apps.digits(shown)).toContain('Another program');
    expect(apps.state()).toMatchObject({ apps: [], pairing: { triesLeft: 3 } });
    const wrong = shown === '000000' ? '000001' : '000000';
    expect(await type(wrong)).toContain('not the digits');
    expect(await type(wrong)).toContain('not the digits');
    expect(await type(wrong)).toContain('three times');
    expect(await result).toBeNull();
    expect(apps.state()).toMatchObject({ apps: [], pairing: null });
  });

  it('refuses to pair when the keyboard cannot be checked, or the key cannot be kept', async () => {
    const { apps, fake, port, until, type } = await start();
    await apps.setOn(true);
    fake.host.canWatch = false;
    await apps.startPairing();
    expect(apps.state()).toMatchObject({
      pairing: null,
      ended: expect.stringContaining('could not check'),
    });
    fake.host.canWatch = true;
    await apps.startPairing();
    let shown = '';
    void pair(await port(), 'Helper', (digits) => {
      shown = digits;
    });
    await until(() => apps.state().pairing?.app === 'Helper');
    fake.host.storage = false;
    expect(await type(shown)).toContain('could not be stored');
    expect(apps.state().apps).toEqual([]);
  });

  it('turns both away when a second program asks', async () => {
    const { apps, port, until } = await start();
    await apps.setOn(true);
    await apps.startPairing();
    const first = pair(await port(), 'Helper', () => {});
    await until(() => apps.state().pairing?.app === 'Helper');
    const second = await connect(await port(), 'pairing-1', Buffer.alloc(32)).catch(() => null);
    expect(await second?.next()).toBeFalsy();
    expect(await first).toBeNull();
    expect(apps.state()).toMatchObject({
      pairing: null,
      ended: expect.stringContaining('Two programs'),
    });
  });

  it.each([
    ['fails to connect', 1, 'someone'],
    ['fills the listener', 20, null],
  ])('ends the pairing when another program %s meanwhile', async (_what, times, identity) => {
    const { apps, port, until } = await start();
    await apps.setOn(true);
    await apps.startPairing();
    const first = pair(await port(), 'Helper', () => {});
    await until(() => apps.state().pairing?.app === 'Helper');
    const at = await port();
    for (let i = 0; i < times; i++) {
      if (identity) await connect(at, identity, Buffer.alloc(32)).catch(() => {});
      else {
        const idle = net.connect(at, '127.0.0.1').on('error', () => {});
        undo.push(() => idle.destroy());
      }
    }
    await until(() => apps.state().pairing === null);
    expect(await first).toBeNull();
    expect(apps.state().ended).toContain('Another program tried');
  });

  it('takes no name that looks like another, and none twice', async () => {
    for (const name of ['Help\u0435r', 'Helper\u3164', 'Hel\u034fper', 'Helper\ufe0f', '\u05d0b']) {
      expect(AppName.safeParse(name).success).toBe(false);
    }
    expect(AppName.safeParse('Caf\u00e9 Helper 2.0').success).toBe(true);
    const { apps, port, paired, until } = await start();
    await apps.setOn(true);
    await paired('Helper');
    await apps.startPairing();
    expect(await pair(await port(), 'helper', () => {})).toBeNull();
    await until(() => apps.state().pairing === null);
    expect(apps.state().ended).toContain('already connected');
  });

  it('counts digits only while their field has the focus, and only while pairing', async () => {
    const { apps, fake } = await start();
    await apps.setOn(true);
    apps.fieldFocused(true);
    expect(fake.host.counting).toBe(false);
    await apps.startPairing();
    apps.fieldFocused(true);
    expect(fake.host.counting).toBe(true);
    apps.fieldFocused(false);
    expect(fake.host.counting).toBe(false);
  });

  it('opens no pairing while it is being turned off', async () => {
    const { apps, port, paired } = await start();
    await apps.setOn(true);
    const app = await paired();
    await hello(await port(), app.id, app.key, 'Helper');
    const off = apps.setOn(false);
    // A tick later, before anything has been written.
    await Promise.resolve();
    await expect(apps.startPairing()).rejects.toThrow('Turn on');
    await off;
    expect(apps.state()).toMatchObject({ listening: false, pairing: null });
  });

  it.each([
    [
      'opens with another key than it named',
      (nonce: Buffer) => ({ pub: b64(pairKeys().pub), nonce: b64(nonce) }),
    ],
    [
      'sends a key that makes the secret known',
      (nonce: Buffer) => ({ pub: b64(Buffer.alloc(32)), nonce: b64(nonce) }),
    ],
    [
      'spells its bytes another way',
      (nonce: Buffer, pub: Buffer) => ({ pub: `${b64(pub)}=`, nonce: b64(nonce) }),
    ],
    [
      'adds a field',
      (nonce: Buffer, pub: Buffer) => ({ pub: b64(pub), nonce: b64(nonce), more: 1 }),
    ],
  ])('ends the pairing with an app that %s', async (_what, open) => {
    const { apps, port, until } = await start();
    await apps.setOn(true);
    await apps.startPairing();
    const link = await connect(await port(), 'pairing-1', Buffer.alloc(32));
    const known = _what.includes('secret known');
    const { pub } = known ? { pub: Buffer.alloc(32) } : pairKeys();
    const nonce = Buffer.alloc(32, 7);
    link.send({ type: 'pair.commit', link: 1, app: 'Helper', commit: b64(commitOf(pub, nonce)) });
    expect(await link.next('pair.reply')).toBeTruthy();
    link.send({ type: 'pair.open', ...open(nonce, pub) });
    expect(await link.next()).toBeNull();
    await until(() => apps.state().pairing === null);
    expect(apps.state().apps).toEqual([]);
  });

  it('gives both sides the same digits and key, as recorded', () => {
    const app = { ...pairKeys(Buffer.alloc(32, 1)), nonce: Buffer.alloc(32, 2) };
    const host = { ...pairKeys(Buffer.alloc(32, 3)), nonce: Buffer.alloc(32, 4) };
    const ours = agree(host.secret, app.pub, app, host);
    expect(ours).toEqual(agree(app.secret, host.pub, app, host));
    expect({ digits: ours?.digits, key: ours?.key.toString('hex') }).toMatchSnapshot();
  });
});

describe('connected apps: the listener (#691)', () => {
  it('answers only the right key, listens on this PC only, and is no web server', async () => {
    const { apps, port, paired } = await start();
    await apps.setOn(true);
    const app = await paired();
    const at = await port();
    await expect(connect(at, app.id, Buffer.alloc(32))).rejects.toThrow();
    await expect(connect(at, 'someone', app.key)).rejects.toThrow();
    await expect(connect(at, app.id, app.key, { ecdhCurve: 'P-256' })).rejects.toThrow();
    await expect(fetch(`http://127.0.0.1:${at}/`)).rejects.toThrow();
    const outside = Object.values(os.networkInterfaces())
      .flat()
      .find((a) => a?.family === 'IPv4' && !a.internal);
    if (outside) {
      await expect(
        new Promise((resolve, reject) => {
          const s = net.connect({ host: outside.address, port: at, timeout: 1500 }, () =>
            resolve(1),
          );
          s.on('error', reject);
          s.on('timeout', () => reject(new Error('timeout')));
        }),
      ).rejects.toThrow();
    }
  });

  it('takes one connection of an app at a time, and tells the user of another', async () => {
    const { apps, port, paired } = await start();
    await apps.setOn(true);
    const app = await paired();
    const first = await hello(await port(), app.id, app.key, 'Helper');
    const second = await connect(await port(), app.id, app.key);
    expect(await second.next()).toEqual({ type: 'busy' });
    expect(apps.state().notice).toContain('Two programs connected as Helper');
    first.send({ type: 'ping' });
    expect(await first.next()).toEqual({ type: 'pong' });
  });

  it.each([
    ['is not JSON', 'hello\n'],
    ['is a message it does not know', '{"type":"permission.allow","id":"x"}\n'],
    ['has a field too many', '{"type":"ping","x":1}\n'],
    ['is not UTF-8', Buffer.from([0x22, 0xff, 0x22, 10])],
    ['is too long', `"${'x'.repeat(70_000)}`],
    ['comes too often', '{"type":"ping"}\n'.repeat(40)],
  ])('closes a connection whose line %s', async (_what, bytes) => {
    const { apps, port, paired } = await start();
    await apps.setOn(true);
    const app = await paired();
    const link = await hello(await port(), app.id, app.key, 'Helper');
    link.socket.on('error', () => {});
    link.socket.write(bytes);
    await link.next('none');
    expect(link.socket.destroyed).toBe(true);
  });

  it('takes no one for a minute after ten failed handshakes, and keeps who is there', async () => {
    const { apps, clock, port, paired } = await start();
    await apps.setOn(true);
    const app = await paired();
    const at = await port();
    const there = await hello(at, app.id, app.key, 'Helper');
    for (let i = 0; i < 10; i++) {
      await expect(connect(at, 'someone', Buffer.alloc(32))).rejects.toThrow();
    }
    await expect(connect(at, app.id, app.key)).rejects.toThrow();
    there.send({ type: 'ping' });
    expect(await there.next()).toEqual({ type: 'pong' });
    clock.ahead += 61_000;
    expect(await (await connect(at, app.id, app.key)).next()).toEqual({ type: 'busy' });
  });

  it('lets an app in only so many times a minute', async () => {
    const { apps, port, paired } = await start();
    await apps.setOn(true);
    const app = await paired();
    const at = await port();
    for (let i = 0; i < 30; i++) {
      const link = await hello(at, app.id, app.key, 'Helper');
      link.send({ type: 'bye' });
      await link.next('none');
    }
    const more = await hello(at, app.id, app.key, 'Helper').catch(() => null);
    expect(more?.hello ?? null).toBeNull();
  });

  it('says why before it closes: removed, off, quit, or no version in common', async () => {
    const { apps, fake, port, paired } = await start();
    await apps.setOn(true);
    const app = await paired();
    const at = await port();
    const old = await hello(at, app.id, app.key, 'Helper', [7]);
    expect(old.hello).toEqual({ type: 'closing', why: 'version', links: [1] });
    await old.next();
    const off = await hello(at, app.id, app.key, 'Helper');
    await apps.setOn(false);
    expect(await off.next()).toEqual({ type: 'closing', why: 'off' });
    await apps.setOn(true);
    const link = await hello(await port(), app.id, app.key, 'Helper');
    expect(await apps.remove(app.id)).toBe(true);
    expect(await link.next()).toEqual({ type: 'closing', why: 'removed' });
    expect(await link.next()).toBeNull();
    expect(fake.host.kept).toEqual({});
    await expect(connect(await port(), app.id, app.key)).rejects.toThrow();
  });

  it('knows its apps again after a restart, and takes none whose key is gone', async () => {
    const first = await start();
    await first.apps.setOn(true);
    const app = await first.paired();
    await first.apps.dispose('update');
    const again = await start({ dir: first.dir, fake: first.fake });
    expect(again.apps.state()).toMatchObject({ listening: true, apps: [{ name: 'Helper' }] });
    const link = await hello(await again.port(), app.id, app.key, 'Helper');
    expect(link.hello.type).toBe('hello');
    await again.apps.dispose('update');
    expect(await link.next()).toEqual({ type: 'closing', why: 'update' });
    first.fake.host.kept = {};
    const without = await start({ dir: first.dir, fake: first.fake });
    await expect(connect(await without.port(), app.id, app.key)).rejects.toThrow();
  });
});
