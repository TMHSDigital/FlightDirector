import { EventEmitter } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReadyChild } from './daemon-process.js';

// daemon-process.ts starts the daemon with Electron's app; startDaemon itself is not tested here.
vi.mock('electron', () => ({ app: {} }));

const { daemonFlights, daemonPhonePort, daemonReady, stopDaemon } = await import(
  './daemon-process.js'
);

describe('stopDaemon (#617)', () => {
  /** A daemon that exits `after` ms once its stdin is closed, or never (null). */
  const daemon = (after: number | null) => {
    const child = Object.assign(new EventEmitter(), {
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      stdin: {
        end: vi.fn(() => {
          if (after !== null) {
            setTimeout(() => {
              child.exitCode = 0;
              child.emit('exit');
            }, after);
          }
        }),
      },
      kill: vi.fn(() => true),
    });
    return child;
  };

  it('closes its stdin and waits for it to exit', async () => {
    const child = daemon(10);
    expect(await stopDaemon(child, 1000)).toBe(false);
    expect(child.stdin.end).toHaveBeenCalledOnce();
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('ends a daemon that does not exit in time', async () => {
    const child = daemon(null);
    expect(await stopDaemon(child, 20)).toBe(true);
    expect(child.kill).toHaveBeenCalledOnce();
  });

  it('does nothing to one that has already exited', async () => {
    const child = daemon(null);
    child.exitCode = 1;
    expect(await stopDaemon(child, 20)).toBe(false);
    expect([child.stdin.end, child.kill].map((f) => f.mock.calls.length)).toEqual([0, 0]);
  });
});

let server: Server | undefined;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = undefined;
});

/** A daemon stand-in on a free port; `answer` decides what a request gets, if anything. */
async function listen(answer: Parameters<typeof createServer>[1]) {
  server = createServer(answer);
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as AddressInfo).port, token: 't'.repeat(32), devCwds: [] };
}

describe('daemonReady', () => {
  /** A daemon process stand-in: only its stdout, its events, and kill. */
  const fakeChild = () => {
    const events = new EventEmitter();
    const kill = vi.fn(() => true);
    const child: ReadyChild = {
      stdout: new PassThrough(),
      once: (event, listener) => events.once(event, listener),
      on: (event, listener) => events.on(event, listener),
      kill,
    };
    return { child, events, kill };
  };
  const ready = { type: 'ready', port: 4321, token: 't'.repeat(32) };

  it('resolves with the ready line, and leaves the daemon running', async () => {
    const { child, kill } = fakeChild();
    const waiting = daemonReady(child, () => '', 50);
    (child.stdout as PassThrough).write(`${JSON.stringify(ready)}\n`);
    expect(await waiting).toEqual(ready);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(kill).not.toHaveBeenCalled();
  });

  it('gives up on a daemon that never prints it: kills it and shows the end of its log', async () => {
    const { child, kill } = fakeChild();
    const waiting = daemonReady(child, () => 'store: reading flights.json', 30);
    await expect(waiting).rejects.toThrow(/not ready after .*\nstore: reading flights\.json$/);
    expect(kill).toHaveBeenCalledOnce();
  });

  it('rejects an invalid line, an early exit, and a process that cannot start', async () => {
    const invalid = fakeChild();
    const badLine = daemonReady(invalid.child, () => '', 1000);
    (invalid.child.stdout as PassThrough).write('{"type":"ready"}\n');
    await expect(badLine).rejects.toThrow(/invalid ready line/);
    // Never the line itself, which holds the run's token, and the daemon is stopped (#619).
    const secret = fakeChild();
    const leaked = daemonReady(secret.child, () => '', 1000);
    const token = 'a'.repeat(64);
    (secret.child.stdout as PassThrough).write(`{"type":"ready","port":"x","token":"${token}"}\n`);
    const err = await leaked.catch((e: Error) => e);
    expect(String(err)).toMatch(/fields at fault: port/);
    expect(String(err)).not.toContain(token);
    expect(secret.kill).toHaveBeenCalledOnce();

    const gone = fakeChild();
    const exited = daemonReady(gone.child, () => '', 1000);
    gone.events.emit('exit', 1);
    await expect(exited).rejects.toThrow('daemon exited before ready (code 1)');

    const missing = fakeChild();
    const unstarted = daemonReady(missing.child, () => '', 1000);
    missing.events.emit('error', new Error('spawn ENOENT'));
    await expect(unstarted).rejects.toThrow(/could not be started: .*ENOENT/);
  });
});

describe('daemonFlights', () => {
  it('reads the flight list with the token', async () => {
    let auth: string | undefined;
    const conn = await listen((req, res) => {
      auth = req.headers.authorization;
      res.setHeader('Content-Type', 'application/json').end('[]');
    });
    expect(await daemonFlights(conn)).toEqual([]);
    expect(auth).toBe(`Bearer ${conn.token}`);
  });

  it('gives up on a daemon that never answers, so Quit is never left waiting', async () => {
    const conn = await listen(() => {});
    const started = Date.now();
    expect(await daemonFlights(conn, 200)).toBeNull();
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('is null when the daemon is gone or answers with something else', async () => {
    const conn = await listen((_req, res) => res.end('{"error":"nope"}'));
    expect(await daemonFlights(conn)).toBeNull();
    server?.close();
    expect(await daemonFlights(conn)).toBeNull();
  });
});

describe('daemonPhonePort (#433)', () => {
  const state = (enabled: boolean) =>
    JSON.stringify({ enabled, port: 4321, error: null, page: true, devices: [], pairing: null });

  it('is the port while device access is on, asked with the token, and null while it is off', async () => {
    let auth: string | undefined;
    const on = await listen((req, res) => {
      auth = req.headers.authorization;
      res.end(state(true));
    });
    expect(await daemonPhonePort(on)).toBe(4321);
    expect(auth).toBe(`Bearer ${on.token}`);
    server?.close();
    const off = await listen((_req, res) => res.end(state(false)));
    expect(await daemonPhonePort(off)).toBeNull();
  });

  it('is null for a refusal, an answer it cannot read, or a daemon that never answers', async () => {
    const refused = await listen((_req, res) => {
      res.statusCode = 401;
      res.end('{"error":"no"}');
    });
    expect(await daemonPhonePort(refused)).toBeNull();
    server?.close();
    const stalls = await listen(() => {});
    expect(await daemonPhonePort(stalls, 200)).toBeNull();
  });
});
