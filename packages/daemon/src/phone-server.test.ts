import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { FileService } from './files.js';
import { FlightRegistry, type PtyLike } from './flights.js';
import { GitService } from './git.js';
import { LaunchStore, LayoutStore, SettingsStore } from './layouts.js';
import { MissionService } from './missions.js';
import { PermissionDesk } from './permissions.js';
import { PhoneService } from './phone.js';
import { phoneAsset, phoneIndex, phoneMay } from './phone-server.js';
import { listenLocal } from './port.js';
import { RecentStore } from './recent.js';
import { ResumeLog } from './resume.js';
import { createDaemonServer } from './server.js';
import { WorktreeRepoStore, WorktreeService } from './worktrees.js';

/**
 * How long a real listener may take to start or close: on a busy machine (a full verify, or a
 * mission's members running theirs) longer than poll's 1 second (#472).
 */
const LISTENER = { timeout: 15_000 };

describe('what a phone may ask', () => {
  it('covers the board, flights, cards, missions, files, git, and the Assistant', () => {
    for (const [method, route] of [
      ['GET', '/flights'],
      ['POST', '/flights'],
      ['POST', '/prompt'],
      ['POST', '/flights/abc/stop'],
      ['DELETE', '/flights/abc'],
      ['POST', '/permissions/card-1'],
      ['GET', '/questions'],
      ['POST', '/questions/q1'],
      ['POST', '/missions/m1/approve'],
      ['POST', '/missions/m1/permissions/c1'],
      ['POST', '/flights/abc/git/diff'],
      ['GET', '/flights/abc/git/commits/abc123/files'],
      ['GET', '/missions/m1/request'],
      ['DELETE', '/recent'],
      ['PUT', '/flights/abc/file'],
      ['GET', '/assistant/level'],
      ['POST', '/assistant/asks/a1'],
      ['POST', '/assistant/start'],
      ['POST', '/assistant/interrupt'],
      ['GET', '/assistant/repeat'],
      ['POST', '/assistant/repeat'],
      ['DELETE', '/assistant/repeat'],
      ['POST', '/assistant/repeat/confirm'],
      ['POST', '/assistant/repeat/resume'],
      // Shown on the phone page too (#427).
      ['GET', '/flights/abc/find'],
      ['POST', '/flights/abc/continue'],
      ['DELETE', '/flights/abc/continue'],
      ['DELETE', '/flights/abc/queued'],
    ] as const) {
      expect([method, route, phoneMay(method, route)]).toEqual([method, route, true]);
    }
  });

  it('leaves out what stays at the PC, and everything a flight token opens', () => {
    for (const [method, route] of [
      ['PUT', '/settings'],
      ['POST', '/assistant/level'],
      ['POST', '/assistant/restart'],
      ['PUT', '/layouts'],
      ['PUT', '/launches'],
      ['POST', '/clone'],
      ['GET', '/diagnostics'],
      ['GET', '/diagnostics/errors'],
      ['POST', '/diagnostics/errors/seen'],
      ['POST', '/logging/record'],
      ['GET', '/logs/trace'],
      ['DELETE', '/logs/trace'],
      ['GET', '/logs/daemon'],
      ['DELETE', '/logging/record'],
      ['POST', '/sign-in'],
      ['DELETE', '/flights/abc/worktree'],
      ['POST', '/worktrees/remove'],
      ['GET', '/phone'],
      ['POST', '/phone/enabled'],
      ['POST', '/phone/pairing'],
      ['POST', '/phone/pairing/confirm'],
      ['DELETE', '/phone/devices'],
      ['DELETE', '/phone/devices/abc'],
      // Removing a mission from history deletes its log: only at the PC (#444).
      ['POST', '/missions/m1/forget'],
      // Pausing and resuming a mission: only at the PC (#510).
      ['POST', '/missions/m1/pause'],
      ['POST', '/missions/m1/resume'],
      // A flight's remembered answers: given and taken back only at the PC (#609).
      ['GET', '/flights/abc/did'],
      ['DELETE', '/flights/abc/remembered'],
      ['DELETE', '/flights/abc/remembered/r1'],
      ['POST', '/hooks/abc'],
      ['POST', '/mcp/abc'],
      ['GET', '/mcp/abc'],
      // A route the list does not name is not reachable, whatever it is.
      ['GET', '/something/new'],
      ['POST', '/flights/abc/stop/extra'],
      // The method counts: a diff is a POST, as the app asks for it.
      ['GET', '/flights/abc/git/diff'],
    ] as const) {
      expect([method, route, phoneMay(method, route)]).toEqual([method, route, false]);
    }
  });
});

describe('the phone page', () => {
  const built =
    '<html><head><meta http-equiv="Content-Security-Policy" content="default-src \'self\'; connect-src http://127.0.0.1:* ws://127.0.0.1:*"></head><body></body></html>';

  it("is the app's page, allowed to connect to where it came from and marked as the phone's", () => {
    const page = phoneIndex(built) as string;
    expect(page).toContain("connect-src 'self'");
    expect(page).not.toContain('127.0.0.1');
    expect(page).toContain('<meta name="fd-phone" content="1" />');
    expect(page).toContain('name="viewport"');
  });

  it('is not served when the build is not the one this was written for', () => {
    expect(phoneIndex('<html><head></head></html>')).toBeNull();
  });

  it('serves only plain files of the build, never a path out of it', () => {
    const dir = path.join('C:', 'Program Files', 'FlightDirector', 'ui');
    expect(phoneAsset(dir, '/assets/index-abc123.js')).toBe(
      path.join(dir, 'assets', 'index-abc123.js'),
    );
    expect(phoneAsset(dir, '/mark.svg')).toBe(path.join(dir, 'mark.svg'));
    for (const bad of [
      '/assets/../../daemon/devices.json',
      '/assets/..%2f..%2fsecret.js',
      '/assets/sub/file.js',
      '/..',
      '/assets/.env',
      '/assets/data.json',
      '/assets/index.html',
      '//evil/x.js',
      '/assets/a..b.js',
    ]) {
      expect([bad, phoneAsset(dir, bad)]).toEqual([bad, null]);
    }
  });
});

describe('the phone listener', () => {
  const TOKEN = 't'.repeat(64);
  const LOGIN = 'jane@example.com';
  const idlePty: PtyLike = {
    pid: 1,
    onData: () => ({ dispose: () => {} }),
    onExit: () => ({ dispose: () => {} }),
    write: () => {},
    resize: () => {},
    kill: () => {},
  };
  let dataDir: string;
  let phone: PhoneService;
  let app: string;
  let listener: string;
  let close: () => Promise<void>;
  /** What was typed into the flights' terminals. */
  let typed: string[];
  let registry: FlightRegistry;
  let permissions: PermissionDesk;

  const appCall = (method: string, route: string, body?: unknown) =>
    fetch(`${app}${route}`, {
      method,
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const phoneCall = (
    method: string,
    route: string,
    { token, login = LOGIN, body }: { token?: string; login?: string | null; body?: unknown } = {},
  ) =>
    fetch(`${listener}${route}`, {
      method,
      headers: {
        ...(login ? { 'Tailscale-User-Login': login } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  /** Pair a device as a phone does, with the user's Allow through the app's own route. */
  async function pair(name = 'Pixel'): Promise<string> {
    const { pairing } = await (await appCall('POST', '/phone/pairing')).json();
    const waiting = phoneCall('POST', '/phone/pair', { body: { code: pairing.code, name } });
    await expect
      .poll(async () => (await (await appCall('GET', '/phone')).json()).pairing?.waiting)
      .toEqual({ name, login: LOGIN });
    expect((await appCall('POST', '/phone/pairing/confirm', { allow: true })).status).toBe(200);
    const res = await waiting;
    expect(res.status).toBe(200);
    return (await res.json()).token;
  }

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'fd phone server '));
    const ui = path.join(dataDir, 'ui');
    await writeFile(path.join(dataDir, 'flights.json'), '[]');
    const { mkdir } = await import('node:fs/promises');
    await mkdir(path.join(ui, 'assets'), { recursive: true });
    await writeFile(
      path.join(ui, 'index.html'),
      '<html><head><meta http-equiv="Content-Security-Policy" content="connect-src http://127.0.0.1:* ws://127.0.0.1:*"></head></html>',
    );
    await writeFile(path.join(ui, 'assets', 'index-1.js'), 'console.log(1)');
    phone = new PhoneService({ file: path.join(dataDir, 'devices.json') });
    await phone.load();
    typed = [];
    permissions = new PermissionDesk();
    registry = new FlightRegistry(
      () => ({ ...idlePty, write: (data) => void typed.push(String(data)) }),
      { isDirectory: () => true },
    );
    const server = createDaemonServer(TOKEN, {
      registry,
      permissions,
      layouts: new LayoutStore(null),
      resume: await ResumeLog.open(path.join(dataDir, 'flights.json')),
      git: new GitService(),
      settings: new SettingsStore(null),
      files: new FileService(new GitService()),
      launches: new LaunchStore(null),
      worktrees: new WorktreeService(new GitService()),
      worktreeRepos: new WorktreeRepoStore(null),
      recent: new RecentStore(null),
      missions: new MissionService(null, null),
      phone,
      phoneUiDir: ui,
    });
    app = `http://127.0.0.1:${await listenLocal(server)}`;
    close = () => new Promise((r) => server.close(() => r()));
    expect((await appCall('POST', '/phone/enabled', { enabled: true })).status).toBe(200);
    await expect.poll(() => phone.state().port, LISTENER).not.toBeNull();
    listener = `http://127.0.0.1:${phone.state().port}`;
  });
  afterEach(async () => {
    await close();
    await phone.dispose();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('closes a listener whose port could not be kept, and does not try again by itself (#582)', async () => {
    expect((await appCall('POST', '/phone/enabled', { enabled: false })).status).toBe(200);
    await expect.poll(() => phone.state().port, LISTENER).toBeNull();
    const real = phone.setListening.bind(phone);
    let tries = 0;
    vi.spyOn(phone, 'setListening').mockImplementation(async (port, error) => {
      if (port !== null) {
        tries++;
        throw new Error('devices.json could not be written');
      }
      return real(port, error);
    });
    await appCall('POST', '/phone/enabled', { enabled: true });
    await expect.poll(() => phone.state().error).toMatch(/could not be written/);
    await new Promise((r) => setTimeout(r, 200));
    // One try, its listener closed: nothing answers on the port it had.
    expect(tries).toBe(1);
    await expect(fetch(listener)).rejects.toThrow();
    // Turned off and on, it tries again.
    vi.mocked(phone.setListening).mockRestore();
    await appCall('POST', '/phone/enabled', { enabled: false });
    await appCall('POST', '/phone/enabled', { enabled: true });
    await expect.poll(() => phone.state().port, LISTENER).not.toBeNull();
  });

  it('answers nothing without the tailnet header Serve adds, not even its page', async () => {
    expect((await phoneCall('GET', '/', { login: null })).status).toBe(403);
    expect((await phoneCall('GET', '/flights', { login: null })).status).toBe(403);
    expect((await phoneCall('GET', '/', { login: 'not a login' })).status).toBe(403);
  });

  it('serves the phone page and its assets to the tailnet, and no other file', async () => {
    const page = await phoneCall('GET', '/');
    expect(page.status).toBe(200);
    expect(page.headers.get('x-frame-options')).toBe('DENY');
    expect(await page.text()).toContain("connect-src 'self'");
    const asset = await phoneCall('GET', '/assets/index-1.js');
    expect(asset.headers.get('content-type')).toContain('text/javascript');
    expect(await asset.text()).toBe('console.log(1)');
    // Not a file of the page: it falls through to the API, which wants a paired phone.
    expect((await phoneCall('GET', '/devices.json')).status).toBe(401);
  });

  it("takes neither the app's token nor a flight's routes", async () => {
    const written = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect((await phoneCall('GET', '/flights', { token: TOKEN })).status).toBe(401);
      expect((await phoneCall('POST', '/hooks/abc', { token: TOKEN })).status).toBe(401);
      expect((await phoneCall('GET', '/phone', { token: TOKEN })).status).toBe(401);
      // A token that opens nothing is in daemon.log once a minute, without it or the login (#591).
      const lines = written.mock.calls
        .map((c) => String(c[0]))
        .filter((l) => l.includes('refused a token'));
      expect(lines.length).toBeLessThanOrEqual(1);
      expect(lines.join('')).not.toContain(TOKEN);
      expect(lines.join('')).not.toContain(LOGIN);
    } finally {
      written.mockRestore();
    }
  });

  it("answers a flight's card, but never has the answer remembered (#609)", async () => {
    const token = await pair();
    const flight = registry.create(dataDir);
    const asked = permissions.ask(
      null,
      registry.info(flight.id),
      { hook_event_name: 'PermissionRequest', tool_name: 'WebSearch', tool_input: {} },
      [],
      undefined,
      undefined,
      { tool: 'WebSearch' },
    );
    const answer = (decision: string) =>
      phoneCall('POST', `/permissions/${asked.id}`, { token, body: { decision } });
    expect(permissions.flightCards()[0]?.like).toBeDefined();
    expect((await answer('allow-flight')).status).toBe(403);
    expect(permissions.flightCards()).toHaveLength(1);
    expect((await answer('allow')).status).toBe(200);
    expect(registry.info(flight.id).remembered).toBeUndefined();
    // Nor does it take one back.
    registry.remember(flight.id, { tool: 'WebSearch' });
    const list = `/flights/${flight.id}/remembered`;
    expect((await phoneCall('DELETE', list, { token })).status).toBe(403);
    expect(registry.info(flight.id).remembered).toHaveLength(1);
  });

  it('lets a paired phone use the allowed routes, and only those', async () => {
    const token = await pair();
    const flights = await phoneCall('GET', '/flights', { token });
    expect(flights.status).toBe(200);
    expect(await flights.json()).toEqual([]);
    // What happened across the board (#506), and only with a filter and a count it knows.
    const activity = await phoneCall('GET', '/activity?show=errors&limit=5', { token });
    expect(await activity.json()).toMatchObject({ lines: [], more: false });
    expect((await phoneCall('GET', '/activity?show=nope', { token })).status).toBe(400);
    expect((await phoneCall('GET', '/activity?limit=0', { token })).status).toBe(400);
    expect((await phoneCall('PUT', '/settings', { token, body: {} })).status).toBe(403);
    expect(
      (await phoneCall('POST', '/assistant/level', { token, body: { level: 'full' } })).status,
    ).toBe(403);
    expect((await phoneCall('GET', '/phone', { token })).status).toBe(403);
    expect((await phoneCall('POST', '/phone/pairing', { token })).status).toBe(403);
    expect((await phoneCall('POST', '/hooks/abc', { token, body: {} })).status).toBe(403);
    // Each repo's defaults are the PC's alone, read or changed (#511).
    const shop = encodeURIComponent('D:\\Work Repos\\shop');
    expect((await phoneCall('GET', '/repo-defaults', { token })).status).toBe(403);
    expect(
      (
        await phoneCall('PUT', '/repo-defaults', {
          token,
          body: { repo: 'D:\\Work Repos\\shop', defaults: { cap: 2 } },
        })
      ).status,
    ).toBe(403);
    expect((await phoneCall('DELETE', `/repo-defaults?repo=${shop}`, { token })).status).toBe(403);
    expect((await phoneCall('GET', `/repo-defaults/for?folder=${shop}`, { token })).status).toBe(
      403,
    );
    // Its token from another tailnet login opens nothing.
    expect((await phoneCall('GET', '/flights', { token, login: 'eve@example.com' })).status).toBe(
      401,
    );
  });

  it("logs a pairing as one line by device id, never the login or the phone's name (#460, #560)", async () => {
    const written: string[] = [];
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    try {
      await pair("Jane's Pixel");
    } finally {
      spy.mockRestore();
    }
    const devices: { id: string; name: string }[] = (await (await appCall('GET', '/phone')).json())
      .devices;
    const id = devices.find((d) => d.name === "Jane's Pixel")?.id ?? 'none';
    expect(written.filter((l) => l.startsWith('phone '))).toEqual([
      `phone ${id.slice(0, 8)}: paired\n`,
    ]);
    const all = written.join('');
    expect(all).not.toContain(LOGIN);
    expect(all).not.toContain("Jane's Pixel");
  });

  it('never pairs from a phone alone: the code must be right and the user must allow it', async () => {
    const wrong = await phoneCall('POST', '/phone/pair', {
      body: { code: 'f'.repeat(32), name: 'Pixel' },
    });
    expect(wrong.status).toBe(403);
    const { pairing } = await (await appCall('POST', '/phone/pairing')).json();
    const waiting = phoneCall('POST', '/phone/pair', { body: { code: pairing.code, name: 'P' } });
    await expect.poll(() => phone.state().pairing?.waiting?.name).toBe('P');
    await appCall('POST', '/phone/pairing/confirm', { allow: false });
    expect((await waiting).status).toBe(403);
    expect(phone.state().devices).toEqual([]);
  });

  it('opens the WebSocket to a paired phone only, and closes it when the phone is removed', async () => {
    const token = await pair();
    const ws = (url: string, login: string | null = LOGIN) =>
      new WebSocket(url, { headers: login ? { 'Tailscale-User-Login': login } : {} });
    const base = listener.replace('http', 'ws');
    const refused = async (socket: WebSocket) =>
      new Promise<boolean>((resolve) => {
        socket.on('open', () => resolve(false));
        socket.on('error', () => resolve(true));
      });
    expect(await refused(ws(`${base}/ws?token=${TOKEN}`))).toBe(true);
    expect(await refused(ws(`${base}/ws?token=${token}`, null))).toBe(true);
    const open = ws(`${base}/ws?token=${token}`);
    await new Promise((resolve, reject) => {
      open.on('open', resolve);
      open.on('error', reject);
    });
    await expect.poll(() => phone.state().devices[0]?.connected).toBe(1);
    const closed = new Promise<number>((resolve) => open.on('close', (code) => resolve(code)));
    const [device] = phone.state().devices;
    expect((await appCall('DELETE', `/phone/devices/${device?.id}`)).status).toBe(200);
    expect(await closed).toBe(4401);
    expect((await phoneCall('GET', '/flights', { token })).status).toBe(401);
  });

  it('starts a flight and types into its terminal from a paired phone', async () => {
    const token = await pair();
    const started = await phoneCall('POST', '/flights', { token, body: { cwd: dataDir } });
    expect(started.status).toBe(201);
    const flight = await started.json();
    const socket = new WebSocket(`${listener.replace('http', 'ws')}/ws?token=${token}`, {
      headers: { 'Tailscale-User-Login': LOGIN },
    });
    await new Promise((resolve, reject) => {
      socket.on('open', resolve);
      socket.on('error', reject);
    });
    socket.send(JSON.stringify({ type: 'input', flightId: flight.id, data: 'status please' }));
    socket.send(JSON.stringify({ type: 'input', flightId: flight.id, data: '\r' }));
    await expect.poll(() => typed).toEqual(['status please', '\r']);
    socket.close();
  });

  it('takes nothing more from a removed device, whatever it does (#689)', async () => {
    const token = await pair();
    const flight = await (
      await phoneCall('POST', '/flights', { token, body: { cwd: dataDir } })
    ).json();
    const socket = new WebSocket(`${listener.replace('http', 'ws')}/ws?token=${token}`, {
      headers: { 'Tailscale-User-Login': LOGIN },
    });
    await new Promise((resolve) => socket.on('open', resolve));
    // A client that never answers the close, and goes on typing.
    const raw = (socket as unknown as { _socket: import('node:net').Socket })._socket;
    raw.removeAllListeners('data');
    const ended = new Promise((resolve) => raw.on('close', resolve));
    raw.on('error', () => {});
    // And a request whose end it holds back.
    const { request } = await import('node:http');
    const held = request(`${listener}/flights`, {
      method: 'POST',
      headers: { 'Tailscale-User-Login': LOGIN, Authorization: `Bearer ${token}` },
    });
    const dropped = new Promise<string>((resolve) => {
      held.on('error', () => resolve('dropped'));
      held.on('response', (r) => resolve(String(r.statusCode)));
    });
    held.write('{');
    await new Promise((r) => setTimeout(r, 200));
    const [device] = phone.state().devices;
    expect((await appCall('DELETE', `/phone/devices/${device?.id}`)).status).toBe(200);
    socket.readyState === WebSocket.OPEN &&
      socket.send(JSON.stringify({ type: 'input', flightId: flight.id, data: 'still here\r' }));
    held.end(`"cwd":${JSON.stringify(dataDir)}}`);
    expect(await dropped).toBe('dropped');
    await ended;
    expect(typed).toEqual([]);
    expect(registry.list()).toHaveLength(1);
  });

  it('answers no page but its own (#689)', async () => {
    const { request } = await import('node:http');
    const ask = (headers: Record<string, string>, body = '{}') =>
      new Promise<{ status: number; cors: unknown }>((resolve, reject) => {
        const r = request(
          `${listener}/phone/pair`,
          { method: 'POST', headers: { 'Tailscale-User-Login': LOGIN, ...headers } },
          (res) => {
            res.resume();
            resolve({
              status: res.statusCode ?? 0,
              cors: res.headers['access-control-allow-origin'],
            });
          },
        );
        r.on('error', reject);
        r.end(body);
      });
    const served = { 'X-Forwarded-Host': 'pc.tail1234.ts.net:8443' };
    // 400: let through, to a body that is no pairing.
    expect(await ask({ ...served, Origin: 'https://pc.tail1234.ts.net:8443' })).toEqual({
      status: 400,
      cors: undefined,
    });
    const foreign: Record<string, string>[] = [
      { ...served, Origin: 'https://evil.example' },
      { ...served, Origin: 'https://other.tail1234.ts.net:8443' },
      { ...served, Origin: 'null' },
      { Host: 'evil.example:4567', Origin: 'http://evil.example:4567' },
      { Host: 'evil.example:4567' },
    ];
    for (const headers of foreign) {
      expect((await ask(headers)).status).toBe(403);
    }
    const token = await pair();
    const socket = new WebSocket(`${listener.replace('http', 'ws')}/ws?token=${token}`, {
      headers: { 'Tailscale-User-Login': LOGIN, Origin: 'https://evil.example' },
    });
    expect(
      await new Promise((resolve) => {
        socket.on('open', () => resolve('open'));
        socket.on('error', () => resolve('refused'));
      }),
    ).toBe('refused');
  });

  it('refuses a name with characters nobody sees', async () => {
    for (const name of ['PC\u202e', '\u200b', 'a\u2028b']) {
      const res = await phoneCall('POST', '/phone/pair', { body: { code: 'a'.repeat(32), name } });
      expect(res.status).toBe(400);
    }
  });

  it('goes down when device access is turned off', async () => {
    expect((await appCall('POST', '/phone/enabled', { enabled: false })).status).toBe(200);
    await expect.poll(() => phone.state().port, LISTENER).toBeNull();
    await expect(phoneCall('GET', '/')).rejects.toThrow();
  });
});
