import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FlightRegistry, type PtyLike } from './flights.js';
import { ResumeLog, resumableRecords } from './resume.js';
import { shutdownDaemon, wireStop } from './shutdown.js';

const SESSION = 'deadbeef-0000-4000-8000-000000000001';

/** Exits (code 1, as a killed ConPTY does) when killed. */
function killablePty(): PtyLike {
  let onExit: ((e: { exitCode: number }) => void) | undefined;
  return {
    pid: 1,
    onData: () => ({ dispose: () => {} }),
    onExit: (fn) => {
      onExit = fn;
      return { dispose: () => {} };
    },
    write: () => {},
    resize: () => {},
    kill: () => onExit?.({ exitCode: 1 }),
  };
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'fd shutdown '));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('shutdownDaemon', () => {
  it('leaves a flight with a conversation resumable after Quit', async () => {
    const file = path.join(dir, 'flights.json');
    const resume = await ResumeLog.open(file);
    const registry = new FlightRegistry(killablePty, { isDirectory: () => true });
    // As main.ts wires it: every change rewrites flights.json.
    registry.onChange(() => {
      resume.saveLive(resumableRecords(registry.list(), Date.now())).catch(() => {});
    });
    const { id } = registry.create(path.join(dir, 'my repo'));
    registry.hook(id, { hook_event_name: 'UserPromptSubmit', session_id: SESSION });
    await resume.settled();

    let closed = false;
    await shutdownDaemon(resume, registry, { close: () => (closed = true) } as never);

    expect(closed).toBe(true);
    const saved = JSON.parse(await readFile(file, 'utf8')) as { id: string; sessionId: string }[];
    expect(saved).toMatchObject([{ id, sessionId: SESSION }]);
  });

  it('stops recording before it stops the flights', () => {
    // A killed PTY's exit can arrive at any time after kill; it must find flights.json frozen.
    const calls: string[] = [];
    void shutdownDaemon(
      { freeze: () => calls.push('freeze'), settled: async () => {} },
      { shutdown: () => calls.push('shutdown') },
      { close: () => calls.push('close') } as never,
    );
    expect(calls).toEqual(['freeze', 'shutdown', 'close']);
  });

  it('waits for pending store writes before it resolves, but not forever', async () => {
    const resume = { freeze: () => {}, settled: async () => {} };
    const registry = { shutdown: () => {} };
    const server = { close: () => {} } as never;
    let written = false;
    const slow = {
      settled: () =>
        new Promise<void>((resolve) =>
          setTimeout(() => {
            written = true;
            resolve();
          }, 30),
        ),
    };
    await shutdownDaemon(resume, registry, server, [slow], 1000);
    expect(written).toBe(true);

    const stuck = { settled: () => new Promise<void>(() => {}) };
    const started = Date.now();
    await shutdownDaemon(resume, registry, server, [stuck], 50);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('wireStop (#322)', () => {
  const fakeProcess = (tty = false) => {
    const proc = new EventEmitter() as EventEmitter & {
      stdin: EventEmitter & { isTTY?: boolean; resume(): void };
    };
    proc.stdin = Object.assign(new EventEmitter(), { isTTY: tty, resume: () => {} });
    return proc;
  };

  it('stops once, then exits, however many ways it is asked', async () => {
    const proc = fakeProcess();
    let stops = 0;
    let exits = 0;
    let finish!: () => void;
    wireStop(
      proc,
      () =>
        new Promise<void>((resolve) => {
          stops++;
          finish = resolve;
        }),
      () => exits++,
    );
    proc.stdin.emit('end');
    proc.emit('SIGINT');
    proc.emit('SIGTERM');
    proc.stdin.emit('end');
    expect(stops).toBe(1);
    expect(exits).toBe(0); // only once the stores are written
    finish();
    await new Promise((r) => setTimeout(r, 0));
    expect(exits).toBe(1);
  });

  it('exits even when stopping fails, and does not watch a terminal stdin', async () => {
    const proc = fakeProcess(true);
    let exits = 0;
    wireStop(
      proc,
      async () => Promise.reject(new Error('disk full')),
      () => exits++,
    );
    proc.stdin.emit('end');
    expect(exits).toBe(0);
    proc.emit('SIGTERM');
    await new Promise((r) => setTimeout(r, 0));
    expect(exits).toBe(1);
  });
});
